import { useState, useEffect, type ReactNode, type CSSProperties } from 'react';
import { Building2, Phone, Wifi, Zap, Landmark, ReceiptText, X } from 'lucide-react';
import { financeGet, moneyBR, dateBR, type FinanceTitle } from '../lib/financeiroApi';
import './FinanceExpenseInsights.css';
export type ExpenseView = 'recurring' | 'rent' | 'store' | 'tax';
const modes = { recurring: 'FIXED', rent: 'RENT', store: 'STORE', tax: 'TAX' };
const titles = {
  recurring: 'Despesas recorrentes',
  rent: 'Aluguéis e condomínios',
  store: 'Gastos por loja',
  tax: 'Impostos e encargos',
};
const names: Record<string, string> = {
  ALUGUEL: 'Aluguel / condomínio',
  ENERGIA: 'Energia elétrica',
  INTERNET: 'Internet',
  TELEFONIA: 'Telefonia',
  IMPOSTOS: 'Impostos',
  ENCARGOS: 'Encargos',
};
const icons: Record<string, typeof Zap> = {
  ALUGUEL: Building2,
  ENERGIA: Zap,
  INTERNET: Wifi,
  TELEFONIA: Phone,
  IMPOSTOS: Landmark,
};
const months = 'Jan Fev Mar Abr Mai Jun Jul Ago Set Out Nov Dez'.split(' ');
const fiscalName = (m?: string) => (m ? m.slice(5) + '/' + m.slice(0, 4) : '—');
const pct = (v?: number | null) =>
  v == null ? '—' : v.toLocaleString('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' }) + '%';
const amount = (n?: number | null) => moneyBR(n);
type Metrics = {
  name: string;
  total: number;
  months: number;
  current: number | null;
  open: number;
  late: number;
  paid: number;
  avg: number | null;
  mom: number | null;
  yoy: number | null;
  series: (number | null)[];
};
type Report = {
  snapshot: string;
  asOf: string;
  options: { operation: string; store: string }[];
  kinds: string[];
  contracts: string[];
  fiscal: string[];
  stats: Metrics;
  totals: Record<string, number>;
  categories: Metrics[];
  stores: Metrics[];
  vendors: Metrics[];
  operations: Metrics[];
  types: Metrics[];
  linked: Metrics[];
  competence: Metrics[];
  notes: string[];
  reasons: { name: string; count: number; total: number }[];
  audit: { name: string; count: number; total: number }[];
  legacy: number;
  duplicates: number;
};
type Params = Record<string, string | number>;
type Item = FinanceTitle & { reason: string; subtype: string; duplicate: boolean };
const columns: [keyof Item, string][] = [
  ['due_date', 'Vencimento'],
  ['amount_cents', 'Valor'],
  ['subtype', 'Categoria'],
  ['store', 'Loja'],
  ['supplier', 'Fornecedor'],
  ['invoice', 'Número da NF'],
  ['installment', 'Parcela'],
];
type Pair = { name: string; before: number | null; after: number | null };
type Comparison = { total: Pair; categories: (Pair & { units: Pair[] })[] };
const monthNames =
  'Janeiro Fevereiro Março Abril Maio Junho Julho Agosto Setembro Outubro Novembro Dezembro'.split(' ');
const yearColor = (y: number, selected: number) =>
  y === 2026 || (selected !== 2027 && y === selected) ? 'var(--exec-orange,#f17832)' : '#b8c8e4';
