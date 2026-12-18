import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, Sparkles, X } from 'lucide-react';
import { type ComparativoNovosCampos } from '../utils/comparativoCalculos';
import { getClarkGiro, getClarkCurrentScenario, simulateClarkGiro } from '../utils/comparativoGiro';
import { buildClarkAlerts, clarkRowKey, type ClarkAlert } from '../utils/comparativoClark';

export type MarketSnapshot = {
  storeName?: string;
  marketStoreName?: string;
  marketPrice?: number | null;
  differenceToTelecel?: number | null;
};

export type AnalysisDisplayRow = ComparativoNovosCampos & {
  custoTotalEstoque?: number;
  tipoPromocao?: string;
  rowKey?: string;
  descricao: string;
  referencia?: string;
  precoSamsung: number;
  precoTelecel: number;
  totalDescontoTelecel: number;
  descontoRebate: number;
  descontoTradeIn: number;
  descontoBogo: number;
  descontoSip: number;
  descontoGeral: number;
  totalDesconto: number;
  precoPromocional: number;
  qtdEstoque: number;
  custoMedioEstoque: number;
  margemEstoque: number | null;
  novoCustoMedio: number | null;
  margemPrice: number | null;
  qtdVendida: number;
  priceRebate: number;
  priceTradeIn: number;
  priceBogo: number;
  priceSip: number;
  ofertaAtual: number;
  status: string;
  descTelecelInput?: string;
  periodo?: string;
  refCampanha?: string;
  campanha?: string;
  modeloPdf?: string;
  basicModel?: string;
  lojas?: string;
  verbaUnitaria?: number;
  verbaTotal?: number;
};

// Identificador do modelo revisado, independentemente da aba Com/Sem Ofertas.
export const analysisReviewKey = (row: Pick<AnalysisDisplayRow, 'descricao' | 'referencia'>): string =>
  `${String(row.referencia || '').trim().toUpperCase()}|${String(row.descricao || '').trim().toUpperCase()}`;

type Props = {
  rows: AnalysisDisplayRow[];
  contextRows?: AnalysisDisplayRow[];
  comCreditoImposto?: boolean;
  onCreditoImpostoChange?: (value: boolean) => void;
  editable: boolean;
  online: Record<string, MarketSnapshot>;
  reviewedKeys: ReadonlySet<string>;
  onToggleReviewed: (row: AnalysisDisplayRow) => void;
  onEditTelecel: (row: AnalysisDisplayRow, value: string) => void;
  onBlurTelecel: (row: AnalysisDisplayRow) => void;
};

type FieldKey = keyof AnalysisDisplayRow | 'online' | 'concorrente' | 'lojaConcorrente' | 'creditoImposto';
type Kind = 'money' | 'pct' | 'qty' | 'text';
type Column = { key: FieldKey; label: string; group: string; kind: Kind; width: number; header: string; headerText?: string; body?: string; bodyText?: string };
const navy = '#003366';
const gray = '#D9D9D9';
const blue = '#4F81BD';
const green = '#CCFFCC';
const yellow = '#FFFFCC';
const orange = '#F79646';

const executiveKeys = new Set<FieldKey>(['descricao','precoSamsungPriceList','precoTelecel','precoRebateSamsung','totalDescontoTelecel','totalDesconto','precoPromocional','qtdEstoque','margemCustoPriceList','totalPrice','onlineMaisBarato','online']);

