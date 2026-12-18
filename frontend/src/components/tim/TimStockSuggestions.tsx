import {useEffect,useMemo,useState} from 'react';
import {AlertTriangle, Download, Package, RefreshCw, Truck} from 'lucide-react';
import {timGet, count,storeName,label} from './timApi';
type Suggestion={type:string;code:string;product:string;category:string;from:string;to:string;quantity:number;originStock:number;originAfter:number;reserve:number;destinationStock:number;destinationAfter:number;sales30:number;priority:string;area:string;note:string};
type Response={mode:'remanejamento'|'malote';days:number;from:string;cutoff:string;stockUpdatedAt?:string|null;rows:Suggestion[];total:number;warnings:string[]};
export default function TimStockSuggestions({store='',includeChip=true}:{store?:string;includeChip?:boolean}){
 const [mode,setMode]=useState<'remanejamento'|'malote'>('remanejamento'),[days,setDays]=useState('30'),[data,setData]=useState<Response|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[exporting,setExporting]=useState(false);
 const query=useMemo(()=>{const p=new URLSearchParams({mode,days});if(store)p.set('store',store);if(!includeChip)p.set('include_chip','false');return p.toString();},[mode,days,store,includeChip]);
 useEffect(()=>{const ac=new AbortController();setLoading(true);setError('');timGet<Response>('stock/recommendations?'+query,ac.signal).then(x=>{if(!ac.signal.aborted)setData(x)}).catch(e=>{if(!ac.signal.aborted)setError(e instanceof Error?e.message:String(e))}).finally(()=>{if(!ac.signal.aborted)setLoading(false)});return()=>ac.abort();},[query]);
 const download=async()=>{setExporting(true);setError('');try{
   const full=await timGet<Response>('stock/recommendations?'+query+'&export=1');
   if(full.rows.length!==full.total)throw new Error(`A consulta trouxe ${full.rows.length} de ${full.total} sugestões. Excel bloqueado para evitar dados incompletos.`);
   if(!full.rows.length)throw new Error('Nenhuma sugestão para os filtros selecionados.');
   const {downloadTimExcel,excelColumn}=await import('./timExcel');
   downloadTimExcel({filename:`TIM_${mode}_${days}dias`,title:`TELECEL | TIM — ${mode==='malote'?'Malote do CD':'Remanejamento entre filiais'}`,
     filters:{filial:store||'Todas',considerar_chip:includeChip?'Sim':'Não',vendas_observadas:`${days} dias`,inicio:full.from,fim:full.cutoff,sugestoes:full.total},
     sheets:[{name:mode==='malote'?'Malote recomendado':'Remanejamento',rows:full.rows,columns:[excelColumn('priority','Prioridade'),excelColumn('code','Código SKU'),excelColumn('product','Produto'),excelColumn('model','Modelo'),excelColumn('category','Categoria real'),excelColumn('area','Área'),excelColumn('from','Origem'),excelColumn('to','Destino'),excelColumn('quantity','Quantidade enviar','number'),excelColumn('originStock','Estoque origem','number'),excelColumn('originAfter','Origem após','number'),excelColumn('destinationStock','Estoque destino','number'),excelColumn('destinationAfter','Destino após','number'),excelColumn('reserve','Reserva mínima','number'),excelColumn('sales30','Vendas observadas','number'),excelColumn('note','Observação')]}]});
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setExporting(false);}};
 return <section className="tf-tim-panel tf-tim-stock-suggestions">
  <header className="tf-tim-panel-head"><div><span className="tf-tim-panel-eyebrow">ESTOQUE INTELIGENTE</span><h2>Remanejamento e malote</h2><p>Sugestões calculadas sem executar movimentações de estoque.</p></div><button className="tf-tim-secondary" disabled={loading||exporting||!data?.total} onClick={download}><Download size={15}/>{exporting?'Exportando...':'Exportar Excel completo'}</button></header>
  <div className="tf-tim-drill-controls">
   <label className="tf-tim-field"><span>Operação</span><select value={mode} onChange={e=>setMode(e.target.value as 'remanejamento'|'malote')}><option value="remanejamento">Remanejamento entre filiais</option><option value="malote">Malote do CD para filiais</option></select></label>
   <label className="tf-tim-field"><span>Vendas observadas</span><select value={days} onChange={e=>setDays(e.target.value)}><option value="14">Últimos 14 dias</option><option value="30">Últimos 30 dias</option><option value="60">Últimos 60 dias</option></select></label>
  </div>
  <div className="tf-tim-notice"><AlertTriangle size={15}/> Confirme fisicamente a disponibilidade, o código do SKU e as condições logísticas antes de aprovar qualquer transferência. As sugestões não reservam nem baixam estoque.</div>
  {loading?<div className="tf-tim-loading"><RefreshCw className="tf-tim-spin" size={17}/> Calculando oportunidades...</div>:error?<div className="tf-tim-error">{error}</div>:data&&<>
   {data.warnings.map((w,i)=><div className="tf-tim-notice" key={i}><AlertTriangle size={14}/>{w}</div>)}
   <div className="tf-tim-drill-total"><span>{data.total} sugestões</span><strong>{count(data.rows.reduce((a,r)=>a+r.quantity,0))} unidades exibidas</strong><small>Vendas-base: {data.from||'—'} a {data.cutoff||'—'}</small></div>
   <div className="tf-tim-table-wrap" style={{maxHeight:670}}><table className="tf-tim-table"><thead><tr><th>Prioridade</th><th>SKU / produto</th><th>Origem</th><th>Destino</th><th className="numeric">Enviar</th><th className="numeric">Origem após</th><th className="numeric">Destino após</th><th className="numeric">Reserva</th></tr></thead><tbody>
    {data.rows.map((r,i)=><tr key={`${r.code}-${r.from}-${r.to}-${i}`}><td><b>{r.priority}</b></td><td><strong>{r.product}</strong><br/><small>{r.code} · {label(r.category)}</small></td><td>{storeName(r.from)}</td><td>{storeName(r.to)}</td><td className="numeric"><b>{count(r.quantity)}</b></td><td className="numeric">{count(r.originAfter)}</td><td className="numeric">{count(r.destinationAfter)}</td><td className="numeric">{count(r.reserve)}</td></tr>)}
    {!data.rows.length&&<tr><td className="tf-tim-empty-cell" colSpan={8}><Package size={15}/> Nenhuma movimentação sugerida com os critérios seguros atuais.</td></tr>}
   </tbody></table></div>
   {data.total>200&&<div className="tf-tim-notice"><Truck size={14}/> Exibindo as 200 mais prioritárias na tela. O Excel exporta todas as sugestões deste filtro.</div>}
  </>}
 </section>;
}
