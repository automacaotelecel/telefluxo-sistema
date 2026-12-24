import { cached, invalidateExecutive, useExecutiveRevision } from './executiveCache';
import ExecutiveEvolution from './ExecutiveEvolution';
import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  CalendarDays,
  ChartNoAxesCombined,
  RefreshCw,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { brands, loadOperations, months, sum, type Brand, type Operation, type Value } from './executiveData';
import { count, money, pct } from './tim/timApi';
import ExecutiveStores, { serviceTotals } from './ExecutiveStores';
import './ExecutiveOperations.css';

function Chart({ op, year }: { op: Operation; year: number }) {
  const points = op.series.slice(-6);
  const max = Math.max(1, ...points.flatMap((p) => [p.before || 0, p.now || 0]));
  return (
    <div className="eo-chart">
      <div className="eo-flex">
        <b>Evolução mensal</b>
        <small>
          ● {year - 1}　<span>● {year}</span>
        </small>
      </div>
      <div className="eo-bars">
        {points.map((p) => (
          <div
            key={p.name}
            title={p.name + ' ' + (year - 1) + ' · ' + money(p.before) + ' / ' + year + ' · ' + money(p.now)}
          >
            <div>
              {[p.before, p.now].map((v, i) => (
                <i key={i} style={{ height: (Math.max(0, v || 0) / max) * 100 + '%' }} />
              ))}
            </div>
            {p.name}
          </div>
        ))}
      </div>
    </div>
  );
}
function delta(v: Value) {
  return <b className={v == null || !v ? '' : v > 0 ? 'eo-up' : 'eo-down'}>{pct(v)}</b>;
}
type Props = { userId: string; today: string; name: string; back: () => void };
type Data = Awaited<ReturnType<typeof loadOperations>>;
export default function ExecutiveOperations({ userId, today, name, back }: Props) {
  const [period, setPeriod] = useState(today.slice(0, 7)),
    revision = useExecutiveRevision(),
    [brand, select] = useState<Brand | null>(null),
    [service, showService] = useState(false);
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(false);
  const year = +period.slice(0, 4),
    m = +period.slice(-2),
    month = months[m - 1] + ' / ' + year;
  useEffect(() => {
    const controller = new AbortController();
    setData((old) => (old?.to.slice(0, 7) === period ? old : null));
    setError(false);
    cached(
      userId,
      'operations-' + today + '-' + period,
      () => loadOperations(userId, today, period, AbortSignal.timeout(60000)),
      (d) => !d.warnings.length,
    )
      .then((d) => {
        if (!controller.signal.aborted) setData(d);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(true);
        }
      });
    return () => controller.abort();
  }, [period, revision, userId, today]);
  function go(b: Brand | null, services = false) {
    select(b);
    showService(services);
    document.querySelector('.eo-page')?.scrollIntoView({ block: 'start' });
  }
  const ops = data?.ops || [],
    op = ops.find((o) => o.brand === brand);
  const rows = op ? [op] : ops,
    services = data?.services || [],
    s = serviceTotals(services.filter((r) => r.month === period));
  const metrics = [
    ['Faturamento do mês', 'month', Wallet],
    ['Tendência do mês', 'forecast', TrendingUp],
    ['Acumulado do ano', 'ytd', CalendarDays],
    ['Tendência do ano', 'yearForecast', ChartNoAxesCombined],
  ] as const;
  const overview = !brand;
  const total = sum(ops.map((o) => o.month));
  const current = period === today.slice(0, 7);
  return (
    <main className="exec-content eo-page">
      <header className="exec-header">
        <div>
          <span className="exec-eyebrow">Grupo Telecel · Diretoria</span>
          <h1>{brand || 'Olá, ' + name + '.'}</h1>
          <p>
            {op ? op.note : 'Desempenho das operações'} · {month} · Acumulado de janeiro a{' '}
            {months[m - 1].toLowerCase()}
          </p>
        </div>
        <div className="eo-controls">
          <select aria-label="Mês de referência" value={period} onChange={(e) => setPeriod(e.target.value)}>
            {Array.from({ length: (+today.slice(0, 4) - 2025) * 12 + +today.slice(5, 7) }, (_, i) => {
              const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 - i, 1));
              return (
                <option key={i} value={d.toISOString().slice(0, 7)}>
                  {months[d.getUTCMonth()]} / {d.getUTCFullYear()}
                </option>
              );
            })}
          </select>
          <button className="exec-refresh" onClick={invalidateExecutive}>
            <RefreshCw size={15} /> Atualizar
          </button>
        </div>
      </header>
      <div className="eo-flex">
        <div className="exec-segment">
          {overview ? (
            <>
              <button onClick={back}>Visão geral</button>
              <button className="active" aria-current="page">
                <BarChart3 size={16} /> Operações
              </button>
            </>
          ) : (
            <>
              <button onClick={() => go(null)}>
                <ArrowLeft size={15} /> Operações
              </button>
              {brands.map((b) => (
                <button key={b} className={brand === b ? 'active' : ''} onClick={() => go(b)}>
                  {b}
                </button>
              ))}
            </>
          )}
        </div>
        {brand === 'TIM' && (
          <div className="exec-segment">
            <button className={!service ? 'active' : ''} onClick={() => showService(false)}>
              Faturamento
            </button>
            <button className={service ? 'active' : ''} onClick={() => showService(true)}>
              Serviços · {count(s.records)} no mês
            </button>
          </div>
        )}
      </div>
      {!data ? (
        <div role="status" className="eo-box">
          {error ? 'Falha ao carregar as operações. Clique em Atualizar.' : 'Carregando operações…'}
        </div>
      ) : (
        <>
          {data.warnings.length > 0 && (
            <p role="alert">Consulta indisponível — {data.warnings.join(' · ')}. Tente atualizar.</p>
          )}
          {!service && (
            <div className="eo-metrics">
              {metrics.map(([title, key, Icon]) => {
                const available = rows.filter((o) => o[key] != null);
                const partial =
                  available.length !== rows.length ||
                  available.some((o) => o.partial && (key === 'ytd' || o.brand === 'Motorola'));
                return (
                  <article className="eo-box" key={key}>
                    <Icon size={19} />
                    <div>
                      <small>{!current && key === 'forecast' ? 'Fechamento do mês' : title}</small>
                      <strong>{money(sum(available.map((o) => o[key])))}</strong>
                      <small>
                        {!available.length
                          ? 'Indisponível'
                          : (partial ? 'Parcial · ' : '') +
                            (overview
                              ? available.length + ' de 3 operações'
                              : key === 'ytd' && brand !== 'Motorola'
                                ? op?.coverage + ' de ' + m + ' meses'
                                : month)}
                      </small>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {op && !service && (
            <ExecutiveEvolution
              key={op.brand + period}
              user={userId}
              op={op}
              to={data.to}
              samsungDays={data.samsungDays}
              revision={revision}
            />
          )}
          {overview ? (
            <div className="eo-cards">
              {ops.map((o) => {
                const share = total && o.month != null ? (o.month / total) * 100 : null;
                return (
                  <article className="eo-box eo-card" key={o.brand}>
                    <div className="eo-flex">
                      <h2>{o.brand}</h2>
                      <small>
                        {o.brand === 'Motorola'
                          ? 'Manual'
                          : count(o.stores.length) + (o.stores.length === 1 ? ' loja' : ' lojas')}
                      </small>
                    </div>
                    <div className="eo-flex">
                      <small>Participação no mês</small>
                      <b>{share == null ? '—' : share.toFixed(1).replace('.', ',') + '%'}</b>
                    </div>
                    <progress max="100" value={Math.max(0, share || 0)} />
                    <dl>
                      {[
                        ['Vendas no mês', money(o.month)],
                        [current ? 'Tendência mensal' : 'Fechamento do mês', money(o.forecast)],
                        ['Variação mensal', delta(o.delta)],
                        ['Acumulado no ano', money(o.ytd)],
                        ['Tendência anual', money(o.yearForecast)],
                        ['Variação acumulada', delta(o.yearDelta)],
                      ].map(([title, v]) => (
                        <div key={String(title)}>
                          <dt>{title}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                    <small>
                      {o.note}
                      {o.partial && ' · Parcial'}
                      {o.brand !== 'Motorola' && o.partial && ' (' + o.coverage + '/' + m + ' meses)'}
                    </small>
                    {o.brand === 'TIM' && (
                      <button className="eo-highlight" onClick={() => go('TIM', true)}>
                        <span>
                          Serviços no mês <ArrowRight size={14} />
                        </span>
                        <strong>
                          {count(s.records)} serviços · {money(s.plan)} em planos
                        </strong>
                      </button>
                    )}
                    <Chart op={o} year={year} />
                    <button className="eo-link" onClick={() => go(o.brand)}>
                      Ver detalhes de {o.brand} <ArrowRight size={15} />
                    </button>
                  </article>
                );
              })}
            </div>
          ) : op && op.brand === 'Motorola' ? (
            <section className="eo-box">
              <h2>Resumo da Motorola</h2>
              <p>{op.note}</p>
              <p>
                A base manual contém totais da operação. O detalhamento por loja depende de lançamentos por
                filial.
              </p>
            </section>
          ) : (
            op && (
              <ExecutiveStores
                key={brand + String(service) + period}
                op={op}
                period={period}
                services={service ? services : undefined}
              />
            )
          )}
          <small>
            {service
              ? 'Cada registro da planilha conta como um serviço, incluindo todos os status. Plano, franquia e comissão são medidas independentes e ficam fora das vendas.'
              : 'Participação sobre as vendas disponíveis. ' +
                (current
                  ? 'Variações comparam o fechamento projetado do mês e do acumulado com os mesmos períodos de ' +
                    (year - 1) +
                    '. A tendência anual usa o ritmo diário do ano.'
                  : 'Variações contra os mesmos períodos de ' +
                    (year - 1) +
                    '. A tendência anual fica disponível no mês atual.') +
                ' — indica dado indisponível.'}
          </small>
        </>
      )}
    </main>
  );
}
