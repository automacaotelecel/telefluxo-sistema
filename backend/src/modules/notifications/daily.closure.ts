/**
 * Fechamento diário TeleFluxo: apenas totais, sem dados individuais.
 * Acesso e disparos são controlados por push.routes.ts.
 * Não calcula o fechamento de um mês inteiro e não altera bancos comerciais.
 */
import type { open } from 'sqlite';
type Database = Awaited<ReturnType<typeof open>>;

export type DailyStore = { store: string; revenue: number };
export type DailyOperation = {
  available: boolean;
  revenue: number | null;
  topStore: DailyStore | null;
  stores: DailyStore[];
  source: string;
  updatedAt: string | null;
  boost?: number;
  salesRevenue?: number;
  boostLoaded?: boolean;
};
export type DailyReport = {
  date: string;
  generatedAt: string;
  provisional: boolean;
  ready: boolean;
  samsung: DailyOperation | null;
  tim: DailyOperation | null;
  warnings: string[];
};
export type SamsungDailyReader = (userId: string, date: string) => Promise<{
  stores: DailyStore[];
  source: string;
}>;

export const brDay = () => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const get = (key: string) => parts.find(p => p.type === key)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
};
export const previousDay = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};
export const validDay = (day: unknown): day is string => {
  if (typeof day !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(day)) return false;
  const date = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day && day <= brDay();
};
const moneyCents = (value: unknown) => {
  const v = Number(value);
  return Number.isFinite(v) ? Math.round(v * 100) : 0;
};
export const aggregateStores = (input: DailyStore[], source: string, updatedAt: string | null, boost?: number): DailyOperation => {
  const byName = new Map<string, number>();
  for (const row of input) {
    const store = String(row.store || '').trim() || 'LOJA NÃO IDENTIFICADA';
    byName.set(store, (byName.get(store) || 0) + moneyCents(row.revenue));
  }
  const stores = [...byName].map(([store, cents]) => ({ store, revenue: cents / 100 }))
    .sort((a, b) => b.revenue - a.revenue || a.store.localeCompare(b.store, 'pt-BR'));
  const cents = [...byName.values()].reduce((sum, n) => sum + n, 0);
  return { available: input.length > 0, revenue: input.length > 0 ? cents / 100 : null,
    topStore: stores[0] || null, stores, source, updatedAt,
    ...(boost !== undefined ? { boost: Math.round(boost * 100) / 100 } : {}) };
};
export async function readTimDay(db: Database, day: string): Promise<DailyOperation> {
  // A TIM registra as vendas e os créditos Boost em tabelas diferentes.
  // Agrega por filial antes de determinar o destaque; créditos não são multiplicados
  // pelo número de itens vendidos naquela loja.
  const [sales, credits, boostPartition, salesStamp] = await Promise.all([
    db.all<{store: string;revenue: number}[]>(
      `SELECT store, COALESCE(SUM(revenue), 0) AS revenue
       FROM tim_sales WHERE date=? GROUP BY store`, day),
    db.all<{store: string;credit: number}[]>(
      `SELECT store, COALESCE(SUM(credit), 0) AS credit
       FROM tim_burst WHERE date=? GROUP BY store`, day),
    db.get<{imported_at: string}>(
      "SELECT imported_at FROM tim_partitions WHERE dataset='burst' AND month=?",
      day.slice(0, 7)),
    db.get<{imported_at: string | null}>(
      "SELECT MAX(imported_at) AS imported_at FROM tim_partitions WHERE dataset='sales'"),
  ]);

  const boostLoaded = Boolean(boostPartition);
  const amounts = new Map<string, number>();
  let salesRevenue = 0;
  let boost = 0;
  for (const row of sales) {
    const amount = Number(row.revenue) || 0;
    salesRevenue += amount;
    amounts.set(row.store, (amounts.get(row.store) || 0) + amount);
  }
  if (boostLoaded) {
    for (const row of credits) {
      const amount = Number(row.credit) || 0;
      boost += amount;
      amounts.set(row.store, (amounts.get(row.store) || 0) + amount);
    }
  }
  const operation = aggregateStores(
    [...amounts].map(([store, revenue]) => ({ store, revenue })),
    'TIM operacional', salesStamp?.imported_at || null,
    boostLoaded ? boost : undefined,
  );
  return {
    ...operation,
    salesRevenue: Math.round(salesRevenue * 100) / 100,
    boostLoaded,
  };
}
export async function buildDailyReport(params: {
  day: string;
  operation: 'SAMSUNG' | 'TIM';
  canViewTim: boolean;
  userId: string;
  getSamsungDaily: SamsungDailyReader;
  connectTim: () => Promise<Database>;
  /** Somente o job, após o horário e a verificação de atualização das bases. */
  closedToday?: boolean;
}): Promise<DailyReport> {
  const today = brDay();
  const report: DailyReport = {
    date: params.day, generatedAt: new Date().toISOString(), provisional: params.day === today && !params.closedToday,
    ready: false, samsung: null, tim: null, warnings: [],
  };
  if (params.operation === 'SAMSUNG') {
    const data = await params.getSamsungDaily(params.userId, params.day);
    report.samsung = aggregateStores(data.stores, `Samsung ${data.source}`, null);
    if (!report.samsung.available) report.warnings.push('Samsung: sem vendas disponíveis para esta data. Confira a última sincronização.');
  }
  if (params.operation === 'TIM' || params.canViewTim) {
    const db = await params.connectTim();
    try { report.tim = await readTimDay(db, params.day); }
    finally { await db.close().catch(() => undefined); }
    if (!report.tim.available) report.warnings.push('TIM: sem vendas operacionais disponíveis para esta data. Confira a última sincronização.');
    if (!report.tim.boostLoaded) report.warnings.push('TIM: Boost não importado para este mês. O total com Boost ainda não pode ser confirmado.');
  }
  if (report.provisional) report.warnings.push('Hoje ainda está em andamento: os valores são parciais.');
  report.ready = !report.provisional &&
    (!report.samsung || report.samsung.available) &&
    (!report.tim || (report.tim.available && report.tim.boostLoaded === true)) &&
    (!!report.samsung || !!report.tim);
  return report;
}
export const formatBrMoney = (value: number | null) =>
  value === null ? 'Indisponível' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(value);
export function notificationBody(report: DailyReport): string {
  const segments: string[] = [];
  if (report.samsung) segments.push(`Samsung: ${formatBrMoney(report.samsung.revenue)} — destaque ${report.samsung.topStore?.store || '—'}`);
  if (report.tim) segments.push(`TIM (vendas + Boost): ${report.tim.boostLoaded ? formatBrMoney(report.tim.revenue) : 'Boost pendente'} — destaque ${report.tim.topStore?.store || '—'}`);
  return `${segments.join(' | ')}. Toque para ver o resumo.`.slice(0, 260);
}
