import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, X, Trophy, CalendarDays, AlertTriangle } from 'lucide-react';
import './DailyClosePanel.css';

type Store = { store: string; revenue: number };
type Operation = {
  available: boolean; revenue: number | null; topStore: Store | null;
  stores: Store[]; source: string; updatedAt: string | null; boost?: number;
};
export type DailyReport = {
  date: string; generatedAt: string; provisional: boolean; ready: boolean;
  samsung: Operation | null; tim: Operation | null; warnings: string[];
};
const brl = (v: number | null | undefined) => typeof v === 'number'
  ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v) : 'Indisponível';
const dateBr = (day: string) => day ? `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}` : '';
function OperationCard({ name, operation }: { name: string; operation: Operation }) {
  return <section className="tf-daily-operation">
    <div className="tf-daily-ophead"><div><span className="tf-daily-kicker">OPERAÇÃO</span><h3>{name}</h3></div><span className="tf-daily-opbadge">{operation.available ? 'Com dados' : 'Sem dados'}</span></div>
    <div className="tf-daily-mainvalue"><small>Faturamento do dia</small><strong>{brl(operation.revenue)}</strong></div>
    <div className="tf-daily-highlight"><Trophy size={17}/><span>Loja destaque</span><b>{operation.topStore?.store || '—'}</b></div>
    {operation.topStore && <p className="tf-daily-highlight-total">{brl(operation.topStore.revenue)} em vendas na loja destaque</p>}
    {typeof operation.boost === 'number' && <div className="tf-daily-boost"><span>Boost TIM (informativo)</span><strong>{brl(operation.boost)}</strong></div>}
    <div className="tf-daily-ranking-title">Ranking de lojas <small>{operation.stores.length} filiais</small></div>
    <div className="tf-daily-table-wrap"><table className="tf-daily-table"><thead><tr><th>Pos.</th><th>Loja</th><th>Faturamento</th></tr></thead><tbody>
      {operation.stores.length ? operation.stores.map((store, i) => <tr key={store.store}><td>{i + 1}º</td><td>{store.store}</td><td>{brl(store.revenue)}</td></tr>)
        : <tr><td colSpan={3}>Ainda não há dados disponíveis para esta data.</td></tr>}
    </tbody></table></div>
    <p className="tf-daily-source">Fonte: {operation.source}{operation.updatedAt ? ` · Última carga: ${new Date(operation.updatedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}` : ''}</p>
  </section>;
}
/** Painel somente leitura. Recebe os dados já filtrados pelo backend com a sessão do usuário. */
export default function DailyClosePanel({ date, load, onClose }: {
  date: string;
  load: (date: string) => Promise<DailyReport>;
  onClose: () => void;
}) {
  const [data, setData] = useState<DailyReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true); setError('');setData(null);
    load(date).then(report => { if (live) setData(report); }).catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [date, load, revision]);
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [onClose]);
  return createPortal(<div className="tf-daily-overlay" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="tf-daily-dialog" role="dialog" aria-modal="true" aria-label={`Resumo de ${dateBr(date)}`}>
      <div className="tf-daily-header"><div className="tf-daily-title"><span><CalendarDays size={16}/> TELEFLUXO · FECHAMENTO EXECUTIVO</span><h2>Resumo do dia — {dateBr(date)}</h2><p>Valores consolidados dos dados já sincronizados, com acesso restrito por operação.</p></div><div className="tf-daily-actions"><button onClick={() => setRevision(r => r + 1)} title="Atualizar" aria-label="Atualizar resumo"><RefreshCw size={18}/></button><button onClick={onClose} title="Fechar" aria-label="Fechar resumo"><X size={20}/></button></div></div>
      {loading ? <div className="tf-daily-message">Consultando as vendas do dia...</div> : error ? <div className="tf-daily-error" role="alert">{error}</div> : data && <>
        {data.provisional && <div className="tf-daily-alert"><AlertTriangle size={17}/> Hoje ainda está em andamento. Os valores são parciais.</div>}
        {data.warnings.map((warning, i) => <div key={i} className="tf-daily-alert"><AlertTriangle size={17}/>{warning}</div>)}
        <div className="tf-daily-operations">
          {data.samsung && <OperationCard name="Samsung" operation={data.samsung}/>}
          {data.tim && <OperationCard name="TIM" operation={data.tim}/>}
        </div>
        {data.samsung && data.tim && data.samsung.revenue !== null && data.tim.revenue !== null && <div className="tf-daily-combined"><span>Total conjunto de vendas (sem Boost)</span><strong>{brl(data.samsung.revenue + data.tim.revenue)}</strong></div>}
        <footer className="tf-daily-footer">Gerado em {new Date(data.generatedAt).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})} · Horário de Brasília. Valores podem mudar se houver novas sincronizações. Boost não é incluído no faturamento de vendas.</footer>
      </>}
    </section>
  </div>, document.body);
}
