import { breakdown } from './RufinoHome';
import type { Refund } from './executiveData';
import { Fragment, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Search } from 'lucide-react';
import { sum, figures, type Mode, months, type Operation, type Service, type Value } from './executiveData';
import { count, dateBR, label, money, norm, pct, storeName } from './tim/timApi';

export function withServices(revenue: Value, commission: Value) {
  if (revenue == null || commission == null) return null;
  const cents = Math.round(Math.abs(commission) * 100 + 1e-8) * Math.sign(commission);
  return sum([revenue, cents / 100]);
}
export function serviceTotals(rows: Service[]) {
  const total = (field: keyof Service) => {
    const values = rows
      .map((r) => r[field])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    // A planilha contém frações de centavo. Arredondar somente na exibição.
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  return {
    records: total('records'),

    franchise: total('franchise'),
    commission: total('commission'),
    known: [total('commission_known'), total('franchise_known')],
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
      values: [s.records, s.commission, null, null, null, null, null, s.released, s.pending] as Value[],
      known: s.known,
    };
  }).sort((a, b) => (b.values[0] || 0) - (a.values[0] || 0));
}
type Row = { id: string; store: string; area: string; entries: Service[]; values: Value[]; known: Value[] };
function Cells({ row, services }: { row: Row; services: boolean }) {
  return (
    <>
      {row.values.map((v, i) => {
        const percent = !services && i === row.values.length - 1;
        const missing = services && (i === 1 || i === 3) && row.known[0] !== row.values[0];
        return (
          <td
            key={i}
            title={missing ? count(row.known[0]) + ' de ' + count(row.values[0]) + ' preenchidos' : undefined}
            className={percent && v ? (v > 0 ? 'eo-up' : 'eo-down') : ''}
          >
            {percent
              ? pct(v)
              : (services ? i === 0 || i === 4 || i >= 7 : i === (row.values.length === 10 ? 4 : 3))
                ? count(v)
                : money(v)}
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
  mode,
  to,
  today,
  commissionRows,
  refunds,
}: {
  op: Operation;
  period: string;
  services?: Service[];
  mode: Mode;
  to: string;
  today: string;
  refunds: Refund[];
  commissionRows: Service[];
}) {
  const year = mode !== 'month',
    [area, setArea] = useState(''),
    [search, setSearch] = useState(''),
    [category, setCategory] = useState(''),
    [page, setPage] = useState(0),
    [open, setOpen] = useState('');
  const [sort, setSort] = useState({ i: 2, descending: true });
  const isService = !!services;
  const filtered = (services || []).filter((r) => year || r.month === period);
  const categories = [...new Set(filtered.map((r) => r.category))].sort();
  const serviceByStore = new Map<string, ReturnType<typeof breakdown>>();
  const serviceOf = (store: string) => {
    let value = serviceByStore.get(store);
    if (!value) {
      value = breakdown(commissionRows, refunds, store);
      serviceByStore.set(store, value);
    }
    return value;
  };
  const amounts = (r: Operation['stores'][number]) => {
    const f = figures(r, mode, to, today);
    const commission = serviceOf(r.store).value;
    return [
      f.revenue,
      f.devices,
      op.brand === 'TIM' ? commission : f.services,
      ...(op.brand === 'TIM' ? [withServices(f.revenue, commission)] : []),
      f.policyCount,
      f.premium,
      f.total,
      f.projection,
      f.insuranceTrend,
      f.growth,
    ];
  };
  const byStore = new Map(
    group(
      filtered.filter((r) => !category || category === r.category),
      'store',
    ).map((r) => [r.store, r]),
  );
  if (isService && !category)
    for (const ref of refunds) {
      const store = storeName(ref.store);
      if (!byStore.has(store))
        byStore.set(store, {
          id: ref.store,
          area: op.stores.find((x) => x.store === store)?.area || '',
          store,
          entries: [],
          known: [],
          values: Array(9).fill(null),
        });
    }
  if (isService)
    for (const store of op.stores) {
      const f = figures(store, mode, to, today);
      if (f.revenue == null && f.premium == null) continue;
      let row = byStore.get(store.store);
      if (!row) {
        if (category) continue;
        row = {
          id: store.id,
          store: store.store,
          area: store.area,
          entries: [],
          values: Array(9).fill(null),
          known: [],
        };
        byStore.set(store.store, row);
      }
      row.values.splice(
        2,
        5,
        f.revenue,
        category ? null : withServices(f.revenue, serviceOf(store.store).value),
        f.policyCount,
        f.premium,
        f.total,
      );
    }
  const source: Row[] = isService
    ? Array.from(byStore.values())
    : op.stores.map((r) => ({
        ...r,
        entries: [],
        known: [],
        values: amounts(r),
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
      ? [
          'Qtd. serviços',
          'Comissão',
          'Faturamento',
          'Fat. + Serviços',
          'Qtd. seguros',
          'Seguros',
          'Fat. + Seguros',
          'Liberados',
          'Doc. pendente',
        ]
      : [
          'Faturamento',
          'Aparelhos',
          'Serviços',
          ...(op.brand === 'TIM' ? ['Fat. + Serviços'] : []),
          'Qtd. seguros',
          'Seguros',
          'Fat. + Seguros',
          'Tend. vendas',
          'Tend. seguros',
          'Var. vendas',
        ]),
  ];
  const composition = (r: Row) => {
    const a = serviceOf(r.store);
    return (
      <div className="rh-fees">
        {Object.entries({
          'Price Oferta': a.price,
          ADM: a.adm,
          Rebate: a.rebate,
          'Serviços TIM': a.value,
        }).map(([key, v]) => (
          <div key={key}>
            {key}
            <b>{money(v)}</b>
          </div>
        ))}
      </div>
    );
  };
  const reset = () => {
    setPage(0);
    setOpen('');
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
          <h2>{isService ? 'Serviços e seguros por loja' : 'Vendas por loja'}</h2>
        </div>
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
          <div>
            <small>Serviços filtrados</small>
            <strong>{count(totals.records)}</strong>
          </div>
          <div>
            <small>Comissão filtrada</small>
            <strong>{money(totals.commission)}</strong>
          </div>
          <div>
            <small>Seguros das lojas exibidas</small>
            <strong>{money(sum(rows.map((r) => r.values[5])))}</strong>
          </div>
          {category && (
            <small>
              O tipo de serviço filtra apenas os registros e as comissões. Vendas e seguros abrangem a loja
              inteira. O total com serviços fica oculto porque os reembolsos são por loja.
            </small>
          )}
        </div>
      )}
      {rows.length ? (
        <>
          <div className="rh-mobile-stores">
            <small>
              {isService
                ? category
                  ? 'Comissão por loja'
                  : 'Serviços TIM por loja'
                : 'Faturamento por loja'}{' '}
              · Toque para detalhar
            </small>
            <div className="rh-order">
              <select
                aria-label="Ordenar lojas por"
                value={sort.i}
                onChange={(e) => {
                  setSort({ i: +e.target.value, descending: +e.target.value > 1 });
                  reset();
                }}
              >
                {headings.map((h, i) => (
                  <option value={i} key={i}>
                    {h}
                  </option>
                ))}
              </select>
              <button
                aria-label="Inverter ordem"
                onClick={() => {
                  setSort({ ...sort, descending: !sort.descending });
                  reset();
                }}
              >
                {sort.descending ? <ArrowDown size={18} /> : <ArrowUp size={18} />}
              </button>
            </div>
            {rows.slice(page * 12, page * 12 + 12).map((r) => (
              <details key={r.id}>
                <summary>
                  <span>
                    {r.store} {r.area && '· ' + r.area}
                  </span>
                  <b>
                    {money(isService ? (category ? r.values[1] : serviceOf(r.store).value) : r.values[0])}
                  </b>
                </summary>
                {r.values.map((v, i) => (
                  <div className="rh-kv" key={i}>
                    {headings[i + 2]}
                    <b>
                      {!isService && i === r.values.length - 1
                        ? pct(v)
                        : (isService ? i === 0 || i === 4 || i >= 7 : i === (r.values.length === 10 ? 4 : 3))
                          ? count(v)
                          : money(v)}
                    </b>
                  </div>
                ))}
                {isService && !category && composition(r)}
                {isService &&
                  group(r.entries, 'category').map((c) => (
                    <div key={c.id} className="rh-kv">
                      {c.store} ({count(c.values[0])})<b>{money(c.values[1])}</b>
                    </div>
                  ))}
              </details>
            ))}
          </div>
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
                    {isService && !category && open === r.id && (
                      <tr>
                        <td colSpan={headings.length}>{composition(r)}</td>
                      </tr>
                    )}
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
