import { API, monthEnd, norm } from './tim/timApi';
import { cached } from './executiveCache';
import { brands, sum, type Value, type loadOperations } from './executiveData';
import { getMonths, motorolaFetch, type MotorolaSummary } from '../lib/motorolaApi';
import { lerClassificacaoPersonalizada, lojaEhLiquida, normalizarLojaLiquida } from '../utils/lojasLiquidas';

export type Intervalo = { de: string; ate: string };
type Base = { bruto: number[]; liquido: number[]; lojas: string[] };
type SerieServico = { bruto: number[]; liquido: (number | null)[] };
type Referencia = { tim: Base; moto: Base; servicos?: { tim: SerieServico; samsung: SerieServico; moto: SerieServico; tim2026: number[] } };
type Painel = Awaited<ReturnType<typeof loadOperations>>;
type Fechamento = { meses: Map<string, number>; ano: Value };
type Venda = { dia: string; loja: string; centavos: number };
type Serie = { vendas: Venda[]; cobertura: string[] };
type Bloco = Intervalo & { fontes: (Serie | null)[] };
export type Resposta = { atual: Bloco; anterior: Bloco };
export type Fontes = { base: Referencia | null; moto: Fechamento | null };
const diaMs = 86400000;
const ano = (d: string) => +d.slice(0, 4);
export const dataCurta = (d: string) => d.slice(5, 10).split('-').reverse().join('/');
export function dias(p: Intervalo) {
  return Array.from({ length: 1 + (Date.parse(p.ate) - Date.parse(p.de)) / diaMs }, (_, i) =>
    new Date(Date.parse(p.de) + i * diaMs).toISOString().slice(0, 10),
  );
}
export function variacao(valor: Value, anterior: Value) {
  const dif =
    valor == null || anterior == null ? null : (Math.round(valor * 100) - Math.round(anterior * 100)) / 100;
  return {
    valor,
    anterior,
    dif,
    pct: dif == null || anterior == null || anterior <= 0 ? null : (100 * dif) / anterior,
  };
}
async function pedir<T>(rota: string): Promise<T> {
  const sessao = sessionStorage.getItem('telefluxo_metas_token');
  if (!sessao) throw Error('Sessão indisponível');
  const res = await fetch(API + '/api/diretoria/comparativo/' + rota, {
    headers: { Authorization: 'Bearer ' + sessao },
    cache: 'no-store',
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw Error('Consulta indisponível');
  return res.json();
}
export function referencia(user: string) {
  return cached(user, 'rufino:base2025:servicos-v2', () => pedir<Referencia>('referencia'));
}
export function periodo(user: string, p: Intervalo) {
  const q = new URLSearchParams({ de: p.de, ate: p.ate });
  return cached(
    user,
    'rufino:periodo:' + q,
    () => pedir<Resposta>('periodo?' + q),
    (r) =>
      r.atual.fontes.every(Boolean) &&
      !!r.anterior.fontes[0] &&
      (ano(p.de) === 2026 || r.anterior.fontes.every(Boolean)),
  );
}
export async function fontes(user: string, y: number): Promise<Fontes> {
  const base = await referencia(user).catch(() => null);
  if (y < 2027) return { base, moto: null };
  const ant = String(y - 1);
  const moto = await cached(user, 'rufino:fechamento:' + ant, async () => {
    const [mensal, anual] = await Promise.all([
      getMonths(ant),
      motorolaFetch<MotorolaSummary>(
        'summary?startDate=' + ant + '-01-01&endDate=' + ant + '-12-31&level=year',
      ),
    ]);
    const meses = new Map(
      mensal.rows.filter((r) => r.asOf === monthEnd(r.month)).map((r) => [r.month, r.amount]),
    );
    const fechado = anual.method === 'annual' && anual.asOf === ant + '-12-31';
    return { meses, ano: fechado ? anual.revenue : meses.size === 12 ? sum([...meses.values()]) : null };
  }).catch(() => null);
  return { base, moto };
}

// Na base manual, a equivalência entre rede e lojas comparáveis só foi adotada em 2026.
const motoLiquida = (y: number, base: Referencia | null) =>
  y === 2026 && base?.moto.lojas.length === 1 && norm(base.moto.lojas[0]) === 'TAGUATINGA SHOPPING';
const chaveTim = (s: string) =>
  norm(s)
    .replace(/^TIM[\s-]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
function filtro(i: number, liquido: boolean, base: Referencia | null, y: number) {
  if (!liquido) return () => true;
  if (i === 0) {
    const config = lerClassificacaoPersonalizada();
    return (loja: string, id?: string) => {
      const nome = id ? normalizarLojaLiquida(id) : '';
      return lojaEhLiquida(nome && nome !== id ? nome : loja.replace(/^SAMSUNG\s+(?!-)/i, ''), config);
    };
  }
  if (i === 1 && base) {
    const ok = new Set(base.tim.lojas.map(chaveTim));
    return (loja: string) => ok.has(chaveTim(loja));
  }
  if (i === 2 && motoLiquida(y, base)) return () => true;
  return null;
}
export function crescimento(d: Painel, hoje: string, refs: Fontes, liquido: boolean) {
  const y = ano(d.to),
    m = +d.to.slice(5, 7),
    corrente = d.to === hoje;
  return d.ops.map((op, i) => {
    const incluir = filtro(i, liquido, refs.base, y);
    const series = new Map<string, number>();
    if (incluir && i !== 2) {
      for (const linha of d.growthSales[i] ?? []) {
        if (linha.amount == null || !incluir(linha.store, linha.id)) continue;
        series.set(linha.month, (series.get(linha.month) ?? 0) + Math.round(linha.amount * 100));
      }
    }
    const total = (year: number, inicio: number, fim: number): Value => {
      let cents = 0;
      for (let j = inicio; j <= fim; j++) {
        const chave = year + '-' + String(j).padStart(2, '0');
        const v = series.get(chave);
        if (v == null) return null;
        cents += v;
      }
      return cents / 100;
    };
    function par(mensal: boolean) {
      const inicio = mensal ? m : 1,
        fim = mensal || !corrente ? m : 12;
      const realizado = mensal ? op.month : op.ytd;
      const proj = mensal ? op.forecast : op.yearForecast;
      let valor =
        incluir && (mensal ? op.monthComplete : op.yearComplete) ? (corrente ? proj : realizado) : null;
      if (i === 2 && !(mensal ? d.motoPeriodo.mes : d.motoPeriodo.ano)) valor = null;
      if (liquido && i !== 2 && valor != null) {
        const parte = total(y, inicio, m);
        valor =
          parte == null
            ? null
            : !corrente
              ? parte
              : realizado
                ? Math.round(((parte * valor) / realizado) * 100) / 100
                : null;
      }
      let anterior: Value = null;
      if (i > 0 && y === 2026) {
        const r = i === 1 ? refs.base?.tim : refs.base?.moto;
        const valores = liquido ? r?.liquido : r?.bruto;
        if (valores?.length === 12)
          anterior = valores.slice(inicio - 1, fim).reduce((a, b) => a + b, 0) / 100;
      } else if (i === 2 && refs.moto) {
        if (!mensal && fim === 12) anterior = refs.moto.ano;
        else {
          const valores = Array.from(
            { length: fim - inicio + 1 },
            (_, k) => refs.moto?.meses.get(y - 1 + '-' + String(inicio + k).padStart(2, '0')) ?? null,
          );
          if (!valores.includes(null)) anterior = sum(valores);
        }
      } else if (i !== 2) anterior = total(y - 1, inicio, fim);
      return variacao(valor, anterior);
    }
    return { brand: op.brand, mes: par(true), ano: par(false), projecao: corrente, ate: m, anoRef: y };
  });
}
export type Crescimento = ReturnType<typeof crescimento>[number];

function valores(b: Bloco, i: number, liquido: boolean, base: Referencia | null) {
  const incluir = filtro(i, liquido, base, ano(b.de)),
    fonte = b.fontes[i];
  const datas = dias(b),
    map = new Map<string, number>();
  if (fonte && incluir) {
    for (const d of fonte.cobertura) map.set(d, 0);
    for (const v of fonte.vendas) if (incluir(v.loja)) map.set(v.dia, (map.get(v.dia) ?? 0) + v.centavos);
    if (liquido && fonte.vendas.length && !fonte.vendas.some((v) => incluir(v.loja))) map.clear();
  }
  const linhas = datas.map((dia) => ({ dia, valor: map.has(dia) ? map.get(dia)! / 100 : null }));
  const cobertos = linhas.filter((r) => r.valor != null).length;
  const total = sum(linhas.map((r) => r.valor));
  return { linhas, cobertos, total, completo: cobertos === datas.length };
}
function calcularPeriodo(resp: Resposta, liquido: boolean, base: Referencia | null) {
  const y = ano(resp.atual.de);
  const operacoes = brands.map((brand, i) => {
    const atual = valores(resp.atual, i, liquido, base);
    const pode = i === 0 || y >= 2027;
    const ant = pode ? valores(resp.anterior, i, liquido, base) : null;
    const comparar = !!ant?.completo && atual.completo;
    const porDia = new Map(ant?.linhas.map((l) => [l.dia.slice(5), l.valor]));
    const linhas = atual.linhas.map((r) => ({
      ...r,
      anterior: comparar ? (porDia.get(r.dia.slice(5)) ?? null) : null,
    }));
    return {
      brand,
      linhas,
      cobertos: atual.cobertos,
      pode,
      completo: atual.completo,
      ...variacao(atual.total, comparar ? ant!.total : null),
    };
  });
  const completo = operacoes.every((o) => o.completo);
  const comparavel = completo && operacoes.every((o) => o.anterior != null);
  const grupo = variacao(
    sum(operacoes.map((o) => o.valor)),
    comparavel ? sum(operacoes.map((o) => o.anterior)) : null,
  );
  const maiores = operacoes.filter((o) => o.dif != null).sort((a, b) => Math.abs(b.dif!) - Math.abs(a.dif!));
  return { operacoes, grupo, completo, comparavel, maiores, y };
}

// Só guarda os dois resumos enquanto a resposta pertence ao cache executivo.
type ResultadoPeriodo = ReturnType<typeof calcularPeriodo>;
const porResposta = new WeakMap<
  Resposta,
  Map<boolean, { assinatura: string; resultado: ResultadoPeriodo }>
>();
export function resumir(resp: Resposta, liquido: boolean, base: Referencia | null) {
  const assinatura = liquido
    ? JSON.stringify([lerClassificacaoPersonalizada(), base?.tim.lojas, base?.moto.lojas])
    : '';
  let valores = porResposta.get(resp);
  if (!valores) {
    valores = new Map();
    porResposta.set(resp, valores);
  }
  const anterior = valores.get(liquido);
  if (anterior?.assinatura === assinatura) return anterior.resultado;
  const resultado = calcularPeriodo(resp, liquido, base);
  valores.set(liquido, { assinatura, resultado });
  return resultado;
}

export function compararServicos(item: Crescimento, refs: Fontes, liquido: boolean, mensal: boolean, atual: Value) {
  const fonte = item.brand === 'TIM' ? refs.base?.servicos?.tim : item.brand === 'Samsung' ? refs.base?.servicos?.samsung : refs.base?.servicos?.moto;
  const valores = fonte?.[liquido ? 'liquido' : 'bruto'];
  const inicio = mensal ? item.ate - 1 : 0;
  const fim = mensal || !item.projecao ? item.ate : 12;
  const parte = valores?.slice(inicio, fim);
  const anterior = item.anoRef === 2026 && parte?.length === fim - inicio && parte.every(v => v != null) ? sum(parte) ! / 100 : null;
  const servicos = variacao(atual, anterior);
  const fat = mensal ? item.mes : item.ano;
  return { servicos, combinado: variacao(fat.valor == null || atual == null ? null : fat.valor + atual, fat.anterior == null || anterior == null ? null : fat.anterior + anterior) };
}
