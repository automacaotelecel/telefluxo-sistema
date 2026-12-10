import { calcularComparativo } from './comparativoCalculos';
import type { AnalysisDisplayRow } from '../components/FluxoComparativoTabela';

export type ClarkModel = {key:string;weeks:number;testWeeks:number;priceMin:number;priceMax:number;intercept:number;slope:number;error:number;baselineError:number;weeklyError:number;unitSales:number};
export type ClarkForecastFile = {version:1;periodEnd:string;generatedAt:string;source:string;models:ClarkModel[]};
const finite = (v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const norm=(v:unknown)=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().trim().replace(/\s+/g,' ');
export function forecastKey(row:Pick<AnalysisDisplayRow,'descricao'|'referencia'> & {basicModel?:string;modeloPdf?:string}){
  const d=norm(row.descricao);
  if (/\b(USADO|RECONDICIONADO|VITRINE|SEMINOVO|TAB|WATCH|BUDS|CAPA|PELICULA|CARREGADOR)\b/.test(d)) return null;
  const caps=[...new Set([...d.matchAll(/\b(\d+)\s*(GB|TB)\b/g)].map(m=>Number(m[1])*(m[2]==='TB'?1024:1)).filter(n=>n>=32))];
  const model=d.match(/\b(?:Z\s*)?(FOLD|FLIP)\s*(\d{1,2})\b/)||d.match(/\b([SA])\s*(\d{2})\b/);
  const bases=[...new Set([row.referencia,row.basicModel,row.modeloPdf].map(v=>norm(v).match(/SM-([A-Z]\d{3})/)?.[1]).filter(Boolean))];
  if(caps.length!==1||!model||bases.length!==1)return null;
  const edition=['ULTRA','FE','PLUS','EDGE','LITE'].find(x=>new RegExp('\\b'+x+'\\b').test(d)||x==='PLUS'&&d.includes('+'))||'BASE';
  return bases[0]+'|'+model[1]+model[2]+'|'+edition+'|'+caps[0];
}
export function parseForecastFile(raw:unknown):ClarkForecastFile{
  if(!raw||typeof raw!=='object')throw new Error('Arquivo de previsões inválido.');
  const f=raw as ClarkForecastFile;
  if(f.version!==1||!Array.isArray(f.models)||f.models.length>100||typeof f.periodEnd!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(f.periodEnd)||!Number.isFinite(Date.parse(f.periodEnd)))throw new Error('Formato de previsão não reconhecido.');
  const age=(Date.now()-Date.parse(f.periodEnd+'T00:00:00Z'))/86400000;
  if(age>21||age<0)throw new Error('Histórico desatualizado ou futuro. Gere novamente as previsões.');
  const keys=new Set<string>();
  for(const m of f.models){
    if(!m||typeof m.key!=='string'||!/^[A-Z]\d{3}\|(?:FOLD|FLIP|S|A)\d{1,2}\|(?:ULTRA|FE|PLUS|EDGE|LITE|BASE)\|\d+$/.test(m.key)||keys.has(m.key))throw new Error('Chave de modelo inválida ou repetida.');
    keys.add(m.key);
    if(![m.weeks,m.testWeeks,m.priceMin,m.priceMax,m.intercept,m.slope,m.error,m.baselineError,m.weeklyError,m.unitSales].every(finite)||!Number.isInteger(m.weeks)||m.weeks<20||m.weeks>26||m.testWeeks!==6||m.priceMin<=0||m.priceMax/m.priceMin<1.1||m.slope< -5||m.slope>-.15||m.error<0||m.error>.35||m.baselineError<=0||m.error>m.baselineError*.9||m.weeklyError<1||m.unitSales<=0||Math.abs(m.intercept)>100)throw new Error('Modelo fora dos critérios de validação.');
  }
  return f;
}
export type ForecastScenario={price:number;discount:number;units:number;low:number;high:number;revenue:number;gross:number;grossLow:number;grossHigh:number;margin:number;priceListMargin:number};
export function simulateForecast(row:AnalysisDisplayRow,m:ClarkModel,price:number):ForecastScenario|null{
  if(row.calculoVersao!==2||!finite(row.precoPromocional)||!finite(price)||price<m.priceMin||price>m.priceMax||price<=0||!Number.isInteger(row.qtdEstoque)||row.qtdEstoque<=0||!finite(row.novoCustoMedio)||row.novoCustoMedio<=0)return null;
  const pix=row.percentualPix??0;
  if(!finite(pix)||pix<0||pix>=1)return null;
  const discount=Math.round((row.totalDescontoTelecel+(row.precoPromocional-price)/(1-pix))*100)/100;
  if(!finite(discount)||discount<0)return null;
  const calc=calcularComparativo({...row,totalDescontoTelecel:discount});
  if(!finite(calc.novoCustoMedio)||calc.novoCustoMedio<=0||!finite(calc.margemPrice)||!finite(calc.margemCustoPriceList)||Math.abs(calc.precoPromocional-price)>.02||calc.precoPromocional<m.priceMin||calc.precoPromocional>m.priceMax)return null;
  const expected=Math.exp(m.intercept+m.slope*Math.log(calc.precoPromocional))*30/7;
  if(!finite(expected)||expected<0)return null;
  const error=m.weeklyError*30/7;
  const qty=(n:number)=>Math.max(0,Math.min(row.qtdEstoque,Math.round(n)));
  const units=qty(expected), low=qty(expected-error), high=qty(expected+error);
  const gp=calc.precoPromocional-calc.novoCustoMedio;
  return {price:calc.precoPromocional,discount,units,low,high,revenue:units*calc.precoPromocional,gross:units*gp,grossLow:Math.min(low*gp,high*gp),grossHigh:Math.max(low*gp,high*gp),margin:calc.margemPrice,priceListMargin:calc.margemCustoPriceList};
}
export function forecastScenarios(row:AnalysisDisplayRow,m:ClarkModel){
  const current=simulateForecast(row,m,row.precoPromocional);
  if(!current)return null;
  const alternatives=[.85,.9,.95,.98,1.02,1.05,1.1].map(x=>simulateForecast(row,m,Math.round(current.price*x*100)/100)).filter((v):v is ForecastScenario=>v!==null&&v.margin>=.25&&v.priceListMargin>=.25&&v.price!==current.price);
  const best=alternatives.filter(v=>v.gross>current.gross+Math.max(1000,Math.abs(current.gross)*.1)&&v.grossLow>current.grossHigh).sort((a,b)=>b.gross-a.gross)[0]??null;
  return {current,alternatives,best};
}
