import { readMetasToken, verifyMetasToken } from '../metas/metas.session';
/**
 * Motorola — faturamento 100% manual na base PRINCIPAL do TeleFluxo.
 *
 * Montagem:
 *   app.use('/api/motorola', createMotorolaRoutes({ prisma }));
 *
 * Armazena só um valor por DIA, MÊS e ANO. Sem SQLite separado,
 * sem tabela de auditoria, sem integração externa e sem migrar/resetar bancos.
 * Os valores são manuais; nenhuma configuração de editor nem token adicional é exigido.
 * O menu administrativo do TeleFluxo determina quem acessa a tela de edição.
 */
import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';

type Params = { prisma: PrismaClient };
type PeriodType = 'daily' | 'monthly' | 'annual';
type ManualRow = {
  period_type: string;
  period_key: string;
  amount_cents: bigint | number;
  as_of: string;
  updated_at: string;
};
const brazilToday = () => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const p = (key: string) => parts.find((v) => v.type === key)?.value || '';
  return `${p('year')}-${p('month')}-${p('day')}`;
};
const isDate = (day: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const value = new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === day;
};
const dayCount = (a: string, b: string) =>
  Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;
const cents = (raw: unknown): number | null => {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 100_000_000_000) return null;
  const result = Math.round(raw * 100);
  return Number.isSafeInteger(result) && Math.abs(result / 100 - raw) < 0.00001 ? result : null;
};
const value = (raw: bigint | number | null | undefined) => (raw == null ? null : Number(raw) / 100);
const MAX_DAYS = 366;
const createSql = `CREATE TABLE IF NOT EXISTS motorola_manual_revenue(
  period_type TEXT NOT NULL CHECK(period_type IN ('daily','monthly','annual')),
  period_key TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents>=0),
  as_of TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(period_type,period_key)
)`;

