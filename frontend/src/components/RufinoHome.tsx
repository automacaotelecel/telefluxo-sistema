import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  ChartNoAxesCombined,
  CircleCheck,
  TrendingUp,
  RefreshCw,
  Wallet,
  Zap,
} from 'lucide-react';
import { type ReactNode } from 'react';
import {
  sum,
  figures,
  months,
  type Brand,
  type Mode,
  type loadOperations,
  type Refund,
  type Service,
} from './executiveData';
import { money, dateBR, storeName, monthEnd } from './tim/timApi';
import { invalidateExecutive } from './executiveCache';
import './RufinoHome.css';
import { BaseBotoes, BlocoCrescimento, PainelPeriodo, useComparativo } from './RufinoComparativos';
import { compararServicos, type Intervalo } from './rufinoCompare';
export type Dashboard = Awaited<ReturnType<typeof loadOperations>>;
const last = (rows: { last: string }[]) => rows.reduce((a, b) => (a > b.last ? a : b.last), '');
export function breakdown(rows: Service[], refunds: Refund[], store?: string) {
  const fees = rows.filter((r) => (!store || storeName(r.store) === store) && r.commission != null);
  const ref = store ? refunds.filter((r) => storeName(r.store) === store) : refunds;
  const part = (field: 'price' | 'adm' | 'rebate') =>
    ref.length ? ref.reduce((t, r) => t + r[field], 0) : null;
  const price = part('price'),
    adm = part('adm'),
    rebate = part('rebate');
  const commission = fees.length ? fees.reduce((t, r) => t + r.commission!, 0) : null;
  const value =
    commission === null && !ref.length ? null : (commission ?? 0) + (price ?? 0) + (adm ?? 0) + (rebate ?? 0);
  return { commission, price, adm, rebate, value };
}
function calculateServices(d: Dashboard, mode: Mode) {
  const end = d.to.slice(0, 7),
    start = mode === 'month' ? end : end.slice(0, 4) + '-01';
  const inside = (r: { month: string }) => r.month >= start && r.month <= end;
  const fees = d.services.filter(inside),
    ref = d.refunds.filter(inside);
  const lastFee = last(fees),
    lastRef = last(ref);
  const expected = mode === 'month' ? 1 : +end.slice(-2);
  const partial =
    [fees, ref].some((rows) => new Set(rows.map((r) => r.month)).size < expected) ||
    lastFee !== lastRef ||
    fees.some((r) => r.commission == null && r.commission_known > 0);
  return { ...breakdown(fees, ref), fees, ref, lastFee, lastRef, partial };
}

// Each entry follows the identity and lifetime of its five-minute dashboard snapshot.
const serviceCache = new WeakMap<Dashboard, Map<Mode, ReturnType<typeof calculateServices>>>();
export function servicesFor(d: Dashboard, mode: Mode) {
  let cache = serviceCache.get(d);
  if (!cache) {
    cache = new Map();
    serviceCache.set(d, cache);
  }
  const key = mode === 'month' ? 'month' : 'year';
  let value = cache.get(key);
  if (!value) {
    value = calculateServices(d, key);
    cache.set(key, value);
  }
  return value;
}
type Amount = number | null;
const round = (v: Amount) =>
  v === null ? null : (Math.sign(v) * Math.round(Math.abs(v) * 100 + 1e-8)) / 100;
function amounts(sales: Amount, fees: Amount) {
  const revenue = round(sales),
    services = round(fees);
  return { revenue, services, total: revenue == null || services == null ? null : sum([revenue, services]) };
}
// Histórico consolidado da Ivone: SERVIÇOS TIM + SEGURO!Z6:Z15 (jan–out/2026).
// AB49 - AB48, com E4=361, é a referência auditada de 27/12/2026.
const ivone2026 = { closed: 7344494.17, canvassNovember: 257223.86,
  accumulated: 7959824.492794666, cut: '2026-12-27' };
