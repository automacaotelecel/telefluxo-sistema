/**
 * TeleFluxo Web Push — inscrição, resumo manual e fechamento automático.
 * Automação sem cron interno: o Windows chama endpoint autenticado; não altera bancos comerciais.
 * Um terceiro SQLite persistente guarda SOMENTE endpoints vinculados ao titular autenticado.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import { readMetasToken, verifyMetasToken } from '../metas/metas.session';
import { timUsersModule } from '../tim/tim.users';
import { accessScope } from '../tim/tim.core';
import { buildDailyReport, brDay, previousDay, validDay, notificationBody } from './daily.closure';
import type { SamsungDailyReader, DailyReport } from './daily.closure';
import { automationTokenValid, brazilParts, checkDailySources } from './daily.automation';

type OpenDb = Awaited<ReturnType<typeof open>>;
type Identity = { operation: 'SAMSUNG' | 'TIM'; userId: string; canViewTim: boolean };
type PushSubscriptionData = { endpoint: string; keys: { p256dh: string; auth: string } };
// A dependência `web-push` é carregada apenas na operação de envio.
// O pacote deve ser instalado no backend antes do build/deploy (veja o manual).
type WebPushDriver = {
  setVapidDetails: (subject: string, publicKey: string, privateKey: string) => void;
  sendNotification: (subscription: PushSubscriptionData, payload: string, options?: Record<string, unknown>) => Promise<unknown>;
};

const schema = `
 CREATE TABLE IF NOT EXISTS push_subscriptions (
   id TEXT PRIMARY KEY,
   operation TEXT NOT NULL CHECK(operation IN ('SAMSUNG','TIM')),
   user_id TEXT NOT NULL,
   endpoint TEXT NOT NULL,
   p256dh TEXT NOT NULL,
   auth TEXT NOT NULL,
   created_at TEXT NOT NULL,
   updated_at TEXT NOT NULL
 );
 CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(operation,user_id);
 CREATE TABLE IF NOT EXISTS push_test_sends (
   subscription_id TEXT PRIMARY KEY,
   sent_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS push_daily_test_sends (
   subscription_id TEXT PRIMARY KEY,
   sent_at INTEGER NOT NULL,
   closing_date TEXT NOT NULL
 );
 -- Índice único por DIA + DISPOSITIVO. "reserved" evita envios duplicados
 -- mesmo se o agendamento rodar duas vezes ou o processo reiniciar no meio.
 CREATE TABLE IF NOT EXISTS push_daily_dispatch (
   closing_date TEXT NOT NULL,
   subscription_id TEXT NOT NULL,
   operation TEXT NOT NULL,
   user_id TEXT NOT NULL,
   state TEXT NOT NULL CHECK(state IN ('reserved','accepted','failed')),
   created_at TEXT NOT NULL,
   finished_at TEXT,
   error_code TEXT,
   PRIMARY KEY(closing_date, subscription_id)
 );
`;
const tokenFrom = (req: Request) => String(req.header('authorization') || '').replace(/^Bearer\s+/i, '').trim();
const endpointId = (endpoint: string) => crypto.createHash('sha256').update(endpoint).digest('hex');
const normalize = (value: unknown) => String(value || '').trim().toUpperCase();
const validKey = (x: unknown, max: number) => typeof x === 'string' && x.length >= 8 && x.length <= max && /^[A-Za-z0-9_-]+={0,2}$/.test(x);
const validEndpoint = (endpoint: unknown): endpoint is string => {
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || endpoint.length < 30) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    // Impede que o backend faça POST para um endereço arbitrário fornecido pelo cliente.
    return host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
      host === 'web.push.apple.com' || host.endsWith('.push.apple.com') ||
      host === 'notify.windows.com' || host.endsWith('.notify.windows.com') ||
      host.endsWith('.push.microsoft.com');
  } catch { return false; }
};
const validSubscription = (value: unknown): value is PushSubscriptionData => {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<PushSubscriptionData>;
  return validEndpoint(s.endpoint) && !!s.keys && validKey(s.keys.p256dh, 256) && validKey(s.keys.auth, 128);
};
const publicKey = () => String(process.env.TELEFLUXO_VAPID_PUBLIC_KEY || '').trim();
const privateKey = () => String(process.env.TELEFLUXO_VAPID_PRIVATE_KEY || '').trim();
const subject = () => String(process.env.TELEFLUXO_VAPID_SUBJECT || '').trim();
const configured = () => validKey(publicKey(), 256) && validKey(privateKey(), 256) && /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject());

export function createPushRoutes(params: { prisma: PrismaClient; databaseDir: string; timDbPath: string; getSamsungDaily: SamsungDailyReader }) {
  const router = Router();
  const filename = path.join(params.databaseDir, 'telefluxo_push.db');
  let initializing: Promise<void> | null = null;
  const ensureDb = () => {
    if (!initializing) initializing = (async () => {
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      const db = await open({ filename, driver: sqlite3.Database });
      try { await db.exec('PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL;'); await db.exec(schema); }
      finally { await db.close(); }
    })().catch(e => { initializing = null; throw e; });
    return initializing;
  };
  const connectPush = async () => {
    await ensureDb();
    const db = await open({ filename, driver: sqlite3.Database });
    await db.exec('PRAGMA busy_timeout=10000;');
    return db;
  };
  const connectTim = async () => {
    if (!fs.existsSync(params.timDbPath)) throw new Error('Banco TIM ainda não está disponível.');
    const db = await open({ filename: params.timDbPath, driver: sqlite3.Database });
    await db.exec('PRAGMA busy_timeout=10000;');
    return db;
  };
  const timUsers = timUsersModule(connectTim);
  const authorize = async (req: Request): Promise<Identity | null> => {
    const token = tokenFrom(req);
    if (token.startsWith('tim1.')) {
      const result = await timUsers.verifyTimUser(token);
      if (!result || result.identity.role !== 'GERENTE_TIM' || !result.scope.network) return null;
      return { operation: 'TIM', userId: result.identity.id, canViewTim: true };
    }
    const id = readMetasToken(token);
    if (!id) return null;
    const u = await params.prisma.user.findUnique({ where: { id } });
    if (!u || verifyMetasToken(token, u.password) !== id || normalize(u.status) !== 'ACTIVE') return null;
    // Somente perfis administrativos da operação Samsung/geral; nunca uma conta TIM.
    if (normalize(u.operation) === 'TIM' || normalize(u.role) === 'LOJA') return null;
    const role = normalize(u.role);
    if (!u.isAdmin && !['CEO', 'DIRETOR', 'DIRETORIA', 'MASTER'].includes(role)) return null;
    return { operation: 'SAMSUNG', userId: id, canViewTim: accessScope(u)?.network === true };
  };
  const noStore = (_req: Request, res: Response, next: () => void) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  };
  router.use(noStore);
  // FASE 3 — Job autenticado por credencial EXCLUSIVA. Montado ANTES do
  // middleware de sessão do usuário; usuários TIM/Samsung não acionam este job.
  // Habilitação explícita via TELEFLUXO_CLOSE_AUTOMATION_ENABLED=1.
  router.post('/daily/automation', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!automationTokenValid(tokenFrom(req))) {
      return res.status(401).json({ error: 'Autorização do agendador inválida.' });
    }
    const dryRun = req.body?.dry_run === true;
    if (!dryRun && process.env.TELEFLUXO_CLOSE_AUTOMATION_ENABLED !== '1') {
      return res.status(409).json({ error: 'Automação desativada. Configure TELEFLUXO_CLOSE_AUTOMATION_ENABLED=1 somente após validar o fechamento.' });
    }
    if (!configured()) return res.status(503).json({ error: 'VAPID não configurado no Render.' });
    let db: OpenDb | null = null;
    let timDb: OpenDb | null = null;
    try {
      const day = brazilParts().day;
      db = await connectPush();
      timDb = await connectTim();
      const health = await checkDailySources({ databaseDir: params.databaseDir, timDb, day });
      const devices = await db.all<Array<{
        id: string; operation: 'SAMSUNG' | 'TIM'; user_id: string;
        endpoint: string; p256dh: string; auth: string;
      }>>(`SELECT id, operation, user_id, endpoint, p256dh, auth
           FROM push_subscriptions ORDER BY operation, user_id, created_at`);

      // Revalida o cadastro a cada disparo: contas desativadas nunca recebem.
      const audience: Array<{
        device: typeof devices[number]; report: DailyReport;
      }> = [];
      const reports = new Map<string, DailyReport>();
      for (const device of devices) {
        const key = `${device.operation}|${device.user_id}`;
        let report = reports.get(key);
        if (!report) {
          if (device.operation === 'TIM') {
            const user = await timDb.get<{role: string; active: number}>(
              'SELECT role, active FROM tim_users WHERE id=?', device.user_id);
            if (!user || user.role !== 'GERENTE_TIM' || user.active !== 1) continue;
          } else {
            const user = await params.prisma.user.findUnique({ where: { id: device.user_id } });
            if (!user || normalize(user.status) !== 'ACTIVE' || normalize(user.operation) === 'TIM') continue;
            const role = normalize(user.role);
            if (!user.isAdmin && !['CEO','DIRETOR','DIRETORIA','MASTER'].includes(role)) continue;
          }
          let canViewTim = false;
          if (device.operation === 'SAMSUNG') {
            const user = await params.prisma.user.findUnique({ where: { id: device.user_id } });
            canViewTim = !!user && accessScope(user)?.network === true;
          }
          report = await buildDailyReport({
            day, operation: device.operation, canViewTim, userId: device.user_id,
            getSamsungDaily: params.getSamsungDaily, connectTim,
            closedToday: health.afterCutoff,
          });
          reports.set(key, report);
        }
        audience.push({ device, report });
      }
      const errors: string[] = [...health.warnings];
      if (!audience.length) errors.push('Nenhum dispositivo administrativo ativo e autorizado está inscrito.');
      if (audience.some(({ report }) => !report.ready)) errors.push('Há fechamento sem dados suficientes em uma das operações; envio cancelado para todos.');
      const sent = await db.get<{count:number}>(
        "SELECT COUNT(*) AS count FROM push_daily_dispatch WHERE closing_date=?", day);
      const response = {
        ok: true, date: day, dry_run: dryRun, enabled: process.env.TELEFLUXO_CLOSE_AUTOMATION_ENABLED === '1',
        readiness: health, subscribed: devices.length, authorized: audience.length,
        previouslyAttempted: Number(sent?.count || 0), warnings: errors,
        operations: [...reports.entries()].map(([account, report]) => ({
          operation: account.split('|')[0],
          samsung: report.samsung?.revenue ?? null, tim: report.tim?.revenue ?? null,
          boost: report.tim?.boost ?? null, ready: report.ready,
        })),
      };
      if (dryRun) return res.json(response);
      if (errors.length) return res.status(409).json({ ...response, ok: false, error: 'Fechamento não autorizado: confira a data, sincronização e os dados.' });

      const driver = require('web-push') as WebPushDriver;
      driver.setVapidDetails(subject(), publicKey(), privateKey());
      const outcome = { accepted: 0, alreadyAttempted: 0, failed: 0, expired: 0 };
      for (const { device, report } of audience) {
        // Reserva atômica, persistente, antes da chamada à rede.
        const reserved = await db.run(`INSERT OR IGNORE INTO push_daily_dispatch
          (closing_date,subscription_id,operation,user_id,state,created_at)
          VALUES(?,?,?,?,'reserved',?)`, day, device.id, device.operation, device.user_id, new Date().toISOString());
        if (reserved.changes !== 1) { outcome.alreadyAttempted++; continue; }
        const url = device.operation === 'TIM' ? `/tim?fechamento=${day}` : `/?fechamento=${day}`;
        const payload = JSON.stringify({
          title: `Fechamento ${day.slice(8, 10)}/${day.slice(5, 7)}`,
          body: notificationBody(report), url,
          icon: device.operation === 'TIM' ? '/tim/icon-192.png' : '/logo2.png',
          tag: `telefluxo-close-${device.operation.toLowerCase()}-${day}`,
        });
        try {
          await driver.sendNotification({endpoint: device.endpoint, keys: {p256dh: device.p256dh, auth: device.auth}}, payload, {TTL: 12 * 3600});
          await db.run(`UPDATE push_daily_dispatch SET state='accepted',finished_at=?
            WHERE closing_date=? AND subscription_id=?`, new Date().toISOString(), day, device.id);
          outcome.accepted++;
        } catch (failure) {
          const code = Number((failure as { statusCode?: number })?.statusCode || 0);
          await db.run(`UPDATE push_daily_dispatch SET state='failed',finished_at=?,error_code=?
            WHERE closing_date=? AND subscription_id=?`, new Date().toISOString(), String(code || 'transport'), day, device.id);
          if (code === 404 || code === 410) {
            await db.run('DELETE FROM push_subscriptions WHERE id=?', device.id);
            outcome.expired++;
          } else {
            outcome.failed++;
            console.warn('[daily automation] push transport rejected', code || 'unknown');
          }
        }
      }
      return res.json({ ...response, result: outcome });
    } catch (error) {
      console.error('[daily automation]', error instanceof Error ? error.message : String(error));
      return res.status(500).json({ error: 'Falha interna no fechamento automático; confira os logs do Render.' });
    } finally {
      if (timDb) await timDb.close().catch(() => undefined);
      if (db) await db.close().catch(() => undefined);
    }
  });

  router.use(async (req, res, next) => {
    try {
      const identity = await authorize(req);
      if (!identity) return res.status(403).json({ error: 'Somente administradores autorizados podem usar notificações.' });
      res.locals.pushIdentity = identity;
      next();
    } catch (e) {
      console.error('[push] auth', e instanceof Error ? e.message : String(e));
      return res.status(500).json({ error: 'Não foi possível validar a sessão.' });
    }
  });
  const identityFrom = (res: Response) => res.locals.pushIdentity as Identity;

  router.get('/status', async (_req, res) => {
    let db: OpenDb | null = null;
    try {
      db = await connectPush();
      const { operation, userId } = identityFrom(res);
      const rows = await db.all<{endpoint: string}[]>(
        'SELECT endpoint FROM push_subscriptions WHERE operation=? AND user_id=? ORDER BY created_at DESC', operation, userId);
      return res.json({ configured: configured(), publicKey: configured() ? publicKey() : null, endpoints: rows.map(r => r.endpoint) });
    } catch (e) {
      console.error('[push] status', e instanceof Error ? e.message : String(e));
      return res.status(500).json({ error: 'Falha ao consultar notificações.' });
    } finally { if (db) await db.close().catch(() => undefined); }
  });

  router.post('/subscribe', async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'VAPID não configurado no Render.' });
    const subscription: unknown = req.body?.subscription;
    if (!validSubscription(subscription)) return res.status(400).json({ error: 'Inscrição push inválida.' });
    let db: OpenDb | null = null;
    try {
      db = await connectPush();
      const { operation, userId } = identityFrom(res);
      const id = endpointId(subscription.endpoint);
      const other = await db.get<{operation:string; user_id:string}>('SELECT operation,user_id FROM push_subscriptions WHERE id=?', id);
      if (other && (other.operation !== operation || other.user_id !== userId)) return res.status(409).json({ error: 'Dispositivo associado a outra conta. Remova a inscrição antiga primeiro.' });
      const total = await db.get<{n:number}>('SELECT COUNT(*) AS n FROM push_subscriptions WHERE operation=? AND user_id=?', operation, userId);
      if (!other && (total?.n || 0) >= 10) return res.status(429).json({ error: 'Máximo de 10 dispositivos por administrador.' });
      const now = new Date().toISOString();
      await db.run(`INSERT INTO push_subscriptions(id,operation,user_id,endpoint,p256dh,auth,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth,updated_at=excluded.updated_at`,
        id, operation, userId, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, now, now);
      return res.json({ ok: true });
    } catch (e) {
      console.error('[push] subscribe', e instanceof Error ? e.message : String(e));
      return res.status(500).json({ error: 'Falha ao cadastrar dispositivo.' });
    } finally { if (db) await db.close().catch(() => undefined); }
  });

  router.post('/unsubscribe', async (req, res) => {
    if (!validEndpoint(req.body?.endpoint)) return res.status(400).json({ error: 'Dispositivo inválido.' });
    let db: OpenDb | null = null;
    try {
      db = await connectPush();
      const { operation, userId } = identityFrom(res);
      const id = endpointId(req.body.endpoint);
      await db.run('DELETE FROM push_subscriptions WHERE id=? AND operation=? AND user_id=?', id, operation, userId);
      return res.json({ ok: true });
    } catch (e) {
      console.error('[push] unsubscribe', e instanceof Error ? e.message : String(e));
      return res.status(500).json({ error: 'Falha ao desativar notificações.' });
    } finally { if (db) await db.close().catch(() => undefined); }
  });

  router.post('/test', async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'VAPID não configurado.' });
    if (!validEndpoint(req.body?.endpoint)) return res.status(400).json({ error: 'Dispositivo inválido.' });
    let db: OpenDb | null = null;
    try {
      db = await connectPush();
      const { operation, userId } = identityFrom(res);
      const id = endpointId(req.body.endpoint);
      const row = await db.get<{endpoint:string;p256dh:string;auth:string}>(
        'SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE id=? AND operation=? AND user_id=?', id, operation, userId);
      if (!row) return res.status(404).json({ error: 'Ative as notificações neste dispositivo antes do teste.' });
      const now = Date.now();
      // Exclusão mútua no SQLite, inclusive para chamadas concorrentes: no máximo 1 teste/45 s por dispositivo.
      await db.exec('BEGIN IMMEDIATE');
      try {
        const last = await db.get<{sent_at:number}>('SELECT sent_at FROM push_test_sends WHERE subscription_id=?', id);
        if (last && now - last.sent_at < 45_000) {
          await db.exec('ROLLBACK');
          return res.status(429).json({ error: 'Aguarde 45 segundos antes de repetir o teste.' });
        }
        await db.run('INSERT INTO push_test_sends(subscription_id,sent_at) VALUES(?,?) ON CONFLICT(subscription_id) DO UPDATE SET sent_at=excluded.sent_at', id, now);
        await db.exec('COMMIT');
      } catch (e) { await db.exec('ROLLBACK').catch(() => undefined); throw e; }
      const webPush = require('web-push') as WebPushDriver;
      webPush.setVapidDetails(subject(), publicKey(), privateKey());
      const payload = JSON.stringify({
        title: operation === 'TIM' ? 'TeleFluxo TIM — teste' : 'TeleFluxo — teste',
        body: 'Notificações ativadas. Este é um teste manual; o fechamento diário ainda não está agendado.',
        url: operation === 'TIM' ? '/tim' : '/',
        icon: operation === 'TIM' ? '/tim/icon-192.png' : '/logo2.png',
        tag: `telefluxo-push-test-${operation.toLowerCase()}`,
      });
      try {
        await webPush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, { TTL: 120 });
        return res.json({ ok: true, message: 'Solicitação de envio aceita pelo serviço push. Confira seu dispositivo.' });
      } catch (e: unknown) {
        const status = Number((e as {statusCode?:number})?.statusCode || 0);
        if (status === 404 || status === 410) {
          await db.run('DELETE FROM push_subscriptions WHERE id=? AND operation=? AND user_id=?', id, operation, userId);
          return res.status(410).json({ error: 'Inscrição expirou. Desative e ative novamente.' });
        }
        console.error('[push] send failed', status || 'unknown');
        return res.status(502).json({ error: 'Serviço de notificações não aceitou o envio. Confira a chave VAPID e a conexão.' });
      }
    } catch (e) {
      console.error('[push] test', e instanceof Error ? e.message : String(e));
      return res.status(500).json({ error: 'Falha ao enviar notificação de teste.' });
    } finally { if (db) await db.close().catch(() => undefined); }
  });

  // FASE 2: fechamento sob demanda, SEM agendamento automático.
  // A sessão de cada portal é validada pelo middleware acima.
  const calculateDay = (identity: Identity, day: string) => buildDailyReport({
    day, operation: identity.operation, canViewTim: identity.canViewTim,
    userId: identity.userId, getSamsungDaily: params.getSamsungDaily,
    connectTim,
  });
  const dayFrom = (value: unknown) => typeof value === 'string' && value.trim()
    ? value.trim() : previousDay(brDay());

  router.get('/daily/preview', async (req, res) => {
    const day = dayFrom(req.query.date);
    if (!validDay(day)) return res.status(400).json({ error: 'Data inválida ou futura.' });
    try {
      const report = await calculateDay(identityFrom(res), day);
      return res.json({ ok: true, ...report });
    } catch (e) {
      console.error('[push] daily preview', e instanceof Error ? e.message : String(e));
      return res.status(500).json({ error: 'Não foi possível consultar o fechamento. Nenhuma notificação foi enviada.' });
    }
  });

  // Envia APENAS ao dispositivo do próprio administrador. Não é um cron, nem um disparo em massa.
  router.post('/daily/send-test', async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'VAPID não configurado.' });
    const day = dayFrom(req.body?.date);
    if (!validDay(day) || day >= brDay()) return res.status(400).json({ error: 'Selecione um dia já encerrado.' });
    if (!validEndpoint(req.body?.endpoint)) return res.status(400).json({ error: 'Dispositivo inválido.' });
    let db: OpenDb | null = null;
    try {
      const identity = identityFrom(res);
      db = await connectPush();
      const id = endpointId(req.body.endpoint);
      const device = await db.get<{endpoint:string;p256dh:string;auth:string}>(
        'SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE id=? AND operation=? AND user_id=?',
        id, identity.operation, identity.userId);
      if (!device) return res.status(404).json({ error: 'Ative as notificações neste dispositivo primeiro.' });
      const report = await calculateDay(identity, day);
      if (!report.ready) return res.status(409).json({
        error: 'O fechamento não está pronto: faltam vendas de uma operação ou o dia ainda não terminou.',
        warnings: report.warnings,
      });
      // Trava de frequência por dispositivo (também protege contra cliques simultâneos).
      const now = Date.now();
      await db.exec('BEGIN IMMEDIATE');
      try {
        const last = await db.get<{sent_at:number}>(
          'SELECT sent_at FROM push_daily_test_sends WHERE subscription_id=?', id);
        if (last && now - last.sent_at < 90_000) {
          await db.exec('ROLLBACK');
          return res.status(429).json({ error: 'Aguarde 90 segundos antes de reenviar o fechamento de teste.' });
        }
        await db.run(`INSERT INTO push_daily_test_sends(subscription_id,sent_at,closing_date)
          VALUES(?,?,?) ON CONFLICT(subscription_id) DO UPDATE SET
          sent_at=excluded.sent_at,closing_date=excluded.closing_date`, id, now, day);
        await db.exec('COMMIT');
      } catch (e) { await db.exec('ROLLBACK').catch(() => undefined); throw e; }
      const driver = require('web-push') as WebPushDriver;
      driver.setVapidDetails(subject(), publicKey(), privateKey());
      const url = identity.operation === 'TIM' ? `/tim?fechamento=${day}` : `/?fechamento=${day}`;
      const payload = JSON.stringify({
        title: `Fechamento ${day.slice(8,10)}/${day.slice(5,7)} — TESTE`,
        body: notificationBody(report), url,
        icon: identity.operation === 'TIM' ? '/tim/icon-192.png' : '/logo2.png',
        tag: `telefluxo-fechamento-teste-${identity.operation}-${day}`,
      });
      try {
        await driver.sendNotification({
          endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth },
        }, payload, { TTL: 120 });
        return res.json({ ok: true, message: 'Resumo enviado ao serviço push. Confira este dispositivo.' });
      } catch (e: unknown) {
        const status = Number((e as { statusCode?:number })?.statusCode || 0);
        if (status === 404 || status === 410) {
          await db.run('DELETE FROM push_subscriptions WHERE id=? AND operation=? AND user_id=?', id, identity.operation, identity.userId);
          return res.status(410).json({ error: 'Inscrição expirou. Ative as notificações novamente.' });
        }
        console.error('[push] daily test send', status || 'unknown');
        return res.status(502).json({ error: 'O serviço push não aceitou a notificação.' });
      }
    } catch (e) {
      console.error('[push] daily send-test', e instanceof Error ? e.message : String(e));
      return res.status(500).json({ error: 'Falha no teste de fechamento. Nenhum agendamento foi criado.' });
    } finally { if (db) await db.close().catch(() => undefined); }
  });

  return router;
}
