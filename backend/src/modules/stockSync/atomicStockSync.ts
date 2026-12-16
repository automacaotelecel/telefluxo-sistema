import type { Express, Request, Response } from 'express';
import type { PrismaClient, Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';

type StockRow = {
  cnpj: string; storeName: string; productCode: string; reference: string;
  description: string; category: string; quantity: number; costPrice: number;
  salePrice: number; averageCost: number; acquisitionCost: number;
  priceListEntryDate: string | null;
  serial: string; barcode: string; emLinha: string; cluster: string; stockType: string;
};
type Run = { id: string; state: string; expectedRows: number; expectedBatches: number;
  stores: string; updated: string; publishedRows: number };
type Batch = { digest: string; rawCount: number };
type Tx = Prisma.TransactionClient;
class SyncError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const bad = (message: string): never => { throw new SyncError(400, message); };
const conflict = (message: string): never => { throw new SyncError(409, message); };
const cnpj = (v: unknown) => String(v ?? '').replace(/\D/g, '');
// A data é civil (dia/mês/ano), não um instante UTC do último sync.
export function normalizePriceListEntryDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const verified = new Date(Date.UTC(year, month - 1, day));
  return verified.getUTCFullYear() === year && verified.getUTCMonth() === month - 1 &&
    verified.getUTCDate() === day ? text : null;
}
const ttl = 6 * 60 * 60 * 1000;
const runId = (v: unknown): string => {
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return bad('ID de carga inválido.');
  return v;
};
function integer(v: unknown, low: number, high: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < low || v > high) return bad('Quantidade/índice inválido.');
  return v;
}
async function getRun(tx: Tx, id: string): Promise<Run> {
  const rows = await tx.$queryRaw<Run[]>`SELECT id, state, expectedRows, expectedBatches,
stores, CAST(updated AS TEXT) AS updated,
publishedRows FROM "_StockSyncRun" WHERE id=${id}`;
  const run = rows[0];
  if (!run) return conflict('Carga inexistente ou expirada. Inicie outra.');
  return run;
}
async function clearStaging(tx: Tx, id: string) {
  await tx.$executeRaw`DELETE FROM "_StockSyncRow" WHERE runId=${id}`;
  await tx.$executeRaw`DELETE FROM "_StockSyncBatch" WHERE runId=${id}`;
}
function active(run: Run) {
  if (run.state !== 'OPEN' || Date.now() - Number(run.updated) > ttl) conflict('Carga encerrada ou expirada.');
}
export function registerAtomicStockSync(app: Express, prisma: PrismaClient,
  format: (input: any[]) => StockRow[], key: (row: StockRow) => string) {
  // Inicializa somente tabelas auxiliares; não modifica o schema oficial do Prisma.
  let init: Promise<void> | undefined;
  function ensure() {
    if (!init) init = (async () => {
      await prisma.$executeRaw`CREATE TABLE IF NOT EXISTS "_StockSyncRun" (
        id TEXT PRIMARY KEY, state TEXT NOT NULL, expectedRows INTEGER NOT NULL,
        expectedBatches INTEGER NOT NULL, stores TEXT NOT NULL, created INTEGER NOT NULL,
        updated INTEGER NOT NULL, publishedRows INTEGER NOT NULL DEFAULT 0)`;
      await prisma.$executeRaw`CREATE TABLE IF NOT EXISTS "_StockSyncBatch" (
        runId TEXT NOT NULL, idx INTEGER NOT NULL, digest TEXT NOT NULL, rawCount INTEGER NOT NULL,
        PRIMARY KEY(runId,idx))`;
      await prisma.$executeRaw`CREATE TABLE IF NOT EXISTS "_StockSyncRow" (
        runId TEXT NOT NULL, rowKey TEXT NOT NULL, payload TEXT NOT NULL,
        quantity REAL NOT NULL, storeCnpj TEXT NOT NULL, serial TEXT NOT NULL,
        PRIMARY KEY(runId,rowKey))`;
    })().catch(e => { init = undefined; throw e; });
    return init;
  }
  function route(handler: (req: Request, res: Response) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      try { await ensure(); await handler(req,res); }
      catch (e) {
        if (e instanceof SyncError) return res.status(e.status).json({ error: e.message });
        console.error('[StockSync] Falha:', e);
        return res.status(500).json({ error: 'Falha na carga; consulte os logs. A publicação é transacional.' });
      }
    };
  }
  // Os endpoints intermediários não invalidam o cache de leitura Samsung.
  app.post('/api/stock-staging/start', route(async (req,res) => {
    const id = runId(req.body?.runId);
    const rows = integer(req.body?.expectedRows, 1, 500000);
    const batches = integer(req.body?.expectedBatches, 1, 5000);
    if (batches !== Math.ceil(rows / 100)) bad('Manifesto de lotes inválido.');
    const provided = req.body?.stores;
    if (!Array.isArray(provided) || !provided.length || provided.length > 100) return bad('Informe todas as lojas.');
    const stores = [...new Set<string>(provided.map(cnpj))].sort();
    if (stores.length !== provided.length || stores.some(s => s.length !== 14)) bad('CNPJs inválidos/duplicados.');
    const storeJson = JSON.stringify(stores);
    const result = await prisma.$transaction(async tx => {
      const now = Date.now();
      // Primeira operação de escrita serializa inícios concorrentes.
      await tx.$executeRaw`UPDATE "_StockSyncRun" SET state='EXPIRED' WHERE state='OPEN' AND updated < ${now-ttl}`;
      const expired = await tx.$queryRaw<{id:string}[]>`SELECT id FROM "_StockSyncRun" WHERE state='EXPIRED'`;
      for (const item of expired) await clearStaging(tx,item.id);
      await tx.$executeRaw`DELETE FROM "_StockSyncRun" WHERE state!='OPEN' AND updated < ${now-30*86400000}`;
      const previous = (await tx.$queryRaw<Run[]>`SELECT id, state, expectedRows, expectedBatches,
          stores, CAST(updated AS TEXT) AS updated,
          publishedRows FROM "_StockSyncRun" WHERE id=${id}`)[0];
      if (previous) {
        if (Number(previous.expectedRows)!==rows || Number(previous.expectedBatches)!==batches || previous.stores!==storeJson) conflict('ID já usado com manifesto diferente.');
        if (previous.state==='PUBLISHED') return {success:true,state:'PUBLISHED',count:Number(previous.publishedRows)};
        active(previous);
        return {success:true,state:'OPEN'};
      }
      const other = await tx.$queryRaw<{id:string}[]>`SELECT id FROM "_StockSyncRun" WHERE state='OPEN' LIMIT 1`;
      if (other.length) conflict('Já existe outra carga em andamento. Aguarde ou cancele a carga anterior.');
      const oldStores = await tx.$queryRaw<{cnpj:string}[]>`SELECT DISTINCT cnpj FROM "Stock"`;
      if (oldStores.some(s=>cnpj(s.cnpj).length===14 && !stores.includes(cnpj(s.cnpj)))) conflict('Uma loja presente no estoque atual está ausente do manifesto. Confira a lista antes de publicar.');
      await tx.$executeRaw`INSERT INTO "_StockSyncRun" (id,state,expectedRows,expectedBatches,stores,created,updated)
        VALUES (${id},'OPEN',${rows},${batches},${storeJson},${now},${now})`;
      return {success:true,state:'OPEN'};
    }, {maxWait:10000,timeout:30000});
    res.json(result);
  }));
  app.post('/api/stock-staging/batch', route(async (req,res) => {
    const id = runId(req.body?.runId);
    const idx = integer(req.body?.index,1,5000);
    const input = req.body?.rows;
    if (!Array.isArray(input) || input.length<1 || input.length>100 ||
        input.some(x=>!x || typeof x!=='object' || Array.isArray(x))) return bad('Lote inválido.');
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const formatted = format(input);
    if (!formatted.length || formatted.length>1000 || formatted.some(r=>!r.productCode || cnpj(r.cnpj).length!==14 || !Number.isFinite(r.quantity) || r.quantity<=0)) bad('Lote contém dados de estoque inválidos.');
    const staged = JSON.stringify(formatted.map(r=>({rowKey:key(r),quantity:r.quantity,storeCnpj:cnpj(r.cnpj),serial:r.serial.trim(),payload:JSON.stringify({...r,id:randomUUID()})})));
    const result = await prisma.$transaction(async tx => {
      // Adquire escrita antes de ler o estado, evitando corrida com finalizar/cancelar.
      await tx.$executeRaw`UPDATE "_StockSyncRun" SET updated=updated WHERE id=${id}`;
      const run = await getRun(tx,id);
      if (run.state==='PUBLISHED') return {success:true,state:'PUBLISHED',count:Number(run.publishedRows)};
      active(run);
      const total = Number(run.expectedBatches), expected = Number(run.expectedRows);
      if (idx>total || input.length!==(idx===total ? expected-(total-1)*100 : 100)) bad('Tamanho do lote diverge do manifesto.');
      const previous = (await tx.$queryRaw<Batch[]>`SELECT digest,rawCount FROM "_StockSyncBatch" WHERE runId=${id} AND idx=${idx}`)[0];
      if (previous) {
        if (previous.digest!==digest) conflict('O mesmo lote foi reenviado com dados diferentes.');
        return {success:true,state:'OPEN',index:idx,replayed:true};
      }
      const stores: string[] = JSON.parse(run.stores);
      if (formatted.some(r=>!stores.includes(cnpj(r.cnpj)))) bad('Loja fora do manifesto.');
      // Mesma chave de deduplicação do sistema, inclusive entre lotes.
      await tx.$executeRaw`INSERT INTO "_StockSyncRow" (runId,rowKey,payload,quantity,storeCnpj,serial)
        SELECT ${id},json_extract(value,'$.rowKey'),json_extract(value,'$.payload'),
          json_extract(value,'$.quantity'),json_extract(value,'$.storeCnpj'),json_extract(value,'$.serial')
        FROM json_each(${staged}) WHERE 1
        ON CONFLICT(runId,rowKey) DO UPDATE SET payload=excluded.payload,quantity=excluded.quantity,
          storeCnpj=excluded.storeCnpj,serial=excluded.serial
        WHERE excluded.quantity > "_StockSyncRow".quantity`;
      await tx.$executeRaw`INSERT INTO "_StockSyncBatch" (runId,idx,digest,rawCount) VALUES (${id},${idx},${digest},${input.length})`;
      await tx.$executeRaw`UPDATE "_StockSyncRun" SET updated=${Date.now()} WHERE id=${id}`;
      return {success:true,state:'OPEN',index:idx};
    }, {maxWait:10000,timeout:30000});
    res.json(result);
  }));
  app.post('/stock/sync/finish', route(async (req,res) => {
    const id = runId(req.body?.runId);
    const result = await prisma.$transaction(async tx => {
      await tx.$executeRaw`UPDATE "_StockSyncRun" SET updated=updated WHERE id=${id}`;
      const run = await getRun(tx,id);
      if (run.state==='PUBLISHED') return {success:true,state:'PUBLISHED',count:Number(run.publishedRows),replayed:true};
      active(run);
      const progress = (await tx.$queryRaw<{batches:number; total:number}[]>`SELECT COUNT(*) AS batches,COALESCE(SUM(rawCount),0) AS total FROM "_StockSyncBatch" WHERE runId=${id}`)[0];
      if (!progress || Number(progress.batches)!==Number(run.expectedBatches) || Number(progress.total)!==Number(run.expectedRows)) conflict('Carga incompleta: estoque oficial preservado.');
      const stagedStores = await tx.$queryRaw<{storeCnpj:string;count:number}[]>`SELECT storeCnpj,COUNT(*) AS count FROM "_StockSyncRow" WHERE runId=${id} GROUP BY storeCnpj`;
      const stores: string[] = JSON.parse(run.stores);
      if (stores.some(s=>!stagedStores.some(r=>r.storeCnpj===s))) conflict('Uma loja não possui registros recebidos. Estoque oficial preservado.');
      const count = stagedStores.reduce((n,r)=>n+Number(r.count),0);
      if (!count) conflict('Carga vazia.');
      const previous = (await tx.$queryRaw<{count:number}[]>`SELECT COUNT(*) AS count FROM "Stock"`)[0];
      if (count < Number(previous?.count || 0)*0.7) conflict('Redução superior a 30% dos registros: publicação bloqueada para conferência.');
      const oldStores = await tx.$queryRaw<{cnpj:string}[]>`SELECT DISTINCT cnpj FROM "Stock"`;
      if (oldStores.some(s=>cnpj(s.cnpj).length===14 && !stores.includes(cnpj(s.cnpj)))) conflict('Uma loja do estoque vigente não consta na carga.');
      // Somente aqui o estoque oficial é modificado; tudo é confirmado em uma transação.
      const now = Date.now();
      await tx.$executeRaw`DELETE FROM "Stock"`;
      const inserted = await tx.$executeRaw`INSERT INTO "Stock"
        (id,cnpj,storeName,productCode,reference,description,category,quantity,costPrice,salePrice,averageCost,acquisitionCost,priceListEntryDate,updatedAt,serial,barcode,emLinha,cluster,stockType)
        SELECT json_extract(payload,'$.id'),json_extract(payload,'$.cnpj'),json_extract(payload,'$.storeName'),
          json_extract(payload,'$.productCode'),json_extract(payload,'$.reference'),json_extract(payload,'$.description'),
          json_extract(payload,'$.category'),quantity,json_extract(payload,'$.costPrice'),json_extract(payload,'$.salePrice'),
          json_extract(payload,'$.averageCost'),json_extract(payload,'$.acquisitionCost'),
          json_extract(payload,'$.priceListEntryDate'),${now},serial,
          json_extract(payload,'$.barcode'),json_extract(payload,'$.emLinha'),json_extract(payload,'$.cluster'),json_extract(payload,'$.stockType')
        FROM "_StockSyncRow" WHERE runId=${id}`;
      if (Number(inserted)!==count) throw new Error('Quantidade inserida diverge da staging.');
      // Preserva histórico anterior, custo de aquisição e regra de transferência de IMEI.
      await tx.$executeRaw`INSERT INTO "ImeiHistory"
        (id,serial,productCode,description,currentStore,entryDateCompany,entryDateStore,transferCount,updatedAt,acquisitionCost)
        SELECT json_extract(payload,'$.id'),serial,json_extract(payload,'$.productCode'),json_extract(payload,'$.description'),
          json_extract(payload,'$.storeName'),${now},${now},0,${now},
          CASE WHEN json_extract(payload,'$.acquisitionCost')>0 THEN json_extract(payload,'$.acquisitionCost') ELSE NULL END
        FROM "_StockSyncRow" WHERE runId=${id} AND serial<>''
        ON CONFLICT(serial) DO UPDATE SET
          acquisitionCost=COALESCE(excluded.acquisitionCost,"ImeiHistory".acquisitionCost),
          entryDateStore=CASE WHEN "ImeiHistory".currentStore<>excluded.currentStore THEN excluded.entryDateStore ELSE "ImeiHistory".entryDateStore END,
          transferCount="ImeiHistory".transferCount+CASE WHEN "ImeiHistory".currentStore<>excluded.currentStore THEN 1 ELSE 0 END,
          currentStore=excluded.currentStore,updatedAt=excluded.updatedAt
        WHERE excluded.acquisitionCost IS NOT NULL OR "ImeiHistory".currentStore<>excluded.currentStore`;
      await tx.$executeRaw`UPDATE "_StockSyncRun" SET state='PUBLISHED',updated=${now},publishedRows=${count} WHERE id=${id}`;
      await clearStaging(tx,id);
      return {success:true,state:'PUBLISHED',count};
    }, {maxWait:10000,timeout:60000});
    console.log('[StockSync] Estoque publicado:',result.count);
    res.json(result);
  }));
  app.post('/api/stock-staging/abort', route(async (req,res) => {
    const id = runId(req.body?.runId);
    const result = await prisma.$transaction(async tx => {
      await tx.$executeRaw`UPDATE "_StockSyncRun" SET updated=updated WHERE id=${id}`;
      const run = await getRun(tx,id);
      if (run.state==='PUBLISHED') return {success:true,state:'PUBLISHED',count:Number(run.publishedRows)};
      await clearStaging(tx,id);
      await tx.$executeRaw`UPDATE "_StockSyncRun" SET state='ABORTED',updated=${Date.now()} WHERE id=${id}`;
      return {success:true,state:'ABORTED'};
    }, {maxWait:10000,timeout:30000});
    res.json(result);
  }));
  // Rejeita sincronizadores antigos. Nunca limpa nem acumula lotes na tabela oficial.
  app.post('/stock/sync', (_req,res) => res.status(409).json({error:'Sincronizador legado desativado. Atualize sync_estoque.py para a versão atômica.'}));
}