// Realizado da rede na Home. O consolidado Z20 cobre somente jan–out/2026.
// Usa o bloco fechado inteiro quando a sincronização desse intervalo é incompleta.
// Nunca soma novamente linhas desse bloco, nem inclui o CANVASS projetado.
function homeServices(d: Dashboard, mode: Mode) {
  const base = servicesFor(d, mode);
  if (mode === 'month' || d.to < '2026-10-31' || !d.to.startsWith('2026-')) return base;
  const closedEnd = '2026-10';
  // O fechamento oficial substitui o intervalo, mesmo quando há linhas sincronizadas.
  const fees = base.fees.filter(r => r.month > closedEnd);
  const refunds = base.ref.filter(r => r.month > closedEnd);
  const recent = breakdown(fees, refunds);
  const value = ivone2026.closed + (recent.value ?? 0);
  const expected = Number(d.to.slice(5, 7)) - 10;
  const partial = [fees, refunds].some(rows => new Set(rows.map(r => r.month)).size < expected) ||
    last(fees) !== last(refunds) ||
    fees.some(r => r.commission == null && r.commission_known > 0) ||
    (expected > 0 && recent.commission == null);
  return { ...base, value, partial };
}

function annualTimServices(d: Dashboard): { value: number; cut: string; source: string } | null {
  if (d.to < ivone2026.cut || !d.to.startsWith('2026-')) return null;
  const fees = d.services.filter(r => r.month >= '2026-11' && r.month <= '2026-12');
  const refunds = d.refunds.filter(r => r.month >= '2026-11' && r.month <= '2026-12');
  const cut = last(fees);
  const complete = [fees, refunds].every(rows => ['2026-11', '2026-12'].every(m => rows.some(r => r.month === m)));
  const b = breakdown(fees, refunds);
  const days = (date: string) => 1 + (Date.parse(date) - Date.parse('2026-01-01')) / 86400000;
  if (complete && cut >= ivone2026.cut && cut <= d.to && cut === last(refunds) &&
      fees.every(r => r.commission != null) && b.value != null && d.annualCanvass != null) {
    const canvas = ['2026-11', '2026-12'].reduce((total, month) => total +
      (d.annualCanvass!.find(r => r.month === month)?.amount ?? (month === '2026-11' ? ivone2026.canvassNovember : 0)), 0);
    return { value: (ivone2026.closed + b.value + canvas) * 365 / days(cut), cut, source: 'Ivone (jan–out) + TeleFluxo (nov–dez)' };
  }
  return { value: ivone2026.accumulated * 365 / days(ivone2026.cut), cut: ivone2026.cut, source: 'Planilha Ivone · referência histórica' };
}
function project(d: Dashboard, mode: 'month' | 'year') {
  const f = servicesFor(d, mode),
    cut = d.timLast,
    monthly = mode === 'month';
  let tim: Amount = null;
  if (
    cut &&
    (monthly
      ? f.lastFee.startsWith(cut.slice(0, 7)) && f.lastRef.startsWith(cut.slice(0, 7)) &&
        f.lastFee <= cut && f.lastRef <= cut &&
        !f.fees.some((r) => r.commission == null && r.commission_known > 0)
      : cut === f.lastFee && !f.partial) &&
    cut.startsWith(d.to.slice(0, 7)) &&
    cut <= d.to &&
    f.commission != null &&
    f.price != null &&
    f.value != null &&
    (!monthly || d.canvass != null)
  ) {
    const year = cut.slice(0, 4);
    const days = (date: string) => 1 + (Date.parse(date) - Date.parse(year + '-01-01')) / 86400000;
    const ratio = monthly
      ? Number(monthEnd(cut.slice(0, 7)).slice(-2)) / Number(cut.slice(-2))
      : days(year + '-12-31') / days(cut);
    tim = f.value * ratio + (monthly ? d.canvass! : 0);
  }
  if (!monthly) tim = annualTimServices(d)?.value ?? tim;
  return d.ops.map((o) => {
    const v = figures(o, mode, d.to, d.to);
    return amounts(v.projection, o.brand === 'TIM' ? tim : o.brand === 'Samsung' ? v.insuranceTrend : 0);
  });
}
const forecastCache = new WeakMap<Dashboard, ReturnType<typeof forecastPair>>();
function forecastPair(d: Dashboard) {
  return { month: project(d, 'month'), year: project(d, 'year') };
}
export function projections(d: Dashboard) {
  let value = forecastCache.get(d);
  if (!value) {
    value = forecastPair(d);
    forecastCache.set(d, value);
  }
  return value;
}
export function serviceProjection(d: Dashboard, mode: Mode, today: string) {
  return mode === 'month' && d.to === today ? projections(d).month[1].total : null;
}
function Totals({ values }: { values: ReturnType<typeof amounts> }) {
  return (
    <>
      <div>
        Serviços<b>{money(values.services)}</b>
      </div>
      <div className="rh-total">
        Fat. + Serviços<b>{money(values.total)}</b>
      </div>
    </>
  );
}
function Trend({ title, values }: { title: string; values: ReturnType<typeof amounts> }) {
  return (
    <div className="rh-lines rh-predict">
      <h4>
        <TrendingUp size={17} />
        {title}
      </h4>
      <div>
        Faturamento<b>{money(values.revenue)}</b>
      </div>
      <Totals values={values} />
    </div>
  );
}
function Summary({ data, today }: { data: Dashboard; today: string }) {
  const daily = data.day;
  const cards = (['day', 'month', 'year'] as const).map((m, index) => {
    const mode = m === 'day' ? 'month' : m;
    const all = data.ops.map((o) => figures(o, mode, data.to, today));
    const sales = m === 'day' ? [daily.samsung, daily.tim, daily.moto] : all.map((r) => r.revenue);
    const f = homeServices(data, mode);
    const services =
      m === 'day' ? [daily.insurance, daily.commission, daily.refund] : [all[0].premium, f.value];
    const partial =
      sales.includes(null) ||
      services.includes(null) ||
      (m !== 'day' && (f.partial || !all[0].complete || all.some((r) => r.salesMonths < r.expected)));
    const revenue = sum(sales),
      sv = sum(services),
      combined = revenue == null || sv == null ? null : sum([revenue, sv]);
    const Icon = [CalendarDays, Wallet, ChartNoAxesCombined][index];
    const title = ['dia', 'mês', 'ano'][index];
    return (
      <article className="rh-card rh-main" key={m}>
        <div className="rh-icon">
          <Icon size={19} />
        </div>
        <div className="rh-label">Faturamento do {title}</div>
        <h2>{money(revenue)}</h2>
        <small>
          {
            [
              dateBR(today),
              months[+today.slice(5, 7) - 1] + ' / ' + today.slice(0, 4),
              'Jan até ' + dateBR(today),
            ][index]
          }{' '}
          {partial && <span className="rh-partial">Parcial</span>}
        </small>
        <div className="rh-lines">
          <div>
            Serviços<b>{money(sv)}</b>
          </div>
          <div className="rh-total">
            Fat. + Serviços<b>{money(combined)}</b>
          </div>
        </div>
      </article>
    );
  });
  return <div className="rh-grid">{cards}</div>;
}
export default function RufinoHome({
  active,
  setActive,
  name,
  live,
  data,
  mode,
  today,
  filters,
  userId,
  revision,
  intervalo,
  liquido,
  setLiquido,
  go,
  error,
}: {
  active: Brand;
  setActive: (brand: Brand) => void;
  name: string;
  live: Dashboard | null;
  data: Dashboard | null;
  mode: Mode;
  today: string;
  filters: ReactNode;
  userId: string;
  revision: number;
  intervalo: Intervalo | null;
  liquido: boolean;
  setLiquido: (b: boolean) => void;
  go: (b: Brand, s?: boolean) => void;
  error: boolean;
}) {
  const comparativo = useComparativo(userId, today, data, liquido, revision);
  const trend = data?.to === today ? projections(data) : null;
  const ops = data?.ops ?? [],
    measured = ops.map((o) => figures(o, mode, data!.to, today));
  const total = sum(measured.map((f) => f.revenue)),
    tim = data && homeServices(data, mode);
  return (
    <main className="exec-content eo-page rh">
      <header className="rh-head">
        <div>
          <span className="exec-eyebrow">Grupo Telecel · Diretoria</span>
          <h1>Olá, {name}.</h1>
          <small>
            <CircleCheck size={14} />
            {live
              ? 'Consulta às ' +
                new Date(live.loadedAt).toLocaleTimeString('pt-BR', {
                  hour: '2-digit',
                  minute: '2-digit',
                  timeZone: 'America/Sao_Paulo',
                }) +
                ' · ' +
                dateBR(today)
              : 'Consultando dados…'}
          </small>
        </div>
        <button className="exec-refresh" onClick={invalidateExecutive}>
          <RefreshCw size={16} />
          Atualizar
        </button>
      </header>
      {live?.warnings.length || data?.warnings.length ? (
        <p role="alert">
          Fontes indisponíveis ·{' '}
          {[...new Set([...(live?.warnings || []), ...(data?.warnings || [])])].join(' / ')}
        </p>
      ) : null}
      {live ? (
        <Summary data={live} today={today} />
      ) : (
        <p role="status">{error ? 'Falha na consulta. Toque em Atualizar.' : 'Carregando o resumo…'}</p>
      )}
      <div className="rh-heading">
        <h2>Operações</h2>
        <div className={intervalo ? 'rc-desktop' : 'rc-geral'}>
          <BaseBotoes liquido={liquido} mudar={setLiquido} />
        </div>
        <div className="eo-controls">{filters}</div>
        <button className="rh-short" onClick={() => go('TIM', true)}>
          <Zap size={16} />
          Serviços da TIM
          <ArrowUpRight size={16} />
        </button>
      </div>
      {comparativo.pronto && !comparativo.ref.base && (liquido || data?.to.startsWith('2026')) &&
        <p role="alert">Histórico de lojas indisponível. Toque em Atualizar.</p>}
      {intervalo ? (
        <PainelPeriodo user={userId} p={intervalo} revision={revision} refs={comparativo.ref} liquido={liquido} mudar={setLiquido}/>
      ) : !data || !tim ? (
        <p role="status">{error ? 'Tente atualizar o período.' : 'Carregando operações…'}</p>
      ) : (
        <>
          <div className="rh-switch" role="group" aria-label="Operação">
            {ops.map((o) => (
              <button
                key={o.brand}
                type="button"
                aria-pressed={o.brand === active}
                onClick={() => setActive(o.brand)}
              >
                {o.brand}
              </button>
            ))}
          </div>
          <div className="rh-grid rh-operations">
            {ops.map((o, index) => {
              const f = measured[index],
                sv = index === 0 ? f.premium : index === 1 ? tim.value : 0;
              const partial =
                f.salesMonths < f.expected || (index === 1 ? tim.partial : index === 0 && !f.complete);
              return (
                <article className="rh-card rh-op" data-active={active === o.brand} key={o.brand}>
                  <div className="rh-brand">
                    <h3>{o.brand}</h3>
                    <small>
                      {total && f.revenue != null
                        ? ((100 * f.revenue) / total).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) +
                          '% das vendas'
                        : 'Sem participação'}
                    </small>
                  </div>
                  <div className="rh-real">
                    {mode === 'month'
                      ? 'Faturamento do mês'
                      : mode === 'year'
                        ? 'Faturamento do ano'
                        : 'Acumulado até ' + dateBR(data.to)}{' '}
                    {partial && <span className="rh-partial">Parcial</span>}
                  </div>
                  <h2>{money(f.revenue)}</h2>
                  <div className="rh-lines rh-initial">
                    <Totals values={amounts(f.revenue, sv)} />
                  </div>
                  {comparativo.cards[index] && (
                    <BlocoCrescimento item={comparativo.cards[index]} liquido={liquido} pronto={comparativo.pronto}
                      extras={([true, false] as const).map(mensal => compararServicos(comparativo.cards[index], comparativo.ref, liquido, mensal,
                        liquido || index === 2 ? null : trend ? (mensal ? trend.month[index] : trend.year[index]).services :
                        index === 0 ? figures(o, mensal ? 'month' : 'year', data.to, today).premium : homeServices(data, mensal ? 'month' : 'year').value))} />
                  )}
                  {trend ? (
                    <>
                      <Trend title="Tendência do mês" values={trend.month[index]} />
                      <Trend title="Tendência anual" values={trend.year[index]} />
                    </>
                  ) : (
                    <small>Período encerrado · valores realizados</small>
                  )}
                  <button className="rh-link" onClick={() => go(o.brand)}>
                    Ver detalhes de {o.brand} <ArrowRight size={16} />
                  </button>
                </article>
              );
            })}
          </div>
        </>
      )}
    </main>
  );
}
