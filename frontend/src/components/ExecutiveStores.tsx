import { Fragment, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Search } from 'lucide-react';
import { sum, months, type Operation, type Service, type Value } from './executiveData';
import { count, dateBR, label, money, norm, pct, storeName } from './tim/timApi';

export function serviceTotals(rows: Service[]) {
  const total = (field: keyof Service) => sum(rows.map((r) => r[field] as Value));
  return {
    records: total('records'),
    plan: total('plan_value'),
    franchise: total('franchise'),
    commission: total('commission'),
    known: [total('plan_known'), total('franchise_known'), total('commission_known')],
    released: total('released'),
    pending: total('pending_docs'),
  };
}
function group(rows: Service[], by: 'store' | 'category') {
  const map = new Map<string, Service[]>();
  for (const row of rows) {
    const key = row[by] || 'SEM CLASSIFICACAO';
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(row);
  }
  return Array.from(map, ([id, entries]) => {
    const s = serviceTotals(entries);
    return {
      id,
      store: by === 'store' ? storeName(id) : label(id),
      area: by === 'store' ? entries[0].area : '',
      entries,
      values: [s.records, s.plan, s.franchise, s.commission, s.released, s.pending],
      known: s.known,
    };
  }).sort((a, b) => (b.values[0] || 0) - (a.values[0] || 0));
}
type Row = { id: string; store: string; area: string; entries: Service[]; values: Value[]; known: Value[] };
function Cells({ row, services }: { row: Row; services: boolean }) {
  return (
    <>
      {row.values.map((v, i) => {
        const percent = !services && (i === 2 || i === 5);
        const missing = services && i >= 1 && i <= 3 && row.known[i - 1] !== row.values[0];
        return (
          <td
            key={i}
            title={
              missing ? count(row.known[i - 1]) + ' de ' + count(row.values[0]) + ' preenchidos' : undefined
            }
            className={percent && v ? (v > 0 ? 'eo-up' : 'eo-down') : ''}
          >
            {percent ? pct(v) : services && (i === 0 || i >= 4) ? count(v) : money(v)}
            {missing && v != null ? ' *' : ''}
          </td>
        );
      })}
    </>
  );
}
export default function ExecutiveStores({
  op,
  period,
  services,
}: {
  op: Operation;
  period: string;
  services?: Service[];
}) {
  const [year, setYear] = useState(false),
    [area, setArea] = useState(''),
    [search, setSearch] = useState(''),
    [category, setCategory] = useState(''),
    [page, setPage] = useState(0),
    [open, setOpen] = useState('');
  const [sort, setSort] = useState({ i: 2, descending: true });
  const isService = !!services;
  const filtered = (services || []).filter((r) => year || r.month === period);
  const categories = [...new Set(filtered.map((r) => r.category))].sort();
  const source: Row[] = isService
    ? group(
        filtered.filter((r) => !category || category === r.category),
        'store',
      )
    : op.stores.map((r) => ({
        ...r,
        entries: [],
        known: [],
        values: [r.month, r.forecast, r.delta, r.ytd, r.yearForecast, r.yearDelta],
      }));
  const areas = [...new Set(source.map((r) => r.area))].sort();
  const rows = source.filter(
    (r) => (!area || area === r.area) && norm(r.store).includes(norm(search).replace(/^TIM /, '')),
  );
  const value = (r: Row) => (sort.i === 0 ? r.store : sort.i === 1 ? r.area : r.values[sort.i - 2]);
  rows.sort((a, b) => {
    const x = value(a),
      y = value(b);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1;
    return (
      (sort.descending ? -1 : 1) *
        (typeof x === 'string' ? x.localeCompare(String(y), 'pt-BR') : Number(x) - Number(y)) ||
      a.store.localeCompare(b.store)
    );
  });
  const entries = rows.flatMap((r) => r.entries);
  const totals = serviceTotals(entries);
  const available = [...new Set((services || []).map((r) => r.month))].sort();
  const last = filtered.reduce((a, b) => (a > b.last ? a : b.last), '');
  const headings = [
    'Loja',
    'UF',
    ...(isService
      ? ['Serviços', 'Valor dos planos', 'Franquia', 'Comissão', 'Liberados', 'Doc. pendente']
      : ['Vendas no mês', 'Tend. mês', 'Var. mês', 'Acum. ano', 'Tend. ano', 'Var. acum.']),
  ];
  const reset = () => {
    setPage(0);
    setOpen('');
  };
  const change = (v: boolean) => {
    setYear(v);
    setCategory('');
    setArea('');
    reset();
  };
  const pages = Math.max(1, Math.ceil(rows.length / 12));
  const month = months[+period.slice(-2) - 1] + ' / ' + period.slice(0, 4);
  return (
    <section className="eo-box eo-stores">
      <div className="eo-flex">
        <div>
          <span className="exec-eyebrow">
            {op.brand} · {count(rows.length)} lojas
          </span>
          <h2>{isService ? 'Serviços por loja' : 'Vendas por loja'}</h2>
        </div>
        {isService && (
          <div className="exec-segment">
            <button className={!year ? 'active' : ''} onClick={() => change(false)}>
              {month}
            </button>
            <button className={year ? 'active' : ''} onClick={() => change(true)}>
              Acumulado do ano
            </button>
          </div>
        )}
      </div>
      {isService && (
        <p>
          Por data de ativação ·{' '}
          {year
            ? 'Meses com registros em ' +
              period.slice(0, 4) +
              ' — ' +
              (available.map((m) => months[+m.slice(-2) - 1]).join(', ') || 'nenhum')
            : month}
          {last && ' · Última ativação em ' + dateBR(last)}
          {year && available.length < +period.slice(-2) && ' · Acumulado parcial'}
        </p>
      )}
      <div className="eo-controls">
        <label>
          <Search size={15} />
          <input
            placeholder="Buscar loja"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              reset();
            }}
          />
        </label>
        <select
          aria-label="Filtrar UF"
          value={area}
          onChange={(e) => {
            setArea(e.target.value);
            reset();
          }}
        >
          <option value="">Todas as UFs</option>
          {areas.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        {isService && (
          <select
            aria-label="Tipo de serviço"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setArea('');
              reset();
            }}
          >
            <option value="">Todos os serviços</option>
            {categories.map((a) => (
              <option key={a} value={a}>
                {label(a)}
              </option>
            ))}
          </select>
        )}
      </div>
      {isService && (
        <div className="eo-service-totals">
          {['Serviços', 'Valor dos planos', 'Franquia', 'Comissão'].map((title, i) => (
            <div key={title}>
              <small>{title}</small>
              <strong>
                {
                  [
                    count(totals.records),
                    money(totals.plan),
                    money(totals.franchise),
                    money(totals.commission),
                  ][i]
                }
              </strong>
              <small>
                {i
                  ? count(totals.known[i - 1]) + ' de ' + count(totals.records) + ' preenchidos'
                  : 'Todos os status'}
              </small>
            </div>
          ))}
        </div>
      )}
      {rows.length ? (
        <>
          <div className="eo-scroll">
            <table>
              <thead>
                <tr>
                  {headings.map((h, i) => {
                    const Icon = i !== sort.i ? ArrowUpDown : sort.descending ? ArrowDown : ArrowUp;
                    return (
                      <th
                        key={h}
                        aria-sort={i !== sort.i ? 'none' : sort.descending ? 'descending' : 'ascending'}
                      >
                        <button
                          onClick={() => {
                            setSort({ i, descending: i === sort.i ? !sort.descending : i > 1 });
                            reset();
                          }}
                        >
                          {h} <Icon size={12} />
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.slice(12 * page, 12 * page + 12).map((r) => (
                  <Fragment key={r.id}>
                    <tr>
                      <td>
                        {isService ? (
                          <button
                            aria-expanded={open === r.id}
                            onClick={() => setOpen(open === r.id ? '' : r.id)}
                          >
                            <ChevronRight size={15} />
                            {r.store}
                          </button>
                        ) : (
                          r.store
                        )}
                      </td>
                      <td>{r.area}</td>
                      <Cells row={r} services={isService} />
                    </tr>
                    {isService &&
                      open === r.id &&
                      group(r.entries, 'category').map((c) => (
                        <tr key={c.id} className="eo-sub">
                          <td colSpan={2}>{c.store}</td>
                          <Cells row={c} services />
                        </tr>
                      ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="eo-flex">
            <small>
              {isService
                ? 'Clique na loja para ver os tipos de serviço. * Soma dos valores preenchidos.'
                : 'Valores em reais · Ordene clicando no cabeçalho.'}
            </small>
            <div className="exec-segment">
              <button disabled={!page} onClick={() => setPage(page - 1)}>
                Anterior
              </button>
              {page + 1} / {pages}
              <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                Próxima
              </button>
            </div>
          </div>
        </>
      ) : (
        <p>Nenhum registro para este período e filtros.</p>
      )}
    </section>
  );
}
