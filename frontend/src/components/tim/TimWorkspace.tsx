import {figure,forecast,serviceFigures,useServiceValues,type Figure} from './timHomeFigures';
import TimProductRanking from './TimProductRanking';
import TimSellers from './TimSellers';
import TimUserAdmin from './TimUserAdmin';
import PushNotificationSettings from '../PushNotificationSettings';
import TimAnnualDetails from './TimAnnualDetails';
import TimStockSuggestions from './TimStockSuggestions';
import TimStockInsights from './TimStockInsights';
import TimStockBreakdown from './TimStockBreakdown';
import NovemberComparison from '../NovemberComparison';
import TimAnnualCompact from './TimAnnualCompact';
import type { AnnualResult } from './TimAnnualCompact';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Activity, ArrowLeft, BarChart3, Building2, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Download, LayoutDashboard, LogOut, Menu, MapPin, Package, RefreshCw, Search, ShoppingBag, Signal, SlidersHorizontal, Smartphone, TrendingUp, Users, X, Truck, BrainCircuit, PackageX } from 'lucide-react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis, PieChart, Pie } from 'recharts';
import { canReturnToMain, timGet, money, count, n, pct, shortMoney, monthName, monthEnd, dateBR, storeName, label, exportRows } from './timApi';
import type { Kind, View, Metadata, Report, Group, Metric, Row, Period } from './timApi';
import './tim.css';
import './timEnhancements.css';
import './timRegional.css';

const COLORS=['#002198','#EB0028','#16A3D8','#0D947B','#7953D2','#E8A521','#4368E4','#64748B'];
const MENU=[{id:'home',name:'Painel executivo',icon:LayoutDashboard},{id:'sales',name:'Vendas mensais',icon:ShoppingBag},{id:'sellers',name:'Lojas e vendedores',icon:Building2},{id:'annual',name:'Vendas anuais',icon:CalendarDays},{id:'services',name:'Serviços',icon:Signal},{id:'stock',name:'Estoque',icon:Package},{id:'moves',name:'Malote e Remanejamento',icon:Truck},{id:'smart',name:'Estoque inteligente',icon:BrainCircuit},{id:'risk',name:'Risco de Ruptura',icon:PackageX},{id:'users',name:'Equipe TIM',icon:Users}] as const;
const TITLES:Record<View,string>={ranking:'Ranking de produtos',sellers:'Lojas e vendedores',home:'Painel executivo',sales:'Vendas mensais',annual:'Vendas anuais',services:'Serviços',stock:'Estoque',moves:'Malote e Remanejamento',smart:'Estoque inteligente',risk:'Risco de Ruptura',users:'Equipe TIM'};
const mainMetric:Record<Kind,string>={sales:'revenue',services:'records',stock:'quantity'};
const fmt=(kind:Kind,v:unknown)=>kind==='sales'?money(v):count(v);
const monthLabels=['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
const primary= (kind:Kind)=>mainMetric[kind];
const baseFilter={store:'',area:'',category:'',seller:'',coordinator:'',status:'',brand:'',stockAge:'',search:'',liquid:false,available:false,includeChip:true};
type Filters=typeof baseFilter;
const isAbort=(e:unknown)=>e instanceof DOMException&&e.name==='AbortError';
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);