// Ordem e paleta da montagem. As 45 colunas permanecem na mesma tabela.
const allColumns: Column[] = [
  {key:'descricao',label:'Descrição',group:'Produto',kind:'text',width:242,header:gray},
  {key:'categoria',label:'Categoria',group:'Produto',kind:'text',width:120,header:gray,bodyText:'#C00000'},
  {key:'referencia',label:'Referência',group:'Produto',kind:'text',width:105,header:gray},
  {key:'precoSamsung',label:'Samsung original',group:'Preços',kind:'money',width:100,header:gray},
  {key:'precoSamsungPriceList',label:'Samsung Price List',group:'Preços',kind:'money',width:108,header:blue,headerText:'#FFFFFF'},
  {key:'percentualPix',label:'% tabela PIX',group:'Preços',kind:'pct',width:85,header:'#FDE9D9',body:'#FDE9D9',headerText:'#C0504D'},
  {key:'precoTelecel',label:'Preço Telecel',group:'Preços',kind:'money',width:100,header:green,body:green},
  {key:'precoRebateSamsung',label:'Preço rebate Samsung',group:'Preços',kind:'money',width:108,header:gray},
  {key:'totalDescontoTelecel',label:'Desc. Telecel',group:'Descontos',kind:'money',width:124,header:green,body:green,bodyText:'#C00000'},
  {key:'descontoRebate',label:'Desc. Rebate',group:'Descontos',kind:'money',width:100,header:'#99CCFF',body:'#99CCFF'},
  {key:'descontoTradeIn',label:'Desc. Trade In',group:'Descontos',kind:'money',width:100,header:'#99CCFF',body:'#99CCFF'},
  {key:'descontoBogo',label:'Desc. Bogo',group:'Descontos',kind:'money',width:100,header:'#99CCFF',body:'#99CCFF'},
  {key:'descontoSip',label:'Desc. SIP',group:'Descontos',kind:'money',width:100,header:'#99CCFF',body:'#99CCFF'},
  {key:'descontoGeral',label:'Descontos Gerais',group:'Descontos',kind:'money',width:100,header:'#99CCFF',body:'#99CCFF'},
  {key:'totalDesconto',label:'Total desconto',group:'Promoção',kind:'money',width:104,header:yellow,body:yellow,bodyText:'#C00000'},
  {key:'precoPromocional',label:'Preço final',group:'Promoção',kind:'money',width:106,header:yellow,body:yellow,bodyText:'#C00000'},
  {key:'tipoPromocao',label:'Promoção / vigência',group:'Promoção',kind:'text',width:200,header:'#99CCFF',body:'#FFCC00'},
  {key:'qtdEstoque',label:'Qtd. estoque',group:'Estoque e margens',kind:'qty',width:76,header:gray},
  {key:'custoTotalEstoque',label:'Custo total estoque',group:'Estoque e margens',kind:'money',width:128,header:gray},
  {key:'custoMedioEstoque',label:'Custo médio',group:'Estoque e margens',kind:'money',width:100,header:gray},
  {key:'margemEstoque',label:'Margem estoque',group:'Estoque e margens',kind:'pct',width:90,header:gray},
  {key:'margemEstoqueVariavel',label:'Margem estoque variável',group:'Estoque e margens',kind:'pct',width:112,header:blue,headerText:'#FFFFFF'},
  {key:'novoCustoMedio',label:'Novo custo médio',group:'Estoque e margens',kind:'money',width:110,header:'#FFFF99'},
  {key:'margemPrice',label:'Margem Price',group:'Estoque e margens',kind:'pct',width:90,header:'#FFFF99'},
  {key:'margemCustoPriceList',label:'Margem custo Price List',group:'Estoque e margens',kind:'pct',width:112,header:blue,headerText:'#FFFFFF'},
  {key:'creditoImposto',label:'Crédito Imposto',group:'Estoque e margens',kind:'pct',width:118,header:'#087F5B',headerText:'#FFFFFF',body:'#E1F5E9',bodyText:'#065F46'},
  {key:'targetRebate',label:'Target rebate',group:'Targets',kind:'qty',width:100,header:'#FBD4B4'},
  {key:'disponivelRebate',label:'Disponível rebate',group:'Targets',kind:'qty',width:100,header:'#FBD4B4',headerText:'#C00000'},
  {key:'targetTradeIn',label:'Target Trade In',group:'Targets',kind:'qty',width:100,header:'#B6DDE8'},
  {key:'disponivelTradeIn',label:'Disponível Trade In',group:'Targets',kind:'qty',width:100,header:'#B6DDE8',headerText:'#C00000'},
  {key:'targetBogo',label:'Target Bogo',group:'Targets',kind:'qty',width:100,header:'#CCC0D9'},
  {key:'disponivelBogo',label:'Disponível Bogo',group:'Targets',kind:'qty',width:100,header:'#CCC0D9'},
  {key:'targetSip',label:'Target SIP',group:'Targets',kind:'qty',width:100,header:'#FFCC00'},
  {key:'disponivelSip',label:'Disponível SIP',group:'Targets',kind:'qty',width:100,header:'#FFCC00'},
  {key:'totalTarget',label:'Total target',group:'Targets',kind:'qty',width:100,header:'#FFCC00'},
  {key:'qtdVendida',label:'Qtd. vendida (1 mês)',group:'Targets',kind:'qty',width:100,header:'#003366',headerText:'#FFFFFF',bodyText:'#0000FF'},
  {key:'priceRebate',label:'Price Rebate',group:'Investimentos',kind:'money',width:95,header:'#EBF1DE'},
  {key:'priceTradeIn',label:'Price TradeIn',group:'Investimentos',kind:'money',width:95,header:'#EBF1DE'},
  {key:'priceBogo',label:'Price Bogo',group:'Investimentos',kind:'money',width:95,header:'#EBF1DE'},
  {key:'priceSip',label:'Price Sip',group:'Investimentos',kind:'money',width:95,header:'#EBF1DE'},
  {key:'totalPrice',label:'Total Price',group:'Investimentos',kind:'money',width:90,header:'#EBF1DE'},
  {key:'ofertaAtual',label:'Oferta atual',group:'Oferta',kind:'money',width:100,header:'#92D050'},
  {key:'status',label:'Status da oferta',group:'Oferta',kind:'text',width:100,header:gray,bodyText:'#0000FF'},
  {key:'sugestaoSsg',label:'Sugestão SSG',group:'Oferta',kind:'money',width:110,header:'#92D050'},
  {key:'onlineMaisBarato',label:'Online mais barato',group:'Mercado',kind:'money',width:100,header:orange},
  {key:'online',label:'Dif. concorrente 12x',group:'Mercado',kind:'money',width:116,header:orange},
  // Colunas adicionais do mercado, sem o grupo de dados complementares.
  {key:'concorrente',label:'Menor concorrente 12x',group:'Mercado',kind:'money',width:115,header:orange},
  {key:'lojaConcorrente',label:'Loja concorrente',group:'Mercado',kind:'text',width:150,header:orange},
];
const groupColors: Record<string,string> = {Produto:gray,Preços:gray,Descontos:'#99CCFF',Promoção:yellow,'Estoque e margens':gray,Targets:'#FBD4B4',Investimentos:'#EBF1DE',Oferta:'#92D050',Mercado:orange};

