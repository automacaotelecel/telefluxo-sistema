import TimAnnualDetails from './TimAnnualDetails';
import { useEffect, useMemo, useState } from 'react';
import { Activity, CalendarDays, CircleAlert, Download, RefreshCw, ShoppingBag, TrendingUp, Wallet } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { timGet, money, shortMoney, storeName, label } from './timApi';

type Line={month:string;store:string;area:string;region:string;revenue:number;burst:number;total:number};
type Month={month:string;source:'historico'|'api';last_date:string};
export type AnnualYear={year:number;rows:Line[];months:Month[];summary:{revenue:number;burst:number;total:number}};
export type AnnualResult={current:AnnualYear;previous:AnnualYear};
type MetricName='revenue'|'burst'|'total';
const MONTHS=['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
const BR=(value:number)=>Number.isFinite(value)?value.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'—';
const aggregate=(rows:Line[],key:(r:Line)=>string)=>{
  const output=new Map<string,{name:string;revenue:number;burst:number;total:number}>();
  for(const row of rows){const name=key(row);const item=output.get(name)||{name,revenue:0,burst:0,total:0};item.revenue+=row.revenue;item.burst+=row.burst;item.total+=row.total;output.set(name,item);}
  return [...output.values()].sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name,'pt-BR'));
};
const safeYearDays=(y:number)=>Math.round((Date.UTC(y+1,0,1)-Date.UTC(y,0,1))/86400000);
export const projection=(year:AnnualYear,metric:MetricName):number|null=>{
  const periods=[...year.months].sort((a,b)=>a.month.localeCompare(b.month));
  if(!periods.length||periods.some((p,i)=>p.month!==`${year.year}-${String(i+1).padStart(2,'0')}`))return null;
  const last=periods[periods.length-1];
  if(!last||!/^\d{4}-\d\d-\d\d$/.test(last.last_date))return null;
  const elapsed=Math.floor((Date.parse(last.last_date+'T00:00:00Z')-Date.UTC(year.year,0,1))/86400000)+1;
  if(elapsed<=0)return null;
  const annual=year.rows.reduce((sum,row)=>sum+row[metric],0);
  return Math.round(annual*safeYearDays(year.year)/elapsed*100)/100;
};
function KPI({title,value,sub,icon:Icon}:{title:string;value:string;sub?:string;icon:any}){
  return <div className="tf-tim-annual-kpi"><div className="tf-tim-annual-kpi-head"><span>{title}</span><Icon size={20}/></div><strong>{value}</strong>{sub&&<small>{sub}</small>}</div>;
}
export default function TimAnnualCompact({year,previous,refresh}:{year:string;previous:string;refresh:number}){
  const [data,setData]=useState<AnnualResult|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
  const [tab,setTab]=useState<'overview'|'stores'|'heatmap'|'region'|'details'>('overview');
  const [area,setArea]=useState(''),[region,setRegion]=useState(''),[store,setStore]=useState('');
  const [metric,setMetric]=useState<MetricName>('revenue');
  const [detailMonth,setDetailMonth]=useState('');
  useEffect(()=>setDetailMonth(''),[year]);
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setError('');setData(null);
    const params=new URLSearchParams({year,previous});
    timGet<AnnualResult>(`annual/summary?${params}`,controller.signal).then(result=>setData(result))
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[year,previous,refresh]);
  const availableRows=[...(data?.current.rows||[]),...(data?.previous.rows||[])];
  const options=(field:'area'|'region'|'store')=>[...new Set(availableRows.map(x=>x[field]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'pt-BR'));
  const match=(r:Line)=>(!area||r.area===area)&&(!region||r.region===region)&&(!store||r.store===store);
  const current=data?.current.rows.filter(match)||[], prior=data?.previous.rows.filter(match)||[];
  const totals=(rows:Line[])=>rows.reduce((a,r)=>({revenue:a.revenue+r.revenue,burst:a.burst+r.burst,total:a.total+r.total}),{revenue:0,burst:0,total:0});
  const c=totals(current),p=totals(prior);
  const currentMonths=data?.current.months||[];
  const sources=new Map(currentMonths.map(m=>[m.month,m]));
  const monthRows=useMemo(()=>MONTHS.map((name,i)=>{
    const month=String(i+1).padStart(2,'0');
    const cur=current.filter(r=>r.month===`${year}-${month}`).reduce((sum,r)=>sum+r[metric],0);
    const prev=prior.filter(r=>r.month===`${previous}-${month}`).reduce((sum,r)=>sum+r[metric],0);
    return {name,month,current:sources.has(`${year}-${month}`)?cur:null,previous:data?.previous.months.some(m=>m.month===`${previous}-${month}`)?prev:null};
  }),[data,area,region,store,year,previous,metric]);
  const byStore=aggregate(current,r=>r.store),byPrev=new Map(aggregate(prior,r=>r.store).map(r=>[r.name,r]));
  const regions=aggregate(current,r=>r.area+' / '+r.region);
  const annualProjection=data?.current&&currentMonths.length&&year===String(new Date().getFullYear())&&current.length===data.current.rows.length?projection(data.current,'revenue'):null;
  const annualProjectionPlus=data?.current&&currentMonths.length&&year===String(new Date().getFullYear())&&current.length===data.current.rows.length?projection(data.current,'total'):null;
  const [exporting,setExporting]=useState(false),[exportError,setExportError]=useState('');
  const exportExcel=async()=>{setExporting(true);setExportError('');try{
    if(!current.length)throw new Error('Nenhuma venda anual para os filtros selecionados.');
    const {downloadTimExcel,excelColumn}=await import('./timExcel');
    const cols=[excelColumn('month','Competência'),excelColumn('store','Filial'),excelColumn('area','Área'),excelColumn('region','Regional'),excelColumn('revenue','Faturamento','money'),excelColumn('burst','Boost','money'),excelColumn('total','Vendas + Boost','money')];
    const summary=aggregate(current,r=>r.store).map(r=>({...r}));
    downloadTimExcel({filename:`TIM_Anual_${year}`,title:`TELECEL | TIM — Vendas anuais ${year}`,
      filters:{ano:year,comparativo:previous,area:area||'Todas',regional:region||'Todas',filial:store||'Todas'},
      sheets:[
        {name:`Vendas ${year}`,rows:current.map(r=>({...r})),columns:cols},
        ...(prior.length?[{name:`Comparativo ${previous}`,rows:prior.map(r=>({...r})),columns:cols}]:[]),
        {name:'Resumo por filial',rows:summary,columns:[excelColumn('name','Filial'),excelColumn('revenue','Vendas','money'),excelColumn('burst','Boost','money'),excelColumn('total','Vendas + Boost','money')]},
      ]});
  }catch(e){setExportError(e instanceof Error?e.message:String(e));}finally{setExporting(false);}};
  if(loading)return <div className="tf-tim-loading"><RefreshCw size={20} className="tf-tim-spin"/> Carregando resumo anual TIM...</div>;
  if(error)return <div className="tf-tim-error"><CircleAlert size={18}/>{error}</div>;
  if(!data||!data.current.months.length)return <div className="tf-tim-notice"><CircleAlert size={18}/> Ainda não há vendas anuais disponíveis. Importe o resumo histórico pelo novo Python.</div>;
  return <div className="tf-tim-annual-compact">
    <div className="tf-tim-annual-source"><CalendarDays size={17}/><strong>{year}</strong><span>{currentMonths.length} competências • {currentMonths.filter(x=>x.source==='historico').length} do histórico • {currentMonths.filter(x=>x.source==='api').length} pela API</span><button type="button" className="tf-tim-secondary" onClick={exportExcel} disabled={exporting}><Download size={15}/> {exporting?"Exportando...":"Exportar Excel"}</button></div>
    {exportError&&<p className="tf-tim-inline-error">{exportError}</p>}
    <div className="tf-tim-annual-filterbar">
      <label>Área<select value={area} onChange={e=>{setArea(e.target.value);setRegion('');setStore('');}}><option value="">Todas</option>{options('area').map(x=><option key={x} value={x}>{label(x)}</option>)}</select></label>
      <label>Regional<select value={region} onChange={e=>{setRegion(e.target.value);setStore('');}}><option value="">Todas</option>{options('region').filter(x=>!area||availableRows.some(r=>r.region===x&&r.area===area)).map(x=><option key={x} value={x}>{label(x)}</option>)}</select></label>
      <label>Filial<select value={store} onChange={e=>setStore(e.target.value)}><option value="">Todas</option>{options('store').filter(x=>availableRows.some(r=>r.store===x&&(!area||r.area===area)&&(!region||r.region===region))).map(x=><option key={x} value={x}>{storeName(x)}</option>)}</select></label>
      <button type="button" onClick={()=>{setArea('');setRegion('');setStore('');}} className="tf-tim-annual-reset">Limpar filtros</button>
    </div>
    <div className="tf-tim-annual-cards">
      <KPI title={`Faturamento ${year}`} value={money(c.revenue)} sub="Vendas gerenciais" icon={ShoppingBag}/>
      <KPI title="Boost anual" value={money(c.burst)} sub="Créditos da filial" icon={Wallet}/>
      <KPI title={`Vendas + Boost ${year}`} value={money(c.total)} sub="Total combinado" icon={TrendingUp}/>
      <KPI title={`Faturamento ${previous}`} value={data.previous.months.length?money(p.revenue):'—'} sub={data.previous.months.length?'Ano de comparação':'Sem histórico comparável'} icon={Activity}/>
    </div>
    {annualProjection!=null&&<div className="tf-tim-annual-trend"><TrendingUp size={19}/> Tendência anual: <b>{money(annualProjection)}</b><span>Tendência + Boost: <b>{money(annualProjectionPlus)}</b></span></div>}
    <div className="tf-tim-tabs" role="tablist">{[['overview','Evolução mensal'],['stores','Por filial'],['heatmap','Mapa de calor'],['region','Por região'],['details','Vendedores e produtos']] .map(([id,title])=><button type="button" role="tab" aria-selected={tab===id} className={tab===id?'active':''} key={id} onClick={()=>setTab(id as typeof tab)}>{title}</button>)}</div>
    {tab==='overview'&&<section className="tf-tim-annual-panel"><div className="tf-tim-annual-panel-title"><div><small>PERFORMANCE TIM</small><h3>Evolução de {year}</h3></div><label>Indicador<select value={metric} onChange={e=>setMetric(e.target.value as MetricName)}><option value="revenue">Faturamento</option><option value="burst">Boost</option><option value="total">Vendas + Boost</option></select></label></div><div className="tf-tim-annual-chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={monthRows} margin={{top:32,right:20,left:10,bottom:10}} onClick={(state:any)=>{const month=state?.activePayload?.[0]?.payload?.month;if(month){setDetailMonth(`${year}-${month}`);setTab('details');}}}><CartesianGrid vertical={false} stroke="#e7eaf1" strokeDasharray="3 5"/><XAxis dataKey="name" tick={{fontSize:12}}/><YAxis width={88} tickFormatter={x=>shortMoney(Number(x))} tick={{fontSize:11}}/><Tooltip formatter={(x:any)=>BR(Number(x))}/><Bar dataKey="previous" name={previous} fill="#b9c8e6" radius={[4,4,0,0]}/><Bar dataKey="current" name={year} fill="#002198" radius={[4,4,0,0]} cursor="pointer" onClick={(entry:any)=>{const month=entry?.month||entry?.payload?.month;if(month){setDetailMonth(`${year}-${month}`);setTab('details');}}}><LabelList dataKey="current" position="top" formatter={(value:any)=>value==null||Number(value)===0?"":shortMoney(Number(value))} className="tf-tim-bar-label"/></Bar></BarChart></ResponsiveContainer></div></section>}
    {tab==='stores'&&<section className="tf-tim-annual-panel"><div className="tf-tim-annual-panel-title"><div><small>REDE TIM</small><h3>Vendas por filial</h3></div><span>{byStore.length} filiais</span></div><div className="tf-tim-annual-scroll"><table className="tf-tim-annual-table"><thead><tr><th>Filial</th><th>Faturamento</th><th>Boost</th><th>Vendas + Boost</th><th>{previous}</th></tr></thead><tbody>{byStore.map(r=><tr key={r.name}><th>{storeName(r.name)}</th><td>{money(r.revenue)}</td><td>{money(r.burst)}</td><td><b>{money(r.total)}</b></td><td>{byPrev.has(r.name)?money(byPrev.get(r.name)?.revenue):'—'}</td></tr>)}<tr className="total"><th>TOTAL</th><td>{money(c.revenue)}</td><td>{money(c.burst)}</td><td>{money(c.total)}</td><td>{data.previous.months.length?money(p.revenue):'—'}</td></tr></tbody></table></div></section>}
    {tab==='heatmap'&&<section className="tf-tim-annual-panel"><div className="tf-tim-annual-panel-title"><div><small>VISÃO COMPARATIVA</small><h3>Faturamento por mês e filial</h3></div></div><div className="tf-tim-annual-scroll"><table className="tf-tim-annual-table heat"><thead><tr><th>Filial</th>{MONTHS.map(x=><th key={x}>{x}</th>)}<th>Total {year}</th></tr></thead><tbody>{byStore.map(r=><tr key={r.name}><th>{storeName(r.name)}</th>{MONTHS.map((_,i)=>{const m=`${year}-${String(i+1).padStart(2,'0')}`;const cell=current.filter(x=>x.store===r.name&&x.month===m).reduce((s,x)=>s+x.total,0);return <td key={m} className={cell>0?'positive':cell<0?'negative':''} title={sources.has(m)?money(cell):'Mês sem dados'}>{sources.has(m)?shortMoney(cell):'—'}</td>;})}<td><b>{money(r.total)}</b></td></tr>)}<tr className="total"><th>TOTAL</th>{MONTHS.map((_,i)=>{const m=`${year}-${String(i+1).padStart(2,'0')}`;const cell=current.filter(x=>x.month===m).reduce((s,x)=>s+x.total,0);return <td key={m}>{sources.has(m)?shortMoney(cell):'—'}</td>;})}<td>{money(c.total)}</td></tr></tbody></table></div></section>}
    {tab==='region'&&<section className="tf-tim-annual-panel"><div className="tf-tim-annual-panel-title"><div><small>VISÃO REGIONAL</small><h3>Faturamento por área e regional</h3></div></div><div className="tf-tim-annual-scroll"><table className="tf-tim-annual-table"><thead><tr><th>Área / Regional</th><th>Faturamento</th><th>Boost</th><th>Vendas + Boost</th><th>Participação</th></tr></thead><tbody>{regions.map(r=><tr key={r.name}><th>{label(r.name)}</th><td>{money(r.revenue)}</td><td>{money(r.burst)}</td><td><b>{money(r.total)}</b></td><td>{c.total?`${(r.total/c.total*100).toLocaleString('pt-BR',{maximumFractionDigits:1})}%`:'—'}</td></tr>)}</tbody></table></div></section>}

    {tab==='details'&&<TimAnnualDetails year={year} focusMonth={detailMonth||undefined} store={store} area={area} region={region} initialView={detailMonth?'products':'sellers'}/>}
  </div>;
}
