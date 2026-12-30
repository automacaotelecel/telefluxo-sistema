import { API, timGet, norm, monthEnd, dateBR, storeName } from './tim/timApi';
import { projection, type AnnualResult } from './tim/TimAnnualCompact';
import { motorolaFetch, getMonths, type MotorolaSummary } from '../lib/motorolaApi';

export const brands = ['Samsung', 'TIM', 'Motorola'] as const;
export type Brand = (typeof brands)[number];
export type Value = number | null;
export type Service = {
  month: string;
  store: string;
  area: string;
  category: string;
  last: string;
  records: number;
  plan_value: Value;
  plan_known: number;
  franchise: Value;
  franchise_known: number;
  commission: Value;
  commission_known: number;
  released: number;
  pending_docs: number;
};
type InsuranceLine = {
  month: string;
  store: string;
  status: string;
  records: number;
  amount: number;
  last: string;
};
export type Refund = {
  month: string;
  store: string;
  price: number;
  adm: number;
  rebate: number;
  last: string;
};
type Mix = { month: string; store: string; devices: number; services: number; revenue: number };
type Sales = {
  month: string;
  store: string;
  area: string;
  amount: Value;
  devices?: Value;
  services?: Value;
  premium?: Value;
  policies?: Value;
  lastPolicy?: string;
  region?: string;
  id?: string;
};
type Annual = {
  ano: number;
  mes: number;
  loja: string;
  cnpj_empresa: string;
  regiao: string;
  venda_total: number;
  venda_qtd: number;
  seguro_disponivel: boolean;
  seguro_total: number;
  seguro_qtd: number;
  seguro_ate?: string;
  seguro_dia?: number | null;
  aparelhos_valor?: number;
  servicos_valor?: number;
};
type Live = {
  trend?: { date: string; faturamento: number; vendasExecutivas?: number }[];
  kpis: { faturamentoMes: number; tendenciaMes: number };
  stores: {
    loja: string;
    cnpj: string;
    regiao: string;
    faturamento: number;
    vendasExecutivas?: number;
    aparelhosValor?: number;
    servicosValor?: number;
    seguros?: number;
    qtdSegurosConfirmada?: number;
  }[];
};
export const pad = (v: number) => String(v).padStart(2, '0');
export const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
export function sum(values: Value[]): Value {
  const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
  return valid.length ? valid.reduce((a, v) => a + Math.round(v * 100), 0) / 100 : null;
}
export const scale = (a: Value, b: Value) => (a == null || b == null ? null : a * b);
const change = (v: Value, base: Value) => (v == null || !base ? null : (v / base - 1) * 100);
const days = (date: string) => 1 + (Date.parse(date) - Date.parse(date.slice(0, 4) + '-01-01')) / 86400000;
const factor = (date: string) => +monthEnd(date.slice(0, 7)).slice(-2) / +date.slice(-2);
function state(region: string, store: string) {
  const r = norm(region);
  if (/^[A-Z]{2}$/.test(r)) return r;
  const names: Record<string, string> = {
    GOIAS: 'GO',
    'MINAS GERAIS': 'MG',
    'DISTRITO FEDERAL': 'DF',
    PARA: 'PA',
    PERNAMBUCO: 'PE',
    PARAIBA: 'PB',
    CEARA: 'CE',
  };
  return (
    names[r] ||
    (/MANAIRA/.test(store) ? 'PB' : /FORTALEZA/.test(store) ? 'CE' : /RECIFE/.test(store) ? 'PE' : '—')
  );
}
function rollup(rows: Sales[], period: string, monthly: Value, annual: Value) {
  const year = +period.slice(0, 4),
    m = +period.slice(-2);
  const series = Array.from({ length: m }, (_, i) => {
    const key = '-' + pad(i + 1);
    const total = (y: number) => sum(rows.filter((r) => r.month === y + key).map((r) => r.amount));
    const lines = rows.filter((r) => r.month === year + key);
    const sold = lines.filter((r) => r.amount != null);
    return {
      name: months[i],
      now: total(year),
      before: total(year - 1),
      premium: sum(lines.map((r) => r.premium ?? null)),
      policies: lines.some((r) => r.premium != null && r.policies == null)
        ? null
        : sum(lines.map((r) => r.policies ?? null)),
      devices: sold.some((r) => r.devices == null) ? null : sum(sold.map((r) => r.devices ?? null)),
      services: sold.some((r) => r.services == null) ? null : sum(sold.map((r) => r.services ?? null)),
      lastPolicy: lines.reduce((a, r) => ((r.lastPolicy || '') > a ? r.lastPolicy! : a), ''),
    };
  });
  const month = series[m - 1].now,
    ytd = sum(series.map((r) => r.now)),
    coverage = series.filter((r) => r.now != null).length;
  const forecast = scale(month, monthly),
    yearForecast = scale(ytd, annual);
  const before = sum(series.map((r) => r.before));
  return {
    series,
    month,
    ytd,
    coverage,
    forecast,
    yearForecast,
    delta: change(forecast, series[m - 1].before),
    yearDelta: change(
      forecast != null && coverage === m && series.every((r) => r.before != null)
        ? sum([...series.slice(0, -1).map((r) => r.now), forecast])
        : null,
      before,
    ),
  };
}
function network(
  brand: Brand,
  rows: Sales[],
  period: string,
  multiplier: Value,
  annual: Value,
  note: string,
) {
  const totals = rollup(rows, period, multiplier, annual);
  const groups = new Map<string, Sales[]>();
  const ids = new Map<string, Set<string>>();
  for (const r of rows)
    if (r.id) {
      const set = ids.get(r.store) || new Set<string>();
      set.add(r.id);
      ids.set(r.store, set);
    }
  for (const r of rows) {
    const codes = ids.get(r.store);
    const key = r.id || (codes?.size === 1 ? [...codes][0] : r.store);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const stores = Array.from(groups, ([id, lines]) => {
    const latest = lines.reduce((a, b) => (b.area === '—' && a.area !== '—' ? a : a.month > b.month ? a : b));
    return { id, store: latest.store, area: latest.area, ...rollup(lines, period, multiplier, annual) };
  }).filter((s) => s.ytd != null || s.series.some((m) => m.premium != null));
  const areas = new Map<string, Sales[]>();
  for (const r of rows) {
    if (!r.month.startsWith(period.slice(0, 4)) || r.amount == null) continue;
    const name = r.region || r.area;
    if (!areas.has(name)) areas.set(name, []);
    areas.get(name)!.push(r);
  }
  const regions = Array.from(areas, ([name, group]) => ({
    name,
    ...rollup(group, period, multiplier, annual),
  })).sort((a, b) => (b.month || 0) - (a.month || 0));
  return {
    brand,
    stores,
    regions,
    ...totals,
    note,
    monthComplete: totals.month != null,
    yearComplete: totals.coverage === +period.slice(-2),
    partial: totals.coverage !== +period.slice(-2),
  };
}
export type Operation = ReturnType<typeof network>;
async function get<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(API + url, { signal, cache: 'no-store' });
  if (!response.ok) throw Error('Consulta indisponível');
  return response.json();
}
export async function loadOperations(userId: string, today: string, period: string, signal: AbortSignal) {
  const year = period.slice(0, 4),
    previous = String(+year - 1),
    current = period === today.slice(0, 7),
    to = current ? today : monthEnd(period);
  const q = new URLSearchParams({ userId, yearA: previous, yearB: year, month: '0' });
  const manual = (start: string, level: string) =>
    motorolaFetch<MotorolaSummary>('summary?startDate=' + start + '&endDate=' + to + '&level=' + level, {
      signal,
    });
  const results = await Promise.allSettled([
    get<{ data: Annual[] }>('/anuais/lojas_compare?' + q, signal),
    get<Live>(
      '/api/home/resumo?' + new URLSearchParams({ userId, startDate: period + '-01', endDate: to }),
      signal,
    ),
    timGet<AnnualResult>('annual/summary?year=' + year + '&previous=' + previous, signal),
    timGet<{ rows: Service[] }>('services/summary?to=' + to, signal),
    manual(period + '-01', 'month'),
    manual(year + '-01-01', 'year'),
    getMonths(year),
    timGet<{
      insurance: InsuranceLine[];
      mix: Mix[];
      refunds: Refund[];
      daySale: Value;
      dayCommission: Value;
      dayRefund: Value;
    }>('executive/insurance?to=' + to, signal),
    motorolaFetch<{ rows: { month: string; amount: number }[] }>('canvass?year=' + year, { signal }),
    manual(to, 'day'),
  ] as const);
  const read = <T>(result: PromiseSettledResult<T>) => (result.status === 'fulfilled' ? result.value : null);
  const history = read(results[0]),
    live = read(results[1]),
    tim = read(results[2]),
    services = read(results[3]),
    mo = read(results[4]),
    ya = read(results[5]),
    manualMonths = read(results[6])?.rows || [];
  const warnings = results.flatMap((r, i) =>
    r.status === 'rejected'
      ? [
          [
            'Histórico Samsung',
            'Mês Samsung',
            'Vendas TIM',
            'Serviços TIM',
            'Mês Motorola',
            'Ano Motorola',
            'Histórico Motorola',
            'Seguros e composição TIM',
            'CANVASS',
            'Dia Motorola',
          ][i],
        ]
      : [],
  );
  function line(month: string, name: string, area: string, id: string, amount: Value): Sales {
    const store =
      norm(name)
        .replace(/^SAMSUNG\s+/, '')
        .replace('TAGUATINGA SHOPPING QQ', 'PARTAGE') || 'SEM LOJA';
    return {
      month,
      store,
      area: state(area, store),
      region: norm(area) === 'NORDESTE' ? 'Nordeste' : state(area, store),
      id: String(id || '').replace(/\D/g, ''),
      amount: amount == null ? null : Number(amount),
    };
  }
  const validSales = (history?.data || []).filter(
    (r) => Number(r.venda_total) !== 0 || Number(r.venda_qtd || 0) !== 0,
  );
  const fresh =
    !!live?.stores?.length &&
    Number.isFinite(live?.kpis?.faturamentoMes) &&
    (live.kpis.faturamentoMes !== 0 || !!live.trend?.length) &&
    (current || !validSales.some((r) => r.ano + '-' + pad(r.mes) === period));
  const sales: Sales[] = validSales
    .map((r) => ({
      ...line(r.ano + '-' + pad(+r.mes), r.loja, r.regiao, r.cnpj_empresa, r.venda_total),
      devices: r.aparelhos_valor ?? null,
      services: r.servicos_valor ?? null,
    }))
    .filter((r) => r.month <= period && (!fresh || r.month !== period));
  const policies: Sales[] = (history?.data || [])
    .filter((r) => +r.ano === +year && r.mes <= +period.slice(-2) && r.seguro_disponivel)
    .map((r) => ({
      ...line(r.ano + '-' + pad(+r.mes), r.loja, r.regiao, r.cnpj_empresa, null),
      premium: r.seguro_total,
      policies: r.seguro_qtd,
      lastPolicy: r.seguro_ate || '',
    }));
  if (fresh)
    for (const r of live!.stores) {
      const sale = line(period, r.loja, r.regiao, r.cnpj, r.vendasExecutivas ?? r.faturamento);
      sales.push({
        ...sale,
        devices: r.vendasExecutivas == null ? null : (r.aparelhosValor ?? 0),
        services: r.vendasExecutivas == null ? null : (r.servicosValor ?? 0),
      });
      // Um único prêmio por loja/competência. Prioridade ao KPI vigente, com histórico como alternativa.
      if (current && Number.isFinite(r.seguros) && r.seguros !== 0) {
        const index = policies.findIndex(
          (x) => x.month === period && ((x.id && x.id === sale.id) || x.store === sale.store),
        );
        const policy = {
          ...sale,
          amount: null,
          premium: r.seguros!,
          policies: r.qtdSegurosConfirmada ?? policies[index]?.policies ?? null,
        };
        if (index < 0) policies.push(policy);
        else policies[index] = policy;
      }
    }
  const complete =
    new Set(sales.filter((r) => r.month.startsWith(year)).map((r) => r.month)).size === +period.slice(-2);
  const sm = !current
    ? 1
    : !fresh
      ? null
      : live!.kpis.faturamentoMes && live!.kpis.tendenciaMes
        ? live!.kpis.tendenciaMes / live!.kpis.faturamentoMes
        : factor(to);
  const samsung = network(
    'Samsung',
    [...sales, ...policies],
    period,
    sm,
    current && fresh && complete ? days(year + '-12-31') / days(to) : null,
    !sales.length
      ? 'Vendas indisponíveis'
      : current && !fresh
        ? 'Histórico mensal · sem atualização diária'
        : 'Vendas por loja',
  );
  const extra = read(results[7]);
  if (extra && !extra.refunds) warnings.push('Atualize o backend TIM para carregar reembolsos');
  const canvas = read(results[8]);
  const canvass = canvas ? (canvas.rows.find((r) => r.month === period)?.amount ?? 0) : null;
  const motoDay = read(results[9])?.revenue ?? null;
  const samsungPremiumDay = sum(
    (history?.data || [])
      .filter((r) => +r.ano === +year && +r.mes === +period.slice(-2))
      .map((r) => r.seguro_dia ?? null),
  );

  const dimensions = new Map<string, string>();
  const tr: Sales[] = [];
  const grouped = new Map<string, Sales>();
  for (const r of tim ? [...tim.previous.rows, ...tim.current.rows] : []) {
    if (r.month > period) continue;
    const store = storeName(r.store),
      area = state(r.area, store),
      key = JSON.stringify([r.month, store]);
    const old = grouped.get(key);
    dimensions.set(store, area);
    grouped.set(key, {
      month: r.month,
      store,
      area,
      amount: sum([old?.amount ?? null, r.revenue]),
      region: r.region && r.region !== r.area ? r.area + ' · ' + r.region : r.area,
    });
  }
  const mixIndex = new Map((extra?.mix || []).map((x) => [JSON.stringify([x.month, storeName(x.store)]), x]));
  for (const [key, r] of grouped) {
    const parts = mixIndex.get(key);
    if (parts && r.amount != null && Math.abs(r.amount - parts.revenue) < 0.009) {
      r.devices = parts.devices;
      r.services = parts.services;
    }
    tr.push(r);
  }
  const insurance = (extra?.insurance || []).filter(
    (r) => !/(CANCEL|ESTORN|ANUL|RECUS|REJEIT|PENDENT|INATIV|SEM STATUS)/.test(norm(r.status)),
  );
  for (const r of insurance) {
    const store = storeName(r.store);
    tr.push({
      month: r.month,
      store,
      area: dimensions.get(store) || '—',
      amount: null,
      premium: r.amount,
      policies: r.records,
      lastPolicy: r.last,
    });
  }
  const last = tim?.current.months.find((r) => r.month === period)?.last_date;
  const proj =
    current && tim && last && last <= to && tim.current.months.every((m) => m.month <= period)
      ? projection(tim.current, 'revenue')
      : null;
  const base = sum(tr.filter((r) => r.month.startsWith(year)).map((r) => r.amount));
  const t = network(
    'TIM',
    tr,
    period,
    !current ? 1 : last && last.startsWith(period) && last <= to ? factor(last) : null,
    proj != null && base ? proj / base : null,
    'Faturamento' + (last ? ' · até ' + dateBR(last) : ''),
  );
  const manualSales = manualMonths
    .filter((r) => r.month <= period && r.asOf <= to && r.month !== period)
    .map((r) => ({ month: r.month, store: 'Motorola', area: 'Sem divisão regional', amount: r.amount }));
  if (mo?.revenue != null)
    manualSales.push({ month: period, store: 'Motorola', area: 'Sem divisão regional', amount: mo.revenue });
  if (results[6].status === 'fulfilled')
    for (let i = 1; i < +period.slice(-2); i++) {
      const key = year + '-' + pad(i);
      if (!manualSales.some((r) => r.month === key))
        manualSales.push({ month: key, store: 'Motorola', area: 'Sem divisão regional', amount: 0 });
    }
  const moto = network(
    'Motorola',
    manualSales,
    period,
    mo?.complete ? factor(to) : null,
    null,
    'Manual' +
      (mo?.asOf ? ' · mês até ' + dateBR(mo.asOf) : '') +
      (ya?.asOf ? ' · ano até ' + dateBR(ya.asOf) : ''),
  );
  moto.stores = [];
  moto.regions = [];
  const completeMonths =
    moto.coverage === +period.slice(-2) &&
    mo?.complete &&
    manualMonths
      .filter((r) => r.month.startsWith(year) && r.month < period)
      .every((r) => r.asOf === monthEnd(r.month));
  const useAnnual = ya?.revenue != null && (ya.complete || !completeMonths);
  if (useAnnual) moto.ytd = ya!.revenue;
  const fullYear = !!ya?.complete;
  moto.monthComplete = !!mo?.complete;
  moto.yearComplete = !!fullYear;
  moto.partial = !fullYear || !mo?.complete;
  if (!ya) moto.ytd = null;
  if (
    useAnnual &&
    (!ya?.complete || Math.abs((sum(moto.series.map((x) => x.now)) || 0) - (moto.ytd || 0)) > 0.01)
  )
    moto.yearDelta = null;
  moto.yearForecast = scale(moto.ytd, current && fullYear ? days(year + '-12-31') / days(to) : null);
  if (!mo?.complete) moto.yearDelta = null;
  const samsungDays = (live?.trend || [])
    .filter((d) => d.date.startsWith(period) && d.date <= to)
    .map((d) => ({ day: d.date, amount: d.vendasExecutivas ?? d.faturamento }));
  return {
    refunds: extra?.refunds || [],
    canvass,
    annualCanvass: canvas?.rows ?? null,
    loadedAt: Date.now(),
    timLast: last,
    day: {
      samsung: samsungDays.find((r) => r.day === to)?.amount ?? null,
      tim: extra?.daySale ?? null,
      moto: motoDay,
      insurance: samsungPremiumDay,
      commission: extra?.dayCommission ?? null,
      refund: extra?.dayRefund ?? null,
    },
    ops: [samsung, t, moto],
    growthSales: [sales, tr],
    motoPeriodo: {
      mes: !!mo?.asOf && mo.asOf.startsWith(period),
      ano: !!ya?.asOf && (ya.method === 'annual' || manualMonths.filter(r => r.month <= period).length === +period.slice(-2)),
    },
    services: services?.rows || [],
    warnings,
    samsungDays,
    to,
    excluded: (extra?.insurance || []).filter((r) => !insurance.includes(r)),
  };
}

