import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileSearch,
  FileText,
  Filter,
  LayoutDashboard,
  RefreshCw,
  Repeat2,
  Search,
  Store,
  Users,
  X,
  Building2,
  ReceiptText,
  Layers3,
} from 'lucide-react';
import {
  financeGet,
  moneyBR,
  dateBR,
  asDate,
  type FinanceMeta,
  type TitlesResult,
  type FinanceTitle,
  type AuditResult,
  type HistoryRow,
} from '../lib/financeiroApi';
import './ContasAPagarDiretoria.css';
import FinanceExpenseInsights from './FinanceExpenseInsights';
import FinancialOverview, { FinanceClark } from './FinancialOverview';
const monthNF = (m?: string) => (m ? m.slice(5) + '/' + m.slice(0, 4) : '—');

type Tab =
  | 'overview'
  | 'agenda'
  | 'titles'
  | 'operations'
  | 'recurring'
  | 'rent'
  | 'store'
  | 'tax'
  | 'suppliers'
  | 'audit';
const compactLabels: Partial<Record<Tab, string>> = {
  agenda: 'Agenda',
  titles: 'Títulos',
  operations: 'Por operação',
  recurring: 'Recorrentes',
  audit: 'Auditoria',
};
const TABS: Array<{ id: Tab; label: string; icon: any }> = [
  { id: 'overview', label: 'Visão Executiva', icon: LayoutDashboard },
  { id: 'agenda', label: 'Agenda de Vencimentos', icon: CalendarDays },
  { id: 'titles', label: 'Títulos e Parcelas', icon: FileText },
  { id: 'operations', label: 'Despesas por Operação', icon: Store },
  { id: 'recurring', label: 'Despesas Recorrentes', icon: Repeat2 },
  { id: 'rent', label: 'Aluguéis', icon: Building2 },
  { id: 'store', label: 'Gastos por Loja', icon: Store },
  { id: 'tax', label: 'Impostos', icon: ReceiptText },
  { id: 'suppliers', label: 'Fornecedores', icon: Users },
  { id: 'audit', label: 'Auditoria Financeira', icon: FileSearch },
];
const SOURCES = ['', 'SAMSUNG', 'TIM', 'MOTOROLA', 'DESPESAS', 'OUTROS'];
const num = (v: number | null | undefined) => Number(v || 0);
const int = (v: number | null | undefined) => num(v).toLocaleString('pt-BR');
const niceStamp = (v: string | null | undefined) =>
  v
    ? new Date(v).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
    : 'Aguardando primeira sincronização';