function buildQuery(kind:Kind,filters:Filters,from:string,to:string,page=1){
  const q=new URLSearchParams({kind,page:String(page),size:'40'});
  if(kind!=='stock'){if(from)q.set('from',from);if(to)q.set('to',to);}
  const allowed=kind==='stock'?['store','area','category','brand','stockAge','search','available']:kind==='sales'?['store','area','category','seller','coordinator','search','liquid']:['store','area','category','seller','status','search','liquid'];
  for(const key of allowed){const value=filters[key as keyof Filters];if(value)q.set(key==='stockAge'?'stock_age':key,String(value));}
  if(kind==='stock'&&!filters.includeChip)q.set('include_chip','false');
  return q.toString();
}
function useReport(kind:Kind,query:string,enabled:boolean,refresh:number){
  const [data,setData]=useState<Report|null>(null),[settled,setSettled]=useState(''),[error,setError]=useState('');
  const requestKey=`${kind}:${query}:${refresh}`;
  useEffect(()=>{if(!enabled)return;const ac=new AbortController();setError('');
    timGet<Report>(`report?${query}`,ac.signal).then(r=>{if(!ac.signal.aborted)setData(r);}).catch(e=>{if(!ac.signal.aborted&&!isAbort(e))setError(errorText(e));}).finally(()=>{if(!ac.signal.aborted)setSettled(requestKey);});return()=>ac.abort();},[kind,query,enabled,refresh,requestKey]);
  return {data:enabled&&settled===requestKey&&!error?data:null,loading:enabled&&settled!==requestKey,error:enabled&&settled===requestKey?error:''};
}
function Panel({title,sub,children,action,className='',eyebrow}:{title:string;sub?:string;children:ReactNode;action?:ReactNode;className?:string;eyebrow?:string}){
  return <section className={`tf-tim-panel ${className}`}><header className="tf-tim-panel-head"><div>{eyebrow&&<span className="tf-tim-panel-eyebrow">{eyebrow}</span>}<h2>{title}</h2>{sub&&<p>{sub}</p>}</div>{action}</header>{children}</section>;
}
function KPI({title,value,sub,icon:Icon=Activity,tone='blue'}:{title:string;value:string;sub?:string;icon?:typeof Activity;tone?:string}){return <div className={`tf-tim-kpi tone-${tone}`}><div className="tf-tim-kpi-top"><span>{title}</span><i><Icon size={18}/></i></div><strong>{value}</strong>{sub&&<small>{sub}</small>}</div>;}
function Empty({text='Nenhum registro encontrado para os filtros.'}:{text?:string}){return <div className="tf-tim-empty"><Package size={27}/><strong>{text}</strong></div>;}
function ErrorBox({text,retry}:{text:string;retry:()=>void}){return <div className="tf-tim-error"><CircleAlert size={19}/><div><strong>Não foi possível carregar os dados</strong><p>{text}</p></div><button className="tf-tim-secondary" onClick={retry}>Tentar novamente</button></div>;}
function Loading(){return <div className="tf-tim-loading"><RefreshCw className="tf-tim-spin" size={20}/> Consultando base TIM...</div>;}
function Select({title,value,options,onChange,all='Todos'}:{title:string;value:string;options:string[];onChange:(v:string)=>void;all?:string}){return <label className="tf-tim-field"><span>{title}</span><select value={value} onChange={e=>onChange(e.target.value)}><option value="">{all}</option>{options.map(x=><option key={x} value={x}>{title==='Filial'?storeName(x):label(x)}</option>)}</select></label>;}
function FiltersBar({kind,meta,filters,onChange,showDate,month,setMonth,custom,setCustom,from,setFrom,to,setTo,annual=false,year,setYear,yearA,setYearA}:{kind:Kind;meta:Metadata;filters:Filters;onChange:(f:Filters)=>void;showDate:boolean;month:string;setMonth:(v:string)=>void;custom:boolean;setCustom:(v:boolean)=>void;from:string;setFrom:(v:string)=>void;to:string;setTo:(v:string)=>void;annual?:boolean;year:string;setYear:(v:string)=>void;yearA:string;setYearA:(v:string)=>void}){
 const d=meta.datasets[kind],opts=d.options;
 const change=(key:keyof Filters,val:string|boolean)=>onChange({...filters,[key]:val});
 const years=Array.from(new Set([year,yearA,...d.periods.map(x=>x.month.slice(0,4))])).filter(Boolean).sort().reverse();
 if(annual)return <div className="tf-tim-filters"><div className="tf-tim-filter-main">
   <label className="tf-tim-field"><span>Ano</span><select value={year} onChange={e=>setYear(e.target.value)}>{years.map(y=><option key={y}>{y}</option>)}</select></label>
   <label className="tf-tim-field"><span>Ano de comparação</span><select value={yearA} onChange={e=>setYearA(e.target.value)}>{Array.from(new Set([...years,String(Number(year)-1)])).sort().reverse().map(y=><option key={y}>{y}</option>)}</select></label>
 </div></div>;
 return <div className="tf-tim-filters">
   <div className="tf-tim-filter-main">
     {showDate&&<><label className="tf-tim-field"><span>Competência</span><select value={custom?'custom':month} onChange={e=>{if(e.target.value==='custom')setCustom(true);else{setCustom(false);setMonth(e.target.value);}}}>{Array.from(new Set([month,...d.periods.map(p=>p.month)])).filter(Boolean).map(m=><option key={m} value={m}>{monthName(m)}</option>)}<option value="custom">Personalizado</option></select></label>{custom&&<><label className="tf-tim-field"><span>De</span><input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label className="tf-tim-field"><span>Até</span><input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></>}</>}
     <Select title="Filial" value={filters.store} options={d.stores} onChange={v=>change('store',v)} all="Todas as filiais"/>
     <Select title="Área" value={filters.area} options={opts.area||[]} onChange={v=>change('area',v)}/>
     <Select title="Categoria" value={filters.category} options={opts.category||[]} onChange={v=>change('category',v)}/>
     {kind==='sales'&&<Select title="Coordenador" value={filters.coordinator} options={opts.coordinator||[]} onChange={v=>change('coordinator',v)}/>} 
     {kind==='services'&&<Select title="Status ativação" value={filters.status} options={opts.status||[]} onChange={v=>change('status',v)}/>} 
     {kind==='stock'&&<><Select title="Fabricante" value={filters.brand} options={opts.brand||[]} onChange={v=>change('brand',v)}/><label className="tf-tim-field"><span>Tempo em estoque</span><select value={filters.stockAge} onChange={e=>change('stockAge',e.target.value)}><option value="">Todos</option><option value="lte90">Até 90 dias</option><option value="91to120">Até 120 dias</option><option value="121to360">Até 360 dias</option><option value="gt360">Acima de 360 dias</option></select></label></>}
     {kind!=='stock'&&<Select title="Vendedor (vendas e serviços)" value={filters.seller} options={opts.seller||[]} onChange={v=>change('seller',v)}/>} 
   </div>
   <div className="tf-tim-filter-bottom"><label className="tf-tim-search"><Search size={16}/><input value={filters.search} onChange={e=>change('search',e.target.value)} placeholder={kind==='stock'?'Buscar produto, código, filial...':'Buscar vendedor, produto, filial...'}/></label><label className="tf-tim-check"><input type="checkbox" checked={kind==='stock'?filters.available:filters.liquid} onChange={e=>change(kind==='stock'?'available':'liquid',e.target.checked)}/>{kind==='stock'?'Somente novos disponíveis':'Somente lojas líquidas (OK)'}</label>{kind==='stock'&&<label className="tf-tim-chip-switch"><span>Considerar chip</span><input type="checkbox" role="switch" checked={filters.includeChip} onChange={e=>change('includeChip',e.target.checked)}/><i aria-hidden="true"/></label>}<button className="tf-tim-link" onClick={()=>onChange({...baseFilter})}>Limpar filtros</button></div>
 </div>;
}
function Coverage({periods,from,to}:{periods:Period[];from:string;to:string}){
 const matched=periods.filter(p=>p.last>=from&&p.first<=to);if(!matched.length)return <div className="tf-tim-notice"><CircleAlert size={15}/> Sem histórico no período.</div>;
 const first=matched.reduce((a,b)=>a.first<b.first?a:b).first,last=matched.reduce((a,b)=>a.last>b.last?a:b).last;
 return <div className="tf-tim-coverage"><span><i/> Base disponível: <b>{dateBR(first)} a {dateBR(last)}</b></span></div>;
}
function SalesKPIs({r,trend}:{r:Report;trend:number|null}){
 const m=r.summary;
 const activeSellers=new Set((r.groups.sellers||[]).map(x=>`${x.store||''}|${x.name}`)).size;
 return <div className="tf-tim-kpis">
 <div className="tf-tim-kpi"><div className="tf-tim-kpi-top"><span>Faturamento gerencial</span><i><ShoppingBag size={18}/></i></div><strong>{money(m.revenue)}</strong></div>
 <KPI title="Líquido classificado" value={money(m.liquid_total)} icon={Activity}/><KPI title="Aparelhos vendidos" value={count(m.devices)} sub={`${count(m.accessories)} acessórios · ${count(m.films)} películas`} icon={Smartphone}/><KPI title="Vendedores ativos" value={count(activeSellers)} sub={`Ticket bruto: ${n(m.orders)>0?money(n(m.gross_sales)/n(m.orders)):'—'}`} icon={Users}/>
 <div className="tf-tim-kpi"><div className="tf-tim-kpi-top"><span>Tendência do mês</span><i><TrendingUp size={18}/></i></div><strong>{money(trend)}</strong></div>
 </div>;
}
function ServiceKPIs({r}:{r:Report}){const m=r.summary;return <div className="tf-tim-kpis tim-sales-kpis"><KPI title="Registros de serviço" value={count(m.records)} sub={`${count(m.stores)} filiais`} icon={Signal}/><KPI title="Liberados p/ pagamento" value={count(m.released)} sub={`${n(m.records)?pct(n(m.released)/n(m.records)*100):'—'} dos registros`} icon={Activity} tone="green"/><KPI title="Pendentes documentação" value={count(m.pending_docs)}  icon={CircleAlert} tone="amber"/><KPI title="Valor franquia informado" value={money(m.franchise)} sub={`${count(m.franchise_known)} de ${count(m.records)} preenchidos`} icon={TrendingUp}/><KPI title="Comissão informada" value={money(m.commission)} sub={`${count(m.commission_known)} de ${count(m.records)} preenchidos`} icon={ShoppingBag}/></div>;}
function TimExcelButton({kind,query,enabled=true}:{kind:Kind;query:string;enabled?:boolean}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const run=async()=>{setBusy(true);setError('');try{await exportRows(kind,query,kind==='sales'?'Vendas filtradas':kind==='services'?'Serviços filtrados':'Estoque filtrado');}catch(e){setError(errorText(e));}finally{setBusy(false);}};
 return <div className="tf-tim-export-action"><button className="tf-tim-secondary" type="button" disabled={!enabled||busy} onClick={run}><Download size={15}/>{busy?'Preparando Excel...':'Exportar Excel filtrado'}</button>{error&&<small className="tf-tim-inline-error">{error}</small>}</div>;
}
function StockKPIs({r}:{r:Report}){
 const m=r.summary;
 return <div className="tf-tim-stock-kpis">
  <KPI title="Saldo total" value={count(m.quantity)} sub={`${count(m.skus)} códigos de produto`} icon={Package}/>
  <div className="tf-tim-stock-financial"><div className="tf-tim-stock-financial-head"><span>VALORES DO ESTOQUE</span><TrendingUp size={17}/></div><div className="tf-tim-stock-financial-values"><div><small>Valor em custo</small><strong>{money(m.cost_total)}</strong></div><div><small>Valor potencial de venda</small><strong>{money(m.sale_value)}</strong></div></div></div>
 </div>;
}
function ChartPanel({kind,rows,title,sub,wide=false,onDayClick}:{kind:Kind;rows:Group[];title:string;sub?:string;wide?:boolean;onDayClick?:(date:string)=>void}){
  const metric=primary(kind), id=useId().replace(/:/g,''), color=kind==='sales'?'#003BD4':'#0D947B';
  const data=rows.map(r=>({...r,display:r.name.length===10?dateBR(r.name).slice(0,5):r.name.length===7?monthName(r.name):r.name}));
  const total=rows.reduce((sum,row)=>sum+n(row[metric]),0);
  return <Panel title={title} sub={sub} eyebrow={kind==='sales'?'PERFORMANCE COMERCIAL':'ATIVAÇÕES'} className={wide?'tf-tim-wide-chart':''} action={<div className="tf-tim-chart-total"><small>TOTAL</small><b>{fmt(kind,total)}</b></div>}>
    {!data.length?<Empty/>:<div className={`tf-tim-chart ${wide?'big':''}`}><ResponsiveContainer width="100%" height="100%"><AreaChart data={data} margin={{top:18,right:20,left:6,bottom:8}} onClick={(state:any)=>{const date=state?.activePayload?.[0]?.payload?.name;if(onDayClick&&typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date))onDayClick(date);}}>
      <defs><linearGradient id={`tim-grad-${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={.22}/><stop offset="100%" stopColor={color} stopOpacity={.015}/></linearGradient></defs>
      <CartesianGrid stroke="#DFE5EF" strokeDasharray="4 5" vertical={false}/><XAxis dataKey="display" tick={{fontSize:11,fill:'#64748b'}} axisLine={false} tickLine={false} minTickGap={16}/><YAxis width={76} tickFormatter={v=>kind==='sales'?shortMoney(n(v)):count(v)} tick={{fontSize:11,fill:'#64748b'}} axisLine={false} tickLine={false}/>
      <Tooltip formatter={(v:any)=>[fmt(kind,v),kind==='sales'?'Faturamento':'Registros']} contentStyle={{borderRadius:12,border:'1px solid #dfe5ef',boxShadow:'0 8px 26px #14234716'}}/>
      <Area type="monotone" dataKey={metric} stroke={color} strokeWidth={2.6} fill={`url(#tim-grad-${id})`} connectNulls={false} activeDot={{r:5,stroke:'white',strokeWidth:2}}/>
    </AreaChart></ResponsiveContainer></div>}
  </Panel>;
}
function Ranking({kind,rows,title,sub,limit=8,scrollHeight=520,onSelect}:{kind:Kind;rows:Group[];title:string;sub?:string;limit?:number;scrollHeight?:number;onSelect?:(name:string)=>void}){
 const metric=primary(kind), ordered=[...rows].sort((a,b)=>n(b[metric])-n(a[metric])||String(a.store||a.name).localeCompare(String(b.store||b.name),'pt-BR')||a.name.localeCompare(b.name,'pt-BR')).slice(0,limit), max=Math.max(1,...ordered.map(r=>Math.abs(n(r[metric]))));
 const scrollable=limit===Infinity && ordered.length>10;
 return <Panel title={title} sub={sub} eyebrow="RANKING" className="tf-tim-ranked-panel">{!ordered.length?<Empty/>:<div className={`tf-tim-horizontal-rank${scrollable?' scrollable':''}`} style={scrollable?{maxHeight:scrollHeight}:undefined} role="list" aria-label={title}>{ordered.map((r,i)=><div className={`tf-tim-horizontal-row${onSelect?' tf-tim-clickable-row':''}`} role={onSelect?'button':'listitem'} tabIndex={onSelect?0:undefined} aria-label={onSelect?`Ver produtos de ${r.name}`:undefined} onClick={onSelect?()=>onSelect(r.name):undefined} onKeyDown={onSelect?e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect(r.name);}}:undefined} key={`${r.name}-${r.store||''}-${i}`}><div className="tf-tim-horizontal-name"><span>{String(i+1).padStart(2,'0')}</span><b title={r.name}>{storeName(label(r.name))}{r.store&&<small>{storeName(r.store)}</small>}</b></div><div className="tf-tim-horizontal-plot"><i style={{width:`${Math.abs(n(r[metric]))/max*100}%`,background:n(r[metric])<0?'#EB0028':onSelect&&title.toLowerCase().includes('depósito')?({'Disponível':'#009C83','Devolvidos e defeito':'#DC355A','Mesa degustação':'#8E5AC9','Trade-in outlet':'#F0A536','Em trânsito':'#2788C7','Indisponível':'#718096'} as Record<string,string>)[r.name]||'#002198':i<3?'#003BD4':'#94A3B8'}}/></div><strong>{fmt(kind,r[metric])}{kind==='services'&&<small style={{display:'block',fontSize:10,color:'#506683'}} title="Comissão">{money(r.commission)}</small>}</strong></div>)}</div>}</Panel>;
}
function Mix({kind,rows,title,share=false}:{kind:Kind;rows:Group[];title:string;share?:boolean}){
  const metric=primary(kind), visible=rows.filter(r=>n(r[metric])>0).sort((a,b)=>n(b[metric])-n(a[metric])),data=visible.length>8?[...visible.slice(0,7),{name:'Outros',[metric]:visible.slice(7).reduce((a,b)=>a+n(b[metric]),0)}]:visible;
  const total=data.reduce((a,b)=>a+n(b[metric]),0), negative=rows.some(r=>n(r[metric])<0);
  return <Panel title={title} eyebrow="COMPOSIÇÃO" sub={negative?'Participação dos valores positivos':undefined}>{!data.length?<Empty/>:<div className="tf-tim-mix">
    <div className="tf-tim-donut"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={data} dataKey={metric} nameKey="name" innerRadius="65%" outerRadius="91%" paddingAngle={2} stroke="none">{data.map((r,i)=><Cell key={r.name} fill={COLORS[i%COLORS.length]}/>)}</Pie><Tooltip formatter={(v:any)=>fmt(kind,v)}/></PieChart></ResponsiveContainer><div className="tf-tim-donut-center"><small>TOTAL</small><b>{kind==='sales'?shortMoney(total):count(total)}</b></div></div>
    <div className="tf-tim-legend">{data.map((r,i)=><div key={r.name} title={`${label(r.name)} · ${fmt(kind,r[metric])}`}><i style={{background:COLORS[i%COLORS.length]}}/><span>{label(r.name)}</span><strong>{share?`${(n(r[metric])/total*100).toLocaleString('pt-BR',{maximumFractionDigits:1})}%`:fmt(kind,r[metric])}</strong></div>)}</div></div>}</Panel>;
}
function OperationalIndicators({r}:{r:Report}){
  const m=r.summary, best=[...(r.groups.stores||[])].sort((a,b)=>n(b.revenue)-n(a.revenue))[0], activeSellers=new Set((r.groups.sellers||[]).map(x=>`${x.store||''}|${x.name}`)).size;
  const items=[{label:'Aparelhos vendidos',value:count(m.devices),icon:Smartphone},{label:'Vendedores ativos',value:count(activeSellers),icon:Users},{label:'Ticket bruto',value:n(m.orders)>0?money(n(m.gross_sales)/n(m.orders)):'—',icon:TrendingUp},{label:'Filiais com vendas',value:count(m.stores),icon:Building2}];
  return <Panel title="Indicadores de vendas" eyebrow="VISÃO OPERACIONAL"><div className="tf-tim-operational-grid">{items.map(({label,value,icon:Icon})=><div key={label}><span><Icon size={13}/>{label}</span><b>{value}</b></div>)}</div>{best&&<div className="tf-tim-best"><div><small>DESTAQUE DO PERÍODO</small><b>{storeName(best.name)}</b></div><strong>{money(best.revenue)}</strong></div>}</Panel>;
}
type Col={key:string;name:string;format?:(v:unknown,r:any)=>string;numeric?:boolean};
const col=(key:string,name:string,format?:(v:unknown,r:any)=>string,numeric=false):Col=>({key,name,format,numeric});
const cash=(key:string,name:string)=>col(key,name,money,true), num=(key:string,name:string)=>col(key,name,count,true);
function DataTable({rows,columns,empty='Nenhum resultado.',maxHeight,foot}:{rows:(Row|Group)[];columns:Col[];empty?:string;maxHeight?:number;foot?:ReactNode}){
 const [sort,setSort]=useState<{key:string;dir:number}|null>(null); const sorted=useMemo(()=>{if(!sort)return rows;return [...rows].sort((a,b)=>{const x=a[sort.key],y=b[sort.key];return sort.dir*(typeof x==='number'&&typeof y==='number'?x-y:String(x??'').localeCompare(String(y??''),'pt-BR',{numeric:true}));});},[rows,sort]);
 return <div className="tf-tim-table-wrap" style={maxHeight?{maxHeight}:undefined}><table className="tf-tim-table"><thead><tr>{columns.map(c=><th key={c.key} className={c.numeric?'numeric':''}><button onClick={()=>setSort(s=>({key:c.key,dir:s?.key===c.key?-s.dir:c.numeric?-1:1}))}>{c.name}{sort?.key===c.key?(sort.dir>0?' ↑':' ↓'):''}</button></th>)}</tr></thead><tbody>{sorted.map((r,i)=><tr key={i}>{columns.map(c=>{const v=r[c.key];return <td className={c.numeric?'numeric':''} key={c.key} title={String(v??'')}>{c.format?c.format(v,r):label(v)}</td>;})}</tr>)}{!sorted.length&&<tr><td colSpan={columns.length} className="tf-tim-empty-cell">{empty}</td></tr>}</tbody>{foot&&<tfoot>{foot}</tfoot>}</table></div>;
}
const detailCols:Record<Kind,Col[]>={sales:[col('date','Data',dateBR),col('order_id','Pedido'),col('store','Filial',storeName),col('seller','Vendedor'),col('order_type','Tipo'),col('category','Categoria'),col('product','Produto'),num('quantity','Qtd.'),cash('source_total','Valor origem'),cash('revenue','Realizado'),cash('liquid_total','Líquido'),col('liquid_status','Loja líquida')],services:[col('date','Ativação',dateBR),col('sale_date','Venda',dateBR),col('store','Filial',storeName),col('seller','Vendedor'),col('category','Tipo serviço'),col('modality','Modalidade'),col('plan','Plano'),col('status','Status'),cash('plan_value','Valor do plano'),cash('franchise','Franquia'),cash('commission','Comissão'),col('liquid_status','Líquido')],stock:[col('store','Filial',storeName),col('deposit','Depósito'),col('product_code','Código'),col('model','Modelo'),col('category','Categoria'),col('brand','Fabricante'),num('quantity','Saldo'),cash('unit_price','Preço venda'),cash('cost_total','Custo total'),cash('sale_value','Valor potencial'),col('purchase_date','Data compra',dateBR)]};
function Detail({kind,r,query,setPage}:{kind:Kind;r:Report;query:string;setPage:(v:number)=>void}){const [exporting,setExporting]=useState(false),[err,setErr]=useState('');const totalPages=Math.max(1,Math.ceil(r.total/r.size));return <Panel title="Detalhamento dos registros" sub={`${count(r.total)} registros`} action={<button className="tf-tim-secondary" disabled={exporting||!r.total} onClick={async()=>{setExporting(true);setErr('');try{await exportRows(kind,query);}catch(e){setErr(errorText(e));}finally{setExporting(false);}}}><Download size={15}/>{exporting?'Exportando...':'Exportar Excel'}</button>}>{err&&<p className="tf-tim-inline-error">{err}</p>}<DataTable rows={r.rows} columns={detailCols[kind]}/><div className="tf-tim-pages"><span>Página {r.page} de {totalPages}</span><button aria-label="Página anterior" disabled={r.page<=1} onClick={()=>setPage(r.page-1)}><ChevronLeft size={17}/></button><button aria-label="Próxima página" disabled={r.page>=totalPages} onClick={()=>setPage(r.page+1)}><ChevronRight size={17}/></button></div></Panel>;}
function SummaryTable({kind,rows,title,groupLabel='Filial',seller=false}:{kind:Kind;rows:Group[];title:string;groupLabel?:string;seller?:boolean}){const name=col('name',groupLabel,groupLabel==='Filial'?storeName:label);const cols=kind==='sales'?[name,...(seller?[col('store','Filial',storeName)]:[]),cash('revenue','Faturamento'),cash('liquid_total','Líquido'),num('devices','Aparelhos'),num('accessories','Acessórios')]:kind==='services'?[name,...(seller?[col('store','Filial',storeName)]:[]),num('records','Registros'),num('released','Liberados'),num('pending_docs','Pendentes'),cash('franchise','Franquia'),cash('commission','Comissão')]:[name,num('quantity','Saldo'),num('available_quantity','Disponível'),num('defective_quantity','Defeito/devol.'),cash('cost_total','Custo total'),cash('sale_value','Valor potencial')];return <Panel title={title} ><DataTable rows={rows} columns={cols} maxHeight={650}/></Panel>;}
function Tabs({value,onChange,items}:{value:string;onChange:(s:string)=>void;items:[string,string][]}){return <div className="tf-tim-tabs">{items.map(([key,name])=><button key={key} onClick={()=>onChange(key)} className={key===value?'active':''}>{name}</button>)}</div>;}
function monthlyTrend(r:Report|undefined|null,month:string,custom=false,metric='revenue'):number|null {
 if(!r||!month||custom)return null;
 const p=r.periods.find(x=>x.month===month),value=r.summary[metric];
 const elapsed=p?Number(p.last.slice(-2)):0;
 return p&&p.first.endsWith('-01')&&elapsed>0&&typeof value==='number'?value*Number(monthEnd(month).slice(-2))/elapsed:null;
}
function rowMonthlyTrend(value:unknown, month:string, periods:Period[], custom=false):number|null {
 if(custom||!month||typeof value!=='number') return null;
 const p=periods.find(x=>x.month===month);
 if(!p||!p.first.endsWith('-01')) return null;
 const elapsed=Number(p.last.slice(-2));
 const totalDays=Number(monthEnd(month).slice(-2));
 return elapsed>0?value*totalDays/elapsed:null;
}
function brazilToday(){const d=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());const get=(t:string)=>d.find(p=>p.type===t)?.value||'';return `${get('year')}-${get('month')}-${get('day')}`;}

