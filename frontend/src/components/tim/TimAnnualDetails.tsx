import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Download, PackageSearch, RefreshCw, Search, Users } from 'lucide-react';
import { timGet, dateBR, money, storeName, count, label } from './timApi';

type Row={date?:string;store?:string;seller?:string;area?:string;region?:string;category?:string;product?:string;product_code?:string;revenue?:number;quantity?:number;records?:number};
type Result={view:string;from:string;to:string;rows:Row[];total:number;revenue:number;page:number;size:number;missingMonths:string[]};
type Mode='sellers'|'products'|'categories'|'daily';
const endOfMonth=(month:string)=>new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10);
export default function TimAnnualDetails({year,focusMonth,focusDate,store='',area='',region='',initialView='sellers'}:{year:string;focusMonth?:string;focusDate?:string;store?:string;area?:string;region?:string;initialView?:Mode}){
 const start=focusDate|| (focusMonth?`${focusMonth}-01`:`${year}-01-01`), end=focusDate|| (focusMonth?endOfMonth(focusMonth):`${year}-12-31`);
 const [from,setFrom]=useState(start),[to,setTo]=useState(end),[seller,setSeller]=useState(''),[category,setCategory]=useState(''),[view,setView]=useState<Mode>(initialView),[page,setPage]=useState(1),[seq,setSeq]=useState(0);
 const [result,setResult]=useState<Result|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const [applied,setApplied]=useState({from:start,to:end,seller:'',category:''});
 useEffect(()=>{setFrom(start);setTo(end);setSeller('');setCategory('');setApplied({from:start,to:end,seller:'',category:''});setView(initialView);setPage(1);},[start,end,initialView]);
 const query=useMemo(()=>{const p=new URLSearchParams({view,from:applied.from,to:applied.to,page:String(page),size:'150'});if(store)p.set('store',store);if(area)p.set('area',area);if(region)p.set('region',region);if(view==='sellers'&&applied.seller)p.set('seller',applied.seller);if(applied.category)p.set('category',applied.category);return p.toString();},[view,applied,page,store,area,region]);
 useEffect(()=>{if(!applied.from||!applied.to||applied.from>applied.to||applied.from.slice(0,4)!==applied.to.slice(0,4))return;const ac=new AbortController();setLoading(true);setError('');setResult(null);
  timGet<Result>('annual/details?'+query,ac.signal).then(r=>{if(!ac.signal.aborted)setResult(r);}).catch(e=>{if(!ac.signal.aborted)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(!ac.signal.aborted)setLoading(false);});return()=>ac.abort();},[query,seq]);
 const [exporting,setExporting]=useState(false);
 const exportExcel=async()=>{setExporting(true);setError('');try{
   const all:Row[]=[];let currentPage=1,expected:number|null=null;
   do{
     const p=new URLSearchParams(query);p.set('page',String(currentPage));p.set('size','200');
     const data=await timGet<Result>('annual/details?'+p);
     if(data.missingMonths.length)throw new Error('Detalhamento incompleto: meses não importados ('+data.missingMonths.join(', ')+').');
     if(expected===null)expected=data.total;
     if(data.total!==expected)throw new Error('A quantidade de registros mudou durante a consulta. Refaça a exportação.');
     if(!data.rows.length&&all.length<expected)throw new Error('Paginação incompleta. Excel não gerado.');
     all.push(...data.rows);if(all.length>60000)throw new Error('Mais de 60 mil linhas. Refine os filtros.');currentPage++;
   }while(all.length<(expected||0));
   if(!all.length)throw new Error('Sem dados para exportar.');
   const {downloadTimExcel,excelColumn}=await import('./timExcel');
   const cols=view==='sellers'?[excelColumn('store','Filial'),excelColumn('seller','Vendedor'),excelColumn('area','Área'),excelColumn('region','Regional')]:view==='products'?[excelColumn('store','Filial'),excelColumn('product','Produto'),excelColumn('product_code','SKU'),excelColumn('category','Categoria')]:view==='categories'?[excelColumn('category','Categoria')]:[excelColumn('date','Dia')];
   downloadTimExcel({filename:`TIM_Detalhes_Anuais_${year}_${view}`,title:'TELECEL | TIM — Detalhamento anual',filters:{ano:year,visao:view,...Object.fromEntries(new URLSearchParams(query))},sheets:[{name:'Consulta filtrada',rows:all.map(row=>({...row})),columns:[...cols,excelColumn('quantity','Quantidade','number'),excelColumn('revenue','Faturamento','money')]}]});
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setExporting(false);}};
 const apply=()=>{setPage(1);setApplied({from,to,seller:seller.trim().toUpperCase(),category});setSeq(x=>x+1);};
 const selectView=(v:Mode)=>{setView(v);setPage(1);};
 return <section className="tf-tim-annual-panel tf-tim-drill-panel">
  <header className="tf-tim-panel-head"><div><span className="tf-tim-panel-eyebrow">CONSULTA ANALÍTICA</span><h2>Vendedores e produtos</h2><p>Histórico consolidado com consultas por período. Sem clientes, CPF ou vendas individuais.</p></div></header>
  <div className="tf-tim-drill-controls">
    <label className="tf-tim-field"><span>De</span><input type="date" value={from} onChange={e=>setFrom(e.target.value)} min={`${year}-01-01`} max={`${year}-12-31`}/></label>
    <label className="tf-tim-field"><span>Até</span><input type="date" value={to} onChange={e=>setTo(e.target.value)} min={`${year}-01-01`} max={`${year}-12-31`}/></label>
    {view==='sellers'&&<label className="tf-tim-field"><span>Vendedor (nome exato)</span><input placeholder="Nome do vendedor" value={seller} onChange={e=>setSeller(e.target.value)}/></label>}
    {view!=='daily'&&<label className="tf-tim-field"><span>Categoria</span><select value={category} onChange={e=>setCategory(e.target.value)}><option value="">Todas</option>{['APARELHO','ACESSORIO','ACESSORIOS TIM','CHIP','SERVICO','SEGURO','OUTRAS'].map(x=><option key={x} value={x}>{label(x)}</option>)}</select></label>}
    <button className="tf-tim-primary tf-tim-drill-submit" onClick={apply}><Search size={15}/> Consultar</button><button className="tf-tim-secondary" disabled={exporting||!result?.total} onClick={exportExcel}><Download size={15}/>{exporting?"Exportando...":"Exportar Excel"}</button>
  </div>
  <div className="tf-tim-tabs" role="tablist">{([['sellers','Vendedores'],['products','Produtos'],['categories','Categorias'],['daily','Dias']] as [Mode,string][]).map(([id,name])=><button role="tab" aria-selected={view===id} type="button" className={view===id?'active':''} key={id} onClick={()=>selectView(id)}>{id==='sellers'?<Users size={13}/>:id==='products'?<PackageSearch size={13}/>:<CalendarDays size={13}/>} {name}</button>)}</div>
  {applied.from>applied.to||applied.from.slice(0,4)!==applied.to.slice(0,4)?<div className="tf-tim-notice">Escolha datas válidas dentro do mesmo ano.</div>:null}
  {loading?<div className="tf-tim-loading"><RefreshCw className="tf-tim-spin" size={17}/> Consultando agregados...</div>:error?<div className="tf-tim-error">{error}</div>:result&&<>
   {result.missingMonths.length>0&&<div className="tf-tim-notice">Detalhamento ainda não importado para: {result.missingMonths.join(', ')}. Os meses fechados sem detalhamento não entram nesta consulta; execute o Python complementar.</div>}
   <div className="tf-tim-drill-total"><span>{result.total.toLocaleString('pt-BR')} agrupamentos</span><strong>{money(result.revenue)}</strong><small>{dateBR(result.from)} até {dateBR(result.to)}</small></div>
   <div className="tf-tim-table-wrap" style={{maxHeight:630}}><table className="tf-tim-table"><thead><tr>
    {view==='sellers'?<><th>Filial</th><th>Vendedor</th><th>Área / regional</th></>:view==='products'?<><th>Filial</th><th>Produto</th><th>Categoria</th><th>Código</th></>:view==='categories'?<th>Categoria</th>:<th>Dia</th>}
    <th className="numeric">Quantidade</th><th className="numeric">Faturamento</th></tr></thead><tbody>
    {result.rows.map((r,i)=><tr key={i}>{view==='sellers'?<><td>{storeName(r.store)}</td><td><b>{r.seller}</b></td><td>{r.area} / {r.region}</td></>:view==='products'?<><td>{storeName(r.store)}</td><td><b>{r.product}</b></td><td>{label(r.category)}</td><td>{r.product_code}</td></>:view==='categories'?<td>{label(r.category)}</td>:<td>{dateBR(r.date)}</td>}
      <td className="numeric">{count(r.quantity)}</td><td className="numeric"><strong>{money(r.revenue)}</strong></td></tr>)}
    {!result.rows.length&&<tr><td colSpan={view==='products'?6:view==='sellers'?5:3} className="tf-tim-empty-cell">Sem registros para este filtro.</td></tr>}
   </tbody></table></div>
   {result.total>result.size&&<div className="tf-tim-drill-pagination"><button className="tf-tim-secondary" disabled={page<=1} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={15}/>Anterior</button><span>Página {page} de {Math.ceil(result.total/result.size)}</span><button className="tf-tim-secondary" disabled={page*result.size>=result.total} onClick={()=>setPage(p=>p+1)}>Próxima<ChevronRight size={15}/></button></div>}
  </>}
 </section>;
}