function Kpi({
  label,
  value,
  icon: Icon,
  note,
  tone = 'blue',
}: {
  label: string;
  value: string;
  icon: any;
  note?: string;
  tone?: string;
}) {
  return (
    <article className="tf-fin-kpi">
      <div>
        <span>{label}</span>
        <i className={`tf-fin-icon tf-fin-icon-${tone}`}>
          <Icon size={18} />
        </i>
      </div>
      <strong>{value}</strong>
      <small>{note || 'Valores conforme as planilhas'}</small>
    </article>
  );
}
function Empty({ text = 'Nenhum registro para os filtros selecionados.' }: { text?: string }) {
  return (
    <div className="tf-fin-empty">
      <FileSearch size={25} />
      <p>{text}</p>
    </div>
  );
}
export default function ContasAPagarDiretoria({ onHome }: { onHome?: () => void }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [meta, setMeta] = useState<FinanceMeta | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const [titles, setTitles] = useState<TitlesResult | null>(null);
  const [tLoading, setTLoading] = useState(false);
  const [detail, setDetail] = useState<FinanceTitle | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [audit, setAudit] = useState<AuditResult | null>(null);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState({
    source: '',
    operation: '',
    store: '',
    category: '',
    status: '',
    search: '',
    min: '',
    max: '',
    from: '',
    to: '',
    recurring: '',
  });
  const [order, setOrder] = useState('due');
  const today = meta?.today || asDate(new Date());
  const updateFilter = (key: keyof typeof filters, value: string) => {
    setPage(1);
    setFilters((p) => ({ ...p, [key]: value }));
  };
  const reload = () => setVersion((v) => v + 1);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    financeGet<FinanceMeta>('meta', {}, controller.signal)
      .then((m) => {
        if (!controller.signal.aborted) setMeta(m);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message || 'Erro ao consultar Contas a Pagar.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [version]);
  useEffect(() => {
    if (tab !== 'titles') return;
    const controller = new AbortController();
    setTLoading(true);
    financeGet<TitlesResult>('titles', { ...filters, page, size: 30, order }, controller.signal)
      .then(setTitles)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message || 'Erro nos títulos.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setTLoading(false);
      });
    return () => controller.abort();
  }, [tab, filters, page, order, version]);
  useEffect(() => {
    const controller = new AbortController();
    const protect = (e: any) => {
      if (!controller.signal.aborted) setError(e.message || 'Erro no financeiro.');
    };
    if (tab === 'audit')
      financeGet<AuditResult>('audit', { size: 100 }, controller.signal).then(setAudit).catch(protect);
    return () => controller.abort();
  }, [tab, version]);
  const openDetail = useCallback((title: FinanceTitle) => {
    setDetail(title);
    setHistory([]);
    financeGet<{ rows: HistoryRow[] }>(`history/${encodeURIComponent(title.id)}`)
      .then((x) => setHistory(x.rows))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!detail) return;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDetail(null);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [detail]);
  const noData = meta && !meta.ready;
  const showError = error && (
    <div className="tf-fin-error">
      <AlertCircle size={17} />
      <span>{error}</span>
      <button onClick={() => setError('')} aria-label="Fechar aviso">
        <X size={16} />
      </button>
    </div>
  );
  return (
    <div className={'tf-fin-root' + (tab === 'overview' ? ' tf-fin-overview' : '')}>
      {onHome && (
        <button className="tf-fin-refresh tf-fin-home" type="button" onClick={onHome}>
          <ArrowLeft size={18} aria-hidden="true" /> Voltar ao painel principal
        </button>
      )}
      <header className="tf-fin-heading">
        <div>
          <span className="tf-fin-eyebrow">GRUPO TELECEL · DIRETORIA</span>
          <h1>Contas a Pagar</h1>
          <p>Despesas e vencimentos das operações</p>
        </div>
        <div className="fc-tools">
          {meta?.ready && <FinanceClark openTitle={openDetail} />}
          <button className="tf-fin-refresh" onClick={reload} disabled={loading}>
            <RefreshCw size={16} className={loading ? 'tf-fin-spin' : ''} />
            Atualizar
          </button>
        </div>
      </header>
      <div className="tf-fin-source-stamp">
        <span>
          <CheckCircle2 size={15} /> Última atualização: <b>{niceStamp(meta?.publishedAt)}</b>
        </span>
        <span>
          <Layers3 size={14} /> {int(meta?.rows)} títulos · {meta?.sources?.length || 0}/5 planilhas
        </span>
      </div>
      {showError}
      {noData && (
        <div className="tf-fin-intro">
          <AlertTriangle size={20} />
          <div>
            <b>Base financeira ainda não sincronizada.</b>
            <p>
              O módulo está pronto para receber os cinco Excel pelo sincronizador Python. Nenhum valor
              demonstrativo será apresentado como real.
            </p>
          </div>
        </div>
      )}
      <nav className="tf-fin-tabs" aria-label="Telas de Contas a Pagar">
        {TABS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              type="button"
              key={item.id}
              title={item.label}
              aria-label={item.label}
              className={tab === item.id ? 'active' : ''}
              onClick={() => {
                setTab(item.id);
                setError('');
              }}
            >
              <Icon size={15} />
              <span className="tf-fin-long-label">{item.label}</span>
              <span className="tf-fin-short-label">{compactLabels[item.id] || item.label}</span>
            </button>
          );
        })}
      </nav>

      {meta?.ready &&
        (tab === 'overview' || tab === 'operations' || tab === 'agenda' || tab === 'suppliers') && (
          <FinancialOverview key={tab + version + today} tab={tab} today={today} openTitle={openDetail} />
        )}
      {tab === 'titles' && (
        <section className="tf-fin-panel tf-fin-table-panel">
          <div className="tf-fin-panel-head">
            <div>
              <span>CONTROLE ANALÍTICO</span>
              <h2>Títulos e parcelas</h2>
              <p>Pesquisa por fornecedor, nota, loja, descrição e categoria.</p>
            </div>
            <span className="tf-fin-count">{int(titles?.total)} registros</span>
          </div>
          <div className="tf-fin-filters">
            <label className="tf-fin-search">
              <Search size={16} />
              <input
                placeholder="Fornecedor, nota, loja, descrição..."
                value={filters.search}
                onChange={(e) => updateFilter('search', e.target.value)}
              />
            </label>
            <label>
              Origem
              <select value={filters.source} onChange={(e) => updateFilter('source', e.target.value)}>
                <option value="">Todas</option>
                {SOURCES.slice(1).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Data
              <select value={filters.status} onChange={(e) => updateFilter('status', e.target.value)}>
                <option value="">Todas</option>
                <option value="MISSING">Sem vencimento</option>
              </select>
            </label>
            <label>
              Operação
              <select value={filters.operation} onChange={(e) => updateFilter('operation', e.target.value)}>
                <option value="">Todas</option>
                {['SAMSUNG', 'TIM', 'MOTOROLA', 'CORPORATIVO / OUTROS'].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Vencimento de
              <input
                type="date"
                value={filters.from}
                onChange={(e) => updateFilter('from', e.target.value)}
              />
            </label>
            <label>
              Até
              <input type="date" value={filters.to} onChange={(e) => updateFilter('to', e.target.value)} />
            </label>
            <label>
              Valor mín. (R$)
              <input
                type="number"
                min="0"
                step="0.01"
                placeholder="0,00"
                value={filters.min}
                onChange={(e) => updateFilter('min', e.target.value)}
              />
            </label>
            <label>
              Valor máx. (R$)
              <input
                type="number"
                min="0"
                step="0.01"
                placeholder="Sem limite"
                value={filters.max}
                onChange={(e) => updateFilter('max', e.target.value)}
              />
            </label>
            <label>
              Ordenação
              <select value={order} onChange={(e) => setOrder(e.target.value)}>
                <option value="due">Vencimento</option>
                <option value="amount">Maior valor</option>
                <option value="supplier">Fornecedor</option>
              </select>
            </label>
            <button
              className="tf-fin-clear"
              onClick={() => {
                setPage(1);
                setFilters({
                  source: '',
                  operation: '',
                  store: '',
                  category: '',
                  status: '',
                  search: '',
                  min: '',
                  max: '',
                  from: '',
                  to: '',
                  recurring: '',
                });
              }}
            >
              <Filter size={15} /> Limpar
            </button>
          </div>
          <div className="tf-fin-table-scroll">
            <table className="tf-fin-table">
              <thead>
                <tr>
                  <th>Vencimento</th>
                  <th>Mês NF</th>
                  <th>Fornecedor / título</th>
                  <th>Operação / loja</th>
                  <th>Tipo</th>
                  <th>Valor</th>
                  <th>Detalhes</th>
                </tr>
              </thead>
              <tbody>
                {titles?.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="tf-fin-nowrap">{dateBR(row.due_date)}</td>
                    <td>{monthNF(row.invoice_month)}</td>
                    <td>
                      <strong>{row.supplier}</strong>
                      <small>
                        NF {row.invoice || '—'} · {row.installment || 'Parcela não informada'}
                      </small>
                    </td>
                    <td>
                      <strong>{row.operation}</strong>
                      <small>{row.store || row.company || '—'}</small>
                    </td>
                    <td>
                      {row.recurring ? (
                        <span className="tf-fin-recurring">{row.recurring_kind}</span>
                      ) : (
                        <span>{row.category || 'Sem classificação'}</span>
                      )}
                    </td>
                    <td className="tf-fin-money">{moneyBR(row.amount_cents)}</td>
                    <td>
                      <button className="tf-fin-detail-btn" onClick={() => openDetail(row)}>
                        Abrir
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {tLoading && <p className="tf-fin-note">Consultando títulos...</p>}
            {!tLoading && !titles?.rows.length && <Empty />}
          </div>
          <footer className="tf-fin-table-footer">
            <span>
              Total filtrado: <strong>{moneyBR(titles?.amountCents)}</strong>
            </span>
            <div>
              <button disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                <ChevronLeft size={16} />
              </button>
              <span>
                Página {page} de {Math.max(1, Math.ceil(num(titles?.total) / 30))}
              </span>
              <button disabled={page * 30 >= num(titles?.total)} onClick={() => setPage((p) => p + 1)}>
                <ChevronRight size={16} />
              </button>
            </div>
          </footer>
        </section>
      )}
      {(['recurring', 'rent', 'store', 'tax'] as Tab[]).includes(tab) && (
        <FinanceExpenseInsights
          key={tab}
          view={tab as 'recurring' | 'rent' | 'store' | 'tax'}
          today={today}
          version={version}
          renderClark={(context) => <FinanceClark openTitle={openDetail} context={context} />}
          onOpenTitle={openDetail}
        />
      )}

      {tab === 'audit' && (
        <div className="tf-fin-stack">
          <div className="tf-fin-grid3">
            <Kpi
              label="SEM VENCIMENTO"
              value={int(audit?.counts.missingDue)}
              note="Não entram na agenda"
              icon={CalendarDays}
              tone="orange"
            />
            <Kpi
              label="TÍTULOS COM AVISOS"
              value={int(audit?.counts.alerts)}
              note="Conferir dados das planilhas"
              icon={FileSearch}
            />
          </div>
          <section className="tf-fin-panel">
            <div className="tf-fin-panel-head">
              <div>
                <span>VALIDAÇÃO</span>
                <h2>Conferência de documentos · até 100 títulos</h2>
              </div>
            </div>
            <div className="tf-fin-table-scroll">
              <table className="tf-fin-table">
                <thead>
                  <tr>
                    <th>Origem</th>
                    <th>Fornecedor / NF</th>
                    <th>Vencimento</th>
                    <th>Valor</th>
                    <th>Conferência</th>
                    <th>Detalhes</th>
                  </tr>
                </thead>
                <tbody>
                  {audit?.rows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.source}</td>
                      <td>
                        <strong>{row.supplier}</strong>
                        <small>{row.invoice || 'Sem NF informada'}</small>
                      </td>
                      <td>{dateBR(row.due_date)}</td>
                      <td className="tf-fin-money">{moneyBR(row.amount_cents)}</td>
                      <td>
                        {row.alerts.filter((x) => !/PAGAMENTO|BAIXA|QUITA|PAGO/i.test(x)).join(' · ') ||
                          'Conferir origem'}
                      </td>
                      <td>
                        <button className="tf-fin-detail-btn" onClick={() => openDetail(row)}>
                          Abrir
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!audit?.rows.length && <Empty />}
            </div>
            <p className="tf-fin-note">
              Exibindo até 100 registros de auditoria. A base completa continua no banco do Render.
            </p>
          </section>
        </div>
      )}
      {detail && (
        <div className="tf-fin-modal-backdrop" onClick={() => setDetail(null)} role="presentation">
          <section
            className="tf-fin-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Detalhes do título"
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <div>
                <span className="tf-fin-eyebrow">DETALHAMENTO DO TÍTULO</span>
                <h2>{detail.supplier}</h2>
                <p>
                  Origem: {detail.source} · Linha {detail.source_row} da planilha principal
                </p>
              </div>
              <button onClick={() => setDetail(null)} aria-label="Fechar detalhes">
                <X size={19} />
              </button>
            </header>
            <div className="tf-fin-modal-amount">
              <strong>{moneyBR(detail.amount_cents)}</strong>
            </div>
            <div className="tf-fin-modal-fields">
              {[
                ['Operação', detail.operation],
                ['Loja', detail.store],
                ['Razão social', detail.company],
                ['CNPJ da empresa', detail.company_cnpj],
                ['CNPJ fornecedor', detail.supplier_cnpj],
                ['Número da NF', detail.invoice],
                ['Mês NF', monthNF(detail.invoice_month)],
                ['Parcela', detail.installment],
                ['Categoria', detail.category],
                ['Descrição', detail.description],
                ['Emissão', dateBR(detail.issue_date)],
                ['Vencimento', detail.due_date ? dateBR(detail.due_date) : 'Sem vencimento informado'],
                ['Documento', detail.document_status],
                ['Recorrência', detail.recurring_kind || 'Não identificada'],
                ['Observações', detail.notes],
                ['Última atualização', niceStamp(detail.updated_at)],
              ].map(([label, value]) => (
                <div key={label}>
                  <span>{label}</span>
                  <strong>{value || '—'}</strong>
                </div>
              ))}
            </div>
            {detail.alerts.some((x) => !/PAGAMENTO|BAIXA|QUITA|PAGO/i.test(x)) && (
              <div className="tf-fin-modal-alert">
                {detail.alerts.filter((x) => !/PAGAMENTO|BAIXA|QUITA|PAGO/i.test(x)).join(' · ')}
              </div>
            )}
            <div className="tf-fin-modal-history">
              <h3>Histórico de alterações</h3>
              {history.length ? (
                history.map((row, i) => (
                  <div key={i}>
                    <b>{row.change_type}</b>
                    <span>{niceStamp(row.changed_at)}</span>
                  </div>
                ))
              ) : (
                <p>Sem alterações anteriores registradas.</p>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
