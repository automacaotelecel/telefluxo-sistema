import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { normalizarLojaLiquida } from '../utils/lojasLiquidas';
import './blackFridayStores.css';

type Day = { previous: string; current: string };
type Amounts = { previous?: number; current?: number };
type SalesRow = { name: string; days: Amounts[]; total: Amounts };

const groups = [
  { name: 'Distrito Federal', stores: ['BOULEVARD SHOPPING', 'BRASILIA SHOPPING', 'CONJUNTO NACIONAL QUIOSQUE', 'CONJUNTO NACIONAL', 'IGUATEMI SHOPPING', 'JK SHOPPING', 'PARK SHOPPING', 'PARTAGE', 'PATIO BRASIL', 'TAGUATINGA SHOPPING', 'TERRAÇO SHOPPING'] },
  { name: 'Goiás', stores: ['ARAGUAIA SHOPPING', 'BURITI RIO VERDE', 'BURITI SHOPPING', 'FLAMBOYANT SHOPPING', 'GOIANIA SHOPPING', 'PARK ANAPOLIS', 'PASSEIO DAS AGUAS', 'PORTAL SHOPPING', 'SHOPPING SUL'] },
  { name: 'Minas Gerais', stores: ['UBERABA SHOPPING', 'UBERLÂNDIA SHOPPING'] },
  { name: 'Nordeste', stores: ['IGUATEMI FORTALEZA', 'MANAIRA SHOPPING', 'SHOPPING RECIFE'] },
];
const weekdays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];
const amountFormat = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percentFormat = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 0 });
const short = (date: string) => date.slice(5).split('-').reverse().join('/');

function add(sum: Amounts, entry: Amounts) {
  if (entry.previous !== undefined) sum.previous = (sum.previous ?? 0) + entry.previous;
  if (entry.current !== undefined) sum.current = (sum.current ?? 0) + entry.current;
  return sum;
}

function summarize(name: string, rows: SalesRow[], days: Day[]): SalesRow {
  const byDay = days.map((_, i) => rows.reduce((sum, row) => add(sum, row.days[i]), {} as Amounts));
  return { name, days: byDay, total: byDay.reduce(add, {}) };
}

function regionReport(stores: Map<string, Map<string, number>>, days: Day[]) {
  const rows = new Map<string, SalesRow>();
  for (const [rawName, values] of stores) {
    if (!days.some(d => values.has(d.previous) || values.has(d.current))) continue;
    const key = normalizarLojaLiquida(rawName);
    const name = ['PARTAGE', 'PARTAGE LAGO SUL', 'TAGUATINGA SHOPPING QQ', 'QQ TAGUATINGA SHOPPING', 'TAGUATINGA QQ'].includes(key) ? 'PARTAGE' : key;
    const row = rows.get(name) ?? { name, days: days.map((): Amounts => ({})), total: {} };
    const value = (date: string) => name === 'PARTAGE' && date.startsWith('2025-') ? 0 : values.get(date);
    days.forEach((d, i) => add(row.days[i], { previous: value(d.previous), current: value(d.current) }));
    rows.set(name, row);
  }
  for (const row of rows.values()) row.total = row.days.reduce(add, {});
  const result = groups.map(g => {
    const members: SalesRow[] = [];
    for (const name of g.stores) {
      const row = rows.get(name);
      if (row) { members.push(row); rows.delete(name); }
    }
    return { name: g.name, rows: members };
  });
  if (rows.size) result.push({ name: 'Outras lojas', rows: [...rows.values()].sort((a,b) => a.name.localeCompare(b.name, 'pt-BR')) });
  const regions = result.filter(g => g.rows.length).map(g => ({ ...g, subtotal: summarize('Subtotal · ' + g.name, g.rows, days) }));
  return { regions, total: summarize('Total geral', regions.map(g => g.subtotal), days) };
}

