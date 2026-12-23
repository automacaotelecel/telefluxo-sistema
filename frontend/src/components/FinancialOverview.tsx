import { useEffect, useState } from 'react';
import {
  CalendarDays,
  ChevronRight,
  Layers3,
  Users,
  Repeat2,
  Send,
  X,
  SlidersHorizontal,
  FileText,
  Building2,
  Wallet,
} from 'lucide-react';
import { Detail } from './FinanceExpenseInsights';
import { financeGet, plusDays, moneyBR, dateBR, type FinanceTitle } from '../lib/financeiroApi';
import { API } from './tim/timApi';
import './FinancialOverview.css';
function ClarkAvatar({ small = false }: { small?: boolean }) {
  const iconSize = small ? 22 : 28;

  return (
    <div
      className={`
        relative flex shrink-0 items-center justify-center overflow-hidden
        ${small ? 'h-8 w-8 rounded-[11px]' : 'h-11 w-11 rounded-[14px]'}
        border border-slate-800 bg-[#07111f]
        shadow-[0_8px_22px_rgba(15,23,42,0.18)]
      `}
      aria-label="Clark IA"
    >
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path d="M18 7.5V10" stroke="#CBD5E1" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="18" cy="6.2" r="1.7" fill="#F97316" />

        <rect x="9.2" y="10.2" width="17.6" height="15.2" rx="5" stroke="#F8FAFC" strokeWidth="1.7" />

        <path d="M7.5 15V20.5" stroke="#64748B" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M28.5 15V20.5" stroke="#64748B" strokeWidth="1.5" strokeLinecap="round" />

        <circle cx="14.4" cy="17.1" r="1.65" fill="#F97316" />
        <circle cx="21.6" cy="17.1" r="1.65" fill="#F97316" />

        <path
          d="M14.3 21.3C15.5 22.1 16.7 22.5 18 22.5C19.3 22.5 20.5 22.1 21.7 21.3"
          stroke="#CBD5E1"
          strokeWidth="1.35"
          strokeLinecap="round"
        />

        <path d="M13.2 28H22.8" stroke="#334155" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M18 25.7V28" stroke="#334155" strokeWidth="1.5" strokeLinecap="round" />
      </svg>

      <span className="absolute bottom-1 right-1 h-2.5 w-2.5 rounded-full border-2 border-[#07111f] bg-emerald-500" />
    </div>
  );
}
type Params = Record<string, string | number>;
type Group = { label: string; key: string; count: number; total: number };
type Movement = {
  key: string;
  label: string;
  total: number | null;
  prior: number | null;
  delta: number;
  pct: number | null;
  count: number;
  oldCount: number;
};
type Report = {
  snapshot: string;
  count: number;
  total: number;
  operations: Group[];
  categories: Group[];
  units: Group[];
  suppliers: Group[];
  fixed: Group[];
  days: Group[];
  fixedCount: number;
  fixedTotal: number;
  fixedPast: number;
  fixedFuture: number;
  operationsAvailable: string[];
  stores: string[];
  analysis: {
    start: string;
    finish: string;
    old: string;
    oldEnd: string;
    current: number;
    previous: number;
    available: boolean;
    dimension: string;
    changes: (Movement & { driver?: Movement; unit?: Movement })[];
  };
};
type Drill = { label: string; params: Params };
const currency = moneyBR;
const labels: Record<string, string> = {
  SAMSUNG: 'Samsung',
  TIM: 'TIM',
  MOTOROLA: 'Motorola',
  'CORPORATIVO / OUTROS': 'Corporativo',
};
const signed = (n: number) => (n > 0 ? '+ ' : '') + currency(n);
const percent = (n: number | null) =>
  n === null ? '' : n.toLocaleString('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' }) + '%';
const monthEnd = (d: string) =>
  new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7), 0)).toISOString().slice(0, 10);
