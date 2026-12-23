/** Contas a Pagar: API exclusiva da Presidência. Usa a sessão NORMAL do TeleFluxo. */
import { API } from '../components/tim/timApi';

export type FinanceTitle = {
  invoice_month?:string; payment_label?:string;
  id: string; source: string; supplier: string; supplier_cnpj: string; company: string;
  company_cnpj: string; operation: string; store: string; invoice: string;
  installment: string; description: string; category: string;
  issue_date: string|null; due_date: string|null; original_due_date:string|null;
  payment_date: string|null; amount_cents: number; recurring: boolean;
  recurring_kind: string; document_status: string; sheet_status: string;
  notes: string; alerts: string[]; source_row: number; status: 'PAID'|'REVIEW'|'NO_RECEIPT';updated_at:string;
};
export type FinanceMeta = { ready:boolean; publishedAt:string|null;rows:number;sources:string[];today:string };
export type Summary = {
  today:string;
  totals:{totalTitles:number;paidAllCents:number;unconfirmedCents:number;overdueCents:number;
    todayCents:number;sevenCents:number;thirtyCents:number;recurringMonthCents:number;
    paidMonthCents:number;reviewCount:number;withoutDueCount:number};
  bySource:Array<{source:string;total:number;unconfirmedCents:number;overdueCents:number}>;
};
export type FinanceStats = {
  unconfirmedCents:number;paidCents:number;overdueCents:number;
  unconfirmedCount:number;paidCount:number;reviewCount:number;
};
export type TitlesResult = {
  page:number;size:number;total:number;amountCents:number;rows:FinanceTitle[];
  stats?:FinanceStats;
};
export type Daily = {day:string;scheduledCents?:number;scheduledCount?:number;paidCents?:number};
export type OperationRow = {operation:string;store:string;category:string;count:number;unconfirmedCents:number;paidCents:number};
export type SupplierRow = {
  supplier:string;supplier_cnpj:string;count:number;unconfirmedCents:number;paidCents:number;recurringCount:number;
  overdueCents?:number;unconfirmedCount?:number;paidCount?:number;reviewCount?:number;
  nextDue?:string|null;firstDue?:string|null;lastDue?:string|null;
};
export type SupplierReport = {
  rows:SupplierRow[];
  totals:FinanceStats&{count:number};asOf:string;limit:number;
};
export type RecurringRow = {recurring_kind:string;store:string;operation:string;month:string;count:number;amountCents:number;unconfirmedCents:number};
export type AuditResult = {rows:FinanceTitle[];counts:{missingDue:number;statusConflict:number;alerts:number}};
export type HistoryRow={snapshot_id:string;changed_at:string;change_type:string;previous:string|null;current:string|null};

export const moneyBR=(cents:number|null|undefined)=>cents==null?'—':new Intl.NumberFormat('pt-BR',
  {style:'currency',currency:'BRL'}).format(cents/100);
export const dateBR=(iso:string|null|undefined)=>iso&&/^\d{4}-\d\d-\d\d/.test(iso)?
  `${iso.slice(8,10)}/${iso.slice(5,7)}/${iso.slice(0,4)}`:'—';
export const asDate=(date:Date)=>{
  const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date);
  const get=(k:string)=>p.find(x=>x.type===k)?.value||'';
  return `${get('year')}-${get('month')}-${get('day')}`;
};
export function plusDays(day:string,offset:number){
 const d=new Date(`${day}T12:00:00Z`);d.setUTCDate(d.getUTCDate()+offset);return d.toISOString().slice(0,10);
}
export async function financeGet<T>(path:string,params?:Record<string,string|number|undefined>,signal?:AbortSignal):Promise<T>{
  const token=sessionStorage.getItem('telefluxo_metas_token');
  if(!token)throw new Error('Sessão não disponível. Faça login novamente no TeleFluxo.');
  const query=new URLSearchParams();for(const [k,v] of Object.entries(params||{})){
    if(v!==undefined&&v!==null&&String(v).trim()!=='')query.set(k,String(v));
  }
  const url=`${API}/api/contas-pagar/${path}${query.size?'?'+query.toString():''}`;
  const response=await fetch(url,{headers:{Authorization:`Bearer ${token}`},cache:'no-store',signal});
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(data?.error||`Erro na consulta financeira (HTTP ${response.status}).`);
  return data as T;
}
