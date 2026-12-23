import type { Database } from 'sqlite';
import { load, type Line } from './expenseReport';

const money = (n: number) => (n / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const br = (d: string) => d.split('-').reverse().join('/');
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const add = (d: string, n: number) => iso(Date.parse(d) + n * 86400000);
const monthStart = (d: string, offset = 0) => iso(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1 + offset, 1));
const end = (d: string) => add(monthStart(d, 1), -1);
const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
const sum = (a: Line[]) => a.reduce((s, x) => s + x.amount_cents, 0);
const valid = (s: string) =>
  /^20[2-3]\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && iso(Date.parse(s)) === s;
const kinds: Record<string, string> = {
  ALUGUEL: 'Aluguel e condomínio',
  ENERGIA: 'Energia',
  INTERNET: 'Internet',
  TELEFONIA: 'Telefonia',
  IMPOSTOS: 'Impostos',
};
const months =
  'JANEIRO FEVEREIRO MARCO ABRIL MAIO JUNHO JULHO AGOSTO SETEMBRO OUTUBRO NOVEMBRO DEZEMBRO'.split(' ');
const groupKeys = [
  'source',
  'operation',
  'store',
  'vendor',
  'category',
  'fixed',
  'kind',
  'subtype',
  'due_date',
];
function name(x: Line, k: string) {
  if (k === 'fixed') return x.recurring ? x.recurring_kind : '';
  if (k === 'vendor') return x.vendor;
  if (k === 'kind') return x.kind;
  if (
    k === 'source' ||
    k === 'operation' ||
    k === 'store' ||
    k === 'subtype' ||
    k === 'due_date' ||
    k === 'category'
  )
    return x[k] || 'Não informado';
  return '';
}
function group(rows: Line[], k: string) {
  const m = new Map<string, { key: string; label: string; total: number; count: number }>();
  for (const x of rows) {
    const key = name(x, k);
    if (!key) continue;
    const item = m.get(key) || {
      key,
      label:
        k === 'vendor'
          ? x.supplier
          : k === 'kind'
            ? kinds[key] || key
            : k === 'category' && key === 'A DEFINIR'
              ? 'Sem categoria definida'
              : key,
      total: 0,
      count: 0,
    };
    item.total += x.amount_cents;
    item.count++;
    m.set(key, item);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}
function compare(rows: Line[], before: Line[], k: string) {
  const current = new Map(group(rows, k).map((x) => [x.key, x]));
  const previous = new Map(group(before, k).map((x) => [x.key, x]));
  return [...new Set([...current.keys(), ...previous.keys()])]
    .map((key) => {
      const a = current.get(key),
        b = previous.get(key);
      const delta = (a?.total || 0) - (b?.total || 0);
      return {
        key,
        label: (a || b)!.label,
        total: a?.total ?? null,
        prior: b?.total ?? null,
        delta,
        pct: b?.total && a ? (100 * delta) / b.total : null,
        count: a?.count || 0,
        oldCount: b?.count || 0,
      };
    })
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}
// A Clark escolhe o foco da leitura. Dados monetários, documentos e nomes permanecem no servidor.
const decisions = new Map<string, Promise<string>>();
async function clark(prompt: string, choices: string[]) {
  const claude = process.env.CLARK_PROVIDER?.toLowerCase() === 'claude';
  if (!(claude ? process.env.ANTHROPIC_API_KEY : process.env.GEMINI_API_KEY)) return '';
  const key = JSON.stringify([prompt, choices]);
  if (decisions.has(key)) return decisions.get(key)!;
  const task = async () => {
    const instruction = prompt + ' Responda somente com uma destas opções: ' + choices.join(', ');
    if (claude) {
      const provider = require('../ai/claudeClark') as {
        gerarTextoClaudeClark: (p: { prompt: string; maxTokens: number }) => Promise<string>;
      };
      return provider.gerarTextoClaudeClark({ prompt: instruction, maxTokens: 60 });
    }
    const { GoogleGenAI } = await import('@google/genai');
    const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
    return (
      (
        await client.models.generateContent({
          model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
          contents: instruction,
        })
      ).text || ''
    );
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = Promise.race([
    task(),
    new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(''), 6500);
    }),
  ])
    .then((s) => choices.find((c) => c === s.trim().toUpperCase()) || '')
    .catch(() => '')
    .finally(() => clearTimeout(timer));
  if (decisions.size >= 80) decisions.clear();
  decisions.set(key, result);
  const choice = await result;
  if (!choice) decisions.delete(key);
  return choice;
}
type Query = Record<string, unknown>;
function period(text: string, today: string) {
  const w = norm(text),
    monday = add(today, -((new Date(today).getUTCDay() + 6) % 7));
  const year = w.match(/\b20[23]\d\b/)?.[0] || today.slice(0, 4);
  const numeric = text.match(/(?:^|\s)(0?[1-9]|1[0-2])\/(20[23]\d)\b/);
  if (numeric) {
    const d = numeric[2] + '-' + numeric[1]!.padStart(2, '0') + '-01';
    return [d, end(d)] as const;
  }
  const dates = text.match(/\b\d{1,2}\/\d{1,2}(?:\/20\d\d)?\b/g);
  if (dates && dates.length === 2) {
    const parse = (v: string) => {
      const [d, m, y] = v.split('/');
      return [y || year, m!.padStart(2, '0'), d!.padStart(2, '0')].join('-');
    };
    return [parse(dates[0]!), parse(dates[1]!)] as const;
  }
  const date = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d\d))?\b/);
  const m = months.findIndex((x) => w.split(' ').some((t) => t === x || t === x.slice(0, 3)));
  const days = w.match(/\b(\d{1,3}) DIAS?\b/);
  if (date) {
    const d = [date[3] || year, date[2]!.padStart(2, '0'), date[1]!.padStart(2, '0')].join('-');
    return [d, d] as const;
  }
  if (m >= 0) {
    const d =
      +year - (/ANO (PASSADO|ANTERIOR)/.test(w) ? 1 : 0) + '-' + String(m + 1).padStart(2, '0') + '-01';
    const token = w.split(' ').find((t) => t === months[m] || t === months[m]?.slice(0, 3))!;
    const match = w.match(new RegExp('\\b(\\d{1,2})(?: DE)? ' + token + '\\b'));
    if (match) {
      const date = d.slice(0, 8) + match[1]!.padStart(2, '0');
      return [date, date] as const;
    }
    return [d, end(d)] as const;
  }
  if (days) {
    const n = Number(days[1]);
    return /ULTIM/.test(w)
      ? ([add(today, 1 - n), today] as const)
      : ([add(today, 1), add(today, n)] as const);
  }
  if (/SEMANA/.test(w)) {
    const start = add(monday, /PROXIM|SEMANA QUE VEM/.test(w) ? 7 : /PASSAD|ANTERIOR/.test(w) ? -7 : 0);
    return [start === monday && /VENC|PAGAR|RESTA|FALTA/.test(w) ? today : start, add(start, 6)] as const;
  }
  if (/AMANHA|HOJE|ONTEM/.test(w)) {
    const d = add(today, w.includes('AMANHA') ? 1 : w.includes('ONTEM') ? -1 : 0);
    return [d, d] as const;
  }
  if (/\bANO\b|\b20[23]\d\b/.test(w) && !/\bMES\b/.test(w)) {
    const y = +year + (/PASSAD|ANTERIOR/.test(w) ? -1 : 0);
    return [y + '-01-01', y + '-12-31'] as const;
  }
  const start = monthStart(today, /PASSAD|ANTERIOR/.test(w) ? -1 : /PROXIM/.test(w) ? 1 : 0);
  return [
    start === monthStart(today) && /VENC|PAGAR|RESTA|FALTA/.test(w) ? today : start,
    end(start),
  ] as const;
}
// Só reaproveita o assunto em perguntas curtas de continuação. Não mantém histórico entre usuários.
function followUp(input: string, previous: string) {
  const w = norm(input);
  if (!previous || !/^(E |AGORA |NO MES |EM |NA |NO |A MENOR|O MENOR|A MAIOR|O MAIOR)/.test(w)) return input;
  let base = previous
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const next = w.replace(/^(E |AGORA )/, '');
  if (
    /\b(GASTOS?|DESPESAS?|VENCIMENTOS?|FATURAS?|LOJAS?|FORNECEDORES?)\b/.test(next) &&
    !/^(A |O )?(MAIOR|MENOR)$/.test(next)
  )
    return input;
  let changed = false;
  if (/\b(MENOR|MAIOR|MAIS CARO|MAIS BARATO)\b/.test(next)) {
    base = base.replace(/\b(MENOR|MAIOR|MAIS CARO|MAIS BARATO|MAIS|MENOS)\b/g, '');
    changed = true;
  }
  if (/\b(SAMSUNG|TIM|MOTOROLA)\b/.test(next)) {
    base = base.replace(/\b(SAMSUNG|TIM|MOTOROLA)\b/g, '');
    changed = true;
  }
  if (/ALUGUEL|ENERGIA|IMPOSTOS?|INTERNET|TELEFONIA|CONDOMINIO/.test(next)) {
    base = base.replace(/\b(ALUGUEL|ENERGIA|IMPOSTOS?|INTERNET|TELEFONIA|CONDOMINIO)\b/g, '');
    changed = true;
  }
  if (
    months.some((m) => next.split(' ').includes(m)) ||
    /\b(SEMANA|HOJE|AMANHA|ONTEM|MES|ANO|20\d\d)\b/.test(next)
  ) {
    base = base
      .replace(
        new RegExp(
          '\\b(' +
            months.join('|') +
            '|SEMANA|HOJE|AMANHA|ONTEM|MES|ANO|PASSAD[OA]|PROXIM[OA]|ANTERIOR|20[0-9]{2})\\b',
          'g',
        ),
        '',
      )
      .replace(/\d+\/\d+(?:\/\d+)?|\d+ DIAS?/g, '');
    changed = true;
  }
  return changed && base.length + input.length < 450 ? base + ' ' + input : input;
}

