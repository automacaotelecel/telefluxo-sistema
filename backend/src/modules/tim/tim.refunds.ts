import type { open } from 'sqlite';
import { validDate, storeKey } from './tim.core';
type DB = Awaited<ReturnType<typeof open>>;
export async function ensureFinance(db: DB) {
  await db.exec(`CREATE TABLE IF NOT EXISTS tim_refunds (
   date TEXT NOT NULL,store TEXT NOT NULL,source_row INTEGER NOT NULL,
   price REAL NOT NULL,adm REAL NOT NULL,rebate REAL NOT NULL, PRIMARY KEY(date,source_row));
   CREATE INDEX IF NOT EXISTS tim_refunds_store ON tim_refunds(store,date)`);
  if (!(await db.all('PRAGMA table_info(tim_insurance)')).some((c) => c.name === 'quantity'))
    await db.exec('ALTER TABLE tim_insurance ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1');
}
// A transação e a invalidação de cache são compartilhadas com vendas e serviços.
export async function saveRefunds(db: DB, rows: unknown, allow: boolean) {
  if (!Array.isArray(rows)) throw Error('Reembolsos inválidos');
  const byMonth = new Map<string, any[]>();
  for (const r of rows) {
    if (
      !r ||
      !validDate(r.date) ||
      typeof r.store !== 'string' ||
      !r.store.startsWith('TIM ') ||
      storeKey(r.store) !== r.store ||
      !Number.isSafeInteger(r.source_row) ||
      r.source_row < 2 ||
      ![r.price, r.adm, r.rebate].every(Number.isFinite)
    )
      throw Error('Linha inválida em REEMBOLSOS');
    const m = r.date.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m)!.push(r);
  }
  for (const [month, list] of byMonth) {
    const dates = list.map((r) => r.date).sort();
    const old = await db.get(
      'SELECT count(*) n,min(date) a,max(date) b FROM tim_refunds WHERE date BETWEEN ? AND ?',
      month + '-01',
      month + '-31',
    );
    if (!allow && old.n && (old.n > list.length || old.a < dates[0] || old.b > dates[dates.length - 1]))
      throw Error('REEMBOLSOS: mês com menos registros ou dias.');
    await db.run('DELETE FROM tim_refunds WHERE date BETWEEN ? AND ?', month + '-01', month + '-31');
    const stmt = await db.prepare(
      'INSERT INTO tim_refunds(date,store,source_row,price,adm,rebate) VALUES(?,?,?,?,?,?)',
    );
    try {
      for (const r of list) await stmt.run(r.date, r.store, r.source_row, r.price, r.adm, r.rebate);
    } finally {
      await stmt.finalize();
    }
  }
  return { received: rows.length, months: [...byMonth.keys()] };
}
