import { getMonths, type MonthlySale } from '../lib/motorolaApi';
import { manualUpdated } from './executiveCache';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowLeft,
  BadgeCheck,
  CalendarDays,
  CalendarRange,
  Clock3,
  LockKeyhole,
  PenLine,
  RefreshCw,
  Save,
  ShieldAlert,
} from 'lucide-react';
import BrandLogo from './BrandLogo';
import { brasilToday, formatMoney, motorolaFetch, motorolaRecords, motorolaValues } from '../lib/motorolaApi';
import type { MotorolaEntry, MotorolaValues } from '../lib/motorolaApi';
import './MotorolaWorkspace.css';

type Props = { currentUser: any; onBack: () => void; onLogout?: () => void; readonly?: boolean };

const dateBR = (date: string) => date.split('-').reverse().join('/');
const displayMoney = (amount: number | null | undefined) =>
  amount == null ? 'Não informado' : formatMoney(amount);
function parseCurrency(input: string): number | null {
  const cleaned = input.replace(/R\$|\s/g, '');
  if (!cleaned) return null;
  const normalized = cleaned.includes(',') ? cleaned.replace(/\./g, '').replace(',', '.') : cleaned;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount >= 0 && amount <= 100_000_000_000 ? amount : null;
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function MotorolaWorkspace({ currentUser, onBack, onLogout, readonly = false }: Props) {
  const [canvasYear, setCanvasYear] = useState(() => brasilToday().slice(0, 4));
  const [canvas, setCanvas] = useState(false);
  const [date, setDate] = useState(brasilToday);
  const [daily, setDaily] = useState('');
  const [monthly, setMonthly] = useState('');
  const [annual, setAnnual] = useState('');
  const [values, setValues] = useState<MotorolaValues | null>(null);
  const [rows, setRows] = useState<MotorolaEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const month = date.slice(0, 7);

  useEffect(() => {
    let active = true;
    setError('');
    setValues(null);
    setRows([]);
    // Uma falha na API não pode ocultar o formulário de preenchimento.
    // Sem chamada de permissão: só consulta os valores para exibir na tela.
    // Os campos manuais ficam sempre disponíveis na área administrativa.
    Promise.allSettled([motorolaValues(date), motorolaRecords(month)]).then(([current, dailyList]) => {
      if (!active) return;
      const problems: string[] = [];
      if (current.status === 'fulfilled') {
        setValues(current.value);
        const fmt = (v: number | null) => (v == null ? '' : v.toFixed(2).replace('.', ','));
        setDaily(fmt(current.value.dailyRevenue));
        setMonthly(fmt(current.value.monthlyRevenue));
        setAnnual(fmt(current.value.annualRevenue));
      } else problems.push(message(current.reason));
      if (dailyList.status === 'fulfilled') setRows(dailyList.value.rows || []);
      else problems.push(message(dailyList.reason));
      if (problems.length) setError([...new Set(problems)].join(' '));
    });
    return () => {
      active = false;
    };
  }, [date, month, readonly, refresh]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const body: {
      day: string;
      dailyRevenue?: number | null;
      monthlyRevenue?: number | null;
      annualRevenue?: number | null;
    } = {
      day: date,
    };
    const fields: Array<
      [keyof Pick<typeof body, 'dailyRevenue' | 'monthlyRevenue' | 'annualRevenue'>, string, string]
    > = [
      ['dailyRevenue', daily, 'dia'],
      ['monthlyRevenue', monthly, 'mês'],
      ['annualRevenue', annual, 'ano'],
    ];
    for (const [key, raw, label] of fields) {
      if (!raw.trim()) {
        if (values?.[key] != null) body[key] = null;
        continue;
      }
      const amount = parseCurrency(raw);
      if (amount === null) {
        setError(`Valor inválido para o faturamento do ${label}. Exemplo: 18.500,00.`);
        return;
      }
      if (values?.[key] !== amount) body[key] = amount;
    }
    if (Object.keys(body).length === 1) {
      setError('Altere ou limpe um valor antes de salvar.');
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await motorolaFetch('records', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + (sessionStorage.getItem('telefluxo_metas_token') || '') },
        body: JSON.stringify(body),
      });
      manualUpdated();
      setDaily('');
      setMonthly('');
      setAnnual('');
      setNotice('Valores salvos. A Home Executiva do Rufino poderá consultar os faturamentos informados.');
      setRefresh((value) => value + 1);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setSaving(false);
    }
  }

  const updateDate = (next: string) => {
    if (!next) return;
    setDate(next);
    setDaily('');
    setMonthly('');
    setAnnual('');
    setNotice('');
  };
  const reference = (asOf: string | null | undefined) =>
    asOf ? `Atualizado em ${dateBR(asOf)}` : 'Aguardando seu lançamento';
  return (
    <div className="moto-page">
      <header className="moto-header">
        <div className="moto-heading">
          <button type="button" className="moto-back" onClick={onBack} aria-label="Voltar ao TeleFluxo">
            <ArrowLeft size={19} />
          </button>
          <span className="moto-brand">
            <BrandLogo brand="Motorola" className="brand-wordmark--wide" />
          </span>
          <div className="moto-heading-copy">
            <small>TELEFLUXO · GRUPO TELECEL</small>
            <h1>{readonly ? 'Operação Motorola' : 'Lançamentos manuais'}</h1>
            <p>
              Faturamento manual ·{' '}
              {readonly ? 'Consulta da diretoria' : String(currentUser?.name || 'Administração')}
            </p>
          </div>
        </div>
        <div className="moto-header-right">
          <span className="moto-identity">
            <LockKeyhole size={14} />
            {readonly ? 'Somente consulta' : 'Área administrativa'}
          </span>
          {onLogout && (
            <button onClick={onLogout} type="button" className="moto-logout">
              Sair
            </button>
          )}
        </div>
      </header>
      <main className="moto-main">
        {!readonly && (
          <div className="manual-tabs">
            <button aria-pressed={!canvas} onClick={() => setCanvas(false)}>
              Motorola
            </button>
            <button aria-pressed={canvas} onClick={() => setCanvas(true)}>
              TIM · CANVASS
            </button>
          </div>
        )}
        {canvas ? (
          <>
            <label className="moto-date">
              Ano
              <select value={canvasYear} onChange={(e) => setCanvasYear(e.target.value)}>
                {Array.from({ length: +brasilToday().slice(0, 4) - 2024 }, (_, i) => (
                  <option key={i}>{+brasilToday().slice(0, 4) - i}</option>
                ))}
              </select>
            </label>
            <MonthlyEditor
              key={'tim' + canvasYear}
              year={canvasYear}
              editable
              canvas
              refresh={refresh}
              onSaved={() => setRefresh((v) => v + 1)}
            />
          </>
        ) : (
          <>
            <div className="moto-topline">
              <div>
                <span className="moto-eyebrow">GESTÃO COMERCIAL · MOTOROLA</span>
                <h2>Faturamento da operação</h2>
                <p>Registre os resultados do dia, mês e ano separadamente.</p>
              </div>
              <label className="moto-date">
                Data de referência
                <input
                  type="date"
                  max={brasilToday()}
                  value={date}
                  onChange={(event) => updateDate(event.target.value)}
                />
              </label>
            </div>
            {error && (
              <div className="moto-error" role="alert">
                <ShieldAlert size={17} />
                <span>{error}</span>
                <button
                  type="button"
                  onClick={() => setRefresh((value) => value + 1)}
                  title="Tentar conectar novamente"
                >
                  <RefreshCw size={16} />
                </button>
              </div>
            )}
            {notice && (
              <div className="moto-ok" role="status">
                <BadgeCheck size={17} />
                {notice}
              </div>
            )}
            <div className={`moto-content${readonly ? ' moto-content-readonly' : ''}`}>
              {!readonly && (
                <section className="moto-panel moto-editor">
                  <div className="moto-panel-title">
                    <div>
                      <span className="moto-eyebrow">LANÇAMENTO MANUAL</span>
                      <h3>
                        <PenLine size={19} /> Informar faturamento
                      </h3>
                    </div>
                    <span className="moto-editor-tag">Lançamento manual</span>
                  </div>
                  <p className="moto-editor-desc">
                    Em branco vale zero. Apagar um valor e salvar remove o lançamento. Os três totais são{' '}
                    <strong>independentes</strong> e não serão somados entre si.
                  </p>
                  <form onSubmit={save} className="moto-form">
                    <div className="moto-inputs">
                      <label>
                        <span>Faturamento do dia</span>
                        <small>Fechamento de {dateBR(date)}</small>
                        <div className="moto-money-field">
                          <span>R$</span>
                          <input
                            inputMode="decimal"
                            aria-label="Faturamento do dia em reais"
                            value={daily}
                            onChange={(e) => setDaily(e.target.value)}
                            placeholder="0,00"
                            autoComplete="off"
                          />
                        </div>
                      </label>
                      <label>
                        <span>Faturamento do mês</span>
                        <small>Acumulado de {month.split('-').reverse().join('/')}</small>
                        <div className="moto-money-field">
                          <span>R$</span>
                          <input
                            inputMode="decimal"
                            aria-label="Faturamento do mês em reais"
                            value={monthly}
                            onChange={(e) => setMonthly(e.target.value)}
                            placeholder="0,00"
                            autoComplete="off"
                          />
                        </div>
                      </label>
                      <label>
                        <span>Faturamento do ano</span>
                        <small>Acumulado de {date.slice(0, 4)}</small>
                        <div className="moto-money-field">
                          <span>R$</span>
                          <input
                            inputMode="decimal"
                            aria-label="Faturamento do ano em reais"
                            value={annual}
                            onChange={(e) => setAnnual(e.target.value)}
                            placeholder="0,00"
                            autoComplete="off"
                          />
                        </div>
                      </label>
                    </div>
                    <button className="moto-save" type="submit" disabled={saving || !values}>
                      <Save size={18} />
                      {saving ? 'Salvando...' : 'Salvar faturamentos'}
                    </button>
                    <p className="moto-footnote">
                      Os valores serão mostrados na Home Executiva. Nenhum dado é inventado ou preenchido
                      automaticamente.
                    </p>
                  </form>
                </section>
              )}
              <section className="moto-panel moto-summary">
                <div className="moto-panel-title">
                  <div>
                    <span className="moto-eyebrow">RESULTADOS CADASTRADOS</span>
                    <h3>Valores informados</h3>
                  </div>
                  <button
                    type="button"
                    className="moto-refresh"
                    onClick={() => setRefresh((value) => value + 1)}
                    title="Atualizar faturamentos"
                  >
                    <RefreshCw size={17} />
                  </button>
                </div>
                <div className="moto-summary-grid">
                  <div className="moto-summary-row">
                    <span className="moto-summary-icon">
                      <CalendarDays size={17} />
                    </span>
                    <div>
                      <small>FATURAMENTO DO DIA</small>
                      <strong>{displayMoney(values?.dailyRevenue)}</strong>
                      <p>{reference(values?.dailyAsOf)}</p>
                    </div>
                  </div>
                  <div className="moto-summary-row">
                    <span className="moto-summary-icon">
                      <CalendarRange size={17} />
                    </span>
                    <div>
                      <small>FATURAMENTO DO MÊS</small>
                      <strong>{displayMoney(values?.monthlyRevenue)}</strong>
                      <p>{reference(values?.monthlyAsOf)}</p>
                    </div>
                  </div>
                  <div className="moto-summary-row">
                    <span className="moto-summary-icon">
                      <Clock3 size={17} />
                    </span>
                    <div>
                      <small>FATURAMENTO DO ANO</small>
                      <strong>{displayMoney(values?.annualRevenue)}</strong>
                      <p>{reference(values?.annualAsOf)}</p>
                    </div>
                  </div>
                </div>
                {readonly && (
                  <p className="moto-readonly">
                    <LockKeyhole size={14} /> Consulta dos valores informados pelo administrador.
                  </p>
                )}
              </section>
            </div>
            {(readonly ||
              String(currentUser?.email || '')
                .trim()
                .toLowerCase() === 'admin@telefluxo.com') && (
              <MonthlyEditor
                key={date.slice(0, 4)}
                year={date.slice(0, 4)}
                editable={!readonly}
                refresh={refresh}
                onSaved={() => setRefresh((v) => v + 1)}
              />
            )}
            <section className="moto-panel moto-daily-panel">
              <div className="moto-panel-title">
                <div>
                  <span className="moto-eyebrow">CONSULTA</span>
                  <h3>Fechamentos registrados</h3>
                </div>
                <span className="moto-month">{month.split('-').reverse().join('/')}</span>
              </div>
              {rows.length ? (
                <div className="moto-table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Dia</th>
                        <th>Faturamento do dia</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.day}>
                          <td>{dateBR(row.day)}</td>
                          <td>{displayMoney(row.dailyRevenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="moto-no-records">
                  Nenhum fechamento informado para este mês. Você pode começar pelo formulário acima.
                </p>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function MonthlyEditor({
  canvas = false,
  year,
  editable,
  refresh,
  onSaved,
}: {
  year: string;
  canvas?: boolean;
  editable: boolean;
  refresh: number;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rows, setRows] = useState<MonthlySale[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    setLoaded(false);
    (canvas ? motorolaFetch<{ rows: MonthlySale[] }>('canvass?year=' + year) : getMonths(year))
      .then((result) => {
        if (active) {
          setRows(result.rows);
          setLoaded(true);
          setError('');
        }
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [year, refresh, canvas]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const changed = Object.entries(draft)

      .map(([month, raw]) => ({ month, amount: raw.trim() ? parseCurrency(raw) : null }));
    if (!changed.length || changed.some((row) => row.amount === null && !!draft[row.month].trim())) {
      setError('Informe valores válidos nos meses desejados.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await motorolaFetch(canvas ? 'canvass' : 'months', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + (sessionStorage.getItem('telefluxo_metas_token') || '') },
        body: JSON.stringify({ year, rows: changed }),
      });
      setDraft({});
      setNotice('Fechamentos mensais salvos.');
      manualUpdated();
      onSaved();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="moto-panel moto-daily-panel">
      <div className="moto-panel-title">
        <div>
          <span className="moto-eyebrow">Histórico anual · {year}</span>
          <h3>{canvas ? 'CANVASS mensal · TIM' : 'Faturamento mês a mês'}</h3>
        </div>
      </div>
      {editable && (
        <p>
          Em branco vale zero. Apague e salve para remover.{' '}
          {canvas
            ? 'Escolha o mês da projeção. O valor entra uma única vez na tendência, sem multiplicação pelos dias.'
            : 'O acumulado anual manual é separado.'}
        </p>
      )}
      <form onSubmit={submit}>
        <div className="moto-month-grid">
          {Array.from({ length: 12 }, (_, i) => {
            const month = year + '-' + String(i + 1).padStart(2, '0');
            const label = new Date(+year, i, 1).toLocaleDateString('pt-BR', { month: 'long' });
            const row = rows.find((r) => r.month === month);
            const future = month > brasilToday().slice(0, 7);
            return (
              <label key={month}>
                <b>{label}</b>
                <small>
                  {future
                    ? 'Mês futuro'
                    : row
                      ? formatMoney(row.amount) + (canvas ? '' : ' · até ' + dateBR(row.asOf))
                      : '—'}
                </small>
                {editable && (
                  <input
                    disabled={!loaded || busy || future}
                    value={draft[month] ?? (row ? row.amount.toFixed(2).replace('.', ',') : '')}
                    onChange={(e) => {
                      setDraft({ ...draft, [month]: e.target.value });
                      setNotice('');
                    }}
                    placeholder="R$"
                    inputMode="decimal"
                    aria-label={label + ' de ' + year}
                  />
                )}
              </label>
            );
          })}
        </div>
        {error && (
          <p role="alert" className="moto-error">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="moto-ok">
            {notice}
          </p>
        )}
        {editable && (
          <button type="submit" disabled={busy || !loaded} className="moto-save">
            <Save size={16} />
            {busy ? 'Salvando…' : 'Salvar alterações'}
          </button>
        )}
      </form>
    </section>
  );
}
