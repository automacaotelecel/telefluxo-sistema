
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { AlertCircle, Bot, FileSpreadsheet, Link2, Search, UploadCloud, X } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import * as XLSX from 'xlsx';
import { calcularComparativo, targetKeys, type ComparativoNovosCampos } from '../utils/comparativoCalculos';
import OnlinePricesAgent, { type OnlineMarketComparison } from './OnlinePricesAgent';

// Vite + pdfjs-dist v5: usar workerPort evita o erro:
// "Setting up fake worker failed: Failed to fetch dynamically imported module..."
// @ts-ignore
import PdfJsWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker';

const pdfWorker = new PdfJsWorker();
pdfjsLib.GlobalWorkerOptions.workerPort = pdfWorker;

/**
 * Objetivo:
 * - reproduzir o quadro operacional no estilo do Excel
 * - uma linha por MODELO + CAMPANHA
 * - juntar:
 *   PDF (campanha/período/qtd/verba)
 *   Google Sheets (basicModel -> descrição/ref)
 *   /stock (estoque/custo/lojas)
 *   /sales (vendas no período)
 *   /price-table (preço sistema)
 */

type TraducaoMkt = {
  basicModel: string;
  marketingName: string;
  descricao2: string;
  referencia2: string;
};

type PdfItem = {
  arquivo: string;
  refCampanha: string;
  campanha: string;
  tipoCampanha: string;
  produtoCarta: DiscountProductType;
  inicio: string;
  termino: string;
  modeloPdf: string;
  quantidadeCarta: number;
  verbaUnitaria: number;
  verbaTotal: number;
};

type PriceRow = {
  descricao: string;
  referencia: string;
  precoSamsung: number;
  precoTelecel: number;
  ofertaAtual: number;
};

type PriceGuideRow = ComparativoNovosCampos & {
  descricao: string;
  referencia: string;
  precoSamsung: number;
  descontoTelecel: number;
  descontoRebate: number;
  descontoTradeIn: number;
  descontoBogo: number;
  descontoSip: number;
  priceRebate: number;
  priceTradeIn: number;
  priceBogo: number;
  priceSip: number;
  ofertaAtual: number;
};

type StockRow = {
  referencia2: string;
  descricao: string;
  productType: string;
  quantidade: number;
  custoMedio: number;
  custoTotal: number;
  lojas: string[];
  status: string;
  priceListTotal: number;
  priceListQuantity: number;
  priceListHistoricalQty: number;
  priceListMissingDateQty: number;
  priceListMissingSerialDateQty: number;
  priceListFallbackQty: number;
  priceListZeroQty: number;
};

// Diagnóstico por variante de estoque, sem alterar a base de cálculo.
type PriceListDateReview = {
  key: string;
  missingDateQty: number;
  missingSerialDateQty: number;
  historicalQty: number;
};

type SaleAgg = {
  quantidade: number;
};

type ComparativoKind = 'TODAS' | 'REBATE_TRADEIN' | 'BOGO' | 'SIP';
type ComparativoTab =
  | 'com_ofertas'
  | 'online_com_ofertas'
  | 'sem_ofertas'
  | 'online_sem_ofertas'
  | 'online_total';
type EditableDiscountField = 'totalDescontoTelecel' | 'descontoRebate' | 'descontoTradeIn' | 'descontoBogo' | 'descontoSip' | 'descontoGeral';

type PendingComparativoData = {
  pdfItems: PdfItem[];
  traducaoRows: any[];
  stockRows: any[];
  priceRows: any[];
  priceGuideRows: any[];
  historicalPriceList: HistoricalPriceList | null;
  priceListError: string;
  salesRows: any[];
};


type LinhaTabela = ComparativoNovosCampos & {
  rowKey: string;
  priceListDateReview?: PriceListDateReview;
  hasOferta: boolean;
  isSelected: boolean;
  comparativoKind: ComparativoKind | null;
  descricao: string;
  referencia: string;
  precoSamsung: number;
  precoTelecel: number;
  totalDescontoTelecel: number;
  descontoRebate: number;
  descontoTradeIn: number;
  descontoBogo: number;
  descontoSip: number;
  descontoGeral: number;
  totalDesconto: number;
  precoPromocional: number;
  tipoPromocao: string;
  periodo: string;
  refCampanha: string;
  campanha: string;
  modeloPdf: string;
  basicModel: string;
  qtdEstoque: number;
  custoTotalEstoque: number;
  custoMedioEstoque: number;
  margemEstoque: number | null;
  novoCustoMedio: number | null;
  margemPrice: number | null;
  qtdVendida: number;
  priceRebate: number;
  priceTradeIn: number;
  priceBogo: number;
  priceSip: number;
  verbaUnitaria: number;
  verbaTotal: number;
  ofertaAtual: number;
  lojas: string;
  status: string;
};

const moneyFormatter = new Intl.NumberFormat('pt-BR', {
  style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const formatMoney = (value: number | null | undefined) => moneyFormatter.format(Number(value || 0));

// Aceita R$ 3.044,19, 3044,19, 3044.19 e inteiros. O estado continua numérico.
const parseEditableMoney = (raw: string): number | null => {
  let text = raw.trim().replace(/R\$/gi, '').replace(/[\s\u00A0\u202F]/g, '');
  if (!text || !/^-?\d+(?:[.,]\d+)*$/.test(text)) return null;
  if (text.includes(',')) {
    if (!/^-?(?:\d+|\d{1,3}(?:\.\d{3})+),\d+$/.test(text)) return null;
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(?:\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, '');
  } else if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : null;
};
// Quantidades e percentuais têm formatação e validação próprias.
const parseEditableValue = (raw: string, kind: string): number | null => {
  if (kind === 'money') return parseEditableMoney(raw);
  if (kind === 'pct') {
    const numeric = raw.trim().replace(/%$/, '').trim();
    if (!/^-?\d+(?:[.,]\d+)?$/.test(numeric)) return null;
    const value = Number(numeric.replace(',', '.'));
    return Number.isFinite(value) ? value : null;
  }
  if (kind === 'qty') {
    const numeric = raw.trim();
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(numeric)) return null;
    const value = Number(numeric.replace(/\./g, ''));
    return Number.isSafeInteger(value) ? value : null;
  }
  return null;
};
const formatEditableValue = (value: unknown, kind: string): string => {
  if (value == null || value === '') return '';
  if (kind === 'money') return formatMoney(Number(value));
  if (kind === 'pct') return formatPercent(Number(value));
  if (kind === 'qty') return formatNumber(Number(value));
  return String(value);
};

const formatNumber = (value: number | null | undefined) =>
  Number(value || 0).toLocaleString('pt-BR');

const formatPercent = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  return `${(value * 100).toFixed(2).replace('.', ',')}%`;
};

const normalizeLine = (value: string) =>
  String(value || '')
    .replace(/\u00A0/g, ' ')
    .replace(/[‐‑–—−]/g, '-')
    .replace(/[\uFFFE\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const normalizeBasicModel = (value: string) => {
  const raw = String(value || '')
    .toUpperCase()
    .replace(/\u00A0/g, '')
    .replace(/[‐‑–—−]/g, '-')
    .replace(/[\uFFFE\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9\/-]/g, '');

  if (!raw) return '';

  let model = raw
    .replace(/^BSM(?!-)/, 'BSM-')
    .replace(/^BSM--+/, 'BSM-')
    .replace(/-+/g, '-');

  if (model.startsWith('BSM/') || model === 'BSM') {
    model = model.replace(/^BSM\/?/, 'BSM-');
  }

  if (!model.startsWith('BSM-')) {
    model = `BSM-${model.replace(/^BSM/, '')}`;
  }

  return model;
};

const normalizeReference = (value: string) =>
  String(value || '')
    .toUpperCase()
    .replace(/\u00A0/g, '')
    .replace(/[‐‑–—−]/g, '-')
    .replace(/[\uFFFE\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .trim();

const normalizeDesc = (value: string) =>
  String(value || '')
    .toUpperCase()
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Exibição padronizada do modelo:
// 1) quando houver capacidade, corta tudo que vier depois de GB/TB;
// 2) para wearables, buds e demais produtos sem memória, remove somente
//    sufixos de cor no final da descrição.
// A descrição completa continua sendo usada internamente para localizar
// preço, estoque, tipo de produto e demais dados antes desta formatação.
const COLOR_SUFFIX_WORDS = [
  'PRETO', 'PRETA', 'BLACK', 'JET',
  'BRANCO', 'BRANCA', 'WHITE',
  'AZUL', 'BLUE', 'NAVY', 'ICY',
  'CINZA', 'GRAY', 'GREY', 'GRAFITE', 'GRAPHITE',
  'VERDE', 'GREEN', 'MINT',
  'VIOLETA', 'PURPLE', 'ROXO', 'ROXA', 'LILAS', 'LILÁS', 'LAVANDA', 'LAVENDER',
  'PRATA', 'SILVER', 'SHADOW',
  'DOURADO', 'DOURADA', 'GOLD',
  'ROSA', 'ROSE', 'PINK',
  'BEGE', 'BEIGE', 'CREME', 'CREAM', 'SAND',
  'VERMELHO', 'VERMELHA', 'RED', 'BORDO', 'BORDÔ', 'BURGUNDY',
  'LARANJA', 'ORANGE', 'CORAL',
  'AMARELO', 'AMARELA', 'YELLOW',
  'MARROM', 'BROWN', 'MOCHA',
  'TITANIUM', 'TITANIO', 'TITÂNIO',
];

const COLOR_SUFFIX_PATTERN = new RegExp(
  `(?:\\s*[-/|]\\s*|\\s+)(?:${COLOR_SUFFIX_WORDS.join('|')})(?:\\s+(?:${COLOR_SUFFIX_WORDS.join('|')}))*\\s*$`,
  'i'
);

const formatModelWithoutColor = (value: string) => {
  const text = normalizeLine(value || '');
  if (!text) return '';

  const isTablet = /\bGALAXY\s+TAB\b/i.test(text);
  const storageMatch = text.match(/^(.*?\b\d+(?:[.,]\d+)?\s*(?:GB|TB)\b)(.*)$/i);

  if (storageMatch?.[1]) {
    const baseModel = storageMatch[1].trim();

    // Tablets precisam manter a informação de conectividade mesmo quando
    // ela aparece depois da capacidade. Ex.: "Galaxy Tab A11 64GB WiFi".
    if (isTablet) {
      const suffix = String(storageMatch[2] || '');
      const connectivityMatch = suffix.match(/\b(5G|4G|LTE|WI[\s-]*FI|WIFI)\b/i);

      if (connectivityMatch?.[1]) {
        const connectivity = connectivityMatch[1]
          .toUpperCase()
          .replace(/WI[\s-]*FI/g, 'WIFI');

        return `${baseModel} ${connectivity}`.trim();
      }
    }

    return baseModel;
  }

  return text.replace(COLOR_SUFFIX_PATTERN, '').trim();
};

const parseMoneyBR = (value: string) => {
  if (!value) return 0;
  return Number(String(value).replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '')) || 0;
};

const toNumber = (value: any) => {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return value;
  return Number(String(value).replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '')) || 0;
};

const familyFromReference = (value: string) => {
  const ref = normalizeReference(value);
  const m = ref.match(/^([A-Z]{2,3}-[A-Z]?\d{3})/i);
  return m?.[1]?.toUpperCase() || ref;
};

const extractStorageCapacity = (...values: any[]) => {
  const text = values
    .map((value) => String(value || '').toUpperCase())
    .join(' ')
    .replace(/,/g, '.');

  const capacities = Array.from(
    text.matchAll(/(?:^|[^A-Z0-9])(\d+(?:\.\d+)?)\s*(TB|GB)(?=$|[^A-Z0-9])/g)
  )
    .map((match) => {
      const amount = Number(match[1]);
      const unit = match[2];
      if (!Number.isFinite(amount) || amount <= 0) return null;

      const sizeInGb = unit === 'TB' ? amount * 1024 : amount;
      const normalizedAmount = Number.isInteger(amount)
        ? String(amount)
        : String(amount).replace('.', ',');

      return {
        sizeInGb,
        label:
          unit === 'GB' && amount >= 1024 && amount % 1024 === 0
            ? `${amount / 1024}TB`
            : `${normalizedAmount}${unit}`,
      };
    })
    .filter((item): item is { sizeInGb: number; label: string } => Boolean(item));

  if (!capacities.length) return '';

  return capacities.sort((a, b) => b.sizeInGb - a.sizeInGb)[0]?.label || '';
};

const extractProductConnectivity = (...values: any[]) => {
  const text = values
    .map((value) => String(value || '').toUpperCase())
    .join(' ')
    .replace(/[‐‑–—−]/g, '-')
    .replace(/WI[\s-]*FI/g, 'WIFI')
    .replace(/\s+/g, ' ');

  if (/(?:^|[^A-Z0-9])5G(?=$|[^A-Z0-9])/.test(text)) return '5G';
  if (/(?:^|[^A-Z0-9])4G(?=$|[^A-Z0-9])/.test(text)) return '4G';
  if (/(?:^|[^A-Z0-9])LTE(?=$|[^A-Z0-9])/.test(text)) return 'LTE';
  if (/(?:^|[^A-Z0-9])WIFI(?=$|[^A-Z0-9])/.test(text)) return 'WIFI';

  return '';
};

const pickMostSpecificProductDescription = (...values: any[]) => {
  const candidates = values
    .map((value) => String(value || '').trim())
    .filter(Boolean);

  if (!candidates.length) return '-';

  const score = (value: string) => {
    const connectivity = extractProductConnectivity(value);
    const capacity = extractStorageCapacity(value);
    const normalized = normalizeDesc(value);

    return (
      (connectivity ? 1000 : 0) +
      (capacity ? 500 : 0) +
      Math.min(normalized.length, 120) / 1000
    );
  };

  return candidates.reduce((best, candidate) =>
    score(candidate) > score(best) ? candidate : best
  );
};

const productVariantKey = (
  reference: any,
  ...descriptionCandidates: any[]
) => {
  const family = familyFromReference(String(reference || ''));
  const capacity = extractStorageCapacity(...descriptionCandidates);

  if (family && capacity) return `${family}||${capacity}`;
  if (family) return family;

  const description = descriptionCandidates
    .map((value) => normalizeDesc(String(value || '')))
    .find(Boolean) || '';

  return capacity && description
    ? `${description}||${capacity}`
    : description;
};

const productStrictVariantKey = (
  reference: any,
  ...descriptionCandidates: any[]
) => {
  const baseKey = productVariantKey(reference, ...descriptionCandidates);
  const connectivity = extractProductConnectivity(...descriptionCandidates);

  return baseKey && connectivity
    ? `${baseKey}||${connectivity}`
    : baseKey;
};

const getCurrentUserId = () => {
  for (const key of ['telefluxo_user', 'user']) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed?.id) return String(parsed.id);
    } catch {
      // ignore
    }
  }
  return '';
};

const getCurrentMonthRange = () => {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth()-1, 1);
  start.setDate(Math.min(now.getDate(), new Date(now.getFullYear(), now.getMonth(), 0).getDate()));
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  return { startDate: iso(start), endDate: iso(now) };
};

const API_BASE_URL = (import.meta.env.VITE_API_URL || 'https://telefluxo-aplicacao.onrender.com').replace(/\/$/, '');

const isLocalFrontend = () => {
  if (typeof window === 'undefined') return false;

  return (
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1'
  );
};

const getApiCandidates = (path: string) => {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;

  if (isLocalFrontend()) {
    return [
      `http://localhost:3000${cleanPath}`,
      `${API_BASE_URL}${cleanPath}`,
    ];
  }

  return [
    `${API_BASE_URL}${cleanPath}`,
  ];
};

const fetchJsonFromCandidates = async (path: string) => {
  const candidates = getApiCandidates(path);
  let lastError = `Não consegui acessar ${path}`;

  for (const url of candidates) {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        lastError = `Falha ao ler ${url} (${response.status})`;
        continue;
      }
      return { url, data: await response.json() };
    } catch (error: any) {
      lastError = error?.message || `Erro ao acessar ${url}`;
    }
  }

  throw new Error(lastError);
};


const postJsonToCandidates = async (path: string, payload: any) => {
  const candidates = getApiCandidates(path);
  let lastError = `Não consegui enviar ${path}`;

  for (const url of candidates) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const responseData = await response.json().catch(() => ({}));

      if (!response.ok) {
        lastError = responseData?.error || `Falha ao enviar ${url} (${response.status})`;
        continue;
      }

      return { url, data: responseData };
    } catch (error: any) {
      lastError = error?.message || `Erro ao enviar ${url}`;
    }
  }

  throw new Error(lastError);
};

const getCurrentUserInfo = () => {
  for (const key of ['telefluxo_user', 'user']) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed?.id || parsed?.name) return parsed;
    } catch {
      // ignore
    }
  }
  return {};
};

const PRICE_GUIDE_SHEET_CSV_URL =
  //'https://docs.google.com/spreadsheets/d/1yInC46qAWka0S69njfFoXzJpYO4c1xVR_z3eEWBhkR4/export?format=csv&gid=0';

    // Planilha para testes do comparativo - usando tabelas antigas - voltar para tabela correta após testes.
    'https://docs.google.com/spreadsheets/d/1yInC46qAWka0S69njfFoXzJpYO4c1xVR_z3eEWBhkR4/export?format=csv&gid=1612807140';

const normalizeHeader = (value: any) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();