export function createMotorolaRoutes({ prisma }: Params) {
  const router = Router();
  let initial: Promise<void> | null = null;
  const ensure = () => {
    if (!initial)
      initial = prisma
        .$executeRawUnsafe(createSql)
        .then(() => undefined)
        .catch((e) => {
          initial = null;
          throw e;
        });
    return initial;
  };
  const getRow = async (type: PeriodType, key: string) => {
    const rows = await prisma.$queryRawUnsafe<ManualRow[]>(
      `SELECT period_type,period_key,amount_cents,as_of,updated_at
       FROM motorola_manual_revenue WHERE period_type=? AND period_key=? LIMIT 1`,
      type,
      key,
    );
    return rows[0] || null;
  };
  const editor = async (authorization?: string) => {
    const token = (authorization || '').replace(/^Bearer\s+/i, '');
    const id = readMetasToken(token);
    const user = id ? await prisma.user.findUnique({ where: { id } }) : null;
    return (
      !!user &&
      verifyMetasToken(token, user.password) === id &&
      user.email.trim().toLowerCase() === 'admin@telefluxo.com' &&
      ['', 'ACTIVE', 'ATIVO', 'ATIVA'].includes(
        String(user.status || '')
          .trim()
          .toUpperCase(),
      )
    );
  };
  router.get('/access', async (req, res) => {
    try {
      return res.json({
        canRead: true,
        canEdit: await editor(req.headers.authorization),
        editorConfigured: true,
      });
    } catch {
      return res.status(500).json({ error: 'Falha na sessão.' });
    }
  });
  router.post(['/months', '/records', '/canvass'], async (req, res, next) => {
    try {
      if (!(await editor(req.headers.authorization)))
        return res.status(403).json({ error: 'Entre com o perfil administrador para editar lançamentos.' });
      return next();
    } catch {
      return res.status(500).json({ error: 'Falha na sessão.' });
    }
  });
  const ensureCanvas = () =>
    prisma.$executeRawUnsafe(
      'CREATE TABLE IF NOT EXISTS tim_canvass(month TEXT PRIMARY KEY,amount_cents INTEGER NOT NULL,updated_at TEXT NOT NULL)',
    );
  router.get('/canvass', async (req, res) => {
    const year = String(req.query.year || '');
    if (!/^20[0-9]{2}$/.test(year)) return res.status(400).json({ error: 'Ano inválido' });
    try {
      await ensureCanvas();
      const rows = await prisma.$queryRawUnsafe<{ month: string; amount_cents: bigint }[]>(
        'SELECT month,amount_cents FROM tim_canvass WHERE month BETWEEN ? AND ? ORDER BY month',
        year + '-01',
        year + '-12',
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        rows: rows.map((r) => ({ month: r.month, amount: value(r.amount_cents), asOf: r.month + '-01' })),
      });
    } catch {
      return res.status(500).json({ error: 'Falha ao consultar CANVASS' });
    }
  });
  router.get('/months', async (req, res) => {
    const year = String(req.query.year || '');
    if (!/^20\d{2}$/.test(year)) return res.status(400).json({ error: 'Ano inválido.' });
    try {
      await ensure();
      const rows = await prisma.$queryRawUnsafe<ManualRow[]>(
        "SELECT * FROM motorola_manual_revenue WHERE period_type='monthly' AND period_key BETWEEN ? AND ? ORDER BY period_key",
        Number(year) - 1 + '-01',
        year + '-12',
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        rows: rows.map((r) => ({ month: r.period_key, amount: value(r.amount_cents), asOf: r.as_of })),
      });
    } catch {
      return res.status(500).json({ error: 'Falha ao consultar fechamentos.' });
    }
  });
  router.post(['/months', '/canvass'], async (req, res) => {
    try {
      const today = brazilToday(),
        year = String(req.body?.year || ''),
        rows = req.body?.rows;
      if (!/^20[2-9]\d$/.test(year) || !Array.isArray(rows) || !rows.length || rows.length > 12)
        return res.status(400).json({ error: 'Informe os meses do ano selecionado.' });
      const changes = new Map<string, { amount: number | null; day: string }>();
      for (const row of rows) {
        const month = String(row?.month || ''),
          amount = cents(row?.amount);
        if (
          (row?.amount !== null && amount === null) ||
          !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
          month.slice(0, 4) !== year ||
          month > today.slice(0, 7) ||
          changes.has(month)
        )
          return res.status(400).json({ error: 'Confira os meses e os valores preenchidos.' });
        const end = new Date(Date.UTC(+year, Number(month.slice(-2)), 0)).toISOString().slice(0, 10);
        changes.set(month, { amount, day: end > today ? today : end });
      }
      await ensure();
      const canvas = req.path === '/canvass';
      if (canvas) await ensureCanvas();
      const stamp = new Date().toISOString();
      await prisma.$transaction(async (tx) => {
        for (const [month, { amount, day }] of changes) {
          if (canvas) {
            if (amount === null) await tx.$executeRawUnsafe('DELETE FROM tim_canvass WHERE month=?', month);
            else
              await tx.$executeRawUnsafe(
                'INSERT INTO tim_canvass(month,amount_cents,updated_at) VALUES(?,?,?) ON CONFLICT(month) DO UPDATE SET amount_cents=excluded.amount_cents,updated_at=excluded.updated_at',
                month,
                amount,
                stamp,
              );
            continue;
          }
          if (amount === null) {
            await tx.$executeRawUnsafe(
              "DELETE FROM motorola_manual_revenue WHERE period_type='monthly' AND period_key=?",
              month,
            );
            continue;
          }
          await tx.$executeRawUnsafe(
            `INSERT INTO motorola_manual_revenue(period_type,period_key,amount_cents,as_of,updated_at)
            VALUES('monthly',?,?,?,?) ON CONFLICT(period_type,period_key) DO UPDATE SET
            amount_cents=excluded.amount_cents,as_of=excluded.as_of,updated_at=excluded.updated_at`,
            month,
            amount,
            day,
            stamp,
          );
        }
      });
      return res.json({ saved: changes.size });
    } catch {
      return res.status(500).json({ error: 'Não foi possível salvar os fechamentos.' });
    }
  });
  router.get('/values', async (req, res) => {
    const day = String(req.query.day || brazilToday());
    if (!isDate(day) || day > '2099-12-31') return res.status(400).json({ error: 'Data inválida.' });
    try {
      await ensure();
      const [daily, monthly, annual] = await Promise.all([
        getRow('daily', day),
        getRow('monthly', day.slice(0, 7)),
        getRow('annual', day.slice(0, 4)),
      ]);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        day,
        month: day.slice(0, 7),
        year: day.slice(0, 4),
        dailyRevenue: value(daily?.amount_cents),
        monthlyRevenue: value(monthly?.amount_cents),
        annualRevenue: value(annual?.amount_cents),
        dailyAsOf: daily?.as_of || null,
        monthlyAsOf: monthly?.as_of || null,
        annualAsOf: annual?.as_of || null,
        updatedAt: annual?.updated_at || monthly?.updated_at || daily?.updated_at || null,
      });
    } catch (e) {
      console.error('[Motorola] values', e);
      return res.status(500).json({ error: 'Falha ao consultar valores Motorola.' });
    }
  });
  // Lista lançamentos DIÁRIOS do mês, não é histórico de alterações.
  router.get('/records', async (req, res) => {
    const month = String(req.query.month || brazilToday().slice(0, 7));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return res.status(400).json({ error: 'Mês inválido.' });
    try {
      await ensure();
      const rows = await prisma.$queryRawUnsafe<ManualRow[]>(
        `SELECT period_type,period_key,amount_cents,as_of,updated_at
         FROM motorola_manual_revenue
         WHERE period_type='daily' AND substr(period_key,1,7)=?
         ORDER BY period_key DESC LIMIT 31`,
        month,
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        month,
        rows: rows.map((row) => ({
          day: row.period_key,
          dailyRevenue: value(row.amount_cents),
          updatedAt: row.updated_at,
        })),
      });
    } catch (e) {
      console.error('[Motorola] records', e);
      return res.status(500).json({ error: 'Falha ao consultar lançamentos do mês.' });
    }
  });
  // Retorna o indicador apropriado ao intervalo, somente se ele é aplicável.
  router.get('/summary', async (req, res) => {
    const from = String(req.query.startDate || ''),
      to = String(req.query.endDate || '');
    if (!isDate(from) || !isDate(to) || from > to || dayCount(from, to) > MAX_DAYS)
      return res.status(400).json({ error: 'Período inválido (máximo de 366 dias).' });
    try {
      await ensure();
      const rows = await prisma.$queryRawUnsafe<ManualRow[]>(
        'SELECT * FROM motorola_manual_revenue WHERE as_of BETWEEN ? AND ? ORDER BY as_of',
        from,
        to,
      );
      const daily = rows.filter((r) => r.period_type === 'daily');
      const annual =
        from.endsWith('-01-01') &&
        from.slice(0, 4) === to.slice(0, 4) &&
        (req.query.level === 'year' || (!req.query.level && to.slice(5, 7) !== '01'))
          ? rows.find((r) => r.period_type === 'annual')
          : undefined;
      const months = rows.filter(
        (r) =>
          r.period_type === 'monthly' &&
          r.period_key + '-01' >= from &&
          (!annual || r.period_key + '-01' > annual.as_of) &&
          (from !== to || req.query.level === 'month' || req.query.level === 'year'),
      );
      const accepted = [
        ...months,
        ...daily.filter(
          (r) =>
            (!annual || r.as_of > annual.as_of) &&
            !months.some((m) => r.as_of.startsWith(m.period_key) && r.as_of <= m.as_of),
        ),
      ];
      if (annual) accepted.push(annual);
      const amount = accepted.reduce((a, r) => a + Number(r.amount_cents), 0) / 100;
      return res.json({
        operation: 'MOTOROLA',
        startDate: from,
        endDate: to,
        revenue: amount,
        method: annual ? 'annual' : months.length ? 'monthly' : 'daily',
        complete: true,
        asOf:
          accepted
            .map((r) => r.as_of)
            .sort()
            .pop() || null,
        expectedDays: dayCount(from, to),
        recordedDays: daily.length,
        updatedAt:
          accepted
            .map((r) => r.updated_at)
            .sort()
            .pop() || null,
        stores: [],
        warnings: [],
      });
    } catch (e) {
      console.error('[Motorola] summary', e);
      return res.status(500).json({ error: 'Falha ao consultar resumo Motorola.' });
    }
  });
  router.post('/records', async (req, res) => {
    const day = String(req.body?.day || '');
    const today = brazilToday();
    if (!isDate(day) || day < '2020-01-01' || day > today)
      return res.status(400).json({ error: 'Selecione uma data de referência válida, até hoje.' });
    const payload: Array<[PeriodType, string, number | null]> = [];
    for (const [key, type, periodKey] of [
      ['dailyRevenue', 'daily', day],
      ['monthlyRevenue', 'monthly', day.slice(0, 7)],
      ['annualRevenue', 'annual', day.slice(0, 4)],
    ] as const) {
      const raw = req.body?.[key];
      if (raw === undefined) continue;
      if (raw === null) {
        payload.push([type, periodKey, null]);
        continue;
      }
      const money = cents(raw);
      if (money === null)
        return res
          .status(400)
          .json({ error: `Valor inválido para ${key}. Informe reais com até duas casas decimais.` });
      payload.push([type, periodKey, money]);
    }
    if (!payload.length)
      return res.status(400).json({ error: 'Preencha ao menos um dos três faturamentos.' });
    try {
      await ensure();
      const now = new Date().toISOString();
      // A gravação dos campos preenchidos é atômica. Os demais não mudam.
      await prisma.$transaction(async (tx) => {
        for (const [type, periodKey, amount] of payload) {
          if (amount === null) {
            await tx.$executeRawUnsafe(
              'DELETE FROM motorola_manual_revenue WHERE period_type=? AND period_key=?',
              type,
              periodKey,
            );
            continue;
          }
          await tx.$executeRawUnsafe(
            `INSERT INTO motorola_manual_revenue(period_type,period_key,amount_cents,as_of,updated_at)
             VALUES(?,?,?,?,?)
             ON CONFLICT(period_type,period_key) DO UPDATE SET
             amount_cents=excluded.amount_cents,as_of=excluded.as_of,updated_at=excluded.updated_at`,
            type,
            periodKey,
            amount,
            day,
            now,
          );
        }
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true, day, saved: payload.map((x) => x[0]), updatedAt: now });
    } catch (e) {
      console.error('[Motorola] manual upsert', e);
      return res
        .status(500)
        .json({ error: 'Falha ao salvar Motorola. Nenhum valor anterior foi substituído.' });
    }
  });
  return router;
}