export async function financialView(
  db: Database,
  query: Query,
  today: string,
  fields: string,
  question = '',
) {
  const q = (k: string) => String(query[k] ?? '').slice(0, 450);
  if (question) question = followUp(question, q('previous'));
  const w = norm(question);
  const taxNames = w.match(/\b(ICMS|DIFAL|ISSQN|ISS|PIS|COFINS|IRPJ|CSLL|IRRF|IPTU)\b/g) || [];
  if (taxNames.length > 1 && taxNames.join(' ') !== 'PIS COFINS')
    return { error: 'Consulte um tributo por vez.' };
  const taxName = question ? taxNames.join(' ') : q('taxName');
  const [from, to] = question
    ? period(question, today)
    : [q('from') || monthStart(today), q('to') || end(today)];
  if (!valid(from) || !valid(to) || from > to || Date.parse(to) - Date.parse(from) > 365 * 86400000)
    return { error: 'Informe um período válido de até 366 dias.' };
  const snapshot = (await db.get("SELECT value FROM finance_meta WHERE key='current_snapshot'"))?.value || '';
  if (q('snapshot') && q('snapshot') !== snapshot) return { error: 'A base mudou. Atualize o painel.' };
  const all = await load(db, fields, +to.slice(0, 4), today, snapshot);
  if (
    ((await db.get("SELECT value FROM finance_meta WHERE key='current_snapshot'"))?.value || '') !== snapshot
  )
    return { error: 'Sincronização concluída. Atualize a consulta.' };
  let operation = q('operation'),
    store = q('store'),
    kind = q('kind'),
    scope = q('basis') === 'store' ? 'store' : 'all';
  const operations = ['SAMSUNG', 'TIM', 'MOTOROLA', 'CORPORATIVO / OUTROS'];
  const stores = [...new Set(all.filter((x) => x.bucket === 'Operacional').map((x) => x.store))].sort(
    (a, b) => b.length - a.length,
  );
  const request: Record<string, string> = { from, to, snapshot };
  if (question) {
    if (
      /\b(SEGUNDA|TERCA|QUARTA|QUINTA|SEXTA|SABADO|DOMINGO|TRIMESTRE|SEMESTRE|QUINZENA)\b/.test(w) ||
      /\d{4}-\d{2}-\d{2}/.test(question)
    )
      return { error: 'Use datas no formato DD/MM/AAAA ou um intervalo entre duas datas.' };
    if (
      /PAGAMENTO|\b(PAGOS?|PAGAS|FOI PAGA|JA PAGA|PAGOU|BAIXA|QUITAD[OA]S?)\b|RECEBER|FATURAMENTO|SALDO|LUCRO|VENDA/.test(
        w,
      )
    )
      return {
        error: 'Aqui consulto gastos por vencimento. Pergunte, por exemplo, “Quanto vence nesta semana?”',
      };
    if (
      !taxName &&
      !/VENC|PAGAR|CONTAS|LOJA|FILIAL|UNIDADE|CATEGORIA|BOLETO|LANCAMENTO|PARCELA|GAST|DESPES|IMPOST|TRIBUT|ENERGIA|ALUG|CONDOM|INTERNET|TELEFON|FORNECEDOR|TITULO|FATURA|OBRIGAC|CUSTO|COMPROMISSO|DESEMBOLSO/.test(
        w,
      )
    )
      return { error: 'Consulte vencimentos, fornecedores ou despesas por período, operação e categoria.' };
    const brands = operations.slice(0, 3).filter((v) => w.split(' ').includes(v));
    const found = Object.entries({
      ALUGUEL: /ALUG|CONDOM/,
      ENERGIA: /ENERGIA|ELETRICA/,
      INTERNET: /INTERNET/,
      TELEFONIA: /TELEFON/,
      IMPOSTOS: /IMPOST|TRIBUT|\b(ICMS|DIFAL|ISSQN|ISS|PIS|COFINS|IRPJ|CSLL|IRRF|IPTU)\b/,
    }).filter(([, r]) => r.test(w));
    if (brands.length > 1 || found.length > 1 || months.filter((m) => w.split(' ').includes(m)).length > 1)
      return { error: 'Consulte uma operação, uma categoria e um período por pergunta.' };
    operation = brands[0] || '';
    kind = found[0]?.[0] || '';
    store = stores.find((s) => (' ' + w + ' ').includes(' ' + norm(s) + ' ')) || '';
    if (
      !store &&
      w.includes('LOJA ') &&
      !/POR LOJA|QUAL LOJA|QUE LOJA|MAIOR|MENOR|MAIS|MENOS|BARAT|CARA/.test(w)
    ) {
      const matches = stores.filter(
        (s) =>
          (!operation || s.startsWith(operation + ' ')) &&
          (' ' + w + ' ').includes(' ' + norm(s).split(' ').slice(1).join(' ') + ' '),
      );
      if (matches.length !== 1) return { error: 'Informe o nome completo da unidade, por exemplo TIM CNB.' };
      store = matches[0]!;
    }
    if (kind || store || /OPERACIONA|LOJAS?|UNIDADE|FILIAL/.test(w)) scope = 'store';
  }
  const charge = question
    ? kind !== 'ALUGUEL' || (/ALUG/.test(w) && /CONDOM/.test(w))
      ? ''
      : /CONDOM/.test(w)
        ? 'condo'
        : /COMPLEMENT/.test(w)
          ? 'extra'
          : /DOBRAD/.test(w)
            ? 'double'
            : /REGULAR|BASE|NORMAL|FIXO|MENOR|MAIOR|BARAT|MAIS|MENOS|CARA|CARO|RANKING/.test(w)
              ? 'base'
              : 'rent'
    : q('charge');
  const chargeLabel = (
    {
      base: 'Aluguel regular',
      condo: 'Condomínio',
      rent: 'Aluguel',
      extra: 'Aluguel complementar',
      double: 'Aluguel dobrado',
    } as Record<string, string>
  )[charge];
  const matchesCharge = (x: Line) => {
    if (!charge) return true;
    if (charge === 'condo') return x.subtype === 'Condomínio';
    if (x.subtype !== 'Aluguel') return false;
    const d = norm(x.description || '');
    return charge === 'extra'
      ? /COMPLEMENT/.test(d)
      : charge === 'double'
        ? /DOBRAD/.test(d)
        : charge === 'rent' || !/COMPLEMENT|DOBRAD/.test(d);
  };
  Object.assign(request, { operation, kind, store, basis: scope, charge, taxName });
  const filtered = all.filter(
    (x) =>
      (scope !== 'store' || x.bucket === 'Operacional') &&
      (!operation || x.operation === operation) &&
      (!store || x.store === store) &&
      (!kind || x.kind === kind) &&
      (!taxName || norm(x.subtype) === taxName) &&
      matchesCharge(x),
  );
  const slice = (a: string, b: string) =>
    filtered.filter((x) => x.due_date && x.due_date >= a && x.due_date <= b);
  const rows = slice(from, to);
  if (q('detail')) {
    const key = q('group');
    if (key && !groupKeys.includes(key)) return { error: 'Agrupamento inválido.' };
    const needle = norm(q('search'));
    const items = rows.filter(
      (x) =>
        (!q('titleId') || x.id === q('titleId')) &&
        (!key || name(x, key) === q('value')) &&
        (!q('fixed') || x.recurring) &&
        (!needle ||
          norm(
            [
              x.invoice,
              x.description,
              x.store,
              x.supplier,
              x.category,
              x.supplier_cnpj,
              x.invoice_month,
              x.operation,
              x.source,
            ].join(' '),
          ).includes(needle)),
    );
    const order = q('sort') || 'amount_cents',
      dir = q('desc') ? -1 : 1;
    const collator = new Intl.Collator('pt-BR', { numeric: true });
    items.sort((a, b) => {
      const k = Object.prototype.hasOwnProperty.call(a, order) ? (order as keyof Line) : 'id';
      return dir * collator.compare(String(a[k] ?? ''), String(b[k] ?? '')) || a.id.localeCompare(b.id);
    });
    const page = Math.max(1, Math.floor(Number(q('page')) || 1));
    return {
      total: items.length,
      amountCents: sum(items),
      rows: items.slice((page - 1) * 30, page * 30).map((x) => ({
        ...x,
        recurring: !!x.recurring,
        alerts: JSON.parse(x.alerts_json),
        alerts_json: undefined,
      })),
    };
  }
  if (!question && q('calendar')) return { snapshot, days: group(rows, 'due_date') };
  const total = sum(rows);
  if (question) {
    const single = /\b(TITULO|FATURA|BOLETO|NOTA|LANCAMENTO|PARCELA)S?\b/.test(w);
    const ranking = /FORNECEDOR/.test(w)
      ? 'vendor'
      : /LOJAS?|UNIDADES?|FILIA(IS|L)/.test(w) && !store
        ? 'store'
        : /OPERAC/.test(w) && !operation
          ? 'operation'
          : /CATEGORIA/.test(w)
            ? 'category'
            : kind && !store
              ? 'store'
              : store && kind
                ? 'vendor'
                : 'category';
    const dimension: Record<string, string> = {
      store: 'loja',
      vendor: 'fornecedor',
      operation: 'operação',
      category: 'categoria',
    };
    const change = /AUMENT|DIMIN|CRESC|VARIA|CAIU|CAIR|REDUZ|SUBI|MUDOU|COMPAR|QUEDA|ENCAR(ECE|ECER)/.test(w);
    const low = /MENOR|MENOS|BARAT|MAIS BAIX/.test(w);
    const high = /MAIOR|MAIS|CAR[OA]\b|TOP |RANKING/.test(w);
    const ranked = low || high;
    const periodLabel = br(from) + ' a ' + br(to);
    const scopeLabel = [
      store || operation,
      taxName || chargeLabel || kinds[kind],
      scope === 'store' ? 'Gastos por loja' : 'Todos os títulos',
    ]
      .filter(Boolean)
      .join(' · ');
    const result = {
      resolved: question,
      answer: '',
      label: scopeLabel + ' · ' + periodLabel,
      periodLabel,
      scopeLabel,
      params: request,
      headline: '',
      amount: 0 as number | null,
      note: '',
      count: rows.length,
      items: [] as { label: string; amount: number; note?: string }[],
    };
    const finish = () => {
      result.answer = [
        result.headline,
        result.amount === null ? '' : money(result.amount),
        result.note,
        ...result.items.map((i) => i.label + ' · ' + money(i.amount)),
      ]
        .filter(Boolean)
        .join(' — ');
      return result;
    };
    if (!rows.length) {
      if (taxName)
        result.note = 'A busca usa a classificação exata do tributo. Guias conjuntas ficam separadas.';
      result.headline = 'Nenhum lançamento encontrado';
      result.amount = null;
      return finish();
    }
    const groups = group(rows, ranking);
    if (change) {
      const annual = from.endsWith('-01-01') && to.endsWith('-12-31');
      if (!annual && !(from === monthStart(from) && to === end(from)))
        return { error: 'Para comparar, indique um mês ou ano completo.' };
      const prior = monthStart(from, annual ? -12 : -1);
      const previous = slice(prior, add(from, -1));
      if (!previous.length) {
        result.headline = 'Sem base para comparação';
        result.amount = null;
        result.note = 'Não encontrei lançamentos no período anterior.';
        return finish();
      }
      const diffs = compare(rows, previous, ranking);
      const sign = /DIMIN|CAIU|QUEDA|CAIR|REDUZ/.test(w) ? -1 : /SUBI|AUMENT|CRESC/.test(w) ? 1 : 0;
      const drivers = diffs.filter((x) => (sign ? Math.sign(x.delta) === sign : x.delta !== 0)).slice(0, 5);
      result.headline =
        sign > 0 ? 'Maiores altas' : sign < 0 ? 'Maiores quedas' : 'Variações por ' + dimension[ranking];
      result.amount = null;
      result.items = drivers.map((x) => ({
        label: x.label,
        amount: x.delta,
        note: !x.count || !x.oldCount ? 'Em apenas um período' : money(x.prior!) + ' → ' + money(x.total!),
      }));
      result.note =
        (drivers.length ? '' : 'Nenhuma variação nessa direção. ') +
        'Variação total de ' +
        money(total - sum(previous)) +
        ' frente a ' +
        br(prior) +
        ' – ' +
        br(add(from, -1)) +
        '.';
      const top = drivers[0];
      if (top && ranking !== 'vendor') {
        const match = (x: Line) => name(x, ranking) === top.key;
        const vendor = compare(rows.filter(match), previous.filter(match), 'vendor').find(
          (v) => Math.sign(v.delta) === Math.sign(top.delta),
        );
        if (vendor)
          result.note +=
            ' Em ' +
            top.label +
            ', o maior impacto veio de ' +
            vendor.label +
            ' (' +
            money(vendor.delta) +
            ').';
      }
      return finish();
    }
    if (ranked) {
      const entries = single
        ? rows.map((x) => ({
            key: x.id,
            label: x.supplier + ' · ' + br(x.due_date!),
            total: x.amount_cents,
            count: 1,
          }))
        : groups;
      const sorted = entries.sort(
        (a, b) => (low ? 1 : -1) * (a.total - b.total) || a.label.localeCompare(b.label, 'pt-BR'),
      );
      const first = sorted[0]!;
      const number = Number(
        w.match(/\b(\d{1,2}) (?:LOJAS|MAIORES|MENORES|CATEGORIAS|FORNECEDORES|DESPESAS)/)?.[1] ||
          w.match(/TOP (\d{1,2})/)?.[1] ||
          (/QUAIS|RANKING|MAIORES|MENORES/.test(w) ? 5 : 1),
      );
      result.headline = first.label;
      result.amount = first.total;
      result.count = first.count;
      if (single) request.titleId = first.key;
      else Object.assign(request, { group: ranking, value: first.key });
      result.note =
        (low ? 'Menor' : 'Maior') + ' valor ' + (single ? 'individual' : 'por ' + dimension[ranking]) + '.';
      if (!single && total > 0 && ranking === 'category')
        result.note +=
          ' ' +
          ((100 * first.total) / total).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) +
          '% de ' +
          money(total) +
          ' no período.';
      if (number > 1)
        result.items = sorted
          .slice(1, Math.min(10, number))
          .map((x) => ({ label: x.label, amount: x.total }));
      const ties = sorted.filter((x) => x.total === first.total).length;
      if (ties > 1) result.note += ' Empate entre ' + ties + ' resultados.';
      if (charge === 'base')
        result.note +=
          ' Exclui condomínio, complementos e aluguel dobrado. Valores por vencimento, sem inferir o preço do contrato.';
      return finish();
    }
    result.headline = 'Total por vencimento';
    result.amount = total;
    result.items = groups.slice(0, 3).map((x) => ({ label: x.label, amount: x.total }));
    if (charge === 'rent')
      result.note = 'Inclui aluguel complementar e dobrado. Exclui condomínio e cobranças mistas.';
    return finish();
  }
  const fixed = rows.filter((x) => x.recurring);
  const mode = q('compare') === 'annual' ? 'annual' : q('compare') === 'ytd' ? 'ytd' : 'monthly';
  const year = from.slice(0, 4);
  const start = mode === 'ytd' ? year + '-01-01' : monthStart(from);
  const finish = end(from);
  const old = mode === 'monthly' ? monthStart(from, -1) : monthStart(start, -12);
  const oldEnd = mode === 'monthly' ? add(start, -1) : end(monthStart(finish, -12));
  const current = slice(start, finish),
    previous = slice(old, oldEnd);
  const dimension = scope === 'store' ? 'kind' : 'category';
  const changes = compare(current, previous, dimension).map((x) => {
    const match = (r: Line) => name(r, dimension) === x.key;
    const a = current.filter(match),
      b = previous.filter(match);
    const drivers = compare(a, b, 'vendor');
    const driver = drivers.find((v) => Math.sign(v.delta) === Math.sign(x.delta)) || drivers[0];
    const unit = compare(a, b, 'store').find((v) => Math.sign(v.delta) === Math.sign(x.delta));
    return { ...x, driver, unit };
  });
  const analysis = {
    start,
    finish,
    old,
    oldEnd,
    dimension,
    current: sum(current),
    previous: sum(previous),
    available: !!current.length && !!previous.length,
    changes,
  };
  if (q('insight')) {
    if (!analysis.available)
      return { message: 'Faltam lançamentos para comparar estes períodos.', ai: false };
    const picks = [changes.find((x) => x.delta > 0), changes.find((x) => x.delta < 0)].filter((x) => !!x);
    if (!picks.length) return { message: 'Não houve variação entre os períodos.', ai: false };
    const signal = picks.map((x, i) => ({
      id: 'C' + i,
      direction: x.delta > 0 ? 'alta' : 'queda',
      presence: !x.count ? 'ausente' : !x.oldCount ? 'nova' : 'ambos',
      volume: Math.sign(x.count - x.oldCount),
      concentrated: Math.abs(x.driver?.delta || 0) >= 0.65 * Math.abs(x.delta),
    }));
    const choices = signal.flatMap((s) => ['VOLUME', 'FORNECEDOR', 'COBERTURA'].map((v) => s.id + '_' + v));
    const decision = await clark(
      'Clark, priorize uma investigação de despesas. Se faltar um período priorize COBERTURA, se concentrada FORNECEDOR, se mudou quantidade VOLUME. Em empate priorize alta. ' +
        JSON.stringify(signal),
      choices,
    );
    const focus = picks[decision.startsWith('C1') ? 1 : 0]!;
    const volumeImpact =
      focus.oldCount && focus.prior
        ? Math.round((focus.prior * (focus.count - focus.oldCount)) / focus.oldCount)
        : 0;
    const evidence =
      focus.count && focus.oldCount && focus.total != null && focus.prior != null
        ? ' Ao valor médio anterior, a mudança de quantidade explica ' +
          money(volumeImpact) +
          ' da diferença. O efeito do valor médio foi de ' +
          money(focus.delta - volumeImpact) +
          '.'
        : '';
    const tip =
      focus.key === 'A DEFINIR'
        ? 'Confira a classificação das notas antes de atribuir a variação a um tipo de gasto.'
        : !focus.count || !focus.oldCount
          ? 'Confira se o calendário de lançamentos está completo nos dois períodos.'
          : decision.endsWith('VOLUME')
            ? 'Compare as quantidades e os valores médios das faturas.'
            : 'Confira as faturas do fornecedor com maior impacto nessa direção.';
    const supplier = focus.driver
      ? ' ' + focus.driver.label + ' contribuiu com ' + money(focus.driver.delta) + '.'
      : '';
    return { message: focus.label + ' · ' + tip + supplier + evidence, ai: !!decision };
  }
  return {
    snapshot,
    total,
    count: rows.length,
    analysis,
    operations: group(rows, 'operation'),
    sources: group(rows, 'source'),
    categories: group(rows, 'category'),
    suppliers: group(rows, 'vendor'),
    units: group(rows, 'store'),
    days: group(rows, 'due_date').sort((a, b) => a.key.localeCompare(b.key)),
    fixed: group(fixed, 'fixed'),
    fixedCount: fixed.length,
    fixedTotal: sum(fixed),
    fixedPast: sum(fixed.filter((x) => x.due_date! < today)),
    fixedFuture: sum(fixed.filter((x) => x.due_date! >= today)),
    stores: stores.filter((s) => !operation || s.startsWith(operation + ' ')),
    operationsAvailable: operations,
  };
}