function MonthlySales({r,month,custom,query,setPage}:{r:Report;month:string;custom:boolean;query:string;setPage:(v:number)=>void}){
 const [tab,setTab]=useState('overview');
 const [clickedDay,setClickedDay]=useState('');
 const trend=monthlyTrend(r,month,custom);
 const g=r.groups;
 const sellerRows=[...(g.sellers||[])].map(row=>({...row,trend:rowMonthlyTrend(row.revenue,month,r.periods,custom)})).sort((a,b)=>String(a.store||'').localeCompare(String(b.store||''),'pt-BR')||String(a.name||'').localeCompare(String(b.name||''),'pt-BR'));
 return <>
   <SalesKPIs r={r} trend={trend}/>
   <Tabs value={tab} onChange={setTab} items={[['overview','Visão geral'],['stores','Por filial'],['sellers','Vendedores'],['products','Produtos'],['details','Detalhamento']]}/>
   {tab==='overview'&&<>
     <div className="tf-tim-grid-wide"><ChartPanel kind="sales" rows={g.daily||[]} title="Faturamento diário" sub="Clique em um dia para consultar os produtos vendidos" onDayClick={setClickedDay}/><Mix kind="sales" rows={g.categories||[]} title="Mix de vendas"/></div>
     {clickedDay&&<div className="tf-tim-drill-day"><button type="button" className="tf-tim-secondary" onClick={()=>setClickedDay('')}>Fechar produtos de {dateBR(clickedDay)}</button><TimAnnualDetails key={clickedDay} year={clickedDay.slice(0,4)} focusDate={clickedDay} store={new URLSearchParams(query).get('store')||''} area={new URLSearchParams(query).get('area')||''} initialView="products"/></div>}
     <div className="tf-tim-grid-2">
       <Ranking kind="sales" title="Ranking de filiais" rows={g.stores||[]} limit={Infinity} scrollHeight={540}/>
       <Ranking kind="sales" title="Ranking de vendedores" rows={g.sellers||[]} limit={Infinity} scrollHeight={540}/>
     </div>
   </>}
   {tab==='stores'&&<><SummaryTable kind="sales" rows={[...(g.stores||[])].sort((a,b)=>n(b.revenue)-n(a.revenue))} title="Desempenho das filiais"/><SummaryTable kind="sales" rows={g.coordinators||[]} title="Desempenho por coordenador" groupLabel="Coordenador"/></>}
   {tab==='sellers'&&<Panel title="Performance por vendedor e filial"><DataTable maxHeight={680} rows={sellerRows} columns={[col('store','Filial',storeName),col('name','Vendedor'),cash('revenue','Faturamento'),cash('trend','Tendência mês'),cash('liquid_total','Líquido'),num('devices','Aparelhos'),num('accessories','Acessórios')]}/></Panel>}
   {tab==='products'&&<><SummaryTable kind="sales" rows={g.categories||[]} title="Resultado por categoria" groupLabel="Categoria"/><SummaryTable kind="sales" rows={g.products||[]} title="Produtos e modelos · top 150" groupLabel="Produto / modelo"/></>}
   {tab==='details'&&<Detail kind="sales" r={r} query={query} setPage={setPage}/>}
 </>;
}
function Services({r,query,setPage}:{r:Report;query:string;setPage:(v:number)=>void}){const [tab,setTab]=useState('overview'),g=r.groups;return <><ServiceKPIs r={r}/><Tabs value={tab} onChange={setTab} items={[["overview","Visão geral"],["stores","Por filial"],["plans","Planos e serviços"],["sellers","Vendedores"],["details","Detalhamento"]]}/>{tab==='overview'&&<><div className="tf-tim-grid-wide"><ChartPanel kind="services" rows={g.daily||[]} title="Serviços por dia" /><Mix kind="services" rows={g.statuses||[]} title="Status de ativação"/></div><div className="tf-tim-grid-2"><Ranking kind="services" rows={g.categories||[]} title="Tipos de serviço" sub="Quantidade e valor dos planos"/><Ranking kind="services" rows={g.stores||[]} title="Ranking de filiais" sub="Quantidade e valor dos planos" limit={Infinity}/></div></>}{tab==='stores'&&<SummaryTable kind="services" rows={g.stores||[]} title="Serviços por filial"/>}{tab==='plans'&&<><SummaryTable kind="services" rows={g.categories||[]} title="Tipos de serviços" groupLabel="Tipo"/><SummaryTable kind="services" rows={g.plans||[]} title="Planos da operadora · top 200" groupLabel="Plano"/><SummaryTable kind="services" rows={g.modalities||[]} title="Modalidades" groupLabel="Modalidade"/></>}{tab==='sellers'&&<SummaryTable kind="services" rows={g.sellers||[]} seller title="Serviços por vendedor e filial" groupLabel="Vendedor"/>}{tab==='details'&&<Detail kind="services" r={r} query={query} setPage={setPage}/>}</>;}
function StockIntelligence({rows,query}:{rows:Group[];query:string}){
 const [mode,setMode]=useState<'ambos'|'aparelhos'|'capas'>('ambos');
 const [busy,setBusy]=useState(false),[err,setErr]=useState('');
 const groups=Array.from(rows.reduce((map,row)=>{const family=String(row.name||'SEM FAMÍLIA');const list=map.get(family)||[];list.push(row);map.set(family,list);return map;},new Map<string,Group[]>()).entries())
    .map(([family,list])=>({family,items:list.sort((a,b)=>n(b.devices)-n(a.devices)||n(b.cases)-n(a.cases)||String(a.store||'').localeCompare(String(b.store||''),'pt-BR')),devices:list.reduce((t,r)=>t+n(r.devices),0),cases:list.reduce((t,r)=>t+n(r.cases),0),accessories:list.reduce((t,r)=>t+n(r.accessories),0)}))
    .filter(group=>mode==='ambos'||(mode==='aparelhos'?group.devices>0:group.cases>0))
    .sort((a,b)=>mode==='capas'?b.cases-a.cases||b.devices-a.devices:b.devices-a.devices||b.cases-a.cases||a.family.localeCompare(b.family,'pt-BR'));
 const exportSmart=async()=>{setBusy(true);setErr('');try{
  const params=new URLSearchParams(query);params.set('smart_all','1');params.set('page','1');
  const result=await timGet<Report>(`report?${params}`);
  const all=(result.groups.smart||[]) as Group[];
  const filtered=all.filter(r=>mode==='ambos'||(mode==='aparelhos'?n(r.devices)>0:n(r.cases)>0));
  if(!filtered.length)throw new Error('Sem produtos compatíveis para os filtros escolhidos.');
  const {downloadTimExcel,excelColumn}=await import('./timExcel');
  downloadTimExcel({filename:`TIM_Estoque_Inteligente_${mode}`,title:'TELECEL | TIM — Estoque inteligente',filters:{...Object.fromEntries(params),visao:mode,familias:filtered.length},sheets:[{name:'Aparelhos e capas',rows:filtered,columns:[excelColumn('name','Família / aparelho'),excelColumn('store','Filial'),excelColumn('devices','Aparelhos','number'),excelColumn('cases','Capas','number'),excelColumn('accessories','Acessórios','number'),excelColumn('coverage','Capas / aparelhos (%)','number'),excelColumn('oldest','Entrada mais antiga'),excelColumn('device_models','Modelos'),excelColumn('case_items','Tipos de capa')]}]});
 }catch(e){setErr(errorText(e));}finally{setBusy(false);}};
 return <Panel title="Estoque inteligente" action={<button className="tf-tim-secondary" onClick={exportSmart} disabled={busy||!groups.length}><Download size={15}/>{busy?'Exportando...':'Excel inteligente'}</button>}>
  <div className="tf-tim-smart-modebar"><div className="tf-tim-smart-modes" role="group" aria-label="Tipo de produto">
   {([['ambos','Visão geral'],['aparelhos','Por aparelho'],['capas','Por capa']] as const).map(([key,text])=><button key={key} type="button" onClick={()=>setMode(key)} className={mode===key?'active':''} aria-pressed={mode===key}>{text}</button>)}
  </div><small>{groups.length} famílias no filtro</small></div>
  {!!err&&<p className="tf-tim-inline-error">{err}</p>}
  {!groups.length?<Empty text="Nenhuma família encontrada para os filtros aplicados."/>:<div className="tf-tim-smart-grid">{groups.map(group=>{
    const deficient=group.devices>group.cases,orphan=group.devices===0&&group.cases>0;
    const tone=orphan?'smart-cases':deficient?'smart-gap':group.devices>0?'smart-surplus':'';
    return <article key={group.family} className={`tf-tim-smart-card ${tone}`}><header><div><small>FAMÍLIA / MODELO</small><strong>{label(group.family)}</strong></div><span>{count(group.devices)} aparelhos · {count(group.cases)} capas</span></header>
     <span className="tf-tim-smart-state">{orphan?'Capas em lojas sem aparelho':deficient?'Menos capas que aparelhos':'Cobertura de capas disponível'}</span>
     <div className="tf-tim-smart-totals"><div><small>Aparelhos</small><b>{count(group.devices)}</b></div><div><small>Capas</small><b>{count(group.cases)}</b></div><div><small>Outros acessórios</small><b>{count(Math.max(0,group.accessories-group.cases))}</b></div></div>
     <div className="tf-tim-smart-stores">{group.items.filter(item=>mode==='ambos'||(mode==='aparelhos'?n(item.devices)>0:n(item.cases)>0)).map((item,i)=><div key={`${group.family}-${item.store}-${i}`}><div><strong>{storeName(item.store)}</strong>{item.oldest&&<small>Entrada mais antiga: {dateBR(item.oldest)}</small>}</div><div className="tf-tim-smart-badges"><span>Aparelhos: <b>{count(item.devices)}</b></span><span>Capas: <b>{count(item.cases)}</b></span></div>{item.case_items&&<p>{String(item.case_items)}</p>}</div>)}</div>
    </article>;})}</div>}
 </Panel>;
}

