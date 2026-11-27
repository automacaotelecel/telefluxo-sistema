import BlackFridayStores from './BlackFridayStores';
import { Fragment, useEffect, useRef, useState } from 'react';
import { CalendarDays, X } from 'lucide-react';

export type DailySales = Map<string, number>;
type StoreSale = { date: string; store: string; revenue: number };
type Loader<T> = (from: string, to: string, signal: AbortSignal) => Promise<T>;
type Sources = { load: Loader<DailySales>; loadStores?: never } | { load?: never; loadStores: Loader<StoreSale[]> };
type Props = Sources & {
  year: number;
  metric: string;
};

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const percent = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', timeZone: 'UTC' });
const shortDate = (iso: string) => iso.slice(5).split('-').reverse().join('/');
const money = (value?: number) => value === undefined ? '—' : currency.format(value);

function novemberDate(year: number, day: number) {
  return new Date(Date.UTC(year, 10, day)).toISOString().slice(0, 10);
}

function blackFriday(year: number) {
  const firstWeekday = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const firstThursday = 1 + (4 - firstWeekday + 7) % 7;
  return firstThursday + 3 * 7 + 1;
}

function Change({ current, previous }: { current?: number; previous?: number }) {
  if (current === undefined || previous === undefined || previous === 0) return <span>—</span>;
  const ratio = (current - previous) / Math.abs(previous);
  return <span className={ratio > 0 ? 'text-emerald-700' : ratio < 0 ? 'text-red-700' : ''}>{percent.format(ratio)}</span>;
}

type DayPair = { previous: string; current: string };
type AmountPair = { a?: number; b?: number };

function comparableAmounts(days: DayPair[], sales: DailySales): AmountPair {
  let a = 0, b = 0, count = 0;
  for (const day of days) {
    const previous = sales.get(day.previous), current = sales.get(day.current);
    if (previous === undefined || current === undefined) continue;
    a += previous;
    b += current;
    count++;
  }
  return count ? { a, b } : {};
}

function StoresTable({ days, stores, totals, today, week, year }: {
  days: DayPair[]; stores: Map<string, DailySales>; totals: DailySales;
  today: string; week: boolean; year: number;
}) {
  const names = [...stores.keys()].filter(name => days.some(d =>
    stores.get(name)!.has(d.previous) || stores.get(name)!.has(d.current)
  )).sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
  const sticky = 'sticky left-0 z-10 border-r border-slate-200 bg-white text-left';
  const span = week ? 3 : 4;
  function values(sales: DailySales) {
    const total = comparableAmounts(days, sales);
    return <>{days.map((day, i) => {
      const a = sales.get(day.previous), b = sales.get(day.current);
      return <Fragment key={day.current}>
        <td className="border-l">{money(a)}</td><td>{day.current > today ? 'Aguardando' : money(b)}</td>
        <td><Change previous={a} current={b}/></td>
        {!week && <td><Change previous={i ? sales.get(days[i - 1].current) : undefined} current={b}/></td>}
      </Fragment>;
    })}<td className="border-l">{money(total.a)}</td><td>{money(total.b)}</td>
      <td><Change previous={total.a} current={total.b}/></td></>;
  }
  if (!names.length) return <p role="status">Nenhuma venda encontrada nos filtros deste período.</p>;
  return <><div className="max-h-[64vh] overflow-auto rounded-xl border" tabIndex={0} aria-label="Vendas por loja e dia">
    <table className="w-max min-w-full border-separate border-spacing-0 whitespace-nowrap text-right text-xs tabular-nums [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2">
      <thead className="sticky top-0 z-20 bg-slate-100 text-center">
        <tr><th rowSpan={2} className={sticky}>Loja</th>{days.map((d,i) =>
          <th key={d.current} scope="colgroup" colSpan={span} className={`border-l capitalize ${week && i === 4 ? 'bg-blue-100' : ''}`}>
            {week ? (i === 4 ? 'Black Friday' : weekday.format(new Date(d.current))) : shortDate(d.current)}
            {d.current === today && ' (parcial)'}
          </th>)}<th colSpan={3} scope="colgroup" className="border-l">Total comparável</th></tr>
        <tr>{days.map(d => <Fragment key={d.current}>
          <th className="border-l">{shortDate(d.previous)}/{year-1}</th><th>{shortDate(d.current)}/{year}</th>
          <th>Var. anual</th>{!week && <th>Vs. véspera</th>}
        </Fragment>)}<th className="border-l">{year-1}</th><th>{year}</th><th>Var. anual</th></tr>
      </thead>
      <tbody>{names.map((name,i) => <tr key={name} className={i % 2 ? 'bg-slate-50' : ''}>
        <th scope="row" className={sticky}>{name}</th>{values(stores.get(name)!)}
      </tr>)}</tbody>
      <tfoot className="bg-slate-100 font-bold"><tr><th scope="row" className={sticky}>Total das lojas</th>
        {values(totals)}</tr></tfoot>
    </table>
  </div><p className="mt-2 text-xs text-slate-600"></p></>;
}

