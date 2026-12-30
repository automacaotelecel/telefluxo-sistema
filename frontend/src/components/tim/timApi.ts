export type Kind = 'sales' | 'services' | 'stock';
export type View = 'ranking' | 'sellers' | 'home' | 'sales' | 'annual' | 'services' | 'stock' | 'moves' | 'smart' | 'risk' | 'users';
export type Metric = Record<string, number | null>;
export type Group = { name: string; store?: string; month?: string; code?: string; [key:string]: string|number|null|undefined };
export type Period = { month: string; first: string; last: string; records: number };
export type Dataset = {periods:Period[];stores:string[];options:Record<string,string[]>};
export type Metadata = {updated_at:string|null;stock_updated_at:string|null;scope:'network'|'stores';stores:string[];datasets:Record<Kind,Dataset>};
export type Row = Record<string,string|number|null>;
export type Report = {kind:Kind;summary:Metric;groups:Record<string,Group[]>;periods:Period[];rows:Row[];total:number;page:number;size:number;revision:string;burstStatus?:'loaded'|'partial'|'missing'|'unsupported'};
export const API=(import.meta.env.VITE_API_URL || (['localhost','127.0.0.1'].includes(window.location.hostname)?'http://localhost:3000':'https://telefluxo-aplicacao.onrender.com')).replace(/\/$/,'');
export async function timGet<T>(route:string, signal?:AbortSignal):Promise<T>{
  const timStandalone=/^\/tim(?:\/|\.html|$)/.test(window.location.pathname);
  const token=timStandalone?sessionStorage.getItem('tim_portal_token'):sessionStorage.getItem('telefluxo_metas_token');
  if(!token)throw new Error(timStandalone?'Sessão TIM indisponível. Entre novamente no acesso TIM.':'Sessão segura indisponível. Saia e entre novamente. O servidor precisa de METAS_SESSION_SECRET configurado.');
  if(route.startsWith('annual/summary?')||route.startsWith('report?'))route+='&salesOnly=1';
  const r=await fetch(`${API}/api/tim/${route}`,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',signal});
  const data=await r.json().catch(()=>null);
  if(!r.ok)throw new Error(data?.error || `Falha na API TIM (HTTP ${r.status}).`);
  return data as T;
}
export const norm=(v:unknown)=>String(v??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase();
export function canOpenTim(u:any){
  const role=norm(u?.role),op=norm(u?.operation),scoped=/LOJA|VENDEDOR|OPERADOR|COLABORADOR/.test(role);
  return op==='TIM'||(!scoped&&(['CEO','DIRETOR','DIRETORIA','SOCIO','MASTER'].includes(role)||((u?.isAdmin===true||Number(u?.isAdmin)===1||['ADM','ADMIN','GESTOR'].includes(role))&&['TIM','GERAL','GESTAO',''].includes(op))));
}
export function canReturnToMain(u:any){return u?.authSource!=='TIM_LOCAL';}
export const n=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:0;
export const money=(v:unknown)=>v==null?'—':n(v).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
export const count=(v:unknown)=>v==null?'—':n(v).toLocaleString('pt-BR',{maximumFractionDigits:1});
export const pct=(v:number|null)=>v==null?'—':`${v.toLocaleString('pt-BR',{maximumFractionDigits:1,signDisplay:'exceptZero'})}%`;
export const shortMoney=(v:number)=>new Intl.NumberFormat('pt-BR',{notation:'compact',maximumFractionDigits:1,style:'currency',currency:'BRL'}).format(v);
export const dateBR=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}/.test(v)?v.slice(0,10).split('-').reverse().join('/'): '—';
export const monthName=(v:string)=>v?new Date(`${v}-01T12:00:00Z`).toLocaleDateString('pt-BR',{month:'short',year:'numeric',timeZone:'UTC'}):'—';
export const monthEnd=(v:string)=>{const [y,m]=v.split('-').map(Number);return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);};
export const storeName=(v:unknown)=>String(v??'').replace(/^TIM /,'');
export const label=(v:unknown)=>String(v??'—').replace('SEM CLASSIFICACAO','Sem classificação').replace('SEM FILIAL','Sem filial').replace('SEM AREA','Sem área').replace('NAO OK','Não OK');
export async function exportRows(kind:Kind, query:string, context='Relatório filtrado') {
  const rows:Row[]=[]; let page=1, total:number|null=null, revision='', firstSummary:Metric|null=null;
  do {
    const p=new URLSearchParams(query);p.set('kind',kind);p.set('page',String(page));p.set('size','200');p.set('detailsOnly','true');
    if(revision)p.set('revision',revision);
    const result=await timGet<Report>(`report?${p}`);
    if(!revision){revision=result.revision;firstSummary=result.summary;}
    if(total===null)total=result.total;
    if(result.total!==total || result.revision!==revision)throw new Error('A base mudou durante a exportação. Atualize e tente novamente.');
    if(!result.rows.length && rows.length<total)throw new Error('A API interrompeu a paginação antes de finalizar. Excel não gerado.');
    rows.push(...result.rows);
    if(rows.length>60000)throw new Error('Mais de 60 mil registros. Refine os filtros para exportar.');
    page++;
  }while(rows.length<(total||0));
  if(!rows.length)throw new Error('Sem registros para os filtros selecionados.');
  const {downloadTimExcel,objectColumns}=await import('./timExcel');
  const parameters=new URLSearchParams(query), filters=Object.fromEntries([...parameters.entries()].filter(([key])=>!['page','size','kind','detailsOnly'].includes(key)));
  // A aba contém todos os registros da consulta, não apenas os 40 da página visível.
  const summarize=(key:'store'|'category')=>{
    const byName=new Map<string,{name:string;records:number;quantity:number;revenue:number;plan_value:number|null;franchise:number|null;commission:number|null;cost_total:number;sale_value:number}>();
    for(const row of rows){const name=String(row[key]||'NÃO INFORMADO');const item=byName.get(name)||{name,records:0,quantity:0,revenue:0,plan_value:null,franchise:null,commission:null,cost_total:0,sale_value:0};
      item.records++;
      for(const field of ['quantity','revenue','plan_value','franchise','commission','cost_total','sale_value'] as const){const value=row[field];if(typeof value==='number'&&Number.isFinite(value))item[field]=(item[field]??0)+value;}
      byName.set(name,item);
    }
    return [...byName.values()].sort((a,b)=>kind==='stock'?b.quantity-a.quantity:kind==='services'?b.records-a.records:b.revenue-a.revenue||a.name.localeCompare(b.name,'pt-BR'));
  };
  const {excelColumn}=await import('./timExcel');
  const groupedColumns=[excelColumn('name','Filial / categoria'),excelColumn('records','Registros','number'),excelColumn('quantity','Quantidade','number'),excelColumn('revenue','Faturamento','money'),...(kind==='services'?[excelColumn('plan_value','Valor dos planos','money'),excelColumn('franchise','Franquia','money')]:[]),excelColumn('commission','Comissão','money'),excelColumn('cost_total','Custo total','money'),excelColumn('sale_value','Valor potencial','money')].filter(c=>kind==='sales'? !['commission','cost_total','sale_value'].includes(c.key):kind==='services'? !['quantity','revenue','cost_total','sale_value'].includes(c.key):!['revenue','commission'].includes(c.key));
  if(firstSummary&&kind==='sales'){
    delete firstSummary.burst_total;
    delete firstSummary.revenue_plus_burst;
  }
  const indicators=firstSummary?[{...firstSummary,kind,records:total}]:[];
  downloadTimExcel({filename:`TIM_${kind}_${new Date().toISOString().slice(0,10)}`,title:`TELECEL | TIM — ${context}`,
    filters:{...filters,registros:rows.length,revisao:revision.slice(0,12)},
    sheets:[
      {name:'Registros filtrados',columns:objectColumns(rows),rows},
      {name:'Resumo por filial',columns:groupedColumns,rows:summarize('store')},
      {name:'Resumo por categoria',columns:groupedColumns,rows:summarize('category')},
      ...(indicators.length?[{name:'Indicadores do filtro',columns:objectColumns(indicators),rows:indicators}]:[]),
    ]});
}

export const teamHeaders=()=>({ 'Content-Type':'application/json', Authorization:`Bearer ${sessionStorage.getItem('telefluxo_metas_token')||''}` });
export const isTimOperation=(v:unknown)=>norm(v)==='TIM';
