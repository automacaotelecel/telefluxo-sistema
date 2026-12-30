import {ensureFinance, saveRefunds} from './tim.refunds';
import { sellerReport, insuranceSchema, saveInsurance } from './tim.sellers';
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { PrismaClient } from '@prisma/client';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import { timReadCache } from '../performance/readCache';
import { readMetasToken, verifyMetasToken } from '../metas/metas.session';
import { KINDS, SCHEMA, METRICS, PRIMARY, table, fields, validatedRows, partitions, accessScope, scopeWhere, validDate, BURST_SCHEMA, validateBurst, normalize } from './tim.core';
import type { Kind, Scope, Scalar, Row, BurstRow } from './tim.core';
import { TIM_ANNUAL_SCHEMA, validateAnnualPayload, readAnnualYear } from './tim.annual';
import { TIM_ANNUAL_DETAILS_SCHEMA, validateDetails, queryTimDetails } from './tim.annual.details';
import { stockSuggestions } from './tim.stock.recommendations';
import { timStockInsights } from './tim.stock.insights';
import { timUsersModule, TIM_USERS_SCHEMA } from './tim.users';

type DB=Awaited<ReturnType<typeof open>>;
type Params={prisma:PrismaClient;dbPath:string};
const bearer=(req:Request)=>String(req.header('authorization')||'').replace(/^Bearer\s+/i,'').trim();
const secureEq=(a:string,b:string)=>{const x=Buffer.from(a), y=Buffer.from(b);return x.length===y.length&&crypto.timingSafeEqual(x,y);};
const q=(req:Request,k:string)=>typeof req.query[k]==='string'?String(req.query[k]).trim().slice(0,300):'';
const errorMessage=(err:unknown)=>err instanceof Error?err.message:String(err);

// CATEGORIA REAL já é normalizada para tim_stock.category durante o sync TIM.
// Grupos de depósito são calculados sem modificar os valores originais no banco.
const CHIP_EXCLUDE_SQL="UPPER(TRIM(COALESCE(category,''))) NOT IN ('CHIP','CHIPS')";
const DEPOSIT_GROUP_SQL=`CASE
 WHEN UPPER(TRIM(COALESCE(deposit,''))) IN ('NOVOS DISPONIVEIS','NOVOS DISPONÍVEIS') THEN 'Disponível'
 WHEN UPPER(TRIM(COALESCE(deposit,''))) IN ('DEVOLVIDOS E DEFEITO','DEVOLVIDOS E DEFEITOS') THEN 'Devolvidos e defeito'
 WHEN UPPER(TRIM(COALESCE(deposit,''))) IN ('MESA DEGUSTACAO','MESA DEGUSTAÇÃO') THEN 'Mesa degustação'
 WHEN UPPER(TRIM(COALESCE(deposit,''))) IN ('TRADEIN OUTLET','TRADE-IN OUTLET') THEN 'Trade-in outlet'
 WHEN UPPER(TRIM(COALESCE(deposit,''))) IN ('EM TRANSITO','EM TRÂNSITO') THEN 'Em trânsito'
 ELSE 'Indisponível' END`;
const STOCK_AGE_EXPR = "CAST(julianday('now','localtime') - julianday(COALESCE(NULLIF(entry_date,''), NULLIF(purchase_date,''))) AS INTEGER)";
const stockAgeClause=(bucket:string)=>{
  switch(bucket){
    case 'lte90': return `${STOCK_AGE_EXPR}>=0 AND ${STOCK_AGE_EXPR}<=90`;
    case '91to120': return `${STOCK_AGE_EXPR}>90 AND ${STOCK_AGE_EXPR}<=120`;
    case '121to360': return `${STOCK_AGE_EXPR}>120 AND ${STOCK_AGE_EXPR}<=360`;
    case 'gt360': return `${STOCK_AGE_EXPR}>360`;
    default: return '';
  }
};
const smartFamilyTokens=(raw:unknown):string[]=>{
  const value=normalize(raw);
  if(!value) return [];
  const found:string[]=[];
  const add=(prefix:string, token:string)=>{ const clean=normalize(token).replace(/\s+/g,' ').trim(); if(clean) found.push((prefix?`${prefix} `:'')+clean); };
  for(const match of value.match(/IPHONE\s+\d{1,2}(?:\s+(?:PRO|PLUS|MAX|MINI))?/g)||[]) add('',match);
  for(const match of value.match(/GALAXY\s+(?:S\d{1,2}(?:\s+(?:FE|PLUS|ULTRA))?|A\d{1,2}|M\d{1,2}|Z\s+(?:FLIP|FOLD)\s*\d)/g)||[]) add('',match);
  for(const match of value.match(/(?:MOTO\s+)?G\d{1,3}(?:\s+(?:PLAY|POWER|PLUS|STYLUS|5G))?/g)||[]) add('MOTO',match.replace(/^MOTO\s+/,''));
  for(const match of value.match(/EDGE\s+\d{2,3}(?:\s+(?:FUSION|PRO|ULTRA|NEO))?/g)||[]) add('MOTOROLA',match);
  for(const match of value.match(/REDMI\s+NOTE\s+\d{1,2}(?:\s+(?:PRO|S|5G))?/g)||[]) add('',match);
  for(const match of value.match(/POCO\s+[A-Z]?\d{1,3}(?:\s+(?:PRO|GT|5G|NFC))?/g)||[]) add('',match);
  return [...new Set(found)];
};
const buildSmartStock=(rows:any[])=>{
  const map=new Map<string,{name:string;store:string;devices:number;cases:number;accessories:number;device_models:Set<string>;case_items:Set<string>;oldest:string|null;newest:string|null}>();
  for(const row of rows){
    const families=smartFamilyTokens(`${row.model||''} ${row.product||''} ${row.product_code||''}`);
    if(!families.length) continue;
    const category=normalize(row.category);
    const deposit=normalize(row.deposit);
    const available=Number(row.available)===1;
    const isDevice=available && /APARELHO|CELULAR|SMARTPHONE/.test(category);
    const isAccessory=/ACESSORIO|CAPA|CASE|PELICULA/.test(category) || /CAPA|CASE/.test(normalize(`${row.product||''} ${row.model||''}`));
    if(!isDevice && !isAccessory) continue;
    for(const family of families){
      const key=`${row.store}|${family}`;
      const current=map.get(key) || {name:family,store:row.store,devices:0,cases:0,accessories:0,device_models:new Set(),case_items:new Set(),oldest:null,newest:null};
      const qty=Number(row.quantity)||0;
      const entry=String(row.entry_date||row.purchase_date||'');
      if(entry){ if(!current.oldest || entry<current.oldest) current.oldest=entry; if(!current.newest || entry>current.newest) current.newest=entry; }
      if(isDevice){ current.devices += qty; if(row.model) current.device_models.add(String(row.model)); }
      if(isAccessory){ current.accessories += qty; if(/CAPA|CASE/.test(normalize(`${row.product||''} ${row.model||''}`))) current.cases += qty; current.case_items.add(String(row.product||row.model||family)); }
      map.set(key,current);
    }
  }
  return [...map.values()].map(item=>(
    {name:item.name,store:item.store,devices:item.devices,cases:item.cases,accessories:item.accessories,
     coverage:item.devices>0?Math.round((item.cases/item.devices)*1000)/10:null,
     oldest:item.oldest,newest:item.newest,
     device_models:[...item.device_models].slice(0,4).join(' • '),
     case_items:[...item.case_items].slice(0,4).join(' • ')}
  )).filter(item=>item.devices>0 || item.cases>0 || item.accessories>0)
    .sort((a,b)=>(b.devices+b.cases)-(a.devices+a.cases)||a.name.localeCompare(b.name,'pt-BR')||a.store.localeCompare(b.store,'pt-BR'));
};

