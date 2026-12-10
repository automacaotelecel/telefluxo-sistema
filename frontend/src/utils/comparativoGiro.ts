// Clark: simulação comercial determinística, sem API, histórico extra ou IA externa.
// O campo qtdVendida é um mês móvel do próprio comparativo (aproximadamente 30 dias).
import { calcularComparativo, arredondarReais } from './comparativoCalculos';
import type { AnalysisDisplayRow } from '../components/FluxoComparativoTabela';
import { CLARK_LIMITS } from './comparativoClark';

const DAYS=30; // Aproximação explícita: o snapshot não carrega a duração exata.
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const integer=(v:unknown):v is number=>finite(v)&&Number.isSafeInteger(v)&&v>=0;
const money=arredondarReais;

export function getClarkGiro(row:Pick<AnalysisDisplayRow,'qtdVendida'|'qtdEstoque'>){
  const sales=integer(row.qtdVendida)?row.qtdVendida:null;
  const stock=integer(row.qtdEstoque)?row.qtdEstoque:null;
  const hasGiro=sales!==null&&sales>0;
  const daily=hasGiro?sales/DAYS:null;
  const coverage=stock!==null&&daily!==null?stock/daily:null;
  // Cenário de ritmo constante no mesmo período; limita ao estoque registrado.
  const referenceUnits=stock!==null&&hasGiro?Math.min(stock,sales):null;
  return {sales,stock,daily,coverage,referenceUnits};
}

type PriceScenario={
  price:number;discount:number;cost:number;unitGross:number;
  margin:number;priceListMargin:number;minimumOK:boolean;
};
function currentScenario(row:AnalysisDisplayRow):PriceScenario|null{
  if(row.calculoVersao!==2||!integer(row.qtdEstoque)||row.qtdEstoque<=0)return null;
  const required=[row.precoSamsung,row.totalDescontoTelecel,row.descontoRebate,row.descontoTradeIn,
    row.descontoBogo,row.descontoSip,row.descontoGeral,row.priceRebate,row.priceTradeIn,row.priceBogo,row.priceSip];
  if(!required.every(v=>finite(v)&&v>=0)||row.precoSamsung<=0)return null;
  const pix=row.percentualPix??0;
  if(!finite(pix)||pix<0||pix>=1)return null;
  if(row.custoTotalEstoque!=null&&(!finite(row.custoTotalEstoque)||row.custoTotalEstoque<=0))return null;
  if(row.custoTotalEstoque==null&&(!finite(row.custoMedioEstoque)||row.custoMedioEstoque<=0))return null;
  const calc=calcularComparativo(row);
  if(!finite(calc.precoPromocional)||calc.precoPromocional<=0||
    !finite(calc.novoCustoMedio)||calc.novoCustoMedio<=0||
    !finite(calc.margemPrice)||!finite(calc.margemCustoPriceList))return null;
  // Não apresentar simulações usando números divergentes da tabela em análise.
  if(!finite(row.precoPromocional)||Math.abs(calc.precoPromocional-row.precoPromocional)>.011)return null;
  return {price:calc.precoPromocional,discount:calc.totalDescontoTelecel,cost:calc.novoCustoMedio,
    unitGross:calc.precoPromocional-calc.novoCustoMedio,margin:calc.margemPrice,priceListMargin:calc.margemCustoPriceList,
    minimumOK:calc.margemPrice>=CLARK_LIMITS.margemMin-1e-10&&calc.margemCustoPriceList>=CLARK_LIMITS.margemMin-1e-10};
}

export function getClarkCurrentScenario(row:AnalysisDisplayRow){return currentScenario(row);}

export function simulateClarkGiro(row:AnalysisDisplayRow,desiredPrice:number){
  const giro=getClarkGiro(row), current=currentScenario(row);
  if(!current||!finite(desiredPrice)||desiredPrice<=0)return null;
  const normalizedPrice=money(desiredPrice);
  if(!finite(normalizedPrice)||normalizedPrice<=0)return null;
  const pix=row.percentualPix??0;
  const otherDiscounts=row.descontoRebate+row.descontoTradeIn+row.descontoBogo+row.descontoSip+row.descontoGeral;
  // Altera somente o desconto Telecel; os valores dos demais descontos e
  // investimentos são mantidos exatamente como no motor v2.
  const discount=money(row.precoSamsung-otherDiscounts-normalizedPrice/(1-pix));
  if(!finite(discount)||discount<0)return null;
  const calc=calcularComparativo({...row,totalDescontoTelecel:discount});
  if(!finite(calc.precoPromocional)||calc.precoPromocional<=0||Math.abs(calc.precoPromocional-normalizedPrice)>.011||
    !finite(calc.novoCustoMedio)||calc.novoCustoMedio<=0||
    !finite(calc.margemPrice)||!finite(calc.margemCustoPriceList))return null;
  const scenario:PriceScenario={
    price:calc.precoPromocional,discount,cost:calc.novoCustoMedio,
    unitGross:calc.precoPromocional-calc.novoCustoMedio,margin:calc.margemPrice,priceListMargin:calc.margemCustoPriceList,
    minimumOK:calc.margemPrice>=CLARK_LIMITS.margemMin-1e-10&&calc.margemCustoPriceList>=CLARK_LIMITS.margemMin-1e-10
  };
  const units=giro.referenceUnits;
  // O resultado atual é hipotético ao preço da tabela, NÃO lucro histórico.
  const currentGross=units!==null?money(units*current.unitGross):null;
  // Não apresentar resultado-alvo para um cenário que viola a política de 25%.
  const sameVolumeGross=units!==null&&scenario.minimumOK?money(units*scenario.unitGross):null;
  let requiredUnits:number|null=null;
  if(units!==null&&units>0&&currentGross!==null&&currentGross>0&&scenario.minimumOK&&scenario.unitGross>0){
    // Arredondamento para cima, evitando erro de ponto flutuante em inteiro exato.
    const estimate=Math.ceil(currentGross/scenario.unitGross-1e-10);
    if(Number.isSafeInteger(estimate)&&estimate>0){
      // Garante que a meta cobre o resultado de referência ao centavo.
      requiredUnits=money(estimate*scenario.unitGross)<currentGross?estimate+1:estimate;
    }
  }
  const difference=requiredUnits!==null&&units!==null?requiredUnits-units:null;
  const increasePct=difference!==null&&units!==null&&units>0?difference/units:null;
  const enoughStock=requiredUnits!==null&&giro.stock!==null?requiredUnits<=giro.stock:null;
  return {giro,current,scenario,currentGross,sameVolumeGross,requiredUnits,difference,increasePct,enoughStock};
}
