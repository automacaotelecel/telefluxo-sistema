import { useEffect, useState } from 'react';
import { BarChart, Bar, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from 'recharts';
import { cached } from './executiveCache';
import { money, shortMoney, timGet, dateBR } from './tim/timApi';
import { motorolaRecords } from '../lib/motorolaApi';
import { sum, type Operation } from './executiveData';

type Day = { day: string; amount: number };
export default function ExecutiveEvolution({
  accumulated,
  user,
  op,
  to,
  samsungDays,
  revision,
}: {
  accumulated: boolean;
  user: string;
  op: Operation;
  to: string;
  samsungDays: Day[];
  revision: number;
}) {
  const [monthly, toggle] = useState(accumulated);
  const [rows, setRows] = useState<Day[] | null>(null);
  const [error, setError] = useState(false);
  const year = +to.slice(0, 4),
    period = to.slice(0, 7);
  useEffect(() => {
    let active = true;
    setError(false);
    if (op.brand === 'Samsung') {
      setRows(samsungDays);
      return;
    }
    cached(user, op.brand + '-days-' + to, async () => {
      if (op.brand === 'TIM') {
        const response = await timGet<{ rows: { date: string; revenue: number }[] }>(
          'annual/details?view=daily&from=' + period + '-01&to=' + to + '&size=31',
        );
        return response.rows.map((r) => ({ day: r.date, amount: r.revenue }));
      }
      const { rows } = await motorolaRecords(period);
      return rows.filter((r) => r.day <= to).map((r) => ({ day: r.day, amount: r.dailyRevenue }));
    })
      .then((r) => {
        if (active) setRows(r);
      })
      .catch(() => {
        if (active) {
          setRows(null);
          setError(true);
        }
      });
    return () => {
      active = false;
    };
  }, [user, op.brand, to, samsungDays, revision, period]);
  const days = new Map((rows || []).map((d) => [+d.day.slice(-2), d.amount]));
  const chart: { name: string; now: number | null; before: number | null }[] = monthly
    ? op.series
    : Array.from({ length: +to.slice(-2) }, (_, i) => ({
        name: String(i + 1).padStart(2, '0'),
        now: days.get(i + 1) ?? null,
        before: null,
      }));
  const dailyTotal = sum((rows || []).map((d) => d.amount));
  const partial = dailyTotal != null && (op.month == null || Math.abs(dailyTotal - op.month) > 0.009);
  return (
    <>
      {op.regions.length > 0 && (
        <section className="eo-regions" aria-label="Faturamento por região">
          {op.regions.map((r) => (
            <article className="eo-box" key={r.name}>
              <div className="eo-flex">
                <b>{r.name === '—' ? 'Sem região' : r.name}</b>
                <small>{accumulated ? 'Acumulado' : 'Mês'}</small>
              </div>
              <strong>{money(accumulated ? r.ytd : r.month)}</strong>
              <small>
                {accumulated ? period : 'Acumulado'} · {money(accumulated ? r.month : r.ytd)}
              </small>
            </article>
          ))}
        </section>
      )}
      <section className="eo-box eo-evolution">
        <div className="eo-flex">
          <div>
            <span className="exec-eyebrow">{op.brand} · Faturamento</span>
            <h2>{monthly ? 'Evolução mensal' : 'Vendas por dia'}</h2>
          </div>
          <div className="exec-segment">
            <button className={monthly ? '' : 'active'} onClick={() => toggle(false)}>
              Dia a dia · {period.slice(-2)}/{year}
            </button>
            <button className={monthly ? 'active' : ''} onClick={() => toggle(true)}>
              Mês a mês
            </button>
          </div>
        </div>
        {monthly ? (
          <small>
            Comparação mensal · <b style={{ color: '#61789d' }}>● {year - 1}</b>　
            <b style={{ color: '#c35c10' }}>● {year}</b>
          </small>
        ) : (
          <small>
            Até {dateBR(to)} · {days.size} dias com registros
            {partial ? ' · Soma diária de ' + money(dailyTotal) + ' diferente do total mensal.' : ''}
          </small>
        )}
        {chart.some((d) => d.now != null || d.before != null) ? (
          <div style={{ height: 202, marginTop: 12 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="#eef1f7" />
                <XAxis dataKey="name" tickLine={false} minTickGap={8} axisLine={false} fontSize={11} />
                <YAxis
                  tickFormatter={shortMoney}
                  tickLine={false}
                  axisLine={false}
                  width={82}
                  fontSize={11}
                />
                <Tooltip
                  cursor={{ fill: '#f3f6fc' }}
                  formatter={(v: unknown) => money(v)}
                  labelFormatter={(v) => (monthly ? String(v) : 'Dia ' + v)}
                />
                {monthly && (
                  <Bar
                    dataKey="before"
                    name={String(year - 1)}
                    fill="#bdcde6"
                    maxBarSize={34}
                    radius={[4, 4, 0, 0]}
                  />
                )}
                <Bar
                  dataKey="now"
                  name={monthly ? String(year) : 'Faturamento'}
                  fill="#f47b25"
                  maxBarSize={34}
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p>
            {monthly
              ? 'Sem histórico mensal disponível.'
              : error
                ? 'Falha ao consultar as vendas diárias. Tente atualizar.'
                : !rows
                  ? 'Consultando vendas…'
                  : 'Não há lançamentos diários para este mês. Consulte a evolução mês a mês.'}
          </p>
        )}
      </section>
    </>
  );
}