export function createTimRoutes({prisma,dbPath}:Params){
  const router=Router();
  // Open lazily, so enabling TIM doesn't block Samsung startup if the disk is offline.
  let initialized:Promise<void>|null=null;
  const ensure=()=> {
    if(!initialized) initialized=(async()=>{fs.mkdirSync(path.dirname(dbPath),{recursive:true});const db=await open({filename:dbPath,driver:sqlite3.Database});try{await db.exec('PRAGMA busy_timeout=30000; PRAGMA journal_mode=WAL;');await db.exec(SCHEMA);await db.exec(BURST_SCHEMA);await db.exec(TIM_ANNUAL_SCHEMA);await db.exec(TIM_ANNUAL_DETAILS_SCHEMA);await db.exec(TIM_USERS_SCHEMA);await db.exec(insuranceSchema);await ensureFinance(db);}finally{await db.close();}})().catch(e=>{initialized=null;throw e;});
    return initialized;
  };
  async function connect(){await ensure();const db=await open({filename:dbPath,driver:sqlite3.Database});await db.exec('PRAGMA busy_timeout=30000;');return db;}
  // Contas TIM independentes, armazenadas somente no tim_operacao.db.
  const timUsers = timUsersModule(connect);
  router.use('/accounts',timUsers.router);
  // O login Samsung legado permanece inalterado. Tokens TIM só dão acesso às rotas TIM.
  async function readAuth(req:Request,res:Response,next:NextFunction){
    try{
      const token=bearer(req);
      if(token.startsWith('tim1.')){
        const tim=await timUsers.verifyTimUser(token);
        if(!tim)return res.status(401).json({error:'Sessão TIM expirada ou inválida.'});
        if(!tim.scope.network&&!tim.scope.stores.length)return res.status(403).json({error:'Nenhuma filial TIM autorizada para este usuário.'});
        if(tim.identity.role==='LOJA_TIM'&&!(req.method==='GET'&&['/metadata','/sellers'].includes(req.path)))return res.status(403).json({error:'Perfil de loja restrito ao painel de vendedores.'});
        res.locals.storeOnly=tim.identity.role==='LOJA_TIM';res.locals.timScope=tim.scope;res.locals.timUserId=`tim:${tim.identity.id}`;
        res.setHeader('Cache-Control','no-store');return next();
      }
      const id=readMetasToken(token);
      if(!id)return res.status(401).json({error:'Sessão TIM ausente. Entre novamente no TeleFluxo.'});
      const user=await prisma.user.findUnique({where:{id}});
      if(!user||verifyMetasToken(token,user.password)!==id)return res.status(401).json({error:'Sessão expirada ou inválida. Entre novamente.'});
      const scope=accessScope(user);
      if(!scope)return res.status(403).json({error:'Seu perfil não tem acesso à operação TIM.'});
      if(!scope.network&&!scope.stores.length)return res.status(403).json({error:'Solicite a vinculação das filiais TIM ao seu usuário.'});
      res.locals.timScope=scope;res.locals.timUserId=id;res.setHeader('Cache-Control','no-store');next();
    }catch(err){console.error('[TIM] auth',errorMessage(err));return res.status(500).json({error:'Não foi possível validar a sessão TIM.'});}
  }
  // Atomic sync across all 3 datasets; repeated calls replace, never add duplicate rows.
  router.post('/sync',async(req,res)=>{
    const expected=String(process.env.TIM_SYNC_TOKEN||'');
    if(expected.length<32)return res.status(503).json({error:'TIM_SYNC_TOKEN não configurado no backend (mínimo 32 caracteres).'});
    if(!secureEq(expected,bearer(req)))return res.status(401).json({error:'Chave de sincronização inválida.'});
    const payload=req.body;
    let data:Record<Kind,Row[]>;let burst:BurstRow[]|null=null;
    try{
      if(![1,2].includes(payload?.version)||typeof payload.digest!=='string'||!/^[a-f0-9]{64}$/.test(payload.digest)||!payload.rows)throw new Error('Formato de carga inválido (versões 1 e 2).');
      data={sales:validatedRows('sales',payload.rows.sales),services:validatedRows('services',payload.rows.services),stock:validatedRows('stock',payload.rows.stock)};
      if(payload.version===2)burst=validateBurst(payload.rows.burst);
    }catch(err){return res.status(400).json({error:errorMessage(err)});}
    let db:DB|undefined;let begun=false;
    try{
      db=await connect();await db.exec('BEGIN IMMEDIATE');begun=true;
      // A successful retry is a no-op only if it is still the latest snapshot.
      const latest=await db.get<{digest:string;summary:string}>('SELECT digest, summary FROM tim_imports ORDER BY rowid DESC LIMIT 1');
      if(latest && latest.digest===payload.digest){await db.exec('COMMIT');begun=false;return res.json({ok:true,replayed:true,...JSON.parse(latest.summary)});}
      const now=new Date().toISOString(), summary:Record<string,unknown>={updated_at:now};
      const lastExisting=await db.get<{last:string|null}>("SELECT MAX(last_date) AS last FROM tim_partitions WHERE dataset='sales'");
      const incomingLast=data.sales.reduce((a,r)=>String(r.date)>a?String(r.date):a,'');
      if(payload.preserve_stock!==true&&payload.allow_regression!==true&&lastExisting?.last&&incomingLast<lastExisting.last)throw new Error('sales: a planilha cobre menos dias do que a última posição. Para importar meses antigos sem alterar o estoque, use --preservar-estoque.');
      for(const kind of KINDS){
        if(kind==='stock'&&payload.preserve_stock===true){summary[kind]={received:0,preserved:true,total_records:(await db.get<{n:number}>(`SELECT COUNT(*) AS n FROM ${table(kind)}`))?.n??0};continue;}
        const groups=partitions(kind,data[kind]);
        for(const [month,p] of groups){
          const old=await db.get<{first_date:string|null;last_date:string|null;row_count:number}>('SELECT first_date,last_date,row_count FROM tim_partitions WHERE dataset=? AND month=?',kind,month);
          if(kind!=='stock'&&old&&payload.allow_regression!==true&&((old.last_date&&p.last&&p.last<old.last_date)||(old.first_date&&p.first&&p.first>old.first_date)||p.count<old.row_count))throw new Error(`${kind} ${month}: a planilha cobre menos dias ou registros do que a carga anterior. Revise o histórico antes de substituir.`);
          if(kind==='stock')await db.run(`DELETE FROM ${table(kind)}`);
          else await db.run(`DELETE FROM ${table(kind)} WHERE date>=? AND date<=?`,`${month}-01`,`${month}-31`);
          await db.run(`INSERT INTO tim_partitions (dataset,month,first_date,last_date,row_count,imported_at) VALUES (?,?,?,?,?,?) ON CONFLICT(dataset,month) DO UPDATE SET first_date=excluded.first_date,last_date=excluded.last_date,row_count=excluded.row_count,imported_at=excluded.imported_at`,kind,month,p.first,p.last,p.count,now);
        }
        const cols=fields(kind),stmt=await db.prepare(`INSERT INTO ${table(kind)} (${cols.join(',')}) VALUES (${cols.map(()=>'?').join(',')})`);
        try{for(const row of data[kind])await stmt.run(...cols.map(c=>row[c]??null));}finally{await stmt.finalize();}
        summary[kind]={received:data[kind].length,partitions:[...groups.keys()],total_records:(await db.get<{n:number}>(`SELECT COUNT(*) AS n FROM ${table(kind)}`))?.n??0};
      }
      if(payload.rows.refunds!==undefined)summary.refunds=await saveRefunds(db,payload.rows.refunds,payload.allow_regression===true);
      if(payload.rows.insurance!==undefined)summary.insurance=await saveInsurance(db,payload.rows.insurance,payload.allow_regression===true);
      if(burst){
        const byMonth=new Map<string,BurstRow[]>();
        for(const r of burst){const month=r.date.slice(0,7);const list=byMonth.get(month)||[];list.push(r);byMonth.set(month,list);}
        const stmt=await db.prepare('INSERT INTO tim_burst(source_row,date,store,credit) VALUES(?,?,?,?)');
        try{for(const [month,rows] of byMonth){
          const firstRow=rows[0];
          if(!firstRow) continue;
          const first=rows.reduce((a,r)=>r.date<a?r.date:a,firstRow.date),last=rows.reduce((a,r)=>r.date>a?r.date:a,firstRow.date);
          const old=await db.get<{first_date:string;last_date:string;row_count:number}>("SELECT first_date,last_date,row_count FROM tim_partitions WHERE dataset='burst' AND month=?",month);
          if(old&&payload.allow_regression!==true&&(first>old.first_date||last<old.last_date||rows.length<old.row_count))throw new Error(`burst ${month}: a planilha cobre menos dias ou registros do que a carga anterior. Revise a carga.`);
          await db.run('DELETE FROM tim_burst WHERE date>=? AND date<=?',`${month}-01`,`${month}-31`);
          for(const row of rows)await stmt.run(row.source_row,row.date,row.store,row.credit);
          await db.run("INSERT INTO tim_partitions(dataset,month,first_date,last_date,row_count,imported_at) VALUES ('burst',?,?,?,?,?) ON CONFLICT(dataset,month) DO UPDATE SET first_date=excluded.first_date,last_date=excluded.last_date,row_count=excluded.row_count,imported_at=excluded.imported_at",month,first,last,rows.length,now);
        }}finally{await stmt.finalize();}
        summary.burst={received:burst.length,partitions:[...byMonth.keys()],credit:Math.round(burst.reduce((a,r)=>a+r.credit,0)*100)/100};
      }
      await db.run('INSERT OR REPLACE INTO tim_imports VALUES (?,?,?,?)',payload.digest,String(payload.source||'Excel TIM').slice(0,250),now,JSON.stringify(summary));
      await db.exec('COMMIT');begun=false;timReadCache.invalidate();return res.json({ok:true,...summary});
    }catch(err){if(begun&&db)await db.exec('ROLLBACK').catch(()=>undefined);console.error('[TIM] sync',errorMessage(err));return res.status(errorMessage(err).includes('cobre menos dias')?409:500).json({error:errorMessage(err).includes('cobre menos dias')?errorMessage(err):'Falha de sincronização. Nenhum dado TIM foi substituído.'});}
    finally{if(db)await db.close().catch(()=>undefined);}
  });

  // HISTÓRICO ANUAL TIM: carga compactada, sem dados individuais ou impacto nas rotas operacionais.
  router.post('/annual/sync',async(req,res)=>{
    const expected=String(process.env.TIM_SYNC_TOKEN||'');
    if(expected.length<32)return res.status(503).json({error:'TIM_SYNC_TOKEN não configurado no servidor.'});
    if(!secureEq(expected,bearer(req)))return res.status(401).json({error:'Chave TIM inválida.'});
    let payload:ReturnType<typeof validateAnnualPayload>;
    try{
      const timeParts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit'}).formatToParts(new Date());
      const currentMonth=`${timeParts.find(p=>p.type==='year')?.value}-${timeParts.find(p=>p.type==='month')?.value}`;
      payload=validateAnnualPayload(req.body,currentMonth);
    }catch(err){return res.status(400).json({error:errorMessage(err)});}
    let db:DB|undefined;let begun=false;
    try{
      db=await connect();await db.exec('BEGIN IMMEDIATE');begun=true;
      const existing=await db.all<{month:string;digest:string}[]>(`SELECT month,digest FROM tim_annual_months WHERE month IN (${payload.months.map(()=>'?').join(',')})`,...payload.months);
      if(existing.length===payload.months.length&&existing.every(r=>r.digest===payload.digest)){
        await db.exec('COMMIT');begun=false;
        return res.json({ok:true,replayed:true,year:payload.year,months:payload.months,groups:payload.rows.length});
      }
      const statement=await db.prepare('INSERT INTO tim_annual_summary(month,store,area,region,order_type,source,cents,records) VALUES(?,?,?,?,?,?,?,?)');
      try{
        for(const month of payload.months)await db.run('DELETE FROM tim_annual_summary WHERE month=?',month);
        for(const row of payload.rows)await statement.run(row.month,row.store,row.area,row.region,row.order_type,row.source,row.cents,row.records);
        const now=new Date().toISOString();
        for(const month of payload.months)await db.run(`INSERT INTO tim_annual_months(month,imported_at,digest) VALUES(?,?,?) ON CONFLICT(month) DO UPDATE SET imported_at=excluded.imported_at,digest=excluded.digest`,month,now,payload.digest);
      }finally{await statement.finalize();}
      await db.exec('COMMIT');begun=false;timReadCache.invalidate();
      const revenueCents=payload.rows.filter(r=>r.source==='sales').reduce((sum,r)=>sum+r.cents,0);
      const burstCents=payload.rows.filter(r=>r.source==='burst').reduce((sum,r)=>sum+r.cents,0);
      return res.json({ok:true,replayed:false,year:payload.year,months:payload.months,groups:payload.rows.length,revenue:revenueCents/100,burst:burstCents/100,total:(revenueCents+burstCents)/100});
    }catch(err){
      if(begun&&db)await db.exec('ROLLBACK').catch(()=>undefined);
      console.error('[TIM] annual/sync',errorMessage(err));
      return res.status(500).json({error:'Falha ao importar histórico TIM; nenhum dado foi substituído.'});
    }finally{if(db)await db.close().catch(()=>undefined);}
  });
  // Vendedores/produtos históricos: carga isolada mensal, sem modificar vendas operacionais ou Samsung.
  router.post('/annual/details/sync',async(req,res)=>{
    const expected=String(process.env.TIM_SYNC_TOKEN||'');
    if(expected.length<32)return res.status(503).json({error:'TIM_SYNC_TOKEN não configurado.'});
    if(!secureEq(expected,bearer(req)))return res.status(401).json({error:'Token de sincronização inválido.'});
    let payload:ReturnType<typeof validateDetails>;
    try{
      const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit'}).formatToParts(new Date());
      const month=`${parts.find(x=>x.type==='year')?.value}-${parts.find(x=>x.type==='month')?.value}`;
      payload=validateDetails(req.body,month);
    }catch(e){return res.status(400).json({error:errorMessage(e)});}
    let db:DB|undefined,begun=false;
    try{
      db=await connect();await db.exec('BEGIN IMMEDIATE');begun=true;
      const closed=await db.get<{n:number}>("SELECT COUNT(*) AS n FROM tim_annual_months WHERE month=?",payload.month);
      if(!closed?.n)throw new Error('Importe antes o resumo anual desta competência.');
      const total=await db.get<{cents:number}>("SELECT SUM(cents) AS cents FROM tim_annual_summary WHERE month=? AND source='sales'",payload.month);
      if(Number(total?.cents??NaN)!==payload.revenue_cents)throw new Error('Detalhamento não confere com o histórico anual já publicado.');
      const old=await db.get<{digest:string}>("SELECT digest FROM tim_annual_detail_months WHERE month=?",payload.month);
      if(old?.digest===payload.digest){await db.exec('COMMIT');begun=false;return res.json({ok:true,replayed:true,month:payload.month,sellers:payload.sellers.length,products:payload.products.length});}
      await db.run('DELETE FROM tim_annual_sellers_daily WHERE date>=? AND date<?',`${payload.month}-01`,`${payload.month}-32`);
      await db.run('DELETE FROM tim_annual_products_daily WHERE date>=? AND date<?',`${payload.month}-01`,`${payload.month}-32`);
      const ss=await db.prepare('INSERT INTO tim_annual_sellers_daily(date,store,area,region,seller,category,cents,quantity_milli,records) VALUES(?,?,?,?,?,?,?,?,?)');
      try{for(const r of payload.sellers)await ss.run(r.date,r.store,r.area,r.region,r.seller,r.category,r.cents,r.quantity_milli,r.records);}finally{await ss.finalize();}
      const sp=await db.prepare('INSERT INTO tim_annual_products_daily(date,store,area,region,category,product_code,product,cents,quantity_milli,records) VALUES(?,?,?,?,?,?,?,?,?,?)');
      try{for(const r of payload.products)await sp.run(r.date,r.store,r.area,r.region,r.category,r.product_code,r.product,r.cents,r.quantity_milli,r.records);}finally{await sp.finalize();}
      await db.run(`INSERT INTO tim_annual_detail_months(month,digest,imported_at,revenue_cents,seller_groups,product_groups) VALUES(?,?,datetime('now'),?,?,?) ON CONFLICT(month) DO UPDATE SET digest=excluded.digest,imported_at=excluded.imported_at,revenue_cents=excluded.revenue_cents,seller_groups=excluded.seller_groups,product_groups=excluded.product_groups`,payload.month,payload.digest,payload.revenue_cents,payload.sellers.length,payload.products.length);
      await db.exec('COMMIT');begun=false;timReadCache.invalidate();
      return res.json({ok:true,replayed:false,month:payload.month,sellers:payload.sellers.length,products:payload.products.length,revenue:payload.revenue_cents/100});
    }catch(e){if(begun&&db)await db.exec('ROLLBACK').catch(()=>undefined);console.error('[TIM] details/sync',errorMessage(e));return res.status(409).json({error:errorMessage(e)});}
    finally{if(db)await db.close().catch(()=>undefined);}
  });
  router.use(readAuth);
  router.get('/sellers',sellerReport(connect));
  // Resumo compacto por data de ativação. O escopo é o mesmo de /report.
  router.get('/executive/insurance',async(req,res)=>{
    const to=q(req,'to')
    if(!validDate(to))return res.status(400).json({error:'Fim do período inválido.'})
    const scope:Scope=res.locals.timScope,w=scopeWhere(scope),from=to.slice(0,4)+'-01-01'
    const key=JSON.stringify(['executive-insurance',res.locals.timUserId,w.sql,w.args,to])
    try{
      const data=await timReadCache.load(key,async()=>{
        const db=await connect()
        try{
          await db.exec('BEGIN')
          const insurance=await db.all(`SELECT substr(date,1,7) month,store,status,MAX(date) last,SUM(quantity) records,
            SUM(CAST(ROUND(amount*100) AS INTEGER))/100.0 amount
            FROM tim_insurance WHERE date BETWEEN ? AND ? AND ${w.sql}
            GROUP BY 1,store,status ORDER BY 1,store`,from,to,...w.args)
          // As competências fechadas usam o detalhe histórico quando existe.
          // Nunca misturar duas fontes da mesma competência.
          const mix=await db.all(`WITH lines AS (
            SELECT date,store,category,cents FROM tim_annual_products_daily
             WHERE date BETWEEN ? AND ? AND ${w.sql} AND substr(date,1,7) IN (SELECT month FROM tim_annual_detail_months)
            UNION ALL
            SELECT date,store,category,CAST(ROUND(revenue*100) AS INTEGER) FROM tim_sales
             WHERE date BETWEEN ? AND ? AND ${w.sql} AND substr(date,1,7) NOT IN (SELECT month FROM tim_annual_detail_months)
          ) SELECT substr(date,1,7) month,store,SUM(cents)/100.0 revenue,
            SUM(CASE WHEN UPPER(category)='APARELHO' THEN cents ELSE 0 END)/100.0 devices,
            SUM(CASE WHEN UPPER(category) IN ('SERVICO','SERVIÇO','SERVICOS','SERVIÇOS') THEN cents ELSE 0 END)/100.0 services
            FROM lines GROUP BY 1,store ORDER BY 1,store`,from,to,...w.args,from,to,...w.args)
          const refunds=await db.all(`SELECT substr(date,1,7) month,store,MAX(date) last,
            SUM(price) price,SUM(adm) adm,SUM(rebate) rebate FROM tim_refunds WHERE date BETWEEN ? AND ? AND ${w.sql} GROUP BY 1,store`,from,to,...w.args)
          const daySale=await db.get(`SELECT SUM(revenue) amount FROM tim_sales WHERE date=? AND ${w.sql}`,to,...w.args)
          const dayCommission=await db.get(`SELECT SUM(commission) amount FROM tim_services WHERE date=? AND ${w.sql}`,to,...w.args)
          const dayRefund=await db.get(`SELECT SUM(price+adm+rebate) amount FROM tim_refunds WHERE date=? AND ${w.sql}`,to,...w.args)
          await db.exec('COMMIT')
          return {insurance,mix,refunds,daySale:daySale?.amount,dayCommission:dayCommission?.amount,dayRefund:dayRefund?.amount}
        }finally{await db.close()}
      })
      return res.json(data)
    }catch(e){console.error('[TIM] executive',errorMessage(e));return res.status(500).json({error:'Falha ao carregar seguros e vendas TIM.'})}
  });
  router.get('/home/services',async(req,res)=>{
    if(res.locals.storeOnly)return res.status(403).json({error:'Perfil não autorizado.'});
    const to=q(req,'to'),today=q(req,'today');
    if(!validDate(to)||!validDate(today))return res.status(400).json({error:'Período inválido.'});
    const w=scopeWhere(res.locals.timScope);
    const from=to.slice(0,4)+'-01-01';
    const where=[w.sql,'(date BETWEEN ? AND ? OR date=?)'];
    const args:Scalar[]=[...w.args,from,to,today];
    const filters:string[]=[],values:Scalar[]=[];
    for(const col of ['seller','category','status']){
      const value=q(req,col);
      if(value){filters.push(`${col}=?`);values.push(value);}
    }
    if(q(req,'liquid')==='true')filters.push("liquid_status='OK'");
    const key=JSON.stringify(['home-services',res.locals.timUserId,where,args,filters,values]);
    try{
      const data=await timReadCache.load(key,async()=>{
        const db=await connect();
        try{
          await db.exec('BEGIN');
          const clause=where.join(' AND ');
          const areaMap=await db.all(`SELECT store,area,MAX(date) AS last FROM tim_services
            WHERE ${clause} GROUP BY store,area ORDER BY last`,...args);
          const fees=await db.all(`SELECT store,area,substr(date,1,7) AS month,
            MAX(date) AS last,SUM(commission) AS amount,
            SUM(CASE WHEN date=? THEN commission END) AS today
            FROM tim_services WHERE ${[...where,...filters].join(' AND ')}
            GROUP BY store,area,substr(date,1,7)`,today,...args,...values);
          const refunds=filters.length?[]:await db.all(`SELECT store,substr(date,1,7) AS month,
            MAX(date) AS last,SUM(price+adm+rebate) AS amount,
            SUM(CASE WHEN date=? THEN price+adm+rebate END) AS today
            FROM tim_refunds WHERE ${clause} GROUP BY store,substr(date,1,7)`,today,...args);
          await db.exec('COMMIT');
          return {areaMap,fees,refunds,feesOnly:filters.length>0};
        }finally{await db.close();}
      });
      return res.json(data);
    }catch(err){return res.status(500).json({error:errorMessage(err)});}
  });

  router.get('/services/summary',async(req,res)=>{
    const to=q(req,'to');
    if(!validDate(to))return res.status(400).json({error:'Data de referência inválida.'});
    const scope:Scope=res.locals.timScope,w=scopeWhere(scope);
    const key=JSON.stringify(['services-year',res.locals.timUserId,scope.network,[...scope.stores].sort(),to]);
    try {
      const report=await timReadCache.load(key,async()=>{
        const db=await connect();
        try {
          const rows=await db.all(`
            SELECT substr(date,1,7) AS month,store,area,category,
              MAX(date) AS last,COUNT(*) AS records,
              SUM(plan_value) AS plan_value,COUNT(plan_value) AS plan_known,
              SUM(franchise) AS franchise,COUNT(franchise) AS franchise_known,
              SUM(commission) AS commission,COUNT(commission) AS commission_known,
              SUM(CASE WHEN status='LIBERADO PARA PAGAMENTO' THEN 1 ELSE 0 END) AS released,
              SUM(CASE WHEN status='PENDENTE DE DOCUMENTACAO' THEN 1 ELSE 0 END) AS pending_docs
            FROM tim_services WHERE date BETWEEN ? AND ? AND ${w.sql}
            GROUP BY substr(date,1,7),store,area,category ORDER BY month,store,category`,
            to.slice(0,4)+'-01-01',to,...w.args);
          return {to,rows};
        } finally {await db.close();}
      });
      return res.json(report);
    } catch(err){
      console.error('[TIM] services/summary',errorMessage(err));
      return res.status(500).json({error:'Não foi possível consultar os serviços TIM.'});
    }
  });
  router.get('/annual/summary',async(req,res)=>{
    const year=Number(q(req,'year')||'2026'), previous=Number(q(req,'previous')||String(year-1));
    if(!Number.isInteger(year)||year<2024||year>2100||!Number.isInteger(previous)||previous<2024||previous>2100||year===previous)return res.status(400).json({error:'Anos inválidos.'});
    const scope:Scope=res.locals.timScope;
    const key=JSON.stringify(['tim-annual',q(req,'salesOnly'),res.locals.timUserId,scope.network,[...scope.stores].sort(),year,previous]);
    try{
      const result=await timReadCache.load(key,async()=>{
        let db:DB|undefined;
        try{
          db=await connect();await db.exec('BEGIN');
          const [current,prior]=await Promise.all([readAnnualYear(db as any,scope,year,q(req,'salesOnly')==='1'),readAnnualYear(db as any,scope,previous,q(req,'salesOnly')==='1')]);
          await db.exec('COMMIT');
          return {current,previous:prior};
        }finally{if(db)await db.close().catch(()=>undefined);}
      });
      return res.json(result);
    }catch(err){console.error('[TIM] annual/summary',errorMessage(err));return res.status(500).json({error:'Não foi possível carregar o resumo anual TIM.'});}
  });

  router.get('/annual/details',async(req,res)=>{
    const from=q(req,'from'),to=q(req,'to'),view=q(req,'view');
    if(!validDate(from)||!validDate(to)||from>to||from.slice(0,4)!==to.slice(0,4)||!['sellers','products','categories','daily'].includes(view))return res.status(400).json({error:'Período ou modo inválido. Escolha datas no mesmo ano.'});
    const page=Math.min(10000,Math.max(1,Number.parseInt(q(req,'page')||'1',10)||1));
    const size=Math.min(400,Math.max(10,Number.parseInt(q(req,'size')||'100',10)||100));
    const scope:Scope=res.locals.timScope;
    try{
      const cacheKey=JSON.stringify(['annual-details',res.locals.timUserId,scope.network,[...scope.stores].sort(),from,to,view,q(req,'store'),q(req,'area'),q(req,'region'),q(req,'seller'),q(req,'category'),page,size]);
      const result=await timReadCache.load(cacheKey,async()=>{
        let db:DB|undefined;
        try{db=await connect();return await queryTimDetails(db as any,scope,from,to,view as any,{store:q(req,'store'),area:q(req,'area'),region:q(req,'region'),seller:q(req,'seller'),category:q(req,'category'),page,size});}
        finally{if(db)await db.close().catch(()=>undefined);}
      });
      return res.json(result);
    }catch(e){console.error('[TIM] annual/details',errorMessage(e));return res.status(500).json({error:'Falha ao consultar detalhes anuais da TIM.'});}
  });
  router.get('/stock/insights',async(req,res)=>{
    const scope:Scope=res.locals.timScope, store=q(req,'store');
    if(store&&!scope.network&&!scope.stores.includes(store))return res.status(403).json({error:'Filial não autorizada.'});
    const filters={store,area:q(req,'area'),category:q(req,'category'),brand:q(req,'brand'),stock_age:q(req,'stock_age'),
      search:q(req,'search'),available:q(req,'available')==='true',includeChip:q(req,'include_chip')!=='false',risk:q(req,'risk'),exportAll:q(req,'export')==='1'};
    try{
      const key=JSON.stringify(['stock-insights',res.locals.timUserId,scope.network,[...scope.stores].sort(),filters]);
      const result=await timReadCache.load(key,async()=>{let db:DB|undefined;try{db=await connect();return await timStockInsights(db as any,scope,filters);}finally{if(db)await db.close().catch(()=>undefined);}});
      return res.json(result);
    }catch(e){console.error('[TIM] stock insights',errorMessage(e));return res.status(500).json({error:'Falha na análise de estoque TIM.'});}
  });
  router.get('/stock/recommendations',async(req,res)=>{
    const mode=q(req,'mode');
    if(!['malote','remanejamento'].includes(mode))return res.status(400).json({error:'Tipo de sugestão inválido.'});
    const days=Math.min(60,Math.max(14,Number.parseInt(q(req,'days')||'30',10)||30));
    const scope:Scope=res.locals.timScope, store=q(req,'store');
    if(store&&!scope.network&&!scope.stores.includes(store))return res.status(403).json({error:'Filial não autorizada.'});
    const all=q(req,'export')==='1';const includeChip=q(req,'include_chip')!=='false';
    try{
      const key=JSON.stringify(['stock-recommendations',res.locals.timUserId,scope.network,[...scope.stores].sort(),mode,days,store,all,includeChip]);
      const result=await timReadCache.load(key,async()=>{
        let db:DB|undefined;try{db=await connect();return await stockSuggestions(db as any,scope,mode as 'malote'|'remanejamento',days,store,all,includeChip);}finally{if(db)await db.close().catch(()=>undefined);}
      });
      return res.json(result);
    }catch(e){console.error('[TIM] stock suggestions',errorMessage(e));return res.status(500).json({error:'Falha ao calcular sugestões de estoque TIM.'});}
  });
  // Drilldown seguro: respeita todos os filtros da posição e o escopo do usuário.
  // Não atualiza estoque e não aplica movimentações.
  router.get('/stock/drilldown',async(req,res)=>{
    const dimension=q(req,'dimension'),name=q(req,'name');
    if(!['deposit','brand'].includes(dimension)||!name)return res.status(400).json({error:'Selecione depósito ou fabricante válido.'});
    const scope:Scope=res.locals.timScope, w=scopeWhere(scope),store=q(req,'store');
    if(store&&!scope.network&&!scope.stores.includes(store))return res.status(403).json({error:'Filial não autorizada.'});
    const where=[w.sql],args:Scalar[]=[...w.args];
    for(const col of ['store','area','category','brand'] as const){
      const value=q(req,col);
      if(value){where.push(`${col}=?`);args.push(value);}
    }
    if(q(req,'include_chip')==='false')where.push(CHIP_EXCLUDE_SQL);
    if(q(req,'available')==='true')where.push('available=1');
    const age=stockAgeClause(q(req,'stock_age'));if(age)where.push(age);
    const search=q(req,'search');
    if(search){const cols=['store','deposit','product','model','product_code'];
      where.push(`(${cols.map(col=>`instr(upper(COALESCE(${col},'')),upper(?))>0`).join(' OR ')})`);
      args.push(...cols.map(()=>search));
    }
    where.push(dimension==='deposit'?`${DEPOSIT_GROUP_SQL}=?`:'brand=?');args.push(name);
    const categoryFilter=q(req,'detail_category');
    if(categoryFilter){where.push('category=?');args.push(categoryFilter);}
    const modelFilter=q(req,'detail_model');
    if(modelFilter){where.push('model=?');args.push(modelFilter);}
    const clause=where.join(' AND ');
    const page=Math.max(1,Math.min(10000,Number.parseInt(q(req,'page')||'1',10)||1));
    const size=Math.max(10,Math.min(150,Number.parseInt(q(req,'size')||'80',10)||80));
    let db:DB|undefined;
    try{
      db=await connect();await db.exec('BEGIN');
      const summary=await db.get<{records:number;quantity:number}>(`SELECT COUNT(*) AS records,COALESCE(SUM(quantity),0) AS quantity FROM tim_stock WHERE ${clause}`,...args);
      const categories=await db.all<{name:string;quantity:number}[]>(`SELECT category AS name,COALESCE(SUM(quantity),0) AS quantity FROM tim_stock WHERE ${clause} GROUP BY category ORDER BY quantity DESC,name LIMIT 100`,...args);
      const models=await db.all<{name:string;quantity:number}[]>(`SELECT COALESCE(NULLIF(model,''),'SEM MODELO') AS name,COALESCE(SUM(quantity),0) AS quantity FROM tim_stock WHERE ${clause} GROUP BY COALESCE(NULLIF(model,''),'SEM MODELO') ORDER BY quantity DESC,name LIMIT 150`,...args);
      const rows=await db.all(`SELECT store,deposit,product_code,product,model,category,brand,quantity,unit_price,cost_total,entry_date,purchase_date,available,
        ${STOCK_AGE_EXPR} AS age_days FROM tim_stock WHERE ${clause}
        ORDER BY store,category,model,product_code,id LIMIT ? OFFSET ?`,...args,size,(page-1)*size);
      await db.exec('COMMIT');
      return res.json({dimension,name,page,size,total:Number(summary?.records||0),quantity:Number(summary?.quantity||0),categories,models,rows});
    }catch(err){
      if(db)await db.exec('ROLLBACK').catch(()=>undefined);
      console.error('[TIM] stock drilldown',errorMessage(err));
      return res.status(500).json({error:'Falha ao detalhar estoque por depósito ou fabricante.'});
    }finally{if(db)await db.close().catch(()=>undefined);}
  });
  router.get('/metadata',async(_req,res)=>{
    try{
      const scope:Scope=res.locals.timScope;
      const key=JSON.stringify(['metadata',res.locals.timUserId,!!res.locals.storeOnly,scope.network,[...scope.stores].sort()]);
      const result=await timReadCache.load(key,async()=>{
      let db:DB|undefined;
      try{
      db=await connect();await db.exec('BEGIN');const w=scopeWhere(scope);
      const datasets:Record<string,unknown>={};
      const storeSet=new Set<string>();
      for(const kind of KINDS){
        if(res.locals.storeOnly&&kind==='stock'){datasets.stock={periods:[],stores:[],options:{}};continue;}
        const t=table(kind);const stores=await db.all<{store:string}[]>(`SELECT DISTINCT store FROM ${t} WHERE ${w.sql} ORDER BY store`,...w.args);
        stores.forEach(r=>storeSet.add(r.store));
        const periods=kind==='stock'?[]:await db.all(`SELECT substr(date,1,7) AS month,MIN(date) AS first,MAX(date) AS last,COUNT(*) AS records FROM ${t} WHERE ${w.sql} GROUP BY month ORDER BY month DESC`,...w.args);
        const options:Record<string,string[]>={};
        if(!res.locals.storeOnly)for(const col of (kind==='stock'?['area','category','brand']:kind==='sales'?['area','category','coordinator','seller']:['area','category','status','seller'])){
          const rows=await db.all<{name:string}[]>(`SELECT DISTINCT ${col} AS name FROM ${t} WHERE ${w.sql} AND ${col} IS NOT NULL AND ${col}<>'' ORDER BY name`,...w.args);options[col]=rows.map(r=>r.name);
        }
        datasets[kind]={periods,stores:stores.map(r=>r.store),options};
      }
      const stamp=await db.get<{created_at:string}>('SELECT created_at FROM tim_imports ORDER BY rowid DESC LIMIT 1');const stockStamp=await db.get<{imported_at:string}>("SELECT imported_at FROM tim_partitions WHERE dataset='stock' AND month='snapshot'");await db.exec('COMMIT');
      return {updated_at:stamp?.created_at??null,stock_updated_at:stockStamp?.imported_at??null,scope:scope.network?'network':'stores',stores:[...storeSet].sort(),datasets};
      }finally{if(db)await db.close().catch(()=>undefined);}
      });
      return res.json(result);
    }catch(err){console.error('[TIM] metadata',errorMessage(err));return res.status(500).json({error:'Falha ao consultar cadastros da TIM.'});}
  });
  router.get('/products/ranking',async(req,res)=>{
    if(res.locals.storeOnly)return res.status(403).json({error:'Perfil não autorizado.'});
    const scope:Scope=res.locals.timScope,w=scopeWhere(scope),from=q(req,'from'),to=q(req,'to');
    if(!validDate(from)||!validDate(to)||from>to)return res.status(400).json({error:'Período inválido.'});
    const sw=[w.sql,'date>=?','date<=?',"order_type IN ('VENDA','DEVOLUCAO')"],sa:Scalar[]=[...w.args,from,to];
    const ew=[w.sql,'available=1'],ea:Scalar[]=[...w.args];
    for(const col of ['store','area','category','brand']){const v=q(req,col);if(v){sw.push(`${col}=?`);ew.push(`${col}=?`);sa.push(v);ea.push(v);}}
    const coordinator=q(req,'coordinator');
    if(coordinator){sw.push('coordinator=?');sa.push(coordinator);ew.push(`store IN (SELECT DISTINCT store FROM tim_sales WHERE ${w.sql} AND coordinator=? AND date>=? AND date<=?)`);ea.push(...w.args,coordinator,from,to);}
    if(q(req,'include_chip')==='false'){sw.push(CHIP_EXCLUDE_SQL);ew.push(CHIP_EXCLUDE_SQL);}
    const sku="NULLIF(TRIM(COALESCE(product_code,'')),'')";
    sw.push(`${sku} IS NOT NULL`);ew.push(`${sku} IS NOT NULL`);
    const detail=q(req,'sku');
    if(detail){sw.push(`${sku}=?`);sa.push(detail);}
    const key=JSON.stringify(['product-ranking',res.locals.timUserId,scope.network,[...scope.stores].sort(),sw,sa,ew,ea]);
    try{const result=await timReadCache.load(key,async()=>{let db:DB|undefined;try{db=await connect();await db.exec('BEGIN');
      if(detail){
        const stores=await db.all(`SELECT store,COALESCE(SUM(quantity),0) AS sold,
          COALESCE(SUM(revenue),0) AS revenue FROM tim_sales
          WHERE ${sw.join(' AND ')} GROUP BY store ORDER BY sold DESC,revenue DESC,store`,...sa);
        await db.exec('COMMIT');
        return {stores};
      }
      const rows=await db.all(`WITH sales AS (SELECT ${sku} AS code,MAX(product) AS name,MAX(category) AS category,MAX(brand) AS brand,COALESCE(SUM(quantity),0) AS sold,COALESCE(SUM(revenue),0) AS revenue,COUNT(*) AS records FROM tim_sales WHERE ${sw.join(' AND ')} GROUP BY 1), stock AS (SELECT ${sku} AS code,MAX(product) AS name,MAX(category) AS category,MAX(brand) AS brand,COALESCE(SUM(quantity),0) AS stock FROM tim_stock WHERE ${ew.join(' AND ')} GROUP BY 1), codes AS (SELECT code FROM sales UNION SELECT code FROM stock) SELECT codes.code,COALESCE(NULLIF(sales.name,''),stock.name,codes.code) AS name,COALESCE(NULLIF(sales.category,''),stock.category,'') AS category,COALESCE(NULLIF(sales.brand,''),stock.brand,'') AS brand,COALESCE(sales.sold,0) AS sold,COALESCE(sales.revenue,0) AS revenue,COALESCE(sales.records,0) AS records,COALESCE(stock.stock,0) AS stock FROM codes LEFT JOIN sales USING(code) LEFT JOIN stock USING(code) ORDER BY sold DESC,codes.code`,...sa,...ea);
      const periods=await db.all<{month:string}[]>(`SELECT DISTINCT substr(date,1,7) AS month FROM tim_sales WHERE ${w.sql} AND date>=? AND date<=?`,...w.args,from,to);
      const stamp=await db.get("SELECT imported_at FROM tim_partitions WHERE dataset='stock' AND month='snapshot'");await db.exec('COMMIT');return {rows,periods:periods.map(p=>p.month),stockUpdatedAt:stamp?.imported_at??null};
    }finally{if(db)await db.close().catch(()=>undefined);}});return res.json(result);}catch(err){return res.status(500).json({error:errorMessage(err)});}
  });

  router.get('/report',async(req,res)=>{
    const kind=q(req,'kind') as Kind;if(!KINDS.includes(kind))return res.status(400).json({error:'Relatório inválido.'});
    const scope:Scope=res.locals.timScope,w=scopeWhere(scope),where=[w.sql],args:Scalar[]=[...w.args];
    const from=q(req,'from'),to=q(req,'to');
    if(kind!=='stock'&&((from&&!validDate(from))||(to&&!validDate(to))||(from&&to&&from>to)))return res.status(400).json({error:'Período inválido.'});
    if(kind!=='stock'&&from){where.push('date>=?');args.push(from);}if(kind!=='stock'&&to){where.push('date<=?');args.push(to);}
    const allowed=kind==='sales'?['store','area','category','seller','coordinator']:kind==='services'?['store','area','category','seller','status']:['store','area','category','brand'];
    for(const col of allowed){const v=q(req,col);if(v){where.push(`${col}=?`);args.push(v);}}
    if(kind!=='stock'&&q(req,'liquid')==='true'){where.push("liquid_status='OK'");}
    if(kind==='stock'&&q(req,'available')==='true'){where.push('available=1');}
    if(kind==='stock'&&q(req,'include_chip')==='false'){where.push(CHIP_EXCLUDE_SQL);}
    if(kind==='stock'){const stockAge=q(req,'stock_age');const ageClause=stockAgeClause(stockAge);if(ageClause)where.push(ageClause);}
    const search=q(req,'search');if(search){const cols=kind==='sales'?['store','seller','product','model','product_code','order_id']:kind==='services'?['store','seller','plan','modality']:['store','product','model','product_code','deposit'];where.push(`(${cols.map(c=>`instr(upper(COALESCE(${c},'')),upper(?))>0`).join(' OR ')})`);args.push(...cols.map(()=>search));}
    const clause=where.join(' AND '), t=table(kind), metric=METRICS[kind]+(kind==='services'?', SUM(plan_value) AS plan_value, COUNT(plan_value) AS plan_known':''), primary=PRIMARY[kind];
    try{
      const homeAreas=kind==='sales'&&q(req,'homeAreas')==='1';
      const cacheable=!q(req,'revision')&&q(req,'detailsOnly')!=='true';
      const cacheKey=cacheable?JSON.stringify(['report',homeAreas,q(req,'regional')==='true',q(req,'salesOnly'),res.locals.timUserId,scope.network,[...scope.stores].sort(),kind,clause,args,q(req,'page'),q(req,'size'),q(req,'summaryOnly'),q(req,'smart_all')]):null;
      const result=await timReadCache.load(cacheKey,async()=>{
      let db:DB|undefined;
      try{
      db=await connect();await db.exec('BEGIN');
      const revision=(await db.get<{digest:string}>('SELECT digest FROM tim_imports ORDER BY rowid DESC LIMIT 1'))?.digest??'';
      if(q(req,'revision')&&q(req,'revision')!==revision){await db.exec('ROLLBACK');throw new Error('TIM_REVISION_MISMATCH');}
      const summary=await db.get<Record<string,number|null>>(`SELECT ${metric} FROM ${t} WHERE ${clause}`,...args);
      const group=async(col:string,limit=100)=>db!.all(`SELECT ${col} AS name, ${metric} FROM ${t} WHERE ${clause} GROUP BY ${col} ORDER BY ${primary} DESC, name LIMIT ${limit}`,...args);
      const groups:Record<string,unknown>={};
      if(homeAreas)groups.areas=await group('area');
      else if(q(req,'detailsOnly')!=='true'&&q(req,'summaryOnly')!=='true'){
        groups.stores=kind==='stock' ? await db.all(`SELECT store AS name, CASE WHEN COUNT(DISTINCT COALESCE(NULLIF(area,''),'SEM AREA'))=1 THEN MIN(COALESCE(NULLIF(area,''),'SEM AREA')) ELSE 'AREAS DIVERSAS' END AS area, ${metric} FROM ${t} WHERE ${clause} GROUP BY store ORDER BY ${primary} DESC,name LIMIT 500`,...args) : await group('store',500);groups.categories=await group('category',500);groups.areas=await group('area',100);
        if(kind!=='stock'){
          groups.sellers=await db.all(`SELECT seller AS name,store,${metric} FROM ${t} WHERE ${clause} GROUP BY seller,store ORDER BY ${primary} DESC,name`,...args);
          groups.daily=await db.all(`SELECT date AS name,${metric} FROM ${t} WHERE ${clause} GROUP BY date ORDER BY date`,...args);
          groups.monthly=await db.all(`SELECT substr(date,1,7) AS name,${metric} FROM ${t} WHERE ${clause} GROUP BY name ORDER BY name`,...args);
          groups.matrix=await db.all(`SELECT store AS name,substr(date,1,7) AS month,${metric} FROM ${t} WHERE ${clause} GROUP BY store,month ORDER BY store,month`,...args);
        }
        if(kind==='sales' && q(req,'regional')==='true' && from && from.slice(0,7)===to.slice(0,7)){
          groups.branchDays=await db.all(`SELECT store AS name,area,date AS day,${metric}
            FROM tim_sales WHERE ${clause} GROUP BY store,area,date ORDER BY date,store`,...args);
        }
        if(kind==='sales'){groups.products=await group("COALESCE(NULLIF(model,''),product)",150);groups.modalities=await group('modality',150);groups.coordinators=await group('coordinator',100);}
        if(kind==='services'){groups.plans=await group('plan',200);groups.statuses=await group('status',100);groups.modalities=await group('modality',200);}
        if(kind==='stock'){
          groups.products=await db.all(`SELECT product_code AS code,MAX(model) AS name,${metric} FROM ${t} WHERE ${clause} GROUP BY product_code ORDER BY ${primary} DESC LIMIT 250`,...args);
          groups.deposits=await db.all(`SELECT ${DEPOSIT_GROUP_SQL} AS name, ${metric} FROM ${t} WHERE ${clause}
             GROUP BY ${DEPOSIT_GROUP_SQL} ORDER BY ${primary} DESC,name`,...args);
          groups.brands=await group('brand',100);
          const smartRows=await db.all(`SELECT store,deposit,product_code,product,model,category,quantity,available,entry_date,purchase_date FROM ${t} WHERE ${clause} ORDER BY store,category,model`,...args);
          groups.smart=q(req,'smart_all')==='1'?buildSmartStock(smartRows):buildSmartStock(smartRows).slice(0,500);
        }
      }
      const size=Math.min(200,Math.max(10,Number.parseInt(q(req,'size')||'50',10)||50));
      const total=Number(summary?.records||0),page=Math.min(Math.max(1,Math.ceil(total/size)),Math.max(1,Number.parseInt(q(req,'page')||'1',10)||1));
      const cols=fields(kind).filter(s=>!['source_row'].includes(s));
      const rows=homeAreas||q(req,'summaryOnly')==='true'?[]:await db.all(`SELECT ${cols.join(',')} FROM ${t} WHERE ${clause} ORDER BY ${kind==='stock'?'store,product_code,id':'date DESC,id DESC'} LIMIT ? OFFSET ?`,...args,size,(page-1)*size);
      // Actual scoped coverage, independent of category/filial filters; absent month is not zero.
      const periods=kind==='stock'?[]:await db.all(`SELECT substr(date,1,7) AS month,MIN(date) AS first,MAX(date) AS last,COUNT(*) AS records FROM ${t} WHERE ${w.sql} GROUP BY month ORDER BY month`,...w.args);
      let burstStatus:'loaded'|'partial'|'missing'|'unsupported'|undefined;
      if(kind==='sales'&&summary&&q(req,'salesOnly')!=='1'){
        // Store-level credits cannot be allocated to seller, product or text searches.
        if(q(req,'seller')||q(req,'category')||search){burstStatus='unsupported';summary.burst_total=null;summary.revenue_plus_burst=null;}
        else{
          const bw=scopeWhere(scope), bwhere=[bw.sql], bargs:Scalar[]=[...bw.args];
          if(from){bwhere.push('date>=?');bargs.push(from);}if(to){bwhere.push('date<=?');bargs.push(to);}
          if(q(req,'store')){bwhere.push('store=?');bargs.push(q(req,'store'));}
          // Assign credits through the actual store/month sales attributes, using EXISTS (no multiplication by sales rows).
          const attrs:string[]=[];const attrArgs:Scalar[]=[];
          for(const attr of ['area','coordinator']){const value=q(req,attr);if(value){attrs.push(`s.${attr}=?`);attrArgs.push(value);}}
          if(q(req,'liquid')==='true')attrs.push("s.liquid_status='OK'");
          if(attrs.length){bwhere.push(`EXISTS (SELECT 1 FROM tim_sales s WHERE s.store=tim_burst.store AND substr(s.date,1,7)=substr(tim_burst.date,1,7) AND ${attrs.join(' AND ')})`);bargs.push(...attrArgs);}
          const bclause=bwhere.join(' AND ');
          const imported=await db.all<{month:string}[]>("SELECT month FROM tim_partitions WHERE dataset='burst'");
          const covered=new Set(imported.map(r=>r.month));
          const relevant=(periods as {month:string}[]).map(p=>p.month).filter(m=>(!from||m>=from.slice(0,7))&&(!to||m<=to.slice(0,7)));
          if(from&&to&&from.slice(0,7)===to.slice(0,7)&&!relevant.includes(from.slice(0,7)))relevant.push(from.slice(0,7));
          const known=relevant.filter(m=>covered.has(m));
          burstStatus=!known.length?'missing':known.length===relevant.length?'loaded':'partial';
          const credit=await db.get<{credit:number}>(`SELECT COALESCE(SUM(credit),0) AS credit FROM tim_burst WHERE ${bclause}`,...bargs);
          summary.burst_total=burstStatus==='loaded'?credit?.credit??0:null;
          summary.revenue_plus_burst=summary.burst_total==null?null:(summary.revenue??0)+summary.burst_total;
          if(burstStatus==='loaded'&&Array.isArray(groups.stores)){
            const credits=await db.all<{name:string;credit:number}[]>(`SELECT store AS name,SUM(credit) AS credit FROM tim_burst WHERE ${bclause} GROUP BY store`,...bargs);
            const byStore=new Map(credits.map(x=>[x.name,x.credit]));
            const stores=groups.stores as {name:string;revenue:number;burst_total?:number;revenue_plus_burst?:number}[];
            for(const row of stores){row.burst_total=byStore.get(row.name)??0;row.revenue_plus_burst=(row.revenue??0)+row.burst_total;byStore.delete(row.name);}
            for(const [name,amount] of byStore)stores.push({name,revenue:0,burst_total:amount,revenue_plus_burst:amount});
          }
        }
      }
      await db.exec('COMMIT');return {kind,summary,groups,periods,rows,total,page,size,revision,burstStatus};
      }finally{if(db)await db.close().catch(()=>undefined);}
      });
      return res.json(result);
    }catch(err){if(errorMessage(err)==='TIM_REVISION_MISMATCH')return res.status(409).json({error:'A base TIM foi atualizada durante a exportação. Execute a exportação novamente.'});console.error('[TIM] report',errorMessage(err));return res.status(500).json({error:'Não foi possível gerar o relatório TIM.'});}
  });
  return router;
}