function Cells({ amounts }: { amounts: Amounts }) {
  const { previous, current } = amounts;
  const rate = previous && current !== undefined ? (current - previous) / Math.abs(previous) : undefined;
  const hasRate = previous !== undefined && previous !== 0 && rate !== undefined;
  return <><td className="bf-first">{previous === undefined ? '—' : amountFormat.format(previous)}</td>
    <td>{current === undefined ? '—' : amountFormat.format(current)}</td>
    <td className={hasRate ? rate < 0 ? 'bf-down' : rate > 0 ? 'bf-up' : '' : ''}>{hasRate ? percentFormat.format(rate) : '—'}</td></>;
}

function ReportRow({ row, indices, kind }: { row: SalesRow; indices: number[]; kind?: string }) {
  return <tr className={kind}><th scope="row">{row.name}</th>{indices.map(i => <Cells key={i} amounts={row.days[i]}/>)}<Cells amounts={row.total}/></tr>;
}

export default function BlackFridayStores({ pairs, stores, today, year }: {
  pairs: Day[]; stores: Map<string, Map<string, number>>; today: string; year: number;
}) {
  const days = useMemo(() => pairs.filter(d => d.current <= today), [pairs, today]);
  const { regions, total } = useMemo(() => regionReport(stores, days), [stores, days]);
  const frame = useRef<HTMLDivElement>(null), table = useRef<HTMLTableElement>(null);
  const [compact, setCompact] = useState(() => window.innerWidth < 780);
  const [dayIndex, setDayIndex] = useState<number | null>(null);
  const [selectedRegion, setSelectedRegion] = useState('');
  useLayoutEffect(() => {
    const area = frame.current, grid = table.current;
    if (!area || !grid) return;
    const fit = () => {
      setCompact(area.clientWidth < 760);
      const scale = Math.min(1, area.clientWidth / grid.offsetWidth, area.clientHeight / grid.offsetHeight);
      grid.style.transform = 'scale(' + scale + ')';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(area); observer.observe(grid);
    return () => observer.disconnect();
  }, [days.length, regions.length, compact, selectedRegion, dayIndex]);
  if (!days.length) return <p>A semana da Black Friday começa em {short(pairs[0].current)}.</p>;
  if (!regions.length) return <p>Nenhuma venda no período para os filtros selecionados.</p>;
  const visibleDay = Math.min(dayIndex ?? days.length - 1, days.length - 1);
  const indices = compact ? [visibleDay] : days.map((_, i) => i);
  const regionName = regions.some(r => r.name === selectedRegion) ? selectedRegion : regions[0].name;
  const visibleRegions = compact ? regions.filter(r => r.name === regionName) : regions;
  return <div className="bf-report">
    <div className="bf-meta"><span>Valores em R$ · {short(days[0].current)} a {short(days[days.length-1].current)}/{year}</span>
      {days.some(d => d.current === today) && <strong>{short(today)} parcial</strong>}
    </div>
    {compact && <div className="bf-pickers">
      <select aria-label="Região" value={regionName} onChange={e => setSelectedRegion(e.target.value)}>{regions.map(r => <option key={r.name}>{r.name}</option>)}</select>
      <select aria-label="Dia exibido" value={visibleDay} onChange={e => setDayIndex(Number(e.target.value))}>{days.map((d,i) => <option key={d.current} value={i}>{weekdays[i]}</option>)}</select>
    </div>}
    <div className="bf-frame" ref={frame}><table ref={table} aria-label="Vendas da semana Black Friday por região">
      {visibleRegions.map(region => <tbody key={region.name}>
        <tr className="bf-region"><th rowSpan={2} scope="rowgroup">{region.name}</th>
          {indices.map(i => <th key={i} colSpan={3} title={short(days[i].previous) + ' × ' + short(days[i].current)}>{weekdays[i]}</th>)}
          <th colSpan={3}>Total do período</th></tr>
        <tr className="bf-years">{[...indices,-1].map(i => <Fragment key={i}><th>{year-1}</th><th>{year}</th><th>%</th></Fragment>)}</tr>
        {region.rows.map(row => <ReportRow key={row.name} row={row} indices={indices}/>)}
        <ReportRow row={region.subtotal} indices={indices} kind="bf-subtotal"/>
      </tbody>)}
      <tfoot><ReportRow row={total} indices={indices} kind="bf-grand"/></tfoot>
    </table></div>
  </div>;
}