type RenderClark = (context: { label: string; ask: (q: string) => string }) => ReactNode;
function readComparison(q: string, report: Comparison, y: number) {
  const normalize = (v: string) =>
    v
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim();
  const w = ' ' + normalize(q) + ' ';
  const label = (r: Pair) => names[r.name] || r.name;
  const describe = (r: Pair) =>
    label(r) +
    ' · ' +
    (y - 1) +
    ' ' +
    amount(r.before) +
    ' → ' +
    y +
    ' ' +
    amount(r.after) +
    (r.before != null && r.after != null
      ? ' (' + (r.after > r.before ? '+' : '') + amount(r.after - r.before) + ')'
      : '');
  const sorted = report.categories
    .filter((r) => r.after != null && r.before != null)
    .sort((a, b) => b.after! - b.before! - (a.after! - a.before!));
  const matches = report.categories.filter((r) =>
    [r.name, label(r)].some((n) => w.includes(' ' + normalize(n) + ' ')),
  );
  if (matches.length === 1) {
    const cat = matches[0]!;
    const unit = cat.units.filter((u) => u.after != null).sort((a, b) => b.after! - a.after!)[0];
    return (
      describe(cat) +
      (unit
        ? ' · Maior valor em ' +
          y +
          ' em ' +
          (unit.name || 'títulos sem loja vinculada') +
          ' (' +
          amount(unit.after) +
          ').'
        : '')
    );
  }
  if (matches.length > 1) return matches.map(describe).join('\n');
  if (/CATEGORIA|GASTOS|DESPESAS|MAIOR ALTA|MAIOR QUEDA/.test(w)) {
    const down = /CAIU|CAIR|DIMIN|QUEDA|REDUZ/.test(w);
    const selected = down
      ? sorted.filter((r) => r.after! < r.before!).reverse()
      : /SUBI|AUMENT|ALTA|CRESC/.test(w)
        ? sorted.filter((r) => r.after! > r.before!)
        : report.categories;
    return (
      selected.slice(0, 3).map(describe).join('\n') ||
      'Nenhuma categoria com valores nos dois anos apresentou essa variação.'
    );
  }
  if (/TOTAL/.test(w)) return describe(report.total);
  return 'Pergunte pelo total, pelas maiores altas ou quedas, ou use o nome da categoria como aparece na tabela.';
}
function CompareMonth({
  renderClark,
  params,
  close,
  open,
}: {
  renderClark: RenderClark;
  params: Params;
  close: () => void;
  open: (label: string, scope: string, extra: Params) => void;
}) {
  const [report, setReport] = useState<Comparison | null>(null);
  const [error, setError] = useState('');
  const [expanded, toggle] = useState('');
  const year = Number(params.year),
    month = Number(params.month),
    title = monthNames[month - 1];
  useEffect(() => {
    const ctrl = new AbortController();
    financeGet<Comparison>('expense-analytics', { ...params, compareMonth: 1 }, ctrl.signal)
      .then((x) => {
        if (!ctrl.signal.aborted) {
          if (!x.categories) throw Error('Atualize o módulo financeiro do servidor.');
          setReport(x);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      });
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.fx-drawer,.fc-compare .fc-chat')) close();
    };
    window.addEventListener('keydown', escape);
    return () => {
      ctrl.abort();
      window.removeEventListener('keydown', escape);
    };
  }, [params]);
  function cells(row: Pair, category?: string, unit = false) {
    const { before, after } = row;
    const diff = before == null || after == null ? null : after - before;
    return (
      <>
        {([before, after] as const).map((n, i) => {
          const y = year - 1 + i,
            period = y + '-' + String(month).padStart(2, '0');
          const label = [
            title + ' de ' + y,
            category && (names[category] || category),
            unit && (row.name || 'Sem loja'),
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <button
              className="fc-price"
              key={y}
              disabled={n == null}
              aria-label={label + ' ' + amount(n)}
              onClick={() =>
                open(label, 'period', {
                  ...params,
                  period,
                  ...(category ? { group: 'subtype', value: category } : {}),
                  ...(unit ? { unitName: row.name || '__none__' } : {}),
                })
              }
            >
              {n == null ? '—' : amount(n)}
            </button>
          );
        })}
        <span className="fc-delta" data-dir={diff == null ? '' : diff > 0 ? 'up' : diff < 0 ? 'down' : ''}>
          {diff == null ? '—' : (diff > 0 ? '+' : '') + amount(diff)}
          {diff != null && before != null && before > 0 && <small>{pct((100 * diff) / before)}</small>}
        </span>
      </>
    );
  }
  return (
    <div className="fx-overlay fc-compare" role="dialog" aria-modal="true" aria-label="Comparativo mensal">
      <section>
        <header>
          <div>
            <small>DESPESAS POR VENCIMENTO</small>
            <h2>
              {title} ·{' '}
              {titles[Object.keys(modes).find((k) => modes[k as ExpenseView] === params.mode) as ExpenseView]}
            </h2>
            <p>
              {[
                params.operation,
                params.store,
                names[String(params.kind)],
                params.vendor,
                params.fiscal && 'Mês NF ' + fiscalName(String(params.fiscal)),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <div className="fc-tools">
            {report &&
              renderClark({
                label: title + ' · ' + (year - 1) + ' × ' + year,
                ask: (q) => readComparison(q, report, year),
              })}
            <button aria-label="Fechar comparativo" autoFocus onClick={close}>
              <X size={20} />
            </button>
          </div>
        </header>
        {report ? (
          <>
            <p className="fc-guide">
              Abra uma categoria para ver as lojas ou selecione um valor para consultar os vencimentos.
            </p>
            <div className="fc-grid fc-labels">
              <span>Categoria</span>
              {[year - 1, year].map((y) => (
                <span key={y}>
                  <i style={{ background: yearColor(y, year) }} />
                  {y}
                </span>
              ))}
              <span>Variação</span>
            </div>
            <div className="fc-grid fc-total">
              <b>Total do mês</b>
              {cells(report.total)}
            </div>
            {report.categories.map((row) => (
              <div key={row.name} className="fc-group">
                <div className="fc-grid">
                  <button
                    className="fc-name"
                    aria-expanded={expanded === row.name}
                    onClick={() => toggle(expanded === row.name ? '' : row.name)}
                  >
                    <span>{expanded === row.name ? '−' : '+'}</span>
                    {names[row.name] || row.name}
                  </button>
                  {cells(row, row.name)}
                </div>
                {expanded === row.name &&
                  row.units.map((u) => (
                    <div key={u.name} className="fc-grid fc-unit">
                      <span>{u.name || 'Sem loja vinculada'}</span>
                      {cells(u, row.name, true)}
                    </div>
                  ))}
              </div>
            ))}
            {!report.categories.length && <p>Nenhuma despesa neste mês nos dois anos.</p>}
          </>
        ) : (
          <p>{error || 'Carregando comparativo…'}</p>
        )}
      </section>
    </div>
  );
}

export function Detail({
  back,
  label,
  params,
  close,
  open,
}: {
  back?: boolean;
  label: string;
  params: Params;
  close: () => void;
  open: (row: FinanceTitle) => void;
}) {
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(''),
    [sort, setSort] = useState('due_date'),
    [desc, setDesc] = useState(false);
  const [data, set] = useState<{ rows: Item[]; amountCents: number; total: number } | null>(null),
    [err, setError] = useState('');
  useEffect(() => {
    const ctrl = new AbortController();
    set(null);
    setError('');
    const timer = setTimeout(
      () =>
        financeGet<NonNullable<typeof data>>(
          params.detail ? 'financial-view' : 'expense-analytics',
          { ...params, page, search, sort, desc: desc ? '1' : '' },
          ctrl.signal,
        )
          .then((x) => {
            if (!ctrl.signal.aborted) set(x);
          })
          .catch((e) => {
            if (!ctrl.signal.aborted) setError(e.message);
          }),
      180,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [params, page, search, sort, desc]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.tf-fin-modal')) close();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [close]);
  return (
    <div className="fx-overlay" onClick={close}>
      <section
        className="fx-drawer"
        role="dialog"
        aria-label={label}
        style={{ width: '100%', overflow: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <div>
            {back && (
              <button className="fc-back" onClick={close}>
                ‹ Voltar ao comparativo
              </button>
            )}
            <span>TÍTULOS E PARCELAS</span>
            <h3>{label}</h3>
            <strong>
              {data ? amount(data.amountCents) + ' · ' + data.total + ' títulos' : err || 'Consultando…'}
            </strong>
          </div>
          <button aria-label="Fechar" onClick={close}>
            <X />
          </button>
        </header>
        <div className="fx-drawer-toolbar">
          <input
            style={{ padding: 9, border: '1px solid #dde5ef', borderRadius: 8 }}
            placeholder="NF, fornecedor, loja…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <button disabled={page === 1} onClick={() => setPage(page - 1)}>
            Anterior
          </button>
          <span>
            {page} / {Math.max(1, Math.ceil((data?.total || 0) / 30))}
          </span>
          <button disabled={!data || page * 30 >= data.total} onClick={() => setPage(page + 1)}>
            Próxima
          </button>
        </div>
        <div className="fx-vendors-table" style={{ overflow: 'auto', minHeight: 180 }}>
          <table style={{ whiteSpace: 'nowrap' }}>
            <thead style={{ position: 'sticky', top: 0 }}>
              <tr>
                <th>Detalhes</th>
                {columns.map(([k, n]) => (
                  <th key={k}>
                    <button
                      onClick={() => {
                        setDesc(k === sort && !desc);
                        setSort(k);
                        setPage(1);
                      }}
                    >
                      {n} {sort === k ? (desc ? '↓' : '↑') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.rows.map((x) => (
                <tr key={x.id}>
                  <td>
                    <button
                      onClick={() => {
                        open(x);
                      }}
                    >
                      Abrir
                    </button>
                    {x.duplicate ? ' · Possível duplicidade' : ''}
                  </td>
                  {columns.map(([k]) => (
                    <td key={k}>
                      {k === 'amount_cents'
                        ? amount(x.amount_cents)
                        : k === 'invoice_month'
                          ? fiscalName(x.invoice_month)
                          : k.endsWith('_date')
                            ? dateBR(String(x[k]))
                            : String(x[k] || '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
export default function FinanceExpenseInsights({
  renderClark,
  view,
  today,
  version,
  onOpenTitle,
}: {
  renderClark: RenderClark;
  view: ExpenseView;
  today: string;
  version: number;
  onOpenTitle: (row: FinanceTitle) => void;
}) {
  const [year, setYear] = useState(+today.slice(0, 4)),
    [month, setMonth] = useState(+today.slice(5, 7)),
    [operation, setOperation] = useState(''),
    [store, setStore] = useState(''),
    [kind, setKind] = useState(''),
    [vendor, setVendor] = useState(''),
    [fiscal, setFiscal] = useState('');
  const [loading, setLoading] = useState(true);
  const [report, setReport] = useState<Report | null>(null),
    [error, setError] = useState(''),
    [detail, setDetail] = useState<{ label: string; params: Params } | null>(null);
  const [comparison, setComparison] = useState<Params | null>(null);
  const compareMonth = (n: number) =>
    setComparison({ ...params, month: n, snapshot: report?.snapshot || '' });
  const params = { mode: modes[view], year, month, operation, store, kind, vendor, fiscal };
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError('');
    setDetail(null);
    setComparison(null);
    financeGet<Report>('expense-analytics', params, ctrl.signal)
      .then((x) => {
        if (!ctrl.signal.aborted) {
          if (!x.stats) throw new Error('Atualize o backend financeiro.');
          setReport(x);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          setReport(null);
          setError(e.message);
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [year, month, operation, store, kind, vendor, fiscal, view, version]);
  const open = (label: string, scope: string, extra: Params = {}) =>
    setDetail({ label, params: { ...params, scope, snapshot: report?.snapshot || '', ...extra } });
  const changeStore = (v: string) => {
    setStore(v);
    setVendor('');
    setFiscal('');
  };
  const changeOperation = (v: string) => {
    setOperation(v);
    changeStore('');
  };
  const filter = (
    label: string,
    value: string,
    options: string[],
    set: (v: string) => void,
    display = (v: string) => v,
  ) => (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">Todos</option>
        {options.map((v) => (
          <option key={v} value={v}>
            {display(v)}
          </option>
        ))}
      </select>
    </label>
  );
  const t = report?.totals || {},
    s = report?.stats;
  const max = Math.max(1, ...(s?.series || []).map((v) => v || 0));
  const link = (scope: string, label: string) => (
    <button key={scope} className="fx-break-row" onClick={() => open(label, scope)}>
      <span>{label}</span>
      <strong>{amount(t[scope])}</strong>
    </button>
  );
  const table = (label: string, group: string, items: Metrics[]) =>
    items.length > 0 && (
      <details className="fx-panel tf-expand">
        <summary>
          {label} · {items.length}
        </summary>
        <div className="fx-vendors-table" style={{ maxHeight: 370, overflow: 'auto' }}>
          <table>
            <thead style={{ position: 'sticky', top: 0 }}>
              <tr>
                {[label, 'Ano', 'Mês', 'Média', 'Δ mensal', 'Δ anual'].map((n) => (
                  <th key={n}>{n}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((r) => {
                const name =
                  group === 'invoice_month'
                    ? fiscalName(r.name)
                    : (group === 'bucket' && r.name === 'Operacional' ? 'Tributo da loja' : names[r.name]) ||
                      r.name ||
                      'Sem identificação';
                const val = (scope: string, v: number | null) => (
                  <td>
                    <button disabled={v == null} onClick={() => open(name, scope, { group, value: r.name })}>
                      {amount(v)}
                    </button>
                  </td>
                );
                return (
                  <tr key={r.name}>
                    <td>
                      {group === 'store' && r.name ? (
                        <button onClick={() => changeStore(r.name)}>{name}</button>
                      ) : group === 'vendor' ? (
                        <button onClick={() => setVendor(r.name)}>{name}</button>
                      ) : (
                        name
                      )}
                    </td>
                    {val('year', r.months ? r.total : null)}
                    {val('month', r.current)}
                    <td>{amount(r.avg)}</td>
                    <td>{pct(r.mom)}</td>
                    <td>{pct(r.yoy)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    );
  return (
    <div className="fx-root">
      <section className="fx-header">
        <div>
          <span className="fx-eyebrow">DIRETORIA · FINANCEIRO</span>
          <h2>{titles[view]}</h2>
          <p>
            Por vencimento · {months[month - 1]} / {year}
          </p>
        </div>
        <div className="fx-filters">
          {filter(
            'Operação',
            operation,
            [...new Set(report?.options.map((x) => x.operation))],
            changeOperation,
          )}
          {filter(
            'Loja',
            store,
            report?.options
              .filter((x) => !operation || x.operation === operation)
              .map((x) => x.store)
              .filter(Boolean) || [],
            changeStore,
          )}
          {view !== 'rent' && filter('Categoria', kind, report?.kinds || [], setKind, (v) => names[v] || v)}
          {filter('Fornecedor', vendor, report?.contracts || [], setVendor)}
          <label>
            Ano
            <select
              value={year}
              onChange={(e) => {
                setYear(+e.target.value);
                changeOperation('');
              }}
            >
              {Array.from({ length: 8 }, (_, i) => (
                <option key={i}>{2025 + i}</option>
              ))}
            </select>
          </label>
          <label>
            Mês
            <select value={month} onChange={(e) => setMonth(+e.target.value)}>
              {months.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          {filter('Mês NF', fiscal, report?.fiscal || [], setFiscal, fiscalName)}
          <button
            className="fx-clear"
            onClick={() => {
              changeOperation('');
              setKind('');
            }}
          >
            Limpar filtros
          </button>
        </div>
      </section>
      {error && <div className="fx-error">{error}</div>}
      {loading && !error && <div className="fx-info">Conferindo títulos…</div>}
      {!loading && report && s && (
        <>
          <div className="fx-kpi-grid">
            {[
              [
                'year',
                view === 'store' ? 'DESPESAS OPERACIONAIS' : 'VENCIMENTOS',
                year + ' · por vencimento',
              ],
              ['month', months[month - 1] + ' / ' + year, 'Despesas do mês'],
              ['ytd', 'Acumulado', 'Janeiro até ' + months[month - 1]],
              ['missing', 'Sem vencimento', 'Todas as datas · conferir'],
            ].map(([key, label, note]) => (
              <article key={key}>
                <span>{label}</span>
                <strong>
                  <button
                    style={{ color: 'inherit', font: 'inherit', textAlign: 'left' }}
                    onClick={() => open(label, key)}
                  >
                    {amount(key === 'month' ? s.current : key === 'year' && !s.months ? null : t[key])}
                  </button>
                </strong>
                <small>{note}</small>
              </article>
            ))}
          </div>
          {view === 'store' && (
            <div className="fx-info">
              Somente despesas vinculadas a uma loja. Cobranças mistas com fundo de promoção ficam em revisão.
            </div>
          )}
          {view !== 'rent' && (
            <div
              className="fx-category-grid"
              style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(200px,100%),1fr))' }}
            >
              {report.kinds.map((key, i) => {
                const r = report.categories.find((x) => x.name === key),
                  Icon = icons[key] || ReceiptText;
                return (
                  <button
                    key={key}
                    className={'fx-category-card' + (kind === key ? ' selected' : '')}
                    style={
                      {
                        '--fx-accent': ['#1648b8', '#db7922', '#1b907a', '#7151bd', '#b65528'][i],
                      } as CSSProperties
                    }
                    onClick={() =>
                      view === 'store'
                        ? open(names[key], 'year', { kind: key })
                        : setKind(kind === key ? '' : key)
                    }
                  >
                    <span className="fx-category-icon">
                      <Icon size={18} />
                    </span>
                    <span className="fx-category-title">{names[key]}</span>
                    <strong>{amount(r?.months ? r.total : null)}</strong>
                    <small>
                      {months[month - 1]} · {amount(r?.current)} · {pct(r?.mom)}
                    </small>
                    <span className="fx-card-action">
                      {view === 'store' ? 'Ver títulos' : 'Analisar evolução'} →
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="fx-main-grid">
            <section className="fx-panel fx-chart-panel">
              <div className="fx-panel-head">
                <div>
                  <span>EVOLUÇÃO MENSAL</span>
                  <h3>{names[kind] || store || titles[view]}</h3>
                  <p>
                    Média de {s.months} meses com lançamento {amount(s.avg)} · Δ mês {pct(s.mom)} · Δ anual{' '}
                    {pct(s.yoy)}
                  </p>
                </div>
              </div>
              <div className="fx-trend">
                <div className="fx-chart-legend">
                  {[year - 1, year].map((y) => (
                    <span key={y}>
                      <i style={{ background: yearColor(y, year) }} />
                      {y}
                    </span>
                  ))}
                </div>
                <svg viewBox="0 0 840 205" role="img" aria-label="Evolução por vencimento">
                  {s.series.map((v, i) => {
                    const j = i % 12,
                      y = year - (i < 12 ? 1 : 0),
                      m = y + '-' + String(j + 1).padStart(2, '0');
                    return (
                      <g key={m} onClick={() => compareMonth(j + 1)} style={{ cursor: 'pointer' }}>
                        <title>{fiscalName(m) + ' · ' + amount(v)}</title>
                        {v != null && (
                          <rect
                            x={j * 70 + (i < 12 ? 13 : 36)}
                            y={178 - (160 * v) / max}
                            width="20"
                            height={Math.max(2, (160 * v) / max)}
                            rx="3"
                            fill={yearColor(y, year)}
                          />
                        )}
                        {i >= 12 && (
                          <text x={j * 70 + 35} y="198" textAnchor="middle" fontSize="13" fill="#647995">
                            {months[j]}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
                <div className="fx-months">
                  {months.map((m, i) => (
                    <button key={m} title={amount(s.series[i + 12])} onClick={() => compareMonth(i + 1)}>
                      <strong>{m}</strong>
                      <span>
                        {s.series[i + 12] == null
                          ? '—'
                          : new Intl.NumberFormat('pt-BR', { notation: 'compact' }).format(
                              s.series[i + 12]! / 100,
                            )}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
            <section className="fx-panel">
              <div className="fx-panel-head">
                <div>
                  <span>
                    {months[month - 1]} · {year}
                  </span>
                  <h3>Vencimentos do mês</h3>
                </div>
              </div>
              <div className="fx-breakdown">
                {link('elapsed', 'Até ontem')}
                {link('currentDay', 'Hoje')}
                {link('upcoming', 'A partir de amanhã')}
              </div>
              <h4>Comparação</h4>
              <div className="fx-breakdown">
                {link('priorMonth', 'Mês anterior')}
                {link('priorYear', 'Mesmo mês do ano anterior')}
              </div>
            </section>
          </div>
          {report.notes.length > 0 && (
            <section className="fx-panel">
              <details>
                <summary>Variações e ausências para conferir ({report.notes.length})</summary>
                <p>
                  Por fornecedor e unidade · mediana de até seis meses anteriores, mínimo de três registros
                  mensais. Aumento não comprova reajuste.
                </p>
                {report.notes.map((n, i) => (
                  <p key={i}>{n}</p>
                ))}
              </details>
            </section>
          )}
          {view === 'tax' && (
            <div className="fx-info">
              Inclui obrigações corporativas e encargos identificados. DARF sem tributo identificado fica em
              revisão.
            </div>
          )}
          {view === 'tax' && table('Vínculo e encargos', 'bucket', report.linked)}
          {(view === 'rent' || view === 'tax') && table('Natureza', 'subtype', report.types)}
          {table('Operação', 'operation', report.operations)}
          {table('Loja', 'store', report.stores)}
          {table('Fornecedor', 'vendor', report.vendors)}
          {report.fiscal.length > 0 && table('Mês NF', 'invoice_month', report.competence)}
          {!!report.audit.length && (
            <details className="fx-panel tf-expand">
              <summary>Auditar classificação</summary>
              <div className="fx-panel-head">
                <div>
                  <span>AUDITORIA</span>
                  <h3>Conciliação com o cálculo anterior</h3>
                  <p>Antes, a emissão substituía o vencimento ausente. Os grupos abaixo são exclusivos.</p>
                </div>
              </div>
              <div className="fx-breakdown">
                {report.audit.map((r) => (
                  <button
                    key={r.name}
                    className="fx-break-row"
                    onClick={() => open(r.name, 'audit', { bucket: r.name })}
                  >
                    <span>
                      {r.name} · {r.count}
                    </span>
                    <strong>{amount(r.total)}</strong>
                  </button>
                ))}
                {linkLegacy()}
              </div>
              <details>
                <summary>Não classificada — revisão necessária</summary>
                <div className="fx-breakdown">
                  {report.reasons.map((r) => (
                    <button
                      className="fx-break-row"
                      key={r.name}
                      onClick={() =>
                        open(r.name, 'audit', { bucket: 'Revisão', group: 'reason', value: r.name })
                      }
                    >
                      <span>
                        {r.name} · {r.count}
                      </span>
                      <strong>{amount(r.total)}</strong>
                    </button>
                  ))}
                </div>
              </details>
              <button className="fx-clear" onClick={() => open('Possíveis duplicidades', 'duplicates')}>
                {report.duplicates} linhas com possível duplicidade · conferir
              </button>
            </details>
          )}
        </>
      )}
      {comparison && (
        <CompareMonth
          renderClark={renderClark}
          params={comparison}
          close={() => setComparison(null)}
          open={open}
        />
      )}
      {detail && <Detail back={!!comparison} {...detail} close={() => setDetail(null)} open={onOpenTitle} />}
    </div>
  );
  function linkLegacy() {
    return (
      <button className="fx-break-row" onClick={() => open('Base anterior', 'legacy')}>
        <span>Total anterior</span>
        <strong>{amount(report?.legacy)}</strong>
      </button>
    );
  }
}
