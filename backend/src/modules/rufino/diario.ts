import path from 'node:path';
import sqlite3 from 'sqlite3';
import { open, type Database } from 'sqlite';
import { samsungReadCache, timReadCache } from '../performance/readCache';

export type Faixa = { de: string; ate: string };
export type Venda = { dia: string; loja: string; centavos: number };
type Serie = { vendas: Venda[]; cobertura: string[] };
type Manual = { dia: string; centavos: number | bigint };
export type LerMotorola = (de: string, ate: string) => Promise<Manual[]>;

export function dataValida(d: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d
  );
}
const mes = (d: string) => d.slice(0, 7);
export function anoAnterior(d: string) {
  const alvo = Number(d.slice(0, 4)) - 1 + d.slice(4);
  return dataValida(alvo) ? alvo : alvo.slice(0, 8) + '28';
}
function dias({ de, ate }: Faixa) {
  const lista: string[] = [];
  for (let t = Date.parse(de); t <= Date.parse(ate); t += 86400000)
    lista.push(new Date(t).toISOString().slice(0, 10));
  return lista;
}
async function abrir<T>(pasta: string, nome: string, ler: (db: Database) => Promise<T>) {
  const db = await open({
    filename: path.join(pasta, nome),
    driver: sqlite3.Database,
    mode: sqlite3.OPEN_READONLY,
  });
  try {
    await db.exec('PRAGMA busy_timeout=3500; BEGIN');
    return await ler(db);
  } finally {
    await db.close();
  }
}
async function colunas(db: Database, tabela: string) {
  // Identificadores internos e constantes, nunca parâmetros da requisição.
  return new Set(
    (await db.all<{ name: string }[]>('PRAGMA table_info(' + tabela + ')')).map((c) => c.name.toLowerCase()),
  );
}
async function tabelaSamsung(
  db: Database,
  tabela: 'vendas' | 'vendas_anuais' | 'vendas_anuais_raw',
  f: Faixa,
) {
  const cols = await colunas(db, tabela);
  if (!cols.has('data_emissao')) return [];
  const coalesce = (names: string[], fallback: string) =>
    'COALESCE(' +
    [...names.filter((n) => cols.has(n)).map((n) => 'NULLIF(' + n + ",'')"), 'NULL', fallback].join(',') +
    ')';
  const loja = coalesce(['loja', 'cnpj_empresa'], "''");
  const valor = coalesce(['total_real', 'total_venda_real', 'total_liquido'], '0');
  const cat = coalesce(['categoria_real', 'categoria', 'familia'], "''");
  const desc = coalesce(['descricao'], "''");
  const cancel = coalesce(['cancelado'], "''");
  const filtro =
    tabela === 'vendas_anuais_raw'
      ? `UPPER(${cat}) NOT LIKE '%SEGURO%' AND UPPER(${cat}) NOT LIKE '%PROTECAO%'
       AND UPPER(${cat}) NOT LIKE '%PROTEÇÃO%' AND UPPER(${cat}) NOT LIKE '%GARANTIA%'
       AND UPPER(${desc}) NOT LIKE '%SAMSUNG CARE%' AND UPPER(${desc}) NOT LIKE '%CARE+%'`
      : ['SEGURO', 'PROTECAO', 'PROTEÇÃO', 'GARANTIA', 'SAMSUNG CARE', 'CARE+']
          .map((x) => `UPPER(${cat} || ' ' || ${desc}) NOT LIKE '%${x}%'`)
          .join(' AND ');
  return db.all<Venda[]>(
    `SELECT substr(data_emissao,1,10) AS dia, ${loja} AS loja,
      CAST(ROUND(SUM(CASE WHEN ${filtro} THEN ${valor} ELSE 0 END)*100) AS INTEGER) AS centavos
    FROM ${tabela}
    WHERE data_emissao>=? AND data_emissao<? AND UPPER(TRIM(${cancel})) NOT IN ('S','SIM','TRUE','1','CANCELADO','CANCELADA')
    GROUP BY 1,2 ORDER BY 1,2`,
    mes(f.de) + '-01',
    mes(f.ate) + '-32',
  );
}
function agrupar(vendas: Venda[]) {
  const map = new Map<string, Venda[]>();
  for (const v of vendas) {
    if (!dataValida(v.dia) || !Number.isSafeInteger(v.centavos)) throw Error('Venda inválida');
    const chave = mes(v.dia);
    if (!map.has(chave)) map.set(chave, []);
    map.get(chave)!.push(v);
  }
  return map;
}
function serie(f: Faixa, grupos: Map<string, Venda[]>, fechados = new Set<string>()): Serie {
  const cobertura: string[] = [],
    vendas: Venda[] = [];
  for (const [chave, lista] of grupos) {
    // Não extrapolar uma carga interrompida até o fim de um mês.
    const fim = lista[lista.length - 1]?.dia;
    if (!fim) continue;
    // Só um mês TIM reconciliado com seu fechamento permite confirmar dias de venda zero sem linhas.
    const confirmados = fechados.has(chave)
      ? dias({
          de: chave + '-01',
          ate: new Date(Date.UTC(+chave.slice(0, 4), +chave.slice(5), 0)).toISOString().slice(0, 10),
        })
      : new Set(lista.map((v) => v.dia));
    for (const d of confirmados) if (d >= f.de && d <= f.ate) cobertura.push(d);
    for (const v of lista) if (v.dia >= f.de && v.dia <= f.ate) vendas.push(v);
  }
  return { vendas, cobertura };
}
async function samsung(pasta: string, f: Faixa, hoje: string) {
  const meses = new Set(dias(f).map(mes));
  const escolhidos = new Map<string, Venda[]>();
  // Uma única origem por competência. A diária prevalece só no mês em andamento.
  const atual = mes(hoje);
  const diaria = () =>
    abrir(pasta, 'samsung_vendas.db', (db) => tabelaSamsung(db, 'vendas', f)).then(agrupar);
  let live: Map<string, Venda[]> | undefined;
  if (meses.has(atual)) {
    live = await diaria().catch(() => new Map<string, Venda[]>());
    if (live.has(atual)) escolhidos.set(atual, live.get(atual)!);
  }
  if (escolhidos.size < meses.size) {
    await abrir(pasta, 'samsung_vendas_anuais.db', async (db) => {
      for (const table of ['vendas_anuais_raw', 'vendas_anuais'] as const) {
        const porMes = agrupar(await tabelaSamsung(db, table, f));
        for (const [m, rows] of porMes) if (!escolhidos.has(m)) escolhidos.set(m, rows);
        if (escolhidos.size === meses.size) break;
      }
    }).catch((e) => {
      if (e.code !== 'SQLITE_CANTOPEN') throw e;
    });
    if (escolhidos.size < meses.size) {
      live = live ?? (await diaria().catch(() => new Map<string, Venda[]>()));
      for (const [m, rows] of live) if (!escolhidos.has(m)) escolhidos.set(m, rows);
    }
  }
  return serie(f, escolhidos);
}
async function tim(pasta: string, f: Faixa) {
  return abrir(pasta, 'tim_operacao.db', async (db) => {
    const a = mes(f.de),
      b = mes(f.ate);
    const tabelas = new Set(
      (await db.all<{ name: string }[]>("SELECT name FROM sqlite_master WHERE type='table'")).map(
        (t) => t.name,
      ),
    );
    const grupos = new Map<string, Venda[]>(),
      fechados = new Set<string>();
    const competencia = new Map<string, number | null>();
    if (tabelas.has('tim_annual_months') && tabelas.has('tim_annual_summary')) {
      for (const r of await db.all<{ month: string; cents: number | null }[]>(
        `SELECT m.month,SUM(s.cents) AS cents
        FROM tim_annual_months m LEFT JOIN tim_annual_summary s ON m.month=s.month AND s.source='sales'
        WHERE m.month BETWEEN ? AND ? GROUP BY m.month`,
        a,
        b,
      ))
        competencia.set(r.month, r.cents);
    }
    const carregar = async (historico: boolean) => {
      const table = historico ? 'tim_annual_products_daily' : 'tim_sales';
      if (!tabelas.has(table)) return;
      const valor = historico ? 'SUM(cents)' : 'ROUND(SUM(revenue)*100)';
      const linhas = await db.all<Venda[]>(
        `SELECT date AS dia,store AS loja,CAST(${valor} AS INTEGER) AS centavos
        FROM ${table} WHERE date BETWEEN ? AND ? GROUP BY 1,2 ORDER BY 1,2`,
        a + '-01',
        b + '-31',
      );
      const validados = new Map<string, number>();
      if (historico && tabelas.has('tim_annual_detail_months')) {
        for (const r of await db.all<{ month: string; revenue_cents: number }[]>(
          'SELECT month,revenue_cents FROM tim_annual_detail_months WHERE month BETWEEN ? AND ?',
          a,
          b,
        ))
          validados.set(r.month, r.revenue_cents);
      }
      for (const [m, lista] of agrupar(linhas)) {
        const soma = lista.reduce((t, r) => t + r.centavos, 0);
        if (grupos.has(m) || (historico && validados.get(m) !== soma)) continue;
        if (competencia.has(m) && competencia.get(m) !== soma) continue;
        if (historico || competencia.has(m)) fechados.add(m);
        grupos.set(m, lista);
      }
    };
    await carregar(true);
    await carregar(false);
    return serie(f, grupos, fechados);
  });
}
async function motorola(ler: LerMotorola, f: Faixa): Promise<Serie> {
  const rows = await ler(f.de, f.ate);
  const vendas = rows.map((r) => ({ dia: r.dia, loja: 'Motorola', centavos: Number(r.centavos) }));
  agrupar(vendas);
  // Um lançamento explícito de zero é diferente de uma data sem informação.
  return { vendas, cobertura: vendas.map((r) => r.dia) };
}
export async function consultar(pasta: string, ler: LerMotorola, f: Faixa, hoje: string, usuario: string) {
  const antes = { de: anoAnterior(f.de), ate: anoAnterior(f.ate) };
  const comparar = f.de >= '2027-01-01';
  async function bloco(q: Faixa, soSamsung: boolean) {
    const key = JSON.stringify(['rufino:periodo', pasta, usuario, hoje, q]);
    const fontes = await Promise.allSettled([
      samsungReadCache.load(key, () => samsung(pasta, q, hoje)),
      soSamsung ? null : timReadCache.load(key, () => tim(pasta, q)),
      soSamsung ? null : motorola(ler, q),
    ]);
    return { ...q, fontes: fontes.map((r) => (r.status === 'fulfilled' ? r.value : null)) };
  }
  const [atual, anterior] = await Promise.all([bloco(f, false), bloco(antes, !comparar)]);
  return { atual, anterior };
}
