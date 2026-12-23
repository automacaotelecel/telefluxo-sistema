import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, ArrowDown, ArrowUp, Download, ChevronRight, X } from 'lucide-react';
import { monthName, monthEnd, dateBR, timGet, norm, count, money, pct, storeName } from './timApi';
import type { Metadata, Row } from './timApi';
import type { ExcelColumn } from './timExcel';
import './timSellers.css';

type Entry = { store: string; seller: string; lastDate: string };
type Snapshot = {
  revision: string;
  sales: (Entry & Record<string, unknown>)[];
  prior: (Entry & { revenue: number })[];
  services: (Entry & {
    modality: string;
    category: string;
    status: string;
    records: number;
    franchise: number | null;
  })[];
  insurance: (Entry & { records: number; amount: number })[];
};
type Group = { store: string; seller: string; v: Record<string, number> };
const saleFields = [
  'revenue',
  'devices',
  'devicesValue',
  'accessories',
  'accessoriesValue',
  'films',
  'chips',
  'chipsValue',
  'orders',
  'returns_value',
  'quantity',
];
const sales = {
  revenue: 'Faturamento',
  trend: 'Tendência',
  previous: 'Mês anterior',
  growth: 'Variação',
  orders: 'Pedidos',
  ticket: 'Ticket médio',
  pa: 'PA',
  returns_value: 'Devoluções',
};
const mix = {
  core: 'Apar. + acess.',
  devices: 'Aparelhos',
  devicesValue: 'R$ aparelhos',
  accessories: 'Acessórios',
  accessoriesValue: 'R$ acessórios',
  share: '% acessórios',
  films: 'Películas',
  conversion: 'Conversão',
  chips: 'Chips',
  chipsValue: 'R$ chips',
  insurance: 'Seguros',
  premium: 'R$ seguros',
};
const operations = {
  services: 'Serviços',
  swap: 'Troca de chip',
  post: 'Ativ. pós',
  control: 'Ativ. controle',
  pre: 'Ativ. pré',
  web: 'Ativ. fibra',
  fixed: 'Ativ. fixo',
  pending: 'Doc. pendente',
  franchise: 'Franquia',
};
const plans = {
  activation: 'Ativações',
  migration: 'Migrações',
  port: 'Portabilidades',
  upgrade: 'Upgrades',
  family: 'Família / dep.',
  postMove: 'Migr. pós',
  postPort: 'Port. pós',
  postUp: 'Upg. pós',
  controlMove: 'Migr. controle',
  controlPort: 'Port. controle',
  controlUp: 'Upg. controle',
  prePort: 'Port. pré',
};
const tabs = { Vendas: sales, 'Produtos e seguros': mix, Serviços: operations, Planos: plans };
const metrics: Record<string, string> = { ...sales, ...mix, ...operations, ...plans };
const monetary = new Set([
  'revenue',
  'trend',
  'previous',
  'ticket',
  'returns_value',
  'core',
  'devicesValue',
  'accessoriesValue',
  'chipsValue',
  'premium',
  'franchise',
]);
const ratios = new Set(['growth', 'share', 'conversion']);
const fmt = (k: string, v: number | undefined) =>
  v == null
    ? '—'
    : monetary.has(k)
      ? money(v)
      : ratios.has(k)
        ? k === 'growth'
          ? pct(v)
          : count(v) + '%'
        : count(v);
