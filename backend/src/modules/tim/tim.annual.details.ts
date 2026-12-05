/** Complemento analítico TIM: agregados diários, sem clientes, CPFs ou vendas individuais. */
import crypto from 'crypto';
import type { Scope } from './tim.core';
import { scopeWhere } from './tim.core';

export const TIM_ANNUAL_DETAILS_SCHEMA = `
CREATE TABLE IF NOT EXISTS tim_annual_detail_months (
  month TEXT PRIMARY KEY, digest TEXT NOT NULL, imported_at TEXT NOT NULL,
  revenue_cents INTEGER NOT NULL, seller_groups INTEGER NOT NULL, product_groups INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tim_annual_sellers_daily (
  date TEXT NOT NULL, store TEXT NOT NULL, area TEXT NOT NULL, region TEXT NOT NULL,
  seller TEXT NOT NULL, category TEXT NOT NULL, cents INTEGER NOT NULL,
  quantity_milli INTEGER NOT NULL, records INTEGER NOT NULL,
  PRIMARY KEY(date,store,area,region,seller,category)
);
CREATE INDEX IF NOT EXISTS idx_tim_annual_sellers_period_store ON tim_annual_sellers_daily(date,store);
CREATE INDEX IF NOT EXISTS idx_tim_annual_sellers_store_date ON tim_annual_sellers_daily(store,date);
CREATE TABLE IF NOT EXISTS tim_annual_products_daily (
  date TEXT NOT NULL, store TEXT NOT NULL, area TEXT NOT NULL, region TEXT NOT NULL,
  category TEXT NOT NULL, product_code TEXT NOT NULL, product TEXT NOT NULL,
  cents INTEGER NOT NULL, quantity_milli INTEGER NOT NULL, records INTEGER NOT NULL,
  PRIMARY KEY(date,store,area,region,category,product_code,product)
);
CREATE INDEX IF NOT EXISTS idx_tim_annual_products_period_store ON tim_annual_products_daily(date,store);
CREATE INDEX IF NOT EXISTS idx_tim_annual_products_store_date ON tim_annual_products_daily(store,date);
`;

export type SellersRow={date:string;store:string;area:string;region:string;seller:string;category:string;cents:number;quantity_milli:number;records:number};
export type ProductsRow={date:string;store:string;area:string;region:string;category:string;product_code:string;product:string;cents:number;quantity_milli:number;records:number};
export type DetailsPayload={version:1;month:string;sellers:SellersRow[];products:ProductsRow[];revenue_cents:number;digest:string};
const sellerFields:(keyof SellersRow)[]=['date','store','area','region','seller','category','cents','quantity_milli','records'];
const productFields:(keyof ProductsRow)[]=['date','store','area','region','category','product_code','product','cents','quantity_milli','records'];
const validDate=(raw:unknown)=>typeof raw==='string' && /^20\d{2}-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/.test(raw)&&!Number.isNaN(Date.parse(raw));
const safeText=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=180&&value===value.trim()&&!value.includes('\x1f')&&!value.includes('\n');
const validNum=(v:unknown)=>Number.isSafeInteger(v)&&Math.abs(Number(v))<=1e13;
export function validateDetails(input:unknown,currentMonth:string):DetailsPayload {
  const p=input as Partial<DetailsPayload>|null;
  if(!p||p.version!==1||typeof p.month!=='string'||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(p.month)||p.month>=currentMonth)throw new Error('Competência não fechada ou inválida.');
  if(!Array.isArray(p.sellers)||!p.sellers.length||p.sellers.length>20000||!Array.isArray(p.products)||!p.products.length||p.products.length>30000)throw new Error('Número inválido de grupos por competência.');
  if(typeof p.digest!=='string'||!/^[a-f0-9]{64}$/.test(p.digest)||!validNum(p.revenue_cents))throw new Error('Integridade ou faturamento inválido.');
  let sellerCents=0,productCents=0;
  const seenSeller=new Set<string>(),seenProduct=new Set<string>();
  const check=(row:any,fields:string[],seen:Set<string>)=>{
    if(!row||typeof row!=='object'||!validDate(row.date)||!row.date.startsWith(p.month+'-')||!safeText(row.store)||!row.store.startsWith('TIM '))throw new Error('Data ou filial de grupo inválida.');
    for(const field of fields){if(field==='date'||field==='store')continue;if(['cents','quantity_milli','records'].includes(field)){if(!validNum(row[field])||(field==='records'&&row[field]<1))throw new Error('Quantidades inválidas no grupo.');}
      else if(!safeText(row[field]))throw new Error('Texto inválido no grupo: '+field);}
    const key=fields.slice(0,-3).map(f=>row[f]).join('\x1e');if(seen.has(key))throw new Error('Grupo duplicado no histórico.');seen.add(key);
  };
  for(const row of p.sellers){check(row,sellerFields,seenSeller);sellerCents+=row.cents;}
  for(const row of p.products){check(row,productFields,seenProduct);productCents+=row.cents;}
  if(sellerCents!==p.revenue_cents||productCents!==p.revenue_cents)throw new Error('Soma dos vendedores/produtos difere do faturamento do histórico.');
  const lines=[p.month,String(p.revenue_cents)];
  lines.push(...p.sellers.map(r=>sellerFields.map(field=>String(r[field])).join('\x1f')));
  lines.push(...p.products.map(r=>productFields.map(field=>String(r[field])).join('\x1f')));
  const digest=crypto.createHash('sha256').update(lines.join('\n'),'utf8').digest('hex');
  if(digest!==p.digest)throw new Error('Assinatura da carga inválida.');
  return p as DetailsPayload;
}