export type Mode = 'month' | 'ytd' | 'year';
export function figures(source: ReturnType<typeof rollup>, mode: Mode, to: string, today: string) {
  const one = mode === 'month';
  const points = one ? source.series.slice(-1) : source.series;
  const current = to === today;
  const revenue = one ? source.month : source.ytd;
  const projection = !current
    ? null
    : one
      ? source.forecast
      : source.coverage === points.length || ('yearComplete' in source && source.yearComplete)
        ? source.yearForecast
        : null;
  const premium = sum(points.map((x) => x.premium));
  const policyCount = points.some((p) => p.premium != null && p.policies == null)
    ? null
    : sum(points.map((x) => x.policies));
  const total =
    revenue == null || points.some((p) => p.premium == null || p.now == null)
      ? null
      : sum([revenue, premium]);
  const valid = points.filter((p) => p.premium != null).length;
  const complete = valid === points.length;
  const insuranceTrend =
    complete && current
      ? scale(premium, one ? factor(to) : days(to.slice(0, 4) + '-12-31') / days(to))
      : null;
  const withInsurance =
    total != null && projection != null && insuranceTrend != null ? sum([projection, insuranceTrend]) : null;
  const salesMonths = points.filter((p) => p.now != null).length;
  const value = (field: 'devices' | 'services') =>
    points.some((p) => p.now != null && p[field] == null) ? null : sum(points.map((p) => p[field]));
  return {
    revenue,
    premium,
    policyCount,
    total,
    insuranceTrend,
    projection,
    withInsurance,
    valid,
    complete,
    salesMonths,
    expected: points.length,
    devices: value('devices'),
    services: value('services'),
    growth: one ? source.delta : source.yearDelta,
    last: points
      .map((p) => p.lastPolicy)
      .sort()
      .slice(-1)[0],
  };
}
