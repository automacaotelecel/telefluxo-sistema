import { cached, invalidateExecutive, useExecutiveRevision } from './executiveCache';
import ExecutiveEvolution from './ExecutiveEvolution';
import { useEffect, useState } from 'react';
import { ArrowLeft, CalendarDays, ChartNoAxesCombined, RefreshCw, TrendingUp, Wallet } from 'lucide-react';
import {
  figures,
  pad,
  type Mode,
  brands,
  loadOperations,
  months,
  sum,
  type Brand,
  type Value,
} from './executiveData';
import { dateBR, count, money, pct } from './tim/timApi';
import ExecutiveStores, { withServices, serviceTotals } from './ExecutiveStores';
import './ExecutiveOperations.css';

import { Calendario } from './RufinoComparativos';
import type { Intervalo } from './rufinoCompare';
import RufinoHome, { servicesFor, serviceProjection } from './RufinoHome';
function delta(v: Value) {
  return <b className={v == null || !v ? '' : v > 0 ? 'eo-up' : 'eo-down'}>{pct(v)}</b>;
}
type Props = { userId: string; today: string; name: string; back: () => void };
type Data = Awaited<ReturnType<typeof loadOperations>>;
export default function ExecutiveOperations({ userId, today, name }: Props) {
  const [intervalo, setIntervalo] = useState<Intervalo | null>(null);
  const [calendario, abrirCalendario] = useState(false);
  const [liquido, setLiquido] = useState(false);
  const [mode, setMode] = useState<Mode>('month'),
    [year, setYear] = useState(+today.slice(0, 4)),
    [month, setMonth] = useState(+today.slice(5, 7)),
    maxYear = +today.slice(0, 4),
    limit = year === maxYear ? +today.slice(5, 7) : 12,
    m = mode === 'year' ? limit : Math.min(limit, month),
    period = year + '-' + pad(m),
    revision = useExecutiveRevision(),
    [active, setActive] = useState<Brand>('Samsung'),
    [brand, select] = useState<Brand | null>(null),
    [service, showService] = useState(false);
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(false);
  const [live, setLive] = useState<Data | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setData((old) => (old?.to.slice(0, 7) === period ? old : null));
    setError(false);
    if (period !== today.slice(0, 7))
      cached(
        userId,
        'operations-' + today + '-' + today.slice(0, 7),
        () => loadOperations(userId, today, today.slice(0, 7), AbortSignal.timeout(60000)),
        (d) => !d.warnings.length,
      )
        .then((d) => {
          if (!controller.signal.aborted) setLive(d);
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setLive(null);
            setError(true);
          }
        });
    cached(
      userId,
      'operations-' + today + '-' + period,
      () => loadOperations(userId, today, period, AbortSignal.timeout(60000)),
      (d) => !d.warnings.length,
    )
      .then((d) => {
        if (!controller.signal.aborted) {
          setData(d);
          if (period === today.slice(0, 7)) setLive(d);
        }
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
    if (b) setActive(b);
    select(b);
    showService(services);
    document.querySelector('.eo-page')?.scrollIntoView({ block: 'start' });
  }
  const ready = data?.to.slice(0, 7) === period ? data : null;
  const ops = ready?.ops || [],
    op = ops.find((o) => o.brand === brand);
  const rows = op ? [op] : ops,
    services = (ready?.services || []).filter((r) =>
      mode === 'month' ? r.month === period : r.month >= year + '-01' && r.month <= period,
    ),
    s = serviceTotals(services);
  const overview = !brand,
    current = period === today.slice(0, 7),
    to = ready?.to || today;
  const measured = rows.map((o) => ({
    ...figures(o, mode, to, today),
    brand: o.brand,
    partial: mode === 'month' ? !o.monthComplete : !o.yearComplete,
  }));
  const targets = measured.filter((r) => r.brand !== 'Motorola');
  const total = sum(measured.map((r) => r.revenue));
  const insured = sum(targets.map((r) => r.premium));
  const salesOK = measured.every((r) => r.revenue != null && !r.partial);
  const ok = salesOK && targets.every((r) => r.total != null);
  const pending = measured.flatMap((r) => [
    ...(r.partial ? [r.brand + ' · vendas'] : []),
    ...(r.brand !== 'Motorola' && !r.complete ? [r.brand + ' · seguros'] : []),
  ]);
  const info = ready ? servicesFor(ready, mode) : null;
  const projection = ready ? serviceProjection(ready, mode, today) : null;
  const commissionPartial = info?.partial ?? true;
  const metrics = [
    ['Faturamento', total, salesOK ? 'Todas as vendas' : 'Dados parciais', Wallet],
    [
      'Seguros',
      insured,
      targets.length
        ? count(targets.some((r) => r.policyCount == null) ? null : sum(targets.map((r) => r.policyCount))) +
          ' seguros' +
          (targets.some((r) => !r.complete) ? ' · parcial' : '')
        : 'Sem base de seguros',
      CalendarDays,
    ],
    [
      'Total',
      ok ? sum([total, insured]) : null,
      ok
        ? brand === 'Motorola'
          ? 'Somente vendas manuais'
          : 'Faturamento + Seguros'
        : 'Cobertura incompleta',
      ChartNoAxesCombined,
    ],
    current
      ? ([
          'Tendência de vendas',
          salesOK && measured.every((r) => r.projection != null)
            ? sum(measured.map((r) => r.projection))
            : null,
          mode === 'month' ? 'Projeção do mês' : 'Projeção do ano',
          TrendingUp,
        ] as const)
      : ([
          'Aparelhos',
          targets.length && targets.every((r) => r.devices != null)
            ? sum(targets.map((r) => r.devices))
            : null,
          overview ? 'Samsung e TIM' : 'Dentro do faturamento',
          TrendingUp,
        ] as const),
  ] as const;
  const salesWithServices = (revenue: Value) => withServices(revenue, info?.value ?? null);
  const timMetrics = [
    metrics[0],
    [
      'Serviços TIM',
      info?.value ?? null,
      commissionPartial ? 'Parcial · confira as datas' : 'Comissões + reembolsos',
      TrendingUp,
    ],
    [
      'Faturamento + Serviços',
      salesWithServices(total),
      info?.value == null
        ? 'Serviços indisponíveis'
        : !salesOK || commissionPartial
          ? 'Parcial · valores disponíveis'
          : 'Vendas + serviços',
      ChartNoAxesCombined,
    ],
    [
      'Seguros TIM',
      insured,
      insured == null
        ? 'Sem dados no período'
        : count(measured[0]?.policyCount) +
          (measured[0]?.policyCount === 1 ? ' seguro' : ' seguros') +
          (measured[0]?.complete ? '' : ' · parcial'),
      CalendarDays,
    ],
    ['Faturamento + Seguros', metrics[2][1], ok ? 'Total · sem comissões' : 'Cobertura incompleta', Wallet],
  ] as const;
  const excluded = (ready?.excluded || []).filter((r) => mode !== 'month' || r.month === period);
  const excludedCount = excluded.reduce((a, r) => a + r.records, 0);
  const range = dateBR((mode === 'month' ? period : year + '-01') + '-01') + ' a ' + dateBR(to);
  const porData = overview && intervalo != null;
  const selecionado = porData ? 'ytd' : mode;
  const filters = (
    <>
      {' '}
      <div className="exec-segment">
        {(['month', 'ytd', 'year'] as const).map((key, i) => (
          <button
            key={key}
            className={selecionado === key ? 'active' : ''}
            aria-pressed={selecionado === key}
            onClick={() => {
              if (key === 'ytd') { abrirCalendario(true); return; }
              setIntervalo(null);
              setMode(key);
            }}
          >
            {['Mês', 'Período', 'Ano'][i]}
          </button>
        ))}
      </div>
      {porData ? (
        <button className="rc-escolha" onClick={() => abrirCalendario(true)}>
          <CalendarDays size={17} />{dateBR(intervalo.de)} até {dateBR(intervalo.ate)}
        </button>
      ) : <>
      {mode !== 'year' && (
        <select aria-label="Mês de referência" value={m} onChange={(e) => setMonth(+e.target.value)}>
          {months.slice(0, limit).map((v, i) => (
            <option key={v} value={i + 1}>
              {mode === 'ytd' ? 'Até ' : ''}
              {v}
            </option>
          ))}
        </select>
      )}
      <select aria-label="Ano de referência" value={year} onChange={(e) => setYear(+e.target.value)}>
        {Array.from({ length: maxYear - 2024 }, (_, i) => (
          <option key={i}>{maxYear - i}</option>
        ))}
      </select>
      </>}
      {calendario && <Calendario
        inicial={intervalo ?? (year >= 2026 ? { de: period + '-01', ate: current ? today : new Date(Date.UTC(year, m, 0)).toISOString().slice(0,10) } : { de: today.slice(0,7) + '-01', ate: today })}
        hoje={today}
        fechar={() => abrirCalendario(false)}
        aplicar={(p) => {
          abrirCalendario(false);
          setIntervalo(p);
          if (!overview) go(null);
        }}
      />}
    </>
  );
  if (overview)
    return (
      <RufinoHome
        active={active}
        setActive={setActive}
        data={ready}
        live={current ? ready : live}
        name={name}
        filters={filters}
        userId={userId}
        revision={revision}
        intervalo={intervalo}
        liquido={liquido}
        setLiquido={setLiquido}
        today={today}
        mode={mode}
        go={go}
        error={error}
      />
    );
  return (
    <main className="exec-content eo-page">
      <header className="exec-header">
        <div>
          <span className="exec-eyebrow">Grupo Telecel · Diretoria</span>
          <h1>{brand || 'Olá, ' + name + '.'}</h1>
          <p>
            {service ? 'Serviços e seguros' : op ? op.note : 'Resumo das operações'} {ready && ' · ' + range}
          </p>
        </div>
        <div className="eo-controls">
          {filters}
          <button className="exec-refresh" onClick={invalidateExecutive}>
            <RefreshCw size={15} /> Atualizar
          </button>
        </div>
      </header>
      <div className="eo-flex">
        <div className="exec-segment">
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
        </div>
        {brand === 'TIM' && (
          <div className="exec-segment">
            <button className={!service ? 'active' : ''} onClick={() => showService(false)}>
              Faturamento
            </button>
            <button className={service ? 'active' : ''} onClick={() => showService(true)}>
              Serviços e seguros
            </button>
          </div>
        )}
      </div>
      {!ready || !data ? (
        <div role="status" className="eo-box">
          {error ? 'Falha ao carregar as operações. Clique em Atualizar.' : 'Carregando operações…'}
        </div>
      ) : (
        <>
          {data.warnings.length > 0 && (
            <p role="alert">Consulta indisponível — {data.warnings.join(' · ')}. Tente atualizar.</p>
          )}
          {
            <div className={brand === 'TIM' ? 'eo-metrics eo-tim-summary' : 'eo-metrics'}>
              {(brand === 'TIM' ? timMetrics : metrics).map(([title, value, caption, Icon]) => (
                <article className="eo-box" key={title}>
                  <Icon size={19} />
                  <div>
                    <small>{title}</small>
                    <strong>{money(value)}</strong>
                    <small>{caption}</small>
                  </div>
                </article>
              ))}
            </div>
          }
          {brand === 'TIM' && info && (
            <>
              <div className="eo-box eo-breakdown">
                {(
                  [
                    ['Comissões', info.commission],
                    ['Price Oferta', info.price],
                    ['ADM', info.adm],
                    ['Rebate', info.rebate],
                    ...(current && mode === 'month'
                      ? [
                          ['CANVASS', data.canvass],
                          ['Tendência com serviços', projection],
                        ]
                      : []),
                  ] as [string, Value][]
                ).map(([k, v]) => (
                  <div key={k}>
                    <small>{k}</small>
                    <strong>{money(v)}</strong>
                  </div>
                ))}
              </div>
              <small>
                Últimos registros · Vendas {data.timLast ? dateBR(data.timLast) : '—'} · Comissões{' '}
                {info.lastFee ? dateBR(info.lastFee) : '—'} · Reembolsos{' '}
                {info.lastRef ? dateBR(info.lastRef) : '—'} · Seguros{' '}
                {measured[0].last ? dateBR(measured[0].last) : '—'}.{' '}
                {current &&
                  mode === 'month' &&
                  (projection == null
                    ? 'Tendência com serviços aguarda fontes com o mesmo corte e consulta do CANVASS.'
                    : 'CANVASS somado uma vez na tendência com serviços.')}{' '}
                {excludedCount > 0 && count(excludedCount) + ' seguros excluídos pelo status.'}
              </small>
            </>
          )}
          {!service && brand !== 'TIM' && !ok && pending.length > 0 && (
            <small role="status">Total indisponível. Confira a cobertura de {pending.join(' / ')}.</small>
          )}
          {op && !service && brand !== 'Motorola' && (
            <div className="eo-box eo-breakdown">
              <div>
                <small>Aparelhos</small>
                <strong>{money(measured[0].devices)}</strong>
              </div>
              {brand === 'TIM' ? (
                <div>
                  <small>{current ? 'Tendência de vendas' : 'Ativações'}</small>
                  <strong>{current ? money(measured[0].projection) : count(s.records)}</strong>
                </div>
              ) : (
                <div>
                  <small>Serviços faturados</small>
                  <strong>{money(measured[0].services)}</strong>
                </div>
              )}
              {current && (
                <>
                  <div>
                    <small>Tendência de seguros</small>
                    <strong>{money(measured[0].insuranceTrend)}</strong>
                  </div>
                  <div>
                    <small>Tendência com seguros</small>
                    <strong>{money(measured[0].withInsurance)}</strong>
                  </div>
                </>
              )}
              <div>
                <small>Variação de vendas vs. {year - 1}</small>
                <strong>{delta(measured[0].growth)}</strong>
              </div>
            </div>
          )}
          {op && !service && (
            <ExecutiveEvolution
              accumulated={mode !== 'month'}
              key={op.brand + mode + period}
              user={userId}
              op={op}
              to={data.to}
              samsungDays={data.samsungDays}
              revision={revision}
            />
          )}
          {op && op.brand === 'Motorola' ? (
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
                key={brand + String(service) + period + mode}
                mode={mode}
                to={to}
                today={today}
                op={op}
                period={period}
                services={service ? services : undefined}
                commissionRows={services}
                refunds={info?.ref ?? []}
              />
            )
          )}
          <small>
            {service
              ? 'Cada linha de API_SERVIÇOS conta como um registro, incluindo todos os status. Os filtros da tabela não alteram os cartões da operação.'
              : 'Participação sobre as vendas disponíveis. O total exige cobertura de vendas e seguros em cada mês. ' +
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