const getExcelColumnName = (index: number) => {
  let n = index + 1;
  let name = '';

  while (n > 0) {
    const remainder = (n - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    n = Math.floor((n - 1) / 26);
  }

  return name;
};

const fetchPriceGuideSheet = async () => {
  try {
    const response = await fetch(PRICE_GUIDE_SHEET_CSV_URL, {
      cache: 'no-store',
    });

    if (!response.ok) {
      console.warn(`Não consegui ler a planilha guia de preços (${response.status})`);
      return { url: PRICE_GUIDE_SHEET_CSV_URL, data: [] };
    }

    const csvText = await response.text();

    const workbook = XLSX.read(csvText, { type: 'string' });
    const firstSheetName = workbook.SheetNames[0];

    if (!firstSheetName) {
      return { url: PRICE_GUIDE_SHEET_CSV_URL, data: [] };
    }

    const sheet = workbook.Sheets[firstSheetName];

    const rawRows = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
    }) as any[][];

    if (rawRows.length < 2) {
      return { url: PRICE_GUIDE_SHEET_CSV_URL, data: [] };
    }

    const headers = (rawRows[0] || []).map((h: any) => String(h || '').trim());

    const data = rawRows.slice(1).map((cols) => {
      const row: any = {};

      headers.forEach((header, index) => {
        const value = cols[index] ?? '';
        const excelColumn = getExcelColumnName(index);

        if (header) row[header] = value;

        // Fallback por letra da coluna, útil quando o cabeçalho vem com quebra de linha ou símbolo.
        row[`__col${excelColumn}`] = value;
      });

      return row;
    });

    return {
      url: PRICE_GUIDE_SHEET_CSV_URL,
      data,
    };
  } catch (error) {
    console.warn('Falha ao ler planilha guia de preços. Mantendo estrutura atual.', error);
    return { url: PRICE_GUIDE_SHEET_CSV_URL, data: [] };
  }
};

// PRICE_LIST histórica: mesma planilha, outra aba. A chave do Excel é
// descrição comercial (I) + mês (C) + ano (B); SELLIN é a coluna J.
const PRICE_LIST_SHEET_CSV_URL =
  'https://docs.google.com/spreadsheets/d/1yInC46qAWka0S69njfFoXzJpYO4c1xVR_z3eEWBhkR4/export?format=csv&gid=384215689';
const PRICE_LIST_CACHE_TTL_MS = 10 * 60 * 1000;

const PRICE_LIST_MONTHS = ['JAN','FEV','MAR','ABR','MAI','JUN','JUL','AGO','SET','OUT','NOV','DEZ'];
const monthNumber = (raw: unknown): number => {
  const key = normalizeHeader(raw).replace(/\./g, '');
  if (/^\d{1,2}$/.test(key)) {
    const n = Number(key); return n >= 1 && n <= 12 ? n : 0;
  }
  const short = key.slice(0, 3);
  return PRICE_LIST_MONTHS.indexOf(short) + 1;
};
const priceListDescriptionKey = (value: unknown) =>
  normalizeHeader(value).replace(/(\d)\s+(GB|TB)\b/g, '$1$2');
const priceListSkuKey = (value: unknown) => normalizeReference(String(value ?? ''));
const historicalKey = (desc: string, period: string) => desc + '|' + period;
const datePeriod = (raw: unknown): string => {
  if (raw == null || raw === '') return '';
  const value = String(raw).trim();
  // Não usar updatedAt, data de cadastro ou movimentação inferida.
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  const br = value.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})(?:$|[T ])/);
  let year = 0, month = 0, day = 0;
  if (iso) { year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]); }
  else if (br) { year = Number(br[3]); month = Number(br[2]); day = Number(br[1]); }
  else return '';
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return '';
  const check = new Date(Date.UTC(year,month-1,day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month-1 || check.getUTCDate() !== day) return '';
  return String(year) + '-' + String(month).padStart(2,'0');
};
const historicalMoney = (raw: unknown): number | null => {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null;
  const value = String(raw ?? '').replace(/R\$/gi, '').replace(/\s/g, '').trim();
  if (!value) return 0; // VLOOKUP de célula vazia no Excel retorna zero.
  if (!/^[\d.,]+$/.test(value)) return null;
  const hasComma = value.includes(',');
  const hasDot = value.includes('.');
  let normalized = value;
  if (hasComma && hasDot) normalized = value.lastIndexOf(',') > value.lastIndexOf('.') ? value.replace(/\./g,'').replace(',','.') : value.replace(/,/g,'');
  else if (hasComma) normalized = value.replace(',','.');
  else if (/^\d{1,3}(?:\.\d{3})+$/.test(value)) normalized = value.replace(/\./g,'');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

type HistoricalPriceList = {
  byModelPeriod: Map<string, number | null>;
  byCanonical: Map<string, Set<string>>;
  byDisplayPeriod: Map<string, Set<string>>;
  bySkuPeriod: Map<string, Set<string>>;
  bySku: Map<string, Set<string>>;
  byDisplay: Map<string, Set<string>>;
};
const addPriceListAlias = (map: Map<string, Set<string>>, key: string, desc: string) => {
  if (!key || !desc) return;
  const found = map.get(key);
  if (found) found.add(desc);
  else map.set(key, new Set([desc]));
};
const singlePriceListAlias = (values?: Set<string>): string =>
  values?.size === 1 ? [...values][0] : '';

const buildHistoricalPriceList = (rows: unknown[][]): HistoricalPriceList => {
  const result: HistoricalPriceList = { byModelPeriod: new Map(), byCanonical:new Map(), byDisplayPeriod:new Map(), bySkuPeriod: new Map(), bySku: new Map(), byDisplay: new Map() };
  const headers = rows[0] || [];
  // B/C/E/H/I/J: valida a estrutura; A pode ser fórmula concatenada.
  if (!String(headers[0] ?? '').trim() || normalizeHeader(headers[1]) !== 'ANO' || normalizeHeader(headers[2]) !== 'MES' ||
      normalizeHeader(headers[4]) !== 'SKU' ||
      !/^DESCRICAO\s*2$/.test(normalizeHeader(headers[8])) ||
      !/^SELL\s*IN$/.test(normalizeHeader(headers[9]))) {
    throw new Error('Cabeçalhos inválidos na aba PRICE_LIST (esperado ANO, MÊS, SKU, DESCRIÇÃO 2 e SELLIN nas colunas B,C,E,I,J).');
  }
  for (const row of rows.slice(1)) {
    const year = Number(row[1]);
    const month = monthNumber(row[2]);
    const sku = priceListSkuKey(row[4]);
    const desc = String(row[8] ?? "").toUpperCase();
    const price = historicalMoney(row[9]);
    if (!Number.isInteger(year) || year < 2000 || year > 2100 || !month || !desc) continue;
    const period = String(year) + '-' + String(month).padStart(2,'0');
    const key = String(row[0] ?? "").toUpperCase();
    if (!key) continue;
    addPriceListAlias(result.byCanonical,priceListDescriptionKey(desc),desc);
    // Uma linha #N/A deve continuar sendo a primeira ocorrência, e levar
    // ao fallback da coluna V, exatamente como IFERROR no Excel.
    // PROCV no Excel usa a PRIMEIRA ocorrência da chave, sem calcular
    // uma média dos preços duplicados por tamanhos/cores.
    if (!result.byModelPeriod.has(key)) result.byModelPeriod.set(key,price);
    addPriceListAlias(result.bySkuPeriod,historicalKey(sku,period),desc);
    addPriceListAlias(result.bySku,sku,desc);
    addPriceListAlias(result.byDisplayPeriod,historicalKey(priceListDescriptionKey(row[7]),period),desc);
    addPriceListAlias(result.byDisplay,priceListDescriptionKey(row[7]),desc);
    addPriceListAlias(result.byDisplay,priceListDescriptionKey(desc),desc);
  }
  if (!result.byModelPeriod.size) throw new Error('A aba PRICE_LIST não contém preços históricos válidos.');
  return result;
};

let historicalPriceListCache: { data: HistoricalPriceList; expires: number } | null = null;
let historicalPriceListInFlight: Promise<HistoricalPriceList> | null = null;
const fetchHistoricalPriceList = async (): Promise<HistoricalPriceList> => {
  if (historicalPriceListCache && historicalPriceListCache.expires > Date.now()) return historicalPriceListCache.data;
  if (historicalPriceListInFlight) return historicalPriceListInFlight;
  historicalPriceListInFlight = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(PRICE_LIST_SHEET_CSV_URL,{cache:'no-store',signal:controller.signal});
      if (!response.ok) throw new Error('Não foi possível ler PRICE_LIST (HTTP ' + response.status + ').');
      const csv = await response.text();
      const book = XLSX.read(csv,{type:'string',raw:true});
      const sheet = book.Sheets[book.SheetNames[0]];
      if (!sheet) throw new Error('A aba PRICE_LIST está vazia ou não está acessível.');
      const values = XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',blankrows:false,raw:true}) as unknown[][];
      const data = buildHistoricalPriceList(values);
      historicalPriceListCache = {data,expires:Date.now()+PRICE_LIST_CACHE_TTL_MS};
      return data;
    } finally { clearTimeout(timeout); historicalPriceListInFlight = null; }
  })();
  return historicalPriceListInFlight;
};

const resolveStockPriceList = (item: any, index: HistoricalPriceList) => {
  // Campo dedicado à DATA ENTRADA usada no comparativo. Não substituir
  // pela data de sincronização nem por uma data de compra não confirmada.
  const period = datePeriod(item.priceListEntryDate ?? item.DATA_ENTRADA ?? item.dataEntrada);
  const fallback = historicalMoney(item.salePrice ?? item.PRECO_VENDA);
  if (!period) return {price: fallback, historical:false, missingDate:true};
  const sku = priceListSkuKey(item.reference ?? item.REFERENCIA ?? item.SKU);
  const rawDesc = String(item.description ?? item.DESCRICAO ?? item['DESCRIÇÃO 2'] ?? '');
  const explicit = String(item.priceListDescription ?? item['DESCRIÇÃO2'] ?? item['DESCRIÇÃO 2'] ?? item.descricao2 ?? '').toUpperCase();
  const rawKey = priceListDescriptionKey(rawDesc);
  const formatted = priceListDescriptionKey(formatModelWithoutColor(rawDesc));
  // Busca o prefixo comercial mais específico da descrição de estoque:
  // "TAB ... 128GB WIFI PRATA" não pode virar simplesmente "128GB".
  const tokens = rawKey.split(' ');
  let canonicalPrefix = '';
  const canonicalFor = (key: string) => {
    const choices = index.byCanonical.get(key);
    return choices?.has(key) ? key : singlePriceListAlias(choices);
  };
  while (tokens.length && !canonicalPrefix) {
    canonicalPrefix = canonicalFor(tokens.join(' '));
    tokens.pop();
  }
  const candidates = [
    explicit,
    canonicalPrefix,
    singlePriceListAlias(index.byDisplayPeriod.get(historicalKey(rawKey,period))),
    sku ? singlePriceListAlias(index.bySkuPeriod.get(historicalKey(sku,period))) : '',
    canonicalFor(formatted),
    singlePriceListAlias(index.byDisplay.get(rawKey)),
    singlePriceListAlias(index.byDisplay.get(formatted)),
    sku ? singlePriceListAlias(index.bySku.get(sku)) : '',
  ].filter(Boolean);
  const desc = candidates[0];
  if (desc) {
    // Igual à coluna AO do Excel: descrição + abreviação do mês + ano.
    // Respeita a chave da coluna A, inclusive períodos que não existem.
    const month = Number(period.slice(5,7));
    const key = desc + PRICE_LIST_MONTHS[month-1] + period.slice(0,4);
    const price = index.byModelPeriod.get(key);
    if (price != null) return {price,historical:true,missingDate:false};
  }
  return {price:fallback,historical:false,missingDate:false};
};

const getStockPriceList = (stock: StockRow | undefined, priceGuide: PriceGuideRow | undefined, precoSamsung: number, index: HistoricalPriceList | null) => {
  // ESTOQUE!AP: IFERROR(PROCV(...); V [PRECO VENDA]).
  // BASE PREENCHIMENTO!E: média sem zeros; Samsung original só se não
  // houver preço aproveitável. Mesmo que TODAS as datas estejam ausentes,
  // os preços de venda válidos do estoque entram na média normalmente.
  if (stock && index && stock.priceListQuantity > 0) {
    return {
      value:stock.priceListTotal/stock.priceListQuantity,
      source:'PRICE_LIST: '+formatNumber(stock.priceListHistoricalQty)+' un. históricas · '+formatNumber(stock.priceListFallbackQty)+' un. preço venda · '+formatNumber(stock.priceListMissingDateQty)+' un. sem data · '+formatNumber(stock.priceListZeroQty)+' un. sem preço positivo',
    };
  }
  return index
    ? {value:precoSamsung,source:'PRICE_LIST sem valores positivos — fallback Samsung original'}
    : {value:priceGuide?.precoSamsungPriceList || precoSamsung,source:priceGuide?.origemPriceList || 'Fallback Samsung original'};
};

const buildPriceGuideMap = (rows: any[]) => {
  const byDesc = new Map<string, PriceGuideRow>();
  const byVariant = new Map<string, PriceGuideRow>();
  const byRef = new Map<string, PriceGuideRow>();
  const allRows: PriceGuideRow[] = [];

  const getCandidate = (row: any, names: string[]) => {
    const keys = Object.keys(row || {});

    for (const name of names) {
      if (row?.[name] !== undefined && row?.[name] !== null && row?.[name] !== '') {
        return row[name];
      }

      const wanted = normalizeHeader(name);
      const foundKey = keys.find((key) => normalizeHeader(key) === wanted);

      if (
        foundKey &&
        row?.[foundKey] !== undefined &&
        row?.[foundKey] !== null &&
        row?.[foundKey] !== ''
      ) {
        return row[foundKey];
      }
    }

    return '';
  };

  rows.forEach((row) => {
    const descricao = String(
      getCandidate(row, [
        'DESCRIÇÃO',
        'DESCRICAO',
        'DESCRIÇÃO 2',
        'DESCRICAO 2',
        'PRODUTO',
        'MODELO',
        'MODEL',
        '__colB',
        '__colA',
      ])
    ).trim();

    const referencia = familyFromReference(
      String(
        getCandidate(row, [
          'REFERENCIA',
          'REFERÊNCIA',
          'REFERENCIA 2',
          'REFERÊNCIA 2',
          'REF',
          'SKU',
          'CÓDIGO',
          'CODIGO',
          'REFERENCE',
          '__colC',
          '__colB',
          '__colA',
        ])
      )
    );

    const precoSamsung = toNumber(
      getCandidate(row, [
        'PREÇO SAMSUNG TABELA ORIGINAL',
        'PREÇO SSG',
        'PRECO SSG',
        'PREÇO SAMSUNG',
        'PRECO SAMSUNG',
        'SSG',
        '__colD',
      ])
    );

    const newGuide = Object.keys(row).some(k=>['PREÇO SAMSUNG (PRICE LIST)','PREÇO SAMSUNG (VARIÁVEL)','% TABELA PIX'].map(normalizeHeader).includes(normalizeHeader(k)));
    const precoSamsungPriceList = toNumber(getCandidate(row, ['PREÇO SAMSUNG (PRICE LIST)', 'PREÇO SAMSUNG (VARIÁVEL)', 'PRICE LIST']));
    const pixRaw = getCandidate(row, ['% TABELA PIX']);
    const percentualPix = typeof pixRaw === 'number' ? (pixRaw > 1 ? pixRaw / 100 : pixRaw) : toNumber(pixRaw) / 100;
    const descontoTelecel = toNumber(
      getCandidate(row, [
        'DESC. TELECEL',
        'DESC.TELECEL',
        'DESC TELECEL',
        'DESCONTO TELECEL',
        'TOTAL DESCONTO TELECEL',
        // Fallback pela estrutura atual da planilha: a coluna de
        // DESC. TELECEL vem logo após PREÇO SSG. O cabeçalho sempre
        // tem prioridade; a letra fica apenas como salvaguarda.
        ...(!newGuide ? ['__colE'] : []),
      ])
    );

    const descontoRebate = toNumber(
      getCandidate(row, [
        'REBATE',
        'DESCONTO REBATE',
        ...(!newGuide ? ['__colF'] : []),
      ])
    );

    const descontoTradeIn = toNumber(
      getCandidate(row, [
        'TRADE IN',
        'DESCONTO TRADE IN',
        ...(!newGuide ? ['__colG'] : []),
      ])
    );

    const descontoBogo = toNumber(
      getCandidate(row, [
        'BOGO',
        'DESCONTO BOGO',
        ...(!newGuide ? ['__colH'] : []),
      ])
    );

    const descontoSip = toNumber(
      getCandidate(row, [
        'SIP',
        'DESCONTO SIP',
        ...(!newGuide ? ['__colI'] : []),
      ])
    );

    const priceRebate = toNumber(
      getCandidate(row, [
        'PRICE REBATE',
        'PREÇO REBATE',
        'PRECO REBATE',
        ...(!newGuide ? ['__colAE'] : []),
      ])
    );

    const priceTradeIn = toNumber(
      getCandidate(row, [
        'PRICE TRADE IN',
        'PREÇO TRADE IN',
        'PRECO TRADE IN',
        ...(!newGuide ? ['__colAF'] : []),
      ])
    );

    const priceBogo = toNumber(
      getCandidate(row, [
        'PRICE BOGO',
        'PREÇO BOGO',
        'PRECO BOGO',
        ...(!newGuide ? ['__colAG'] : []),
      ])
    );

    const priceSip = toNumber(
      getCandidate(row, [
        'PRICE SIP',
        'PREÇO SIP',
        'PRECO SIP',
        ...(!newGuide ? ['__colAH'] : []),
      ])
    );

    const ofertaAtual = toNumber(
      getCandidate(row, [
        'PREÇO FINAL',
        'PRECO FINAL',
        'OFERTA ATUAL',
        'PREÇO ATUAL',
        'PRECO ATUAL',
        ...(!newGuide ? ['__colJ'] : []),
      ])
    );

    const payload: PriceGuideRow = {
      descricao,
      referencia,
      precoSamsung,
      precoSamsungPriceList: precoSamsungPriceList || precoSamsung,
      origemPriceList: precoSamsungPriceList > 0 ? "Guia de preços" : "Fallback Samsung original",
      percentualPix,
      descontoTelecel,
      descontoRebate,
      descontoTradeIn,
      descontoBogo,
      descontoSip,
      priceRebate,
      priceTradeIn,
      priceBogo,
      priceSip,
      ofertaAtual,
    };

    if (descricao || referencia) allRows.push(payload);
    if (descricao) byDesc.set(normalizeDesc(descricao), payload);
    const variantKey = productVariantKey(referencia, descricao);
    if (variantKey) byVariant.set(variantKey, payload);
    if (referencia) byRef.set(referencia, payload);
  });

  return { byDesc, byVariant, byRef, rows: allRows };
};

