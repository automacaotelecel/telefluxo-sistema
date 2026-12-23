import { PRESIDENT_DEPARTMENT } from '../security/menuProfiles';
import { financialView } from "./financialView";
import { expenseReport, paymentLabel } from "./expenseReport";
/**
 * Contas a Pagar — módulo isolado no disco persistente do TeleFluxo.
 * GET: exclusivamente a conta do Rufino com a sessão normal do sistema.
 * POST /sync: somente conta administrativa autenticada no TeleFluxo.
 * Nunca modifica vendas, estoque ou o banco Prisma.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import type { PrismaClient } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import sqlite3 from 'sqlite3';
import { open, type Database } from 'sqlite';
import { readMetasToken, verifyMetasToken } from '../metas/metas.session';

export type FinanceTitle = {
  invoice_month?: string; id: string; source: string; supplier: string; supplier_cnpj: string;
  company: string; company_cnpj: string; operation: string; store: string;
  invoice: string; installment: string; description: string; category: string;
  issue_date: string | null; original_due_date: string | null; due_date: string | null;
  payment_date: string | null; amount_cents: number; recurring: number;
  recurring_kind: string; document_status: string; sheet_status: string;
  notes: string; alerts: string[]; source_row: number;
};

type Setup = { prisma: PrismaClient; databaseDir: string };
const MAX_BATCH = 400;
const SOURCE_NAMES = ['SAMSUNG', 'TIM', 'MOTOROLA', 'DESPESAS', 'OUTROS'] as const;
const dateRE = /^\d{4}-\d{2}-\d{2}$/;
const safeDate = (v: unknown) => typeof v === 'string' && dateRE.test(v) && !Number.isNaN(Date.parse(v+'T00:00:00Z'));
const todayBR = () => {
  const parts = new Intl.DateTimeFormat('en-US',{ timeZone:'America/Sao_Paulo', day:'2-digit',month:'2-digit',year:'numeric' }).formatToParts(new Date());
  const get=(x:string)=>parts.find(p=>p.type===x)?.value||'';
  return `${get('year')}-${get('month')}-${get('day')}`;
};
const normalize = (v:unknown) => String(v||'').trim().toUpperCase();
const statusSql = `CASE WHEN payment_date IS NOT NULL AND payment_date<>'' THEN 'PAID'
   WHEN sheet_status='OK' THEN 'REVIEW' ELSE 'NO_RECEIPT' END`;

const schema = `
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=10000;
CREATE TABLE IF NOT EXISTS titles (
 id TEXT PRIMARY KEY, source TEXT NOT NULL, supplier TEXT NOT NULL, supplier_cnpj TEXT NOT NULL DEFAULT '',
 company TEXT NOT NULL DEFAULT '', company_cnpj TEXT NOT NULL DEFAULT '',
 operation TEXT NOT NULL DEFAULT '', store TEXT NOT NULL DEFAULT '',
 invoice TEXT NOT NULL DEFAULT '', installment TEXT NOT NULL DEFAULT '',
 description TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
 issue_date TEXT, original_due_date TEXT, due_date TEXT, payment_date TEXT,
 amount_cents INTEGER NOT NULL CHECK(amount_cents>=0), recurring INTEGER NOT NULL DEFAULT 0,
 recurring_kind TEXT NOT NULL DEFAULT '', document_status TEXT NOT NULL DEFAULT '',
 sheet_status TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
 alerts_json TEXT NOT NULL DEFAULT '[]', source_row INTEGER NOT NULL DEFAULT 0,
 snapshot_id TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fin_due ON titles(due_date,payment_date);
CREATE INDEX IF NOT EXISTS idx_fin_source ON titles(source,operation,store);
CREATE INDEX IF NOT EXISTS idx_fin_recurring ON titles(recurring,recurring_kind,due_date);
CREATE INDEX IF NOT EXISTS idx_fin_supplier ON titles(supplier);
CREATE TABLE IF NOT EXISTS snapshots (
 id TEXT PRIMARY KEY, created_at TEXT NOT NULL, published_at TEXT,
 status TEXT NOT NULL, expected_rows INTEGER NOT NULL, received_rows INTEGER NOT NULL DEFAULT 0,
 digest TEXT NOT NULL, sources_json TEXT NOT NULL, error TEXT
);
CREATE TABLE IF NOT EXISTS stage_titles (
 snapshot_id TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(snapshot_id,id)
);
CREATE INDEX IF NOT EXISTS idx_fin_stage ON stage_titles(snapshot_id);
CREATE TABLE IF NOT EXISTS finance_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS finance_changes (
 id INTEGER PRIMARY KEY AUTOINCREMENT, title_id TEXT NOT NULL,
 snapshot_id TEXT NOT NULL, changed_at TEXT NOT NULL,
 change_type TEXT NOT NULL, previous TEXT, current TEXT
);
CREATE INDEX IF NOT EXISTS idx_fin_changes ON finance_changes(title_id,changed_at);
`;
const fields = ['id','source','supplier','supplier_cnpj','company','company_cnpj','operation','store',
 'invoice','installment','description','category','issue_date','original_due_date','due_date',
 'payment_date','amount_cents','recurring','recurring_kind','document_status','sheet_status',
 'notes','alerts_json','source_row','snapshot_id','updated_at'];

function parseTitle(data: any): FinanceTitle {
  if(!data || typeof data!=='object')throw new Error('Registro sem objeto.');
  const str=(key:string,max=512)=>String(data[key]??'').slice(0,max);
  const id=str('id',128);
  const source=normalize(str('source',32));
  if(!/^[a-f0-9]{40,64}$/.test(id) || !SOURCE_NAMES.includes(source as typeof SOURCE_NAMES[number]))throw new Error('ID ou origem inválida.');
  const cents=Number(data.amount_cents);
  if(data.invoice_month!==undefined && data.invoice_month!=="" && !/^[0-9]{4}-(0[1-9]|1[012])$/.test(String(data.invoice_month))) throw new Error("Mês NF inválido");
  if(!Number.isSafeInteger(cents)||cents<0||cents>10_000_000_000_000)throw new Error('Valor financeiro inválido.');
  const date=(key:string)=>{const v=data[key];if(v==null||v==='')return null;if(!safeDate(v))throw new Error(`Data inválida: ${key}`);return String(v);};
  const alerts=Array.isArray(data.alerts)?data.alerts.map((v:any)=>String(v).slice(0,120)).slice(0,12):[];
  return {
    ...(data.invoice_month===undefined?{}:{invoice_month:String(data.invoice_month)}),id,source,supplier:str('supplier',300),supplier_cnpj:str('supplier_cnpj',24),
    company:str('company',150),company_cnpj:str('company_cnpj',24),
    operation:str('operation',50),store:str('store',150),invoice:str('invoice',100),
    installment:str('installment',100),description:str('description',650),category:str('category',150),
    issue_date:date('issue_date'),original_due_date:date('original_due_date'),due_date:date('due_date'),
    payment_date:date('payment_date'),amount_cents:cents,recurring:data.recurring?1:0,
    recurring_kind:str('recurring_kind',100),document_status:str('document_status',180),
    sheet_status:normalize(str('sheet_status',80)),notes:str('notes',2000),
    alerts,source_row:Math.max(0,Math.min(1000000,Math.trunc(Number(data.source_row)||0))),
  };
}
const publicFields=`id,source,supplier,supplier_cnpj,company,company_cnpj,operation,store,invoice,installment,
 description,category,issue_date,original_due_date,due_date,payment_date,amount_cents,recurring,
 recurring_kind,document_status,sheet_status,notes,alerts_json,source_row,updated_at`;
async function decodeRows(db:Database,rows:any[]){const months=JSON.parse((await db.get("SELECT value FROM finance_meta WHERE key=?", "invoice_months"))?.value||"{}");return rows.map(row=>({...row,invoice_month:months[row.id]||"",payment_label:paymentLabel(row,todayBR()),recurring:Boolean(row.recurring),alerts:JSON.parse(row.alerts_json||'[]'),alerts_json:undefined,
  status:row.payment_date?'PAID':normalize(row.sheet_status)==='OK'?'REVIEW':'NO_RECEIPT'}));}

/**
 * Classificação de gastos da diretoria.
 * Não altera a base importada: deriva classes das categorias e descrições originais.
 * FGTS/INSS são encargos, exibidos separadamente dos tributos.
 * Filtros legados de títulos. O relatório operacional usa expenseReport.
 */
