import {cached,invalidateExecutive,useExecutiveRevision} from './executiveCache';
import { lazy,Suspense,useEffect,useMemo,useState } from 'react';
import { BarChart3, CalendarDays,ChevronRight,Crown,LogOut,Menu,RefreshCw,Wallet,PanelLeftClose,PanelLeftOpen } from 'lucide-react';
import MotorolaWorkspace from './MotorolaWorkspace';
import ContasAPagarDiretoria from './ContasAPagarDiretoria';
import { Landmark } from 'lucide-react';
import { API as TIM_API,timGet } from './tim/timApi';
import { projection as timAnnualProjection } from './tim/TimAnnualCompact';
import type { AnnualResult } from './tim/TimAnnualCompact';
import { brasilToday,formatMoney,motorolaSummary } from '../lib/motorolaApi';
import type {MotorolaSummary} from '../lib/motorolaApi';
import './ExecutiveHomeShell.css';
import './ExecutiveRufinoRefresh.css';

const ExecutiveOperations=lazy(()=>import('./ExecutiveOperations'));
type Props={currentUser:any;view:string;onNavigate:(view:string)=>void;onLogout:()=>void};
type Interval={start:string;end:string};
type SamsungHome={
  success?:boolean;kpis?:{faturamentoMes?:number;tendenciaMes?:number;tendenciaAno?:number};
  stores?:Array<{loja:string;faturamento:number}>;
  salesUpdatedAt?:string;
};
type TimResult={
  summary?:{revenue?:number|null};
  burstStatus?:'loaded'|'missing'|'partial'|'unsupported';
  groups?:{stores?:Array<{name:string;revenue?:number}>};
};
type Brand='Samsung'|'TIM'|'Motorola';
type Snapshot={revenue:number|null;complete:boolean;stores:Array<{name:string;value:number;brand:Brand}>;note?:string;updatedAt?:string|null};
type PeriodGroup={samsung:Snapshot;tim:Snapshot;motorola:Snapshot};
const empty=(note:string):Snapshot=>({revenue:null,complete:false,stores:[],note});
const money=(n:number|null)=>n===null?'Pendente':formatMoney(n);
const pct=(n:number|null)=>n==null?'—':`${n.toLocaleString('pt-BR',{maximumFractionDigits:1})}%`;
const dayIso=brasilToday;
const monthInterval=(today:string):Interval=>({start:today.slice(0,7)+'-01',end:today});
const daysBetween=(a:string,b:string)=>Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000)+1;
function periodLabel(period:Interval){
  return period.start===period.end?period.start.split('-').reverse().join('/'):period.start.split('-').reverse().join('/')+' – '+period.end.split('-').reverse().join('/');
}
async function getSamsung(userId:string,range:Interval):Promise<Snapshot&{monthlyTrend?:number;annualTrend?:number}>{
  const params=new URLSearchParams({userId,startDate:range.start,endDate:range.end});
  const response=await fetch(`${TIM_API}/api/home/resumo?${params}`,{cache:'no-store'});
  const data=await response.json().catch(()=>({})) as SamsungHome &{error?:string};
  if(!response.ok||data.success===false)throw new Error(data.error||'Não foi possível consultar Samsung');
  const actual=data.kpis?.faturamentoMes;
  if(typeof actual!=='number'||!Number.isFinite(actual))throw new Error('Samsung sem total válido neste período.');
  return {revenue:actual,complete:true,
    stores:(data.stores||[]).filter(row=>Number.isFinite(row.faturamento)).map(row=>({name:row.loja,value:row.faturamento,brand:'Samsung'})),
    updatedAt:data.salesUpdatedAt,monthlyTrend:data.kpis?.tendenciaMes,annualTrend:data.kpis?.tendenciaAno};
}
async function getTim(range:Interval):Promise<Snapshot>{
  const params=new URLSearchParams({kind:'sales',from:range.start,to:range.end,page:'1',size:'1'});
  const data=await timGet<TimResult>(`report?${params.toString()}`);
  const total=data.summary?.revenue;
  if(typeof total!=='number'||!Number.isFinite(total))
    return empty('Faturamento TIM indisponível ou ainda não importado para o período.');
  const stores=(data.groups?.stores||[])
    .filter(row=>Number.isFinite(row.revenue))
    .map(row=>({name:row.name,value:Number(row.revenue||0),brand:'TIM' as Brand}));
  return {revenue:total,complete:true,stores,note:'Faturamento'};
}
async function getMotorola(range:Interval):Promise<Snapshot>{
  const result:MotorolaSummary=await motorolaSummary(range.start,range.end);
  return {
    revenue:result.revenue,
    complete:result.complete,
    stores:[], // A Motorola ainda não possui cadastros por loja.
    note:result.complete?'Informação manual confirmada':(result.asOf?`Atualizada até ${result.asOf.split('-').reverse().join('/')}; parcial`:'Aguardando lançamento manual'),
    updatedAt:result.updatedAt,
  };
}
function getSum(group:PeriodGroup){
  const available=[group.samsung,group.tim,group.motorola].filter(snapshot=>snapshot.complete&&snapshot.revenue!==null);
  const full=available.length===3;
  return {total:available.length?available.reduce((t,s)=>t+(s.revenue||0),0):null,full,availableCount:available.length};
}
const brandList:Brand[]=['Samsung','TIM','Motorola'];
const colors:Record<Brand,string>={Samsung:'#002198',TIM:'#2477e4',Motorola:'#ed6a24'};
function parseResult<T>(result:PromiseSettledResult<T>,name:string):T|Error{
  return result.status==='fulfilled'?result.value:new Error(`${name}: ${result.reason instanceof Error?result.reason.message:String(result.reason)}`);
}
function snapshotOrEmpty(result:Snapshot|Error):Snapshot{return result instanceof Error?empty(result.message):result;}