const extractTitleFromLines = (lines: string[]) => {
  const idx = lines.findIndex((line) => normalizeLine(line).toLowerCase().startsWith('título da campanha'));
  if (idx < 0) return '';

  const collected: string[] = [];
  const currentLine = normalizeLine(lines[idx]);
  const titleStart = normalizeLine(currentLine.replace(/^Título da campanha\s*:?\s*/i, ''));
  if (titleStart) collected.push(titleStart);

  for (let i = idx + 1; i < lines.length; i++) {
    const line = normalizeLine(lines[i]);
    if (!line) continue;
    if (/^(Produto|Modelo|Period|Período|Verba unit\.|Quantidade|\*?Verba Max\.|Início|Término)$/i.test(line)) break;
    if (/^(SMART\s*PHONE|WEARABLE|TABLET|COMPUTER|ACCESSOR(?:Y|IES)|HA\s*:\s*HTS|CTV\s*:\s*COLOR TV)\b/i.test(line)) break;
    collected.push(line);
  }

  return normalizeLine(collected.join(' '));
};

const extractPdfContent = async (file: File) => {
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const lines: string[] = [];
  const allTextParts: string[] = [];
  const pagesToRead = pdf.numPages;

  for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();
    const rowsMap = new Map<number, any[]>();

    (textContent.items as any[]).forEach((item: any) => {
      const str = normalizeLine(item.str || '');
      if (!str) return;
      allTextParts.push(str);
      const y = Math.round((item.transform?.[5] || 0) / 2) * 2;
      if (!rowsMap.has(y)) rowsMap.set(y, []);
      rowsMap.get(y)?.push(item);
    });

    const sortedY = Array.from(rowsMap.keys()).sort((a, b) => b - a);
    sortedY.forEach((y) => {
      const rowItems = rowsMap.get(y) || [];
      rowItems.sort((a: any, b: any) => (a.transform?.[4] || 0) - (b.transform?.[4] || 0));
      const rowText = normalizeLine(rowItems.map((item: any) => item.str || '').join(' '));
      if (rowText) lines.push(rowText);
    });
  }

  return {
    lines,
    fullText: normalizeLine(allTextParts.join(' ')),
  };
};

const parseItemsFromText = (fullText: string) => {
  const items: Array<{
    modelo: string;
    produtoCarta: DiscountProductType;
    inicio: string;
    termino: string;
    verbaUnitaria: number;
    quantidade: number;
    verbaTotal: number;
  }> = [];

  const normalized = normalizeLine(fullText)
    .replace(/BSM\s*-\s*/gi, 'BSM-')
    .replace(/\bBSM\s+(?=[A-Z]\d{3})/gi, 'BSM-')
    .replace(/\b(NP[A-Z0-9]+-)\s+(?=[A-Z0-9])/gi, '$1');

  // O prefixo de categoria é preservado quando consta na carta.
  // O sufixo do BSM é opcional: R530/R630/R640 são nomenclaturas válidas.
  // Mantém suporte às cartas antigas sem a categoria junto ao SKU.
  const pattern = /(?:^|\s)(?:(SMART\s*PHONE|WEARABLE|TABLET|COMPUTER|ACCESSOR(?:Y|IES)|HA\s*:\s*HTS|CTV\s*:\s*COLOR TV)\s+)?((?:BSM-)?[A-Z]\d{3}[A-Z0-9\/-]*|NP[A-Z0-9]+-[A-Z0-9]+)\s+(\d{2}\.\d{2}\.\d{4})\s+(\d{2}\.\d{2}\.\d{4})\s+([\d.,]+)\s+(\d+)\s+([\d.,]+)/gi;

  for (const match of normalized.matchAll(pattern)) {
    const modeloBruto = match[2].toUpperCase();
    const notebook = /^NP[A-Z0-9]+-[A-Z0-9]+$/.test(modeloBruto);
    const modelo = notebook ? modeloBruto : normalizeBasicModel(modeloBruto);
    if (!modelo) continue;

    const item = {
      modelo,
      produtoCarta: notebook ? 'COMPUTER' as const : resolveDiscountProductType(match[1] || '', ''),
      inicio: match[3],
      termino: match[4],
      verbaUnitaria: parseMoneyBR(match[5]),
      quantidade: Number(match[6]) || 0,
      verbaTotal: parseMoneyBR(match[7]),
    };

    const existing = items.find((r) => r.modelo === modelo && r.inicio === item.inicio && r.termino === item.termino);
    if (existing) {
      if (existing.verbaUnitaria !== item.verbaUnitaria || existing.quantidade !== item.quantidade ||
          existing.verbaTotal !== item.verbaTotal ||
          (existing.produtoCarta !== 'UNKNOWN' && item.produtoCarta !== 'UNKNOWN' && existing.produtoCarta !== item.produtoCarta)) {
        throw new Error('Linhas conflitantes na carta para ' + modelo + '. Confira a versão do PDF.');
      }
      if (existing.produtoCarta === 'UNKNOWN') existing.produtoCarta = item.produtoCarta;
      continue;
    }

    items.push(item);
  }

  return items;
};

const parseCampaignFromPdf = async (file: File): Promise<PdfItem[]> => {
  const parsed = await extractPdfContent(file);
  const { lines, fullText } = parsed;

  const refCampanha =
    fullText.match(/N[ºo°]\s*Referência do Programa\s*:?\s*([A-Z0-9]+)/i)?.[1] || '';

  const campanha = extractTitleFromLines(lines);
  const tipoCampanha = normalizeLine(lines[0] || 'CAMPANHA');

  const rawItems = parseItemsFromText(fullText);
  if (!rawItems.length) throw new Error('Nenhuma linha de campanha identificada em ' + file.name + '. Confira o PDF.');

  // Quando a carta traz um único total declarado, concilia os centavos
  // antes de montar o comparativo. Assim uma leitura parcial não passa
  // silenciosamente como uma carta válida.
  const printedTotals = new Set(
    Array.from(fullText.matchAll(/\bVerba\s+Max\.?\s+Total\s*(?:\(R\$\))?\s*:?\s*(?:R\$\s*)?([\d.]+,\d{2})(?![\d.,])/gi),
      (match) => Math.round(parseMoneyBR(match[1]) * 100))
  );
  if (printedTotals.size === 1) {
    const declared = [...printedTotals][0];
    const extracted = rawItems.reduce((sum, item) => sum + Math.round(item.verbaTotal * 100), 0);
    if (extracted !== declared) {
      throw new Error('Leitura incompleta em ' + file.name + ': total da carta ' +
        formatMoney(declared / 100) + ', total lido ' + formatMoney(extracted / 100) + '. Confira o PDF.');
    }
  }
  return rawItems.map((item) => ({
    arquivo: file.name,
    refCampanha,
    campanha,
    tipoCampanha,
    produtoCarta: item.produtoCarta,
    inicio: item.inicio,
    termino: item.termino,
    modeloPdf: item.modelo,
    quantidadeCarta: item.quantidade,
    verbaUnitaria: item.verbaUnitaria,
    verbaTotal: item.verbaTotal,
  }));
};


const buildTraducaoMap = (rows: any[]) => {
  const map = new Map<string, TraducaoMkt>();

  rows.forEach((row) => {
    const basicModel = normalizeBasicModel(row.basicModel || row.basic_model || row['Basic Model'] || '');
    if (!basicModel) return;

    map.set(basicModel, {
      basicModel,
      marketingName: String(row.marketingName || row.marketing_name || row['Marketing Name'] || '').trim(),
      descricao2: String(row.descricao2 || row['DESCRIÇÃO 2'] || row['DESCRICAO 2'] || '').trim(),
      referencia2: normalizeReference(row.referencia2 || row['REFERENCIA 2'] || row['REFERÊNCIA 2'] || ''),
    });
  });

  return map;
};

// Reaproveita o cadastro comercial já carregado no comparativo, para
// que um SKU com nome abreviado no estoque use a DESCRIÇÃO 2 correta.
const buildPriceListNames = (translations: Iterable<TraducaoMkt>, guide: PriceGuideRow[]) => {
  const strict = new Map<string,Set<string>>();
  const variants = new Map<string,Set<string>>();
  const add = (reference: string, description: string) => {
    const canonical = String(description || '').trim().toUpperCase();
    if (!reference || !canonical) return;
    addPriceListAlias(strict,productStrictVariantKey(reference,canonical),canonical);
    addPriceListAlias(variants,productVariantKey(reference,canonical),canonical);
  };
  for (const row of translations) add(row.referencia2,row.descricao2);
  // O guia serve de complemento, não sobrescreve a tradução comercial.
  const translatedKeys = new Set(variants.keys());
  for (const row of guide) {
    const key = productVariantKey(row.referencia,row.descricao);
    if (!translatedKeys.has(key)) add(row.referencia,row.descricao);
  }
  return (item: any) => {
    const reference = item.reference || item.REFERENCIA || item.referencia2 || '';
    const desc = item.description || item.DESCRICAO || '';
    return singlePriceListAlias(strict.get(productStrictVariantKey(reference,desc))) ||
      singlePriceListAlias(variants.get(productVariantKey(reference,desc)));
  };
};

const buildStockMap = (records: any[], historicalPriceList: HistoricalPriceList | null = null, resolveName?: (item:any)=>string) => {
  const grouped = new Map<string, StockRow>();

  records.forEach((item) => {
    const stockType = String(
      item.stockType || item.TIPO_ESTOQUE || 'ESTOQUE'
    ).trim().toUpperCase();

    // AMOSTRA e DOA são acompanhados em telas próprias e não entram
    // na quantidade nem no custo operacional do comparativo.
    if (stockType !== 'ESTOQUE') return;

    const descricao = String(item.description || item.DESCRICAO || item['DESCRIÇÃO 2'] || '').trim();
    const productType = String(
      item.category ||
      item.CATEGORIA ||
      item.categoria ||
      item.productType ||
      item.TIPO_PRODUTO ||
      ''
    ).trim();
    const reference = normalizeReference(item.reference || item.REFERENCIA || item.REFERENCIA2 || item.referencia2 || '');
    const reference2 = familyFromReference(reference || item.referencia2 || item.REFERENCIA2 || '');
    const variantKey = productVariantKey(reference2, descricao);
    if (!variantKey) return;

    const quantity = toNumber(item.quantity || item.QUANTIDADE || item.SALDO);
    const avgCost =
      toNumber(
        item.costConsidered ??
        item.CUSTO_CONSIDERADO ??
        item.acquisitionCost ??
        item.CUSTO_SERIAL_ENTRADA
      ) ||
      toNumber(item.averageCost || item.CUSTO_MEDIO || item['CUSTO MÉDIO ESTOQUE'] || item['CUSTO NOVO PREÇO']) ||
      toNumber(item.costPrice || item.PRECO_CUSTO || item['CUSTO COMPRA CORRETO']);
    const store = String(item.storeName || item.NOME_FANTASIA || '').trim();
    const status = String(item.status || item.STATUS || item.Coluna3 || '').trim();

    if (!grouped.has(variantKey)) {
      grouped.set(variantKey, {
        referencia2: reference2,
        descricao,
        productType,
        quantidade: 0,
        custoMedio: 0,
        custoTotal: 0,
        priceListTotal: 0,
        priceListQuantity: 0,
        priceListHistoricalQty: 0,
        priceListMissingDateQty: 0,
        priceListMissingSerialDateQty: 0,
        priceListFallbackQty: 0,
        priceListZeroQty: 0,
        lojas: [],
        status,
      });
    }

    const current = grouped.get(variantKey)!;
    current.quantidade += quantity;
    current.custoTotal += avgCost * quantity;
    if (historicalPriceList && quantity > 0) {
      const canonical = item.priceListDescription ?? item['DESCRIÇÃO2'] ?? item['DESCRIÇÃO 2'] ?? item.descricao2 ?? resolveName?.(item);
      const matched = resolveStockPriceList(canonical ? {...item,priceListDescription:canonical} : item,historicalPriceList);
      if (matched.missingDate) {
        current.priceListMissingDateQty += quantity;
        if (String(item.serial ?? item.SERIAL ?? '').trim()) current.priceListMissingSerialDateQty += quantity;
      }
      if (matched.price != null && matched.price > 0) {
        current.priceListTotal += matched.price * quantity;
        current.priceListQuantity += quantity;
        if (matched.historical) current.priceListHistoricalQty += quantity;
        else current.priceListFallbackQty += quantity;
      } else {
        current.priceListZeroQty += quantity;
      }
    }
    if (store && !current.lojas.includes(store)) current.lojas.push(store);
    if (!current.descricao && descricao) current.descricao = descricao;
    if (!current.productType && productType) current.productType = productType;
    if (!current.status && status) current.status = status;
  });

  grouped.forEach((row) => {
    row.custoMedio = row.quantidade > 0 ? row.custoTotal / row.quantidade : 0;
  });

  return grouped;
};

const buildSalesMap = (rows: any[]) => {
  const byDesc = new Map<string, SaleAgg>();
  const byVariant = new Map<string, SaleAgg>();
  const byFamily = new Map<string, SaleAgg>();

  rows.forEach((row) => {
    const desc = normalizeDesc(row.DESCRICAO || row.descricao || row['DESCRIÇÃO 2'] || '');
    const familia = familyFromReference(String(row.FAMILIA || row.familia || row.REFERENCIA || row.referencia || ''));
    const variantKey = productVariantKey(familia, desc);
    const qtd = toNumber(row.QUANTIDADE ?? row.quantidade ?? 0);

    if (desc) {
      byDesc.set(desc, { quantidade: (byDesc.get(desc)?.quantidade || 0) + qtd });
    }
    if (variantKey) {
      byVariant.set(variantKey, {
        quantidade: (byVariant.get(variantKey)?.quantidade || 0) + qtd,
      });
    }
    if (familia) {
      byFamily.set(familia, { quantidade: (byFamily.get(familia)?.quantidade || 0) + qtd });
    }
  });

  return { byDesc, byVariant, byFamily };
};

const buildPriceMap = (rows: any[]) => {
  const byDesc = new Map<string, PriceRow>();
  const byVariant = new Map<string, PriceRow>();
  const byRef = new Map<string, PriceRow>();

  const getCandidate = (row: any, names: string[]) => {
    for (const n of names) {
      if (row?.[n] !== undefined && row?.[n] !== null && row?.[n] !== '') return row[n];
    }
    return '';
  };

  rows.forEach((row) => {
    const descricao = String(
      getCandidate(row, ['DESCRIÇÃO', 'descricao', 'description', 'model', 'modelo'])
    ).trim();

    const referencia = familyFromReference(
      String(getCandidate(row, ['REFERENCIA', 'referencia', 'reference', 'sku', 'SKU']))
    );

    const precoSamsung = toNumber(getCandidate(row, ['PREÇO SAMSUNG', 'precoSamsung', 'preco_samsung', 'samsungPrice']));
    const precoTelecel = toNumber(getCandidate(row, ['PREÇO TELECEL', 'precoTelecel', 'preco_telecel', 'price', 'currentPrice']));
    const ofertaAtual = toNumber(getCandidate(row, ['PREÇO FINAL', 'precoFinal', 'preco_final', 'offerPrice', 'ofertaAtual']));

    const payload: PriceRow = {
      descricao,
      referencia,
      precoSamsung,
      precoTelecel,
      ofertaAtual,
    };

    if (descricao) byDesc.set(normalizeDesc(descricao), payload);
    const variantKey = productVariantKey(referencia, descricao);
    if (variantKey) byVariant.set(variantKey, payload);
    if (referencia) byRef.set(referencia, payload);
  });

  return { byDesc, byVariant, byRef };
};

type DiscountProductType =
  | 'COMPUTER'
  | 'SMART PHONE'
  | 'WEARABLE'
  | 'TABLET'
  | 'ACCESSORY'
  | 'HA : HTS'
  | 'CTV : COLOR TV'
  | 'UNKNOWN';

const DISCOUNT_FORMULA_FACTORS: Partial<Record<DiscountProductType, number>> = {
  'SMART PHONE': 44.47,
  WEARABLE: 39.22,
  TABLET: 51.9,
  ACCESSORY: 51.9,
  'HA : HTS': 51.9,
  'CTV : COLOR TV': 51.9,
};

const normalizeProductTypeText = (...values: any[]) =>
  values
    .map((value) => String(value || ''))
    .join(' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const resolveDiscountProductType = (
  rawProductType: string,
  description: string
): DiscountProductType => {
  const category = normalizeProductTypeText(rawProductType);
  const product = normalizeProductTypeText(description);

  if (
    /\b(COMPUTER|COMPUTADOR|NOTEBOOK|INFORMATICA)\b/.test(category) ||
    /\b(GALAXY BOOK|NOTEBOOK|LAPTOP)\b/.test(product)
  ) return 'COMPUTER';

  if (/\b(SMART PHONE|SMARTPHONE|CELULAR|TELEFONE)\b/.test(category)) {
    return 'SMART PHONE';
  }

  if (
    /\b(WEARABLE|VESTIVEL|RELOGIO)\b/.test(category) ||
    /\b(WATCH|GALAXY FIT|GALAXY RING)\b/.test(product)
  ) return 'WEARABLE';

  if (/\bTABLET\b/.test(category) || /\bGALAXY TAB\b/.test(product)) {
    return 'TABLET';
  }

  if (
    /\b(ACCESSORY|ACCESSORIES|ACESSORIO|ACESSORIOS)\b/.test(category) ||
    /\b(BUDS|CARREGADOR|CAPA|COVER|ADAPTADOR|CABO)\b/.test(product)
  ) return 'ACCESSORY';

  if (/\b(HTS|HOME APPLIANCE|ELETRODOMESTICO)\b/.test(category)) {
    return 'HA : HTS';
  }

  if (
    /\b(CTV|COLOR TV|TELEVISAO|TELEVISORES)\b/.test(category) ||
    /\b(TV|TELEVISAO)\b/.test(product)
  ) return 'CTV : COLOR TV';

  // Os aparelhos Galaxy que não foram classificados como Tablet, Wearable,
  // acessório ou computador são smartphones.
  if (/\bGALAXY\b/.test(product)) return 'SMART PHONE';

  return 'UNKNOWN';
};

const getDiscountFormulaFactor = (productType: DiscountProductType) =>
  DISCOUNT_FORMULA_FACTORS[productType] || 0;

const MIN_COLUMN_WIDTH = 54;
const MAX_COLUMN_WIDTH = 640;

