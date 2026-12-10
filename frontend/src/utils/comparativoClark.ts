// Clark comercial: regras explicáveis e somente por exceção.
// Sem chamadas externas e sem alteração automática de preços.
export type ClarkRow = {
  rowKey?: string; descricao: string; referencia?: string; categoria?: string;
  calculoVersao?: number; qtdEstoque?: number; qtdVendida?: number;
  margemCustoPriceList?: number | null; margemPrice?: number | null;
  precoPromocional?: number; menorPrecoMercado?: number | null;
};
export type ClarkMarket = { marketPrice?: number | null; marketStoreName?: string };
export type ClarkAlert = {
  id: string; level: 'danger' | 'warning' | 'opportunity';
  title: string; message: string;
};

// Parâmetros iniciais conservadores; podem ser calibrados com o histórico real.
export const CLARK_LIMITS = {
  margemMin: 0.25, margemMax: 0.40,
  estoqueBaixo: 5, estoqueAlto: 100, estoqueMuitoAlto: 250,
  coberturaAlta: 3, coberturaBaixa: 0.25,
  vendasAltasMin: 30, vendasBaixasMax: 3, estoqueParaAvaliarVendas: 20,
  amostraMin: 5, mercadoPct: 0.15, mercadoReais: 300,
  inversaoReais: 100,
} as const;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nonnegative = (v: unknown): v is number => finite(v) && v >= 0;
const money = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const qty = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const pct = (n: number) => (n * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
const normalized = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
export const clarkRowKey = (row: ClarkRow) => row.rowKey || normalized(row.referencia || '') + '|' + normalized(row.descricao);
const median = (numbers: number[]) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Apenas famílias Samsung reconhecidas, mesma edição e armazenamento.
// Não compara FE com Ultra/Plus/normal ou Fold com Flip.
export function identifyClarkModel(description: string) {
  const name = normalized(description);
  if (/\b(?:USADO|RECONDICIONADO|VITRINE|SEMINOVO|TAB|WATCH|BUDS|CAPA|PELICULA|CARREGADOR)\b/.test(name)) return null;
  const storageMatches = [...name.matchAll(/\b(\d+)\s*(GB|TB)\b/g)]
    .map(m => Number(m[1]) * (m[2] === 'TB' ? 1024 : 1)).filter(n => n >= 32);
  const capacities = [...new Set(storageMatches)];
  if (capacities.length !== 1) return null;
  const fold = name.match(/\b(?:GALAXY\s+)?Z?\s*(FOLD|FLIP)\s*(\d{1,2})\b/);
  const galaxy = name.match(/\b(?:GALAXY\s+)?([SA])\s*(\d{2})\b/);
  if (!fold && !galaxy) return null;
  const edition = /\bULTRA\b/.test(name) ? 'ULTRA' : /\bFE\b/.test(name) ? 'FE' : /\bPLUS\b|\+/.test(name) ? 'PLUS' : /\bEDGE\b/.test(name) ? 'EDGE' : /\bLITE\b/.test(name) ? 'LITE' : 'BASE';
  const connectivity = /\b4G\b/.test(name) ? '4G' : /\b5G\b/.test(name) ? '5G' : '';
  const generation = Number((fold || galaxy)![2]);
  const family = fold ? fold[1] : galaxy![1] === 'A' ? 'A' + Math.floor(generation / 10) : 'S';
  return { family: family + '|' + edition + '|' + connectivity, generation, capacity: capacities[0] };
}

export function buildClarkAlerts(rows: readonly ClarkRow[], online: Record<string, ClarkMarket> = {}) {
  const limits = CLARK_LIMITS;
  const models = [...new Map(rows.map(row => [clarkRowKey(row), row])).values()];
  const result = new Map<string, ClarkAlert[]>();
  // Se todo o comparativo veio zerado, a origem pode estar incompleta.
  const hasSales = models.some(row => finite(row.qtdVendida) && row.qtdVendida > 0);
  const hasStock = models.some(row => finite(row.qtdEstoque) && row.qtdEstoque > 0);
  const positiveSales = models.map(r => r.qtdVendida).filter((v): v is number => finite(v) && v > 0);
  const peerMedian = positiveSales.length >= limits.amostraMin ? median(positiveSales) : null;
  const catalog = models.map(row => ({ row, model: identifyClarkModel(row.descricao) }));
  for (const row of models) {
    const alerts: ClarkAlert[] = [];
    const add = (id: string, level: ClarkAlert['level'], title: string, message: string) =>
      alerts.push({ id, level, title, message });
    const margin = row.calculoVersao === 2 ? row.margemCustoPriceList : row.margemPrice;
    const marginName = row.calculoVersao === 2 ? 'Margem custo Price List' : 'Margem Price';
    const stock = row.qtdEstoque;
    const sales = row.qtdVendida;
    const coverage = nonnegative(stock) && finite(sales) && sales > 0 ? stock / sales : null;
    const stockHigh = hasStock && nonnegative(stock) && stock >= limits.estoqueAlto &&
      (coverage !== null && coverage >= limits.coberturaAlta || stock >= limits.estoqueMuitoAlto && coverage === null);
    const stockLow = hasStock && nonnegative(stock) &&
      (stock <= limits.estoqueBaixo || coverage !== null && coverage <= limits.coberturaBaixa);
    const lowSales = hasSales && nonnegative(stock) && stock >= limits.estoqueParaAvaliarVendas && nonnegative(sales) &&
      (sales === 0 || peerMedian !== null && sales <= limits.vendasBaixasMax && sales <= peerMedian * 0.25);
    const highSales = hasSales && finite(sales) && sales >= limits.vendasAltasMin && peerMedian !== null && sales >= peerMedian * 2;
    if (finite(margin) && margin < limits.margemMin) {
      add('margin-low', 'danger', 'Margem abaixo de 25%', `${marginName}: ${pct(margin)}. Revise custos, descontos e investimentos antes de reduzir o preço.`);
    } else if (finite(margin) && margin > limits.margemMax) {
      add('margin-high', 'opportunity', 'Margem acima de 40%', `${marginName}: ${pct(margin)}.${stockHigh || lowSales ? ' Estoque/giro merece atenção; avalie uma oferta mais competitiva preservando a margem mínima.' : ' Avalie se há espaço para melhorar a competitividade; não é necessário reduzir o preço automaticamente.'}`);
    }
    // A segunda margem pode mostrar risco mesmo se a margem principal for saudável.
    if (row.calculoVersao === 2 && finite(row.margemPrice) && row.margemPrice < limits.margemMin &&
        !(finite(margin) && margin < limits.margemMin)) {
      add('margin-price-low', 'danger', 'Margem Price abaixo de 25%', `Margem Price: ${pct(row.margemPrice)}. Confira a rentabilidade pelo preço final.`);
    }
    if (stockLow && nonnegative(stock)) {
      add('stock-low', 'warning', 'Estoque reduzido', `${qty(stock)} unidades disponíveis.${coverage !== null ? ' Cobertura aproximada: ' + qty(coverage) + ' mês(es), com base nas vendas do período.' : ''} ${highSales ? ' Alta demanda: avalie reposição.' : ' Confira disponibilidade antes de ampliar a oferta.'}`);
    }
    if (stockHigh && nonnegative(stock)) {
      add('stock-high', 'warning', 'Estoque elevado', `${qty(stock)} unidades em estoque.${coverage !== null ? ' Cobertura aproximada: ' + qty(coverage) + ' meses.' : ' Não há giro positivo registrado para estimar cobertura.'} Avalie a estratégia comercial.`);
    }
    if (lowSales && nonnegative(sales)) {
      add('sales-low', 'warning', 'Poucas vendas registradas', `${qty(sales)} unidades vendidas no período, com ${qty(stock!)} em estoque. ${sales === 0 ? 'Confirme se a base de vendas está completa; ' : ''}avalie giro e atratividade da oferta.`);
    }
    if (highSales && finite(sales)) {
      add('sales-high', 'opportunity', 'Vendas acima do padrão', `${qty(sales)} unidades vendidas no período, frente à mediana de ${qty(peerMedian!)} entre modelos com vendas. ${stockLow ? 'Priorize verificar reposição.' : 'Acompanhe a demanda antes de conceder descontos adicionais.'}`);
    }
    const live = row.rowKey ? online[row.rowKey]?.marketPrice : null;
    const market = finite(live) && live > 0 ? live : row.menorPrecoMercado;
    const price = row.precoPromocional;
    if (finite(market) && market > 0 && finite(price) && price > 0 && price - market >= Math.max(limits.mercadoReais, price * limits.mercadoPct)) {
      add('market', 'warning', 'Diferença expressiva de mercado', `Preço final ${money(price)}; menor preço concorrente informado (12x) ${money(market)}. Diferença de ${money(price - market)}. Valide modelo, capacidade, condição e disponibilidade da cotação antes de ajustar.`);
    }
    const model = identifyClarkModel(row.descricao);
    if (model && finite(price) && price > 0) {
      const candidates = catalog.filter(item => item.model && item.model.family === model.family &&
        item.model.generation === model.generation + 1 && item.model.capacity === model.capacity &&
        finite(item.row.precoPromocional) && item.row.precoPromocional > 0)
        .sort((a, b) => a.row.precoPromocional! - b.row.precoPromocional!);
      const newer = candidates[0]?.row;
      if (newer && price - newer.precoPromocional! >= limits.inversaoReais) {
        add('generation', 'warning', 'Geração anterior mais cara', `${row.descricao} (${money(price)}) custa ${money(price - newer.precoPromocional!)} a mais que ${newer.descricao} (${money(newer.precoPromocional!)}). Confira o posicionamento entre gerações equivalentes.`);
      }
      const bigger = catalog.filter(item => item.model && item.model.family === model.family &&
        item.model.generation === model.generation && item.model.capacity > model.capacity &&
        finite(item.row.precoPromocional) && item.row.precoPromocional > 0)
        .sort((a, b) => a.row.precoPromocional! - b.row.precoPromocional!)[0]?.row;
      if (bigger && price - bigger.precoPromocional! >= limits.inversaoReais) {
        add('capacity', 'warning', 'Capacidade menor mais cara', `Preço final acima de ${bigger.descricao} (${money(bigger.precoPromocional!)}). Confira a coerência das ofertas por capacidade.`);
      }
    }
    if (alerts.length) result.set(clarkRowKey(row), alerts.sort((a, b) => ({ danger: 0, warning: 1, opportunity: 2 }[a.level] - { danger: 0, warning: 1, opportunity: 2 }[b.level])));
  }
  return result;
}
