/** Histórico mensal TIM compactado: consultas autorizadas sem dados pessoais. */
import crypto from 'crypto';
import type { Scope } from './tim.core';
import { scopeWhere, normalize } from './tim.core';

export type AnnualDB = {
  all: (...args:any[])=>Promise<any[]>;
  get: (...args:any[])=>Promise<any>;
};
export type AnnualRow = {
  month:string;store:string;area:string;region:string;order_type:string;
  source:'sales'|'burst';cents:number;records:number;
};
export type AnnualPayload = {version:1;year:number;months:string[];rows:AnnualRow[];digest:string};
export const TIM_ANNUAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS tim_annual_months (
 month TEXT PRIMARY KEY, imported_at TEXT NOT NULL, digest TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tim_annual_summary (
 month TEXT NOT NULL, store TEXT NOT NULL, area TEXT NOT NULL,
 region TEXT NOT NULL, order_type TEXT NOT NULL,
 source TEXT NOT NULL CHECK (source IN ('sales','burst')),
 cents INTEGER NOT NULL, records INTEGER NOT NULL,
 PRIMARY KEY(month,store,area,region,order_type,source)
);
CREATE INDEX IF NOT EXISTS idx_tim_annual_summary_month_store
 ON tim_annual_summary(month,store);
`;
const FIELD_ORDER: Array<keyof AnnualRow> = ['month','store','area','region','order_type','source','cents','records'];
const dateMatch = /^20\d{2}-(0[1-9]|1[0-2])$/;
const cleanValue=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=180&&v===v.trim();

export function validateAnnualPayload(input:unknown,currentMonth:string):AnnualPayload {
  const payload=input as Partial<AnnualPayload>|null;
  if(!payload||payload.version!==1||!Number.isInteger(Number(payload.year))||Number(payload.year)<2024||Number(payload.year)>2100)throw new Error('Ano ou versão do histórico inválido.');
  if(!Array.isArray(payload.months)||!payload.months.length||payload.months.length>12||!Array.isArray(payload.rows)||!payload.rows.length||payload.rows.length>6000)throw new Error('Histórico deve conter de 1 a 12 competências e no máximo 6.000 grupos.');
  if(typeof payload.digest!=='string'||!/^[0-9a-f]{64}$/.test(payload.digest))throw new Error('Assinatura do arquivo inválida.');
  const year=Number(payload.year),months=payload.months as string[],rows=payload.rows as AnnualRow[];
  const closed=new Set<string>();
  for(const month of months){
    if(typeof month!=='string'||!dateMatch.test(month)||!month.startsWith(`${year}-`)||month>=currentMonth||closed.has(month))throw new Error(`Competência inválida, repetida ou ainda aberta: ${String(month)}`);
    closed.add(month);
  }
  const ordered=[...months].sort();
  if(ordered.some((m,i)=>m!==months[i])||ordered[0]!==`${year}-01`||ordered.some((m,i)=>m!==`${year}-${String(i+1).padStart(2,'0')}`))throw new Error('A carga histórica deve conter meses consecutivos desde janeiro.');
  const seen=new Set<string>(),salesMonths=new Set<string>();
  for(const row of rows){
    if(!row||typeof row!=='object'||!closed.has(row.month)||!cleanValue(row.store)||!row.store.startsWith('TIM ')||!cleanValue(row.area)||!cleanValue(row.region)||!cleanValue(row.order_type)||!['sales','burst'].includes(row.source)||!Number.isSafeInteger(row.cents)||Math.abs(row.cents)>1e13||!Number.isSafeInteger(row.records)||row.records<1||row.records>10000000)throw new Error('Uma linha do histórico está inválida.');
    if(row.source==='burst'&&row.order_type!=='BURST')throw new Error('Crédito Burst com tipo incompatível.');
    const id=FIELD_ORDER.slice(0,6).map(f=>String(row[f])).join('|');
    if(seen.has(id))throw new Error('Histórico contém registros duplicados no mesmo agrupamento.');
    seen.add(id);
    if(row.source==='sales')salesMonths.add(row.month);
  }
  if(months.some(m=>!salesMonths.has(m)))throw new Error('Algum mês fechado não possui vendas históricas.');
  const lines=[String(year),months.join(',')];
  lines.push(...rows.map(r=>FIELD_ORDER.map(f=>String(r[f])).join('\x1f')));
  const computed=crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
  if(computed!==payload.digest)throw new Error('Integridade do histórico não confere; reexecute a exportação.');
  return {version:1,year,months,rows,digest:computed};
}

export type AnnualLine = {month:string;store:string;area:string;region:string;revenue:number;burst:number;total:number};
export type AnnualYear = {
  year:number;
  rows:AnnualLine[];
  months:Array<{month:string;source:'historico'|'api';last_date:string}>;
  summary:{revenue:number;burst:number;total:number};
};
const asNum=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:Number(v)||0;

export async function readAnnualYear(db:AnnualDB,scope:Scope,year:number,salesOnly=false):Promise<AnnualYear>{
  const from=`${year}-01`,to=`${year}-12`,sw=scopeWhere(scope);
  const historyMonths=await db.all(`SELECT month FROM tim_annual_months WHERE month>=? AND month<=? ORDER BY month`,from,to);
  const closed=new Set(historyMonths.map((r:any)=>String(r.month)));
  const monthSources=new Map<string,{month:string;source:'historico'|'api';last_date:string}>();
  for(const month of closed)monthSources.set(month,{month,source:'historico',last_date:`${month}-${new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate()}`});
  const regionHints=new Map<string,{area:string;region:string}>();
  const hints=await db.all(`SELECT store,area,region,SUM(records) AS weight FROM tim_annual_summary WHERE source='sales' AND month>=? AND month<=? AND ${sw.sql} GROUP BY store,area,region ORDER BY weight DESC`,from,to,...sw.args);
  for(const hint of hints){const key=String(hint.store)+'|'+String(hint.area);if(!regionHints.has(key))regionHints.set(key,{area:hint.area,region:hint.region});}
  const consolidated=new Map<string,{month:string;store:string;area:string;region:string;revenueCents:number;burstCents:number}>();
  const append=(month:string,store:string,area:string,region:string,source:'sales'|'burst',cents:number)=>{
    const key=JSON.stringify([month,store,area,region]);
    const current=consolidated.get(key)||{month,store,area,region,revenueCents:0,burstCents:0};
    if(source==='sales')current.revenueCents+=cents;
    else current.burstCents+=cents;
    consolidated.set(key,current);
  };
  const historical=await db.all(`SELECT month,store,area,region,source,SUM(cents) AS cents FROM tim_annual_summary
    WHERE month>=? AND month<=? AND ${sw.sql} ${salesOnly?"AND source='sales'":""}
    GROUP BY month,store,area,region,source`,from,to,...sw.args);
  for(const r of historical)append(r.month,r.store,r.area,r.region,r.source,asNum(r.cents));
  // Os meses ainda não fechados vêm EXCLUSIVAMENTE das tabelas operacionais.
  // NOT EXISTS garante que uma competência histórica nunca seja somada uma segunda vez.
  const operationalSales=await db.all(`SELECT substr(date,1,7) AS month,store,
       COALESCE(NULLIF(area,''),'SEM AREA') AS area,SUM(CAST(ROUND(revenue*100) AS INTEGER)) AS cents,
       MAX(date) AS last_date
     FROM tim_sales
     WHERE date>=? AND date<=? AND ${sw.sql}
       AND NOT EXISTS(SELECT 1 FROM tim_annual_months hm WHERE hm.month=substr(tim_sales.date,1,7))
     GROUP BY month,store,area`,`${year}-01-01`,`${year}-12-31`,...sw.args);
  const opDimension=new Map<string,{area:string;region:string}>();
  for(const r of operationalSales){
    const area=String(r.area||'SEM AREA');
    const dim=regionHints.get(`${r.store}|${area}`)||{area,region:area};
    append(r.month,r.store,area,dim.region,'sales',asNum(r.cents));
    opDimension.set(`${r.month}|${r.store}`,dim);
    const existing=monthSources.get(r.month);
    if(!existing||existing.last_date<r.last_date)monthSources.set(r.month,{month:r.month,source:'api',last_date:r.last_date});
  }
  const operationalBurst=salesOnly?[]:await db.all(`SELECT substr(date,1,7) AS month,store,SUM(CAST(ROUND(credit*100) AS INTEGER)) AS cents,MAX(date) AS last_date
     FROM tim_burst WHERE date>=? AND date<=? AND ${sw.sql}
       AND NOT EXISTS(SELECT 1 FROM tim_annual_months hm WHERE hm.month=substr(tim_burst.date,1,7))
     GROUP BY month,store`,`${year}-01-01`,`${year}-12-31`,...sw.args);
  for(const r of operationalBurst){
    const hint=[...regionHints.entries()].find(([key])=>key.startsWith(`${r.store}|`))?.[1];
    const dim=opDimension.get(`${r.month}|${r.store}`)||hint||{area:'SEM AREA',region:'SEM AREA'};
    append(r.month,r.store,dim.area,dim.region,'burst',asNum(r.cents));
    const existing=monthSources.get(r.month);
    if(!existing||existing.last_date<r.last_date)monthSources.set(r.month,{month:r.month,source:'api',last_date:r.last_date});
  }
  const rows=[...consolidated.values()].map(r=>({month:r.month,store:r.store,area:r.area,region:r.region,
    revenue:Math.round(r.revenueCents)/100,burst:Math.round(r.burstCents)/100,total:Math.round(r.revenueCents+r.burstCents)/100}));
  rows.sort((a,b)=>a.month.localeCompare(b.month)||a.store.localeCompare(b.store)||a.region.localeCompare(b.region));
  const totalCents=[...consolidated.values()].reduce((a,r)=>({revenue:a.revenue+r.revenueCents,burst:a.burst+r.burstCents}),{revenue:0,burst:0});
  return {year,rows,months:[...monthSources.values()].sort((a,b)=>a.month.localeCompare(b.month)),summary:{revenue:totalCents.revenue/100,burst:totalCents.burst/100,total:(totalCents.revenue+totalCents.burst)/100}};
}
