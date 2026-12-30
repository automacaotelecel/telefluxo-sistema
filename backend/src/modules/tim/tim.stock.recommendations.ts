/** Sugestões somente de leitura. NÃO cria transferências, malotes nem baixa estoque. */
import type {Scope} from './tim.core';
import {scopeWhere,normalize} from './tim.core';
export type StockDB={all:(...args:any[])=>Promise<any[]>;get:<T=any>(...args:any[])=>Promise<T|undefined>};
export type Move={type:'remanejamento'|'malote';code:string;product:string;model:string;category:string;from:string;to:string;quantity:number;originStock:number;originAfter:number;reserve:number;destinationStock:number;destinationAfter:number;sales30:number;priority:'CRITICA'|'ALTA'|'MEDIA';area:string;note:string};
const isCD=(value:string)=>/CENTRO DE DISTRIBUICAO|\bCD\s+(?:DF|PA|GO|TIM|BRASILIA|BELEM)\b/.test(normalize(value));
const clamp=(value:any)=>Math.max(0,Number(value)||0);
const int=(value:number)=>Math.max(0,Math.floor(value));
export async function stockSuggestions(db:StockDB,scope:Scope,mode:'remanejamento'|'malote',days:number,filterStore:string,allRows=false,includeChip=true){
  const sw=scopeWhere(scope);
  const latest=await db.get<{last_date:string}>(`SELECT MAX(date) AS last_date FROM tim_sales WHERE ${sw.sql}`,...sw.args);
  const cutoff=latest?.last_date||'';
  if(!cutoff)return {mode,days,cutoff:'',rows:[],total:0,warnings:['Não há vendas atuais disponíveis para estimar giro.']};
  const from=new Date(Date.parse(cutoff+'T00:00:00Z')-(days-1)*86400000).toISOString().slice(0,10);
  const coverage=await db.get<{first_date:string}>(`SELECT MIN(date) AS first_date FROM tim_sales WHERE ${sw.sql} ${includeChip?"":"AND UPPER(TRIM(COALESCE(category,''))) NOT IN ('CHIP','CHIPS')"} AND date>=? AND date<=?`,...sw.args,from,cutoff);
  const observedDays=coverage?.first_date?Math.max(1,Math.min(days,Math.round((Date.parse(cutoff+'T00:00:00Z')-Date.parse(coverage.first_date+'T00:00:00Z'))/86400000)+1)):0;
  const snapshot=await db.get<{snapshot:string}>("SELECT MAX(imported_at) AS snapshot FROM tim_partitions WHERE dataset='stock'");
  const warnings:string[]=[];
  if(observedDays<14)warnings.push(`Somente ${observedDays} dias de janela observada: as sugestões precisam de ao menos 14 dias de histórico operacional.`);
  if(snapshot?.snapshot){const last=Date.parse(String(snapshot.snapshot).replace(' ','T'));if(Number.isFinite(last)&&Date.now()-last>7*86400000)warnings.push('Snapshot de estoque com mais de 7 dias: confirme antes de agir.');}
  else warnings.push('Data do snapshot de estoque não identificada.');
  if(Date.now()-Date.parse(cutoff+'T00:00:00Z')>8*86400000)warnings.push('Vendas não atualizadas há mais de 7 dias: recomendações requerem revisão.');
  if(observedDays<14)return {mode,days,observedDays,from,cutoff,stockUpdatedAt:snapshot?.snapshot||null,rows:[],total:0,warnings};
  const stockRows=await db.all(`SELECT store,product_code,MAX(product) AS product,MAX(model) AS model,MAX(category) AS category,
      COALESCE(NULLIF(MAX(area),''),'SEM AREA') AS area,SUM(quantity) AS stock
      FROM tim_stock WHERE ${sw.sql} ${includeChip?"":"AND UPPER(TRIM(COALESCE(category,''))) NOT IN ('CHIP','CHIPS')"} AND available=1 AND quantity>0 AND TRIM(COALESCE(product_code,''))<>''
      GROUP BY store,product_code`,...sw.args);
  const soldRows=await db.all(`SELECT store,product_code,MAX(product) AS product,MAX(category) AS category,
      COALESCE(NULLIF(MAX(area),''),'SEM AREA') AS area,
      SUM(CASE WHEN order_type IN ('VENDA','DEVOLUCAO') THEN quantity ELSE 0 END) AS sold
      FROM tim_sales WHERE ${sw.sql} ${includeChip?"":"AND UPPER(TRIM(COALESCE(category,''))) NOT IN ('CHIP','CHIPS')"} AND date>=? AND date<=? AND TRIM(COALESCE(product_code,''))<>''
      GROUP BY store,product_code`,...sw.args,from,cutoff);
  type StoreProduct={store:string;code:string;product:string;model:string;category:string;area:string;stock:number;sold:number};
  const byCode=new Map<string,Map<string,StoreProduct>>();
  const add=(r:any,key:'stock'|'sold')=>{
    const code=String(r.product_code||'').trim();const store=String(r.store||'').trim();if(!code||!store)return;
    const map=byCode.get(code)||new Map<string,StoreProduct>();
    const old=map.get(store)||{store,code,product:String(r.product||code),model:String(r.model||r.product||code),category:String(r.category||'SEM CLASSIFICACAO'),area:String(r.area||'SEM AREA'),stock:0,sold:0};
    old[key]=clamp(r[key]);if(!old.product&&r.product)old.product=String(r.product);
    if(old.area==='SEM AREA'&&r.area)old.area=String(r.area);
    map.set(store,old);byCode.set(code,map);
  };
  for(const r of stockRows)add(r,'stock');for(const r of soldRows)add(r,'sold');
  const all:Move[]=[];

  for(const storesMap of byCode.values()){
    const locations=[...storesMap.values()];
    const destinations=locations.filter(r=>!isCD(r.store)&&r.sold>0).map(r=>{
      const daily=r.sold/observedDays,coverage=daily>0?r.stock/daily:999;
      const target=Math.max(mode==='malote'?1:2,Math.ceil(daily*15));
      const critical=r.stock<=1||coverage<10;
      return {...r,need:(mode==='malote'||critical)?int(target-r.stock):0,coverage};
    }).filter(x=>x.need>0).sort((a,b)=>(a.stock===0?-1:0)-(b.stock===0?-1:0)||b.sold-a.sold);
    const donors=locations.filter(r=>mode==='malote'?isCD(r.store):!isCD(r.store)).map(r=>{
      const daily=r.sold/observedDays,coverage=daily>0?r.stock/daily:999;
      const reserve=mode==='malote'?0:Math.max(2,Math.ceil(daily*15));
      const surplus=mode==='malote'?int(r.stock):r.sold<=0?int(r.stock-reserve):coverage>45?int(r.stock-reserve):0;
      return {...r,reserve,surplus};
    }).filter(x=>x.surplus>0).sort((a,b)=>b.surplus-a.surplus);
    for(let round=0;round<1000;round++){
      let moved=false;
    for(const receiver of destinations){
      for(const donor of donors){
        if(receiver.need<=0)break;
        if(donor.surplus<=0||donor.store===receiver.store)continue;
        // Sem região consolidada confiável, não recomende transferência entre áreas.
        if(receiver.area==='SEM AREA'||donor.area==='SEM AREA'||normalize(receiver.area)!==normalize(donor.area))continue;
        if(filterStore&&donor.store!==filterStore&&receiver.store!==filterStore)continue;
        const quantity=Math.min(donor.surplus,receiver.need,mode==='malote'?1:receiver.stock===0?2:1);
        if(quantity<=0)continue;
        const originStock=int(donor.stock),destinationStock=int(receiver.stock);
        if(originStock-quantity<donor.reserve)continue;
        const priority:'CRITICA'|'ALTA'|'MEDIA'=destinationStock===0?'CRITICA':receiver.coverage<7?'ALTA':'MEDIA';
        all.push({type:mode,code:receiver.code,product:receiver.product||donor.product,model:receiver.model||donor.model,category:receiver.category||donor.category,
          from:donor.store,to:receiver.store,quantity,originStock,originAfter:originStock-quantity,reserve:donor.reserve,
          destinationStock,destinationAfter:destinationStock+quantity,sales30:receiver.sold,priority,area:receiver.area,
          note:`Estimativa baseada em ${observedDays} dias de vendas. Confirmar estoque físico, SKU e logística antes de movimentar.`});
        donor.stock-=quantity;donor.surplus-=quantity;receiver.stock+=quantity;receiver.need-=quantity; moved=true; break;
      }
    }
    if(!moved)break;
    }
  }
  all.sort((a,b)=>({CRITICA:3,ALTA:2,MEDIA:1}[b.priority]-{CRITICA:3,ALTA:2,MEDIA:1}[a.priority])||b.sales30-a.sales30||a.product.localeCompare(b.product,'pt-BR'));
  if(!all.length)warnings.push('Não foi encontrada oportunidade segura com correspondência exata de código e mesma área.');
  return {mode,days,observedDays,from,cutoff,stockUpdatedAt:snapshot?.snapshot||null,rows:allRows?all:all.slice(0,200),total:all.length,warnings};
}