function Stock({r,query,setPage,store,onStore,stores}:{r:Report;query:string;setPage:(v:number)=>void;store:string;onStore:(v:string)=>void;stores:string[]}) {
  const [tab,setTab]=useState('stores');
  const [drill,setDrill]=useState<{dimension:'deposit'|'brand';name:string}|null>(null);
  const g=r.groups;
  const rows=[...(g.stores||[])].sort((a,b)=>n(b.quantity)-n(a.quantity)||a.name.localeCompare(b.name,'pt-BR'));
  const storeGroups=Array.from(rows.reduce((map,row)=>{const area=String(row.area||'SEM AREA');const list=map.get(area)||[];list.push(row);map.set(area,list);return map;},new Map<string,Group[]>())).sort(([a],[b])=>a.localeCompare(b,'pt-BR'));
  const select=(name:string)=>{setTab('stores');onStore(name);};
  return <>
    {store&&<div className="tf-tim-store-detail-head">
      <div><button type="button" onClick={()=>select('')} className="tf-tim-store-back"><ArrowLeft size={16}/> Todas as filiais</button><h2><Building2 size={23}/>{storeName(store)}</h2></div>
      <span><Package size={19}/> {count(r.summary.quantity)} un.</span>
    </div>}
    <StockKPIs r={r}/>
    {store?<>
      <div className="tf-tim-grid-2"><Mix kind="stock" rows={g.categories||[]} title="Categorias"/><Ranking kind="stock" rows={g.deposits||[]} title="Depósitos" limit={Infinity} scrollHeight={420} onSelect={name=>setDrill({dimension:'deposit',name})}/></div>
      <Detail key={store} kind="stock" r={r} query={query} setPage={setPage}/>
    </>:<>
      <Tabs value={tab} onChange={setTab} items={[['stores','Por filial'],['overview','Visão geral'],['products','Produtos'],['deposits','Depósitos'],['details','Estoque detalhado']]}/>
      {tab==='stores'&&<Panel title="Estoque por filial" action={<span className="tf-tim-store-count">{rows.length} / {stores.length} filiais</span>}>
        {rows.length?<div className="tf-tim-stock-groups">{storeGroups.map(([area,branches])=><section className="tf-tim-stock-group" key={area}><header><MapPin size={15}/><strong>{label(area)}</strong><span>{branches.length} {branches.length===1?'filial':'filiais'}</span><b>{count(branches.reduce((sum,r)=>sum+n(r.quantity),0))} un.</b></header><div className="tf-tim-store-grid">{branches.map(row=><button className="tf-tim-store-card" key={row.name} type="button" onClick={()=>select(row.name)} title={`Abrir estoque: ${storeName(row.name)}`}>
          <div className="tf-tim-store-card-head"><span className="tf-tim-store-icon"><Building2 size={18}/></span><strong>{storeName(row.name)}</strong><ChevronRight size={17}/></div>
          <div className="tf-tim-store-metrics"><div><small>Estoque total</small><b>{count(row.quantity)}</b></div><div><small>Valor em custo</small><b>{money(row.cost_total)}</b></div></div>
          <div className="tf-tim-store-card-foot"><span><i/> {count(row.available_quantity)} disponíveis</span><span>{count(row.defective_quantity)} defeito/devol.</span></div>
        </button>)}</div></section>)}</div>:<Empty/>}
      </Panel>}
      {tab==='overview'&&<><div className="tf-tim-grid-wide"><Ranking kind="stock" rows={rows} title="Estoque por filial" limit={Infinity} scrollHeight={560}/><Mix kind="stock" rows={g.categories||[]} title="Composição do estoque"/></div><div className="tf-tim-grid-2"><Ranking kind="stock" rows={g.deposits||[]} title="Saldos por depósito" limit={Infinity} scrollHeight={420} onSelect={name=>setDrill({dimension:'deposit',name})}/><Ranking kind="stock" rows={g.brands||[]} title="Saldos por fabricante" limit={Infinity} scrollHeight={420} onSelect={name=>setDrill({dimension:'brand',name})}/></div></>}
      {tab==='products'&&<Panel title="Estoque por código de produto" sub="250 maiores saldos"><DataTable maxHeight={650} rows={g.products||[]} columns={[col('code','Código'),col('name','Modelo'),num('quantity','Saldo'),num('available_quantity','Disponível'),cash('cost_total','Custo'),cash('sale_value','Valor potencial')]}/></Panel>}
      {tab==='deposits'&&<SummaryTable kind="stock" rows={g.deposits||[]} title="Posição por depósito" groupLabel="Depósito"/>}
      {tab==='details'&&<Detail kind="stock" r={r} query={query} setPage={setPage}/>}
    </>}
    {drill&&<TimStockBreakdown dimension={drill.dimension} name={drill.name} query={query} onClose={()=>setDrill(null)}/>}
  </>;
}
function comparable(a:Period|undefined,b:Period|undefined){if(!a||!b)return false;return a.first.slice(-2)===b.first.slice(-2)&&(a.last.slice(-2)===b.last.slice(-2)||(a.last===monthEnd(a.month)&&b.last===monthEnd(b.month)));}
function Annual({current,previous,year,yearA,query,setPage}:{current:Report;previous:Report;year:string;yearA:string;query:string;setPage:(v:number)=>void}){
 const [tab,setTab]=useState('overview');const c=current.summary,a=previous.summary;
 const bp=current.periods.filter(p=>p.month.startsWith(year+'-')),ap=previous.periods.filter(p=>p.month.startsWith(yearA+'-'));
 const bmap=new Map(bp.map(p=>[p.month.slice(-2),p])),amap=new Map(ap.map(p=>[p.month.slice(-2),p]));
 const fullCompare=year!==yearA&&bp.length>0&&bp.length===ap.length&&bp.every(p=>comparable(amap.get(p.month.slice(-2)),p));
 const growth=fullCompare&&n(a.revenue)>0?(n(c.revenue)/n(a.revenue)-1)*100:null;
 const stores=Array.from(new Set([...(current.groups.stores||[]).map(r=>r.name),...(previous.groups.stores||[]).map(r=>r.name)])).sort((a,b)=>a.localeCompare(b,'pt-BR'));
 const cm=new Map((current.groups.matrix||[]).map(r=>[`${r.name}|${r.month?.slice(-2)}`,r])),pm=new Map((previous.groups.matrix||[]).map(r=>[`${r.name}|${r.month?.slice(-2)}`,r]));
 const cg=new Map((current.groups.stores||[]).map(r=>[r.name,r])),pg=new Map((previous.groups.stores||[]).map(r=>[r.name,r]));
 const chart=monthLabels.map((name,i)=>{const m=String(i+1).padStart(2,'0');const b=current.groups.monthly?.find(x=>x.name===`${year}-${m}`),a=previous.groups.monthly?.find(x=>x.name===`${yearA}-${m}`);return {name,current:b?n(b.revenue):null,previous:a?n(a.revenue):null};});
 const storeRows=stores.map(name=>{const b=cg.get(name),a=pg.get(name);const av=a?n(a.revenue):null,bv=b?n(b.revenue):null;return {name,previous:av,current:bv,growth:fullCompare&&av!=null&&av>0&&bv!=null?(bv/av-1)*100:null,devices:b?.devices??null,liquid_total:b?.liquid_total??null};});
 // A valid annual projection requires contiguous coverage from January, ending in current year.
 const sorted=[...bp].sort((a,b)=>a.month.localeCompare(b.month)),last=sorted[sorted.length-1];
 const isFullStart=sorted.length>0&&sorted.every((p,i)=>Number(p.month.slice(-2))===i+1&&p.first.endsWith('-01')&&(i===sorted.length-1||p.last===monthEnd(p.month)));
 const dayCount=last?Math.floor((Date.parse(last.last)-Date.parse(`${year}-01-01`))/86400000)+1:0, days=Math.floor((Date.parse(`${Number(year)+1}-01-01`)-Date.parse(`${year}-01-01`))/86400000);
 const trend=isFullStart&&dayCount>0?n(c.revenue)*days/dayCount:null;
 return <><div className="tf-tim-kpis annual"><KPI title={`Realizado ${year}`} value={bp.length?money(c.revenue):'—'} icon={ShoppingBag}/><KPI title={`Realizado ${yearA}`} value={ap.length?money(a.revenue):'—'} sub={`${ap.length} competência(s) importadas`} icon={CalendarDays}/><KPI title="Variação comparável" value={pct(growth)} sub={fullCompare?'Mesma cobertura de datas':'Sem períodos equivalentes'} icon={TrendingUp}/><KPI title="Tendência anual" value={money(trend)} sub={trend==null?'Histórico insuficiente':'Projeção por dias corridos'} icon={Activity}/></div>
 {!fullCompare&&<div className="tf-tim-notice"><CircleAlert size={16}/> Sem período anual comparável.</div>}
 <Tabs value={tab} onChange={setTab} items={[["overview","Visão geral"],["stores","Por filial"],["heatmap","Mapa de calor (Jan–Dez)"],["trend","Tendência por filial"],["details","Detalhamento"]]}/>
 {tab==='overview'&&<><Panel title="Evolução do faturamento" ><div className="tf-tim-chart big"><ResponsiveContainer width="100%" height="100%"><BarChart data={chart} margin={{top:12,right:14,bottom:8,left:6}}><CartesianGrid vertical={false} stroke="#e8eff8"/><XAxis dataKey="name" tick={{fontSize:12}} axisLine={false}/><YAxis tickFormatter={v=>shortMoney(n(v))} width={85} tick={{fontSize:11}}/><Tooltip formatter={(v:any)=>money(v)}/><Bar dataKey="previous" name={yearA} fill="#a7b9ed" radius={[4,4,0,0]}/><Bar dataKey="current" name={year} fill="#002198" radius={[4,4,0,0]}/></BarChart></ResponsiveContainer></div><div className="tf-tim-chart-key"><span><i style={{background:'#a7b9ed'}}/>{yearA}</span><span><i style={{background:'#002198'}}/>{year}</span></div></Panel><div className="tf-tim-grid-2"><Ranking kind="sales" title={`Filiais · ${year}`} rows={current.groups.stores||[]}/><Mix kind="sales" title={`Categorias · ${year}`} rows={current.groups.categories||[]}/></div></>}
 {tab==='stores'&&<Panel title="Comparativo anual por filial" ><DataTable rows={storeRows} columns={[col('name','Filial',storeName),cash('previous',yearA),cash('current',year),col('growth','Variação',v=>pct(typeof v==='number'?v:null),true),num('devices','Aparelhos'),cash('liquid_total','Líquido')]} maxHeight={650}/></Panel>}
 {tab==='heatmap'&&<Panel title="Mapa de calor · realizado por mês"  className="tf-tim-heat-panel"><div className="tf-tim-heat-scroll"><table className="tf-tim-heat"><thead><tr><th>FILIAL</th>{monthLabels.map(m=><th key={m}>{m}</th>)}<th>TOTAL {year}</th></tr></thead><tbody>{stores.map(s=><tr key={s}><th>{storeName(s)}</th>{monthLabels.map((_,i)=>{const m=String(i+1).padStart(2,'0'),b=cm.get(`${s}|${m}`),a=pm.get(`${s}|${m}`),g=b&&a&&comparable(amap.get(m),bmap.get(m))&&n(a.revenue)>0?(n(b.revenue)/n(a.revenue)-1)*100:null;return <td key={m}><div className={`tf-tim-heat-cell ${g==null?'neutral':g>=0?'positive':'negative'}`} title={`Atual: ${b?money(b.revenue):'sem registro'} / anterior: ${a?money(a.revenue):'sem registro'}`}><b>{b?shortMoney(n(b.revenue)):'—'}</b><span>{pct(g)}</span></div></td>;})}<td className="tf-tim-heat-total">{cg.get(s)?shortMoney(n(cg.get(s)?.revenue)):'—'}</td></tr>)}</tbody></table></div></Panel>}
 {tab==='trend'&&<Panel title="Projeção anual por filial" ><DataTable rows={storeRows.map(r=>({...r,trend:trend!=null&&r.current!=null?n(r.current)*days/dayCount:null}))} columns={[col('name','Filial',storeName),cash('previous',`Realizado ${yearA}`),cash('current',`Realizado ${year}`),cash('trend',`Tendência ${year}`)]}/></Panel>}
 {tab==='details'&&<Detail kind="sales" r={current} query={query} setPage={setPage}/>}</>;
}
// Home uses the existing API. Coordinator scope is resolved from sales for the
// selected month, then applied by store to services and stock (no invented attribution).
function mergeHomeReports(kind:'services'|'stock',reports:Report[]):Report {
  if(new Set(reports.map(r=>r.revision)).size>1)throw new Error('Base atualizada durante a consulta. Atualize novamente.');
  // Only additive metrics used by Home. Distinct SKU counts must never be summed.
  const metrics=kind==='services'?['records','released','commission','commission_known']:['records','quantity','available_quantity'];
  const summary:Metric={};for(const m of metrics)summary[m]=reports.reduce((sum,r)=>sum+n(r.summary[m]),0);
  const groups:Record<string,Group[]>={};
  const metric=primary(kind);
  for(const name of kind==='services'?['daily','stores','statuses']:['categories']){
    const byName=new Map<string,Group>();
    for(const report of reports)for(const row of report.groups[name]||[]){
      const current=byName.get(row.name);
      const merged:Group={name:row.name,[metric]:n(current?.[metric])+n(row[metric])};
      if(kind==='services'&&(row.commission!=null||current?.commission!=null))merged.commission=n(current?.commission)+n(row.commission);
      byName.set(row.name,merged);
    }
    groups[name]=Array.from(byName.values()).sort((a,b)=>name==='daily'?a.name.localeCompare(b.name):n(b[metric])-n(a[metric])||a.name.localeCompare(b.name,'pt-BR'));
  }
  return {kind,summary,groups,periods:reports[0]?.periods||[],rows:[],total:n(summary.records),page:1,size:40,revision:reports[0]?.revision||''};
}
function useHomeScopedReport(kind:'services'|'stock',query:string,storeScope:string|null,enabled:boolean,refresh:number){
  const key=JSON.stringify([kind,query,storeScope,refresh]);
  const [state,setState]=useState<{key:string;data:Report|null;error:string}>({key:'',data:null,error:''});
  useEffect(()=>{
    if(!enabled)return;
    const ac=new AbortController();
    const run=async():Promise<Report>=>{
      if(storeScope===null)return timGet<Report>(`report?${query}`,ac.signal);
      const names=JSON.parse(storeScope) as string[];
      const reports:Report[]=[];
      for(let i=0;i<names.length;i+=4){
        if(ac.signal.aborted)throw new DOMException('Aborted','AbortError');
        reports.push(...await Promise.all(names.slice(i,i+4).map(name=>{
          const q=new URLSearchParams(query);q.set('store',name);return timGet<Report>(`report?${q}`,ac.signal);
        })));
      }
      return mergeHomeReports(kind,reports);
    };
    run().then(data=>{if(!ac.signal.aborted)setState({key,data,error:''});}).catch(e=>{if(!ac.signal.aborted&&!isAbort(e))setState({key,data:null,error:errorText(e)});});
    return()=>ac.abort();
  },[kind,query,storeScope,enabled,refresh,key]);
  return {data:enabled&&state.key===key?state.data:null,error:enabled&&state.key===key?state.error:'',loading:enabled&&state.key!==key};
}
function dailyChange(value:number,base:number|undefined){
 if(base==null||base<=0)return null;
 return Math.round((value-base)*1000/base)/10;
}
function previousDay(date:string){
 return new Date(Date.parse(date)-86400000).toISOString().slice(0,10);
}
function AmountCard({title,amount,caption,primary=false,detail=false}:{
 title:string;amount:Figure;caption:string;primary?:boolean;detail?:boolean
}){
 const areas=['DF','GO','PA',...Array.from(amount.areas.keys()).filter(k=>!['DF','GO','PA'].includes(k))];
 return <article className={'tx-tile'+(primary?' tx-primary':'')}>
   <h4>{title}</h4>
   <div className={'tx-inside'+(detail?' tx-only':'')}>
    {!detail&&<div className="tx-value"><strong>{money(amount.total)}</strong><small>{caption}</small></div>}
    <div className="tx-list">
     {areas.map(key=>{
       const value=amount.total==null?null:amount.areas.get(key)??0;
       const share=value!=null&&amount.total!=null&&amount.total>0?value*100/amount.total:null;
       return <div className="tx-row" key={key}>
         <span>{key==='PA'?'PARÁ':key}</span>
         <b>{money(value)}</b>
         {share!=null&&<small title="Participação por área" aria-label={`Participação por área: ${share.toFixed(1)}%`}>{share.toLocaleString('pt-BR',{maximumFractionDigits:1})}%</small>}
       </div>;
     })}
    </div>
   </div>
 </article>;
}
function DailySales({rows,partial,last}:{rows:Group[];partial:boolean;last?:string}){
 const data=rows.map((r,i)=>{
   const prev=rows[i-1];
   const pending=partial&&r.name===last;
   const delta=!pending&&prev&&prev.name===previousDay(r.name)?dailyChange(n(r.revenue),n(prev.revenue)):null;
   return {date:dateBR(r.name).slice(0,5),amount:n(r.revenue),delta,pending};
 });
 return <Panel title="Faturamento diário" eyebrow="EVOLUÇÃO DAS VENDAS" sub="Variação em relação ao dia anterior">
   <div className="tx-key"><span>↑ Alta</span><span>↓ Queda</span><span>Estável ou sem comparação</span>{partial&&<span>Última data parcial</span>}</div>
   {!data.length?<Empty/>:<div className="tf-tim-chart"><ResponsiveContainer width="100%" height="100%">
     <BarChart data={data} margin={{top:16,right:12,left:0,bottom:6}}>
       <CartesianGrid vertical={false} stroke="#e3eaf4" strokeDasharray="3 4"/>
       <XAxis dataKey="date" tick={{fontSize:11}} tickLine={false} axisLine={false} minTickGap={12}/>
       <YAxis width={68} tickFormatter={v=>shortMoney(n(v))} tick={{fontSize:11}} tickLine={false} axisLine={false}/>
       <Tooltip cursor={{fill:'#eef4fc'}} content={({active,payload})=>{
         const item=payload?.[0]?.payload as typeof data[number]|undefined;
         return active&&item?<div className="tx-tip">{item.date}{item.pending?' · Parcial':''}<strong>{money(item.amount)}</strong>
         {item.delta!=null&&<b className={item.delta>0?'tx-up':item.delta<0?'tx-down':''}>{pct(item.delta)} vs. dia anterior</b>}</div>:null;
       }}/>
       <Bar dataKey="amount" radius={[5,5,0,0]} maxBarSize={36} isAnimationActive={false}>
         {data.map(d=><Cell key={d.date} fill={d.pending?'#d79620':(d.delta??0)>0?'#079668':(d.delta??0)<0?'#dd5360':'#2659c4'}/>)}
       </Bar>
     </BarChart>
   </ResponsiveContainer></div>}
 </Panel>;
}

