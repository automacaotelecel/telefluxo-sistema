/** Analítica de estoque TIM: diagnósticos determinísticos com dados auditáveis.
 * Somente leitura, sem LLM externo, sem movimentar estoque e com escopo da sessão.
 * Os alertas não substituem conferência física nem verificações logísticas.
 */
import type {Scope,Scalar} from './tim.core';
import {scopeWhere,normalize} from './tim.core';
import type {StockDB} from './tim.stock.recommendations';
import {stockSuggestions} from './tim.stock.recommendations';
export type StockAlert={level:'CRITICO'|'ATENCAO'|'OBSERVAR';type:'RUPTURA'|'COBERTURA'|'SOBRA'|'SEM_GIRO'|'ENVELHECIMENTO';store:string;area:string;code:string;product:string;category:string;quantity:number;sold:number;daily:number;coverageDays:number|null;oldest:string|null;ageDays:number|null;headline:string;explanation:string;action:string};
export type InsightFilters={store?:string;area?:string;category?:string;brand?:string;stock_age?:string;search?:string;available?:boolean;includeChip?:boolean;risk?:string;exportAll?:boolean};
const stockAgeExpression="CAST(julianday('now','localtime') - julianday(COALESCE(NULLIF(entry_date,''), NULLIF(purchase_date,''))) AS INTEGER)";
const ageClause=(v:string)=>v==='lte90'?`${stockAgeExpression} BETWEEN 0 AND 90`:v==='91to120'?`${stockAgeExpression} BETWEEN 91 AND 120`:v==='121to360'?`${stockAgeExpression} BETWEEN 121 AND 360`:v==='gt360'?`${stockAgeExpression}>360`:'';
const safeNum=(v:any)=>Number.isFinite(Number(v))?Number(v):0;
const dayDifference=(first:string,last:string)=>{
 const a=Date.parse(first+'T00:00:00Z'),b=Date.parse(last+'T00:00:00Z');
 return Number.isFinite(a)&&Number.isFinite(b)?Math.max(0,Math.floor((b-a)/86400000)):null;
};
export async function timStockInsights(db:StockDB,scope:Scope,filters:InsightFilters){
 const scopeSQL=scopeWhere(scope);
 const stockWhere=[scopeSQL.sql],stockArgs:Scalar[]=[...scopeSQL.args];
 for(const field of ['store','area','category','brand'] as const) if(filters[field]){stockWhere.push(`${field}=?`);stockArgs.push(filters[field]!);}
 if(filters.available)stockWhere.push('available=1');
  if(filters.includeChip===false)stockWhere.push("UPPER(TRIM(COALESCE(category,''))) NOT IN ('CHIP','CHIPS')");
 const age=ageClause(filters.stock_age||'');if(age)stockWhere.push(age);
 if(filters.search){stockWhere.push(`(instr(upper(COALESCE(product,'')),upper(?))>0 OR instr(upper(COALESCE(model,'')),upper(?))>0 OR instr(upper(COALESCE(product_code,'')),upper(?))>0 OR instr(upper(COALESCE(store,'')),upper(?))>0)`);stockArgs.push(...Array(4).fill(filters.search));}
 const salesWhere=[scopeSQL.sql,"date>=date('now','localtime','-29 days')","date<=date('now','localtime')"],salesArgs:Scalar[]=[...scopeSQL.args];
  if(filters.includeChip===false)salesWhere.push("UPPER(TRIM(COALESCE(category,''))) NOT IN ('CHIP','CHIPS')");
 // Vendas recentes por SKU: inclui devoluções na quantidade líquida exatamente como a sugestão existente.
 const stock=await db.all(`SELECT store,product_code,MAX(product) AS product,MAX(category) AS category,MAX(area) AS area,
   SUM(CASE WHEN available=1 THEN quantity ELSE 0 END) AS quantity,
   MIN(CASE WHEN COALESCE(NULLIF(entry_date,''),NULLIF(purchase_date,'')) IS NOT NULL THEN COALESCE(NULLIF(entry_date,''),NULLIF(purchase_date,'')) END) AS oldest
   FROM tim_stock WHERE ${stockWhere.join(' AND ')} AND TRIM(COALESCE(product_code,''))<>''
   GROUP BY store,product_code`,...stockArgs);
 const sold=await db.all(`SELECT store,product_code,SUM(CASE WHEN order_type IN ('VENDA','DEVOLUCAO') THEN quantity ELSE 0 END) AS sold,
   MAX(product) AS product,MAX(category) AS category,MAX(area) AS area
   FROM tim_sales WHERE ${salesWhere.join(' AND ')} AND TRIM(COALESCE(product_code,''))<>'' GROUP BY store,product_code`,...salesArgs);
 const first=await db.get<{first_date:string|null;last_date:string|null}>(`SELECT MIN(date) AS first_date,MAX(date) AS last_date FROM tim_sales WHERE ${salesWhere.join(' AND ')}`,...salesArgs);
 const observed=first?.first_date&&first?.last_date?Math.min(30,(dayDifference(first.first_date,first.last_date)||0)+1):0;
 const lastAge=first?.last_date?dayDifference(first.last_date,new Date().toISOString().slice(0,10)):null;
 const position=await db.get<{imported_at:string|null}>("SELECT imported_at FROM tim_partitions WHERE dataset='stock' AND month='snapshot'");
 const positionAge=position?.imported_at?Math.max(0,Math.floor((Date.now()-Date.parse(position.imported_at))/86400000)):null;
 const reliable=observed>=14&&lastAge!==null&&lastAge<=2&&positionAge!==null&&positionAge<=4;
 const lookup=new Map<string,{store:string;code:string;product:string;category:string;area:string;quantity:number;sold:number;oldest:string|null}>();
 for(const r of stock){const store=String(r.store||''),code=String(r.product_code||'');lookup.set(`${store}|${code}`,{store,code,product:String(r.product||code),category:String(r.category||''),area:String(r.area||''),quantity:Math.max(0,safeNum(r.quantity)),sold:0,oldest:String(r.oldest||'')||null});}
 for(const r of sold){const store=String(r.store||''),code=String(r.product_code||'');const key=`${store}|${code}`;
  const old=lookup.get(key);
  // Produto ausente da posição atual: considere ruptura apenas se não há filtros de classificação de estoque.
  if(old)old.sold=Math.max(0,safeNum(r.sold));
  else if(!filters.category&&!filters.brand&&!filters.stock_age&&!filters.available&&!filters.search&&(!filters.store||filters.store===store)&&(!filters.area||filters.area===r.area)){
   lookup.set(key,{store,code,product:String(r.product||code),category:String(r.category||''),area:String(r.area||''),quantity:0,sold:Math.max(0,safeNum(r.sold)),oldest:null});
  }
 }
 const dateParts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const part=(name:string)=>dateParts.find(x=>x.type===name)?.value||'';
 const today=`${part('year')}-${part('month')}-${part('day')}`;
 const alerts:StockAlert[]=[];const totals={rupture:0,lowCoverage:0,excess:0,aged:0,withoutSales:0};
 for(const row of lookup.values()){
   const ageDays=row.oldest?dayDifference(row.oldest,today):null;
   const daily=reliable?row.sold/observed:0;
   const coverageDays=daily>0?row.quantity/daily:null;
   let type:StockAlert['type']|null=null,level:StockAlert['level']='OBSERVAR',headline='',explanation='',action='';
   if(reliable&&row.sold>0&&row.quantity===0){type='RUPTURA';level='CRITICO';totals.rupture++;headline='Risco de ruptura pelo saldo registrado';explanation=`${row.sold.toFixed(0)} unidade(s) vendida(s) em ${observed} dias e estoque disponível zerado.`;action='Priorizar reposição na filial de maior giro; verificar malote ou remanejamento por SKU e mesma área.';}
   else if(reliable&&row.sold>0&&coverageDays!==null&&coverageDays<10){type='COBERTURA';level='CRITICO';totals.lowCoverage++;headline='Cobertura inferior a 10 dias';explanation=`Saldo ${row.quantity.toFixed(0)}, vendas ${row.sold.toFixed(0)} em ${observed} dias; cobertura estimada ${coverageDays.toFixed(1)} dia(s).`;action='Verificar fornecedor/CD e filiais com sobra do mesmo código para possível remanejamento.';}
   else if(ageDays!==null&&ageDays>360&&row.quantity>0){type='ENVELHECIMENTO';level='CRITICO';totals.aged++;headline='Estoque com mais de 360 dias';explanation=`Posição com ${row.quantity.toFixed(0)} unidade(s) e entrada mais antiga há ${ageDays} dias.`;action='Conferir lotes antigos e direcionar para filial com demanda comprovada; não transferir sem validação logística.';}
   else if(reliable&&row.quantity>0&&row.sold===0&&(ageDays===null||ageDays>=120)){type='SEM_GIRO';level='ATENCAO';totals.withoutSales++;headline='Saldo parado sem vendas recentes';explanation=`${row.quantity.toFixed(0)} unidade(s) sem venda observada nos ${observed} dias${ageDays!==null?`; estoque mais antigo há ${ageDays} dias`:''}.`;action='Avaliar transferência para filial com vendas do mesmo SKU; sem venda observada não presumir demanda.';}
   else if(reliable&&row.quantity>0&&coverageDays!==null&&coverageDays>45){type='SOBRA';level='ATENCAO';totals.excess++;headline='Possível excesso de cobertura';explanation=`${row.quantity.toFixed(0)} unidade(s) para um giro de ${row.sold.toFixed(0)} em ${observed} dias; cobertura ${coverageDays.toFixed(0)} dias.`;action='Verificar origem com estoque excedente e destino de maior giro, preservando reserva mínima.';}
   else if(ageDays!==null&&ageDays>=120&&row.quantity>0){type='ENVELHECIMENTO';level='ATENCAO';totals.aged++;headline='Envelhecimento do estoque';explanation=`${row.quantity.toFixed(0)} unidade(s), com entrada mais antiga há ${ageDays} dias.`;action='Avaliar giro e priorizar as unidades antigas antes de novas reposições.';}
   if(!type)continue;
   alerts.push({level,type,store:row.store,area:row.area,code:row.code,product:row.product,category:row.category,quantity:row.quantity,sold:row.sold,daily:Math.round(daily*100)/100,coverageDays:coverageDays===null?null:Math.round(coverageDays*10)/10,oldest:row.oldest,ageDays,headline,explanation,action});
 }
 alerts.sort((a,b)=>({CRITICO:0,ATENCAO:1,OBSERVAR:2}[a.level]-{CRITICO:0,ATENCAO:1,OBSERVAR:2}[b.level])||(b.sold-a.sold)||(b.ageDays||0)-(a.ageDays||0)||a.store.localeCompare(b.store,'pt-BR'));
 const warnings:string[]=[];
 if(observed<14)warnings.push(`Janela de vendas insuficiente (${observed} dias entre primeira e última venda). Cobertura e ruptura por giro não foram classificadas.`);
 if(lastAge===null||lastAge>2)warnings.push('Vendas TIM recentes ausentes ou desatualizadas. Alertas de giro suspensos para evitar recomendações imprecisas.');
 if(positionAge===null||positionAge>4)warnings.push('Posição de estoque TIM sem atualização recente. Revise a sincronização antes de usar recomendações de ruptura.');
 warnings.push('Cobertura é uma estimativa de giro baseada no intervalo com vendas; dias sem carga não são confirmados individualmente.');
 if(!stock.length)warnings.push('Não foram encontrados itens de estoque com os filtros aplicados.');
 // Estes são critérios estatísticos transparentes, não uma chamada a um modelo generativo.
 const insights=[
   `${totals.rupture} SKUs de filiais com venda recente estão sem saldo disponível.` ,
   `${totals.lowCoverage} SKUs apresentam menos de 10 dias estimados de cobertura de vendas.`,
   `${totals.aged} SKUs têm entrada mais antiga acima de 120 dias; priorize a revisão dos lotes envelhecidos.`,
   `${totals.excess+totals.withoutSales} SKUs merecem análise de excesso ou ausência de giro.`
 ];
 // Recomendações de transferência já usam SKU exato, área correspondente e reserva de segurança.
 let recommendedMoves:any[]=[];
 if(reliable){const moves=await stockSuggestions(db,scope,'remanejamento',30,filters.store||'',false,filters.includeChip!==false);const codes=new Set([...lookup.values()].map(r=>r.code));recommendedMoves=moves.rows.filter(move=>codes.has(move.code)&&(!filters.area||move.area===filters.area)).slice(0,10);if(moves.warnings?.length)warnings.push(...moves.warnings);}
 const risk=['RUPTURA','COBERTURA','SOBRA','SEM_GIRO','ENVELHECIMENTO'].includes(filters.risk||'')?filters.risk:'';
 const selectedAlerts=risk?alerts.filter(item=>item.type===risk):alerts;
 return {observedDays:observed,snapshotDate:today,totals,insights,warnings,rows:filters.exportAll?selectedAlerts:selectedAlerts.slice(0,80),total:selectedAlerts.length,transfers:recommendedMoves};
}
