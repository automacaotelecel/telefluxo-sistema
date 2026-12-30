import {useEffect,useMemo,useState} from 'react';
import {AlertTriangle,BrainCircuit,Download,PackageX,RefreshCw,ShieldAlert,TrendingUp} from 'lucide-react';
import {timGet,count,storeName} from './timApi';
import './timEnhancements.css';
type Alert={level:'CRITICO'|'ATENCAO'|'OBSERVAR';type:string;store:string;area:string;code:string;product:string;category:string;quantity:number;sold:number;daily:number;coverageDays:number|null;ageDays:number|null;oldest:string|null;headline:string;explanation:string;action:string};
type Transfer={code:string;product:string;from:string;to:string;quantity:number;priority:string;sales30:number};
type Insights={observedDays:number;totals:{rupture:number;lowCoverage:number;excess:number;aged:number;withoutSales:number};insights:string[];warnings:string[];rows:Alert[];total:number;transfers:Transfer[]};
export default function TimStockInsights({query}:{query:string}){
 const [data,setData]=useState<Insights|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[exporting,setExporting]=useState(false),[riskFilter,setRiskFilter]=useState('RUPTURA');
 const p=useMemo(()=>{const params=new URLSearchParams(query);for(const key of ['kind','size','page','revision','detailsOnly'])params.delete(key);if(riskFilter!=='TODOS')params.set('risk',riskFilter);return params.toString();},[query,riskFilter]);
 useEffect(()=>{const ac=new AbortController();setLoading(true);setError('');setData(null);timGet<Insights>(`stock/insights?${p}`,ac.signal).then(v=>{if(!ac.signal.aborted)setData(v);}).catch(e=>{if(!ac.signal.aborted)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(!ac.signal.aborted)setLoading(false);});return()=>ac.abort();},[p]);
 const download=async()=>{setExporting(true);setError('');try{
  const report=await timGet<Insights>(`stock/insights?${p}&export=1`);
  if(report.rows.length!==report.total)throw new Error('O retorno da análise foi parcial: Excel não gerado.');
  const {downloadTimExcel,excelColumn}=await import('./timExcel');
  downloadTimExcel({filename:'TIM_Alertas_Estoque',title:'TELECEL | TIM — Diagnóstico de estoque',filters:{...Object.fromEntries(new URLSearchParams(p)),janela:`${report.observedDays} dias`,alertas:report.total},sheets:[{name:'Alertas de estoque',rows:report.rows,columns:[excelColumn('level','Severidade'),excelColumn('type','Diagnóstico'),excelColumn('store','Filial'),excelColumn('area','Área'),excelColumn('code','Código SKU'),excelColumn('product','Produto'),excelColumn('category','Categoria'),excelColumn('quantity','Estoque','number'),excelColumn('sold','Vendas período','number'),excelColumn('coverageDays','Cobertura (dias)','number'),excelColumn('ageDays','Idade máxima (dias)','number'),excelColumn('oldest','Entrada mais antiga'),excelColumn('headline','Alerta'),excelColumn('explanation','Evidência'),excelColumn('action','Próxima ação')]}]});
 }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setExporting(false);}};
 if(loading)return <section className="tf-tim-intel-loading"><RefreshCw size={16} className="tf-tim-spin"/> Calculando diagnóstico de estoque por giro e idade...</section>;
 if(error&&!data)return <div className="tf-tim-error"><AlertTriangle size={16}/>{error}</div>;
 if(!data)return null;
 const cards=[{key:'rupture',name:'Rupturas',value:data.totals.rupture,color:'danger',icon:PackageX},{key:'lowCoverage',name:'Cobertura curta',value:data.totals.lowCoverage,color:'warning',icon:ShieldAlert},{key:'aged',name:'Envelhecidos',value:data.totals.aged,color:'violet',icon:AlertTriangle},{key:'excess',name:'Excesso',value:data.totals.excess+data.totals.withoutSales,color:'success',icon:TrendingUp}];
 return <section className="tf-tim-panel tf-tim-intel-panel">
  <header className="tf-tim-panel-head"><div><span className="tf-tim-panel-eyebrow">ESTOQUE</span><h2><BrainCircuit size={20}/> Risco de ruptura</h2></div><button className="tf-tim-secondary" type="button" disabled={!data.total||exporting} onClick={download}><Download size={15}/>{exporting?'Exportando...':'Exportar alertas Excel'}</button></header>
  {!!error&&<p className="tf-tim-inline-error">{error}</p>}
  <div className="tf-tim-intel-riskbar">
     <label htmlFor="tim-risk-type">Tipo de risco</label>
     <select id="tim-risk-type" value={riskFilter} onChange={e=>setRiskFilter(e.target.value)}>
       <option value="TODOS">Todos os riscos</option>
       <option value="RUPTURA">Ruptura</option>
       <option value="COBERTURA">Cobertura curta</option>
       <option value="ENVELHECIMENTO">Tempo de estoque</option>
       <option value="SOBRA">Excesso de estoque</option>
       <option value="SEM_GIRO">Sem giro</option>
     </select><span>{count(data.total)} alerta(s) no filtro</span>
   </div>
   <div className="tf-tim-intel-metrics">{cards.map(c=><article className={'tf-tim-intel-metric '+c.color} key={c.key}><c.icon size={19}/><div><strong>{count(c.value)}</strong><small>{c.name}</small></div></article>)}</div>
  <div className="tf-tim-intel-list">
   {data.rows.map((item,i)=><article className={'tf-tim-intel-alert '+(item.level==='CRITICO'?'critical':'moderate')} key={`${item.store}-${item.code}-${i}`}>
    <div className="tf-tim-intel-alert-head"><span className="tf-tim-intel-priority">{item.level}</span><strong>{item.headline}</strong><small>{storeName(item.store)}</small></div>
    <b>{item.product}</b><div className="tf-tim-intel-tags"><span>SKU: {item.code}</span><span>Saldo: {count(item.quantity)}</span><span>Vendas: {count(item.sold)}</span>{item.ageDays!==null&&<span>{item.ageDays} dias em estoque</span>}{item.coverageDays!==null&&<span>Cobertura: {item.coverageDays} dias</span>}</div>

   </article>)}
   {!data.rows.length&&<p className="tf-tim-intel-ok">Nenhum alerta encontrado com estes filtros e a janela disponível.</p>}
   {data.total>data.rows.length&&<small>{data.rows.length} / {count(data.total)} alertas</small>}
  </div>
 </section>;
}