const span = (a: string, b: string) => dateBR(a) + ' – ' + dateBR(b);
export function FinanceClark({
  openTitle,
  context,
}: {
  context?: { label: string; ask: (q: string) => string };
  openTitle: (x: FinanceTitle) => void;
}) {
  const [visible, show] = useState(false);
  const [drill, setDrill] = useState<Drill | null>(null);
  useEffect(() => {
    if (!visible || drill) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.fx-drawer,.tf-fin-modal')) show(false);
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [visible, drill]);
  const [value, setValue] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [messages, setMessages] = useState<
    (Drill & {
      answer: string;
      question: string;
      headline?: string;
      periodLabel?: string;
      scopeLabel?: string;
      amount?: number | null;
      count?: number;
      note?: string;
      items?: { label: string; amount: number; note?: string }[];
      resolved?: string;
    })[]
  >([]);
  async function submit(question: string) {
    if (!question.trim() || busy) return;
    document.querySelector('.fc-chat:focus-within')?.scrollTo({ top: 0 });
    setBusy(true);
    setError('');
    try {
      if (context) {
        const result = { question, answer: context.ask(question), params: {}, label: '' };
        setMessages((m) => [result, ...m].slice(0, 6));
        setValue('');
        return;
      }
      const token = sessionStorage.getItem('telefluxo_metas_token');
      if (!token) throw Error('Entre novamente no TeleFluxo.');
      const r = await fetch(API + '/api/contas-pagar/clark', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, previous: messages[0]?.resolved }),
        cache: 'no-store',
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error || 'Consulta indisponível.');
      setMessages((m) => [{ ...data, question }, ...m].slice(0, 6));
      setValue('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Consulta indisponível.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="fc-robot"
        title="Abrir Clark"
        aria-label="Abrir Clark"
        aria-expanded={visible}
        onClick={() => show((v) => !v)}
      >
        <ClarkAvatar small />
        <i />
      </button>
      {visible && (
        <aside role="dialog" aria-label="Clark Financeiro" className="fv-ask fc-chat">
          <header>
            <ClarkAvatar />
            <div>
              <h2>Clark</h2>
              <small>{context?.label || 'Contas a Pagar'}</small>
            </div>
            <button aria-label="Fechar Clark" onClick={() => show(false)}>
              <X size={18} />
            </button>
          </header>
          <p>
            {context
              ? 'Consultando o comparativo e os filtros desta tela.'
              : 'Consulte por vencimento. Sem período na pergunta, uso o mês atual.'}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(value);
            }}
          >
            <input
              autoFocus
              aria-label="Pergunta financeira"
              maxLength={350}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={context ? 'Qual categoria mais aumentou?' : 'Quanto vence nesta semana?'}
            />
            <button disabled={busy || !value.trim()} aria-label="Enviar pergunta">
              <Send size={16} />
            </button>
          </form>
          <details className="cl-suggest" key={messages.length} open={!messages.length}>
            <summary>Exemplos de perguntas</summary>
            <div className="fv-actions">
              {(context
                ? ['Qual foi o total?', 'Quais categorias subiram?', 'Quais categorias caíram?']
                : [
                    'Quanto vence nesta semana?',
                    'Qual loja paga o menor aluguel?',
                    'Quais despesas subiram este mês?',
                    'Qual a maior despesa deste mês?',
                  ]
              ).map((x) => (
                <button key={x} disabled={busy} onClick={() => submit(x)}>
                  {x}
                </button>
              ))}
            </div>
          </details>
          {busy && <p>Consultando a base…</p>}
          {error && <p role="alert">{error}</p>}
          {messages.map((m, i) => (
            <div className="fv-answer" key={i}>
              <small>{m.question}</small>
              {m.headline ? (
                <>
                  <div className="cl-period">
                    {m.periodLabel} · {m.scopeLabel}
                  </div>
                  <h3>{m.headline}</h3>
                  {m.amount != null && <b className="cl-amount">{currency(m.amount)}</b>}
                  {m.items?.map((item, j) => (
                    <div key={j} className="cl-item">
                      <span>
                        {item.label}
                        {item.note && <small>{item.note}</small>}
                      </span>
                      <b>
                        {item.note && item.amount > 0 ? '+ ' : ''}
                        {currency(item.amount)}
                      </b>
                    </div>
                  ))}
                  {m.note && <p>{m.note}</p>}
                </>
              ) : (
                <strong>{m.answer}</strong>
              )}
              {!context && m.count !== 0 && (
                <button onClick={() => setDrill({ ...m, params: { ...m.params, detail: 1 } })}>
                  {m.count != null ? 'Ver ' + m.count + (m.count === 1 ? ' título' : ' títulos') : m.label} ›
                </button>
              )}
            </div>
          ))}
        </aside>
      )}
      {drill && <Detail {...drill} close={() => setDrill(null)} open={openTitle} />}
    </>
  );
}
export default function FinancialOverview({
  today,
  tab,
  openTitle,
}: {
  today: string;
  tab: 'overview' | 'operations' | 'agenda' | 'suppliers';
  openTitle: (x: FinanceTitle) => void;
}) {
  const home = tab === 'overview';
  const monthly = home || tab === 'agenda';
  const [period, setPeriod] = useState(today.slice(0, 7)),
    [operation, setOperation] = useState(''),
    [store, setStore] = useState(''),
    [basis, setBasis] = useState('all'),
    [compare, setCompare] = useState('monthly');
  const [expanded, setExpanded] = useState(false);
  const [range, setRange] = useState({ from: period + '-01', to: monthEnd(today) }),
    [search, setSearch] = useState(''),
    [report, setReport] = useState<Report | null>(null),
    [error, setError] = useState(''),
    [detail, setDetail] = useState<Drill | null>(null),
    [tip, setTip] = useState<{ message: string; ai: boolean } | null>(null);
  const [upcoming, setUpcoming] = useState<Report | null>(null);
  const from = monthly ? period + '-01' : range.from,
    to = monthly ? monthEnd(from) : range.to;
  const filters = { from, to, operation, basis, store, compare };
  useEffect(() => {
    const ctrl = new AbortController();
    setError('');
    setReport(null);
    setTip(null);
    if (!from || !to || to < from) {
      setError('Confira as datas.');
      return;
    }
    financeGet<Report>('financial-view', filters, ctrl.signal)
      .then((r) => {
        if (ctrl.signal.aborted) return;
        setReport(r);
        if (home && r.analysis.available)
          financeGet<{ message: string; ai: boolean }>(
            'financial-view',
            { ...filters, insight: 1, snapshot: r.snapshot },
            ctrl.signal,
          )
            .then((v) => {
              if (!ctrl.signal.aborted) setTip(v);
            })
            .catch(() => {});
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      });
    return () => ctrl.abort();
  }, [from, to, operation, store, basis, compare, home]);
  useEffect(() => {
    if (!home) return;
    const ctrl = new AbortController();
    setUpcoming(null);
    financeGet<Report>(
      'financial-view',
      { calendar: 1, operation, basis, store, from: today, to: plusDays(today, 60) },
      ctrl.signal,
    )
      .then((r) => {
        if (!ctrl.signal.aborted) setUpcoming(r);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(e.message);
      });
    return () => ctrl.abort();
  }, [today, home, operation, basis, store]);
  function open(label: string, extra: Params = {}) {
    const params = { ...filters, snapshot: report?.snapshot || '', ...extra, detail: 1 };
    setDetail({
      label:
        tab === 'agenda' && params.from === params.to
          ? label
          : label + ' · ' + span(String(params.from), String(params.to)),
      params,
    });
  }
  const drill = detail && <Detail {...detail} close={() => setDetail(null)} open={openTitle} />;
  const data = report;
  const selector = (
    <div className="fv-controls">
      {monthly ? (
        <>
          <select
            aria-label="Mês de análise"
            value={period.slice(5)}
            onChange={(e) => setPeriod(period.slice(0, 5) + e.target.value)}
          >
            {[
              'Janeiro',
              'Fevereiro',
              'Março',
              'Abril',
              'Maio',
              'Junho',
              'Julho',
              'Agosto',
              'Setembro',
              'Outubro',
              'Novembro',
              'Dezembro',
            ].map((m, i) => (
              <option key={m} value={String(i + 1).padStart(2, '0')}>
                {m}
              </option>
            ))}
          </select>
          <select
            aria-label="Ano de análise"
            value={period.slice(0, 4)}
            onChange={(e) => setPeriod(e.target.value + period.slice(4))}
          >
            {Array.from({ length: 15 }, (_, i) => 2025 + i).map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        </>
      ) : (
        <>
          <input
            aria-label="De"
            type="date"
            value={from}
            onChange={(e) => setRange({ ...range, from: e.target.value })}
          />
          <input
            aria-label="Até"
            type="date"
            value={to}
            onChange={(e) => setRange({ ...range, to: e.target.value })}
          />
          <select
            aria-label="Atalho de período"
            value=""
            onChange={(e) => {
              const n = +e.target.value;
              setRange(
                n > 0
                  ? { from: today, to: plusDays(today, n - 1) }
                  : n === -1
                    ? { from: today.slice(0, 4) + '-01-01', to: today.slice(0, 4) + '-12-31' }
                    : { from: today.slice(0, 7) + '-01', to: monthEnd(today) },
              );
            }}
          >
            <option value="" disabled>
              Período
            </option>
            {[7, 15, 30, 60, 90, 180, 365].map((n) => (
              <option value={n} key={n}>
                {n} dias
              </option>
            ))}
            <option value="0">Este mês</option>
            <option value="-1">Este ano</option>
          </select>
        </>
      )}
      <select
        aria-label="Operação"
        value={operation}
        onChange={(e) => {
          setOperation(e.target.value);
          setStore('');
        }}
      >
        <option value="">Todas as operações</option>
        {Object.keys(labels)
          .filter((x) => basis === 'all' || x !== 'CORPORATIVO / OUTROS')
          .map((o) => (
            <option key={o} value={o}>
              {labels[o]}
            </option>
          ))}
      </select>
      <select
        aria-label="Abrangência"
        value={basis}
        onChange={(e) => {
          setBasis(e.target.value);
          setStore('');
          if (operation === 'CORPORATIVO / OUTROS') setOperation('');
        }}
      >
        <option value="all">Todos os títulos</option>
        <option value="store">Gastos por loja</option>
      </select>
      {basis === 'store' && (
        <select aria-label="Unidade" value={store} onChange={(e) => setStore(e.target.value)}>
          <option value="">Todas as lojas</option>
          {(data?.stores || [store]).filter(Boolean).map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      )}
    </div>
  );
  const toolbar = (
    <div className="fv-toolbar">
      <b>
        <SlidersHorizontal size={15} />{' '}
        {home
          ? 'Análise por vencimento'
          : tab === 'agenda'
            ? 'Agenda de vencimentos'
            : tab === 'operations'
              ? 'Despesas por operação'
              : 'Fornecedores'}
      </b>
      {selector}
    </div>
  );
  if (!data)
    return (
      <>
        {toolbar}
        <p className="tf-fin-note">{error || 'Consultando despesas…'}</p>
      </>
    );
  const a = data.analysis;
  const rows = (list: Group[], key: string, limit = Infinity) =>
    list.slice(0, limit).map((x, i) => (
      <button
        type="button"
        key={x.key}
        className="fv-line"
        onClick={() => open(x.label, { group: key, value: x.key })}
        title={x.label + ' · ' + x.count + ' títulos'}
      >
        <span>{key === 'operation' ? labels[x.key] || x.label : x.label}</span>
        <i>
          <em
            style={{
              width:
                (100 * x.total) / Math.max(1, key === 'operation' ? data.total : list[0]?.total || 0) + '%',
              background: ['#164ad3', '#069e87', '#208acb', '#7998df'][i % 4],
            }}
          />
        </i>
        <strong>{currency(x.total)}</strong>
        <small>
          {key === 'operation' && data.total
            ? ((100 * x.total) / data.total).toFixed(1).replace('.', ',') + '%'
            : x.count + ' un.'}
        </small>
        <ChevronRight size={13} />
      </button>
    ));
  if (tab === 'agenda') {
    const offset = new Date(from + 'T12:00:00Z').getUTCDay();
    const count = Number(to.slice(-2));
    const days = new Map(data.days.map((d) => [d.key, d]));
    const month = new Date(from + 'T12:00:00Z').toLocaleDateString('pt-BR', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    function shift(n: number) {
      setPeriod(
        new Date(Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 7),
      );
    }
    return (
      <div className="tf-fin-stack fv-root due-root">
        {toolbar}
        <section className="tf-fin-panel due-calendar">
          <div className="due-top">
            <div>
              <h2>{month}</h2>
              <span>{days.size} dias com vencimentos</span>
            </div>
            <div className="due-nav">
              <button aria-label="Mês anterior" disabled={period === '2025-01'} onClick={() => shift(-1)}>
                ‹
              </button>
              <button onClick={() => setPeriod(today.slice(0, 7))}>Hoje</button>
              <button aria-label="Próximo mês" disabled={period === '2039-12'} onClick={() => shift(1)}>
                ›
              </button>
            </div>
            <button className="fv-total" onClick={() => open('Vencimentos do mês')}>
              {currency(data.total)} · {data.count} títulos ›
            </button>
          </div>
          <div className="due-grid">
            {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d) => (
              <b key={d}>{d}</b>
            ))}
            {Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
              const n = i - offset + 1;
              if (n < 1 || n > count) return <div key={i} className="due-empty" />;
              const key = period + '-' + String(n).padStart(2, '0');
              const d = days.get(key);
              const caption = d
                ? d.count + (d.count === 1 ? ' título' : ' títulos') + ' · ' + currency(d.total)
                : 'Nenhum vencimento';
              return (
                <button
                  key={i}
                  className="due-day"
                  disabled={!d}
                  aria-current={key === today ? 'date' : undefined}
                  aria-label={dateBR(key) + ' · ' + caption}
                  title={caption}
                  onClick={() => open('Vencimentos de ' + dateBR(key), { from: key, to: key })}
                >
                  <span>
                    <b>{n}</b>
                    {d && <i />}
                  </span>
                  {d && (
                    <>
                      <strong>{currency(d.total)}</strong>
                      <small>
                        {d.count} {d.count === 1 ? 'título' : 'títulos'}
                      </small>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          <p>
            <i /> Com vencimentos · Selecione um dia para ver os títulos.
          </p>
        </section>
        {drill}
      </div>
    );
  }
  if (!home) {
    const groups = tab === 'operations' ? data.operations : data.suppliers;
    const key = tab === 'operations' ? 'operation' : 'vendor';
    return (
      <div className="tf-fin-stack fv-root">
        {toolbar}
        <section className="tf-fin-panel">
          <div className="fv-toolbar">
            <button className="fv-total" onClick={() => open('Total do período')}>
              {currency(data.total)} · {data.count} títulos ›
            </button>
            {tab === 'suppliers' && (
              <input
                placeholder="Buscar fornecedor ou CNPJ"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
          </div>
          {rows(
            groups.filter((x) => x.key.toLowerCase().includes(search.toLowerCase())),
            key,
          )}
          {!groups.length && <p>Nenhum vencimento no período.</p>}
        </section>
        {tab === 'operations' && (
          <>
            {[
              ['Unidades', 'store', data.units],
              ['Categorias', 'category', data.categories],
            ].map(([label, k, items]) => (
              <details key={String(k)} className="tf-fin-panel tf-expand">
                <summary>{String(label)}</summary>
                {rows(items as Group[], String(k))}
              </details>
            ))}
          </>
        )}
        {drill}
      </div>
    );
  }
  const windows: [string, string, string, string][] = [
    ['Próximos 7 dias', plusDays(today, 1), plusDays(today, 7), 'blue'],
    ['Do 8º ao 15º dia', plusDays(today, 8), plusDays(today, 15), 'orange'],
    ['Até o fim do mês', today, monthEnd(today), 'teal'],
    ['Do 31º ao 60º dia', plusDays(today, 31), plusDays(today, 60), 'purple'],
  ];
  const moves = a.changes.filter((x) => x.delta !== 0);
  const monthLabel = period.slice(5) + '/' + period.slice(0, 4);
  const compareText = span(a.start, a.finish) + ' × ' + span(a.old, a.oldEnd);
  return (
    <div className="tf-fin-stack tf-fin-executive-home fv-root">
      <div className="tf-fin-kpis tf-fin-kpis--executive">
        {windows.map(([label, start, finish, color]) => (
          <button
            key={label}
            disabled={!upcoming}
            className="tf-fin-kpi"
            onClick={() => open(label, { from: start, to: finish, snapshot: upcoming?.snapshot || '' })}
          >
            <div>
              <span>{label}</span>
              <i className={'tf-fin-icon tf-fin-icon-' + color}>
                <CalendarDays />
              </i>
            </div>
            <strong>
              {upcoming
                ? currency(
                    upcoming.days.reduce((s, x) => s + (x.key >= start && x.key <= finish ? x.total : 0), 0),
                  )
                : '—'}
            </strong>
            <small>{span(start, finish)}</small>
          </button>
        ))}
      </div>
      {error && <span role="alert">{error}</span>}
      {toolbar}
      <div className="tf-fin-executive-row">
        <section className="tf-fin-panel">
          <div className="tf-fin-panel-head">
            <div>
              <span>OPERAÇÕES · {monthLabel}</span>
              <h2>Distribuição dos gastos</h2>
            </div>
            <button className="fv-total" onClick={() => open('Total')}>
              {currency(data.total)} ›
            </button>
          </div>
          {rows(data.operations, 'operation')}
          <details className="tf-expand">
            <summary>Por categoria · {data.categories.length}</summary>
            {rows(data.categories, 'category')}
          </details>
        </section>
        <section className="tf-fin-panel tf-fin-panel--fixed">
          <div className="tf-fin-panel-head">
            <i className="tf-fin-panel-decoration">
              <Layers3 size={21} />
            </i>
            <div>
              <h2>Despesas fixas</h2>
              <p>Recorrências da planilha · {monthLabel}</p>
            </div>
          </div>
          {data.fixed.slice(0, 4).map((x) => (
            <button
              key={x.key}
              className="tf-fin-fixed-row tf-fin-fixed-row--clickable"
              onClick={() => open(x.label, { group: 'fixed', value: x.key })}
            >
              <FileText size={15} />
              <span>{x.label}</span>
              <strong>{currency(x.total)}</strong>
              <ChevronRight size={15} />
            </button>
          ))}
          {data.fixed.length > 4 && (
            <details className="tf-expand">
              <summary>Mais {data.fixed.length - 4} categorias</summary>
              {rows(data.fixed.slice(4), 'fixed')}
            </details>
          )}
          <button
            className="tf-fin-fixed-total tf-fin-fixed-total--clickable"
            onClick={() => open('Recorrentes', { fixed: 1 })}
          >
            <span>Total do mês</span>
            <strong>{currency(data.fixedTotal)}</strong>
            <ChevronRight size={16} />
          </button>
        </section>
      </div>
      <div className="tf-fin-executive-bottom">
        <section className="tf-fin-panel tf-fin-panel--recurring">
          <div className="tf-fin-panel-head">
            <i className="tf-fin-panel-decoration">
              <Repeat2 />
            </i>
            <div>
              <h2>Despesas recorrentes</h2>
              <p>{monthLabel} · por vencimento</p>
            </div>
            <button className="tf-fin-link" onClick={() => open('Recorrentes', { fixed: 1 })}>
              Ver títulos ›
            </button>
          </div>
          <div className="tf-fin-recurring-stats">
            <div>
              <FileText />
              <strong>{data.fixedCount}</strong>
              <span>Títulos no mês</span>
            </div>
            <div>
              <Building2 />
              <strong>{currency(data.fixedPast)}</strong>
              <span>Até ontem</span>
            </div>
            <div>
              <Wallet />
              <strong>{currency(data.fixedFuture)}</strong>
              <span>Hoje em diante</span>
            </div>
          </div>
        </section>
        <section className="tf-fin-panel tf-fin-panel--suppliers">
          <div className="tf-fin-panel-head">
            <i className="tf-fin-panel-decoration">
              <Users />
            </i>
            <div>
              <h2>Principais fornecedores</h2>
              <p>{monthLabel}</p>
            </div>
            <button className="tf-fin-link" onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Recolher' : 'Ver todos ›'}
            </button>
          </div>
          {rows(data.suppliers, 'vendor', expanded ? Infinity : 3)}
        </section>
      </div>
      <section className="tf-fin-panel fv-clark">
        <div className="fv-toolbar">
          <div className="fv-identity">
            <ClarkAvatar />
            <div>
              <h2>Clark · O que mudou nos gastos?</h2>
              <p>{compareText}</p>
            </div>
          </div>
          <select value={compare} aria-label="Comparação" onChange={(e) => setCompare(e.target.value)}>
            <option value="monthly">Mês anterior</option>
            <option value="annual">Mesmo mês do ano anterior</option>
            <option value="ytd">Acumulado do ano × anterior</option>
          </select>
        </div>
        {a.available ? (
          <>
            <div className="fv-summary">
              <b>{currency(a.current)}</b> contra {currency(a.previous)} · {signed(a.current - a.previous)}{' '}
              {a.previous > 0 && '(' + percent(100 * (a.current / a.previous - 1)) + ')'}
            </div>
            <div className="fv-moves">
              {[moves.find((x) => x.delta > 0), moves.find((x) => x.delta < 0)].map(
                (x) =>
                  x && (
                    <details className="tf-expand" key={x.key}>
                      <summary>
                        <span>
                          {x.delta > 0 ? 'Maior alta' : 'Maior queda'} · {x.label}
                        </span>
                        <b style={{ color: x.delta > 0 ? '#bc5614' : '#00856c' }}>{signed(x.delta)}</b>
                      </summary>
                      <p>
                        {x.oldCount} → {x.count} títulos · {percent(x.pct) || 'Sem base percentual'}
                      </p>
                      {x.driver && (
                        <p>
                          Fornecedor com impacto na variação · {x.driver.label} ({signed(x.driver.delta)})
                        </p>
                      )}
                      {x.unit && (
                        <p>
                          Unidade ou grupo · {x.unit.label} ({signed(x.unit.delta)})
                        </p>
                      )}
                      <div className="fv-actions">
                        {[
                          [a.old, a.oldEnd, x.prior],
                          [a.start, a.finish, x.total],
                        ].map(([start, finish, value]) => (
                          <button
                            key={String(start)}
                            disabled={value == null}
                            onClick={() =>
                              open(x.label, {
                                from: String(start),
                                to: String(finish),
                                group: a.dimension,
                                value: x.key,
                              })
                            }
                          >
                            {dateBR(String(start))} ·{' '}
                            {value == null ? 'Sem lançamento' : currency(Number(value))} ›
                          </button>
                        ))}
                      </div>
                    </details>
                  ),
              )}
            </div>
            {tip && (
              <p className="fv-tip">
                {tip.ai ? 'Clark IA' : 'Análise local'} · {tip.message}
              </p>
            )}
            <details className="tf-expand">
              <summary>Todas as variações · {moves.length}</summary>
              {moves.map((x) => (
                <div className="fv-diff" key={x.key}>
                  <b>{x.label}</b>
                  <button
                    onClick={() =>
                      open(x.label, { from: a.old, to: a.oldEnd, group: a.dimension, value: x.key })
                    }
                  >
                    {currency(x.prior)} ›
                  </button>
                  <button
                    onClick={() =>
                      open(x.label, { from: a.start, to: a.finish, group: a.dimension, value: x.key })
                    }
                  >
                    {currency(x.total)} ›
                  </button>
                  <strong>{signed(x.delta)}</strong>
                </div>
              ))}
            </details>
          </>
        ) : (
          <p>Sem lançamentos suficientes para comparar os períodos.</p>
        )}
      </section>
      {drill}
    </div>
  );
}