const expenseWordsSql = `UPPER(
  COALESCE(category,'') || ' ' || COALESCE(description,'') || ' ' ||
  COALESCE(supplier,'') || ' ' || COALESCE(recurring_kind,'')
)`;
const recurringWordsSql = `UPPER(COALESCE(recurring_kind,'') || ' ' || COALESCE(category,''))`;
const expenseKindSql = `CASE
  WHEN ${expenseWordsSql} LIKE '%FGTS%' OR ${expenseWordsSql} LIKE '%INSS%'
    OR ${expenseWordsSql} LIKE '%PREVIDENCI%' THEN 'ENCARGOS'
  WHEN ${expenseWordsSql} LIKE '%IMPOST%' OR ${expenseWordsSql} LIKE '%TRIBUTO%'
    OR ${expenseWordsSql} LIKE '%DARF%' OR ${expenseWordsSql} LIKE '%ICMS%'
    OR ${expenseWordsSql} LIKE '%COFINS%' OR ${expenseWordsSql} LIKE '%IRPJ%'
    OR ${expenseWordsSql} LIKE '%CSLL%' OR ${expenseWordsSql} LIKE '%IRRF%'
    OR ${expenseWordsSql} LIKE '%DIFAL%' OR ${expenseWordsSql} LIKE '%IPTU%'
    OR ${expenseWordsSql} LIKE '%ISSQN%' OR ${expenseWordsSql} LIKE '%SIMPLES NACIONAL%'
    OR ${expenseWordsSql} LIKE '%RECEITA FEDERAL%' OR ${expenseWordsSql} LIKE '%SECRETARIA DE ESTADO DE FAZENDA%'
    OR ${expenseWordsSql} LIKE '%SECRETARIA DA FAZENDA%' THEN 'IMPOSTOS'
  WHEN ${recurringWordsSql} LIKE '%ALUGUEL%' OR ${recurringWordsSql} LIKE '%CONDOM%'
    OR ${recurringWordsSql} LIKE '%FUNDO DE PROMO%' THEN 'ALUGUEL'
  WHEN ${recurringWordsSql} LIKE '%ENERGIA%' OR ${recurringWordsSql} LIKE '%ELETRICIDADE%' THEN 'ENERGIA'
  WHEN ${recurringWordsSql} LIKE '%INTERNET%' OR ${recurringWordsSql} LIKE '%BANDA LARGA%' THEN 'INTERNET'
  WHEN ${recurringWordsSql} LIKE '%TELEFON%' THEN 'TELEFONIA'
  WHEN ${recurringWordsSql} LIKE '%SOFTWARE%' OR ${recurringWordsSql} LIKE '%LICENCA%' THEN 'SOFTWARE'
  WHEN ${recurringWordsSql} LIKE '%PLANO DE SAUDE%' OR ${recurringWordsSql} LIKE '%PLANO DE SAÚDE%' THEN 'PLANO_SAUDE'
  WHEN ${recurringWordsSql} LIKE '%SEGURO%' THEN 'SEGUROS'
  ELSE 'OUTROS' END`;