const numeric = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// Simulação visual: acrescenta 15% da própria margem, não 15 pontos percentuais.
const margemComCreditoImposto = (row: AnalysisDisplayRow): number | null =>
  numeric(row.margemCustoPriceList) ? row.margemCustoPriceList * 1.15 : null;
const fmt = (v: unknown, kind: Kind) => {
  if (v === null || v === undefined || v === '') return '—';
  if (kind === 'text') return String(v);
  if (!numeric(v)) return '—';
  if (kind === 'money') return v.toLocaleString('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:2,maximumFractionDigits:2});
  if (kind === 'pct') return (v*100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})+'%';
  return v.toLocaleString('pt-BR');
};
const getMarket = (row:AnalysisDisplayRow, online:Record<string,MarketSnapshot>) => {
  const snapshot=row.rowKey?online[row.rowKey]:undefined;
  const live=snapshot?.marketPrice;
  const competitor=numeric(live)&&live>0?live:numeric(row.menorPrecoMercado)&&row.menorPrecoMercado>0?row.menorPrecoMercado:null;
  return { competitor, store:snapshot?.marketStoreName, difference:competitor!==null&&numeric(row.precoPromocional)&&row.precoPromocional>0?competitor-row.precoPromocional:null };
};
const alertColors: Record<ClarkAlert['level'],string> = {
  danger:'border-red-200 bg-red-50 text-red-900',
  warning:'border-amber-200 bg-amber-50 text-amber-900',
  opportunity:'border-blue-200 bg-blue-50 text-blue-900',
};

