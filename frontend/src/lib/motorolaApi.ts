export const MOTOROLA_API = (import.meta.env.VITE_API_URL ||
  (['localhost','127.0.0.1'].includes(window.location.hostname)
    ? 'http://localhost:3000' : 'https://telefluxo-aplicacao.onrender.com')).replace(/\/$/,'');

export type MotorolaEntry = {day:string;dailyRevenue:number;updatedAt:string};
export type MotorolaValues = {
  day:string;month:string;year:string;
  dailyRevenue:number|null;monthlyRevenue:number|null;annualRevenue:number|null;
  dailyAsOf:string|null;monthlyAsOf:string|null;annualAsOf:string|null;updatedAt:string|null;
};
export type MotorolaSummary = {
  operation:'MOTOROLA';startDate:string;endDate:string;revenue:number|null;
  method:'daily'|'monthly'|'annual'|'unavailable';complete:boolean;asOf:string|null;
  expectedDays:number;recordedDays:number;updatedAt:string|null;
  stores:[];warnings:string[];
};
export async function motorolaFetch<T>(endpoint:string,options:RequestInit={}):Promise<T>{
  const url = `${MOTOROLA_API}/api/motorola/${endpoint}`;
  let response:Response;
  try {
    response=await fetch(url,{
      ...options,
      cache:'no-store',
      headers:{...options.headers,'Content-Type':'application/json'}
    });
  } catch (cause) {
    throw new Error(`Não foi possível conectar à API Motorola em ${MOTOROLA_API}. Confira se o backend está ligado e acessível. ${cause instanceof Error ? cause.message : ''}`);
  }
  const body=await response.json().catch(()=>null);
  if(response.status===404)throw new Error(`Rota Motorola não encontrada (HTTP 404) em ${MOTOROLA_API}. Confirme app.use('/api/motorola', createMotorolaRoutes({ prisma })) no backend/src/server.ts, execute npm run build e reinicie ou publique o backend antes de testar.`);
  if(!response.ok)throw new Error(body?.error||`Motorola: erro HTTP ${response.status} em ${MOTOROLA_API}`);
  return body as T;
}
export const motorolaValues=(day:string)=>motorolaFetch<MotorolaValues>(`values?day=${encodeURIComponent(day)}`);
export const motorolaSummary=(startDate:string,endDate:string)=>motorolaFetch<MotorolaSummary>(`summary?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`);
export const motorolaRecords=(month:string)=>motorolaFetch<{month:string;rows:MotorolaEntry[]}>(`records?month=${encodeURIComponent(month)}`);
export function brasilToday(){
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}
export const formatMoney=(amount:number|null|undefined)=>amount==null?'Pendente':amount.toLocaleString('pt-BR',{style:'currency',currency:'BRL',maximumFractionDigits:2});
export const formatCompact=(amount:number|null|undefined)=>amount==null?'—':amount.toLocaleString('pt-BR',{style:'currency',currency:'BRL',notation:'compact',maximumFractionDigits:2});

export type MonthlySale={month:string;amount:number;asOf:string};
export const getMonths=(year:string)=>motorolaFetch<{rows:MonthlySale[]}>('months?year='+encodeURIComponent(year));