const expenseKinds = new Set(['ALUGUEL','ENERGIA','INTERNET','TELEFONIA','SOFTWARE','PLANO_SAUDE','SEGUROS','IMPOSTOS','ENCARGOS','OUTROS']);

/** Natureza fiscal inferida: não substitui a classificação contábil. */
const expenseTaxSubtypeSql = `CASE
 WHEN ${expenseWordsSql} LIKE '%FGTS%' THEN 'FGTS'
 WHEN ${expenseWordsSql} LIKE '%INSS%' OR ${expenseWordsSql} LIKE '%PREVIDENCI%' THEN 'INSS'
 WHEN ${expenseWordsSql} LIKE '%ICMS%' OR ${expenseWordsSql} LIKE '%DIFAL%' THEN 'ICMS_DIFAL'
 WHEN ${expenseWordsSql} LIKE '%ISSQN%' OR ${expenseWordsSql} LIKE '% ISS %' THEN 'ISS'
 WHEN ${expenseWordsSql} LIKE '%COFINS%' OR ${expenseWordsSql} LIKE '% PIS %' THEN 'PIS_COFINS'
 WHEN ${expenseWordsSql} LIKE '%IRPJ%' OR ${expenseWordsSql} LIKE '%CSLL%' THEN 'IRPJ_CSLL'
 WHEN ${expenseWordsSql} LIKE '%IRRF%' THEN 'IRRF'
 WHEN ${expenseWordsSql} LIKE '%IPTU%' THEN 'IPTU'
 WHEN ${expenseWordsSql} LIKE '%SIMPLES NACIONAL%' OR ${expenseWordsSql} LIKE '% DAS %' THEN 'SIMPLES_DAS'
 WHEN ${expenseWordsSql} LIKE '%DARF%' THEN 'DARF'
 WHEN ${expenseWordsSql} LIKE '%RECEITA FEDERAL%' THEN 'FEDERAL_OUTROS'
 ELSE 'NAO_CLASSIFICADO' END`;
const taxSubtypes = new Set(['FGTS','INSS','ICMS_DIFAL','ISS','PIS_COFINS','IRPJ_CSLL','IRRF','IPTU','SIMPLES_DAS','DARF','FEDERAL_OUTROS','NAO_CLASSIFICADO']);