function Overview({meta,month,refresh,onView,filters,onFilter}:{meta:Metadata;month:string;refresh:number;onView:(v:View,f?:Filters)=>void;filters:Filters;onFilter:(f:Filters)=>void}){
 const today=brazilToday(),currentMonth=today.slice(0,7);
 const f=month?`${month}-01`:'',t=month?monthEnd(month):'';
 const end=month===currentMonth?today:t;
 const [serviceCategory,setServiceCategory]=useState('');
 const [stockCategory,setStockCategory]=useState('');
 const [stockBrand,setStockBrand]=useState('');
 const [stockAge,setStockAge]=useState('');
 const salesFilters={...filters};
 const serviceFilters={...baseFilter,store:filters.store,area:filters.area,seller:filters.seller,status:filters.status,category:serviceCategory,liquid:filters.liquid};
 const inventoryFilters={...baseFilter,store:filters.store,area:filters.area,category:stockCategory,brand:stockBrand,stockAge,available:filters.available};
 const s=useReport('sales',buildQuery('sales',salesFilters,f,end),!!month,refresh);
 const day=useReport('sales',buildQuery('sales',salesFilters,today,today)+'&homeAreas=1',!!month,refresh);
 const annualYear=month.slice(0,4);
 const [annualState,setAnnualState]=useState<{year:string;data:AnnualResult|null;error:string}>({year:'',data:null,error:''});
 useEffect(()=>{
   if(!annualYear)return;
   const ac=new AbortController();
   // Annual KPIs are supplemental; let the daily/monthly cards render first.
   const timer=window.setTimeout(()=>{
     timGet<AnnualResult>(`annual/summary?year=${annualYear}&previous=${Number(annualYear)-1}`,ac.signal)
       .then(data=>setAnnualState({year:annualYear,data,error:''}))
       .catch(err=>{if(!ac.signal.aborted)setAnnualState({year:annualYear,data:null,error:errorText(err)});});
   },300);
   return ()=>{window.clearTimeout(timer);ac.abort();};
 },[annualYear,refresh]);
 const annualData=annualState.year===annualYear?annualState.data?.current:null;
 const annualScopeCompatible=!(filters.seller||filters.category||filters.coordinator||filters.liquid||filters.search);
 const annualMonths=(annualData?.months||[]).filter(x=>x.month<=month).sort((a,b)=>a.month.localeCompare(b.month));
 const annualLast=annualMonths[annualMonths.length-1];
 const annualRows=useMemo(()=>annualScopeCompatible?(annualData?.rows||[]).filter(r=>r.month<=month&&(!filters.store||r.store===filters.store)&&(!filters.area||r.area===filters.area)):[],[annualScopeCompatible,annualData,month,filters.store,filters.area]);
 const annualCurrentRevenue=annualData&&annualScopeCompatible?annualRows.reduce((sum,r)=>sum+r.revenue,0):null;
 const annualMonthsComplete=annualMonths.length>0&&annualMonths.every((m,i)=>m.month===`${annualYear}-${String(i+1).padStart(2,'0')}`);
 const annualElapsed=annualLast?Math.floor((Date.parse(annualLast.last_date+'T00:00:00Z')-Date.UTC(Number(annualYear),0,1))/86400000)+1:0;
 const annualDays=Math.round((Date.UTC(Number(annualYear)+1,0,1)-Date.UTC(Number(annualYear),0,1))/86400000);
 const annualProjection=annualMonthsComplete&&annualElapsed>0&&annualCurrentRevenue!=null?annualCurrentRevenue*annualDays/annualElapsed:null;
 const assignment=useReport('sales',buildQuery('sales',{...baseFilter,coordinator:filters.coordinator,store:filters.store},f,t),!!month&&!!filters.coordinator,refresh);
 const scoped=!!filters.coordinator;
 const scopeReady=!scoped||(!assignment.loading&&!assignment.error&&!!assignment.data);
 const scopeNames=(assignment.data?.groups.stores||[]).map(r=>r.name).sort();
 const effectiveScope=!scoped?null:JSON.stringify(scopeNames);
 const v=useHomeScopedReport('services',buildQuery('services',serviceFilters,f,t),effectiveScope,!!month&&scopeReady,refresh);
 const e=useHomeScopedReport('stock',buildQuery('stock',inventoryFilters,'',''),effectiveScope,scopeReady,refresh);
 const ss=!s.loading&&!s.error?s.data?.summary:undefined,sv=v.data?.summary,st=e.data?.summary;
 const errors=[s.error,day.error,annualState.error,scoped?assignment.error:'',v.error,e.error].filter(Boolean);
 const opt=(key:string,kinds:Kind[])=>Array.from(new Set(kinds.flatMap(k=>meta.datasets[k].options[key]||[]))).sort((a,b)=>a.localeCompare(b,'pt-BR'));
 const change=(key:keyof Filters,val:string|boolean)=>onFilter({...filters,[key]:val});
 const projection=ss?monthlyTrend(s.data,month):null;
 const todayCovered=meta.datasets.sales.periods.some(p=>p.month===currentMonth&&p.last>=today);
 const dayValue=day.data&&todayCovered?day.data.summary.revenue:null;
 const cutoff=ss?s.data?.periods.find(p=>p.month===month)?.last:undefined;
 const partial=Boolean(cutoff&&(cutoff>=today||cutoff<t));
 const loadNovember = useCallback(async (from: string, to: string, signal: AbortSignal) => {
   const query = buildQuery('sales', filters, from, to);
   const report = await timGet<Report>(`report?${query}`, signal);
   const totals = new Map<string, number>();
   for (const row of report.groups.daily) {
     if (typeof row.revenue === 'number') totals.set(row.name, row.revenue);
   }
   return totals;
 }, [filters]);
 const activeStockFilters=!!(stockCategory||stockBrand||stockAge||filters.available);
 const advancedFilterCount=[filters.seller,filters.category,serviceCategory,filters.status,stockCategory,stockBrand,stockAge].filter(Boolean).length+(filters.available?1:0);
 const [servicesMode,setServicesMode]=useState(false);
 const [filtersOpen,setFiltersOpen]=useState(false);
 const serviceQuery=new URLSearchParams({to:end,today,seller:filters.seller,category:serviceCategory,status:filters.status,liquid:String(filters.liquid)});
 const amounts=useServiceValues(serviceQuery.toString(),refresh,!!month);
 const services=useMemo(()=>serviceFigures(amounts?.data,month,today,filters.store,filters.area,effectiveScope,
   annualData?.rows||[],meta.datasets.services.periods),
   [amounts?.data,month,today,filters.store,filters.area,effectiveScope,annualData,meta.datasets.services.periods]);
 const sales=useMemo(()=>{
   const byArea=(report:Report|null,total:number|null)=>figure((report?.groups.areas||[]).map(r=>({area:r.name,value:r.revenue})),total);
   const actual=byArea(s.data,ss?.revenue??null);
   const ytd=figure(annualRows.map(r=>({area:r.area,value:r.revenue})),annualCurrentRevenue);
   return {day:byArea(day.data,dayValue??null),actual,cut:cutoff,
     monthly:forecast(actual,cutoff?Number(t.slice(-2))/Number(cutoff.slice(-2)):null,projection),
     annual:forecast(ytd,annualElapsed?annualDays/annualElapsed:null,annualProjection)};
 },[s.data,day.data,dayValue,ss,cutoff,t,annualRows,annualCurrentRevenue,annualElapsed,annualDays,annualProjection,projection]);
 const chosen=servicesMode?services:sales;
 const heading=servicesMode?'Serviços':'Faturamento';
 const todayTotal=sales.day.total==null||services.day.total==null?null:(Math.round(sales.day.total*100)+Math.round(services.day.total*100))/100;
 const activeCount=advancedFilterCount+[filters.store,filters.coordinator,filters.area,filters.search,filters.liquid].filter(Boolean).length;
 const through=chosen.cut?'Até '+dateBR(chosen.cut).slice(0,5):monthName(month);
 return <>
   <div className="tx-tools">
    <h3>{heading} por região</h3>
    <button type="button" className="tx-switch" role="switch" aria-label="Exibir serviços por região"
      aria-checked={servicesMode} onClick={()=>setServicesMode(v=>!v)}>
      <span>Faturamento</span><i aria-hidden="true"/><span>Serviços</span>
    </button>
    <button type="button" className="tx-filter" aria-controls="tim-home-filter-panel" aria-expanded={filtersOpen}
     title="Filtros de análise" aria-label={'Filtros de análise'+(activeCount?' · '+activeCount+' ativos':'')}
     onClick={()=>setFiltersOpen(v=>!v)}><SlidersHorizontal size={18}/>{activeCount>0&&<b>{activeCount}</b>}</button>
   </div>
   <div id="tim-home-filter-panel" hidden={!filtersOpen}>
   <div className="tf-tim-filters tf-tim-home-filters">
     <div className="tf-tim-home-filter-heading">
       <div className="tf-tim-filter-title"><SlidersHorizontal size={15}/><span>Filtros de análise</span></div>
       <button type="button" className="tf-tim-link" onClick={()=>{onFilter({...baseFilter});setServiceCategory('');setStockCategory('');setStockBrand('');setStockAge('');}}>Limpar filtros</button>
     </div>
     <div className="tf-tim-filter-main tf-tim-filter-primary">
       <Select title="Filial" value={filters.store} options={meta.stores} onChange={v=>change('store',v)} all="Todas as filiais"/>
       <Select title="Coordenador" value={filters.coordinator} options={opt('coordinator',['sales'])} onChange={v=>change('coordinator',v)}/>
       <Select title="Área" value={filters.area} options={opt('area',['sales','services','stock'])} onChange={v=>change('area',v)}/>
       <label className="tf-tim-search"><Search size={16}/><input aria-label="Buscar nas vendas" value={filters.search} onChange={e=>change('search',e.target.value)} placeholder="Buscar nas vendas..."/></label>
     </div>
     <div className="tf-tim-filter-bottom tf-tim-home-filter-bottom">
       <label className="tf-tim-check"><input type="checkbox" checked={filters.liquid} onChange={e=>change('liquid',e.target.checked)}/> Somente lojas líquidas</label>
       {scoped&&scopeReady&&<span className="tf-tim-scope-label">{scopeNames.length} filiais do coordenador</span>}
       <details className="tf-tim-advanced-filters">
         <summary><SlidersHorizontal size={15}/><span>Filtros avançados{advancedFilterCount>0?` · ${advancedFilterCount} ativo${advancedFilterCount===1?'':'s'}`:''}</span><ChevronDown size={15}/></summary>
         <div className="tf-tim-filter-main tf-tim-filter-advanced">
           <Select title="Vendedor (vendas e serviços)" value={filters.seller} options={opt('seller',['sales','services'])} onChange={v=>change('seller',v)}/>
           <Select title="Categoria de venda" value={filters.category} options={opt('category',['sales'])} onChange={v=>change('category',v)}/>
           <Select title="Tipo de serviço" value={serviceCategory} options={opt('category',['services'])} onChange={setServiceCategory}/>
           <Select title="Status de serviço" value={filters.status} options={opt('status',['services'])} onChange={v=>change('status',v)}/>
         </div>
         <details className="tf-tim-stock-filters" open={activeStockFilters||undefined}>
           <summary>Filtros de estoque</summary>
           <div className="tf-tim-filter-main">
             <Select title="Categoria de estoque" value={stockCategory} options={opt('category',['stock'])} onChange={setStockCategory}/>
             <Select title="Fabricante" value={stockBrand} options={opt('brand',['stock'])} onChange={setStockBrand}/>
             <label className="tf-tim-field"><span>Tempo em estoque</span><select value={stockAge} onChange={e=>setStockAge(e.target.value)}><option value="">Todos</option><option value="lte90">Até 90 dias</option><option value="91to120">Até 120 dias</option><option value="121to360">Até 360 dias</option><option value="gt360">Acima de 360 dias</option></select></label>
             <label className="tf-tim-check"><input type="checkbox" checked={filters.available} onChange={e=>change('available',e.target.checked)}/> Somente disponíveis</label>
           </div>
         </details>
       </details>
     </div>
   </div>
   <div className="tf-tim-export-action"><TimExcelButton kind="sales" query={buildQuery('sales',salesFilters,f,end)} enabled={Boolean(s.data?.total)}/></div>
   </div>
   {(errors.length>0||amounts?.error)&&<div className="tf-tim-error"><CircleAlert size={18}/>{errors[0]||amounts?.error}</div>}
   <div className="tx-frame"><section className="tx-board" aria-label="Resultados da operação">
    <article className="tx-tile tx-today">
     <h4>Hoje <small>{dateBR(today).slice(0,5)}</small></h4>
     <div className="tx-list">
      <div className="tx-row"><span>Faturamento</span><b>{money(sales.day.total)}</b></div>
      <div className="tx-row"><span>{services.feesOnly?"Comissões":services.dayPartial?"Serviços · parcial":"Serviços"}</span><b>{money(services.day.total)}</b></div>
      <div className="tx-row"><span>Fat. + Serviços</span><b>{money(todayTotal)}</b></div>
     </div>
    </article>
    <AmountCard title={heading+' · hoje'} amount={chosen.day} caption="" detail/>
    <AmountCard title={heading+' do mês'} amount={chosen.actual} primary
      caption={(servicesMode&&services.feesOnly?'Comissões · ':'')+through+(servicesMode&&services.partial?' · Parcial':'')}/>
    <AmountCard title="Tendência mês" amount={chosen.monthly} caption={monthName(month)+(servicesMode&&services.partial?" · Parcial":"")}/>
    <AmountCard title="Tendência ano" amount={chosen.annual}
      caption={chosen.annual.total==null?'Histórico insuficiente':annualYear}/>
    <section className="tx-tile tx-commercial"><h4>Operação comercial <Signal size={15}/></h4><div className="tim-mini-grid"><button type="button" disabled={scoped&&(!scopeReady||scopeNames.length!==1)} onClick={()=>onView('services',{...serviceFilters,store:scoped?scopeNames[0]:serviceFilters.store})}><span>Serviços</span><b>{count(sv?.records)}</b></button><button type="button" disabled={scoped&&(!scopeReady||scopeNames.length!==1)} onClick={()=>onView('stock',{...inventoryFilters,store:scoped?scopeNames[0]:inventoryFilters.store})}><span>Estoque</span><b>{count(st?.quantity)}</b></button><div><span>Liberados</span><b>{count(sv?.released)}</b></div><div><span>Disponíveis</span><b>{count(st?.available_quantity)}</b></div></div></section>
   </section></div>
   {(s.loading||day.loading||(!amounts&&!!month)||v.loading||e.loading||(scoped&&assignment.loading))&&<div className="tf-tim-inline-loading" role="status"><RefreshCw size={14} className="tf-tim-spin"/> Atualizando indicadores</div>}
   {ss&&s.data&&<>
     <div className="tx-reports">
       <DailySales rows={s.data.groups.daily||[]} last={cutoff} partial={partial}/>
       <OperationalIndicators r={s.data}/>
     </div>
   </>}
   {(ss||v.data)&&<div className="tf-tim-grid-2 tim-executive-rankings">
     {ss&&s.data&&<Ranking kind="sales" title="Ranking completo de vendas" rows={s.data.groups.stores||[]} sub={`${(s.data.groups.stores||[]).length} filiais`} limit={Infinity} scrollHeight={520}/>}
     {v.data&&<Ranking kind="services" title="Ranking completo de serviços" rows={v.data.groups.stores||[]} sub={`${(v.data.groups.stores||[]).length} filiais · ${count(sv?.records)} serviços · ${money(sv?.commission_known?sv.commission:null)} em comissões`} limit={Infinity} scrollHeight={520}/>}
   </div>}
   {s.data&&<Ranking kind="sales" title="Ranking de produtos" rows={s.data.groups.products||[]} sub="Top 10 por faturamento" limit={10}/>}
   {v.data&&<div className="tf-tim-grid-wide"><ChartPanel kind="services" rows={v.data.groups.daily||[]} title="Ativações por dia" sub={monthName(month)}/><Mix kind="services" rows={v.data.groups.statuses||[]} title="Status de ativação" share/></div>}
   {e.data&&<Mix kind="stock" rows={e.data.groups.categories||[]} title="Composição do estoque"/>}
   <div className="tf-tim-home-comparison"><span>COMPARATIVOS</span><NovemberComparison key={refresh} year={Number((month || today).slice(0, 4))} metric="Faturamento gerencial TIM" load={loadNovember}/></div>
 </>;
}
export default function TimWorkspace({user,onBack,onLogout}:{user:any;onBack:()=>void;onLogout:()=>void}){
 const [view,setView]=useState<View>(user?.role==='LOJA_TIM'?'sellers':'home'),[collapsed,setCollapsed]=useState(false),[mobile,setMobile]=useState(false),[meta,setMeta]=useState<Metadata|null>(null),[metaError,setMetaError]=useState(''),[refresh,setRefresh]=useState(0),[filters,setFilters]=useState<Filters>({...baseFilter}),[month,setMonth]=useState(''),[year,setYear]=useState(String(new Date().getFullYear())),[yearA,setYearA]=useState(String(new Date().getFullYear()-1)),[custom,setCustom]=useState(false),[from,setFrom]=useState(''),[to,setTo]=useState(''),[page,setPage]=useState(1);
 const [openMenu,setOpenMenu]=useState<'sales'|'stock'|null>(null);
 const stockView=['stock','moves','smart','risk'].includes(view);
 const kind:Kind=view==='services'?'services':stockView?'stock':'sales';
 const go=(v:View,f?:Filters)=>{setView(v);setFilters(f?{...f}:{...baseFilter});setPage(1);setCustom(false);setMobile(false);if(meta&&!['stock','moves','smart','risk','annual'].includes(v)){const k=v==='services'?'services':'sales';if(!meta.datasets[k].periods.some(p=>p.month===month))setMonth(meta.datasets[k].periods[0]?.month||month);}};
 useEffect(()=>{const ac=new AbortController();setMetaError('');timGet<Metadata>('metadata',ac.signal).then(m=>{setMeta(m);const latest=m.datasets.sales.periods[0]?.month||m.datasets.services.periods[0]?.month||'';setMonth(prev=>prev||latest);if(latest){if(!meta){setYear(latest.slice(0,4));setYearA(String(Number(latest.slice(0,4))-1));}setFrom(prev=>prev||`${latest}-01`);setTo(prev=>prev||monthEnd(latest));}}).catch(e=>{if(!isAbort(e))setMetaError(errorText(e));});return()=>ac.abort();},[refresh]);
 const dateFrom=view==='annual'?`${year}-01-01`:custom?from:month?`${month}-01`:'',dateTo=view==='annual'?`${year}-12-31`:custom?to:month?monthEnd(month):'';
 const invalid=kind!=='stock'&&(!dateFrom||!dateTo||dateFrom>dateTo);
 const query=buildQuery(kind,filters,dateFrom,dateTo,page),previousQuery=buildQuery('sales',filters,`${yearA}-01-01`,`${yearA}-12-31`);
 const report=useReport(kind,query,!!meta&&view!=='home'&&view!=='annual'&&view!=='users'&&view!=='sellers'&&view!=='moves'&&view!=='risk'&&view!=='ranking'&&!invalid,refresh),previous=useReport('sales',previousQuery,false,refresh);
 const title=TITLES[view];
 const onFilter=(f:Filters)=>{setFilters(f);setPage(1);};const changeMonth=(v:string)=>{setMonth(v);setPage(1);if(v){setFrom(`${v}-01`);setTo(monthEnd(v));}};
 return <div className="tf-tim-root"><aside className={`tf-tim-sidebar ${collapsed?'collapsed':''} ${mobile?'mobile-open':''}`}><div className="tf-tim-brand"><div className="tf-tim-brand-mark"><img src="/Logotipo_Telefluxo.png" alt="TeleFluxo"/></div>{!collapsed&&<div><strong>TELE<span>FLUXO</span></strong><small>OPERAÇÃO TIM</small></div>}<button className="tf-tim-collapse" aria-label={collapsed?"Expandir menu":"Recolher menu"} onClick={()=>setCollapsed(!collapsed)}>{collapsed?<ChevronRight size={17}/>:<ChevronLeft size={17}/>}</button><button className="tf-tim-mobile-close" aria-label="Fechar menu" onClick={()=>setMobile(false)}><X size={20}/></button></div><div className="tf-tim-nav-label">CENTRAL OPERACIONAL</div><nav>{MENU.filter(m=>!['sellers','annual','moves','smart','risk'].includes(m.id)||user?.role==='LOJA_TIM'&&m.id==='sellers').filter(m=>user?.role==='LOJA_TIM'?m.id==='sellers':m.id!=='users'||(user?.authSource==='TIM_LOCAL'&&user?.role==='GERENTE_TIM')).map(m=>{
 const group=m.id==='sales'?'sales':m.id==='stock'?'stock':null;
 const children: {id:View;name:string;icon:typeof Package}[]=group==='sales'?[{id:'sales',name:'Vendas mensais',icon:ShoppingBag},{id:'annual',name:'Vendas anuais',icon:CalendarDays},{id:'sellers',name:'Lojas e vendedores',icon:Building2},{id:'ranking',name:'Ranking de produtos',icon:BarChart3}]:group==='stock'?[{id:'stock',name:'Visão geral',icon:Package},{id:'moves',name:'Malote e Remanejamento',icon:Truck},{id:'smart',name:'Estoque inteligente',icon:BrainCircuit},{id:'risk',name:'Risco de Ruptura',icon:PackageX}]:[];
 const name=group==='sales'?'Vendas':m.name;
 return <div key={m.id}><button className={view===m.id||children.some(c=>c.id===view)?'active':''} aria-expanded={group?openMenu===group:undefined} title={name} onClick={()=>{if(group){setOpenMenu(openMenu===group?null:group);if(collapsed)setCollapsed(false);}else{setOpenMenu(null);go(m.id);}}}><m.icon size={19}/>{!collapsed&&<span>{name}</span>}{!collapsed&&group&&(openMenu===group?<ChevronDown size={15}/>:<ChevronRight size={15}/>)}</button>{group&&openMenu===group&&children.map(c=><button key={c.id} title={c.name} className={`tf-tim-stock-subnav ${view===c.id?'active':''}`} aria-current={view===c.id?'page':undefined} onClick={()=>go(c.id)}><c.icon size={19}/>{!collapsed&&<span>{c.name}</span>}</button>)}</div>;
 })}</nav><div className="tf-tim-side-bottom">{canReturnToMain(user)&&<button className="tf-tim-back" onClick={onBack} title="Voltar ao TeleFluxo"><ArrowLeft size={18}/>{!collapsed&&<span>Voltar ao TeleFluxo</span>}</button>}<div className="tf-tim-profile"><div className="tf-tim-avatar">{String(user?.name||'T').slice(0,1).toUpperCase()}</div>{!collapsed&&<div><strong>{String(user?.name||'Usuário')}</strong><small>{String(user?.role||'')}</small></div>}<button title="Sair" onClick={onLogout}><LogOut size={17}/></button></div></div></aside>{mobile&&<button className="tf-tim-overlay" aria-label="Fechar navegação" onClick={()=>setMobile(false)}/>}
 <main className="tf-tim-main"><header className="tf-tim-top"><div><button className="tf-tim-hamburger" onClick={()=>{if(window.matchMedia('(max-width: 900px)').matches){setCollapsed(false);setMobile(true);}else setCollapsed(x=>!x);}} aria-label={collapsed?'Expandir menu':'Alternar menu'} title={collapsed?'Expandir menu':'Recolher menu'}>{collapsed?<Menu size={19}/>:<ChevronLeft size={19}/>}</button><span className="tf-tim-breadcrumb">GRUPO TELECEL <ChevronRight size={12}/> <b>TIM</b></span></div><div>{user?.authSource === 'TIM_LOCAL' && user?.role === 'GERENTE_TIM' && <PushNotificationSettings operation="TIM" />}<span className="tf-tim-sync-stamp"><i className={meta?.updated_at?'synced':''}/>{meta?.updated_at?`Vendas atualizadas em ${new Date(meta.updated_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })} (Brasília)`:'Aguardando primeira carga'}</span><button className="tf-tim-secondary" onClick={()=>setRefresh(x=>x+1)}><RefreshCw size={15}/> Atualizar</button></div></header><div className={`tf-tim-content tim-view-${view}`}><div className="tf-tim-pagehead"><div className="tf-tim-pagehead-copy"><div className="tf-tim-section-label"><BarChart3 size={15}/> TELEFLUXO <span className="tf-tim-pagehead-separator">/</span> OPERAÇÃO TIM</div><h1>{view==='home'?`Olá, ${String(user?.name||'').trim().split(/\s+/)[0]||'bem-vindo'}.`:title}</h1>{view==='home'&&<p>Painel executivo de vendas, serviços e estoque</p>}</div>{view==='home'&&meta&&<label className="tf-tim-field tf-tim-home-month"><span>Competência</span><select value={month} onChange={e=>changeMonth(e.target.value)}>{Array.from(new Set([month,...meta.datasets.sales.periods.map(p=>p.month),...meta.datasets.services.periods.map(p=>p.month)])).filter(Boolean).map(m=><option key={m} value={m}>{monthName(m)}</option>)}</select></label>}</div>
 {view==='users' && user?.authSource==='TIM_LOCAL' && user?.role==='GERENTE_TIM'?<TimUserAdmin/>:metaError?<ErrorBox text={metaError} retry={()=>setRefresh(x=>x+1)}/>:!meta?<Loading/>:!meta.updated_at?<Empty text="Nenhuma carga TIM publicada ainda."/>:view==='sellers'?<TimSellers meta={meta} refresh={refresh}/>:view==='ranking'?<TimProductRanking meta={meta} month={month} refresh={refresh}/>:view==='home'?<Overview meta={meta} month={month} refresh={refresh} onView={go} filters={filters} onFilter={onFilter}/>:<>
 {view==='moves'?<div className="tf-tim-filters"><label className="tf-tim-field"><span>Filial</span><select value={filters.store} onChange={e=>onFilter({...filters,store:e.target.value})}><option value="">Todas as filiais</option>{meta.datasets.stock.stores.map(s=><option key={s} value={s}>{storeName(s)}</option>)}</select></label><label className="tf-tim-check"><input type="checkbox" checked={filters.includeChip} onChange={e=>onFilter({...filters,includeChip:e.target.checked})}/>Considerar chip</label></div>:<FiltersBar kind={kind} meta={meta} filters={filters} onChange={onFilter} showDate={!stockView} month={month} setMonth={changeMonth} custom={custom} setCustom={v=>{setCustom(v);setPage(1);}} from={from} setFrom={v=>{setFrom(v);setPage(1);}} to={to} setTo={v=>{setTo(v);setPage(1);}} annual={view==='annual'} year={year} setYear={v=>{setYear(v);setPage(1);}} yearA={yearA} setYearA={setYearA}/>}
 {!['annual','moves','risk','smart'].includes(view)&&!invalid&&<TimExcelButton kind={kind} query={query} enabled={Boolean(report.data?.total)}/> }
 {stockView&&<div className="tf-tim-coverage"><span>Estoque sincronizado em: <b>{meta.stock_updated_at?new Date(meta.stock_updated_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'}):'—'}</b></span></div>}
 {view==='moves'?<TimStockSuggestions key={refresh} store={filters.store} includeChip={filters.includeChip}/>:view==='risk'?<TimStockInsights key={refresh} query={query}/>:view==='annual'?<TimAnnualCompact year={year} previous={yearA} refresh={refresh}/>:invalid?<div className="tf-tim-notice">Selecione um período válido.</div>:report.error?<ErrorBox text={report.error} retry={()=>setRefresh(x=>x+1)}/>:<>
 {report.loading?<Loading/>:null}
 <div className="tf-tim-results" style={{display:report.loading?'none':undefined}}>{report.data&&report.data.kind===kind&&<>{kind!=='stock'?<Coverage periods={report.data.periods} from={dateFrom} to={dateTo}/>:null}<ReactReport key={view} view={view} data={report.data} previous={previous.data} month={month} custom={custom} year={year} yearA={yearA} query={query} setPage={setPage} stockStore={filters.store} onStockStore={store=>onFilter({...filters,store})} stockStores={meta.datasets.stock.stores}/></>}</div></>}
 </>}
 <footer className="tf-tim-footer">TeleFluxo · Operação TIM <span>Fonte: vendas · serviços · estoque</span></footer></div></main></div>;
}
function ReactReport({view,data,previous,month,custom,year,yearA,query,setPage,stockStore,onStockStore,stockStores}:{view:View;data:Report;previous:Report|null;month:string;custom:boolean;year:string;yearA:string;query:string;setPage:(p:number)=>void;stockStore:string;onStockStore:(s:string)=>void;stockStores:string[]}){
 if(view==='smart')return <StockIntelligence rows={data.groups.smart||[]} query={query}/>;
 if(view!=='annual'&&view!=='stock'&&data.total===0)return <Empty/>;
 if(view==='annual')return previous?<Annual current={data} previous={previous} year={year} yearA={yearA} query={query} setPage={setPage}/>:null;
 if(view==='sales')return <MonthlySales r={data} month={month} custom={custom} query={query} setPage={setPage}/>;
 if(view==='services')return <Services r={data} query={query} setPage={setPage}/>;
 return <Stock r={data} query={query} setPage={setPage} store={stockStore} onStore={onStockStore} stores={stockStores}/>;
}
