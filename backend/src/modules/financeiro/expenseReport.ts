import type { Database } from 'sqlite';
import type { FinanceTitle } from './financeiro.routes';

type Raw = FinanceTitle & { alerts_json: string };
export type Line = Raw & {
  kind: string;
  subtype: string;
  reason: string;
  unit: boolean;
  duplicate: boolean;
  bucket: string;
  payment_label: string;
  vendor: string;
};
const norm = (s: string) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ');
const review = (x: Raw) => !x.payment_date && /^(OK|PAGO|PAGA|QUITADO|QUITADA)$/.test(norm(x.sheet_status));
const conflict = (x: Raw) =>
  Boolean(x.payment_date && /^(PENDENTE|ENVIAR|ABERTO)$/.test(norm(x.sheet_status))) ||
  /DATA INVÁLIDA|STATUS ORIGINAL NÃO RECONHECIDO/.test(x.alerts_json);
export function paymentLabel(x: Raw, today: string) {
  const state = !x.due_date
    ? 'Aberto — sem vencimento informado'
    : x.payment_date
      ? 'Pagamento registrado'
      : x.due_date < today
        ? 'Vencido sem pagamento registrado'
        : x.due_date === today
          ? 'Vence hoje'
          : 'A vencer';
  return [
    state,
    !x.due_date && x.payment_date ? 'Pagamento registrado' : '',
    review(x) ? 'Conferir pagamento' : '',
    conflict(x) ? 'Divergência de dados' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
const units = /^(SAMSUNG|TIM|MOTOROLA) .+/;
const fixed = ['ALUGUEL', 'ENERGIA', 'INTERNET', 'TELEFONIA'];
const allowed = [...fixed, 'IMPOSTOS'];
function classify(x: Raw, today: string): Line {
  const c = norm(x.category),
    d = norm(x.description),
    s = norm(x.store),
    f = norm(x.supplier);
  const unit =
    units.test(s) &&
    s.startsWith(x.operation + ' ') &&
    !/\b(ESTOQUE|CD|ADM|ESCRITORIO|DEPOSITO|GO|DF|MATRIZ|LOJAS|E)\b|\//.test(s);
  let kind = '',
    subtype = '',
    reason = '',
    bucket = 'Revisão';
  if (/COMPRADEMERCADORIA/.test(c.replace(/ /g, ''))) bucket = 'Mercadorias';
  else if (
    ![
      'ALUGUEL',
      'CONDOMINIO',
      'ENERGIA ELETRICA',
      'INTERNET',
      'CONTA TELEFONE',
      'PLANO CELULAR',
      'TELEFONIA',
      'IMPOSTO',
      'IMPOSTOS',
      'TAXA',
      '',
      'A DEFINIR',
    ].includes(c)
  )
    bucket = 'Outras categorias';
  else if (!f || !d || !c || c === 'A DEFINIR') reason = 'Natureza insuficiente';
  else if (
    /\b(COMPRA|REVENDA|MERCADORIAS?|CHIP|TABLET|ACESSORIOS|SOFTWARE|SEGURO|IMPRESSORA|REEMBOLSO|REPARO|INSTALACAO|EQUIPAMENTO|ESTOQUE|DEPOSITO|ECONOMIZADOR|RESCISAO)\b/.test(
      d,
    )
  )
    reason = 'Descrição incompatível ou acessória';
  else if (['IMPOSTO', 'IMPOSTOS', 'TAXA'].includes(c)) {
    const taxes = [
      ...new Set(
        d.match(/\b(ICMS|DIFAL|ISSQN|ISS|PIS|COFINS|IRPJ|CSLL|IRRF|IPTU|SIMPLES NACIONAL|FGTS|INSS)\b/g) ||
          [],
      ),
    ];
    const labor = taxes.filter((t) => ['FGTS', 'INSS'].includes(t));
    if (taxes.length && (!labor.length || labor.length === taxes.length)) {
      kind = labor.length ? 'ENCARGOS' : 'IMPOSTOS';
      subtype = taxes.join(' / ');
    } else
      reason = d.includes('DARF')
        ? 'DARF sem tributo inequívoco · conferir código de receita'
        : 'Guia sem tributo inequívoco';
  } else if (['ALUGUEL', 'CONDOMINIO'].includes(c)) {
    const rent = /ALUGUEL|LOCACAO/.test(d),
      cond = /CONDOM/.test(d);
    if (/\b(FPP?|F PROMOCAO|FUND[O]?)\b|PROMOCAO|PUBLICIDADE|MIDIA|ENERGIA|IPTU|ENCARGOS|MARKETING/.test(d))
      reason = 'Ocupação com item adicional ou fundo de promoção';
    else if (rent || cond) {
      kind = 'ALUGUEL';
      subtype = rent && cond ? 'Aluguel + condomínio' : rent ? 'Aluguel' : 'Condomínio';
    }
  } else if (c === 'ENERGIA ELETRICA' && /ENERGIA|ELETRIC|CELESC|EQUATORIAL/.test(d + ' ' + f))
    kind = 'ENERGIA';
  else if (
    /INTERNET|FIBRA|BANDA LARGA|LINK DEDICADO/.test(d) &&
    ['CONTA TELEFONE', 'INTERNET', 'TELEFONIA'].includes(c)
  ) {
    if (/\b(FIXO|TELEFONE|VOZ|TV)\b/.test(d)) reason = 'Pacote misto';
    else kind = 'INTERNET';
  } else if (c === 'INTERNET' && /TELECOM|CLARO|VIVO|FIBRA|SUPERNET|INTERNET|OPENTEL/.test(f))
    kind = 'INTERNET';
  else if (
    ['CONTA TELEFONE', 'TELEFONIA', 'PLANO CELULAR'].includes(c) &&
    /TELEFON|VIVO|OI MOVEL|PLANO CONTROLE|LINHA FIXA/.test(d + ' ' + f)
  )
    kind = 'TELEFONIA';
  if (kind) {
    if (kind === 'ENCARGOS') bucket = 'Encargos';
    else if (!unit || /\b(RESIDENCIAL|ESCRITORIO|ADM|MATRIZ|GRUPO TELECEL|LOJAS)\b/.test(d)) {
      bucket = 'Sem vínculo individual';
      reason = 'Corporativo, agrupado ou unidade a confirmar';
    } else bucket = 'Operacional';
  }
  return {
    ...x,
    unit: unit && bucket !== 'Sem vínculo individual',
    kind,
    subtype: subtype || kind,
    reason: reason || (bucket === 'Revisão' ? 'Não classificada — revisão necessária' : bucket),
    bucket,
    duplicate: false,
    payment_label: paymentLabel(x, today),
    vendor: x.supplier + ' · ' + (x.supplier_cnpj || 'sem CNPJ'),
  };
}
const cache = new WeakMap<Database, { key: string; years: Map<number, Promise<Line[]>> }>();
export async function load(db: Database, fields: string, year: number, today: string, snapshot: string) {
  const key = [today, snapshot].join('/');
  const hit = cache.get(db);
  const years = hit?.key === key ? hit.years : new Map<number, Promise<Line[]>>();
  const cached = years.get(year);
  if (cached) return cached;
  const data = (async () => {
    const start = year - 1 + '-01-01',
      end = year + 1 + '-01-01';
    const records: Raw[] = await db.all(
      'SELECT ' +
        fields +
        " FROM titles WHERE (due_date>=? AND due_date<?) OR (payment_date>=? AND payment_date<?) OR due_date IS NULL OR due_date=''",
      start,
      end,
      year + '-01-01',
      end,
    );
    const fiscal = JSON.parse(
      (await db.get("SELECT value FROM finance_meta WHERE key='invoice_months'"))?.value || '{}',
    );
    const seen = new Map<string, Line>();
    const rows = records.map((x) => classify({ ...x, invoice_month: fiscal[x.id] || '' }, today));
    for (const x of rows) {
      if (
        !x.invoice ||
        !x.issue_date ||
        !x.due_date ||
        !x.company_cnpj ||
        !x.installment ||
        !/\d/.test(x.invoice)
      )
        continue;
      const key = JSON.stringify([
        x.company_cnpj,
        x.supplier_cnpj || norm(x.supplier),
        norm(x.invoice),
        norm(x.installment),
        x.issue_date,
        x.due_date,
        x.amount_cents,
        norm(x.store),
      ]);
      const other = seen.get(key);
      if (other) {
        for (const row of [x, other]) {
          row.duplicate = true;
          if (row.bucket === 'Operacional') {
            row.bucket = 'Revisão';
            row.reason = 'Possível duplicidade documental';
          }
        }
      } else seen.set(key, x);
    }
    return rows;
  })();
  if (years.size >= 2) years.delete(years.keys().next().value!);
  years.set(year, data);
  cache.set(db, { key, years });
  try {
    return await data;
  } catch (e) {
    if (years.get(year) === data) years.delete(year);
    throw e;
  }
}
const sum = (rows: Line[]) => rows.reduce((s, x) => s + x.amount_cents, 0);
const group = (rows: Line[], fn: (x: Line) => string) => {
  const groups = new Map<string, Line[]>();
  for (const x of rows) {
    const k = fn(x);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(x);
  }
  return Array.from(groups);
};
export async function expenseReport(
  db: Database,
  query: Record<string, unknown>,
  today: string,
  fields: string,
) {
  const q = (k: string) =>
    String(query[k] || '')
      .trim()
      .slice(0, 400);
  const year = Number(q('year') || today.slice(0, 4)),
    mode = q('mode') || 'STORE',
    month = Number(q('month') || today.slice(5, 7));
  if (
    !Number.isInteger(year) ||
    year < 2025 ||
    year > 2032 ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !['STORE', 'FIXED', 'RENT', 'TAX'].includes(mode)
  )
    return { error: 'Período ou modo inválido' };
  const snapshot = (await db.get("SELECT value FROM finance_meta WHERE key='current_snapshot'"))?.value || '';
  if (q('snapshot') && snapshot !== q('snapshot')) return { error: 'Base atualizada. Atualize o painel.' };
  const all = await load(db, fields, year, today, snapshot);
  if (
    ((await db.get("SELECT value FROM finance_meta WHERE key='current_snapshot'"))?.value || '') !== snapshot
  )
    return { error: 'A base mudou durante a leitura. Atualize o painel.' };
  const kinds =
    mode === 'STORE'
      ? allowed
      : mode === 'RENT'
        ? ['ALUGUEL']
        : mode === 'FIXED'
          ? fixed
          : ['IMPOSTOS', 'ENCARGOS'];
  const ym = (n: number) => new Date(Date.UTC(year, n - 1, 1)).toISOString().slice(0, 7);
  const due = (x: Line) => x.due_date?.slice(0, 7) || '';
  const annual = (x: Line) => x.due_date?.startsWith(year + '-');
  const cash = (x: Line) => x.payment_date?.startsWith(year + '-');
  const original = (x: Line) => (x.due_date || x.issue_date)?.startsWith(year + '-');
  const match = (x: Line) =>
    (!q('operation') || x.operation === q('operation')) && (!q('store') || x.store === q('store'));
  const valid = all.filter(
    (x) => kinds.includes(x.kind) && !x.duplicate && (mode !== 'STORE' || x.bucket === 'Operacional'),
  );
  const choices = valid.filter((x) => match(x));
  const filtered = choices.filter(
    (x) => (!q('vendor') || q('vendor') === x.vendor) && (!q('fiscal') || x.invoice_month === q('fiscal')),
  );
  const rows = filtered.filter((x) => !q('kind') || x.kind === q('kind'));
  if (q('kind') && !kinds.includes(q('kind'))) return { error: 'Categoria inválida' };
  const week = new Date(Date.parse(today) + 7 * 86400000).toISOString().slice(0, 10);
  const scopes: Record<string, (x: Line) => boolean> = {
    year: (x) => !!annual(x),
    priorMonth: (x) => due(x) === ym(month - 1),
    priorYear: (x) => due(x) === ym(month - 12),
    elapsed: (x) => due(x) === ym(month) && x.due_date! < today,
    currentDay: (x) => due(x) === ym(month) && x.due_date === today,
    upcoming: (x) => due(x) === ym(month) && x.due_date! > today,
    cash: (x) => !!cash(x),
    paid: (x) => !!annual(x) && !!x.payment_date,
    unpaid: (x) => !!annual(x) && !x.payment_date,
    missing: (x) => !x.due_date,
    pending: (x) => (!!annual(x) && !x.payment_date) || !x.due_date,
    late: (x) => !!annual(x) && !x.payment_date && x.due_date! < today,
    future: (x) => !!annual(x) && !x.payment_date && x.due_date! > today,
    today: (x) => !x.payment_date && x.due_date === today && !!annual(x),
    soon: (x) => !!annual(x) && !x.payment_date && x.due_date! >= today && x.due_date! <= week,
    review: (x) => (!!annual(x) || !x.due_date) && review(x),
    conflict: (x) => (!!annual(x) || !x.due_date || !!cash(x)) && conflict(x),
    month: (x) => due(x) === ym(month),
    ytd: (x) => !!annual(x) && due(x) <= ym(month),
  };
  for (const name of ['paid', 'unpaid', 'late', 'future', 'today'])
    scopes['m' + name] = (x) => due(x) === ym(month) && scopes[name]!(x);
  const audit = all.filter((x) => match(x) && original(x));
  const bucket = (x: Line) => (!x.due_date ? 'Sem vencimento incluído antes por emissão' : x.bucket);
  if (q('compareMonth') === '1') {
    const prior = ym(month - 12),
      current = ym(month);
    const pair = (name: string, items: Line[]) => {
      const value = (period: string) => {
        const selected = items.filter((x) => due(x) === period);
        return selected.length ? sum(selected) : null;
      };
      return { name, before: value(prior), after: value(current) };
    };
    const ordered = (a: ReturnType<typeof pair>, b: ReturnType<typeof pair>) =>
      (b.after ?? 0) - (a.after ?? 0) || (b.before ?? 0) - (a.before ?? 0);
    const selected = rows.filter((x) => due(x) === prior || due(x) === current);
    const categories = group(selected, (x) => x.subtype)
      .map(([name, items]) => ({
        ...pair(name, items),
        units: group(items, (x) => x.store || '')
          .map(([store, subset]) => pair(store, subset))
          .sort(ordered),
      }))
      .sort(ordered);
    return { snapshot, total: pair('Total', selected), categories };
  }
  if (q('scope')) {
    const scope = q('scope'),
      test = Object.prototype.hasOwnProperty.call(scopes, scope) ? scopes[scope] : undefined;
    if (!test && !['period', 'audit', 'duplicates', 'legacy'].includes(scope))
      return { error: 'Seleção inválida' };
    const pool =
      scope === 'audit'
        ? audit.filter((x) => bucket(x) === q('bucket'))
        : scope === 'legacy'
          ? audit
          : scope === 'duplicates'
            ? audit.filter((x) => x.duplicate)
            : scope === 'period'
              ? rows.filter((x) => due(x) === q('period'))
              : rows.filter(test!);
    const needle = norm(q('search'));
    const list = pool.filter(
      (x) =>
        (!q('unitName') || (x.store || '__none__') === q('unitName')) &&
        (!q('group') ||
          (['store', 'vendor', 'subtype', 'operation', 'kind', 'invoice_month', 'reason', 'bucket'].includes(
            q('group'),
          ) &&
            x[q('group') as keyof Line] === q('value'))) &&
        (!q('state') || (q('state') === 'paid') === !!x.payment_date) &&
        (!needle ||
          norm(
            [
              x.store,
              x.operation,
              x.supplier,
              x.supplier_cnpj,
              x.invoice,
              x.description,
              x.category,
              x.sheet_status,
              x.payment_label,
              x.reason,
              x.invoice_month,
              x.source,
            ].join(' '),
          ).includes(needle)),
    );
    const sort = q('sort') || 'due_date',
      dir = q('desc') ? -1 : 1;
    const collator = new Intl.Collator('pt-BR', { numeric: true });
    list.sort((a, b) => {
      const key = Object.prototype.hasOwnProperty.call(a, sort) ? (sort as keyof Line) : 'due_date';
      return dir * (collator.compare(String(a[key] ?? ''), String(b[key] ?? '')) || a.id.localeCompare(b.id));
    });
    const page = Math.max(1, Math.floor(Number(q('page')) || 1));
    return {
      total: list.length,
      amountCents: sum(list),
      page,
      rows: list.slice((page - 1) * 30, page * 30).map((x) => ({
        ...x,
        alerts: JSON.parse(x.alerts_json),
        alerts_json: undefined,
        recurring: !!x.recurring,
        status: x.payment_date ? 'PAID' : review(x) ? 'REVIEW' : 'NO_RECEIPT',
      })),
    };
  }
  const stats = (subset: Line[]) => {
    const byMonth = new Map(group(subset, due).map(([m, items]) => [m, sum(items)]));
    const at = (n: number) => byMonth.get(ym(n)) ?? null;
    const series = Array.from({ length: 24 }, (_, i) => at(i - 11));
    const months = series.slice(12).filter((v) => v !== null).length;
    const total = sum(subset.filter(annual));
    const delta = (prev: number | null) => (prev && at(month) != null ? 100 * (at(month)! / prev - 1) : null);
    return {
      total,
      series,
      months,
      avg: months ? Math.round(total / months) : null,
      paid: sum(subset.filter(cash)),
      open: sum(subset.filter(scopes.unpaid!)),
      late: sum(subset.filter(scopes.late!)),
      current: at(month),
      mom: delta(at(month - 1)),
      yoy: delta(at(month - 12)),
    };
  };
  const table = (
    key: 'store' | 'vendor' | 'subtype' | 'operation' | 'kind' | 'invoice_month' | 'reason' | 'bucket',
    pool = rows,
  ) =>
    group(pool, (x) => x[key] || '')
      .map(([name, items]) => ({ name, ...stats(items) }))
      .filter((x) => x.months)
      .sort((a, b) => b.total - a.total);
  const notes: string[] = [];
  const byStore = table('store');
  const growth = byStore.filter((x) => x.mom !== null && x.mom > 0).sort((a, b) => b.mom! - a.mom!)[0];
  if (growth && byStore.length > 1)
    notes.push(
      growth.name +
        ' · Maior alta mensal percentual entre as unidades com base comparável (' +
        growth.mom!.toFixed(1).replace('.', ',') +
        '%).',
    );
  for (const operation of ['SAMSUNG', 'TIM', 'MOTOROLA']) {
    const peers = byStore.filter((x) => x.name.startsWith(operation + ' ') && x.current && x.months >= 3);
    if (peers.length < 5) continue;
    const numbers = peers.map((x) => x.current!).sort((a, b) => a - b);
    const median =
      (numbers[Math.floor(numbers.length / 2)]! + numbers[Math.floor((numbers.length - 1) / 2)]!) / 2;
    for (const peer of peers)
      if (peer.current! > 2 * median)
        notes.push(
          peer.name +
            ' · Mais que o dobro da mediana mensal da operação. Confira o porte e as categorias antes de comparar.',
        );
  }
  for (const [label, items] of group(
    rows.filter((x) => fixed.includes(x.kind)),
    (x) => [x.store, x.kind, x.supplier, x.subtype].join(' · '),
  )) {
    const history = stats(items).series.slice(month + 5, month + 12);
    const current = history.pop(),
      last = history[5],
      base = history.filter((n): n is number => n !== null).sort((a, b) => a - b);
    if (current == null) {
      if (ym(month) < today.slice(0, 7) && history.slice(-3).every((n) => n != null))
        notes.push(label + ' · Sem lançamento após três meses consecutivos.');
      continue;
    }
    if (base.length < 3) continue;
    const median = (base[Math.floor(base.length / 2)]! + base[Math.floor((base.length - 1) / 2)]!) / 2;
    if (!median) continue;
    if (last && current > last && history[4] && last > history[4])
      notes.push(label + ' · Dois aumentos seguidos. Confira o contrato.');
    else if (current > median * 1.2)
      notes.push(
        label +
          ' · ' +
          Math.round((current / median - 1) * 100) +
          '% acima da mediana anterior. Confira a fatura.',
      );
  }
  const options = group(valid, (x) => x.store)
    .map(([store, items]) => ({ store, operation: items[0]!.operation }))
    .sort((a, b) => a.store.localeCompare(b.store));
  return {
    snapshot,
    asOf: today,
    linked: table('bucket'),
    options,
    kinds,
    contracts: group(choices, (x) => x.vendor)
      .map(([v]) => v)
      .sort(),
    fiscal: group(choices, (x) => x.invoice_month || '')
      .map(([v]) => v)
      .filter(Boolean)
      .sort(),
    stats: stats(rows),
    notes,
    reasons: group(
      audit.filter((x) => bucket(x) === 'Revisão'),
      (x) => x.reason,
    )
      .map(([name, items]) => ({ name, count: items.length, total: sum(items) }))
      .sort((a, b) => b.total - a.total),
    totals: Object.fromEntries(Object.entries(scopes).map(([name, fn]) => [name, sum(rows.filter(fn))])),
    categories: table('kind', filtered),
    stores: byStore,
    operations: table('operation'),
    vendors: table('vendor'),
    types: table('subtype'),
    competence: table('invoice_month'),
    audit:
      mode === 'STORE' && !q('kind') && !q('vendor') && !q('fiscal')
        ? group(audit, bucket).map(([name, items]) => ({ name, count: items.length, total: sum(items) }))
        : [],
    legacy: sum(audit),
    duplicates: audit.filter((x) => x.duplicate).length,
  };
}
