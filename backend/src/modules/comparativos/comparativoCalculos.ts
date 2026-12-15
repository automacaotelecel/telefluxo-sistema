// Motor v2 — margens do comparativo Samsung, sem depender de importação de Excel.
// As letras das colunas abaixo referem-se à planilha oficial de 14/12/2026.
// Percentuais em fração: 0,05 = 5%. Valores monetários em reais.
export const COMPARATIVO_VERSION = 2;
export const targetKeys = ['targetRebate','disponivelRebate','targetTradeIn','disponivelTradeIn','targetBogo','disponivelBogo','targetSip','disponivelSip'] as const;
export type TargetKey = typeof targetKeys[number];
export type ComparativoNovosCampos = Partial<Record<TargetKey, number | null>> & {
  calculoVersao?: number;
  categoria?: string;
  precoSamsungPriceList?: number;
  percentualPix?: number;
  precoRebateSamsung?: number;
  margemEstoqueVariavel?: number | null;
  margemCustoPriceList?: number | null;
  totalPrice?: number;
  totalTarget?: number | null;
  sugestaoSsg?: number | null;
  menorPrecoMercado?: number | null;
  onlineMaisBarato?: number | null;
  diferencaOnline?: number | null;
  origemPriceList?: string;
  origemDados?: string;
};
type Entrada = ComparativoNovosCampos & {
  precoSamsung: number; precoTelecel: number; totalDescontoTelecel: number;
  descontoRebate: number; descontoTradeIn: number; descontoBogo: number; descontoSip: number; descontoGeral: number;
  qtdEstoque: number; custoTotalEstoque?: number; custoMedioEstoque: number;
  priceRebate: number; priceTradeIn: number; priceBogo: number; priceSip: number;
  ofertaAtual: number;
};
export const arredondarReais = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const n = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
const margem = (custo: number | null, preco: number) => custo !== null && preco > 0 ? 1 - custo / preco : null;
export function calcularComparativo<T extends Entrada>(row: T) {
  const original = n(row.precoSamsung);
  const priceList = n(row.precoSamsungPriceList) > 0 ? n(row.precoSamsungPriceList) : original;
  const pix = Math.min(1, Math.max(0, n(row.percentualPix)));
  // N: total dos descontos. O desconto geral já existe no sistema; não muda sua origem.
  // Não arredondar os intermediários: o Excel usa o valor integral, não o valor formatado.
  const totalDesconto = n(row.totalDescontoTelecel) + n(row.descontoRebate) + n(row.descontoTradeIn) + n(row.descontoBogo) + n(row.descontoSip) + n(row.descontoGeral);
  const precoTelecel = original > 0 ? arredondarReais((original - n(row.totalDescontoTelecel)) * (1-pix)) : row.precoTelecel;
  // O: preço promocional, mantendo a mesma ordem das operações do Excel.
  const precoBasePromo = original-totalDesconto;
  const precoPromocional = original > 0 ? precoBasePromo - precoBasePromo*pix : 0;
  const precoRebateSamsung = original > 0 ? arredondarReais(original - n(row.descontoRebate)) : 0;
  // S = R / Q. R e Q continuam vindo do estoque comercial atual do sistema.
  const custoMedioEstoque = row.qtdEstoque > 0 && row.custoTotalEstoque != null ? n(row.custoTotalEstoque) / row.qtdEstoque : n(row.custoMedioEstoque);
  const custo = row.qtdEstoque > 0 && custoMedioEstoque > 0 ? custoMedioEstoque : null;
  // AM: soma das verbas unitárias. V = S - AM, sem arredondamento antes da divisão.
  const totalPrice = n(row.priceRebate)+n(row.priceTradeIn)+n(row.priceBogo)+n(row.priceSip);
  const novoCustoMedio = custo === null ? null : custo-totalPrice;
  // W = 1 - V / O.
  const margemPrice = margem(novoCustoMedio,precoPromocional);
  // X = 1 - V / (E - N) no comparativo de referência (PIX = 0).
  // Mantém a regra financeira já adotada no sistema quando F > 0:
  // o PIX reduz o preço-base, não soma reais a uma porcentagem de margem.
  const precoBasePriceList = priceList - totalDesconto;
  const precoPromoPriceList = precoBasePriceList - precoBasePriceList*pix;
  const margemCustoPriceList = margem(novoCustoMedio,precoPromoPriceList);
  const totalTarget = targetKeys.every(k => row[k] != null) ? targetKeys.reduce((sum,k) => sum+n(row[k]),0) : null;
  const market = n(row.menorPrecoMercado) > 0 ? n(row.menorPrecoMercado) : null;
  return {
    ...row, calculoVersao: COMPARATIVO_VERSION, precoSamsungPriceList: priceList, percentualPix: pix,
    precoTelecel, precoRebateSamsung, totalDesconto, precoPromocional, custoMedioEstoque, totalPrice, novoCustoMedio,
    margemEstoque: margem(custo,original),
    // Corrige parênteses das fórmulas U/X do Excel: o PIX reduz o denominador, não a margem.
    margemEstoqueVariavel: margem(custo,priceList*(1-pix)),
    margemPrice,
    margemCustoPriceList,
    totalTarget, onlineMaisBarato: market === null ? null : Math.min(market,precoPromocional),
    diferencaOnline: market === null ? null : arredondarReais(market-precoPromocional),
    status: row.ofertaAtual > 0 && original > 0 ? precoPromocional < row.ofertaAtual ? 'MENOR' : precoPromocional > row.ofertaAtual ? 'MAIOR' : 'IGUAL' : '-',
  };
}
