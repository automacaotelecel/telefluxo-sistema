import type { RequestHandler } from 'express';
import type { open } from 'sqlite';
import { METRICS, scopeWhere, validDate, storeKey } from './tim.core';
type DB = Awaited<ReturnType<typeof open>>;
export const insuranceSchema = `
 CREATE TABLE IF NOT EXISTS tim_insurance(
 date TEXT NOT NULL, store TEXT NOT NULL, seller TEXT NOT NULL,
 source_row INTEGER NOT NULL, status TEXT NOT NULL, plan TEXT NOT NULL,
 amount REAL NOT NULL, PRIMARY KEY(date,source_row));
 CREATE INDEX IF NOT EXISTS tim_insurance_store ON tim_insurance(store,date);`;

// Participa da mesma transação das vendas. Arquivos antigos não apagam seguros.
export async function saveInsurance(db: DB, rows: unknown, allowRegression: boolean) {
  if (!Array.isArray(rows)) throw Error('Seguros inválidos');
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    if (
      !r ||
      !validDate(r.date) ||
      !Number.isFinite(r.amount) || !Number.isSafeInteger(r.quantity??1) ||
      !Number.isSafeInteger(r.source_row) ||
      r.source_row < 2 ||
      ![r.store, r.seller, r.plan, r.status].every(
        (s) => typeof s === 'string' && s.length > 0 && s.length <= 300,
      ) ||
      storeKey(r.store) !== r.store ||
      !r.store.startsWith('TIM ')
    )
      throw Error('Registro de seguro inválido');
    const m = r.date.slice(0, 7);
    if (!groups.has(m)) groups.set(m, []);
    groups.get(m)!.push(r);
  }
  for (const [month, list] of groups) {
    const old = await db.get(
      'SELECT count(*) n,min(date) a,max(date) b FROM tim_insurance WHERE date BETWEEN ? AND ?',
      month + '-01',
      month + '-31',
    );
    const dates = list.map((r) => r.date).sort();
    if (
      !allowRegression &&
      old.n &&
      (old.n > list.length || old.a < dates[0] || old.b > dates[dates.length - 1])
    )
      throw Error('Seguros: arquivo cobre menos dias ou registros.');
    await db.run('DELETE FROM tim_insurance WHERE date BETWEEN ? AND ?', month + '-01', month + '-31');
    const insert = await db.prepare(
      'INSERT INTO tim_insurance(date,store,seller,source_row,status,plan,amount,quantity) VALUES(?,?,?,?,?,?,?,?)',
    );
    try {
      for (const r of list)
        await insert.run(r.date, r.store, r.seller, r.source_row, r.status, r.plan, r.amount,r.quantity??1);
    } finally {
      await insert.finalize();
    }
  }
  return { received: rows.length };
}

export function sellerReport(connect: () => Promise<DB>): RequestHandler {
  return async (req, res) => {
    const { month, store, seller, revision } = req.query;
    if (
      typeof month !== 'string' ||
      !/^20\d\d-(0[1-9]|1[012])$/.test(month) ||
      [store, seller].some((x) => x !== undefined && (typeof x !== 'string' || !x.trim())) ||
      (seller && !store)
    )
      return res.status(400).json({ error: 'Confira a competência, loja e vendedor.' });
    const scope = res.locals.timScope;
    if (store && !scope.network && !scope.stores.includes(store))
      return res.status(403).json({ error: 'Filial não autorizada.' });
    const w = scopeWhere(scope);
    if (typeof store === 'string') {
      w.sql += ' AND store=?';
      w.args.push(store);
    }
    if (typeof seller === 'string') {
      w.sql += ' AND seller=?';
      w.args.push(seller);
    }
    const where = w.sql + ' AND date BETWEEN ? AND ?';
    const args = [...w.args, month + '-01', month + '-31'];
    const prev = new Date(month + '-01T12:00:00Z');
    prev.setUTCMonth(prev.getUTCMonth() - 1);
    const previous = prev.toISOString().slice(0, 7);
    let db: DB | undefined;
    try {
      db = await connect();
      await db.exec('BEGIN');
      const stamp =
        (await db.get('SELECT digest FROM tim_imports ORDER BY rowid DESC LIMIT 1'))?.digest || '';
      if (revision !== undefined && revision !== stamp)
        return res
          .status(409)
          .json({ error: 'A base mudou. Atualize o painel para conferir os lançamentos.' });
      if (seller) {
        const details = async (table: string, fields: string) =>
          db!.all(
            'SELECT date,source_row,' +
              fields +
              ' FROM ' +
              table +
              ' WHERE ' +
              where +
              ' ORDER BY date DESC,source_row',
            ...args,
          );
        const sales = await details(
          'tim_sales',
          'order_id,order_type,product_code,product,category,quantity,revenue,film,modality',
        );
        const services = await details(
          'tim_services',
          'sale_date,modality,category,plan,old_plan,status,plan_value,franchise,loyalty,classification',
        );
        const insurance = await details('tim_insurance', 'plan,status,amount');
        await db.exec('COMMIT');
        return res.json({ sales, services, insurance });
      }
      // Agregar cada fonte separadamente evita multiplicar produtos por ativações.
      const sales = await db.all(
        `SELECT store,seller,max(date) lastDate,${METRICS.sales},
    SUM(CASE WHEN category='APARELHO' THEN revenue ELSE 0 END) devicesValue,
    SUM(CASE WHEN category IN ('ACESSORIO','ACESSORIOS','ACESSORIOS TIM') THEN revenue ELSE 0 END) accessoriesValue,
    SUM(CASE WHEN category IN ('CHIP','CHIPS') THEN revenue ELSE 0 END) chipsValue,
    SUM(CASE WHEN category IN ('CHIP','CHIPS') THEN quantity ELSE 0 END) chips
    FROM tim_sales WHERE ${where} GROUP BY store,seller`,
        ...args,
      );
      // O fechamento por vendedor tem prioridade sobre uma carga diária parcial.
      const closed = await db.get('SELECT 1 FROM tim_annual_detail_months WHERE month=?', previous);
      const prior = closed ? await db.all(
        `SELECT store,seller,sum(cents)/100.0 revenue,max(date) lastDate FROM tim_annual_sellers_daily WHERE ${where} GROUP BY store,seller`,
        ...w.args, previous+'-01', previous+'-31',
      ) : await db.all(
        `SELECT store,seller,sum(revenue) revenue,max(date) lastDate FROM tim_sales WHERE ${where} GROUP BY store,seller`,
        ...w.args,
        previous + '-01',
        previous + '-31',
      );
      const services = await db.all(
        `SELECT store,seller,modality,category,status,count(*) records,sum(franchise) franchise,max(date) lastDate
    FROM tim_services WHERE ${where} GROUP BY store,seller,modality,category,status`,
        ...args,
      );
      const insurance = await db.all(
        `SELECT store,seller,count(*) records,sum(amount) amount FROM tim_insurance WHERE ${where} GROUP BY store,seller`,
        ...args,
      );
      await db.exec('COMMIT');
      return res.json({ sales, prior, services, insurance, revision: stamp });
    } catch (e) {
      console.error('[TIM vendedores]', e);
      return res.status(500).json({ error: 'Falha na consulta de vendedores TIM.' });
    } finally {
      if (db) await db.close().catch(() => undefined);
    }
  };
}
