/**
 * Fechamento automático — controles de data, autenticação e frescor dos dados.
 * Não acessa valores comerciais nem realiza envios; isso fica nas rotas Push.
 */
import crypto from 'crypto';
import { open } from 'sqlite';
import path from 'path';
import fs from 'fs';
import sqlite3 from 'sqlite3';

type Db = Awaited<ReturnType<typeof open>>;
export const AUTOMATION_CUTOFF = '22:40';
export const REQUIRED_SYNC_AFTER = '22:30';

export function brazilParts(instant: Date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant);
  const value = (kind: string) => parts.find(part => part.type === kind)?.value || '';
  return { day: `${value('year')}-${value('month')}-${value('day')}`, clock: `${value('hour')}:${value('minute')}` };
}

export function automationTokenValid(token: string) {
  const expected = String(process.env.TELEFLUXO_CLOSE_JOB_TOKEN || '');
  if (expected.length < 32 || token.length > 512) return false;
  const expectedBytes = Buffer.from(expected, 'utf8');
  const inputBytes = Buffer.from(token, 'utf8');
  return expectedBytes.length === inputBytes.length && crypto.timingSafeEqual(expectedBytes, inputBytes);
}

/** Verifica a atualização da fonte registrada PELO sincronizador, não apenas vendas existentes. */
function recentBrazilSync(iso: string | null, day: string) {
  if (!iso) return false;
  const stamp = new Date(iso);
  if (!Number.isFinite(stamp.getTime())) return false;
  const brasil = brazilParts(stamp);
  return brasil.day === day && brasil.clock >= REQUIRED_SYNC_AFTER;
}

export type SyncReadiness = {
  day: string;
  time: string;
  cutoff: string;
  afterCutoff: boolean;
  samsung: { updatedAt: string | null; fresh: boolean };
  tim: { updatedAt: string | null; fresh: boolean };
  warnings: string[];
  ready: boolean;
};

export async function checkDailySources(params: {
  databaseDir: string;
  timDb: Db;
  day: string;
  now?: Date;
}): Promise<SyncReadiness> {
  const { day, clock } = brazilParts(params.now || new Date());
  const warnings: string[] = [];
  const afterCutoff = clock >= AUTOMATION_CUTOFF && params.day === day;
  if (!afterCutoff) warnings.push(`Envio permitido somente para o dia de hoje, após ${AUTOMATION_CUTOFF} (Brasília).`);

  let samsungStamp: string | null = null;
  const samsungPath = path.join(params.databaseDir, 'samsung_vendas.db');
  if (fs.existsSync(samsungPath)) {
    const db = await open({ filename: samsungPath, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
    try {
      const table = await db.get<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='telefluxo_sync_vendas'");
      if (Number(table?.n || 0) > 0) {
        const item = await db.get<{ atualizado_em: string }>(
          'SELECT atualizado_em FROM telefluxo_sync_vendas WHERE id=1');
        samsungStamp = item?.atualizado_em || null;
      }
    } finally { await db.close(); }
  }

  const month = params.day.slice(0, 7);
  const timStamp = await params.timDb.get<{ imported_at: string | null }>(
    "SELECT MAX(imported_at) AS imported_at FROM tim_partitions WHERE dataset='sales' AND month=?", month);
  const sFresh = recentBrazilSync(samsungStamp, params.day);
  const tFresh = recentBrazilSync(timStamp?.imported_at || null, params.day);
  if (!sFresh) warnings.push(`Samsung: não há registro de sincronização de vendas após ${REQUIRED_SYNC_AFTER} de ${params.day} (Brasília).`);
  if (!tFresh) warnings.push(`TIM: não há registro de sincronização de vendas após ${REQUIRED_SYNC_AFTER} de ${params.day} (Brasília).`);
  return {
    day: params.day, time: clock, cutoff: AUTOMATION_CUTOFF, afterCutoff,
    samsung: { updatedAt: samsungStamp, fresh: sFresh },
    tim: { updatedAt: timStamp?.imported_at || null, fresh: tFresh },
    warnings, ready: afterCutoff && sFresh && tFresh,
  };
}