function filters(query:Request['query'], dateDefault?:string){
 const clause:string[]=[],params:any[]=[];
 const allowed = (key:string,max=150)=>String(query[key]??'').slice(0,max).trim();
 const addEq=(column:string,key:string)=>{const v=allowed(key);if(v&&v!=='TODOS'){clause.push(`${column} = ?`);params.push(v);}};
 addEq('source','source');addEq('operation','operation');addEq('store','store');
 addEq('category','category');addEq('recurring_kind','recurring_kind');
 const recurring=allowed('recurring');if(['1','true'].includes(recurring)){clause.push('recurring=1');}
 const status=allowed('status').toUpperCase();if(status==="MISSING")clause.push("due_date IS NULL");else if(status==="NO_RECEIPT")clause.push("payment_date IS NULL");else if(["PAID","REVIEW"].includes(status)){clause.push(`${statusSql}=?`);params.push(status);}
 // Consultas detalhadas: grupo fixo, fornecedor exato e período de competência.
 // Todos os valores são parametrizados: nenhum termo do usuário é interpolado em SQL.
 const paymentState=allowed('payment_state',12).toUpperCase();
 if(paymentState==='UNPAID')clause.push("(payment_date IS NULL OR payment_date='')");
 if(paymentState==='PAID')clause.push("(payment_date IS NOT NULL AND payment_date<>'')");
 const supplier=allowed('supplier',300);
 if(supplier){
   clause.push('supplier = ?');params.push(supplier);
   clause.push('supplier_cnpj = ?');params.push(allowed('supplier_cnpj',24));
 }
 const month=allowed('month',7);
 if(/^\d{4}-(0[1-9]|1[0-2])$/.test(month)){
   clause.push('substr(due_date,1,7)=?');params.push(month);
 }
 const group=allowed('recurring_group',20).toUpperCase();
 if(['ALUGUEL','ENERGIA','INTERNET','SOFTWARE','OUTROS'].includes(group)){
   clause.push(`(CASE
     WHEN UPPER(recurring_kind) LIKE '%ALUGUEL%' OR UPPER(recurring_kind) LIKE '%CONDOM%' THEN 'ALUGUEL'
     WHEN UPPER(recurring_kind) LIKE '%ENERGIA%' THEN 'ENERGIA'
     WHEN UPPER(recurring_kind) LIKE '%INTERNET%' OR UPPER(recurring_kind) LIKE '%TELEFONIA%' THEN 'INTERNET'
     WHEN UPPER(recurring_kind) LIKE '%SOFTWARE%' THEN 'SOFTWARE'
     ELSE 'OUTROS' END)=?`);
   params.push(group);
 }

 const expenseKind=allowed('expense_kind',24).toUpperCase();
 if(expenseKind && expenseKinds.has(expenseKind)){
  clause.push(`(${expenseKindSql})=?`);params.push(expenseKind);
 }
 const taxSubtype=allowed('tax_subtype',32).toUpperCase();
 if(taxSubtype && taxSubtypes.has(taxSubtype)){
  clause.push(`(${expenseTaxSubtypeSql})=?`);params.push(taxSubtype);
 }
 const referenceYear=allowed('reference_year',4);
 if(/^20[2-3][0-9]$/.test(referenceYear)){
  clause.push('substr(due_date,1,4)=?');params.push(referenceYear);
 }
 const from=allowed('from',10),to=allowed('to',10);
 if(from&&safeDate(from)){clause.push('due_date>=?');params.push(from);}
 if(to&&safeDate(to)){clause.push('due_date<=?');params.push(to);}
 const search=allowed('search',180);
 if(search){clause.push('(supplier LIKE ? OR description LIKE ? OR invoice LIKE ? OR store LIKE ? OR company LIKE ?)');const q=`%${search.replace(/[\\%_]/g,'')}%`;for(let i=0;i<5;i++)params.push(q);}
 const min=allowed('min'),max=allowed('max');
 if(min&&!isNaN(Number(min))&&Number(min)>=0){clause.push('amount_cents>=?');params.push(Math.round(Number(min)*100));}
 if(max&&!isNaN(Number(max))&&Number(max)>=0){clause.push('amount_cents<=?');params.push(Math.round(Number(max)*100));}
 if(dateDefault&&clause.length===0){clause.push('due_date>=?');params.push(dateDefault);}
 return {where:clause.length?' WHERE '+clause.join(' AND '):'',params};
}
function syncAuth(prisma: PrismaClient) {
 return async (req: Request, res: Response, next: NextFunction) => {
   try {
     // Reutiliza o login normal do TeleFluxo, sem chave extra de sincronização.
     const session = String(req.header('authorization') || '').replace(/^Bearer\s+/i, '').trim();
     const uid = readMetasToken(session);
     if (!uid) {res.status(401).json({error:'Faça login no TeleFluxo para sincronizar.'});return;}
     const actor = await prisma.user.findUnique({where:{id:uid}});
     if (!actor || verifyMetasToken(session, actor.password) !== uid || normalize(actor.status) !== 'ACTIVE') {
       res.status(401).json({error:'Login expirado ou inválido.'});return;
     }
     const role = normalize(actor.role);
     const authorized = Boolean(actor.isAdmin) || ['ADM','ADMIN','MASTER'].includes(role);
     if (!authorized || normalize(actor.department) === 'PERFIL_ANALISTA_SAMSUNG') {
       res.status(403).json({error:'Somente administradores podem sincronizar Contas a Pagar.'});return;
     }
     return next();
   } catch (e) {
     console.error('[Financeiro] autenticação da sincronização:', e);
     res.status(500).json({error:'Falha ao validar a sessão de sincronização.'});return;
   }
 };
}