export type SQLDB={all:(...args:any[])=>Promise<any[]>;get:(...args:any[])=>Promise<any>};
export type DetailView='sellers'|'products'|'categories'|'daily';
export async function queryTimDetails(db:SQLDB,scope:Scope,from:string,to:string,view:DetailView,filters:{store?:string;area?:string;region?:string;seller?:string;category?:string;page:number;size:number}){
  const sw=scopeWhere(scope);
  const missing=await db.all(`SELECT m.month FROM tim_annual_months m LEFT JOIN tim_annual_detail_months d ON d.month=m.month WHERE m.month BETWEEN ? AND ? AND d.month IS NULL ORDER BY m.month`,from.slice(0,7),to.slice(0,7));
  if(filters.seller&&view==='products')throw new Error('Detalhamento histórico por produto não possui atribuição de vendedor.');
  const sellerView=view==='sellers';
  const historicalTable=sellerView?'tim_annual_sellers_daily':'tim_annual_products_daily';
  const categoryExpr=`CASE WHEN UPPER(COALESCE(category,'')) LIKE '%ACESSOR%TIM%' THEN 'ACESSORIOS TIM' ELSE COALESCE(NULLIF(category,''),'SEM CLASSIFICACAO') END`;
  const productField=sellerView?'seller':"COALESCE(NULLIF(model,''),NULLIF(product,''),'SEM PRODUTO')";
  const opCols=sellerView?`date,store,COALESCE(NULLIF(area,''),'SEM AREA') AS area,COALESCE(NULLIF(area,''),'SEM REGIONAL') AS region,COALESCE(NULLIF(seller,''),'SEM VENDEDOR') AS seller,${categoryExpr} AS category,CAST(ROUND(revenue*100) AS INTEGER) AS cents,CAST(ROUND(quantity*1000) AS INTEGER) AS quantity_milli,1 AS records`:
    `date,store,COALESCE(NULLIF(area,''),'SEM AREA') AS area,COALESCE(NULLIF(area,''),'SEM REGIONAL') AS region,${categoryExpr} AS category,COALESCE(NULLIF(product_code,''),'SEM CODIGO') AS product_code,${productField} AS product,CAST(ROUND(revenue*100) AS INTEGER) AS cents,CAST(ROUND(quantity*1000) AS INTEGER) AS quantity_milli,1 AS records`;
  const dateFilter=`date >= ? AND date <= ? AND ${sw.sql}`;
  const historicalFilters=[dateFilter],operationalFilters=[dateFilter,`NOT EXISTS(SELECT 1 FROM tim_annual_months closed WHERE closed.month=substr(tim_sales.date,1,7))`];
  const baseArgs=[from,to,...sw.args];
  const hArgs:any[]=[...baseArgs],oArgs:any[]=[...baseArgs];
  for(const key of ['store','area','region','seller','category'] as const){
    const value=filters[key];if(!value)continue;
    if(key==='seller'&&!sellerView)continue;
    historicalFilters.push(`${key}=?`);hArgs.push(value);
    if(key==='region'){/* Para meses ainda abertos, aproveitar a regional histórica da mesma filial/área. */operationalFilters.push(`EXISTS (SELECT 1 FROM tim_annual_summary dim WHERE dim.store=tim_sales.store AND dim.area=tim_sales.area AND dim.region=? AND dim.source='sales')`);oArgs.push(value);}
    else {operationalFilters.push(`${key==='category'?categoryExpr:key}=?`);oArgs.push(value);}
  }
  const cols=sellerView?'date,store,area,region,seller,category,cents,quantity_milli,records':'date,store,area,region,category,product_code,product,cents,quantity_milli,records';
  const combined=`SELECT ${cols} FROM ${historicalTable} WHERE ${historicalFilters.join(' AND ')} UNION ALL SELECT ${opCols} FROM tim_sales WHERE ${operationalFilters.join(' AND ')}`;
  const args=[...hArgs,...oArgs];
  const dimension=view==='sellers'?['store','seller','area','region']:view==='products'?['store','product_code','product','category']:view==='categories'?['category']:['date'];
  const fields=dimension.join(',');
  const aggregate=`SELECT ${fields},SUM(cents)/100.0 AS revenue,SUM(quantity_milli)/1000.0 AS quantity,SUM(records) AS records FROM (${combined}) GROUP BY ${fields}`;
  const total=await db.get(`SELECT COUNT(*) AS groups,COALESCE(SUM(revenue),0) AS revenue FROM (${aggregate})`,...args);
  const order=view==='daily'?'date ASC':'revenue DESC';
  const rows=await db.all(`SELECT * FROM (${aggregate}) ORDER BY ${order} LIMIT ? OFFSET ?`,...args,filters.size,(filters.page-1)*filters.size);
  return {view,from,to,rows,total:Number(total?.groups||0),revenue:Number(total?.revenue||0),page:filters.page,size:filters.size,missingMonths:missing.map((x:any)=>x.month)};
}