function add(g: Group, k: string, num: number) {
  g.v[k] = (g.v[k] || 0) + num;
}
function serviceKeys(modality: string, category: string) {
  const m = norm(modality).replace(/-/g, ' '),
    keys = ['services'];
  if (category === 'TROCA DE CHIP' || m.startsWith('TROCA DE CHIP')) keys.push('swap');
  const family = /FAMILIA|DEPENDENTE/.test(m);
  if (family) keys.push('family');
  const kind = m.startsWith('ATIVACAO ')
    ? 'activation'
    : m.startsWith('MIGRACAO ')
      ? 'migration'
      : m.startsWith('PORTABILIDADE ')
        ? 'port'
        : m.startsWith('UPGRADE ')
          ? 'upgrade'
          : '';
  if (kind) keys.push(kind);
  const product = family
    ? ''
    : /\bPOS\b/.test(m)
      ? 'post'
      : /\bCONTROLE\b/.test(m)
        ? 'control'
        : /\bPRE\b/.test(m)
          ? 'pre'
          : /FIBRA|LIVE/.test(m)
            ? 'web'
            : /FIXO/.test(m)
              ? 'fixed'
              : '';
  if (kind && product)
    keys.push(product + { activation: '', migration: 'Move', port: 'Port', upgrade: 'Up' }[kind]);
  return keys;
}
function summarize(data: Snapshot, month: string) {
  const map = new Map<string, Group>();
  const get = (r: Entry) => {
    const key = JSON.stringify([r.store, r.seller]);
    if (!map.has(key)) map.set(key, { store: r.store, seller: r.seller, v: {} });
    return map.get(key)!;
  };
  for (const r of data.sales) {
    const g = get(r);
    for (const k of saleFields) add(g, k, Number(r[k] || 0));
    add(g, 'active', 1);
  }
  for (const r of data.services) {
    const g = get(r);
    add(g, 'active', 1);
    for (const k of serviceKeys(r.modality, r.category)) add(g, k, r.records);
    if (r.status === 'PENDENTE DE DOCUMENTACAO') add(g, 'pending', r.records);
    if (r.franchise != null) add(g, 'franchise', r.franchise);
  }
  for (const r of data.insurance) {
    const g = get(r);
    add(g, 'active', 1);
    add(g, 'insurance', r.records);
    add(g, 'premium', r.amount);
  }
  for (const r of data.prior) add(get(r), 'previous', r.revenue);
  const last = data.sales.reduce((a, r) => (r.lastDate > a ? r.lastDate : a), '');
  const days = Number(last.slice(-2)),
    end = Number(monthEnd(month).slice(-2));
  const finish = (g: Group) => {
    const v = g.v;
    for (const k of Object.keys(metrics))
      if (
        ![
          'franchise',
          'premium',
          'insurance',
          'previous',
          'growth',
          'conversion',
          'share',
          'ticket',
          'pa',
          'trend',
        ].includes(k)
      )
        v[k] ??= 0;
    v.core = v.devicesValue + v.accessoriesValue;
    if (days) v.trend = (v.revenue * end) / days;
    if (v.previous > 0) v.growth = 100 * (v.revenue / v.previous - 1);
    if (v.orders) {
      v.ticket = v.revenue / v.orders;
      v.pa = (v.quantity || 0) / v.orders;
    }
    if (v.devices > 0) v.conversion = (100 * v.films) / v.devices;
    if (v.core > 0) v.share = (100 * v.accessoriesValue) / v.core;
    return g;
  };
  return { groups: [...map.values()], finish, last };
}
function useQuery<T>(path: string, refresh: number) {
  const [state, update] = useState<{ path: string; data?: T; error?: string }>({ path: '' });
  useEffect(() => {
    if (!path) return;
    const a = new AbortController();
    update({ path });
    timGet<T>(path, a.signal)
      .then((data) => {
        if (!a.signal.aborted) update({ path, data });
      })
      .catch((e) => {
        if (!a.signal.aborted) update({ path, error: e.message });
      });
    return () => a.abort();
  }, [path, refresh]);
  return state.path === path ? state : { path };
}
export default function TimSellers({ meta, refresh }: { meta: Metadata; refresh: number }) {
  const months = [
    ...new Set([...meta.datasets.sales.periods, ...meta.datasets.services.periods].map((r) => r.month)),
  ]
    .sort()
    .reverse();
  const [month, setMonth] = useState(months[0] || '');
  const { data, error } = useQuery<Snapshot>(month ? 'sellers?month=' + month : '', refresh);
  return (
    <section className="tsm">
      <div className="tsm-top">
        <label>
          Competência
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((m) => (
              <option value={m} key={m}>
                {monthName(m)}
              </option>
            ))}
          </select>
        </label>
        <span>Vendas por data do pedido · Serviços por data de ativação</span>
      </div>
      {!month ? (
        'Nenhum mês sincronizado.'
      ) : error ? (
        <p role="alert">{error}</p>
      ) : data ? (
        <Board key={month} month={month} data={data} />
      ) : (
        <p>Consultando a equipe…</p>
      )}
    </section>
  );
}
function Board({ data, month }: { data: Snapshot; month: string }) {
  const { groups, finish, last } = useMemo(() => summarize(data, month), [data, month]);
  const [store, setStore] = useState(''),
    [query, setQuery] = useState(''),
    [byStore, by] = useState(false);
  const [tab, setTab] = useState<keyof typeof tabs>('Vendas'),
    [sort, setSort] = useState('revenue'),
    [desc, reverse] = useState(true);
  const [open, select] = useState<Group | null>(null);
  const [metric, focus] = useState('');
  const stores = [...new Set(groups.filter((g) => g.v.active).map((g) => g.store))].sort();
  const filtered = groups.filter(
    (g) => (!store || g.store === store) && norm(g.seller).includes(norm(query)),
  );
  const total: Group = { store: 'Total', seller: 'Total', v: {} },
    shops = new Map<string, Group>();
  for (const r of filtered) {
    if (!shops.has(r.store)) shops.set(r.store, { store: r.store, seller: '', v: {} });
    for (const [k, v] of Object.entries(r.v)) {
      add(total, k, v);
      add(shops.get(r.store)!, k, v);
    }
  }
  finish(total);
  const rows = (byStore ? [...shops.values()] : filtered)
    .filter((g) => g.v.active)
    .map((g) => finish({ ...g, v: { ...g.v } }));
  const keys = Object.keys(tabs[tab]);
  const columns: Record<string, string> = {
    ...(byStore ? {} : { seller: 'Vendedor' }),
    store: 'Loja',
    ...tabs[tab],
  };
  rows.sort((a, b) => {
    const x = sort === 'seller' || sort === 'store' ? a[sort] : a.v[sort],
      y = sort === 'seller' || sort === 'store' ? b[sort] : b.v[sort];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return (
      (typeof x === 'string' ? x.localeCompare(String(y), 'pt-BR') : x - Number(y)) * (desc ? -1 : 1) ||
      a.store.localeCompare(b.store) ||
      a.seller.localeCompare(b.seller)
    );
  });
  function drill(g: Group, k = '') {
    focus(k);
    if (byStore) {
      setStore(g.store);
      by(false);
    } else select(g);
  }
  async function download() {
    const { downloadTimExcel, excelColumn } = await import('./timExcel');
    downloadTimExcel({
      filename: 'TIM_Equipe_' + month,
      title: 'TIM • Produção por ' + (byStore ? 'loja' : 'vendedor'),
      filters: { month, store, query },
      sheets: Object.entries(tabs).map(([name, fields]) => ({
        name,
        columns: [
          excelColumn('store', 'Loja'),
          ...(byStore ? [] : [excelColumn('seller', 'Vendedor')]),
          ...Object.entries(fields).map(([k, label]) =>
            excelColumn(k, label, monetary.has(k) ? 'money' : 'number'),
          ),
        ],
        rows: rows.map((r) => ({ store: r.store, seller: r.seller, ...r.v })),
      })),
    });
  }
  const lastService = data.services.reduce((a, r) => (r.lastDate > a ? r.lastDate : a), '');
  return (
    <>
      <div className="tsm-bar">
        <label>
          Loja
          <select value={store} onChange={(e) => setStore(e.target.value)}>
            <option value="">{stores.length === 1 ? storeName(stores[0]) : 'Todas as lojas'}</option>
            {stores.length > 1 &&
              stores.map((s) => (
                <option key={s} value={s}>
                  {storeName(s)}
                </option>
              ))}
          </select>
        </label>
        <label>
          Vendedor
          <input
            type="search"
            placeholder="Buscar por nome"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="tsm-switch">
          {['Vendedores', 'Lojas'].map((s, i) => (
            <button
              key={s}
              aria-pressed={byStore === !!i}
              onClick={() => {
                by(!!i);
                if (sort === 'seller') setSort('store');
              }}
            >
              {s}
            </button>
          ))}
        </div>
        <button className="tsm-export" disabled={!rows.length} onClick={download}>
          <Download size={15} /> Excel
        </button>
      </div>
      <div className="tsm-cards">
        {['revenue', 'devices', 'services', 'swap', 'post'].map((k) => (
          <button
            key={k}
            onClick={() => {
              setTab(k === 'revenue' ? 'Vendas' : k === 'devices' ? 'Produtos e seguros' : 'Serviços');
              setSort(k);
              reverse(true);
            }}
          >
            <span>{metrics[k]}</span>
            <strong>{fmt(k, total.v[k])}</strong>
            <small>
              {k === 'revenue'
                ? 'Até ' + dateBR(last)
                : k === 'devices'
                  ? count(total.v.accessories) + ' acessórios'
                  : k === 'services'
                    ? 'Até ' + dateBR(lastService)
                    : k === 'post'
                      ? 'Sem migrações'
                      : 'Inclui eSIM classificado'}
            </small>
          </button>
        ))}
      </div>
      <div className="tsm-panel">
        <div className="tsm-tabs">
          {(Object.keys(tabs) as (keyof typeof tabs)[]).map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                setTab(t);
                setSort(Object.keys(tabs[t])[0]);
                reverse(true);
              }}
            >
              {t}
            </button>
          ))}
          <span>
            {rows.length} {byStore ? 'lojas' : 'vínculos'}
          </span>
        </div>
        <div className="tsm-scroll">
          <table>
            <thead>
              <tr>
                {Object.entries(columns).map(([k, s]) => (
                  <th key={k}>
                    <button
                      onClick={() => {
                        reverse(sort === k ? !desc : !['seller', 'store'].includes(k));
                        setSort(k);
                      }}
                    >
                      {s}
                      {sort !== k ? (
                        <ArrowDownUp size={12} />
                      ) : desc ? (
                        <ArrowDown size={13} />
                      ) : (
                        <ArrowUp size={13} />
                      )}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={JSON.stringify([g.store, g.seller])} onClick={() => drill(g)}>
                  <td>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        drill(g);
                      }}
                    >
                      <ChevronRight size={15} />
                      {byStore ? storeName(g.store) : g.seller}
                    </button>
                  </td>
                  {!byStore && <td>{storeName(g.store)}</td>}
                  {keys.map((k) => (
                    <td key={k}>
                      {!byStore &&
                      g.v[k] &&
                      (k in operations || k in plans || k === 'insurance' || k === 'premium') ? (
                        <button
                          className="tsm-focus"
                          title={'Ver ' + metrics[k]}
                          onClick={(e) => {
                            e.stopPropagation();
                            drill(g, k);
                          }}
                        >
                          {fmt(k, g.v[k])}
                        </button>
                      ) : (
                        fmt(k, g.v[k])
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {!!rows.length && (
              <tfoot>
                <tr>
                  <td>Total</td>
                  {!byStore && <td />}
                  {keys.map((k) => (
                    <td key={k}>{fmt(k, total.v[k])}</td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        {!rows.length && <p>Sem movimentação para este filtro.</p>}
        <p>
          {tab === 'Vendas'
            ? 'Tendência por dias corridos até a última venda. Variação contra o mês anterior. O total anterior inclui quem só vendeu naquele mês. Sem Burst.'
            : tab === 'Produtos e seguros'
              ? 'Conversão = películas por aparelho. Seguros sem registros aparecem com traço.'
              : tab === 'Serviços'
                ? 'Todos os status da API de serviços. O total inclui trocas, migrações e demais modalidades.'
                : 'Família e dependentes também entram na respectiva modalidade. Os grupos não devem ser somados.'}
        </p>
      </div>
      {open && (
        <Details
          g={open}
          month={month}
          revision={data.revision}
          close={() => select(null)}
          metric={metric}
          start={
            metric === 'insurance' || metric === 'premium'
              ? 'insurance'
              : tab === 'Serviços' || tab === 'Planos'
                ? 'services'
                : 'sales'
          }
        />
      )}
    </>
  );
}
const detailTabs = { sales: 'Vendas e devoluções', services: 'Serviços', insurance: 'Seguros' };
type Branch = keyof typeof detailTabs;
const fields: Record<Branch, Record<string, string>> = {
  sales: {
    date: 'Pedido em',
    order_id: 'Pedido',
    order_type: 'Tipo',
    product: 'Produto',
    category: 'Categoria',
    quantity: 'Qtd.',
    revenue: 'Valor',
    product_code: 'Código',
    modality: 'Modalidade',
    source_row: 'Linha Excel',
  },
  services: {
    date: 'Ativação',
    modality: 'Modalidade',
    plan: 'Plano',
    status: 'Status',
    category: 'Categoria',
    sale_date: 'Venda',
    old_plan: 'Plano anterior',
    plan_value: 'Valor do plano',
    franchise: 'Franquia',
    loyalty: 'Fidelização',
    classification: 'Tipo real',
    source_row: 'Linha Excel',
  },
  insurance: {
    date: 'Data',
    plan: 'Plano',
    status: 'Situação',
    amount: 'Valor seguro',
    source_row: 'Linha Excel',
  },
};
function Details({
  g,
  month,
  revision,
  close,
  start,
  metric,
}: {
  metric: string;
  g: Group;
  month: string;
  revision: string;
  close: () => void;
  start: Branch;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  const { data, error } = useQuery<Record<Branch, Row[]>>(
    'sellers?' + new URLSearchParams({ month, store: g.store, seller: g.seller, revision }),
    0,
  );
  const [tab, change] = useState(start),
    [filter, setFilter] = useState(''),
    [q, search] = useState(''),
    [status, setStatus] = useState('');
  const [selected, setSelected] = useState(start === 'services' ? metric : '');
  const rows = (data?.[tab] || []).filter(
    (r) =>
      !selected ||
      selected === 'services' ||
      (selected === 'pending'
        ? r.status === 'PENDENTE DE DOCUMENTACAO'
        : selected === 'franchise'
          ? r.franchise != null
          : serviceKeys(String(r.modality), String(r.category)).includes(selected)),
  );
  const key = tab === 'sales' ? 'category' : tab === 'services' ? 'modality' : 'plan';
  const statusKey = tab === 'sales' ? 'order_type' : 'status';
  const list = rows.filter(
    (r) =>
      (!filter || r[key] === filter) &&
      (!status || r[statusKey] === status) &&
      (!q || Object.values(r).some((x) => norm(x).includes(norm(q)))),
  );
  const cols: ExcelColumn[] = Object.entries(fields[tab]).map(([k, label]) => ({
    key: k,
    label,
    type: ['date', 'sale_date'].includes(k)
      ? 'date'
      : ['amount', 'plan_value', 'franchise', 'revenue'].includes(k)
        ? 'money'
        : ['quantity', 'source_row'].includes(k)
          ? 'number'
          : 'text',
  }));
  async function download() {
    const { downloadTimExcel } = await import('./timExcel');
    downloadTimExcel({
      filename: 'TIM_' + tab + '_' + month,
      title: detailTabs[tab],
      filters: {
        loja: g.store,
        vendedor: g.seller,
        mes: month,
        grupo: metrics[selected],
        filtro: filter,
        status,
        busca: q,
      },
      sheets: [{ name: detailTabs[tab], columns: cols, rows: list }],
    });
  }
  return (
    <dialog ref={ref} className="tsm tsm-detail" onCancel={close} aria-label="Detalhamento do vendedor">
      <div className="tsm-top">
        <div>
          <span>
            {g.store} • {monthName(month)}
          </span>
          <h2>{g.seller}</h2>
        </div>
        <button onClick={close} aria-label="Fechar">
          <X />
        </button>
      </div>
      <div className="tsm-tabs">
        {(Object.keys(detailTabs) as Branch[]).map((k) => (
          <button
            key={k}
            aria-pressed={k === tab}
            onClick={() => {
              change(k);
              setSelected('');
              setFilter('');
              setStatus('');
              search('');
            }}
          >
            {detailTabs[k]} · {data?.[k].length ?? '…'}
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p>Consultando lançamentos…</p>
      ) : (
        <>
          {selected && (
            <button
              className="tsm-clear"
              onClick={() => {
                setSelected('');
                setFilter('');
                setStatus('');
                search('');
              }}
            >
              {metrics[selected]} · Ver todos os serviços <X size={14} />
            </button>
          )}
          <div className="tsm-bar">
            <label>
              {fields[tab][key]}
              <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="">Todas</option>
                {[...new Set(rows.map((r) => String(r[key] || '')).filter(Boolean))].sort().map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              {fields[tab][statusKey]}
              <select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">Todos</option>
                {[...new Set(rows.map((r) => String(r[statusKey] || '')).filter(Boolean))].sort().map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              Busca
              <input
                type="search"
                placeholder="Filtrar lançamentos"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <button className="tsm-export" disabled={!list.length} onClick={download}>
              <Download size={14} /> Excel
            </button>
          </div>
          <p>
            {list.length} de {rows.length} registros{' '}
            {tab !== 'services' && list.length > 0
              ? ' • ' + money(list.reduce((a, r) => a + Number(r[tab === 'sales' ? 'revenue' : 'amount']), 0))
              : ''}
          </p>
          {list.length ? (
            <div className="tsm-scroll">
              <table>
                <thead>
                  <tr>
                    {cols.map((c) => (
                      <th key={c.key}>{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={String(r.source_row)}>
                      {cols.map((c) => (
                        <td key={c.key}>
                          {c.type === 'money'
                            ? money(r[c.key])
                            : c.type === 'date'
                              ? dateBR(r[c.key])
                              : (r[c.key] ?? '—')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>Nenhum registro disponível para este filtro.</p>
          )}
        </>
      )}
    </dialog>
  );
}