// Monta a análise apenas quando o comentário do modelo é aberto.
function ClarkGiroPanel({row,competitor}:{row:AnalysisDisplayRow;competitor:number|null}){
  const giro=getClarkGiro(row);
  const current=getClarkCurrentScenario(row);
  const [draft,setDraft]=useState<string|null>(null);
  const inputId=React.useId();
  const price=draft===null?current?.price??NaN:(/^\d+(?:[,.]\d{1,2})?$/.test(draft.trim())?Number(draft.trim().replace(',','.')):NaN);
  const result=simulateClarkGiro(row,price);
  const reais=(n:number|null)=>fmt(n,'money');
  const unidades=(n:number|null)=>n===null?'—':fmt(n,'qty')+' un.';
  const setPrice=(n:number)=>setDraft(n.toFixed(2).replace('.',','));
  return <section className="mt-2 space-y-2 rounded-md border border-blue-200 bg-blue-50/40 p-2 text-[11px]">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <strong className="text-[#003366]">Giro e simulação comercial</strong>
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">Último mês · ≈30 dias</span>
    </div>
    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
      {[
        ['Vendas registradas',giro.sales===0?'0*':unidades(giro.sales)],
        ['Estoque do comparativo',unidades(giro.stock)],
        ['Média diária',giro.daily!==null?giro.daily.toLocaleString('pt-BR',{maximumFractionDigits:2})+' un.':'—'],
        ['Cobertura estimada',giro.coverage!==null?Math.round(giro.coverage).toLocaleString('pt-BR')+' dias':'—'],
      ].map(([label,value])=><div key={label} className="rounded border border-slate-200 bg-white p-1.5"><div className="text-[10px] text-slate-500">{label}</div><div className="mt-0.5 font-bold text-[#003366]">{value}</div></div>)}
    </div>
    {giro.sales===0&&<p className="text-[10px] text-amber-800">* Sem giro positivo informado. O zero também pode representar ausência de dados; confirme a origem antes de decidir.</p>}
    {giro.referenceUnits!==null&&giro.referenceUnits>0&&<div className="rounded border border-blue-100 bg-white p-1.5">Ritmo de referência: <strong>{unidades(giro.referenceUnits)}</strong> no próximo mês, se o giro se mantiver, sem reposição.{giro.stock!==null&&giro.sales!==null&&giro.stock<giro.sales?' Limitado pelo estoque registrado.':''}</div>}
    {!current?<p className="text-[10px] leading-relaxed text-slate-600">Simulação financeira indisponível: requer comparativo v2, preço, custo e estoque válidos.</p>:<>
      <div>
        <label htmlFor={inputId} className="block font-semibold text-slate-700">Preço final que deseja simular</label>
        <div className="mt-1 flex items-center gap-1">
          <span className="text-slate-500">R$</span>
          <input id={inputId} type="text" inputMode="decimal" value={draft===null?current.price.toFixed(2).replace('.',','):draft} onChange={e=>setDraft(e.target.value)}
            onFocus={e=>e.currentTarget.select()} placeholder="Ex.: 6999,00" className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-right text-xs font-semibold text-slate-800"/>
          <button type="button" onClick={()=>setDraft(null)} className="rounded border border-slate-300 bg-white px-2 py-1.5 text-[10px]">Preço atual</button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        {[-.05,-.10,-.15,.05].map(p=><button key={p} type="button" onClick={()=>setPrice(current.price*(1+p))} className="rounded border border-blue-200 bg-white px-2 py-1 text-[10px] font-semibold text-blue-800">{p>0?'+':''}{Math.round(p*100)}%</button>)}
        {competitor!==null&&competitor>0&&<button type="button" onClick={()=>setPrice(competitor)} title="Conferir apenas como cenário: valide a condição da cotação" className="rounded border border-orange-200 bg-white px-2 py-1 text-[10px] font-semibold text-orange-800">Igualar concorrente · {reais(competitor)}</button>}
      </div>
      {!result?<p role="status" className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-900">Preço inválido ou não alcançável apenas alterando o desconto Telecel. Informe um valor válido.</p>:<>
        <table className="w-full table-fixed border-collapse text-right text-[10px]">
          <thead><tr className="border-b border-slate-300 text-slate-500"><th className="w-[44%] text-left">Indicador</th><th>Comparativo</th><th>Simulado</th></tr></thead>
          <tbody className="tabular-nums">
            {[
              ['Preço final',reais(result.current.price),reais(result.scenario.price),false],
              ['Desconto Telecel',reais(result.current.discount),reais(result.scenario.discount),false],
              ['Margem Price',fmt(result.current.margin,'pct'),fmt(result.scenario.margin,'pct'),result.scenario.margin<.25],
              ['Margem custo Price List',fmt(result.current.priceListMargin,'pct'),fmt(result.scenario.priceListMargin,'pct'),result.scenario.priceListMargin<.25],
              ['Resultado bruto / un.',reais(result.current.unitGross),reais(result.scenario.unitGross),false],
              ['Resultado ao mesmo giro',reais(result.currentGross),reais(result.sameVolumeGross),false],
            ].map(([label,a,b,low])=><tr key={String(label)} className="border-b border-slate-200"><th className="py-1 text-left font-medium">{label}</th><td className="py-1">{a}</td><td className={`py-1 font-semibold ${low?'text-red-700':''}`}>{b}</td></tr>)}
          </tbody>
        </table>
        {!result.scenario.minimumOK?<div role="status" className="rounded border border-red-200 bg-red-50 p-2 text-red-800"><strong>Margem abaixo do mínimo de 25%.</strong> Cenário não elegível; revise o preço.</div>:
          result.requiredUnits!==null&&result.difference!==null?<div role="status" className={`rounded border p-2 ${result.enoughStock?'border-emerald-200 bg-emerald-50 text-emerald-900':'border-amber-200 bg-amber-50 text-amber-900'}`}>
            <div className="font-bold">Meta para manter o resultado bruto de referência: {unidades(result.requiredUnits)}</div>
            <p className="mt-1">{result.difference>0?`Seria necessário vender mais ${unidades(result.difference)} (${fmt(result.increasePct,'pct')} acima do ritmo de referência).`:result.difference<0?`Seria possível vender até ${unidades(-result.difference)} a menos e ainda manter o resultado de referência.`:'O mesmo volume de referência seria suficiente.'}</p>
            {result.enoughStock===false&&<p className="mt-1 font-semibold">O estoque registrado não é suficiente para atingir essa meta sem reposição.</p>}
          </div>:<p className="text-[10px] text-slate-600">Sem volume positivo ou resultado bruto positivo de referência para calcular uma meta de compensação.</p>}
      </>}
    </>}
    <p className="text-[10px] leading-relaxed text-slate-500">Dados do próprio comparativo; não é previsão de reação ao preço. A meta é matemática, não garantia de vendas. Mantém custos e investimentos unitários informados; confira elegibilidade e targets. Valores brutos simulados, não lucro líquido histórico. Nenhum preço será alterado automaticamente.</p>
  </section>;
}