const DEFAULT_COLUMN_WIDTHS: Record<string, number> = {
  descricao: 265, categoria: 120, referencia: 105, precoSamsungPriceList: 132, percentualPix: 85, precoRebateSamsung: 118, margemEstoqueVariavel: 112, margemCustoPriceList: 120, custoTotalEstoque: 128, tipoPromocao: 200, totalTarget: 105, totalPrice: 125, sugestaoSsg: 125, onlineMaisBarato: 120,
  precoSamsung: 110,
  precoTelecel: 110,
  totalDescontoTelecel: 122,
  descontoRebate: 116,
  descontoTradeIn: 122,
  descontoBogo: 116,
  descontoSip: 116,
  descontoGeral: 126,
  descontoCollapsed: 58,
  totalDesconto: 120,
  precoPromocional: 118,
  qtdEstoque: 66,
  custoMedioEstoque: 120,
  margemEstoque: 84,
  novoCustoMedio: 130,
  margemPrice: 88,
  qtdVendida: 70,
  priceRebate: 116,
  priceTradeIn: 122,
  priceBogo: 116,
  priceSip: 116,
  priceCollapsed: 52,
  ofertaAtual: 110,
  status: 78,
  ofertaCollapsed: 52,
  differenceCheapest: 136,
};

const clampColumnWidth = (value: number) =>
  Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(value || MIN_COLUMN_WIDTH)));

const DISCOUNT_COLUMN_OPTIONS: Array<{ key: EditableDiscountField; label: string }> = [
  { key: 'totalDescontoTelecel', label: 'Desc. Telecel' },
  { key: 'descontoRebate', label: 'Desc. Rebate' },
  { key: 'descontoTradeIn', label: 'Desc. Trade In' },
  { key: 'descontoBogo', label: 'Desc. Bogo' },
  { key: 'descontoSip', label: 'Desc. SIP' },
  { key: 'descontoGeral', label: 'Descontos Gerais' },
];

// Paleta extraída da aba COMPARATIVO do NOVO COMPARATIVO.xlsb (cabeçalho e células).
type ComparativoColumnColors = { header: string; body?: string; headerText?: string; bodyText?: string };
const COMPARATIVO_COLUMN_COLORS: Record<string, ComparativoColumnColors> = {
  descricao: { header: '#D9D9D9' },
  categoria: { header: '#D9D9D9', bodyText: '#C00000' },
  referencia: { header: '#D9D9D9' },
  precoSamsung: { header: '#D9D9D9' },
  precoSamsungPriceList: { header: '#4F81BD', headerText: '#FFFFFF' },
  percentualPix: { header: '#FDE9D9', body: '#FDE9D9', headerText: '#C0504D' },
  precoTelecel: { header: '#CCFFCC', body: '#CCFFCC' },
  totalDescontoTelecel: { header: '#CCFFCC', body: '#CCFFCC', bodyText: '#C00000' },
  precoRebateSamsung: { header: '#D9D9D9' },
  descontoRebate: { header: '#99CCFF', body: '#99CCFF' },
  descontoTradeIn: { header: '#99CCFF', body: '#99CCFF' },
  descontoBogo: { header: '#99CCFF', body: '#99CCFF' },
  descontoSip: { header: '#99CCFF', body: '#99CCFF' },
  descontoGeral: { header: '#99CCFF', body: '#99CCFF' },
  totalDesconto: { header: '#FFFFCC', body: '#FFFFCC', bodyText: '#C00000' },
  precoPromocional: { header: '#FFFFCC', body: '#FFFFCC', bodyText: '#C00000' },
  tipoPromocao: { header: '#99CCFF', body: '#FFCC00' },
  margemEstoqueVariavel: { header: '#4F81BD', headerText: '#FFFFFF' },
  novoCustoMedio: { header: '#FFFF99' },
  margemPrice: { header: '#FFFF99' },
  margemCustoPriceList: { header: '#4F81BD', headerText: '#FFFFFF' },
  targetRebate: { header: '#FBD4B4' },
  disponivelRebate: { header: '#FBD4B4', headerText: '#C00000' },
  targetTradeIn: { header: '#B6DDE8' },
  disponivelTradeIn: { header: '#B6DDE8', headerText: '#C00000' },
  targetBogo: { header: '#CCC0D9' },
  disponivelBogo: { header: '#CCC0D9' },
  targetSip: { header: '#FFCC00' },
  disponivelSip: { header: '#FFCC00' },
  totalTarget: { header: '#FFCC00' },
  qtdVendida: { header: '#003366', headerText: '#FFFFFF', bodyText: '#0000FF' },
  priceRebate: { header: '#EBF1DE' },
  priceTradeIn: { header: '#EBF1DE' },
  priceBogo: { header: '#EBF1DE' },
  priceSip: { header: '#EBF1DE' },
  totalPrice: { header: '#EBF1DE' },
  ofertaAtual: { header: '#92D050' },
  status: { header: '#D9D9D9', bodyText: '#0000FF' },
  sugestaoSsg: { header: '#92D050' },
  onlineMaisBarato: { header: '#F79646' },
  differenceCheapest: { header: '#F79646' },
};
const COMPARATIVO_GROUP_COLORS: Record<string, string> = {
  Produto: '#D9D9D9', Preços: '#D9D9D9', Descontos: '#99CCFF',
  Promoção: '#FFFFCC', 'Estoque e margens': '#D9D9D9', Targets: '#FBD4B4',
  Investimentos: '#EBF1DE', Oferta: '#92D050', Mercado: '#F79646',
};
const getComparativoColumnColors = (key: string): ComparativoColumnColors =>
  COMPARATIVO_COLUMN_COLORS[key] || { header: '#D9D9D9' };

const floorMoneyToTen = (value: number) => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor((value + Number.EPSILON) / 10) * 10;
};

const calculateDiscountFromPrice = (priceValue: number, formulaFactor: number) => {
  const price = Number(priceValue || 0);
  const factor = Number(formulaFactor || 0);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(factor) || factor <= 0) return 0;

  // Fórmula oficial por tipo de produto:
  // (Price / fator da categoria) * 100.
  // O resultado é sempre arredondado para baixo na dezena:
  // 148,12 -> 140 | 199,99 -> 190.
  return floorMoneyToTen((price / factor) * 100);
};

const recalculateRow = (row: LinhaTabela): LinhaTabela => calcularComparativo(row);

type CampaignInvestmentType = 'REBATE' | 'TRADE IN' | 'BOGO' | 'SIP';

const resolveCampaignProductType = (
  item: PdfItem | undefined,
  rawProductType: string,
  description: string
): DiscountProductType => {
  // A categoria da carta é a fonte oficial para o fator (Buds = WEARABLE
  // nas cartas WRB auditadas), não a categoria comercial do estoque.
  if (item?.produtoCarta && item.produtoCarta !== 'UNKNOWN') return item.produtoCarta;
  return resolveDiscountProductType(rawProductType, description);
};

const getCampaignInvestmentType = (
  item: PdfItem,
  productType: DiscountProductType = item.produtoCarta || 'UNKNOWN'
): CampaignInvestmentType | null => {
  if (productType === 'COMPUTER') return null; // mantém notebooks fora das ofertas operacionais
  const detect = (value: string): CampaignInvestmentType | null => {
    const text = normalizeDesc(value).replace(/[_-]+/g, ' ');
    if (/\bSIP\b/i.test(text)) return 'SIP';
    if (/\b(BUNDLE|BOGO|MULTI\s*BUY|MULTIBUY)\b/i.test(text)) return 'BOGO';
    if (/\b(TRADE\s*IN|TRADEIN)\b/i.test(text)) return 'TRADE IN';
    if (/\bVOUCHER\b/i.test(text)) {
      // Regra comercial do comparativo de referência: VOUCHER de TABLET
      // entra como REBATE (J/AI); os demais preservam TRADE IN (K/AJ).
      return productType === 'TABLET' ? 'REBATE' : 'TRADE IN';
    }
    if (/\b(REBATE|SELL\s*OUT|SELLOUT)\b/i.test(text)) return 'REBATE';
    return null;
  };
  // Usa o título / cabeçalho da própria carta, sem misturar o texto
  // jurídico de apuração nem alocar a mesma verba em dois tipos.
  return detect(item.campanha) || detect(item.tipoCampanha) || detect(item.arquivo);
};

const getCampaignKind = (item: PdfItem): ComparativoKind | null => {
  const type = getCampaignInvestmentType(item);
  if (type === 'REBATE' || type === 'TRADE IN') return 'REBATE_TRADEIN';
  if (type === 'BOGO' || type === 'SIP') return type;
  return null;
};

const getCampaignPriceFields = (
  item: PdfItem,
  productType?: DiscountProductType
) => {
  const type = getCampaignInvestmentType(item, productType);
  const value = toNumber(item.verbaUnitaria);
  return {
    priceRebate: type === 'REBATE' ? value : 0,
    priceTradeIn: type === 'TRADE IN' ? value : 0,
    priceBogo: type === 'BOGO' ? value : 0,
    priceSip: type === 'SIP' ? value : 0,
  };
};

const getCampaignDiscountFields = (
  item: PdfItem,
  productType: DiscountProductType
) => {
  const prices = getCampaignPriceFields(item, productType);
  const factor = getDiscountFormulaFactor(productType);
  return {
    descontoRebate: calculateDiscountFromPrice(prices.priceRebate, factor),
    descontoTradeIn: calculateDiscountFromPrice(prices.priceTradeIn, factor),
    descontoBogo: calculateDiscountFromPrice(prices.priceBogo, factor),
    descontoSip: calculateDiscountFromPrice(prices.priceSip, factor),
  };
};

const deduplicateCampaignItems = (items: PdfItem[]) => {
  const unique = new Map<string, PdfItem>();
  for (const item of items) {
    const key = [item.refCampanha || item.arquivo, item.modeloPdf, item.inicio, item.termino].join('|');
    const previous = unique.get(key);
    if (previous) {
      if (previous.verbaUnitaria !== item.verbaUnitaria || previous.quantidadeCarta !== item.quantidadeCarta ||
          previous.verbaTotal !== item.verbaTotal || getCampaignInvestmentType(previous) !== getCampaignInvestmentType(item) ||
          (previous.produtoCarta !== 'UNKNOWN' && item.produtoCarta !== 'UNKNOWN' && previous.produtoCarta !== item.produtoCarta)) {
        throw new Error('Cartas conflitantes: ' + (item.refCampanha || item.arquivo) + ' — ' + item.modeloPdf + '. Importe somente a versão válida da campanha.');
      }
      if (previous.produtoCarta === 'UNKNOWN' && item.produtoCarta !== 'UNKNOWN') unique.set(key,item);
      continue;
    }
    unique.set(key,item);
  }
  return [...unique.values()];
};

const getComparativoKindLabel = (kind: ComparativoKind) => {
  if (kind === 'TODAS') return 'Todas as campanhas';
  if (kind === 'REBATE_TRADEIN') return 'Rebate e Trade In';
  if (kind === 'BOGO') return 'Bogo';
  return 'SIP';
};

const getMergeKey = (row: LinhaTabela) => {
  // A referência identifica o aparelho e a descrição completa separa
  // memória e conectividade (4G/5G/LTE/Wi-Fi). Isso impede que uma descrição
  // genérica faça variantes diferentes compartilharem preço, custo ou estoque.
  const byVariant = productStrictVariantKey(
    row.referencia,
    row.descricao,
    row.basicModel,
    row.modeloPdf
  );
  if (byVariant) return byVariant;

  const byDescription = normalizeDesc(row.descricao || '');
  if (byDescription) return byDescription;

  const byBasicModel = normalizeBasicModel(row.basicModel || row.modeloPdf || '');
  if (byBasicModel) return byBasicModel;

  return normalizeReference(row.referencia || '');
};

const mergeDuplicateRowsByModel = (inputRows: LinhaTabela[]) => {
  const map = new Map<string, LinhaTabela>();

  inputRows.forEach((row) => {
    const key = getMergeKey(row);
    if (!key) return;

    const current = map.get(key);
    if (!current) {
      map.set(key, recalculateRow({ ...row, rowKey: `modelo-${key}` }));
      return;
    }

    const merged: LinhaTabela = {
      ...current,
      hasOferta: current.hasOferta || row.hasOferta,
      isSelected: current.isSelected && row.isSelected,
      comparativoKind: current.comparativoKind || row.comparativoKind,
      origemDados: [current.origemDados, row.origemDados].find((source) => source?.startsWith('Categoria da carta sem fator')) || current.origemDados || row.origemDados,
      // Mantém uma única linha por aparelho, sem somar estoque/venda repetida.
      // Se alguma fonte vier zerada em uma linha e preenchida em outra, aproveita o valor preenchido.
      precoSamsung: current.precoSamsung || row.precoSamsung,
      ...Object.fromEntries(targetKeys.map(k => [k, k.startsWith("disponivel") ? (current[k] == null || row[k] == null ? null : current[k]! + row[k]!) : (current[k] || 0) + (row[k] || 0)])),
      precoTelecel: current.precoTelecel || row.precoTelecel,
      totalDescontoTelecel: current.totalDescontoTelecel || row.totalDescontoTelecel,
      descontoRebate: current.descontoRebate + row.descontoRebate,
      descontoTradeIn: current.descontoTradeIn + row.descontoTradeIn,
      descontoBogo: current.descontoBogo + row.descontoBogo,
      descontoSip: current.descontoSip + row.descontoSip,
      descontoGeral: current.descontoGeral || row.descontoGeral,
      priceListDateReview: current.priceListDateReview ?? row.priceListDateReview,
      qtdEstoque: current.qtdEstoque || row.qtdEstoque,
      custoTotalEstoque: current.custoTotalEstoque || row.custoTotalEstoque,
      custoMedioEstoque: current.custoMedioEstoque || row.custoMedioEstoque,
      qtdVendida: Math.max(current.qtdVendida || 0, row.qtdVendida || 0),
      priceRebate: current.priceRebate + row.priceRebate,
      priceTradeIn: current.priceTradeIn + row.priceTradeIn,
      priceBogo: current.priceBogo + row.priceBogo,
      priceSip: current.priceSip + row.priceSip,
      verbaUnitaria: current.verbaUnitaria || row.verbaUnitaria,
      verbaTotal: current.verbaTotal || row.verbaTotal,
      ofertaAtual: current.ofertaAtual || row.ofertaAtual,
      status: current.status || row.status,
    };

    map.set(key, recalculateRow(merged));
  });

  return Array.from(map.values());
};

