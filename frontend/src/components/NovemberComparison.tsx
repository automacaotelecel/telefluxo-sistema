import { useEffect, useRef, useState } from 'react';
import { CalendarDays, X } from 'lucide-react';

export type DailySales = Map<string, number>;
type Props = {
  year: number;
  metric: string;
  load: (from: string, to: string, signal: AbortSignal) => Promise<DailySales>;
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

function ComparisonDialog({ year, metric, load, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [week, setWeek] = useState(false);
  const [data, setData] = useState<DailySales | null>(null);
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
      return load(from, end > today ? today : end, controller.signal);
    }
    setData(null);
    setError('');
    Promise.all([read(year - 1), read(year)])
      .then(([a, b]) => { if (!controller.signal.aborted) setData(new Map([...a, ...b])); })
      .catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Falha ao consultar as vendas.'); });
    return () => controller.abort();
  }, [year, today, load, retry]);

  const rows = Array.from({ length: week ? 7 : 30 }, (_, i) => {
    const date = (y: number) => novemberDate(y, week ? blackFriday(y) - 4 + i : i + 1);
    const current = date(year), previous = date(year - 1);
    return { current, previous, a: data?.get(previous), b: data?.get(current) };
  });
  const comparable = rows.filter(r => r.a !== undefined && r.b !== undefined);
  const aTotal = comparable.reduce((sum, r) => sum + (r.a ?? 0), 0);
  const bTotal = comparable.reduce((sum, r) => sum + (r.b ?? 0), 0);

  return <dialog ref={dialog} onCancel={close} aria-label="Comparativo de novembro"
    className="m-auto max-h-[90vh] w-[min(94vw,900px)] max-w-none overflow-y-auto rounded-2xl bg-white p-4 text-slate-900 shadow-2xl backdrop:bg-slate-950/50 sm:p-6">
    <header className="mb-4 flex items-start justify-between gap-4">
      <div><h2 className="text-xl font-bold">Comparativo de novembro</h2><p className="text-sm text-slate-600">{metric} · {year} e {year - 1}</p></div>
      <button type="button" onClick={close} aria-label="Fechar comparativo" className="rounded-lg border p-2"><X size={18}/></button>
    </header>
    <div className="mb-4 flex flex-wrap gap-2">
      {['Novembro dia a dia', 'Semana da Black Friday'].map((label, i) =>
        <button type="button" key={label} aria-pressed={week === Boolean(i)} onClick={() => setWeek(Boolean(i))}
          className={`rounded-full border px-3 py-2 text-sm font-bold ${week === Boolean(i) ? 'bg-slate-900 text-white' : 'bg-white text-slate-700'}`}>{label}</button>)}
    </div>
    {error ? <p role="alert">{error} <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Tentar novamente</button></p>
      : !data ? <p role="status">Carregando vendas…</p> : <>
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