function ComparisonDialog({ year, metric, load, loadStores, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [week, setWeek] = useState(false);
  const [data, setData] = useState<DailySales | null>(null);
  const [stores, setStores] = useState<Map<string, DailySales> | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function read(y: number) {
      const from = novemberDate(y, 1);
      const end = novemberDate(y, Math.max(30, blackFriday(y) + 2));
      if (from > today) return new Map<string, number>();
      const to = end > today ? today : end;
      return loadStores ? loadStores(from, to, controller.signal) : load(from, to, controller.signal);
    }
    setData(null);
    setError('');
    Promise.all([read(year - 1), read(year)])
      .then(periods => {
        if (controller.signal.aborted) return;
        const network: DailySales = new Map();
        const grouped = new Map<string, DailySales>();
        for (const period of periods) {
          if (period instanceof Map) {
            for (const [date, value] of period) network.set(date, value);
          } else {
            for (const { date, store, revenue } of period) {
              const daily = grouped.get(store) ?? new Map<string, number>();
              daily.set(date, (daily.get(date) ?? 0) + revenue);
              grouped.set(store, daily);
              network.set(date, (network.get(date) ?? 0) + revenue);
            }
          }
        }
        setStores(loadStores ? grouped : null);
        setData(network);
      })
      .catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Falha ao consultar as vendas.'); });
    return () => controller.abort();
  }, [year, today, load, loadStores, retry]);

  const rows = Array.from({ length: week ? 7 : 30 }, (_, i) => {
    const date = (y: number) => novemberDate(y, week ? blackFriday(y) - 4 + i : i + 1);
    const current = date(year), previous = date(year - 1);
    return { current, previous, a: data?.get(previous), b: data?.get(current) };
  });
  const comparable = rows.filter(r => r.a !== undefined && r.b !== undefined);
  const aTotal = comparable.reduce((sum, r) => sum + (r.a ?? 0), 0);
  const bTotal = comparable.reduce((sum, r) => sum + (r.b ?? 0), 0);

  const blackLayout = Boolean(loadStores && week);
  return <dialog ref={dialog} onCancel={close} aria-label="Comparativo de novembro"
    style={blackLayout ? undefined : { maxWidth: loadStores ? 1800 : 900 }} className={blackLayout ? "bf-dialog" : "m-auto max-h-[90vh] w-[96vw] max-w-none overflow-y-auto rounded-2xl bg-white p-4 text-slate-900 shadow-2xl backdrop:bg-slate-950/50 sm:p-6"}>
    <header className="mb-4 flex items-start justify-between gap-4">
      <div><h2 className="text-xl font-bold">{blackLayout ? `Vendas da semana Black Friday · ${year - 1} × ${year}` : "Comparativo de novembro"}</h2><p className="text-sm text-slate-600">{metric} · {year} e {year - 1}</p></div>
      <button type="button" onClick={close} aria-label="Fechar comparativo" className="rounded-lg border p-2"><X size={18}/></button>
    </header>
    <div className="mb-4 flex flex-wrap gap-2">
      {['Novembro dia a dia', 'Semana da Black Friday'].map((label, i) =>
        <button type="button" key={label} aria-pressed={week === Boolean(i)} onClick={() => setWeek(Boolean(i))}
          className={`rounded-full border px-3 py-2 text-sm font-bold ${week === Boolean(i) ? 'bg-slate-900 text-white' : 'bg-white text-slate-700'}`}>{label}</button>)}
    </div>
    {error ? <p role="alert">{error} <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Tentar novamente</button></p>
      : !data ? <p role="status">Carregando vendas…</p> : blackLayout && stores ? <BlackFridayStores pairs={rows} stores={stores} today={today} year={year}/> : stores ? <StoresTable days={rows} stores={stores} totals={data} today={today} week={week} year={year}/> : <>
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right text-sm tabular-nums [&_td]:px-2 [&_td]:py-2 [&_th]:px-2 [&_th]:py-2">
          <thead className="bg-slate-100"><tr><th className="text-left">{week ? 'Dia da semana' : 'Dia'}</th><th>Data {year - 1}</th><th>Vendas {year - 1}</th><th>Data {year}</th><th>Vendas {year}</th><th>Var. anual</th>{!week && <th>Var. vs. ontem¹</th>}</tr></thead>
          <tbody>{rows.map((r, i) => <tr key={r.current} className={`border-b ${week && i === 4 ? 'bg-blue-50 font-bold' : ''}`}>
            <th scope="row" className="text-left capitalize">{week ? (i === 4 ? 'Black Friday' : weekday.format(new Date(r.current))) : i + 1}</th>
            <td>{shortDate(r.previous)}</td><td>{money(r.a)}</td><td>{shortDate(r.current)}{r.current === today ? ' (parcial)' : ''}</td>
            <td>{r.current > today ? 'Aguardando' : money(r.b)}</td><td><Change current={r.b} previous={r.a}/></td>
            {!week && <td><Change current={r.b} previous={rows[i - 1]?.b}/></td>}
          </tr>)}</tbody>
          <tfoot className="bg-slate-100 font-bold"><tr><th colSpan={2} className="text-left">Total comparável ({comparable.length} dias)</th>
            <td>{money(comparable.length ? aTotal : undefined)}</td><td/><td>{money(comparable.length ? bTotal : undefined)}</td>
            <td><Change previous={aTotal} current={comparable.length ? bTotal : undefined}/></td>{!week && <td/>}</tr></tfoot>
        </table>
      </div><p className="mt-3 text-xs text-slate-600">O total considera os pares de dias com vendas informadas nos dois anos. O traço indica dado ausente ou percentual sem base.{!week && ` ¹ Variação sobre o dia anterior de novembro de ${year}.`}</p>
    </>}
  </dialog>;
}

export default function NovemberComparison(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-800 shadow-sm">
      <CalendarDays size={16}/> Comparativo de novembro
    </button>
    {open && <ComparisonDialog {...props} close={() => setOpen(false)}/>}
  </>;
}