export default function ComparativosModule({ currentUser }: { currentUser?: any }) {
  const [showOnlinePricesModal, setShowOnlinePricesModal] = useState(false);
  const [rows, setRows] = useState<LinhaTabela[]>([]);
  const [onlineMarketComparison, setOnlineMarketComparison] = useState<
    Record<string, OnlineMarketComparison>
  >({});
  // AJUSTE FLUXO: só confirma a captura após a consulta Online terminar.
  const [onlineSnapshotReady, setOnlineSnapshotReady] = useState(false);
  const handleOnlineMarketComparisonChange = useCallback(
    (comparisons: Record<string, OnlineMarketComparison>) => {
      setOnlineMarketComparison(comparisons);
      setOnlineSnapshotReady(true);
    },
    []
  );
  const [errorMsg, setErrorMsg] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(false);
  const [isFileDragActive, setIsFileDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Mantém a visibilidade inicial do comparativo anterior, agora por coluna.
  const [hiddenColumns, setHiddenColumns] = useState<string[]>(() => [
    ...targetKeys, 'priceRebate', 'priceTradeIn', 'priceBogo', 'priceSip',
    'ofertaAtual', 'status', 'sugestaoSsg',
  ]);
  const [sortBy, setSortBy] = useState<{key:string;dir:number}|null>(null);
  const [showIgnoredRows, setShowIgnoredRows] = useState(false);
  const [draggedRowKey, setDraggedRowKey] = useState<string | null>(null);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>(() => DEFAULT_COLUMN_WIDTHS);
  const [tableViewportHeight, setTableViewportHeight] = useState(() => {
    if (typeof window === 'undefined') return 460;

    try {
      const saved = Number(window.localStorage.getItem('telefluxo_comparativo_table_height'));
      if (Number.isFinite(saved) && saved >= 220) return saved;
    } catch {
      // mantém o tamanho padrão quando o navegador bloquear localStorage
    }

    return Math.max(320, Math.min(520, Math.round(window.innerHeight * 0.48)));
  });

  const getColumnWidth = (columnKey: string) =>
    clampColumnWidth(columnWidths[columnKey] || DEFAULT_COLUMN_WIDTHS[columnKey] || 96);

  const getColumnStyle = (columnKey: string): React.CSSProperties => {
    const width = getColumnWidth(columnKey);
    return {
      width,
      minWidth: width,
      maxWidth: width,
    };
  };

  const startColumnResize = (columnKey: string, event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();

    const startX = event.clientX;
    const startWidth = getColumnWidth(columnKey);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const nextWidth = clampColumnWidth(startWidth + moveEvent.clientX - startX);
      setColumnWidths((current) => ({
        ...current,
        [columnKey]: nextWidth,
      }));
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };


  const startTableHeightResize = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();

    const startY = event.clientY;
    const startHeight = tableViewportHeight;

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const maxHeight = Math.max(360, window.innerHeight - 180);
      const nextHeight = Math.min(
        maxHeight,
        Math.max(220, startHeight + moveEvent.clientY - startY)
      );

      setTableViewportHeight(nextHeight);

      try {
        window.localStorage.setItem(
          'telefluxo_comparativo_table_height',
          String(Math.round(nextHeight))
        );
      } catch {
        // mantém o redimensionamento apenas nesta sessão quando necessário
      }
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const moveRowBefore = (sourceRowKey: string, targetRowKey: string) => {
    if (!sourceRowKey || !targetRowKey || sourceRowKey === targetRowKey) return;

    setRows((currentRows) => {
      const sourceIndex = currentRows.findIndex((row) => row.rowKey === sourceRowKey);
      const targetIndex = currentRows.findIndex((row) => row.rowKey === targetRowKey);

      if (sourceIndex < 0 || targetIndex < 0) return currentRows;

      const nextRows = [...currentRows];
      const [sourceRow] = nextRows.splice(sourceIndex, 1);
      if (!sourceRow) return currentRows;

      const nextTargetIndex = nextRows.findIndex((row) => row.rowKey === targetRowKey);
      nextRows.splice(nextTargetIndex < 0 ? targetIndex : nextTargetIndex, 0, sourceRow);
      return nextRows;
    });
  };

  const topScrollRef = useRef<HTMLDivElement>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef(false);

  const [pendingData, setPendingData] = useState<PendingComparativoData | null>(null);
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [compareKindDraft, setCompareKindDraft] = useState<ComparativoKind>('TODAS');
  const [selectedComparativoKind, setSelectedComparativoKind] = useState<ComparativoKind>('TODAS');
  const [activeTab, setActiveTab] = useState<ComparativoTab>('com_ofertas');
  const [showFlowSendModal, setShowFlowSendModal] = useState(false);
  const [sendingToFlow, setSendingToFlow] = useState(false);
  const [flowTitleDraft, setFlowTitleDraft] = useState('');
  const [flowSendMsg, setFlowSendMsg] = useState('');

  const syncHorizontalScroll = (source: 'top' | 'table') => {
    if (syncingScrollRef.current) return;

    const from = source === 'top' ? topScrollRef.current : tableScrollRef.current;
    const to = source === 'top' ? tableScrollRef.current : topScrollRef.current;

    if (!from || !to) return;

    syncingScrollRef.current = true;
    to.scrollLeft = from.scrollLeft;

    requestAnimationFrame(() => {
      syncingScrollRef.current = false;
    });
  };

  const toggleRowSelected = (rowKey: string) => {
    setRows((prevRows) =>
      prevRows.map((row) =>
        row.rowKey === rowKey
          ? { ...row, isSelected: !row.isSelected }
          : row
      )
    );
  };

  const buildRowsForComparativo = (data: PendingComparativoData, kind: ComparativoKind) => {
    const traducaoMap = buildTraducaoMap(data.traducaoRows);
    const priceMap = buildPriceMap(data.priceRows);
    const priceGuideMap = buildPriceGuideMap(data.priceGuideRows);
    const stockMap = buildStockMap(data.stockRows, data.historicalPriceList,buildPriceListNames(traducaoMap.values(),priceGuideMap.rows));
    const salesMap = buildSalesMap(data.salesRows);

    const getSalesQuantity = (descricao: string, referencia: string) => {
      const capacity = extractStorageCapacity(descricao);
      const variantQuantity = salesMap.byVariant.get(
        productVariantKey(referencia, descricao)
      )?.quantidade;

      if (variantQuantity !== undefined) return variantQuantity;

      const exactQuantity = salesMap.byDesc.get(
        normalizeDesc(descricao)
      )?.quantidade;

      if (exactQuantity !== undefined) return exactQuantity;

      // Só usa a família como fallback quando a descrição não informa memória.
      // Isso impede 128/256/512 GB e 1 TB de compartilharem a mesma quantidade.
      return capacity
        ? 0
        : salesMap.byFamily.get(referencia)?.quantidade || 0;
    };

    const buildBaseRow = ({
      rowKey,
      descricao,
      referencia,
      priceGuide,
      price,
      stock,
      qtdVendida,
      hasOferta,
      campaignItem,
    }: {
      rowKey: string;
      descricao: string;
      referencia: string;
      priceGuide?: PriceGuideRow;
      price?: PriceRow;
      stock?: StockRow;
      qtdVendida: number;
      hasOferta: boolean;
      campaignItem?: PdfItem;
    }) => {
      const resolvedDescription = pickMostSpecificProductDescription(
        descricao,
        priceGuide?.descricao,
        price?.descricao,
        stock?.descricao
      );
      const precoSamsung = priceGuide?.precoSamsung || price?.precoSamsung || 0;
      const precoTabelaTelecel = price?.precoTelecel || 0;
      const ofertaAtual = priceGuide?.ofertaAtual || price?.ofertaAtual || 0;

      // DESC. TELECEL deve vir da planilha TABELA DE PREÇOS SAMSUNG.
      // Importante: zero também é um valor válido da planilha, portanto,
      // quando encontramos o produto no priceGuide, não recalculamos o
      // desconto pela diferença entre preços.
      const totalDescontoTelecel = priceGuide
        ? Number(priceGuide.descontoTelecel || 0)
        : precoSamsung > 0 && precoTabelaTelecel > 0
          ? precoSamsung - precoTabelaTelecel
          : 0;

      // Regra do comparativo:
      // Preço Telecel = Preço Samsung - DESC. TELECEL da planilha.
      // Se o modelo não existir no priceGuide, preserva o preço vindo
      // da tabela interna como fallback.
      const precoTelecel =
        precoSamsung > 0
          ? Math.max(precoSamsung - totalDescontoTelecel, 0)
          : precoTabelaTelecel;

      const productType = resolveCampaignProductType(
        campaignItem,
        stock?.productType || '',
        resolvedDescription
      );
      const hasOperationalStock = Number(stock?.quantidade || 0) > 0;
      const shouldIgnoreAutomatically = !hasOperationalStock || productType === 'COMPUTER';

      // H (desconto Telecel) continua vindo do guia. J/K/L/M e AI:AL vêm
      // da mesma verba da carta. Calcula o desconto ANTES da consolidação,
      // para respeitar o arredondamento por carta igual ao PRICE OFERTA.
      const investment = hasOferta && campaignItem ? getCampaignInvestmentType(campaignItem, productType) : null;
      const hasRebateCampaign = investment === 'REBATE';
      const hasTradeInCampaign = investment === 'TRADE IN';
      const hasBogoCampaign = investment === 'BOGO';
      const hasSipCampaign = investment === 'SIP';
      const prices = hasOferta && campaignItem
        ? getCampaignPriceFields(campaignItem, productType)
        : { priceRebate: 0, priceTradeIn: 0, priceBogo: 0, priceSip: 0 };
      const discounts = hasOferta && campaignItem
        ? getCampaignDiscountFields(campaignItem, productType)
        : { descontoRebate: 0, descontoTradeIn: 0, descontoBogo: 0, descontoSip: 0 };
      const fatorPendente = Boolean(investment && campaignItem && campaignItem.verbaUnitaria > 0 && getDiscountFormulaFactor(productType) <= 0);

      const priceList = getStockPriceList(stock, priceGuide, precoSamsung, data.historicalPriceList);
      const baseRow: LinhaTabela = {
        rowKey,
        hasOferta,
        // Estoque zero e COMPUTER já nascem em "Desconsiderados".
        isSelected: !shouldIgnoreAutomatically && !fatorPendente,
        comparativoKind: kind,
        descricao: formatModelWithoutColor(resolvedDescription),
        referencia,
        precoSamsung,
        precoSamsungPriceList: priceList.value,
        origemPriceList: data.priceListError ? 'PRICE_LIST histórico indisponível — ' + priceList.source : priceList.source,
        priceListDateReview: stock && data.historicalPriceList && stock.quantidade > 0 ? {
          key: productVariantKey(stock.referencia2, stock.descricao),
          missingDateQty: stock.priceListMissingDateQty,
          missingSerialDateQty: stock.priceListMissingSerialDateQty,
          historicalQty: stock.priceListHistoricalQty,
        } : undefined,
        percentualPix: priceGuide?.percentualPix || 0,
        categoria: stock?.productType || (productType !== 'UNKNOWN' ? productType : ""),
        origemDados: fatorPendente ? "Categoria da carta sem fator de desconto — conferir antes de selecionar" : "APIs e cartas PDF",
        ...Object.fromEntries(targetKeys.map(k => [k, 0])),
        ...(campaignItem ? {
          targetRebate: hasRebateCampaign ? campaignItem.quantidadeCarta : 0,
          targetTradeIn: hasTradeInCampaign ? campaignItem.quantidadeCarta : 0,
          targetBogo: hasBogoCampaign ? campaignItem.quantidadeCarta : 0,
          targetSip: hasSipCampaign ? campaignItem.quantidadeCarta : 0,
          disponivelRebate: hasRebateCampaign ? null : 0,
          disponivelTradeIn: hasTradeInCampaign ? null : 0,
          disponivelBogo: hasBogoCampaign ? null : 0,
          disponivelSip: hasSipCampaign ? null : 0,
        } : {}),
        precoTelecel,
        totalDescontoTelecel,
        ...discounts,
        descontoGeral: 0,
        totalDesconto: 0,
        precoPromocional: 0,
        tipoPromocao: campaignItem?.tipoCampanha || getComparativoKindLabel(kind),
        periodo: campaignItem?.inicio && campaignItem?.termino ? `${campaignItem.inicio} a ${campaignItem.termino}` : '-',
        refCampanha: campaignItem?.refCampanha || '',
        campanha: campaignItem?.campanha || '',
        modeloPdf: campaignItem?.modeloPdf || '',
        basicModel: campaignItem ? normalizeBasicModel(campaignItem.modeloPdf) : '',
        qtdEstoque: stock?.quantidade || 0,
        custoTotalEstoque: stock?.custoTotal || 0,
        custoMedioEstoque: stock?.custoMedio || 0,
        margemEstoque: null,
        novoCustoMedio: null,
        margemPrice: null,
        qtdVendida,
        ...prices,
        verbaUnitaria: campaignItem?.verbaUnitaria || 0,
        verbaTotal: campaignItem?.verbaTotal || 0,
        ofertaAtual,
        lojas: stock?.lojas.join(' | ') || '-',
        status: stock?.status || '-',
      };

      return recalculateRow(baseRow);
    };

    const selectedPdfItems = data.pdfItems.filter((item) => {
      const detected = getCampaignKind(item);
      return detected && (kind === 'TODAS' || detected === kind);
    });

    const offerRowsRaw: LinhaTabela[] = selectedPdfItems.map((item, index) => {
      const basicModel = normalizeBasicModel(item.modeloPdf);
      const traducao = traducaoMap.get(basicModel);
      const descricao = traducao?.descricao2 || traducao?.marketingName || item.modeloPdf || '-';
      const referencia = familyFromReference(traducao?.referencia2 || '');
      const capacity = extractStorageCapacity(descricao, basicModel);
      const variantKey = productVariantKey(referencia, descricao, basicModel);
      const stock = stockMap.get(variantKey);
      const price =
        priceMap.byVariant.get(variantKey) ||
        priceMap.byDesc.get(normalizeDesc(descricao)) ||
        (!capacity ? priceMap.byRef.get(referencia) : undefined);

      const priceGuide =
        priceGuideMap.byVariant.get(variantKey) ||
        priceGuideMap.byDesc.get(normalizeDesc(descricao)) ||
        (!capacity ? priceGuideMap.byRef.get(referencia) : undefined);

      return buildBaseRow({
        rowKey: `oferta-${item.refCampanha || item.arquivo}-${basicModel}-${item.inicio}-${item.termino}-${index}`,
        descricao,
        referencia,
        priceGuide,
        price,
        stock,
        qtdVendida: getSalesQuantity(descricao, referencia),
        hasOferta: true,
        campaignItem: item,
      });
    });

    const offerRows = mergeDuplicateRowsByModel(offerRowsRaw);
    const offerKeys = new Set(offerRows.map((row) => getMergeKey(row)));
    const offerBaseVariantKeys = new Set(
      offerRows
        .map((row) => productVariantKey(
          row.referencia,
          row.descricao,
          row.basicModel,
          row.modeloPdf
        ))
        .filter(Boolean)
    );

    const noOfferRowsRaw: LinhaTabela[] = priceGuideMap.rows
      .filter((guide) => {
        const baseVariantKey = productVariantKey(
          guide.referencia,
          guide.descricao
        );
        const fakeKey = productStrictVariantKey(
          guide.referencia,
          guide.descricao
        ) || normalizeDesc(guide.descricao || '') || normalizeReference(guide.referencia || '');
        if (!fakeKey) return false;
        return (
          !offerKeys.has(fakeKey) &&
          (!baseVariantKey || !offerBaseVariantKeys.has(baseVariantKey))
        );
      })
      .map((guide, index) => {
        const descricao = guide.descricao || '-';
        const referencia = guide.referencia || '';
        const capacity = extractStorageCapacity(descricao);
        const variantKey = productVariantKey(referencia, descricao);
        const stock = stockMap.get(variantKey);
        const price =
          priceMap.byVariant.get(variantKey) ||
          priceMap.byDesc.get(normalizeDesc(descricao)) ||
          (!capacity ? priceMap.byRef.get(referencia) : undefined);

        return buildBaseRow({
          rowKey: `sem-oferta-${normalizeDesc(descricao) || referencia}-${index}`,
          descricao,
          referencia,
          priceGuide: guide,
          price,
          stock,
          qtdVendida: getSalesQuantity(descricao, referencia),
          hasOferta: false,
        });
      });

    const noOfferRows = mergeDuplicateRowsByModel(noOfferRowsRaw);

    const finalRows = [...offerRows, ...noOfferRows].sort((a, b) =>
      a.descricao.localeCompare(b.descricao, 'pt-BR')
    );

    return { finalRows };
  };

  const applyComparativoKind = (kind: ComparativoKind) => {
    if (!pendingData) return;

    const { finalRows } = buildRowsForComparativo(pendingData, kind);

    const pendingFactors = finalRows.filter((row) => row.origemDados?.startsWith('Categoria da carta sem fator'));
    const unknownLetters = new Set(pendingData.pdfItems.filter((item) => item.produtoCarta !== 'COMPUTER' && !getCampaignKind(item)).map((item) => item.arquivo));
    const alerts: string[] = [];
    if (pendingFactors.length) alerts.push(pendingFactors.length + ' modelo(s) com categoria sem fator de desconto. Confira em Desconsiderados antes de restaurar.');
    if (unknownLetters.size) alerts.push('Tipo de campanha não identificado: ' + [...unknownLetters].join(', ') + '. Confira em Exportar Cartas.');
    setErrorMsg(alerts.join(' '));

    setSelectedComparativoKind(kind);
    setRows(finalRows);
    setSortBy(null);
    setActiveTab('com_ofertas');
    setShowCompareModal(false);
  };

  const processSelectedFiles = async (files: File[]) => {
    const pdfFiles = files.filter((file) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));
    if (!pdfFiles.length) {
      setErrorMsg('Envie ao menos um arquivo PDF.');
      return;
    }
    setLoading(true); setErrorMsg(''); setRows([]); setOnlineMarketComparison({});setOnlineSnapshotReady(false);
    try {
      const pdfItems = deduplicateCampaignItems((await Promise.all(pdfFiles.map((file) => parseCampaignFromPdf(file)))).flat());
      const { startDate, endDate } = getCurrentMonthRange();
      const userId = String(currentUser?.id || getCurrentUserId() || '');
      const [baseResp, stockResp, priceResp, priceGuideResp, salesResp, priceListResp] = await Promise.all([
        fetchJsonFromCandidates('/api/comparativos/mkt-base'),
        fetchJsonFromCandidates(`/stock?userId=${encodeURIComponent(userId)}&includePriceListDate=1`),
        fetchJsonFromCandidates('/price-table?category=Aparelhos'),
        fetchPriceGuideSheet(),
        userId && startDate && endDate
          ? fetchJsonFromCandidates(`/api/comparativos/vendas-modelos?userId=${encodeURIComponent(userId)}&startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`)
          : Promise.resolve({ url: '', data: { sales: [] } }),
        fetchHistoricalPriceList()
          .then(data=>({data,error:''}))
          .catch((err: unknown)=>({data:null,error:err instanceof Error?err.message:String(err)})),
      ]);
      const traducaoRows = Array.isArray(baseResp.data?.rows) ? baseResp.data.rows : Array.isArray(baseResp.data) ? baseResp.data : [];
      const nextPendingData: PendingComparativoData = {
        pdfItems, traducaoRows,
        stockRows: Array.isArray(stockResp.data) ? stockResp.data : [],
        priceRows: Array.isArray(priceResp.data) ? priceResp.data : [],
        priceGuideRows: Array.isArray(priceGuideResp.data) ? priceGuideResp.data : [],
        historicalPriceList: priceListResp.data,
        priceListError: priceListResp.error,
        salesRows: Array.isArray(salesResp.data?.sales) ? salesResp.data.sales : [],
      };
      setPendingData(nextPendingData); setCompareKindDraft('TODAS'); setShowCompareModal(true);
    } catch (error: any) {
      setErrorMsg(error?.message || 'Erro ao processar comparativo.');
    } finally {
      setLoading(false); setIsFileDragActive(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const importWorkbook = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    setLoading(true); setErrorMsg('');
    try {
      const book = XLSX.read(await file.arrayBuffer(), {type:'array', sheets:['COMPARATIVO','ONLINE TODOS OS MODELOS'], cellFormula:false});
      const sheet = book.Sheets['COMPARATIVO'];
      if (!sheet || !String(sheet['D3']?.v || '').toUpperCase().replace(/\s+/g,' ').includes('TABELA ORIGINAL') || !String(sheet['E3']?.v || '').toUpperCase().includes('PRICE LIST')) throw new Error('Use o NOVO COMPARATIVO com os cabeçalhos nas linhas 3 e 4.');
      const marketSheet=book.Sheets['ONLINE TODOS OS MODELOS'];
      const marketByDesc=new Map<string,number>();
      if(marketSheet?.['!ref']) {
        const end=XLSX.utils.decode_range(marketSheet['!ref']).e.r+1;
        for(let r=4;r<=end;r++) {
          const desc=marketSheet['A'+r]?.v;
          const prices=['E','G','I','K','M','O'].map(c=>marketSheet[c+r]).filter(c=>c?.t==='n'&&c.v>0).map(c=>Number(c.v));
          if(desc&&prices.length) marketByDesc.set(normalizeDesc(String(desc)),Math.min(...prices));
        }
      }
      const out: LinhaTabela[]=[];
      const max=XLSX.utils.decode_range(sheet['!ref']!).e.r+1;
      let rejected=0;
      for(let r=4;r<=max;r++){
        const cell=(c:string)=>sheet[c+r];
        const str=(c:string)=>cell(c)?.t==='s'?String(cell(c).v).trim():'';
        const num=(c:string):number|null=>cell(c)?.t==='n'&&Number.isFinite(cell(c).v)?Number(cell(c).v):null;
        const desc=str('B');
        if(!desc||/^TOTAL(?: GERAL)?$/i.test(desc)) continue;
        if(num('D')===null||num('D')!<=0){rejected++;continue;}
        const val=(c:string)=>num(c)??0;
        // Erros Excel em campos financeiros essenciais não são convertidos silenciosamente em zero.
        if(['H','J','K','L','M','Q','R','AI','AJ','AK','AL'].some(c=>cell(c)?.t==='e')){rejected++;continue;}
        const targets=Object.fromEntries(targetKeys.map((k,i)=>[k,num(['Y','Z','AA','AB','AC','AD','AE','AF'][i])]));
        const row:LinhaTabela={
          rowKey:'excel-'+r+'-'+normalizeDesc(desc), descricao:desc, referencia:str('C'), categoria:str('A'),
          hasOferta:['J','K','L','M','AI','AJ','AK','AL'].some(c=>val(c)!==0), isSelected:val('Q')>0,
          comparativoKind:null, precoSamsung:val('D'), precoSamsungPriceList:val('E')||val('D'), origemPriceList:num('E')?'Planilha COMPARATIVO':'Fallback Samsung original',
          percentualPix:val('F'), precoTelecel:0,totalDescontoTelecel:val('H'), descontoRebate:val('J'), descontoTradeIn:val('K'), descontoBogo:val('L'), descontoSip:val('M'), descontoGeral:0,totalDesconto:0,precoPromocional:0,
          tipoPromocao:str('P'), periodo:'',refCampanha:'',campanha:'',modeloPdf:'',basicModel:'',
          qtdEstoque:val('Q'),custoTotalEstoque:val('R'),custoMedioEstoque:0,margemEstoque:null,novoCustoMedio:null,margemPrice:null,qtdVendida:val('AH'),
          priceRebate:val('AI'),priceTradeIn:val('AJ'),priceBogo:val('AK'),priceSip:val('AL'),verbaUnitaria:0,verbaTotal:0,
          ofertaAtual:val('AN'),sugestaoSsg:num('AP'),menorPrecoMercado:marketByDesc.get(normalizeDesc(desc))??null,
          lojas:'-',status:'-',origemDados:'Excel: '+file.name,...targets,
        };
        out.push(recalculateRow(row));
      }
      if(!out.length) throw new Error('Nenhuma linha válida encontrada na aba COMPARATIVO.');
      setRows(out);setPendingData(null);setOnlineMarketComparison({});setOnlineSnapshotReady(false);setActiveTab('com_ofertas');setSortBy(null);
      if(rejected) setErrorMsg(`${rejected} linha(s) ignorada(s) por preço inválido ou erro em campos essenciais do Excel.`);
    } catch(e:any) {setErrorMsg(e?.message||'Falha ao importar planilha.');}
    finally {setLoading(false);}
  };

  const processFiles = async (event: React.ChangeEvent<HTMLInputElement>) =>
    processSelectedFiles(Array.from(event.target.files || []) as File[]);

  const handleDropFiles = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault(); event.stopPropagation(); setIsFileDragActive(false);
    await processSelectedFiles(Array.from(event.dataTransfer.files || []) as File[]);
  };

  const isOnlineTab =
    activeTab === 'online_com_ofertas' ||
    activeTab === 'online_sem_ofertas' ||
    activeTab === 'online_total';

  const currentTabAllRows = useMemo(() => {
    if (isOnlineTab) return rows;
    return rows.filter((row) =>
      activeTab === 'com_ofertas' ? row.hasOferta : !row.hasOferta
    );
  }, [rows, activeTab, isOnlineTab]);

  const currentTabRows = useMemo(() => currentTabAllRows.filter((row) => row.isSelected), [currentTabAllRows]);
  const ignoredRows = useMemo(() => rows.filter((row) => !row.isSelected), [rows]);

  const rowMatchesSearch = (row: LinhaTabela, term: string) =>
    [
      row.descricao,
      row.referencia,
      row.refCampanha,
      row.campanha,
      row.modeloPdf,
      row.basicModel,
      row.tipoPromocao,
      row.lojas,
      row.status,
    ]
      .join(' ')
      .toLowerCase()
      .includes(term);

  const filteredRows = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return currentTabRows;

    return currentTabRows.filter((row) => rowMatchesSearch(row, term));
  }, [currentTabRows, searchTerm]);

  const filteredIgnoredRows = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return ignoredRows;

    return ignoredRows.filter((row) => rowMatchesSearch(row, term));
  }, [ignoredRows, searchTerm]);

  const offerRowsCount = useMemo(() => rows.filter((row) => row.hasOferta && row.isSelected).length, [rows]);
  const noOfferRowsCount = useMemo(() => rows.filter((row) => !row.hasOferta && row.isSelected).length, [rows]);


  const onlineComparativoGroups = useMemo(() => {
    const buildModels = (sourceRows: LinhaTabela[]) => {
      const seen = new Set<string>();

      return sourceRows
        .filter((row) => row.isSelected)
        .filter((row) => {
          const key = [
            normalizeDesc(row.descricao || ''),
            normalizeReference(row.referencia || ''),
            normalizeBasicModel(row.basicModel || row.modeloPdf || ''),
          ].join('|');

          if (!key.replace(/\|/g, '')) return false;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map((row) => ({
          descricao: row.descricao,
          referencia: row.referencia,
          basicModel: row.basicModel,
          modeloPdf: row.modeloPdf,
          // O ONLINE acompanha o preço final/promocional do comparativo em tempo real.
          precoTelecel:
            Number(row.precoPromocional || 0) > 0
              ? Number(row.precoPromocional || 0)
              : Number(row.precoTelecel || 0),
          hasOferta: row.hasOferta,
          rowKey: row.rowKey,
        }));
    };

    const comOfertasRows = rows.filter((row) => row.hasOferta);
    const semOfertasRows = rows.filter((row) => !row.hasOferta);

    return {
      comOfertas: buildModels(comOfertasRows),
      semOfertas: buildModels(semOfertasRows),
      total: buildModels(rows),
    };
  }, [rows]);

  const activeOnlineModels =
    activeTab === 'online_com_ofertas'
      ? onlineComparativoGroups.comOfertas
      : activeTab === 'online_sem_ofertas'
        ? onlineComparativoGroups.semOfertas
        : onlineComparativoGroups.total;

  const activeOnlineLabel =
    activeTab === 'online_com_ofertas'
      ? 'Online com ofertas'
      : activeTab === 'online_sem_ofertas'
        ? 'Online sem ofertas'
        : 'Online total';


  const buildExportData = (sourceRows: LinhaTabela[]) =>
    sourceRows
      .filter((row) => row.isSelected)
      .map((row) => ({
        'DESCRIÇÃO': row.descricao,
        'REFERENCIA': row.referencia,
        'CATEGORIA': row.categoria,
        'ORIGEM PRICE LIST': row.origemPriceList,
        'ORIGEM DADOS': row.origemDados,
        'PREÇO SAMSUNG TABELA ORIGINAL': row.precoSamsung,
        'PREÇO SAMSUNG (PRICE LIST)': row.precoSamsungPriceList,
        '% TABELA PIX': row.percentualPix,
        'PREÇO REBATE SAMSUNG': row.precoRebateSamsung,
        'PREÇO TELECEL': row.precoTelecel,
        'TOTAL DESCONTO TELECEL': row.totalDescontoTelecel,
        'DESCONTO REBATE': row.descontoRebate,
        'DESCONTO TRADE IN': row.descontoTradeIn,
        'DESCONTO BOGO': row.descontoBogo,
        'DESCONTO SIP': row.descontoSip,
        'DESCONTOS GERAIS': row.descontoGeral,
        'TOTAL DESCONTO (TELECEL + SAMSUNG)': row.totalDesconto,
        'PREÇO PROMOCIONAL (TELECEL + SAMSUNG)': row.precoPromocional,
        'TIPO DE PROMOÇÃO SAMSUNG E DATA': row.tipoPromocao,
        'PERÍODO': row.periodo,
        'REF. CAMPANHA': row.refCampanha,
        'CAMPANHA': row.campanha,
        'MODELO PDF': row.modeloPdf,
        'BASIC MODEL': row.basicModel,
        'QTD EM ESTOQUE': row.qtdEstoque,
        'CUSTO TOTAL EM ESTOQUE': row.custoTotalEstoque,
        'CUSTO MÉDIO ESTOQUE': row.custoMedioEstoque,
        'MARGEM ESTOQUE': row.margemEstoque,
        'MARGEM ESTOQUE (VARIÁVEL)': row.margemEstoqueVariavel,
        'MARGEM CUSTO (PRICE LIST)': row.margemCustoPriceList,
        ...Object.fromEntries(targetKeys.map((k,i)=>[['TARGET REBATE','TARGET DISPONÍVEL REBATE','TARGET TRADE IN','TARGET DISPONÍVEL TRADE IN','TARGET BOGO','TARGET DISPONÍVEL BOGO','TARGET SIP','TARGET DISPONÍVEL SIP'][i],row[k]??null])),
        'TOTAL TARGET': row.totalTarget,
        'TOTAL PRICE': row.totalPrice,
        'SUGESTÃO SSG': row.sugestaoSsg,
        'ONLINE MAIS BARATO': getValue(row,'onlineMaisBarato'),
        'NOVO CUSTO MÉDIO ESTOQUE (PRICE)': row.novoCustoMedio,
        'MARGEM PRICE': row.margemPrice,
        'QTD VENDIDA': row.qtdVendida,
        'PRICE REBATE': row.priceRebate,
        'PRICE TRADE IN': row.priceTradeIn,
        'PRICE BOGO': row.priceBogo,
        'PRICE SIP': row.priceSip,
        'PRICE CAMPANHA': row.verbaUnitaria,
        'VERBA TOTAL': row.verbaTotal,
        'OFERTA ATUAL': row.ofertaAtual,
        'LOJAS': row.lojas,
        'STATUS': row.status,
        'LOJA MAIS BARATA': onlineMarketComparison[row.rowKey]?.storeName || '',
        'DIFERENÇA P/ MAIS BARATA': getValue(row,'differenceCheapest'),
      }));

  const exportExcel = () => {
    const workbook = XLSX.utils.book_new();

    const comOfertas = buildExportData(rows.filter((row) => row.hasOferta));
    const semOfertas = buildExportData(rows.filter((row) => !row.hasOferta));

    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(comOfertas),
      'Com Ofertas'
    );

    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(semOfertas),
      'Sem Ofertas'
    );

    const moneyHeaders = new Set([
      'PREÇO SAMSUNG TABELA ORIGINAL','PREÇO SAMSUNG (PRICE LIST)','PREÇO REBATE SAMSUNG','PREÇO TELECEL',
      'TOTAL DESCONTO TELECEL','DESCONTO REBATE','DESCONTO TRADE IN','DESCONTO BOGO','DESCONTO SIP',
      'DESCONTOS GERAIS','TOTAL DESCONTO (TELECEL + SAMSUNG)','PREÇO PROMOCIONAL (TELECEL + SAMSUNG)',
      'CUSTO TOTAL EM ESTOQUE','CUSTO MÉDIO ESTOQUE','TOTAL PRICE','SUGESTÃO SSG','ONLINE MAIS BARATO',
      'NOVO CUSTO MÉDIO ESTOQUE (PRICE)','PRICE REBATE','PRICE TRADE IN','PRICE BOGO','PRICE SIP',
      'PRICE CAMPANHA','VERBA TOTAL','OFERTA ATUAL','DIFERENÇA P/ MAIS BARATA',
    ]);
    for (const name of workbook.SheetNames) {
      const ws = workbook.Sheets[name];
      if (!ws?.['!ref']) continue;
      const range = XLSX.utils.decode_range(ws['!ref']);
      for (let c=range.s.c;c<=range.e.c;c++) {
        const header = String(ws[XLSX.utils.encode_cell({r:0,c})]?.v || '');
        const format = header.includes('MARGEM') || header==='% TABELA PIX' ? '0.00%'
          : moneyHeaders.has(header) ? '"R$" #,##0.00' : null;
        if (!format) continue;
        for (let r=1;r<=range.e.r;r++) {
          const cell=ws[XLSX.utils.encode_cell({r,c})];
          if (cell?.t==='n') cell.z=format;
        }
      }
      ws['!autofilter']={ref:ws['!ref']};
    }
    XLSX.writeFile(workbook, `comparativo_ofertas_${Date.now()}.xlsx`);
  };

  const exportLettersExcel = () => {
    if (!pendingData?.pdfItems?.length) {
      setErrorMsg('Importe as cartas em PDF antes de usar o botão Exportar Cartas.');
      return;
    }

    setErrorMsg('');

    const traducaoMap = buildTraducaoMap(pendingData.traducaoRows);
    const stockMap = buildStockMap(pendingData.stockRows);

    type LetterInvestmentType = 'REBATE' | 'TRADE IN' | 'BOGO' | 'SIP' | 'NÃO IDENTIFICADO';

    const getProductTypeLabel = (productType: DiscountProductType) => {
      if (productType === 'SMART PHONE') return 'SMARTPHONE';
      if (productType === 'ACCESSORY') return 'ACESSÓRIO';
      if (productType === 'HA : HTS') return 'HTS';
      if (productType === 'CTV : COLOR TV') return 'TV';
      if (productType === 'UNKNOWN') return '';
      return productType;
    };

    const getInvestmentTypeLabel = (
      investmentType: LetterInvestmentType,
      productType: DiscountProductType,
      fallbackType: string
    ) => {
      const productLabel = getProductTypeLabel(productType);

      if (investmentType === 'NÃO IDENTIFICADO') {
        return normalizeLine(fallbackType || productLabel || 'NÃO IDENTIFICADO').toUpperCase();
      }

      return [investmentType, productLabel].filter(Boolean).join(' ').trim();
    };

    const letterRows = pendingData.pdfItems.flatMap((item) => {
      const basicModel = normalizeBasicModel(item.modeloPdf);
      const traducao = traducaoMap.get(basicModel);
      const descricao =
        traducao?.descricao2 ||
        traducao?.marketingName ||
        item.modeloPdf ||
        'MODELO NÃO TRADUZIDO';
      const referencia = familyFromReference(traducao?.referencia2 || '');
      const variantKey = productVariantKey(referencia, descricao, basicModel);
      const stock = stockMap.get(variantKey);
      const resolvedDescription = pickMostSpecificProductDescription(
        descricao,
        stock?.descricao
      );
      const productType = resolveCampaignProductType(
        item,
        stock?.productType || '',
        resolvedDescription
      );
      const prices = getCampaignPriceFields(item, productType);
      const calculated = getCampaignDiscountFields(item, productType);
      const discounts: Record<Exclude<LetterInvestmentType, 'NÃO IDENTIFICADO'>, number> = {
        REBATE: calculated.descontoRebate,
        'TRADE IN': calculated.descontoTradeIn,
        BOGO: calculated.descontoBogo,
        SIP: calculated.descontoSip,
      };

      const activeInvestments: LetterInvestmentType[] = [
        ...(prices.priceRebate > 0 ? (['REBATE'] as LetterInvestmentType[]) : []),
        ...(prices.priceTradeIn > 0 ? (['TRADE IN'] as LetterInvestmentType[]) : []),
        ...(prices.priceBogo > 0 ? (['BOGO'] as LetterInvestmentType[]) : []),
        ...(prices.priceSip > 0 ? (['SIP'] as LetterInvestmentType[]) : []),
      ];

      const investments = activeInvestments.length
        ? activeInvestments
        : (['NÃO IDENTIFICADO'] as LetterInvestmentType[]);

      return investments.map((investmentType) => {
        const desconto =
          investmentType === 'NÃO IDENTIFICADO'
            ? 0
            : discounts[investmentType];

        return {
          investmentType,
          excelRow: {
            'CONDICION': item.refCampanha || '',
            'CAMPANHA': item.campanha || '',
            'TIPO': getInvestmentTypeLabel(
              investmentType,
              productType,
              item.tipoCampanha
            ),
            'VIGÊNCIA':
              item.inicio && item.termino
                ? `${item.inicio} À ${item.termino}`
                : item.inicio || item.termino || '',
            'NOMENCLATURA CARTA': item.modeloPdf || '',
            'MODELO': formatModelWithoutColor(resolvedDescription || descricao),
            'SKU': referencia || '',
            'VERBA UNIT.': Number(item.verbaUnitaria || 0),
            'TARGET': Number(item.quantidadeCarta || 0),
            'DESCONTO': Number(desconto || 0),
          },
        };
      });
    });

    const workbook = XLSX.utils.book_new();

    const sheetDefinitions: Array<{ key: LetterInvestmentType; label: string }> = [
      { key: 'REBATE', label: 'Rebate' },
      { key: 'TRADE IN', label: 'Trade In' },
      { key: 'BOGO', label: 'Bogo' },
      { key: 'SIP', label: 'SIP' },
      { key: 'NÃO IDENTIFICADO', label: 'Outros' },
    ];

    const appendInvestmentSheet = (sheetName: string, rowsToExport: any[]) => {
      if (!rowsToExport.length) return;

      const worksheet = XLSX.utils.json_to_sheet(rowsToExport, {
        header: [
          'CONDICION',
          'CAMPANHA',
          'TIPO',
          'VIGÊNCIA',
          'NOMENCLATURA CARTA',
          'MODELO',
          'SKU',
          'VERBA UNIT.',
          'TARGET',
          'DESCONTO',
        ],
      });

      if (worksheet['!ref']) {
        worksheet['!autofilter'] = { ref: worksheet['!ref'] };
      }

      worksheet['!cols'] = [
        { wch: 22 }, // CONDICION
        { wch: 58 }, // CAMPANHA
        { wch: 24 }, // TIPO
        { wch: 27 }, // VIGÊNCIA
        { wch: 26 }, // NOMENCLATURA CARTA
        { wch: 36 }, // MODELO
        { wch: 18 }, // SKU
        { wch: 14 }, // VERBA UNIT.
        { wch: 10 }, // TARGET
        { wch: 14 }, // DESCONTO
      ];

      // Mantém os valores numéricos como número no Excel e aplica formato monetário.
      const range = worksheet['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : null;
      if (range) {
        for (let rowIndex = range.s.r + 1; rowIndex <= range.e.r; rowIndex += 1) {
          const verbaCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 7 })];
          const targetCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 8 })];
          const descontoCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 9 })];

          if (verbaCell) verbaCell.z = 'R$ #,##0.00';
          if (targetCell) targetCell.z = '0';
          if (descontoCell) descontoCell.z = 'R$ #,##0.00';
        }
      }

      XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
    };

    sheetDefinitions.forEach(({ key, label }) => {
      const rowsForSheet = letterRows
        .filter(({ investmentType }) => investmentType === key)
        .map(({ excelRow }) => excelRow);

      appendInvestmentSheet(label, rowsForSheet);
    });

    // Salvaguarda: o XLSX exige pelo menos uma aba no arquivo.
    if (workbook.SheetNames.length === 0) {
      appendInvestmentSheet(
        'Cartas',
        letterRows.map(({ excelRow }) => excelRow)
      );
    }

    XLSX.writeFile(workbook, `cartas_traduzidas_${Date.now()}.xlsx`);
  };

  const openSendToFlowModal = () => {
    if (!rows.length) {
      setErrorMsg('Monte um comparativo antes de enviar para análise.');
      return;
    }

    const now = new Date();
    const dateLabel = now.toLocaleDateString('pt-BR');
    setFlowTitleDraft(`${pendingData ? getComparativoKindLabel(selectedComparativoKind) : 'Comparativo Samsung'} - ${dateLabel}`);
    setFlowSendMsg('');
    setShowFlowSendModal(true);
  };

  const sendSelectedComparativoToFlow = async () => {
    const selectedRows = rows.filter((row) => row.isSelected).map(row => recalculateRow({...row,menorPrecoMercado:marketFor(row)}));
    const comOfertas = selectedRows.filter((row) => row.hasOferta);
    const semOfertas = selectedRows.filter((row) => !row.hasOferta);
    const activeUser = currentUser || getCurrentUserInfo();

    if (!selectedRows.length) {
      setFlowSendMsg('Selecione pelo menos um produto para enviar.');
      return;
    }

    if (selectedRows.some(row=>row.precoSamsung<=0||row.precoPromocional<=0)) {setFlowSendMsg('Corrija os preços não positivos dos produtos selecionados antes do envio.');return;}

    // Não envie um comparativo com dados Online incompletos sem avisar.
    // Se a base estiver temporariamente indisponível, o responsável pode optar
    // conscientemente por enviar apenas as linhas do comparativo.
    if (!onlineSnapshotReady && !window.confirm(
      'A consulta Online ainda não está pronta. Enviar o comparativo sem a fotografia dos preços Online?'
    )) return;

    setSendingToFlow(true);
    setFlowSendMsg('');

    try {
      await postJsonToCandidates('/api/comparativos/fluxo', {
        titulo: flowTitleDraft || `${getComparativoKindLabel(selectedComparativoKind)} - ${new Date().toLocaleDateString('pt-BR')}`,
        tipoComparativo: pendingData ? selectedComparativoKind : 'COMPARATIVO_SAMSUNG_V2',
        criadoPorId: String(activeUser?.id || getCurrentUserId() || ''),
        criadoPorNome: String(activeUser?.name || activeUser?.nome || 'Usuário'),
        comOfertas,
        semOfertas,
        // AJUSTE FLUXO: persiste no mesmo registro os preços Online vistos na montagem.
        // O backend já grava payload_json; não exige rota nem tabela nova.
        payload: {
          onlineSnapshot: {
            capturedAt: new Date().toISOString(),
            source: 'COMPARATIVO_ONLINE',
            complete: onlineSnapshotReady,
            comparisons: Object.fromEntries(
              selectedRows
                .filter((row) => Boolean(row.rowKey))
                .filter((row) => Boolean(onlineMarketComparison[row.rowKey]))
                .map((row) => [row.rowKey, onlineMarketComparison[row.rowKey]])
            ),
          },
        },
        resumo: {
          totalSelecionados: selectedRows.length,
          totalComOfertas: comOfertas.length,
          totalSemOfertas: semOfertas.length,
          geradoEm: new Date().toISOString(),
        },
      });

      setFlowSendMsg('Comparativo enviado para análise com sucesso. Ele já está no Fluxo Comparativo.');
    } catch (error: any) {
      setFlowSendMsg(error?.message || 'Erro ao enviar comparativo para análise.');
    } finally {
      setSendingToFlow(false);
    }
  };

  const allColumns: Array<{key:string;label:string;group:string;kind:string;edit?:boolean}> = [
    { key: 'descricao', label: 'Descrição', group: 'Produto', kind: 'text' },
    { key: 'categoria', label: 'Categoria', group: 'Produto', kind: 'text' },
    { key: 'referencia', label: 'Referência', group: 'Produto', kind: 'text' },
    { key: 'precoSamsung', label: 'Samsung original', group: 'Preços', kind: 'money' },
    { key: 'precoSamsungPriceList', label: 'Samsung Price List', group: 'Preços', kind: 'money', edit: true },
    { key: 'percentualPix', label: '% tabela PIX', group: 'Preços', kind: 'pct', edit: true },
    { key: 'precoTelecel', label: 'Preço Telecel', group: 'Preços', kind: 'money' },
    { key: 'precoRebateSamsung', label: 'Preço rebate Samsung', group: 'Preços', kind: 'money' },
    ...DISCOUNT_COLUMN_OPTIONS.map(c => ({ ...c, group: 'Descontos', kind: 'money', edit: true })),
    { key: 'totalDesconto', label: 'Total desconto', group: 'Promoção', kind: 'money' },
    { key: 'precoPromocional', label: 'Preço final', group: 'Promoção', kind: 'money' },
    { key: 'tipoPromocao', label: 'Promoção / vigência', group: 'Promoção', kind: 'text' },
    { key: 'qtdEstoque', label: 'Qtd. estoque', group: 'Estoque e margens', kind: 'qty' },
    { key: 'custoTotalEstoque', label: 'Custo total estoque', group: 'Estoque e margens', kind: 'money' },
    { key: 'custoMedioEstoque', label: 'Custo médio', group: 'Estoque e margens', kind: 'money' },
    { key: 'margemEstoque', label: 'Margem estoque', group: 'Estoque e margens', kind: 'pct' },
    { key: 'margemEstoqueVariavel', label: 'Margem estoque variável', group: 'Estoque e margens', kind: 'pct' },
    { key: 'novoCustoMedio', label: 'Novo custo médio', group: 'Estoque e margens', kind: 'money' },
    { key: 'margemPrice', label: 'Margem Price', group: 'Estoque e margens', kind: 'pct' },
    { key: 'margemCustoPriceList', label: 'Margem custo Price List', group: 'Estoque e margens', kind: 'pct' },
    ...targetKeys.map((key,i) => ({key,label: ['Target rebate','Disponível rebate','Target Trade In','Disponível Trade In','Target Bogo','Disponível Bogo','Target SIP','Disponível SIP'][i],group:'Targets',kind:'qty',edit:true})),
    { key: 'totalTarget', label: 'Total target', group: 'Targets', kind:'qty' },
    { key: 'qtdVendida', label: 'Qtd. vendida (1 mês)', group:'Targets', kind:'qty' },
    ...['Rebate','TradeIn','Bogo','Sip'].map(v => ({key:'price'+v,label:'Price '+v,group:'Investimentos',kind:'money',edit:true})),
    { key: 'totalPrice', label: 'Total Price', group: 'Investimentos', kind: 'money' },
    {key:'ofertaAtual',label:'Oferta atual',group:'Oferta',kind:'money'}, {key:'status',label:'Status da oferta',group:'Oferta',kind:'text'}, {key:'sugestaoSsg',label:'Sugestão SSG',group:'Oferta',kind:'money',edit:true},
    { key: 'onlineMaisBarato', label: 'Online mais barato', group: 'Mercado', kind:'money' },
    { key: 'differenceCheapest', label: 'Dif. concorrente 12x', group: 'Mercado',kind:'money' },
  ];
  const columns = allColumns.filter(c => !hiddenColumns.includes(c.key));
  const hiddenColumnItems = allColumns.filter(c => hiddenColumns.includes(c.key));
  const hideColumn = (key: string) => setHiddenColumns(prev => prev.includes(key) ? prev : [...prev, key]);
  const restoreColumn = (key: string) => setHiddenColumns(prev => prev.filter(item => item !== key));
  const groups = columns.reduce<Array<{name:string;count:number}>>((out,c) => {
    const last = out[out.length-1]; if(last?.name === c.group) last.count++; else out.push({name:c.group,count:1}); return out;
  },[]);
  const totalTableWidth = columns.reduce((sum,c) => sum + getColumnWidth(c.key),0);
  const tableWidthStyle = { width: totalTableWidth, minWidth: totalTableWidth };
  const marketFor = (row: LinhaTabela) => {
    const live = onlineMarketComparison[row.rowKey]?.marketPrice;
    return typeof live === 'number' && live > 0 ? live : row.menorPrecoMercado ?? null;
  };
  const getValue = (row: LinhaTabela, key: string): unknown => {
    const market = marketFor(row);
    if (key === 'onlineMaisBarato') return market != null ? Math.min(market,row.precoPromocional) : null;
    if (key === 'differenceCheapest') return market != null ? market-row.precoPromocional : null;
    return row[key as keyof LinhaTabela];
  };
  const display = (value: unknown, kind: string) => value === null || value === undefined || value === '' ? '—' : kind === 'pct' ? formatPercent(Number(value)) : kind === 'qty' ? formatNumber(Number(value)) : kind === 'money' ? formatMoney(Number(value)) : String(value);
  const updateValue = (rowKey: string, key: string, raw: string, kind: string) => {
    const empty = raw.trim() === '';
    const value = empty ? null : parseEditableValue(raw,kind);
    if (!empty && (value === null || !Number.isFinite(value))) return false;
    if (kind === 'pct' && value !== null && (value < 0 || value > 100)) return false;
    if (kind === 'qty' && value !== null && (!Number.isInteger(value) || value < 0)) return false;
    if (key === 'precoSamsungPriceList' && (value === null || value <= 0)) return false;
    setRows(prev => prev.map(row => row.rowKey === rowKey ? recalculateRow({...row,[key]: kind === 'pct' ? (value ?? 0)/100 : kind === 'qty' || key === 'sugestaoSsg' ? value : value ?? 0, ...(key === 'precoSamsungPriceList' ? {origemPriceList:'Edição manual'} : {})}) : row));
    return true;
  };
  const sortedRows = [...filteredRows].sort((a,b) => {
    if (!sortBy) return 0;
    const va=getValue(a,sortBy.key), vb=getValue(b,sortBy.key);
    if (va == null) return vb == null ? 0 : 1; if (vb == null) return -1;
    return sortBy.dir*(typeof va === 'number' && typeof vb === 'number' ? va-vb : String(va).localeCompare(String(vb),'pt-BR'));
  });
  return (
    <>
      <style>
        {`
          .comparativo-scroll::-webkit-scrollbar {
            height: 16px;
            width: 14px;
          }

          .comparativo-scroll::-webkit-scrollbar-track {
            background: #dbe3ee;
            border-radius: 999px;
          }

          .comparativo-scroll::-webkit-scrollbar-thumb {
            background: #64748b;
            border-radius: 999px;
            border: 3px solid #dbe3ee;
          }

          .comparativo-scroll::-webkit-scrollbar-thumb:hover {
            background: #334155;
          }

          .comparativo-input-money input::placeholder {
            color: #94a3b8;
          }

          .comparativo-money-input {
            box-sizing: border-box;
          }

          .comparativo-money-input input {
            box-sizing: border-box;
          }
        `}
      </style>

      <OnlinePricesAgent
        currentUser={currentUser}
        comparativoModels={onlineComparativoGroups.total}
        scopeLabel="Online total"
        headless
        onMarketComparisonChange={handleOnlineMarketComparisonChange}
      />

      <div className="h-full min-h-0 w-full overflow-y-auto bg-slate-50 pb-24">
      <div className="w-full max-w-none space-y-3 px-1.5 py-2 md:px-2">
        <div className="rounded-[22px] border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="flex flex-col gap-3 2xl:flex-row 2xl:items-center 2xl:justify-between">
            <div className="min-w-0">
              <h1 className="text-[18px] font-black uppercase tracking-tight text-slate-900 md:text-[20px]">
                Comparativo de Ofertas
              </h1>

            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                onDragEnter={(event) => { event.preventDefault(); setIsFileDragActive(true); }}
                onDragOver={(event) => { event.preventDefault(); setIsFileDragActive(true); }}
                onDragLeave={(event) => { event.preventDefault(); setIsFileDragActive(false); }}
                onDrop={handleDropFiles}
                onClick={() => fileInputRef.current?.click()}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-xl border-2 border-dashed px-4 py-2 text-xs font-black shadow-sm transition ${isFileDragActive ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-slate-700 bg-slate-900 text-white hover:bg-slate-800'}`}
              >
                <UploadCloud size={15} />
                {isFileDragActive ? 'Solte os PDFs aqui' : 'Importar ou arrastar PDFs'}
                <input ref={fileInputRef} type="file" className="hidden" accept="application/pdf" multiple onChange={processFiles} />
              </div>


              <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-bold text-emerald-900">
                <FileSpreadsheet size={15}/> Importar novo Excel
                <input type="file" accept=".xlsb,.xlsx,.xlsm" className="sr-only" onChange={importWorkbook} disabled={loading}/>
              </label>
              <button
                type="button"
                onClick={exportLettersExcel}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-black text-white shadow-sm transition-colors hover:bg-indigo-700"
                title="Converter os itens das cartas em PDF para uma planilha Excel"
              >
                <FileSpreadsheet size={15} />
                Exportar Cartas
              </button>

              <button
                type="button"
                onClick={() => setShowOnlinePricesModal(true)}
                className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-xs font-black text-white shadow-sm transition-colors hover:bg-orange-700"
              >
                <Bot size={15} />
                Online
              </button>

              <button
                type="button"
                onClick={openSendToFlowModal}
                className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-xs font-black text-white shadow-sm transition-colors hover:bg-blue-800"
              >
                Enviar para análise
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="mt-3 flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-3 text-red-700">
              <AlertCircle size={18} className="mt-0.5 shrink-0" />
              <div className="text-sm">{errorMsg}</div>
            </div>
          )}
        </div>

        <div className="rounded-[22px] border border-slate-200 bg-white p-2.5 shadow-sm">
          <div className="mb-3 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <h2 className="text-[18px] font-black uppercase tracking-tight text-slate-900">
              Comparativo
            </h2>

            <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center xl:w-auto">
              <button
                type="button"
                onClick={exportExcel}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-black text-white shadow-sm transition-colors hover:bg-emerald-700"
              >
                <FileSpreadsheet size={15} />
                Exportar comparativo
              </button>

              <div className="relative w-full sm:w-[480px]">
                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Buscar por descrição, preço, status ou modelo"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-4 text-xs outline-none focus:border-slate-400"
                />
              </div>
            </div>
          </div>

          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveTab('com_ofertas')}
                className={`rounded-xl px-3.5 py-2 text-[11px] font-black uppercase tracking-wider transition ${
                  activeTab === 'com_ofertas'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Com ofertas ({offerRowsCount})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('online_com_ofertas')}
                className={`rounded-xl px-3.5 py-2 text-[11px] font-black uppercase tracking-wider transition ${
                  activeTab === 'online_com_ofertas'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
                }`}
              >
                <span className="inline-flex items-center gap-1">
                  <Link2 size={12} /> Online com ofertas ({onlineComparativoGroups.comOfertas.length})
                </span>
              </button>

              <span className="px-1 text-sm font-black text-slate-300">//</span>

              <button
                type="button"
                onClick={() => setActiveTab('sem_ofertas')}
                className={`rounded-xl px-3.5 py-2 text-[11px] font-black uppercase tracking-wider transition ${
                  activeTab === 'sem_ofertas'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                Sem ofertas ({noOfferRowsCount})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('online_sem_ofertas')}
                className={`rounded-xl px-3.5 py-2 text-[11px] font-black uppercase tracking-wider transition ${
                  activeTab === 'online_sem_ofertas'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
                }`}
              >
                <span className="inline-flex items-center gap-1">
                  <Link2 size={12} /> Online sem ofertas ({onlineComparativoGroups.semOfertas.length})
                </span>
              </button>

              <span className="px-1 text-sm font-black text-slate-300">//</span>

              <button
                type="button"
                onClick={() => setActiveTab('online_total')}
                className={`rounded-xl px-3.5 py-2 text-[11px] font-black uppercase tracking-wider transition ${
                  activeTab === 'online_total'
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'bg-orange-50 text-orange-700 hover:bg-orange-100'
                }`}
              >
                <span className="inline-flex items-center gap-1">
                  <Link2 size={12} /> Online total ({onlineComparativoGroups.total.length})
                </span>
              </button>
            </div>

          </div>

          {isOnlineTab && (
            <OnlinePricesAgent
              currentUser={currentUser}
              comparativoModels={activeOnlineModels}
              scopeLabel={activeOnlineLabel}
              embedded
            />
          )}

          {!isOnlineTab && (
            <>
          {hiddenColumnItems.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
              {hiddenColumnItems.map(c => {
                const colors = getComparativoColumnColors(c.key);
                return <button key={c.key} type="button"
                  title={'Restaurar coluna: ' + c.label}
                  aria-label={'Restaurar coluna: ' + c.label}
                  onClick={() => restoreColumn(c.key)}
                  style={{ backgroundColor: colors.header, color: colors.headerText || '#003366' }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-[10px] font-semibold hover:brightness-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
                  <span aria-hidden="true" className="text-xs font-bold">+</span>{c.label}
                </button>;
              })}
            </div>
          )}
          <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
            <div
              ref={topScrollRef}
              onScroll={() => syncHorizontalScroll('top')}
              className="comparativo-scroll h-5 w-full overflow-x-scroll overflow-y-hidden border-b border-slate-200 bg-slate-100"
            >
              <div style={{ width: totalTableWidth, minWidth: totalTableWidth }} className="h-1" />
            </div>

            <div
              ref={tableScrollRef}
              onScroll={() => syncHorizontalScroll('table')}
              className="comparativo-scroll w-full overflow-x-scroll overflow-y-auto rounded-xl pb-3"
              style={{
                scrollbarGutter: 'stable both-edges',
                height: tableViewportHeight,
                minHeight: 220,
                maxHeight: 'calc(100vh - 180px)',
              }}
            >
              {columns.length > 0 ? <table style={tableWidthStyle} className="table-fixed border-separate border-spacing-0 bg-white text-xs">
                <colgroup>{columns.map(c => <col key={c.key} style={getColumnStyle(c.key)}/>)}</colgroup>
                <thead className="sticky top-0 z-30">
                  <tr>{groups.map(g => <th key={g.name} colSpan={g.count}
                    style={{ backgroundColor: COMPARATIVO_GROUP_COLORS[g.name] || '#D9D9D9', color: '#003366' }}
                    className="border-r border-b border-slate-400 px-2 py-2 text-center text-[11px] font-bold">{g.name}</th>)}</tr>
                  <tr>{columns.map(c => {
                    const colors = getComparativoColumnColors(c.key);
                    return <th key={c.key} scope="col" style={{ ...getColumnStyle(c.key), backgroundColor: colors.header, color: colors.headerText || '#003366' }}
                      className={`border-b border-r border-slate-400 py-2 pl-1.5 pr-2.5 text-[10px] font-bold ${c.key==='descricao' ? 'sticky left-0 z-40' : 'relative'}`}>
                      <div className="flex items-start gap-0.5">
                        <button type="button" className="min-w-0 flex-1 break-words text-left leading-tight"
                          title="Clique para ordenar; terceiro clique restaura a ordem original"
                          onClick={() => setSortBy(v => v?.key===c.key ? (v.dir===1 ? null : {key:c.key,dir:1}) : {key:c.key,dir:-1})}>{c.label} {sortBy?.key===c.key ? sortBy.dir===1 ? '↑' : '↓' : ''}</button>
                        <button type="button" title={'Ocultar coluna: ' + c.label} aria-label={'Ocultar coluna: ' + c.label}
                          onClick={() => hideColumn(c.key)}
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-current text-xs font-bold leading-none opacity-70 hover:opacity-100 focus-visible:outline focus-visible:outline-2">−</button>
                      </div>
                      <div title="Arraste para ajustar a largura" onMouseDown={e=>startColumnResize(c.key,e)} className="absolute right-0 top-0 h-full w-2 cursor-col-resize"/>
                    </th>;
                  })}</tr>
                </thead>
                <tbody>{sortedRows.map(row => <tr key={row.rowKey} className={`group ${draggedRowKey===row.rowKey?'opacity-50':''}`} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();moveRowBefore(e.dataTransfer.getData('text/plain'),row.rowKey);setDraggedRowKey(null);setSortBy(null);}}>
                  {columns.map(c=>{
                    const value=getValue(row,c.key);
                    const colors = getComparativoColumnColors(c.key);
                    const margemBaixa = (c.key === 'margemPrice' || c.key === 'margemCustoPriceList') && typeof value === 'number' && value < 0.25;
                    const diferenca = c.key === 'differenceCheapest' && typeof value === 'number' ? value : null;
                    const backgroundColor = margemBaixa ? '#FFC7CE' : diferenca !== null ? (diferenca < 0 ? '#FFC7CE' : '#C6EFCE') : colors.body || '#FFFFFF';
                    const color = margemBaixa ? '#9C0006' : diferenca !== null ? (diferenca < 0 ? '#9C0006' : '#006100') : colors.bodyText || '#003366';
                    return <td key={c.key} style={{ ...getColumnStyle(c.key), backgroundColor, color }}
                      className={`border-b border-r border-slate-300 px-2 py-1.5 whitespace-nowrap overflow-hidden text-right tabular-nums ${margemBaixa || c.key==='precoPromocional' ? 'font-bold' : ''} ${c.key==='descricao'?'sticky left-0 z-20 text-left font-semibold':''}`}>
                      {c.key==='descricao' ? <div className="flex items-center gap-2"><span draggable onDragStart={e=>{setDraggedRowKey(row.rowKey);e.dataTransfer.setData('text/plain',row.rowKey)}} onDragEnd={()=>setDraggedRowKey(null)} className="cursor-grab text-slate-400">⋮⋮</span><input aria-label="Incluir produto" type="checkbox" checked={row.isSelected} onChange={()=>toggleRowSelected(row.rowKey)}/><span className="truncate" title={row.descricao}>{row.descricao}</span></div>
                      : c.edit ? <input key={String(value)} aria-label={c.label+' '+row.descricao} title={c.key==='precoSamsungPriceList'?row.origemPriceList:c.label} type="text" inputMode={c.kind==='qty'?'numeric':'decimal'}
                          defaultValue={formatEditableValue(value,c.kind)}
                          onFocus={e=>e.currentTarget.select()}
                          onBlur={e=>{
                            const original = formatEditableValue(value,c.kind);
                            const raw = e.currentTarget.value;
                            // Só visualizar a célula não arredonda o dado nem elimina a origem histórica.
                            if (raw === original) return;
                            if (!updateValue(row.rowKey,c.key,raw,c.kind)) {
                              e.currentTarget.value = original;
                              setErrorMsg('Valor inválido em '+c.label+' de '+row.descricao+'. A alteração não foi aplicada.');
                            } else {
                              const parsed = parseEditableValue(raw,c.kind);
                              const nextValue = parsed === null
                                ? (c.kind==='qty' || c.key==='sugestaoSsg' ? null : 0)
                                : c.kind==='pct' ? parsed/100 : parsed;
                              e.currentTarget.value = formatEditableValue(nextValue,c.kind);
                            }
                          }}
                          onKeyDown={e=>{
                            if(e.key==='Escape'){ e.currentTarget.value=formatEditableValue(value,c.kind);e.currentTarget.blur(); }
                            if(e.key==='Enter')e.currentTarget.blur();
                          }}
                          placeholder="—" className="w-full rounded border border-slate-400/60 bg-transparent px-1 py-1 text-right text-inherit focus:border-blue-600 focus:outline-none"/>
                      : <span title={display(value,c.kind)} className="block truncate">{display(value,c.kind)}</span>}
                    </td>;
                  })}
                </tr>)}
                {(!sortedRows.length || loading) && <tr><td colSpan={columns.length} className="p-12 text-center text-slate-400">{loading?'Processando dados…':'Importe cartas PDF ou a nova planilha de comparativo.'}</td></tr>}
                </tbody>
                <tfoot><tr className="bg-[#D9D9D9] text-[#003366]">{columns.map(c=>{
                  const values=sortedRows.map(r=>getValue(r,c.key));
                  const numeric=values.filter((v):v is number=>typeof v==='number'&&Number.isFinite(v));
                  const sum=['money','qty'].includes(c.kind) && !['custoMedioEstoque','novoCustoMedio'].includes(c.key) && numeric.length===values.length && numeric.length ? numeric.reduce((a,b)=>a+b,0):null;
                  return <td key={c.key} className={`border-r border-slate-400 px-2 py-2 text-right text-[10px] font-bold ${c.key==='descricao'?'sticky left-0 bg-[#D9D9D9] text-left':''}`}>{c.key==='descricao'?'TOTAL':display(sum,c.kind)}</td>;
                })}</tr></tfoot>
              </table> : <div className="p-12 text-center text-sm text-slate-500">Todas as colunas estão ocultas. Use os botões + acima para restaurá-las.</div>}
            </div>

            <div
              role="separator"
              aria-orientation="horizontal"
              title="Arraste para aumentar ou diminuir a altura do comparativo"
              onMouseDown={startTableHeightResize}
              onDoubleClick={() => setTableViewportHeight(460)}
              className="group flex h-4 cursor-row-resize select-none items-center justify-center border-t border-slate-100 bg-slate-50/80 hover:bg-slate-100"
            >
              <div className="flex items-center gap-2 text-[9px] font-black uppercase tracking-[0.16em] text-slate-400 group-hover:text-slate-600">
                <span className="h-[2px] w-10 rounded-full bg-slate-300" />
                <span>↕ Ajustar altura</span>
                <span className="h-[2px] w-10 rounded-full bg-slate-300" />
              </div>
            </div>
          </div>

          {filteredIgnoredRows.length > 0 && (
            <div className="mt-3 rounded-2xl border border-orange-300 bg-orange-50/90 shadow-sm">
              <div className={`flex flex-wrap items-center justify-between gap-2 bg-orange-100/95 px-3 py-2 ${showIgnoredRows ? 'rounded-t-2xl border-b border-orange-200' : 'rounded-2xl'}`}>
                <div className="min-w-0">
                  <h3 className="text-xs font-black uppercase tracking-[0.18em] text-orange-800">Campo desconsiderados</h3>
                  <p className="mt-0.5 text-[11px] font-semibold text-orange-700">
                    Aparelhos presentes na carta, mas fora do comparativo principal, do Excel e do envio para análise.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-white px-3 py-1 text-[11px] font-black text-orange-700 shadow-sm">
                    {filteredIgnoredRows.length} itens
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowIgnoredRows((current) => !current)}
                    className="inline-flex items-center gap-2 rounded-lg border border-orange-300 bg-white px-3 py-1.5 text-[10px] font-black uppercase tracking-wider text-orange-700 shadow-sm transition hover:bg-orange-50"
                  >
                    <span>{showIgnoredRows ? 'Recolher' : 'Ver itens'}</span>
                    <span className="text-sm leading-none">{showIgnoredRows ? '▴' : '▾'}</span>
                  </button>
                </div>
              </div>

              {showIgnoredRows && (
              <div className="comparativo-scroll w-full overflow-x-auto p-2">
                <table className="w-full min-w-[1320px] table-fixed border-separate border-spacing-0 overflow-hidden rounded-xl bg-white text-[11px]">
                  <thead>
                    <tr className="bg-orange-100 text-[10px] font-black uppercase tracking-[0.12em] text-orange-900">
                      <th className="w-[320px] border-b border-orange-200 px-3 py-2 text-left">Produto</th>
                      <th className="w-[110px] border-b border-orange-200 px-2 py-2 text-right">Preço<br />Samsung</th>
                      <th className="w-[110px] border-b border-orange-200 px-2 py-2 text-right">Preço<br />Telecel</th>
                      <th className="w-[120px] border-b border-orange-200 px-2 py-2 text-right">Total<br />Desconto</th>
                      <th className="w-[150px] border-b border-orange-200 px-2 py-2 text-right">Preço<br />Promocional</th>
                      <th className="w-[90px] border-b border-orange-200 px-2 py-2 text-right">Qtd.<br />Est.</th>
                      <th className="w-[130px] border-b border-orange-200 px-2 py-2 text-right">Custo<br />Médio</th>
                      <th className="w-[110px] border-b border-orange-200 px-2 py-2 text-right">Margem<br />Price</th>
                      <th className="w-[120px] border-b border-orange-200 px-2 py-2 text-right">Oferta<br />Atual</th>
                      <th className="w-[95px] border-b border-orange-200 px-2 py-2 text-center">Status</th>
                      <th className="w-[150px] border-b border-orange-200 px-2 py-2 text-center">Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredIgnoredRows.map((row, idx) => {
                      const margemPriceProblem = row.margemPrice !== null && row.margemPrice < 0.25;
                      return (
                        <tr key={row.rowKey} className={idx % 2 === 0 ? 'bg-white' : 'bg-orange-50/40'}>
                          <td className="border-b border-orange-100 px-3 py-2 font-black uppercase text-slate-900">
                            <div className="truncate uppercase" title={(row.descricao || '').toUpperCase()}>{(row.descricao || '').toUpperCase()}</div>
                            <div className="mt-0.5 text-[10px] font-semibold normal-case text-orange-700">
                              {row.origemDados?.startsWith('Categoria da carta sem fator')
                                ? row.origemDados
                                : 'Desconsiderado — não entra no comparativo, Excel ou envio para análise.'}
                            </div>
                          </td>
                          <td className="whitespace-nowrap border-b border-orange-100 px-2 py-2 text-right font-semibold text-slate-700">{formatMoney(row.precoSamsung)}</td>
                          <td className="whitespace-nowrap border-b border-orange-100 px-2 py-2 text-right font-semibold text-slate-700">{formatMoney(row.precoTelecel)}</td>
                          <td className="whitespace-nowrap border-b border-orange-100 bg-orange-100/70 px-2 py-2 text-right font-black text-orange-800">{formatMoney(row.totalDesconto)}</td>
                          <td className="whitespace-nowrap border-b border-orange-100 bg-amber-100/80 px-2 py-2 text-right font-black text-amber-950">{formatMoney(row.precoPromocional)}</td>
                          <td className="border-b border-orange-100 px-2 py-2 text-right font-black text-slate-700">{formatNumber(row.qtdEstoque)}</td>
                          <td className="whitespace-nowrap border-b border-orange-100 px-2 py-2 text-right text-slate-700">{formatMoney(row.custoMedioEstoque)}</td>
                          <td className={`whitespace-nowrap border-b border-orange-100 px-2 py-2 text-right font-black ${margemPriceProblem ? 'bg-red-500 text-white ring-1 ring-inset ring-red-600' : 'text-slate-700'}`}>{formatPercent(row.margemPrice)}</td>
                          <td className="whitespace-nowrap border-b border-orange-100 px-2 py-2 text-right font-semibold text-slate-700">{formatMoney(row.ofertaAtual)}</td>
                          <td className="whitespace-nowrap border-b border-orange-100 px-2 py-2 text-center font-black text-slate-700">{row.status || '-'}</td>
                          <td className="border-b border-orange-100 px-2 py-2 text-center">
                            <button
                              type="button"
                              onClick={() => toggleRowSelected(row.rowKey)}
                              className="rounded-lg bg-orange-600 px-3 py-1.5 text-[10px] font-black uppercase text-white shadow-sm hover:bg-orange-700"
                            >
                              Restaurar
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
            </div>
          )}
            </>
          )}
        </div>
      </div>

      </div>

      {showCompareModal && pendingData && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/55 p-4">
          <div className="w-full max-w-[520px] rounded-[28px] border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="mb-5">
              <h3 className="text-xl font-black uppercase tracking-tight text-slate-900">
                Qual comparativo tratar?
              </h3>
              <p className="mt-2 text-sm text-slate-500">
                Escolha uma opção para separar os produtos com ofertas e gerar a aba de produtos sem ofertas.
              </p>
            </div>

            <div className="space-y-3">
              {([
                ['TODAS', 'Todas as campanhas', 'Rebate + Trade In + Bogo + SIP'],
                ['REBATE_TRADEIN', 'Rebate e Trade In', 'Cartas Rebate Sell Out + Voucher / Trade In'],
                ['BOGO', 'Bogo', 'Cartas Bundle / Bogo'],
                ['SIP', 'SIP', 'Cartas SIP'],
              ] as Array<[ComparativoKind, string, string]>).map(([value, title, description]) => {
                const count = pendingData.pdfItems.filter((item) => value === 'TODAS' ? !!getCampaignKind(item) : getCampaignKind(item) === value).length;

                return (
                  <label
                    key={value}
                    className={`flex cursor-pointer items-center justify-between gap-4 rounded-2xl border p-4 transition ${
                      compareKindDraft === value
                        ? 'border-slate-900 bg-slate-50 shadow-sm'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="radio"
                        name="comparativo-kind"
                        checked={compareKindDraft === value}
                        onChange={() => setCompareKindDraft(value)}
                        className="mt-1 h-4 w-4 text-slate-900 focus:ring-slate-900"
                      />
                      <div>
                        <div className="text-sm font-black uppercase tracking-wide text-slate-900">{title}</div>
                        <div className="mt-1 text-xs text-slate-500">{description}</div>
                      </div>
                    </div>

                    <div className="rounded-full bg-slate-100 px-3 py-1 text-xs font-black text-slate-700">
                      {count} itens
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCompareModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-black text-slate-600 hover:bg-slate-50"
              >
                Cancelar
              </button>

              <button
                type="button"
                onClick={() => applyComparativoKind(compareKindDraft)}
                className="rounded-xl bg-slate-900 px-5 py-2 text-sm font-black text-white shadow-sm hover:bg-slate-800"
              >
                Gerar comparativo
              </button>
            </div>
          </div>
        </div>
      )}


      {showFlowSendModal && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-xl rounded-[26px] border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="mb-5">
              <h3 className="text-lg font-black uppercase tracking-tight text-slate-900">
                Qual comparativo você quer enviar?
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                O relatório será enviado para o Fluxo Comparativo como <strong>Em análise</strong>. Depois disso, a validação fica com a presidência.
              </p>
            </div>

            <label className="mb-2 block text-[11px] font-black uppercase tracking-widest text-slate-500">
              Comparativo
            </label>
            <div className="mb-4 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-start gap-3">
                <input type="radio" checked readOnly className="mt-1" />
                <div className="min-w-0 flex-1">
                  <input
                    value={flowTitleDraft}
                    onChange={(event) => setFlowTitleDraft(event.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-900 outline-none focus:border-slate-400"
                  />
                  <div className="mt-2 text-xs text-slate-500">
                    Tipo: <strong>{pendingData ? getComparativoKindLabel(selectedComparativoKind) : "Comparativo Samsung (Excel)"}</strong> · Com ofertas: <strong>{rows.filter((row) => row.hasOferta && row.isSelected).length}</strong> · Sem ofertas: <strong>{rows.filter((row) => !row.hasOferta && row.isSelected).length}</strong>
                  </div>
                </div>
              </div>
            </div>

            {flowSendMsg && (
              <div className={`mb-4 rounded-2xl border p-3 text-sm font-semibold ${flowSendMsg.includes('sucesso') ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
                {flowSendMsg}
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => setShowFlowSendModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-black uppercase text-slate-600 hover:bg-slate-50"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={sendSelectedComparativoToFlow}
                disabled={sendingToFlow}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-black uppercase text-white shadow-sm hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {sendingToFlow ? 'Enviando...' : 'Enviar'}
              </button>
            </div>
          </div>
        </div>
      )}


      {showOnlinePricesModal && (
        <div className="fixed inset-0 z-[100] bg-slate-950/70 p-4 backdrop-blur-sm">
          <div className="mx-auto flex h-full max-w-[1500px] flex-col overflow-hidden rounded-3xl bg-slate-50 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
              <div>
                <h2 className="text-lg font-black uppercase text-slate-900">Online</h2>
                <p className="mt-0.5 text-[11px] font-semibold text-slate-500">
                  Base do Google Sheets filtrada pelos modelos das cartas do comparativo.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOnlinePricesModal(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              <OnlinePricesAgent
                currentUser={currentUser}
                comparativoModels={onlineComparativoGroups.total}
                scopeLabel="Online total"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