export default function ExecutiveHomeShell({currentUser,view,onNavigate,onLogout}:Props){
  const [operations,setOperations]=useState(String(currentUser?.department||"").trim().toUpperCase()==="PERFIL_PRESIDENCIA");
  const today=dayIso();
  const currentMonth=monthInterval(today);
  const [mode,setMode]=useState<'today'|'month'|'custom'>('month');
  const [customFrom,setCustomFrom]=useState(currentMonth.start);
  const [customTo,setCustomTo]=useState(today);
  const [activeCustom,setActiveCustom]=useState<Interval>(currentMonth);
  const [mobileOpen,setMobileOpen]=useState(false);
  // Exibição do menu usa o perfil existente. Proteção dos dados continua no backend.
  const financeAllowed=String(currentUser?.department||'').trim().toUpperCase()==='PERFIL_PRESIDENCIA';
  const [sidebarCollapsed,setSidebarCollapsed]=useState(false);
  const version=useExecutiveRevision();
  const [loading,setLoading]=useState(true);
  const [warnings,setWarnings]=useState<string[]>([]);
  const [todayData,setTodayData]=useState<PeriodGroup|null>(null);
  const [monthData,setMonthData]=useState<PeriodGroup|null>(null);
  const [periodData,setPeriodData]=useState<PeriodGroup|null>(null);
  const [samsungMonthlyTrend,setSamsungMonthlyTrend]=useState<number|null>(null);
  const [samsungAnnualTrend,setSamsungAnnualTrend]=useState<number|null>(null);
  const [timAnnualTrend,setTimAnnualTrend]=useState<number|null>(null);
  const [motorolaAnnual,setMotorolaAnnual]=useState<MotorolaSummary|null>(null);
  const selectedRange=useMemo<Interval>(()=>mode==='today'?{start:today,end:today}:mode==='month'?currentMonth:activeCustom,
    [mode,today,currentMonth.start,currentMonth.end,activeCustom.start,activeCustom.end]);
  useEffect(()=>{
    if(view!=='executive_home'||operations)return;
    let alive=true;setLoading(true);setWarnings([]);
    const promises=new Map<string,Promise<[Snapshot,Snapshot,Snapshot]>>();
    const fetchRange=(range:Interval)=>{
      const key=`${range.start}|${range.end}`;
      if(!promises.has(key)){
        promises.set(key,Promise.allSettled([
          getSamsung(String(currentUser?.id||''),range),
          getTim(range),
          getMotorola(range),
        ]).then(results=>[
          snapshotOrEmpty(parseResult(results[0],'Samsung')),
          snapshotOrEmpty(parseResult(results[1],'TIM')),
          snapshotOrEmpty(parseResult(results[2],'Motorola')),
        ] as [Snapshot,Snapshot,Snapshot]));
      }
      return promises.get(key)!;
    };
    cached(String(currentUser.id),JSON.stringify(["home",today,selectedRange]),()=>Promise.all([
      fetchRange({start:today,end:today}),
      fetchRange(currentMonth),
      fetchRange(selectedRange),
      motorolaSummary(today.slice(0,4)+'-01-01',today).catch(()=>null),
      // Mesma projeção usada na TIM para "Tendência".
      // A API anual já consolida histórico e operação atual, sem duplicar meses.
      timGet<AnnualResult>(`annual/summary?year=${today.slice(0,4)}&previous=${Number(today.slice(0,4))-1}`)
        .then(result=>timAnnualProjection(result.current,'revenue'))
        .catch(()=>null),
    ]),([d,m,p,a])=>!!a&&[...d,...m,...p].every(x=>x.revenue!=null)).then(([d,m,p,annual,timProjection])=>{
      if(!alive)return;
      setTodayData({samsung:d[0],tim:d[1],motorola:d[2]});
      setMonthData({samsung:m[0],tim:m[1],motorola:m[2]});
      setPeriodData({samsung:p[0],tim:p[1],motorola:p[2]});
      setMotorolaAnnual(annual);
      const samsungTrend=m[0] as Snapshot&{monthlyTrend?:number;annualTrend?:number};
      setSamsungMonthlyTrend(typeof samsungTrend.monthlyTrend==='number'?samsungTrend.monthlyTrend:null);
      setSamsungAnnualTrend(typeof samsungTrend.annualTrend==='number'&&Number.isFinite(samsungTrend.annualTrend)?samsungTrend.annualTrend:null);
      setTimAnnualTrend(typeof timProjection==='number'&&Number.isFinite(timProjection)?timProjection:null);
      const notes=[...d,...m,...p].filter(item=>!item.complete).map(item=>item.note).filter(Boolean) as string[];
      setWarnings([...new Set(notes)]);
    }).catch(err=>{if(alive)setWarnings([err instanceof Error?err.message:'Falha ao carregar resumo executivo.'])})
    .finally(()=>{if(alive)setLoading(false);});
    return()=>{alive=false};
  },[operations,view,currentUser?.id,today,currentMonth.start,currentMonth.end,selectedRange.start,selectedRange.end,version]);
  const applyCustom=()=>{
    if(customFrom>customTo||customTo>today||daysBetween(customFrom,customTo)>366)return;
    setActiveCustom({start:customFrom,end:customTo});setMode('custom');
  };
  const selected=periodData?getSum(periodData):{total:null,full:false,availableCount:0};
  const daily=todayData?getSum(todayData):{total:null,full:false,availableCount:0};
  const monthly=monthData?getSum(monthData):{total:null,full:false,availableCount:0};
  const firstName=String(currentUser?.name||'Rufino').trim().split(/\s+/)[0];
  const ranking=periodData?brandList.flatMap(brand=>periodData[brand.toLowerCase() as keyof PeriodGroup].stores)
    .sort((a,b)=>b.value-a.value).slice(0,5):[];
  const activeOps=periodData?brandList.map(brand=>{
    const item=periodData[brand.toLowerCase() as keyof PeriodGroup];
    const percent=item.complete&&item.revenue!=null&&selected.total!==null&&selected.total>0?(item.revenue/selected.total)*100:null;
    return {brand,...item,percent};
  }):[];
  const monthProjection=monthly.full&&monthly.total!==null?
    (monthly.total/Number(today.slice(8,10)))*new Date(Number(today.slice(0,4)),Number(today.slice(5,7)),0).getDate():null;
  // Samsung: tendência anual oficial existente no módulo Samsung.
  // TIM: a mesma função de projeção anual de Faturamento já usada no módulo TIM.
  // Motorola: único cálculo novo, usando o acumulado anual manual até a data informada.
  // Os três resultados se somam somente quando todos estiverem disponíveis.
  const annualStart=`${today.slice(0,4)}-01-01`;
  const annualEnd=`${today.slice(0,4)}-12-31`;
  const motorolaAsOf=motorolaAnnual?.asOf??null;
  const motorolaAnnualTrend=motorolaAnnual?.method==='annual'&&
    typeof motorolaAnnual.revenue==='number'&&Number.isFinite(motorolaAnnual.revenue)&&
    motorolaAsOf!==null&&motorolaAsOf>=annualStart&&motorolaAsOf<=today
      ? Math.round(motorolaAnnual.revenue*daysBetween(annualStart,annualEnd)/daysBetween(annualStart,motorolaAsOf)*100)/100
      : null;
  const annualParts=[
    {label:'Samsung',value:samsungAnnualTrend},
    {label:'TIM',value:timAnnualTrend},
    {label:'Motorola',value:motorolaAnnualTrend},
  ];
  const annualReady=annualParts.every(item=>typeof item.value==='number'&&Number.isFinite(item.value));
  const annualProjection=annualReady?Math.round(annualParts.reduce((sum,item)=>sum+(item.value??0),0)*100)/100:null;
  const annualNote=annualReady
    ? 'Samsung + TIM + Motorola'
    : `Aguardando: ${annualParts.filter(item=>typeof item.value!=='number'||!Number.isFinite(item.value)).map(item=>item.label).join(', ')}`;
  const select=(next:'executive_home'|'samsung'|'tim'|'motorola'|'financeiro_diretoria')=>{setMobileOpen(false);setOperations(financeAllowed);onNavigate(next);};
  return <div className={`exec-shell exec-shell--rufino${sidebarCollapsed?' exec-shell--collapsed':''}`}>
    <aside className={`exec-sidebar${mobileOpen?' show':''}`} aria-label="Menu da Presidência">
      <div className="exec-sidebar-head">
        <button className="exec-sidebar-brand" type="button" title="Voltar à Home Executiva" onClick={()=>select('executive_home')}>
          <img src="/Logotipo_Telefluxo.png" alt="TeleFluxo"/>
          <span className="exec-sidebar-wordmark"><strong>TELE<span>FLUXO</span></strong><small>GRUPO TELECEL</small></span>
        </button>
        <button className="exec-collapse-toggle" type="button"
          onClick={()=>setSidebarCollapsed(v=>!v)}
          title={sidebarCollapsed?'Expandir menu':'Ocultar menu'}
          aria-label={sidebarCollapsed?'Expandir menu lateral':'Recolher menu lateral'}
          aria-expanded={!sidebarCollapsed}>
          {sidebarCollapsed?<PanelLeftOpen size={17}/>:<PanelLeftClose size={17}/>}
        </button>
      </div>
      <nav aria-label="Operações do Grupo Telecel">
        <p className="exec-sidebar-title">OPERAÇÕES</p>
        {(['Samsung','TIM','Motorola'] as Brand[]).map(brand=><button
          key={brand} type="button" title={`Abrir ${brand}`}
          className={`exec-nav-brand${view===brand.toLowerCase()?' active':''}`}
          onClick={()=>select(brand.toLowerCase() as 'samsung'|'tim'|'motorola')}>
          <span className={`exec-sidebar-brand-image exec-sidebar-brand-image--${brand.toLowerCase()}`}>
            <span className="tf-fin-menu-text">{brand}</span>
          </span>
          <span className="exec-nav-brand-fallback">{brand}</span>
          <ChevronRight className="exec-nav-chevron" size={15}/>
        </button>)}
        {financeAllowed&&<>
          <div className="exec-menu-divider"/>
          <p className="exec-sidebar-title">DIRETORIA</p>
          <button type="button" title="Contas a Pagar"
            className={`exec-nav-finance${view==='financeiro_diretoria'?' active':''}`}
            onClick={()=>select('financeiro_diretoria')}>
            <Landmark size={17}/>
            <span className="exec-nav-title">Contas a Pagar</span>
            <ChevronRight className="exec-nav-chevron" size={15}/>
          </button>
        </>}
      </nav>
      <div className="exec-sidebar-bottom">
        <span className="exec-user-avatar" aria-hidden="true">{String(currentUser?.name||'R').slice(0,1).toUpperCase()}</span>
        <div className="exec-user-info"><span>{String(currentUser?.name||'Presidência')}</span><small>Visão da Presidência</small></div>
        <button onClick={onLogout} type="button" title="Sair"><LogOut size={17}/></button>
      </div>
    </aside>
    {mobileOpen&&<button className="exec-sidebar-backdrop" aria-label="Fechar menu" onClick={()=>setMobileOpen(false)}/>}
    <section className="exec-body">
      <div className="exec-topbar"><button className="exec-mobile-menu" type="button" onClick={()=>setMobileOpen(true)} aria-label="Abrir operações"><Menu size={22}/></button>
        <button className="exec-home-link" type="button" onClick={()=>select('executive_home')}>Grupo Telecel · Home Executiva</button>
        <div className="exec-topright"><Crown size={15}/> Visão executiva</div>
      </div>
      {view==='motorola'?<MotorolaWorkspace currentUser={currentUser} readonly onBack={()=>select('executive_home')}/>
      :view==='financeiro_diretoria'?<ContasAPagarDiretoria onHome={()=>select('executive_home')}/>
      :operations&&financeAllowed?<Suspense fallback={<main className="exec-content">Carregando operações…</main>}><ExecutiveOperations key={String(currentUser.id)} userId={String(currentUser.id)} today={today} name={firstName} back={()=>setOperations(false)}/></Suspense>
      :<main className="exec-content">
        <header className="exec-header">
          <div><span className="exec-eyebrow">GRUPO TELECEL · DIRETORIA</span><h1>Olá, {firstName}.</h1>
            <p>Grupo Telecel · Desempenho consolidado das operações</p></div>
          <button className="exec-refresh" type="button" onClick={invalidateExecutive}><RefreshCw size={15}/> Atualizar</button>
        </header>
        {financeAllowed&&<div className="exec-segment" style={{justifySelf:'start'}}><button type="button" className="active" aria-current="page">Hoje e intervalo</button><button type="button" onClick={()=>setOperations(true)}><BarChart3 size={16}/> Visão geral</button></div>}
        <div className="exec-toolbar">
          <div className="exec-segment" aria-label="Período de análise">
            <button type="button" className={mode==='today'?'active':''} onClick={()=>setMode('today')}><CalendarDays size={15}/> Hoje</button>
            <button type="button" className={mode==='month'?'active':''} onClick={()=>setMode('month')}><CalendarDays size={15}/> Este mês</button>
          </div>
          <div className="exec-custom"><label>De <input type="date" max={today} value={customFrom} onChange={e=>setCustomFrom(e.target.value)}/></label>
            <label>Até <input type="date" max={today} value={customTo} onChange={e=>setCustomTo(e.target.value)}/></label>
            <button type="button" onClick={applyCustom} disabled={!customFrom||!customTo||customFrom>customTo||customTo>today||daysBetween(customFrom,customTo)>366}>Aplicar período</button>
          </div>
        </div>
        <div className="exec-stamp"><span><CalendarDays size={13}/> Período dos rankings: {periodLabel(selectedRange)}</span>
          {loading&&<span><RefreshCw size={13} className="exec-spinning"/> Consultando fontes...</span>}</div>
        <div className="exec-kpis">
          <article><div><span>FATURAMENTO DO DIA</span><CalendarDays size={19}/></div><strong>{money(daily.total)}</strong><small>{daily.full?'Samsung + TIM + Motorola':'Consolidado parcial · confira operações'}</small></article>
          <article><div><span>FATURAMENTO DO MÊS</span><Wallet size={19}/></div><strong>{money(monthly.total)}</strong><small>{monthly.full?'Acumulado do mês':'Consolidado parcial · confira operações'}</small></article>
          <article><div><span>TENDÊNCIA MÊS</span><BarChart3 size={19}/></div><strong>{money(monthProjection)}</strong><small>{monthProjection!=null?'Estimativa linear baseada no mês atual':`Aguardando as três operações${samsungMonthlyTrend!==null?' · Samsung disponível':''}`}</small></article>
          <article><div><span>TENDÊNCIA ANO</span><BarChart3 size={19}/></div><strong>{annualProjection===null?'—':formatMoney(annualProjection)}</strong><small>{annualNote}</small></article>
        </div>
        <section className="exec-surface">
          <div className="exec-surface-head"><div><span>OPERAÇÕES</span><h2>Faturamento por operação</h2><p>Valores reais no período de {periodLabel(selectedRange)}</p></div>
            <b className={selected.full?'exec-complete':'exec-partial'}>{selected.full?'Consolidado completo':'Dados parciais'}</b></div>
          <div className="exec-operations">
            {activeOps.map(item=><button type="button" onClick={()=>select(item.brand==='Samsung'?'samsung':item.brand==='TIM'?'tim':'motorola')} className="exec-operation" aria-label={`Abrir operação ${item.brand}`} key={item.brand}>
              <div className="exec-operation-top"><span className="executive-brand-name">{item.brand}</span>{item.brand==='Motorola'&&<small>Manual</small>}</div>
              <strong>{money(item.revenue)}</strong>
              <p>{item.complete?(item.percent===null?'Sem participação calculável':`${pct(item.percent)} do total informado`):item.revenue===null?'Aguardando dados':item.note||'Dados parciais'}</p>
              {item.brand==='Motorola'&&<small className="exec-moto-annual">Ano Motorola (manual): {money(motorolaAnnual?.revenue??null)}{motorolaAnnual&&!motorolaAnnual.complete?' · parcial':''}</small>}
              <div className="exec-track"><span style={{width:`${item.percent||0}%`,backgroundColor:colors[item.brand]}}/></div>
            </button>)}
          </div>
        </section>
        <div className="exec-lower">
          <section className="exec-surface exec-ranked"><div className="exec-surface-head"><div><span>DESTAQUES</span><h2>Ranking de lojas</h2><p>Samsung e TIM · {periodLabel(selectedRange)}</p></div></div>
            <div className="exec-ranked-list">{ranking.length?ranking.map((item,i)=><div key={`${item.brand}-${item.name}-${i}`}><span>{i+1}</span><div><strong>{item.name}</strong><small>{item.brand}</small></div><b>{formatMoney(item.value)}</b></div>):<p>Sem dados por loja disponíveis neste período.</p>}</div>
            <small className="exec-footnote">O ranking lista apenas operações com faturamento por loja (Samsung e TIM).</small>
          </section>
          <section className="exec-surface exec-composition"><div className="exec-surface-head"><div><span>PARTICIPAÇÃO</span><h2>Distribuição do faturamento</h2><p>Proporção entre as operações com dados</p></div></div>
            {selected.total!==null&&selected.total>0?<div className="exec-donut-row">
              <div className="exec-donut" style={{background:`conic-gradient(#002198 0% ${activeOps[0]?.percent||0}%, #2477e4 ${activeOps[0]?.percent||0}% ${(activeOps[0]?.percent||0)+(activeOps[1]?.percent||0)}%, #ed6a24 ${(activeOps[0]?.percent||0)+(activeOps[1]?.percent||0)}% 100%)`}}>
                <div><strong>{formatMoney(selected.total)}</strong><span>{selected.full?'Grupo Telecel':'Subtotal parcial'}</span></div></div>
              <div className="exec-legend">{activeOps.map(item=><div key={item.brand}><i style={{backgroundColor:colors[item.brand]}}/><span>{item.brand}</span><b>{pct(item.percent)}</b></div>)}</div>
            </div>:<p className="exec-no-data">Nenhum valor consolidado disponível.</p>}
          </section>
        </div>
        {warnings.length>0&&<details className="exec-alerts"><summary>Fontes que precisam de atenção ({warnings.length})</summary>{warnings.slice(0,4).map((warning,i)=><p key={i}>{warning}</p>)}</details>}
      </main>}
    </section>
  </div>;
}

