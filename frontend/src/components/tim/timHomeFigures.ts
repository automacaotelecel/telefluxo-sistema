import {useEffect,useState} from 'react';
import {monthEnd,norm,timGet} from './timApi';

type Line={store:string;area?:string;month:string;amount:number|null;today:number|null;last:string};
type HomeServices={fees:Line[];refunds:Line[];feesOnly:boolean;areaMap:{store:string;area:string;last:string}[]};
export function useServiceValues(query:string,refresh:number,enabled:boolean){
 const key=query+'#'+refresh;
 const [result,setResult]=useState<{key:string;data?:HomeServices;error?:string}>();
 useEffect(()=>{
   if(!enabled)return;
   const ac=new AbortController();
   timGet<HomeServices>('home/services?'+query,ac.signal).then(data=>{
     if(!ac.signal.aborted)setResult({key,data});
   }).catch(()=>{if(!ac.signal.aborted)setResult({key,error:'Não foi possível carregar os valores de serviços.'});});
   return ()=>ac.abort();
 },[query,key,enabled]);
 return enabled&&result?.key===key?result:undefined;
}

type Row={area:unknown;value:unknown};
export type Figure={total:number|null;areas:Map<string,number>};
export function uf(area:unknown){
 const key=norm(area);
 return ({'PARA':'PA','GOIAS':'GO','DISTRITO FEDERAL':'DF'} as Record<string,string>)[key]||key||'Sem área';
}
export function figure(rows:Row[],total?:number|null):Figure{
 const areas=new Map<string,number>();
 let sum=0;
 for(const {area,value} of rows){
   if(typeof value!=='number'||!Number.isFinite(value))continue;
   sum+=value;
   areas.set(uf(area),(areas.get(uf(area))??0)+value);
 }
 return {areas,total:total===undefined?(areas.size?sum:null):total};
}
export function forecast(base:Figure,ratio:number|null,total?:number|null):Figure{
 if(base.total==null||ratio==null||total===null)return figure([]);
 return figure(Array.from(base.areas,([area,amount])=>({area,value:amount*ratio})),total??base.total*ratio);
}
export function serviceFigures(data:HomeServices|undefined,month:string,today:string,store:string,area:string,scope:string|null,
 hints:{store:string;area:string;month:string}[],periods:{month:string;first:string;last:string}[]){
 const stores=scope===null?null:new Set<string>(JSON.parse(scope));
 const map=new Map<string,string>();
 const current=new Map<string,string>();
 for(const row of [...hints].sort((a,b)=>a.month.localeCompare(b.month))){
   if(row.area){map.set(row.store+'|'+row.month,row.area);current.set(row.store,row.area);}
 }
 for(const r of data?.areaMap||[]){
   if(r.area){map.set(r.store+'|'+r.last.slice(0,7),r.area);current.set(r.store,r.area);}
 }
 const dimension=(r:Line)=>r.area||map.get(r.store+'|'+r.month)||current.get(r.store)||'';
 const inside=(r:Line)=>(!stores||stores.has(r.store))&&(!store||store===r.store)&&(!area||uf(area)===uf(dimension(r)));
 const fees=(data?.fees||[]).filter(inside), refunds=(data?.refunds||[]).filter(inside);
 const all=[...fees,...refunds];
 const year=month.slice(0,4);
 const collect=(rows:Line[],field:'today'|'amount')=>figure(rows.map(r=>({area:dimension(r),value:r[field]})));
 const day=collect(all.filter(r=>r.month===today.slice(0,7)),'today');
 const actual=collect(all.filter(r=>r.month===month),'amount');
 const ytd=collect(all.filter(r=>r.month.startsWith(year+'-')&&r.month<=month),'amount');
 const period=periods.find(p=>p.month===month);
 const cut=period?.last;
 const sources=data?.feesOnly?[fees]:[fees,refunds];
 const coverage=(m:string)=>sources.every(rows=>rows.some(r=>r.month===m&&r.amount!=null));
 const aligned=!!cut&&sources.every(rows=>rows.some(r=>r.last===cut));
 const monthly=forecast(actual,cut&&period?.first.endsWith('-01')&&coverage(month)?
   Number(monthEnd(month).slice(-2))/Number(cut.slice(-2)):null);
 const complete=aligned&&Array.from({length:Number(month.slice(-2))},(_,i)=>year+'-'+String(i+1).padStart(2,'0'))
   .every(m=>coverage(m)&&periods.some(p=>p.month===m&&p.first.endsWith('-01')&&(m===month||p.last===monthEnd(m))));
 const start=Date.parse(year+'-01-01');
 const annual=forecast(ytd,complete&&cut?(Date.parse((Number(year)+1)+'-01-01')-start)/(Date.parse(cut)-start+86400000):null);
 const dayPartial=day.total!=null&&sources.some(rows=>!rows.some(r=>r.today!=null));
 return {day,dayPartial,actual,monthly,annual,cut,partial:actual.total!=null&&!aligned,feesOnly:data?.feesOnly};
}
