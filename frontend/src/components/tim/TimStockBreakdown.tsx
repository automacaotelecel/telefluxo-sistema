import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Download, Layers, Package, Search, X } from 'lucide-react';
import { count, dateBR, money, storeName, timGet } from './timApi';
import './timEnhancements.css';

type Dimension = 'deposit' | 'brand';
type StockRow = {
  store:string; deposit:string; product_code:string; product:string; model:string;
  category:string; brand:string; quantity:number; unit_price:number; cost_total:number;
  entry_date:string|null; purchase_date:string|null; available:number; age_days:number|null;
};
type Group = {name:string; quantity:number};
type Response = {
  dimension:Dimension; name:string; page:number; size:number; total:number; quantity:number;
  categories:Group[]; models:Group[]; rows:StockRow[];
};
type Props = {dimension:Dimension; name:string; query:string; onClose:()=>void};
const errorText = (err:unknown) => err instanceof Error ? err.message : String(err);

export default function TimStockBreakdown({dimension,name,query,onClose}:Props){
  const [page,setPage]=useState(1);
  const [category,setCategory]=useState('');
  const [model,setModel]=useState('');
  const [result,setResult]=useState<Response|null>(null);
  const [categories,setCategories]=useState<Group[]>([]);
  const [models,setModels]=useState<Group[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [exporting,setExporting]=useState(false);

  useEffect(()=>{setPage(1);setCategory('');setModel('');setCategories([]);setModels([]);},[dimension,name,query]);
  useEffect(()=>{
    const listener=(event:KeyboardEvent)=>{if(event.key==='Escape')onClose();};
    window.addEventListener('keydown',listener);
    return()=>window.removeEventListener('keydown',listener);
  },[onClose]);
  const params=useMemo(()=>{
    const q=new URLSearchParams(query);
    for(const key of ['kind','page','size','revision','detailsOnly','summaryOnly','smart_all'])q.delete(key);
    q.set('dimension',dimension);q.set('name',name);q.set('page',String(page));q.set('size','80');
    if(category)q.set('detail_category',category);
    if(model)q.set('detail_model',model);
    return q.toString();
  },[query,dimension,name,page,category,model]);
  useEffect(()=>{
    const ac=new AbortController();
    setLoading(true);setError('');
    timGet<Response>('stock/drilldown?'+params,ac.signal)
      .then(response=>{
        if(ac.signal.aborted)return;
        setResult(response);
        if(!category&&!model){setCategories(response.categories);setModels(response.models);}
      })
      .catch(err=>{if(!ac.signal.aborted)setError(errorText(err));})
      .finally(()=>{if(!ac.signal.aborted)setLoading(false);});
    return()=>ac.abort();
  },[params,category,model]);
  const download=async()=>{
    setExporting(true);setError('');
    try{
      const base=new URLSearchParams(params);base.set('page','1');base.set('size','150');
      const first=await timGet<Response>('stock/drilldown?'+base);
      if(first.total>60000)throw new Error('Mais de 60 mil registros encontrados. Refine a categoria ou o modelo.');
      const pages=Math.ceil(first.total/150);
      const rows=[...first.rows];
      for(let i=2;i<=pages;i++){
        base.set('page',String(i));
        const chunk=await timGet<Response>('stock/drilldown?'+base);
        if(chunk.total!==first.total)throw new Error('A posição do estoque mudou durante a exportação. Refaça a consulta.');
        rows.push(...chunk.rows);
      }
      if(rows.length!==first.total)throw new Error('Exportação incompleta; nenhum arquivo foi gerado.');
      if(!rows.length)throw new Error('Sem produtos para exportar.');
      const {downloadTimExcel,excelColumn}=await import('./timExcel');
      downloadTimExcel({
        filename:`TIM_Produtos_${dimension}_${name}`,
        title:'TELECEL | TIM — Produtos detalhados',
        filters:{agrupamento:dimension==='deposit'?'Depósito':'Fabricante',nome:name,categoria_real:category||'Todas',modelo:model||'Todos',...Object.fromEntries(new URLSearchParams(query))},
        sheets:[{
          name:'Produtos e filiais',rows,
          columns:[excelColumn('store','Filial'),excelColumn('deposit','Depósito original'),
            excelColumn('category','Categoria real'),excelColumn('model','Modelo / subcategoria'),
            excelColumn('product_code','SKU'),excelColumn('product','Descrição'),
            excelColumn('brand','Fabricante'),excelColumn('quantity','Saldo','number'),
            excelColumn('unit_price','Preço unitário','money'),excelColumn('cost_total','Custo total','money'),
            excelColumn('entry_date','Data de entrada'),excelColumn('purchase_date','Data da compra'),
            excelColumn('age_days','Dias em estoque','number')]
        }]
      });
    }catch(err){setError(errorText(err));}finally{setExporting(false);}
  };
  const totalPages=Math.max(1,Math.ceil((result?.total||0)/80));
  return <div className="tf-tim-detail-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
    <section role="dialog" aria-modal="true" aria-label={`Produtos de ${name}`} className="tf-tim-detail-modal">
      <header className="tf-tim-detail-header">
        <div><span>ESTOQUE TIM · DETALHAMENTO</span><h2><Layers size={20}/>{dimension==='deposit'?'Depósito':'Fabricante'}: {name}</h2>
        <p>Categoria = CATEGORIA REAL · Subcategoria = MODELO · Quantidades por filial e depósito original.</p></div>
        <button type="button" aria-label="Fechar detalhamento" onClick={onClose}><X size={20}/></button>
      </header>
      <div className="tf-tim-detail-summary">
        <div><small>Saldo neste agrupamento</small><strong>{count(result?.quantity||0)}</strong></div>
        <div><small>Registros de produtos</small><strong>{count(result?.total||0)}</strong></div>
        <button type="button" className="tf-tim-secondary" disabled={exporting||loading||!result?.total} onClick={download}>
          <Download size={15}/>{exporting?'Gerando Excel...':'Exportar produtos filtrados'}
        </button>
      </div>
      <div className="tf-tim-detail-filters">
        <label>Categoria real
          <select value={category} onChange={event=>{setCategory(event.target.value);setModel('');setPage(1);}}>
            <option value="">Todas as categorias</option>
            {categories.map(row=><option key={row.name} value={row.name}>{row.name} ({count(row.quantity)})</option>)}
          </select>
        </label>
        <label>Modelo / subcategoria
          <select value={model} onChange={event=>{setModel(event.target.value);setPage(1);}}>
            <option value="">Todos os modelos</option>
            {models.map(row=><option key={row.name} value={row.name}>{row.name} ({count(row.quantity)})</option>)}
          </select>
        </label>
      </div>
      {!!error&&<p className="tf-tim-inline-error"><Search size={14}/>{error}</p>}
      <div className="tf-tim-detail-scroll">
        <table className="tf-tim-table">
          <thead><tr><th>Filial</th><th>Depósito</th><th>Categoria real</th><th>Modelo</th><th>SKU / produto</th>
          <th>Fabricante</th><th className="numeric">Saldo</th><th className="numeric">Custo</th><th>Entrada</th><th>Idade</th></tr></thead>
          <tbody>{(result?.rows||[]).map((row,index)=><tr key={`${row.store}-${row.product_code}-${row.deposit}-${index}`}>
            <td>{storeName(row.store)}</td><td>{row.deposit}</td><td>{row.category}</td><td>{row.model||'—'}</td>
            <td><b>{row.product_code}</b><br/><small>{row.product}</small></td><td>{row.brand}</td>
            <td className="numeric">{count(row.quantity)}</td><td className="numeric">{money(row.cost_total)}</td>
            <td>{row.entry_date?dateBR(row.entry_date):'—'}</td><td>{row.age_days===null?'—':`${row.age_days} dias`}</td>
          </tr>)}</tbody>
        </table>
        {!loading&&result&&!result.rows.length&&<p className="tf-tim-intel-ok"><Package size={16}/> Nenhum produto corresponde a estes filtros.</p>}
        {loading&&<p className="tf-tim-detail-loading">Carregando produtos autorizados...</p>}
      </div>
      <footer className="tf-tim-detail-pagination">
        <span>Página {page} de {totalPages}</span>
        <div><button type="button" disabled={page<=1||loading} onClick={()=>setPage(x=>x-1)}><ArrowLeft size={15}/> Anterior</button>
        <button type="button" disabled={page>=totalPages||loading} onClick={()=>setPage(x=>x+1)}>Próxima <ArrowRight size={15}/></button></div>
      </footer>
    </section>
  </div>;
}