export default function FluxoComparativoTabela({rows,contextRows,editable,online,reviewedKeys,onToggleReviewed,onEditTelecel,onBlurTelecel,comCreditoImposto=false,onCreditoImpostoChange}:Props) {
  const [openGroups,setOpenGroups]=useState<Set<string>>(()=>new Set());
  const [clarkPopup,setClarkPopup]=useState<{id:string;anchor:HTMLButtonElement}|null>(null);
  const [popupPosition,setPopupPosition]=useState<{left:number;top:number;width:number;maxHeight:number}|null>(null);
  const popupRef=useRef<HTMLDivElement>(null);
  const closeButtonRef=useRef<HTMLButtonElement>(null);
  const [onlyAttention,setOnlyAttention]=useState(false);
  const [editingRow,setEditingRow]=useState<string|null>(null);
  const [sort,setSort]=useState<{key:FieldKey;dir:number}|null>(null);
  const [widths,setWidths]=useState<Partial<Record<FieldKey,number>>>({});
  const [height,setHeight]=useState(440);
  const viewport=useRef<HTMLDivElement>(null);
  const topScroll=useRef<HTMLDivElement>(null);
  const syncLock=useRef(false);
  const allRows=contextRows??rows;
  // A versão do comparativo vale para ambas as abas, inclusive quando uma está vazia.
  const legacy=allRows.length>0&&!allRows.some(r=>r.calculoVersao===2);
  // As colunas principais nunca são ocultadas; cada botão controla só
  // os campos adicionais do seu grupo, sem alterar a sequência da planilha.
  const primaryKeys=useMemo(()=>new Set<FieldKey>([...executiveKeys].map(key=>
    legacy&&key==='precoSamsungPriceList'?'precoSamsung':
    legacy&&key==='margemCustoPriceList'?'margemPrice':key)),[legacy]);
  const expandableGroups=useMemo(()=>[...new Set(allColumns
    .filter(c=>c.key!=='creditoImposto'&&!primaryKeys.has(c.key)).map(c=>c.group))],[primaryKeys]);
  const columns=useMemo(()=>allColumns
    .filter(c=>c.key==='creditoImposto'?comCreditoImposto:primaryKeys.has(c.key)||openGroups.has(c.group))
    .map(c=>{
      if(legacy&&c.key==='precoSamsung')return {...c,label:'Preço Samsung',width:108,header:blue,headerText:'#FFFFFF'};
      if(legacy&&c.key==='margemPrice')return {...c,width:112,header:blue,headerText:'#FFFFFF'};
      return c;
    }),[legacy,primaryKeys,openGroups,comCreditoImposto]);
  const alerts=useMemo(()=>buildClarkAlerts(allRows,online),[allRows,online]);
  const attentionCount=rows.filter(row=>alerts.has(clarkRowKey(row))).length;
  const getValue=(row:AnalysisDisplayRow,key:FieldKey):unknown=>{
    if(key==='creditoImposto')return margemComCreditoImposto(row);
    if(key==='online'||key==='onlineMaisBarato'||key==='concorrente'||key==='lojaConcorrente'){
      const market=getMarket(row,online);
      if(key==='online')return market.difference??(row.calculoVersao!==2&&numeric(row.diferencaOnline)?row.diferencaOnline:null);
      if(key==='concorrente')return market.competitor;
      if(key==='lojaConcorrente')return market.store;
      return market.competitor!==null&&numeric(row.precoPromocional)&&row.precoPromocional>0?Math.min(row.precoPromocional,market.competitor):null;
    }
    if(key==='totalPrice'&&row.calculoVersao!==2&&row.totalPrice==null)
      return [row.priceRebate,row.priceTradeIn,row.priceBogo,row.priceSip].every(numeric)?row.priceRebate+row.priceTradeIn+row.priceBogo+row.priceSip:null;
    return row[key];
  };
  const visibleRows=rows.filter(row=>!onlyAttention||alerts.has(clarkRowKey(row))||editingRow===clarkRowKey(row)).sort((a,b)=>{
    if(!sort)return 0;
    const av=getValue(a,sort.key),bv=getValue(b,sort.key);
    if(av==null)return bv==null?0:1;
    if(bv==null)return -1;
    return sort.dir*(numeric(av)&&numeric(bv)?av-bv:String(av).localeCompare(String(bv),'pt-BR'));
  });
  const groups=columns.reduce<Array<{name:string;count:number}>>((acc,c)=>{
    const last=acc[acc.length-1];if(last?.name===c.group)last.count++;else acc.push({name:c.group,count:1});return acc;
  },[]);
  const widthFor=(c:Column)=>widths[c.key]??c.width;
  const totalWidth=columns.reduce((sum,c)=>sum+widthFor(c),0);
  const toggleGroup=(group:string)=>{
    const wasOpen=openGroups.has(group);
    setOpenGroups(prev=>{
      const next=new Set(prev);
      if(next.has(group))next.delete(group);
      else next.add(group);
      return next;
    });
    setClarkPopup(null);
    // Ao esconder a coluna ordenada, volta à ordem original.
    if(wasOpen&&sort&&sort.key!=='creditoImposto'&&!primaryKeys.has(sort.key)&&allColumns.some(c=>c.group===group&&c.key===sort.key))setSort(null);
  };
  const popupRow=clarkPopup?visibleRows.find(row=>clarkRowKey(row)===clarkPopup.id):undefined;
  const popupAlerts=clarkPopup?alerts.get(clarkPopup.id)||[]:[];
  const closeClark=(returnFocus=false)=>{
    if(returnFocus&&clarkPopup?.anchor.isConnected)clarkPopup.anchor.focus({preventScroll:true});
    setClarkPopup(null);
  };

  // Portal no body: a grade tem overflow e cabeçalho fixo; o comentário não é
  // recortado por uma célula, nem aumenta a altura/colunas do comparativo.
  useLayoutEffect(()=>{
    if(!clarkPopup)return;
    const anchor=clarkPopup.anchor;
    const place=()=>{
      if(!anchor.isConnected){setClarkPopup(null);return;}
      const r=anchor.getBoundingClientRect();
      const v=viewport.current?.getBoundingClientRect();
      if(r.bottom<0||r.top>window.innerHeight||r.right<0||r.left>window.innerWidth||
        (v&&(r.bottom<v.top||r.top>v.bottom||r.right<v.left||r.left>v.right))){setClarkPopup(null);return;}
      const width=Math.min(520,Math.max(0,window.innerWidth-24));
      const maxHeight=Math.min(420,Math.max(0,window.innerHeight-24));
      const actualHeight=Math.min(popupRef.current?.offsetHeight||280,maxHeight);
      const left=Math.max(12,Math.min(r.right+8,window.innerWidth-width-12));
      const top=Math.max(12,Math.min(r.top,window.innerHeight-actualHeight-12));
      setPopupPosition({left,top,width,maxHeight});
    };
    place();
    // A primeira renderização mede o conteúdo efetivo, evitando sair da tela.
    const frame=requestAnimationFrame(()=>{place();closeButtonRef.current?.focus({preventScroll:true});});
    window.addEventListener('resize',place);
    window.addEventListener('scroll',place,true);
    const observer=typeof ResizeObserver!=='undefined'&&popupRef.current?new ResizeObserver(place):null;
    if(observer&&popupRef.current)observer.observe(popupRef.current);
    return()=>{cancelAnimationFrame(frame);observer?.disconnect();window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
  },[clarkPopup]);
  useEffect(()=>{
    if(!clarkPopup)return;
    const outside=(event:PointerEvent)=>{
      const target=event.target;
      if(target instanceof Node&&!popupRef.current?.contains(target)&&!clarkPopup.anchor.contains(target))setClarkPopup(null);
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();if(clarkPopup.anchor.isConnected)clarkPopup.anchor.focus({preventScroll:true});setClarkPopup(null);}
    };
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[clarkPopup]);
  useEffect(()=>{
    if(clarkPopup&&(!popupRow||popupAlerts.length===0))setClarkPopup(null);
  },[clarkPopup,popupRow,popupAlerts.length]);
  const startResize=(column:Column,event:React.MouseEvent)=>{
    event.preventDefault();event.stopPropagation();
    const start=event.clientX,initial=widthFor(column);
    const move=(e:MouseEvent)=>setWidths(prev=>({...prev,[column.key]:Math.min(560,Math.max(64,initial+e.clientX-start))}));
    const end=()=>{document.removeEventListener('mousemove',move);document.removeEventListener('mouseup',end);document.body.style.cursor='';document.body.style.userSelect='';};
    document.body.style.cursor='col-resize';document.body.style.userSelect='none';
    document.addEventListener('mousemove',move);document.addEventListener('mouseup',end);
  };
  const startHeightResize=(event:React.MouseEvent)=>{
    event.preventDefault();const start=event.clientY,initial=height;
    const move=(e:MouseEvent)=>setHeight(Math.max(220,Math.min(900,initial+e.clientY-start)));
    const end=()=>{document.removeEventListener('mousemove',move);document.removeEventListener('mouseup',end);document.body.style.userSelect='';};
    document.body.style.userSelect='none';document.addEventListener('mousemove',move);document.addEventListener('mouseup',end);
  };
  const syncScroll=(source:'top'|'body')=>{
    if(syncLock.current||!viewport.current||!topScroll.current)return;
    syncLock.current=true;
    if(source==='top')viewport.current.scrollLeft=topScroll.current.scrollLeft;else topScroll.current.scrollLeft=viewport.current.scrollLeft;
    syncLock.current=false;
  };
  const renderClarkPopup=()=>clarkPopup&&popupRow&&popupAlerts.length>0&&typeof document!=='undefined'?createPortal(
    <div ref={popupRef} role="dialog" aria-label={'Clark · '+popupRow.descricao} className="fixed z-[9999] overflow-auto rounded-lg border border-blue-300 bg-white p-3 text-slate-800 shadow-xl"
      style={popupPosition?{left:popupPosition.left,top:popupPosition.top,width:popupPosition.width,maxHeight:popupPosition.maxHeight}:{left:12,top:12,width:Math.min(520,window.innerWidth-24),visibility:'hidden'}}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#003366]"><Sparkles size={15}/> Clark · Pontos de atenção</div>
          <div className="mt-1 break-words text-[11px] font-semibold text-slate-500">{popupRow.descricao}</div>
        </div>
        <button ref={closeButtonRef} type="button" title="Fechar comentário" aria-label="Fechar comentário Clark" onClick={()=>closeClark(true)} className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-slate-100"><X size={15}/></button>
      </div>
      <div className="space-y-1.5">
        {popupAlerts.map(alert=><div key={alert.id} className={`rounded-md border px-2.5 py-1.5 text-[11px] ${alertColors[alert.level]}`}><div className="font-bold">{alert.title}</div><div className="mt-0.5 leading-relaxed">{alert.message}</div></div>)}
      </div>
      <ClarkGiroPanel key={clarkRowKey(popupRow)} row={popupRow} competitor={getMarket(popupRow,online).competitor}/>
      <div className="mt-2 flex items-center justify-end">
        <button type="button" onClick={()=>onToggleReviewed(popupRow)} className="rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700">{reviewedKeys.has(analysisReviewKey(popupRow))?'Reabrir revisão':'Marcar como revisado'}</button>
      </div>
    </div>,document.body):null;

  return <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
    {renderClarkPopup()}
    <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 px-2.5 py-2">
      {expandableGroups.map(group=>{
        const open=openGroups.has(group);
        const label=group==='Targets'?'Targets / vendas':group;
        return <button key={group} type="button" aria-pressed={open}
          title={(open?'Ocultar':'Exibir')+' colunas adicionais de '+label}
          onClick={()=>toggleGroup(group)}
          style={open?{backgroundColor:groupColors[group]||gray,color:navy,borderColor:'#94a3b8'}:undefined}
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold transition hover:brightness-95 ${open?'':'border-slate-200 bg-white text-slate-600'}`}>
          {label}{open?<ChevronUp size={12}/>:<ChevronDown size={12}/>}
        </button>;
      })}
      {onCreditoImpostoChange&&<button type="button" role="switch" aria-checked={comCreditoImposto} aria-label="Com crédito de imposto"
        title="Simular margem custo Price List acrescida de 15% da própria margem"
        onClick={()=>{
          if(comCreditoImposto&&sort?.key==='creditoImposto')setSort(null);
          onCreditoImpostoChange(!comCreditoImposto);
        }}
        className={`inline-flex shrink-0 items-center gap-2 rounded-md border px-2 py-1 text-[10px] font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${comCreditoImposto?'border-emerald-300 bg-emerald-50 text-emerald-800':'border-red-200 bg-red-50 text-red-700'}`}>
        <span>Com crédito de imposto</span>
        <span aria-hidden="true" className={`relative h-4 w-8 shrink-0 rounded-full transition-colors ${comCreditoImposto?'bg-emerald-600':'bg-red-600'}`}>
          <span className={`absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white shadow-sm transition-transform ${comCreditoImposto?'translate-x-4':'translate-x-0'}`}/>
        </span>
        <span className="min-w-[54px] text-left">{comCreditoImposto?'Ligado':'Desligado'}</span>
      </button>}
      {(attentionCount>0||onlyAttention)&&<button type="button" aria-pressed={onlyAttention} onClick={()=>setOnlyAttention(v=>!v)} className={`ml-auto inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] font-semibold ${onlyAttention?'border-blue-700 bg-blue-700 text-white':'border-blue-200 bg-blue-50 text-blue-800'}`}><Sparkles size={14}/>{onlyAttention?'Exibir todos':'Somente pontos de atenção'} · {attentionCount}</button>}
    </div>
    <div ref={topScroll} onScroll={()=>syncScroll('top')} className="h-4 overflow-x-auto overflow-y-hidden bg-slate-100"><div style={{width:totalWidth}} className="h-1"/></div>
    <div ref={viewport} onScroll={()=>syncScroll('body')} className="w-full overflow-auto" style={{height,maxHeight:'72vh'}}>
      <table style={{width:totalWidth,minWidth:totalWidth}} className="table-fixed border-separate border-spacing-0 border-l border-t border-slate-300 bg-white text-xs">
        <colgroup>{columns.map(c=><col key={c.key} style={{width:widthFor(c)}}/>)}</colgroup>
        <thead className="sticky top-0 z-30">
          <tr>{groups.map(g=><th key={g.name} colSpan={g.count} style={{backgroundColor:groupColors[g.name]||gray,color:navy}} className={`border-b border-r border-slate-400 px-1 py-2 text-center text-[11px] font-bold ${g.name==='Produto'&&g.count===1?'sticky left-0 z-40':''}`}>{g.name}</th>)}</tr>
          <tr>{columns.map(c=><th key={c.key} scope="col" style={{backgroundColor:c.header,color:c.headerText||navy}} className={`border-b border-r border-slate-400 px-2 py-2 text-left text-[10px] font-bold leading-tight ${c.key==='descricao'?'sticky left-0 z-40':'relative'}`}>
            <button type="button" title={c.key==='creditoImposto'?'Margem custo Price List × 1,15 · clique para ordenar':'Ordenar; terceiro clique restaura a ordem original'} className="w-full pr-1 text-left" onClick={()=>setSort(s=>s?.key===c.key?(s.dir===1?null:{key:c.key,dir:1}):{key:c.key,dir:-1})}>{c.label} {sort?.key===c.key?(sort.dir===1?'↑':'↓'):''}</button>
            <div role="separator" aria-orientation="vertical" title="Arraste para ajustar a largura" onMouseDown={e=>startResize(c,e)} className="absolute inset-y-0 right-0 w-2 cursor-col-resize"/>
          </th>)}</tr>
        </thead>
        <tbody>
          {visibleRows.map(row=>{
            const id=clarkRowKey(row),reviewed=reviewedKeys.has(analysisReviewKey(row)),rowAlerts=alerts.get(id)||[];
            return <tr key={id} aria-label={reviewed?row.descricao+' revisado':undefined}>
                {columns.map(c=>{
                  const value=getValue(row,c.key);
                  const margin=(c.key==='margemCustoPriceList'||c.key==='margemPrice')&&numeric(value);
                  const low=margin&&Number(value)<0.25;
                  const high=margin&&Number(value)>0.4;
                  const diff=c.key==='online'&&numeric(value);
                  const bg=low?'#FFC7CE':high?'#FFF1D6':diff?(Number(value)<-0.005?'#FFC7CE':'#C6EFCE'):c.body||'#FFFFFF';
                  const color=low?'#9C0006':high?'#92400E':diff?(Number(value)<-0.005?'#9C0006':'#006100'):c.bodyText||navy;
                  return <td key={c.key} style={{backgroundColor:bg,color}} className={`border-b border-r border-slate-300 px-1.5 py-2 ${c.kind==='text'?'text-left':'text-right'} text-[11px] tabular-nums ${low||high||c.key==='precoPromocional'||c.key==='creditoImposto'?'font-bold':''} ${c.key==='descricao'?'sticky left-0 z-20 text-left':''} ${reviewed&&c.key==='descricao'?'border-l-[3px] border-l-orange-500':''}`}>
                    {c.key==='descricao'?<div className="flex min-w-0 items-center gap-1.5">
                      <input type="checkbox" checked={reviewed} onChange={()=>onToggleReviewed(row)} title={reviewed?'Desmarcar revisão':'Marcar como revisado'} aria-label={(reviewed?'Desmarcar ':'Marcar ')+row.descricao+' como revisado'} className="h-3.5 w-3.5 shrink-0 accent-orange-600"/>
                      <span className={`min-w-0 flex-1 break-words font-semibold ${reviewed?'text-orange-800':''}`}>{row.descricao}</span>
                      {rowAlerts.length>0&&<button type="button" title={rowAlerts.map(a=>a.title).join(' · ')} aria-label={'Clark: '+rowAlerts.length+' ponto(s) de atenção em '+row.descricao} aria-haspopup="dialog" aria-expanded={clarkPopup?.id===id} onClick={event=>{if(clarkPopup?.id===id){closeClark();return;}setPopupPosition(null);setClarkPopup({id,anchor:event.currentTarget});}} className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${rowAlerts.some(a=>a.level==='danger')?'border-red-200 bg-red-50 text-red-700':'border-blue-200 bg-blue-50 text-blue-700'} ${reviewed?'opacity-60':''}`}><Sparkles size={14}/></button>}
                    </div>:c.key==='totalDescontoTelecel'&&editable?<div className="flex w-full items-center gap-1 rounded border border-green-500/50 bg-transparent px-1 focus-within:border-blue-600">
                      <span aria-hidden="true" className="shrink-0 text-[10px] font-semibold text-[#C00000]">R$</span>
                      <input type="text" inputMode="decimal" aria-label={'Desconto Telecel em reais '+row.descricao}
                        value={editingRow===id && row.descTelecelInput!=null ? row.descTelecelInput : row.totalDescontoTelecel.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})}
                        onFocus={e=>{setEditingRow(id);e.currentTarget.select();}} onChange={e=>onEditTelecel(row,e.target.value)}
                        onBlur={()=>{onBlurTelecel(row);setEditingRow(null);}} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}
                        className="min-w-0 flex-1 bg-transparent py-1 text-right font-semibold text-[#C00000] outline-none"/>
                    </div>
                      :<span className="block truncate" title={c.key==='online'||c.key==='onlineMaisBarato'?getMarket(row,online).store||fmt(value,c.kind):c.key==='precoSamsungPriceList'?[fmt(value,c.kind),row.origemPriceList].filter(Boolean).join(' · '):c.key==='creditoImposto'?(numeric(value)?`${fmt(row.margemCustoPriceList,'pct')} × 1,15 = ${fmt(value,'pct')}`:'Margem custo Price List indisponível'):fmt(value,c.kind)}>{fmt(value,c.kind)}</span>}
                  </td>;
                })}
              </tr>;
          })}
          {!visibleRows.length&&<tr><td colSpan={columns.length} className="p-8 text-center text-slate-400">{onlyAttention?'Nenhum ponto de atenção para os produtos exibidos.':'Nenhum produto encontrado.'}</td></tr>}
        </tbody>
        {visibleRows.length>0&&<tfoot><tr style={{backgroundColor:gray,color:navy}}>{columns.map(c=>{
          const values=visibleRows.map(row=>getValue(row,c.key));
          const sum=(c.kind==='money'||c.kind==='qty')&&!['custoMedioEstoque','novoCustoMedio'].includes(c.key)&&values.every(numeric)?values.reduce<number>((a,b)=>a+Number(b),0):null;
          return <td key={c.key} className={`border-b border-r border-slate-400 px-1.5 py-2 text-right text-[10px] font-bold tabular-nums ${c.key==='descricao'?'sticky left-0 bg-[#D9D9D9] text-left':''}`}>{c.key==='descricao'?'TOTAL EXIBIDO':fmt(sum,c.kind)}</td>;
        })}</tr></tfoot>}
      </table>
    </div>
    <div role="separator" aria-orientation="horizontal" title="Arraste para ajustar a altura" onMouseDown={startHeightResize} onDoubleClick={()=>setHeight(440)} className="flex h-4 cursor-row-resize select-none items-center justify-center border-t border-slate-200 bg-slate-50 text-[9px] font-bold uppercase tracking-widest text-slate-400">↕ Ajustar altura</div>
  </div>;
}
