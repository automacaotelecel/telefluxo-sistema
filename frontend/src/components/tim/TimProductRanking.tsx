import {useRef,useEffect,useMemo,useState} from 'react';
import {dateBR,timGet,money,count,monthEnd,storeName} from './timApi';
import type {Metadata} from './timApi';
import './timProductRanking.css';
type Product={code:string;name:string;category:string;brand:string;sold:number;revenue:number;stock:number;records:number};
type Result={rows:Product[];periods:string[];stockUpdatedAt:string|null};
type Item=Product&{coverage:number|null};
type Sort='name'|'code'|'category'|'brand'|'sold'|'revenue'|'stock'|'coverage';
export default function TimProductRanking({meta,month,refresh}:{meta:Metadata;month:string;refresh:number}){
 const [from,setFrom]=useState(month?`${month}-01`:''),[to,setTo]=useState(month?monthEnd(month):''),[store,setStore]=useState(''),[coordinator,setCoordinator]=useState(''),[category,setCategory]=useState(''),[brand,setBrand]=useState(''),[chip,setChip]=useState(false),[search,setSearch]=useState(''),[mode,setMode]=useState('all'),[sort,setSort]=useState<Sort>('sold'),[asc,setAsc]=useState(false),[page,setPage]=useState(1),[result,setResult]=useState<Result|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 const [selected,selectProduct]=useState<Item|null>(null);
 const query=new URLSearchParams({from,to,store,coordinator,category,brand,include_chip:String(chip)}).toString();
 useEffect(()=>{const ac=new AbortController();selectProduct(null);setResult(null);setError('');if(!from||!to||from>to){setLoading(false);return;}setLoading(true);timGet<Result>(`products/ranking?${query}`,ac.signal).then(r=>{if(!ac.signal.aborted)setResult(r);}).catch(e=>{if(!ac.signal.aborted)setError(String(e.message||e));}).finally(()=>{if(!ac.signal.aborted)setLoading(false);});return()=>ac.abort();},[query,refresh]);
 const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
 const complete=useMemo(()=>{if(!result||!from||!to||from>to)return false;const d=new Date(from.slice(0,7)+'-01T00:00:00Z');while(d.toISOString().slice(0,7)<=to.slice(0,7)){if(!result.periods.includes(d.toISOString().slice(0,7)))return false;d.setUTCMonth(d.getUTCMonth()+1);}return true;},[result,from,to]);
 const items=useMemo<Item[]>(()=> (result?.rows||[]).filter(r=>`${r.name} ${r.code}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())).map(r=>({...r,coverage:complete&&result?.stockUpdatedAt&&r.sold>0&&days>0?r.stock*days/r.sold:null})),[result,search,days,complete]);
 const ranked=useMemo(()=>[...items].filter(r=>mode==='all'||(mode==='zero'?r.records===0&&r.stock>0:mode==='positive'?r.sold>0:r.sold<=0&&r.records>0)).sort((a,b)=>{const x=a[sort],y=b[sort];if(x==null)return y==null?0:1;if(y==null)return -1;return (typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y),'pt-BR'))*(asc?1:-1)||a.code.localeCompare(b.code);}),[items,mode,sort,asc]);
 useEffect(()=>setPage(1),[query,search,mode,sort,asc]);
 const positive=items.filter(r=>r.sold>0).sort((a,b)=>b.sold-a.sold||a.code.localeCompare(b.code));
 const zero=items.filter(r=>r.records===0&&r.stock>0);
 const select=(label:string,value:string,set:(s:string)=>void,options:string[])=> <label className="tf-tim-field"><span>{label}</span><select value={value} onChange={e=>set(e.target.value)}><option value="">Todos</option>{options.map(v=><option key={v} value={v}>{label==='Filial'?storeName(v):v}</option>)}</select></label>;
 const cols:{key:Sort;label:string;type:'text'|'number'|'money'}[]=[{key:'code',label:'SKU',type:'text'},{key:'name',label:'Produto',type:'text'},{key:'category',label:'Categoria',type:'text'},{key:'brand',label:'Fabricante',type:'text'},{key:'sold',label:'Vendidos',type:'number'},{key:'revenue',label:'Faturamento',type:'money'},{key:'stock',label:'Estoque disponível',type:'number'},{key:'coverage',label:'Cobertura (dias)',type:'number'}];
 const exportExcel=async()=>{try{const {downloadTimExcel}=await import('./timExcel');downloadTimExcel({filename:'TIM_Ranking_Produtos',title:'TIM | Ranking de produtos',filters:{from,to,store,coordinator,category,brand,chip,search,mode},sheets:[{name:'Ranking',columns:cols,rows:ranked.map(r=>({...r,stock:result?.stockUpdatedAt?r.stock:null}))}]});}catch(e){setError(String(e));}};
 return <div className="tim-pr"><div className="tf-tim-filters"><div className="tim-pr-filters"><label className="tf-tim-field"><span>De</span><input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label className="tf-tim-field"><span>Até</span><input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>{select('Filial',store,setStore,meta.stores)}{select('Coordenador',coordinator,setCoordinator,meta.datasets.sales.options.coordinator||[])}{select('Categoria',category,setCategory,[...new Set([...(meta.datasets.sales.options.category||[]),...(meta.datasets.stock.options.category||[])])].sort())}{select('Fabricante',brand,setBrand,meta.datasets.stock.options.brand||[])}</div><div className="tf-tim-filter-bottom"><label className="tf-tim-search"><input placeholder="Buscar produto ou SKU" value={search} onChange={e=>setSearch(e.target.value)}/></label><label className="tf-tim-check"><input type="checkbox" checked={chip} onChange={e=>setChip(e.target.checked)}/>Considerar chip</label></div></div>
 {error&&<div role="alert" className="tf-tim-error">{error}</div>}{loading&&<div className="tf-tim-loading">Carregando ranking...</div>}{!loading&&!result&&!error&&<p>Selecione um período válido.</p>}{result&&<>{!complete&&<div role="status" className="tf-tim-notice">Período com meses sem dados de vendas.</div>}<div className="tim-pr-kpis">{[['Unidades vendidas',count(items.reduce((s,r)=>s+r.sold,0))],['Faturamento',money(items.reduce((s,r)=>s+r.revenue,0))],['Produtos com vendas',count(positive.length)],['Em estoque sem vendas',complete&&result.stockUpdatedAt?count(zero.length):'—']].map(([k,v])=><div className="tf-tim-panel tim-pr-kpi" key={k}><small>{k}</small><h2>{v}</h2></div>)}</div><div className="tim-pr-ranks">{[{title:'Mais vendidos',rows:positive.slice(0,10)},{title:'Menos vendidos',rows:[...positive].sort((a,b)=>a.sold-b.sold||a.code.localeCompare(b.code)).slice(0,10)}].map(g=><section className={`tf-tim-panel tim-pr-ranking ${g.title==='Menos vendidos'?'tim-pr-low':'tim-pr-high'}`} key={g.title}><header className="tim-pr-heading"><h2>{g.title}</h2><small>TOP 10 · UNIDADES</small></header>{g.rows.map((r,i)=><button type="button" className="tim-pr-rank" key={r.code} onClick={()=>selectProduct(r)} aria-haspopup="dialog" title="Ver vendas por filial"><span className="pr-line"><span className="tim-pr-product"><span className="tim-pr-position">{String(i+1).padStart(2,'0')}</span><span title={r.name}>{r.name}</span></span><b>{count(r.sold)} ›</b></span><span className="tim-pr-track"><i style={{width:`${100*r.sold/Math.max(1,...g.rows.map(x=>x.sold))}%`}}/></span></button>)}{!g.rows.length&&<p>Sem registros.</p>}</section>)}</div><section className="tf-tim-panel tim-pr-table"><div className="tim-pr-actions"><h2>Detalhamento por produto</h2><select aria-label="Grupo de produtos" value={mode} onChange={e=>setMode(e.target.value)}><option value="all">Todos</option><option value="positive">Com vendas líquidas positivas</option><option value="zero" disabled={!complete||!result.stockUpdatedAt}>Sem vendas</option><option value="returns">Saldo de vendas zero ou negativo</option></select><button className="tf-tim-secondary" onClick={exportExcel} disabled={!ranked.length}>Exportar Excel</button></div><div className="tim-pr-scroll"><table><thead><tr>{cols.map(c=><th key={c.key}><button onClick={()=>{setAsc(sort===c.key?!asc:c.type==='text');setSort(c.key);}}>{c.label}{sort===c.key?(asc?' ↑':' ↓'):''}</button></th>)}</tr></thead><tbody>{ranked.slice((page-1)*50,page*50).map(r=><tr key={r.code} onClick={()=>selectProduct(r)}>{cols.map(c=><td key={c.key}>{c.key==='name'?<button type="button" aria-haspopup="dialog" className="pr-name">{r.name} ›</button>:c.key==='stock'&&!result.stockUpdatedAt?'—':c.type==='money'?money(r[c.key]):c.type==='number'?count(r[c.key]):r[c.key]}</td>)}</tr>)}</tbody></table></div><div className="tf-tim-pages"><span>{count(ranked.length)} produtos · Página {page} de {Math.max(1,Math.ceil(ranked.length/50))}</span><button disabled={page<=1} onClick={()=>setPage(p=>p-1)}>Anterior</button><button disabled={page*50>=ranked.length} onClick={()=>setPage(p=>p+1)}>Próxima</button></div></section></>}
 {selected&&<BranchDialog product={selected} query={query} from={from} to={to} dismiss={()=>selectProduct(null)}/>}
 </div>;
}

type BranchSale={store:string;sold:number;revenue:number};
function BranchDialog({product,query,from,to,dismiss}:{
 product:Item;query:string;from:string;to:string;dismiss:()=>void
}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [rows,setRows]=useState<BranchSale[]|null>(null);
 const [failed,setFailed]=useState(false);
 const [attempt,retry]=useState(0);
 useEffect(()=>{
   const el=dialog.current;
   el?.showModal();
   return ()=>el?.close();
 },[]);
 useEffect(()=>{
   const ac=new AbortController();
   setFailed(false);
   const params=new URLSearchParams(query);
   params.set('sku',product.code);
   timGet<{stores:BranchSale[]}>(`products/ranking?${params}`,ac.signal)
    .then(data=>{
      if(!Array.isArray(data.stores))throw new Error('Resposta inválida');
      if(!ac.signal.aborted)setRows(data.stores);
    }).catch(()=>{if(!ac.signal.aborted)setFailed(true);});
   return ()=>ac.abort();
 },[query,product.code,attempt]);
 return <dialog className="pr-dialog" ref={dialog} aria-labelledby="pr-title"
   onCancel={dismiss} onClick={e=>{if(e.target===e.currentTarget)dismiss();}}>
   <article>
     <header>
       <button type="button" aria-label="Fechar" onClick={dismiss}>×</button>
       <small>VENDAS POR FILIAL</small>
       <h2 id="pr-title">{product.name}</h2>
       <p>SKU {product.code} · {dateBR(from)} a {dateBR(to)}</p>
     </header>
     {failed?<p role="alert">Erro ao consultar filiais. <button type="button" onClick={()=>retry(x=>x+1)}>Tentar novamente</button></p>
       :!rows?<p role="status">Consultando filiais…</p>
       :!rows.length?<p>Sem movimentação no período filtrado.</p>
       :<div className="pr-body">
          <div className="pr-store"><span>Filial</span><span>Qtd. líquida</span><span>Faturamento</span></div>
          {rows.map(r=><div className="pr-store" key={r.store}>
            <strong>{storeName(r.store||'Sem filial')}</strong><span>{count(r.sold)}</span><b>{money(r.revenue)}</b>
          </div>)}
          <div className="pr-store"><span>Total · {rows.length} {rows.length===1?'filial':'filiais'}</span>
            <span>{count(rows.reduce((t,r)=>t+r.sold,0))}</span><span>{money(rows.reduce((t,r)=>t+r.revenue,0))}</span>
          </div>
        </div>}
   </article>
 </dialog>;
}