export function createFinanceiroRoutes({prisma,databaseDir}:Setup){
 const router=Router();
 let dbPromise:Promise<Database>|null=null;
 function getDb(){
   if(!dbPromise)dbPromise=(async()=>{
     fs.mkdirSync(databaseDir,{recursive:true});
     const db=await open({filename:path.join(databaseDir,'financeiro.db'),driver:sqlite3.Database});
     await db.exec(schema);return db;
   })().catch(e=>{dbPromise=null;throw e;});
   return dbPromise;
 }
 const done=(fn:(req:Request,res:Response)=>Promise<any>)=>(req:Request,res:Response)=>{
  fn(req,res).catch(e=>{console.error('[Financeiro]',e);if(!res.headersSent)res.status(500).json({error:'Erro interno do financeiro.'});});
 };
 // Ordem importante: importação = administrador autenticado; leitura = sessão do Rufino.
 router.use('/sync',syncAuth(prisma));
 router.post('/sync/start',done(async(req,res)=>{
   const db=await getDb(); const expected=Number(req.body?.expected_rows);
   const digest=String(req.body?.digest||'');const src=req.body?.sources;
   if(!Number.isSafeInteger(expected)||expected<5||expected>150000||!/^[0-9a-f]{64}$/.test(digest)||!Array.isArray(src)||
      SOURCE_NAMES.some(s=>!src.includes(s)))return res.status(400).json({error:'Manifesto incompleto.'});
   const running=await db.get(`SELECT id,created_at,digest,expected_rows FROM snapshots WHERE status='STAGING' ORDER BY created_at DESC LIMIT 1`);
   if(running){const age=Date.now()-Date.parse(running.created_at);
    if(age<3*3600*1000){
      if(running.digest===digest && running.expected_rows===expected)return res.json({snapshotId:running.id,maxBatch:MAX_BATCH,resumed:true});
      return res.status(409).json({error:'Sincronização anterior ainda em andamento.',snapshotId:running.id});
    }
    await db.run("UPDATE snapshots SET status='ABORTED',error='Expirada' WHERE id=?",running.id);
    await db.run('DELETE FROM stage_titles WHERE snapshot_id=?',running.id);
   }
   const id=crypto.randomUUID();
   await db.run('INSERT INTO snapshots(id,created_at,status,expected_rows,digest,sources_json) VALUES(?,?,?,?,?,?)',
      id,new Date().toISOString(),'STAGING',expected,digest,JSON.stringify(src));
   return res.json({snapshotId:id,maxBatch:MAX_BATCH});
 }));
 router.post('/sync/chunk',done(async(req,res)=>{
   const id=String(req.body?.snapshotId||''),rows=req.body?.rows;
   if(!/^[\w-]{36}$/.test(id)||!Array.isArray(rows)||!rows.length||rows.length>MAX_BATCH)
      return res.status(400).json({error:'Lote inválido.'});
   const db=await getDb();const item=await db.get('SELECT status FROM snapshots WHERE id=?',id);
   if(!item||item.status!=='STAGING')return res.status(409).json({error:'Lote sem sessão ativa.'});
   const prepared=rows.map(parseTitle);
   await db.exec('BEGIN IMMEDIATE');
   try{
     for(const item of prepared)await db.run('INSERT OR REPLACE INTO stage_titles(snapshot_id,id,payload) VALUES(?,?,?)',id,item.id,JSON.stringify(item));
     const count=await db.get('SELECT COUNT(*) as n FROM stage_titles WHERE snapshot_id=?',id);
     await db.run('UPDATE snapshots SET received_rows=? WHERE id=?',count.n,id);
     await db.exec('COMMIT');return res.json({received:count.n});
   }catch(e){await db.exec('ROLLBACK');throw e;}
 }));
 router.post('/sync/finalize',done(async(req,res)=>{
   const id=String(req.body?.snapshotId||'');const db=await getDb();
   const snapshot=await db.get('SELECT * FROM snapshots WHERE id=?',id);
   if(!snapshot)return res.status(409).json({error:'Sincronização não iniciada.'});
   if(snapshot.status==='PUBLISHED')return res.json({ok:true,snapshotId:id,rows:snapshot.received_rows,publishedAt:snapshot.published_at,alreadyPublished:true});
   if(snapshot.status!=='STAGING')return res.status(409).json({error:'Sincronização não iniciada.'});
   const stage=await db.all('SELECT id,payload FROM stage_titles WHERE snapshot_id=? ORDER BY id',id);
   if(stage.length!==snapshot.expected_rows)return res.status(409).json({error:`Base incompleta: ${stage.length}/${snapshot.expected_rows} registros.`});
   const parsed:FinanceTitle[]=stage.map(row=>parseTitle(JSON.parse(row.payload)));
   const counts=new Map<string,number>();for(const row of parsed)counts.set(row.source,(counts.get(row.source)||0)+1);
   if(SOURCE_NAMES.some(src=>!counts.get(src)))return res.status(409).json({error:'Uma das cinco fontes não contém títulos válidos.'});
   const calculated=crypto.createHash('sha256').update(parsed.map(x=>[
       x.id,x.amount_cents,x.due_date||'',x.payment_date||'',x.sheet_status,
       x.description,x.category,x.store,x.notes,x.document_status,x.recurring_kind,JSON.stringify(x.alerts),...(x.invoice_month===undefined?[]:[x.invoice_month])
   ].join('|')).join('\n')).digest('hex');
   if(calculated!==snapshot.digest)return res.status(409).json({error:'Hash de integridade divergente. Publicação cancelada.'});
   const now=new Date().toISOString();
   
   await db.exec('BEGIN IMMEDIATE');
   try{
     const old=await db.all('SELECT id,due_date,payment_date,amount_cents,sheet_status FROM titles');
     const index=new Map(old.map(r=>[r.id,r]));const nextIds=new Set<string>();
     const insert=`INSERT INTO titles (${fields.join(',')}) VALUES (${fields.map(()=>'?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${fields.slice(1).map(x=>`${x}=excluded.${x}`).join(',')}`;
     let changes=0;
     for(const row of parsed){
       nextIds.add(row.id);
       const previous=index.get(row.id) as any;
       if(!previous||previous.due_date!==row.due_date||previous.payment_date!==row.payment_date||
          previous.amount_cents!==row.amount_cents||previous.sheet_status!==row.sheet_status){
         changes++;
         await db.run('INSERT INTO finance_changes(title_id,snapshot_id,changed_at,change_type,previous,current) VALUES(?,?,?,?,?,?)',
           row.id,id,now,previous?'UPDATED':'CREATED',previous?JSON.stringify(previous):null,
           JSON.stringify({due_date:row.due_date,payment_date:row.payment_date,amount_cents:row.amount_cents,sheet_status:row.sheet_status}));
       }
       const values=[row.id,row.source,row.supplier,row.supplier_cnpj,row.company,row.company_cnpj,
         row.operation,row.store,row.invoice,row.installment,row.description,row.category,row.issue_date,
         row.original_due_date,row.due_date,row.payment_date,row.amount_cents,row.recurring,row.recurring_kind,
         row.document_status,row.sheet_status,row.notes,JSON.stringify(row.alerts),row.source_row,id,now];
       await db.run(insert,...values);
     }
     // Remoção somente após carregamento COMPLETO das cinco fontes, na mesma transação.
     if(parsed.some(x=>x.invoice_month!==undefined)){
       const months=Object.fromEntries(parsed.filter(x=>x.invoice_month).map(x=>[x.id,x.invoice_month]));
       await db.run("INSERT OR REPLACE INTO finance_meta(key,value) VALUES(?,?)","invoice_months",JSON.stringify(months));
     }else await db.run("DELETE FROM finance_meta WHERE key=?", "invoice_months");
     const removed=old.filter(r=>!nextIds.has(r.id));
     for(const row of removed){await db.run('DELETE FROM titles WHERE id=?',row.id);
       await db.run('INSERT INTO finance_changes(title_id,snapshot_id,changed_at,change_type,previous) VALUES(?,?,?,?,?)',row.id,id,now,'REMOVED',JSON.stringify(row));}
     await db.run('UPDATE snapshots SET status=?,published_at=?,received_rows=? WHERE id=?','PUBLISHED',now,parsed.length,id);
     await db.run('INSERT INTO finance_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value','current_snapshot',id);
     await db.run('DELETE FROM stage_titles WHERE snapshot_id=?',id);
     await db.exec('COMMIT');
     res.json({ok:true,snapshotId:id,rows:parsed.length,changed:changes,removed:removed.length,publishedAt:now});
   }catch(e){await db.exec('ROLLBACK');throw e;}
 }));
 router.get('/sync/status',done(async(_req,res)=>{
   const db=await getDb();const row=await db.get(`SELECT id,digest,published_at,received_rows FROM snapshots WHERE status='PUBLISHED' ORDER BY published_at DESC LIMIT 1`);
   res.json({ready:Boolean(row),digest:row?.digest||null,publishedAt:row?.published_at||null,rows:row?.received_rows||0});
 }));
  router.post('/sync/abort',done(async(req,res)=>{
   const id=String(req.body?.snapshotId||''),db=await getDb();
   await db.run("UPDATE snapshots SET status='ABORTED' WHERE id=? AND status='STAGING'",id);
   await db.run('DELETE FROM stage_titles WHERE snapshot_id=?',id);res.json({ok:true});
 }));

 // Menu e consultas usam a mesma sessão do login. Nunca aceite perfil ou ID do cliente.
 async function financeAccess(req: Request): Promise<200 | 401 | 403> {
   const session = String(req.header('authorization') || '').replace(/^Bearer\s+/i, '').trim();
   const uid = readMetasToken(session);
   if (!uid) return 401;
   const actor = await prisma.user.findUnique({
     where: { id: uid },
     select: { password: true, status: true, department: true }
   });
   if (!actor || verifyMetasToken(session, actor.password) !== uid || normalize(actor.status) !== 'ACTIVE')
     return 401;
   if (normalize(actor.department) !== PRESIDENT_DEPARTMENT) return 403;

   // Preserve uma restrição individual já existente, sem exigir configuração no Render.
   const pinned = String(process.env.FINANCE_RUFINO_USER_ID || '').trim();
   if (pinned) return uid === pinned ? 200 : 403;

   // Sem vínculo explícito, só há acesso se o cadastro identificar uma única Presidência ativa.
   const active = await prisma.$queryRaw<Array<{ id: string }>>`
     SELECT id FROM "User"
     WHERE UPPER(TRIM(department)) = ${PRESIDENT_DEPARTMENT}
       AND UPPER(TRIM(status)) = 'ACTIVE'
     LIMIT 2
   `;
   return active.length === 1 && active[0]?.id === uid ? 200 : 403;
 }

 router.get('/access', done(async (req, res) => {
   res.set('Cache-Control', 'private, no-store');
   res.json({ canRead: (await financeAccess(req)) === 200 });
 }));

 router.use(async (req, res, next) => {
   try {
     res.set('Cache-Control', 'private, no-store');
     const status = await financeAccess(req);
     if (status === 401) return res.status(401).json({ error: 'Sessão inválida. Entre novamente no TeleFluxo.' });
     if (status === 403) return res.status(403).json({ error: 'Contas a Pagar é exclusivo da conta autorizada da Presidência.' });
     next();
   } catch (e) {
     console.error('[Financeiro] autorização', e);
     res.status(500).json({ error: 'Falha na autorização financeira.' });
   }
 });

 router.get('/meta',done(async(_req,res)=>{
   const db=await getDb();const current=await db.get("SELECT value FROM finance_meta WHERE key='current_snapshot'");
   const snap=current?await db.get('SELECT published_at,received_rows,sources_json FROM snapshots WHERE id=?',current.value):null;
   return res.json({ready:Boolean(snap),publishedAt:snap?.published_at||null,rows:snap?.received_rows||0,
      sources:snap?JSON.parse(snap.sources_json):[],today:todayBR()});
 }));
 router.get('/summary',done(async(req,res)=>{
   const db=await getDb();const today=todayBR(),end=new Date(Date.parse(today+'T00:00:00Z')+30*86400000).toISOString().slice(0,10);
   const month=today.slice(0,7);
   const r=await db.get(`SELECT
    COUNT(*) AS totalTitles,
    SUM(CASE WHEN payment_date IS NOT NULL THEN amount_cents ELSE 0 END) AS paidAllCents,
    SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END) AS unconfirmedCents,
    SUM(CASE WHEN payment_date IS NULL AND due_date<? THEN amount_cents ELSE 0 END) AS overdueCents,
    SUM(CASE WHEN payment_date IS NULL AND due_date=? THEN amount_cents ELSE 0 END) AS todayCents,
    SUM(CASE WHEN payment_date IS NULL AND due_date>? AND due_date<=date(?,'+7 day') THEN amount_cents ELSE 0 END) AS sevenCents,
    SUM(CASE WHEN payment_date IS NULL AND due_date>? AND due_date<=? THEN amount_cents ELSE 0 END) AS thirtyCents,
    SUM(CASE WHEN payment_date IS NULL AND recurring=1 AND substr(due_date,1,7)=? THEN amount_cents ELSE 0 END) AS recurringMonthCents,
    SUM(CASE WHEN payment_date IS NOT NULL AND substr(payment_date,1,7)=? THEN amount_cents ELSE 0 END) AS paidMonthCents,
    SUM(CASE WHEN payment_date IS NULL AND sheet_status='OK' THEN 1 ELSE 0 END) AS reviewCount,
    SUM(CASE WHEN due_date IS NULL THEN 1 ELSE 0 END) AS withoutDueCount
    FROM titles`,today,today,today,today,today,end,month,month);
   const bySource=await db.all(`SELECT source,COUNT(*) AS total,
    SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END) AS unconfirmedCents,
    SUM(CASE WHEN payment_date IS NULL AND due_date<? THEN amount_cents ELSE 0 END) AS overdueCents
    FROM titles GROUP BY source ORDER BY unconfirmedCents DESC`,today);
   res.json({today,totals:r,bySource});
 }));
 router.get('/titles',done(async(req,res)=>{
   const db=await getDb();const {where,params}=filters(req.query);
   const page=Math.min(100000,Math.max(1,Math.floor(Number(req.query.page)||1)));
   const size=Math.min(100,Math.max(1,Math.floor(Number(req.query.size)||30)));
   const order=String(req.query.order||'due');const sort=order==='amount'?'amount_cents DESC':order==='supplier'?'supplier COLLATE NOCASE ASC':'due_date IS NULL ASC,due_date ASC';
   const total=await db.get(`SELECT COUNT(*) AS n,
     COALESCE(SUM(amount_cents),0) AS amountCents,
     COALESCE(SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END),0) AS unconfirmedCents,
     COALESCE(SUM(CASE WHEN payment_date IS NOT NULL THEN amount_cents ELSE 0 END),0) AS paidCents,
     COALESCE(SUM(CASE WHEN payment_date IS NULL AND due_date<? THEN amount_cents ELSE 0 END),0) AS overdueCents,
     COALESCE(SUM(CASE WHEN payment_date IS NULL THEN 1 ELSE 0 END),0) AS unconfirmedCount,
     COALESCE(SUM(CASE WHEN payment_date IS NOT NULL THEN 1 ELSE 0 END),0) AS paidCount,
     COALESCE(SUM(CASE WHEN payment_date IS NULL AND sheet_status='OK' THEN 1 ELSE 0 END),0) AS reviewCount
     FROM titles${where}`,todayBR(),...params);
   const rows=await db.all(`SELECT ${publicFields} FROM titles${where} ORDER BY ${sort},id LIMIT ? OFFSET ?`,
     ...params,size,(page-1)*size);
   res.json({page,size,total:total?.n||0,amountCents:total?.amountCents||0,
     stats:{unconfirmedCents:total?.unconfirmedCents||0,paidCents:total?.paidCents||0,
       overdueCents:total?.overdueCents||0,unconfirmedCount:total?.unconfirmedCount||0,
       paidCount:total?.paidCount||0,reviewCount:total?.reviewCount||0},
     rows:await decodeRows(db,rows)});
 }));
 router.get('/daily',done(async(req,res)=>{
   const db=await getDb(),start=String(req.query.from||todayBR()),end=String(req.query.to||'');
   if(!safeDate(start)||!safeDate(end)||start>end||(Date.parse(end)-Date.parse(start))>370*86400000)
     return res.status(400).json({error:'Informe um período válido (até 370 dias).'});
   const rows=await db.all(`SELECT due_date AS day,
     SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END) AS scheduledCents,
     COUNT(CASE WHEN payment_date IS NULL THEN 1 END) AS scheduledCount
     FROM titles WHERE due_date>=? AND due_date<=? GROUP BY due_date ORDER BY due_date`,start,end);
   const paid=await db.all('SELECT payment_date AS day,SUM(amount_cents) AS paidCents FROM titles WHERE payment_date>=? AND payment_date<=? GROUP BY payment_date',start,end);
   const merged=new Map<string,any>();for(const row of rows)merged.set(row.day,row);
   for(const row of paid)merged.set(row.day,{...(merged.get(row.day)||{day:row.day,scheduledCents:0,scheduledCount:0}),paidCents:row.paidCents});
   res.json({rows:[...merged.values()].sort((a,b)=>a.day.localeCompare(b.day))});
 }));
 router.get('/operations',done(async(req,res)=>{
   const db=await getDb();const rows=await db.all(`SELECT operation,store,category,COUNT(*) AS count,
     SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END) AS unconfirmedCents,
     SUM(CASE WHEN payment_date IS NOT NULL THEN amount_cents ELSE 0 END) AS paidCents
     FROM titles GROUP BY operation,store,category ORDER BY unconfirmedCents DESC`);
   res.json({rows});
 }));
 router.get('/suppliers',done(async(req,res)=>{
   // Todos os totais são recalculados para o período de VENCIMENTO escolhido.
   // Não confundir valor sem data de pagamento com dívida confirmada.
   const db=await getDb();
   const limit=Math.min(200,Math.max(10,Math.floor(Number(req.query.limit)||80)));
   const {where,params}=filters(req.query);
   const today=todayBR();
   const rows=await db.all(`SELECT supplier,supplier_cnpj,COUNT(*) AS count,
     COALESCE(SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END),0) AS unconfirmedCents,
     COALESCE(SUM(CASE WHEN payment_date IS NOT NULL THEN amount_cents ELSE 0 END),0) AS paidCents,
     COALESCE(SUM(CASE WHEN recurring=1 THEN 1 ELSE 0 END),0) AS recurringCount,
     COALESCE(SUM(CASE WHEN payment_date IS NULL AND due_date<? THEN amount_cents ELSE 0 END),0) AS overdueCents,
     COALESCE(SUM(CASE WHEN payment_date IS NULL THEN 1 ELSE 0 END),0) AS unconfirmedCount,
     COALESCE(SUM(CASE WHEN payment_date IS NOT NULL THEN 1 ELSE 0 END),0) AS paidCount,
     COALESCE(SUM(CASE WHEN payment_date IS NULL AND sheet_status='OK' THEN 1 ELSE 0 END),0) AS reviewCount,
     MIN(CASE WHEN payment_date IS NULL AND due_date>=? THEN due_date END) AS nextDue,
     MIN(due_date) AS firstDue,MAX(due_date) AS lastDue
     FROM titles${where} GROUP BY supplier,supplier_cnpj
     ORDER BY unconfirmedCents DESC,paidCents DESC,supplier COLLATE NOCASE ASC LIMIT ?`,
     today,today,...params,limit);
   const totals=await db.get(`SELECT COUNT(*) AS count,
     COALESCE(SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END),0) AS unconfirmedCents,
     COALESCE(SUM(CASE WHEN payment_date IS NOT NULL THEN amount_cents ELSE 0 END),0) AS paidCents,
     COALESCE(SUM(CASE WHEN payment_date IS NULL AND due_date<? THEN amount_cents ELSE 0 END),0) AS overdueCents,
     COALESCE(SUM(CASE WHEN payment_date IS NULL THEN 1 ELSE 0 END),0) AS unconfirmedCount,
     COALESCE(SUM(CASE WHEN payment_date IS NOT NULL THEN 1 ELSE 0 END),0) AS paidCount,
     COALESCE(SUM(CASE WHEN payment_date IS NULL AND sheet_status='OK' THEN 1 ELSE 0 END),0) AS reviewCount
     FROM titles${where}`,today,...params);
   res.json({rows,totals:totals||{},limit,asOf:today});
 }));

 // Uma conexão de leitura separada só enxerga lotes publicados após COMMIT.
 let reader:Promise<Database>|undefined;
 async function getReader(){
   await getDb();
   if(!reader)reader=open({filename:path.join(databaseDir,"financeiro.db"),driver:sqlite3.Database,mode:sqlite3.OPEN_READONLY}).catch(e=>{reader=undefined;throw e});
   return reader;
 }
 router.get("/financial-view",done(async(req,res)=>{
   const data=await financialView(await getReader(),req.query,todayBR(),publicFields);
   res.set("Cache-Control","private, no-store").status("error" in data?400:200).json(data);
 }));
 router.post("/clark",done(async(req,res)=>{
   const question=req.body?.question;
   if(typeof question!=="string" || !question.trim() || question.length>350)return res.status(400).json({error:"Informe uma pergunta de até 350 caracteres."});
   const data=await financialView(await getReader(),{previous:typeof req.body?.previous==="string"?req.body.previous:""},todayBR(),publicFields,question);
   res.set("Cache-Control","private, no-store").status("error" in data?400:200).json(data);
 }));
 router.get("/expense-analytics",done(async(req,res)=>{
   const result=await expenseReport(await getReader(),req.query,todayBR(),publicFields);
   return res.status("error" in result ? 400 : 200).json(result);
 }));
 router.get('/recurring',done(async(req,res)=>{
   const db=await getDb();const rows=await db.all(`SELECT recurring_kind,store,operation,
    substr(due_date,1,7) AS month,
    COUNT(*) AS count,SUM(amount_cents) AS amountCents,
    SUM(CASE WHEN payment_date IS NULL THEN amount_cents ELSE 0 END) AS unconfirmedCents
    FROM titles WHERE recurring=1 AND due_date IS NOT NULL
    GROUP BY recurring_kind,store,operation,month ORDER BY month DESC,recurring_kind,store LIMIT 3000`);
   res.json({rows});
 }));
 router.get('/audit',done(async(req,res)=>{
   const db=await getDb();const limit=Math.min(100,Math.max(1,Number(req.query.size)||60));
   // A auditoria da Diretoria trata de documentos e vencimentos.
   const visible = `EXISTS (SELECT 1 FROM json_each(titles.alerts_json)
      WHERE upper(value) NOT LIKE '%PAGAMENTO%' AND upper(value) NOT LIKE '%BAIXA%'
      AND upper(value) NOT LIKE '%QUITAC%' AND upper(value) NOT LIKE '%PAGO%')`;
   const rows=await db.all(`SELECT ${publicFields} FROM titles
      WHERE due_date IS NULL OR due_date='' OR ${visible}
      ORDER BY CASE WHEN due_date IS NULL OR due_date='' THEN 0 ELSE 1 END,due_date DESC LIMIT ?`,limit);
   const counts=await db.get(`SELECT
       SUM(CASE WHEN due_date IS NULL OR due_date='' THEN 1 ELSE 0 END) AS missingDue,
       SUM(CASE WHEN ${visible} THEN 1 ELSE 0 END) AS alerts FROM titles`);
   res.json({rows:await decodeRows(db,rows),counts});
 }));
 router.get('/history/:id',done(async(req,res)=>{
   const db=await getDb();const id=String(req.params.id||'');
   const rows=await db.all('SELECT snapshot_id,changed_at,change_type,previous,current FROM finance_changes WHERE title_id=? ORDER BY id DESC LIMIT 40',id);
   res.json({rows});
 }));
 return router;
}
