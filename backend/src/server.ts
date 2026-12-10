import 'dotenv/config';
import express, { Request, Response } from 'express';
import cors from 'cors';
import { PrismaClient } from '@prisma/client';
import fs from 'fs';
import crypto from 'crypto';
import csv from 'csv-parser';
import * as XLSX from 'xlsx';
import {
  calcularComparativo,
  targetKeys
} from './modules/comparativos/comparativoCalculos';
import { open } from 'sqlite';
import bcrypt from 'bcryptjs';
import sqlite3 from 'sqlite3';
import path from 'path';
import https from 'https';
import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import clarkRoutes from './modules/clark/clark.routes'; //IMPORT ROTAS DA CLARK
import rhRoutes from './modules/rh/rh.routes'; 
import inventoryAuditRoutes from './modules/inventoryAudit/inventoryAudit.routes';
import productMasterRoutes from './modules/productMaster/productMaster.routes';
import { createMetasRoutes } from './modules/metas/metas.routes';
import { issueMetasToken, readMetasToken, verifyMetasToken } from './modules/metas/metas.session';
import { resolveMenuProfile, isSamsungAnalyst } from './modules/security/menuProfiles';
import { createTimRoutes } from './modules/tim/tim.routes';
import { createPushRoutes } from './modules/notifications/push.routes';
import { cacheWriteBarrier, samsungReadCache } from './modules/performance/readCache';
import { refreshProductMaster, resolveProductMaster } from './modules/productMaster/productMaster.service';
import { recordProductMasterIssue } from './modules/productMaster/productMasterIssues.service';
import { matchNotebook, parseNotebookIdentity } from './modules/pontoPedido/pontoPedidoDeviceMatch';
import { google } from 'googleapis';
import { spawn } from 'child_process';
import os from 'os';
import { contractRoutes } from './modules/clark/contracts/contract.routes'; // A rota da nova IA de contrato - claude
import multer from 'multer';
import {
  analisarPrecosOnlineController,
  baixarRelatorioPrecosOnlineController,
  listarHistoricoPrecosOnlineController,
  obterUltimaConsultaPrecosOnlineController,
} from './modules/clark/onlinePrices/onlinePrices.controller';

dotenv.config();

//Bloco para enviar as informações ao RH//
const SCOPES = ['https://www.googleapis.com/auth/drive'];
const ROOT_FOLDER_ID = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '1EYs0wRUwLfMuDssbts6nSDocH35jhmeb';

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI;
const GOOGLE_REFRESH_TOKEN = process.env.GOOGLE_REFRESH_TOKEN;

if (!GOOGLE_CLIENT_ID) {
  throw new Error('GOOGLE_CLIENT_ID não configurado.');
}

if (!GOOGLE_CLIENT_SECRET) {
  throw new Error('GOOGLE_CLIENT_SECRET não configurado.');
}

if (!GOOGLE_REDIRECT_URI) {
  throw new Error('GOOGLE_REDIRECT_URI não configurado.');
}

if (!GOOGLE_REFRESH_TOKEN) {
  throw new Error('GOOGLE_REFRESH_TOKEN não configurado.');
}

const oauth2Client = new google.auth.OAuth2(
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_REDIRECT_URI
);

oauth2Client.setCredentials({
  refresh_token: GOOGLE_REFRESH_TOKEN,
});

const drive = google.drive({
  version: 'v3',
  auth: oauth2Client,
});

async function getOrCreateFolder(name: string, parentId: string): Promise<string> {
  const safeName = String(name || '').trim();

  if (!safeName) {
    throw new Error('Nome da pasta não informado.');
  }

  if (!parentId) {
    throw new Error(`Parent ID não informado para a pasta "${safeName}".`);
  }

  const escapedName = safeName.replace(/'/g, "\\'");

  const res = await drive.files.list({
    q: `name = '${escapedName}' and '${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: 'files(id, name)',
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });

  const existingFolderId = res.data.files?.[0]?.id;

  if (existingFolderId) {
    return existingFolderId;
  }

  const folder = await drive.files.create({
    requestBody: {
      name: safeName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    },
    fields: 'id',
    supportsAllDrives: true,
  });

  const createdFolderId = folder.data.id;

  if (!createdFolderId) {
    throw new Error(`Google Drive não retornou ID ao criar a pasta "${safeName}".`);
  }

  return createdFolderId;
}

function getRhMonthFolderName(date = new Date()): string {
  const month = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
  })
    .format(date)
    .toUpperCase();

  const year = date.getFullYear();

  return `${month} ${year}`;
}

function normalizeDriveFolderName(value: any, fallback: string): string {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();

  return text || fallback;
}

async function getOrCreateRhDrivePath(params: {
  storeName: string;
  collaboratorName: string;
}) {
  const monthName = getRhMonthFolderName();

  const safeStoreName = normalizeDriveFolderName(
    params.storeName,
    'LOJA NÃO INFORMADA'
  );

  const safeCollaboratorName = normalizeDriveFolderName(
    params.collaboratorName,
    'COLABORADOR NÃO INFORMADO'
  );

  const monthFolderId = await getOrCreateFolder(monthName, ROOT_FOLDER_ID);
  const storeFolderId = await getOrCreateFolder(safeStoreName, monthFolderId);
  const collaboratorFolderId = await getOrCreateFolder(
    safeCollaboratorName,
    storeFolderId
  );

  return {
    monthName,
    monthFolderId,
    storeFolderId,
    collaboratorFolderId,
  };
}

//////////////////////////// FIM DO BLOCO DO ENVIO DAS DOCUMENTAÇÕES AO RH   //////////////

//// BLOCO CLARK ANALITICA DE PREÇOS ////

const uploadOnlinePrices = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024,
  },
});

/// BLOCO CLARK ANALITICA DE PREÇOS ////

const uploadSolicitacao = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8 MB
});

const mailTransporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD,
  },
});

if (process.env.NODE_ENV === 'production') {
  mailTransporter.verify()
    .then(() => console.log('📧 SMTP Gmail pronto para envio'))
    .catch((err) => {
      console.warn('⚠️ SMTP Gmail não validou no startup:', {
        code: err?.code,
        command: err?.command,
        message: err?.message,
      });
    });
} else {
  console.log('ℹ️ Verificação SMTP ignorada em ambiente local/dev.');
}
  

// --- CONFIGURAÇÃO CENTRALIZADA DE CAMINHOS (CORREÇÃO) ---
const ROOT_DIR = process.cwd(); 

// Define a pasta do banco (Render vs Local)
const DATABASE_DIR = process.env.RENDER 
    ? '/var/data'  // <--- Caminho fixo no banco de dados do render
    : path.join(ROOT_DIR, 'database');

// Garante que a pasta existe
if (!fs.existsSync(DATABASE_DIR)) {
    try { fs.mkdirSync(DATABASE_DIR, { recursive: true }); } catch(e) {}
}

// DEFINIÇÃO DAS VARIÁVEIS DE CAMINHO - VARIÁVIES DE CAMINHO 
const GLOBAL_DB_PATH = path.join(DATABASE_DIR, 'samsung_vendas.db');
const SAMSUNG_DB_PATH = GLOBAL_DB_PATH; // Cria um "apelido" para funcionar nas rotas novas e antigas
const BESTFLOW_DB_PATH = path.join(DATABASE_DIR, 'bestflow.db');
// Constantes para compras - para verificar se as compras feitas estão no sistema 
const COMPRAS_DB_DIR = path.join(DATABASE_DIR, 'compras');
const COMPRAS_DB_PATH = path.join(COMPRAS_DB_DIR, 'compras_imei_ano_atual.db');
const LOCAL_SALES_DB_CANDIDATES = [
  path.join(ROOT_DIR, 'relatorio_vendas_consolidado.db'),
  path.join(DATABASE_DIR, 'relatorio_vendas_consolidado.db'),
  path.join(DATABASE_DIR, 'vendas', 'relatorio_vendas_consolidado.db'),
];

// ✅ NOVO: DB ANUAL SEPARADO
const ANUAL_DB_PATH = path.join(DATABASE_DIR, 'samsung_vendas_anuais.db');

console.log("📂 Banco Vendas:", GLOBAL_DB_PATH);
console.log("📂 Banco BestFlow:", BESTFLOW_DB_PATH);

// =======================================================
// 📅 PERÍODO OFICIAL DO PAINEL MENSAL (HORÁRIO DE BRASÍLIA)
// =======================================================
function getBrazilTodayIso(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());

  const values: Record<string, string> = {};

  for (const part of parts) {
    if (part.type !== 'literal') {
      values[part.type] = part.value;
    }
  }

  return `${values.year}-${values.month}-${values.day}`;
}

function getCurrentMonthRange() {
  const today = getBrazilTodayIso();

  return {
    startDate: `${today.slice(0, 7)}-01`,
    endDate: today,
  };
}

function normalizeCurrentMonthRange(startRaw?: any, endRaw?: any) {
  const current = getCurrentMonthRange();
  const isoPattern = /^\d{4}-\d{2}-\d{2}$/;
  const monthPrefix = current.startDate.slice(0, 7);

  let startDate = String(startRaw || '');
  let endDate = String(endRaw || '');

  if (!isoPattern.test(startDate) || !startDate.startsWith(monthPrefix)) {
    startDate = current.startDate;
  }

  if (!isoPattern.test(endDate) || !endDate.startsWith(monthPrefix)) {
    endDate = current.endDate;
  }

  if (startDate < current.startDate) {
    startDate = current.startDate;
  }

  if (endDate > current.endDate) {
    endDate = current.endDate;
  }

  if (startDate > endDate) {
    return current;
  }

  return { startDate, endDate };
}

// ----------------------------------------------------
// INICIALIZAÇÃO DAS TABELAS (MANTIDA)
const dbInit = new sqlite3.Database(GLOBAL_DB_PATH);
dbInit.serialize(() => {
    // 1. Cria tabela de Vendas
    dbInit.run(`
        CREATE TABLE IF NOT EXISTS vendas (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            data_emissao TEXT, nome_vendedor TEXT, descricao TEXT,
            quantidade REAL, total_liquido REAL, cnpj_empresa TEXT,
            familia TEXT, regiao TEXT
        )
    `);

    // 2. Cria tabela de KPIs
    dbInit.run(`
        CREATE TABLE IF NOT EXISTS vendedores_kpi (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            loja TEXT, vendedor TEXT, fat_atual REAL, tendencia REAL,
            fat_anterior REAL, crescimento REAL, seguros REAL, pa REAL,
            qtd REAL, ticket REAL, regiao TEXT, pct_seguro REAL
        )
    `);
    
       
    // 4. Tabela de Inputs Manuais (Faturado, Sugestão, Pedido)
    dbInit.run(`
        CREATE TABLE IF NOT EXISTS sugestao_compras_manual (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            modelo TEXT,
            regiao_aba TEXT, -- Ex: 'DF_GO', 'MG', 'NE'
            faturado INTEGER DEFAULT 0,
            sugestao_coordenador INTEGER DEFAULT 0,
            pedido_rufino INTEGER DEFAULT 0,
            UNIQUE(modelo, regiao_aba)
        )
    `);

    // 5. Tabela de Compras Pendentes (Vem do Google Sheets futuramente)
    dbInit.run(`
        CREATE TABLE IF NOT EXISTS compras_pendentes (
            modelo TEXT PRIMARY KEY,
            quantidade_pendente INTEGER DEFAULT 0
        )
    `);
    // ---------------------------------------------
    // --- [NOVO] TABELAS PARA HISTÓRICO ANUAL ---
    dbInit.run(`
        CREATE TABLE IF NOT EXISTS vendas_anuais (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            data_emissao TEXT, nome_vendedor TEXT, descricao TEXT,
            quantidade REAL, total_liquido REAL, cnpj_empresa TEXT,
            familia TEXT, regiao TEXT
        )
    `);

    dbInit.run(`
        CREATE TABLE IF NOT EXISTS vendedores_anuais (
            loja TEXT, vendedor TEXT, fat_atual REAL, tendencia REAL,
            fat_anterior REAL, crescimento REAL, pa REAL, ticket REAL,
            qtd REAL, regiao TEXT, pct_seguro REAL, seguros REAL
        )
    `);

      dbInit.run(`
    CREATE TABLE IF NOT EXISTS vendas_detalhadas_imei (
        data_emissao TEXT,
        nota_fiscal TEXT,
        nome_fantasia TEXT,
        cnpj_empresa TEXT,
        nome_vendedor TEXT,
        codigo_produto TEXT,
        referencia TEXT,
        descricao TEXT,
        categoria TEXT,
        imei TEXT,
        quantidade REAL,
        total_liquido REAL,
        regiao TEXT
    )
`);


    console.log("📦 Tabelas do Banco de Dados Garantidas!");
});

const anualInit = new sqlite3.Database(ANUAL_DB_PATH);
anualInit.serialize(() => {
  anualInit.run(`
    CREATE TABLE IF NOT EXISTS vendas_anuais_raw (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nota_fiscal TEXT,
      cancelado TEXT,
      tipo_transacao TEXT,
      natureza_operacao TEXT,
      data_emissao TEXT,
      nome_vendedor TEXT,
      codigo_produto TEXT,
      referencia TEXT,
      descricao TEXT,
      categoria TEXT,
      imei TEXT,
      quantidade REAL,
      total_liquido REAL,
      qtd_real REAL,
      total_real REAL,
      categoria_real TEXT,
      loja TEXT,
      regiao TEXT,
      ano INTEGER,
      mes INTEGER,
      cnpj_empresa TEXT
    )
  `);

  anualInit.run(`
    CREATE TABLE IF NOT EXISTS vendas_anuais (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data_emissao TEXT,
      ano INTEGER,
      mes INTEGER,
      loja TEXT,
      cnpj_empresa TEXT,
      nome_vendedor TEXT,
      descricao TEXT,
      familia TEXT,
      regiao TEXT,
      quantidade REAL,
      total_liquido REAL
    )
  `);

  anualInit.run(`
    CREATE TABLE IF NOT EXISTS seguros_anuais (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data_emissao TEXT,
      ano INTEGER,
      mes INTEGER,
      loja TEXT,
      cnpj_empresa TEXT,
      nome_vendedor TEXT,
      descricao TEXT,
      regiao TEXT,
      qtd REAL,
      premio REAL,
      nf TEXT
    )
  `);

  anualInit.run(`
    CREATE TABLE IF NOT EXISTS agg_lojas_mensal (
      ano INTEGER,
      mes INTEGER,
      loja TEXT,
      cnpj_empresa TEXT,
      regiao TEXT,
      vendas_total REAL,
      vendas_qtd REAL,
      seguros_total REAL,
      seguros_qtd REAL,
      PRIMARY KEY (ano, mes, loja)
    )
  `);

  anualInit.run(`
    CREATE TABLE IF NOT EXISTS agg_vendedores_mensal (
      ano INTEGER,
      mes INTEGER,
      loja TEXT,
      cnpj_empresa TEXT,
      regiao TEXT,
      vendedor TEXT,
      vendas_total REAL,
      vendas_qtd REAL,
      seguros_total REAL,
      seguros_qtd REAL,
      PRIMARY KEY (ano, mes, loja, vendedor)
    )
  `);

  console.log("📦 Tabelas ANUAIS garantidas!");
});

// Adiciona um limite no banco de dados, para aceitar os COMPARATIVOS.
const app = express();
const prisma = new PrismaClient();

const allowedOrigins = [
  'https://telefluxo.telecelcelular.com.br',
  'https://www.telefluxo.telecelcelular.com.br',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:3000',
];

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (origin && allowedOrigins.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
  } else {
    res.header('Access-Control-Allow-Origin', '*');
  }

  res.header('Vary', 'Origin');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.header(
    'Access-Control-Allow-Headers',
    'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-User-Id'
  );
  res.header('Access-Control-Allow-Credentials', 'false');

  res.header(
  'Access-Control-Expose-Headers',
  'Content-Disposition, X-Telefluxo-Report-Fallback'
  );

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});

app.use(cors({
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Origin',
    'X-Requested-With',
    'Content-Type',
    'Accept',
    'Authorization',
    'X-User-Id',
  ],
  credentials: false,
  exposedHeaders: [
  'Content-Disposition',
  'X-Telefluxo-Report-Fallback',
  ],
}));

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));

// PERFORMANCE - INVALIDAÇÃO AUTOMÁTICA DO CACHE
app.use(cacheWriteBarrier);

// OPERAÇÃO TIM
app.use('/api/tim', createTimRoutes({
    prisma,
    dbPath: path.join(DATABASE_DIR, 'tim_operacao.db')
}));

// NOTIFICAÇÕES PUSH — SAMSUNG E TIM

app.use('/api/notifications', createPushRoutes({
  prisma,
  databaseDir: DATABASE_DIR,
  timDbPath: path.join(DATABASE_DIR, 'tim_operacao.db'),

  getSamsungDaily: async (userId: string, date: string) => {
    const { rows, source } = await homeLoadSalesRows({
      userId,
      startDate: date,
      endDate: date,
    });

    const byStore = new Map<string, number>();

    for (const row of rows) {
      if (String(row.data_emissao || '').slice(0, 10) !== date) {
        continue;
      }

      const store = homeStoreNameFromRow(row);

      byStore.set(
        store,
        (byStore.get(store) || 0) +
        homeToNumber(row.total_liquido)
      );
    }

    return {
      source,
      stores: Array.from(
        byStore,
        ([store, revenue]) => ({ store, revenue })
      ),
    };
  },
}));


app.use('/uploads', express.static(path.join(ROOT_DIR, 'uploads')));

if (process.env.RENDER) {
  app.use('/uploads/rh', express.static('/var/data/uploads/rh'));
}

// ============================================================================
// RECEBIMENTO CARTÃO / MOTOR STONE EM PYTHON
// ============================================================================

const recebimentoCartaoTempDir = path.join(os.tmpdir(), 'telefluxo-recebimento-cartao');

if (!fs.existsSync(recebimentoCartaoTempDir)) {
  fs.mkdirSync(recebimentoCartaoTempDir, { recursive: true });
}

const uploadRecebimentoCartao = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, recebimentoCartaoTempDir);
    },
    filename: (_req, file, cb) => {
      const originalName = file.originalname || 'base-stone.xlsx';
      const safeName = originalName.replace(/[^\w.\-]+/g, '_');
      cb(null, `${Date.now()}-${crypto.randomUUID()}-${safeName}`);
    },
  }),
  limits: { fileSize: 80 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();

    if (!['.xlsb', '.xlsx', '.xlsm'].includes(ext)) {
      cb(new Error('Envie uma planilha .xlsb, .xlsx ou .xlsm.'));
      return;
    }

    cb(null, true);
  },
});

function getPythonCommand(): string {
  return process.env.PYTHON_BIN || process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

function runStoneRecebimentoEngine(filePath: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(ROOT_DIR, 'src', 'modules', 'finance', 'stone_recebimentos_engine.py');

    if (!fs.existsSync(scriptPath)) {
      reject(new Error(`Motor Python não encontrado em: ${scriptPath}`));
      return;
    }

    const child = spawn(getPythonCommand(), [scriptPath, filePath], {
      cwd: ROOT_DIR,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
      },
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (error) => {
      reject(error);
    });

    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr || stdout || `Motor Python finalizou com código ${code}.`));
        return;
      }

      try {
        const trimmed = stdout.trim();
        resolve(JSON.parse(trimmed));
      } catch (error: any) {
        reject(
          new Error(
            `Não foi possível ler o JSON do motor Python. ${error?.message || error}\nSTDOUT: ${stdout}\nSTDERR: ${stderr}`
          )
        );
      }
    });
  });
}

app.get('/api/financeiro/recebimento-cartao/ping', (_req: Request, res: Response) => {
  return res.json({
    ok: true,
    modulo: 'Recebimento Cartão',
    motor: 'Python Stone',
    timestamp: new Date().toISOString(),
  });
});

type RecebimentoCartaoPersistido = {
  ok: boolean;
  generatedAt: string;
  persistedAt: string;
  processedBy?: string;
  fileName?: string;
  resumo?: any;
  mensal?: any[];
  diario?: any[];
  descartadas?: any[];
  meta?: any;
};

function normalizeRole(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

async function canAccessRecebimentoCartao(userId: string): Promise<boolean> {
  if (!userId || userId === 'undefined' || userId === 'null') return false;

  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) return false;

  const role = normalizeRole(user.role);

  return Boolean(
    user.isAdmin ||
      ['ADMIN', 'ADM', 'CEO', 'DIRETOR', 'DIRETORIA', 'MASTER', 'SOCIO', 'SÓCIO'].includes(role)
  );
}

function getRecebimentoCartaoCacheDir(): string {
  const dir = path.join(DATABASE_DIR, 'financeiro');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getRecebimentoCartaoCachePath(): string {
  return path.join(getRecebimentoCartaoCacheDir(), 'recebimento-cartao-cache.json');
}

function readRecebimentoCartaoCache(): RecebimentoCartaoPersistido | null {
  const cachePath = getRecebimentoCartaoCachePath();

  if (!fs.existsSync(cachePath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(cachePath, 'utf8');
    return JSON.parse(raw) as RecebimentoCartaoPersistido;
  } catch (error) {
    console.warn('⚠️ Não consegui ler cache de recebimento cartão:', error);
    return null;
  }
}

function saveRecebimentoCartaoCache(payload: RecebimentoCartaoPersistido) {
  const cachePath = getRecebimentoCartaoCachePath();
  fs.writeFileSync(cachePath, JSON.stringify(payload, null, 2), 'utf8');
}

function deleteRecebimentoCartaoCache() {
  const cachePath = getRecebimentoCartaoCachePath();

  if (fs.existsSync(cachePath)) {
    fs.unlinkSync(cachePath);
  }
}

app.get('/api/financeiro/recebimento-cartao/ultimo', async (req: Request, res: Response) => {
  try {
    const userId = String(req.query.userId || '');

    const allowed = await canAccessRecebimentoCartao(userId);

    if (!allowed) {
      return res.status(403).json({
        ok: false,
        error: 'Acesso permitido apenas para usuários administrativos.',
      });
    }

    const data = readRecebimentoCartaoCache();

    return res.json({
      ok: true,
      hasData: Boolean(data),
      data,
    });
  } catch (error: any) {
    console.error('❌ Erro ao buscar último recebimento cartão:', error);

    return res.status(500).json({
      ok: false,
      error: error?.message || 'Erro ao buscar último recebimento cartão.',
    });
  }
});

app.delete('/api/financeiro/recebimento-cartao/ultimo', async (req: Request, res: Response) => {
  try {
    const userId = String(req.query.userId || '');

    const allowed = await canAccessRecebimentoCartao(userId);

    if (!allowed) {
      return res.status(403).json({
        ok: false,
        error: 'Acesso permitido apenas para usuários administrativos.',
      });
    }

    deleteRecebimentoCartaoCache();

    return res.json({
      ok: true,
      message: 'Resultado de recebimento cartão apagado com sucesso.',
    });
  } catch (error: any) {
    console.error('❌ Erro ao apagar recebimento cartão:', error);

    return res.status(500).json({
      ok: false,
      error: error?.message || 'Erro ao apagar recebimento cartão.',
    });
  }
});

app.post(
  '/api/financeiro/recebimento-cartao/processar',
  uploadRecebimentoCartao.single('file'),
  async (req: Request, res: Response) => {
    let tempPath = '';

    try {
      if (!req.file) {
        return res.status(400).json({
          ok: false,
          error: 'Nenhum arquivo foi enviado.',
        });
      }

      const userId = String(req.body?.userId || '');

      const allowed = await canAccessRecebimentoCartao(userId);

      if (!allowed) {
        return res.status(403).json({
          ok: false,
          error: 'Acesso permitido apenas para usuários administrativos.',
        });
}

      const originalName = req.file.originalname || 'base-stone.xlsx';
      tempPath = req.file.path;

      console.log('📥 Recebimento Cartão - arquivo chegou no backend:', {
        originalName,
        size: req.file.size,
        mimetype: req.file.mimetype,
        tempPath,
      });

      const result = await runStoneRecebimentoEngine(tempPath);

      const persistedResult: RecebimentoCartaoPersistido = {
        ...result,
        ok: true,
        fileName: originalName,
        persistedAt: new Date().toISOString(),
        processedBy: userId,
      };

      saveRecebimentoCartaoCache(persistedResult);

      return res.json(persistedResult);

      
    } catch (error: any) {
      console.error('❌ Erro ao processar recebimento cartão:', error);

      return res.status(500).json({
        ok: false,
        error: error?.message || 'Erro ao processar recebimento de cartão.',
      });
    } finally {
      if (tempPath) {
        fs.promises.unlink(tempPath).catch(() => undefined);
      }
    }
  }
);

// --- REGISTRO DE ROTAS DOS MÓDULOS ---
app.use('/api/clark', clarkRoutes);
app.use('/api/contracts', contractRoutes); // Injeção do módulo de análise de contratos
app.use('/api/rh', rhRoutes); // Aproveitei para garantir que a rota RH (importada na linha 19) também esteja registrada
app.use('/api/inventory-audit', inventoryAuditRoutes);
app.use('/api/product-master', productMasterRoutes);

// Pré-carrega a Base Mestre sem bloquear a inicialização do servidor.
refreshProductMaster().catch((error) => {
  console.warn(
    '⚠️ BASE_MESTRE não carregou no startup; o sistema seguirá com os métodos antigos.',
    error
  );
});

// ============================================================
// ✅ ROTAS DO HISTÓRICO ANUAL - CORRIGIDAS PARA FILTROS REAIS
// ============================================================


type AnnualStoreCompareRow = {
  ano: number;
  mes: number;
  loja: string;
  cnpj_empresa: string;
  regiao: string;
  venda_total: number;
  venda_qtd: number;
  seguro_total: number;
  seguro_qtd: number;
  seguro_disponivel: boolean;
};


function annualIsoDate(value: any): string {
  const raw = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}

function annualSqlText(value: any): string {
  return String(value ?? '').replace(/'/g, "''");
}

function annualNumber(value: any): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function annualNorm(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function annualStoreNameFromRow(row: any): string {
  const cnpj = String(row?.cnpj_empresa || row?.CNPJ_EMPRESA || '').replace(/\D/g, '');
  if (cnpj && LOJAS_MAP_GLOBAL[cnpj]) return LOJAS_MAP_GLOBAL[cnpj];

  const loja = String(row?.loja || row?.LOJA || '').trim();
  const lojaNorm = annualNorm(loja);
  return CORRECAO_NOMES_SERVER[lojaNorm] || loja || 'LOJA NÃO INFORMADA';
}

function annualRegionFromStore(loja: string, fallback = ''): string {
  const normalized = annualNorm(loja);

  const regionByStore: Record<string, string> = {
    'ARAGUAIA SHOPPING': 'GOIÁS',
    'BOULEVARD SHOPPING': 'DF',
    'BRASILIA SHOPPING': 'DF',
    'CONJUNTO NACIONAL': 'DF',
    'CONJUNTO NACIONAL QUIOSQUE': 'DF',
    'GOIANIA SHOPPING': 'GOIÁS',
    'IGUATEMI SHOPPING': 'DF',
    'JK SHOPPING': 'DF',
    'PARK SHOPPING': 'DF',
    'PATIO BRASIL': 'DF',
    'TAGUATINGA SHOPPING': 'DF',
    'TERRAÇO SHOPPING': 'DF',
    'TERRACO SHOPPING': 'DF',
    'TAGUATINGA SHOPPING QQ': 'DF',
    'UBERLÂNDIA SHOPPING': 'MINAS GERAIS',
    'UBERLANDIA SHOPPING': 'MINAS GERAIS',
    'UBERABA SHOPPING': 'MINAS GERAIS',
    'FLAMBOYANT SHOPPING': 'GOIÁS',
    'BURITI SHOPPING': 'GOIÁS',
    'PASSEIO DAS AGUAS': 'GOIÁS',
    'PORTAL SHOPPING': 'GOIÁS',
    'SHOPPING SUL': 'GOIÁS',
    'BURITI RIO VERDE': 'GOIÁS',
    'PARK ANAPOLIS': 'GOIÁS',
    'SHOPPING RECIFE': 'NORDESTE',
    'MANAIRA SHOPPING': 'NORDESTE',
    'IGUATEMI FORTALEZA': 'NORDESTE',
    'CD TAGUATINGA': 'CD',
    'PARTAGE': 'DF',
  };

  return annualNorm(fallback) || regionByStore[normalized] || 'SEM REGIÃO';
}

async function annualTableExists(db: any, tableName: string): Promise<boolean> {
  const row = await db.get(
    `SELECT name FROM sqlite_master WHERE type='table' AND name = ?`,
    [tableName]
  );

  return Boolean(row?.name);
}

function annualLowerRows(rows: any[]) {
  return (rows || []).map((row: any) => {
    const out: any = {};
    Object.keys(row || {}).forEach((key) => {
      out[key.toLowerCase()] = row[key];
    });
    return out;
  });
}

async function buildAnnualStoreCompareRows(params: {
  userId: string;
  yearA: number;
  yearB: number;
  month: number;
}): Promise<AnnualStoreCompareRow[]> {
  const securityFilter = await getSalesFilter(params.userId, 'vendas');
  const kpiSecurityFilter = await getSalesFilter(params.userId, 'kpi');
  const yearFilter = ` AND ano IN (${Number(params.yearA)}, ${Number(params.yearB)}) `;
  const monthFilter = params.month >= 1 && params.month <= 12 ? ` AND mes = ${Number(params.month)} ` : '';

  const map = new Map<string, AnnualStoreCompareRow>();

  const getKey = (row: any) => {
    const ano = Number(row.ano || 0);
    const mes = Number(row.mes || 0);
    const loja = annualStoreNameFromRow(row);
    const cnpj = String(row.cnpj_empresa || '').replace(/\D/g, '') || getCnpjByName(loja) || '';
    return `${ano}|${mes}|${cnpj || annualNorm(loja)}`;
  };

  const ensure = (row: any): AnnualStoreCompareRow => {
    const key = getKey(row);

    if (!map.has(key)) {
      const loja = annualStoreNameFromRow(row);
      const cnpj = String(row.cnpj_empresa || '').replace(/\D/g, '') || getCnpjByName(loja) || '';

      map.set(key, {
        ano: Number(row.ano || 0),
        mes: Number(row.mes || 0),
        loja,
        cnpj_empresa: cnpj,
        regiao: annualRegionFromStore(loja, row.regiao),
        venda_total: 0,
        venda_qtd: 0,
        seguro_total: 0,
        seguro_qtd: 0,
        seguro_disponivel: false,
      });
    }

    return map.get(key)!;
  };

  // Cada loja/mês recebe uma única fonte de seguro. Nunca somamos snapshots
  // concorrentes (seguros_anuais, agregados, RAW e KPI) para o mesmo período.
  type InsuranceCandidate = AnnualStoreCompareRow & { prioridade: number };
  const insuranceByStoreMonth = new Map<string, InsuranceCandidate>();
  const insuranceKey = (row: any) => getKey(row);

  const mergeInsurance = (rows: any[], prioridade: number) => {
    for (const row of rows || []) {
      const total = annualNumber(row.seguro_total);
      const qtd = annualNumber(row.seguro_qtd);
      if (total === 0 && qtd === 0) continue;
      const key = insuranceKey(row);
      const existing = insuranceByStoreMonth.get(key);
      // Prioridades maiores ganham, mesmo que a consulta posterior traga dados.
      if (existing && existing.prioridade >= prioridade) continue;
      insuranceByStoreMonth.set(key, {
        ano: Number(row.ano),
        mes: Number(row.mes),
        loja: annualStoreNameFromRow(row),
        cnpj_empresa: String(row.cnpj_empresa || '').replace(/\D/g, ''),
        regiao: annualRegionFromStore(annualStoreNameFromRow(row), row.regiao),
        venda_total: 0,
        venda_qtd: 0,
        seguro_total: total,
        seguro_qtd: qtd,
        seguro_disponivel: true,
        prioridade,
      });
    }
  };

  // Introspecção: aceita a estrutura real (premio_real/qtd) e a estrutura
  // criada pelo servidor (premio/qtd), além dos agregados seguros_total.
  const queryInsuranceSource = async (
    db: any,
    table: string,
    insuranceOnly: boolean,
    onlyCurrentMonth = false,
  ): Promise<any[]> => {
    if (!(await annualTableExists(db, table))) return [];
    const columns = new Set<string>(
      (await db.all(`PRAGMA table_info(${table})`))
        .map((column: any) => String(column.name || '').toLowerCase())
    );
    if (!columns.has('cnpj_empresa')) return [];

    const field = (candidates: string[]) => {
      const found = candidates.filter((name) => columns.has(name));
      return found.length ? `COALESCE(${found.join(', ')}, 0)` : '0';
    };
    const yearExpr = columns.has('ano')
      ? 'CAST(ano AS INTEGER)'
      : `CAST(substr(data_emissao, 1, 4) AS INTEGER)`;
    const monthExpr = columns.has('mes')
      ? 'CAST(mes AS INTEGER)'
      : `CAST(substr(data_emissao, 6, 2) AS INTEGER)`;
    if (!columns.has('ano') && !columns.has('data_emissao')) return [];
    if (!columns.has('mes') && !columns.has('data_emissao')) return [];

    const lojaExpr = columns.has('loja')
      ? "COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA')"
      : "COALESCE(cnpj_empresa, 'LOJA NÃO INFORMADA')";
    const regionExpr = columns.has('regiao') ? "COALESCE(regiao, '')" : "''";
    const valorExpr = field([
      'premio_real', 'premio', 'seguros_total', 'seguro_total',
      'valor', 'total_real', 'total_liquido', 'total_venda_real',
    ]);
    const qtdExpr = field([
      'qtd', 'seguros_qtd', 'seguro_qtd', 'qtd_real', 'quantidade',
    ]);
    if (valorExpr === '0' && qtdExpr === '0') return [];

    const insuranceFields = [
      'tipo_registro', 'categoria_real', 'categoria', 'familia', 'descricao', 'referencia',
    ].filter((name) => columns.has(name));
    if (insuranceOnly && !insuranceFields.length) return [];
    const insuranceSql = insuranceFields.map((column) =>
      `(${['SEGURO', 'PROTECAO', 'PROTEÇÃO', 'GARANTIA', 'SAMSUNG CARE', 'CARE+']
        .map((term) => `UPPER(COALESCE(${column}, '')) LIKE '%${term}%'`).join(' OR ')})`
    ).join(' OR ');
    const cancelFilter = columns.has('cancelado')
      ? `AND (cancelado IS NULL OR UPPER(TRIM(CAST(cancelado AS TEXT))) NOT IN
          ('S', 'SIM', 'TRUE', '1', 'CANCELADO', 'CANCELADA'))`
      : '';
    const now = new Date();
    const currentFilter = onlyCurrentMonth
      ? `AND ${yearExpr} = ${now.getFullYear()} AND ${monthExpr} = ${now.getMonth() + 1}`
      : '';

    return db.all(`
      SELECT ${yearExpr} AS ano, ${monthExpr} AS mes,
             ${lojaExpr} AS loja, COALESCE(cnpj_empresa, '') AS cnpj_empresa,
             ${regionExpr} AS regiao,
             SUM(COALESCE(${valorExpr}, 0)) AS seguro_total,
             SUM(COALESCE(${qtdExpr}, 0)) AS seguro_qtd
      FROM ${table}
      WHERE ${securityFilter}
        AND ${yearExpr} IN (${Number(params.yearA)}, ${Number(params.yearB)})
        ${params.month >= 1 && params.month <= 12 ? `AND ${monthExpr} = ${Number(params.month)}` : ''}
        ${currentFilter}
        AND ${monthExpr} BETWEEN 1 AND 12
        ${cancelFilter}
        ${insuranceOnly ? `AND (${insuranceSql})` : ''}
      GROUP BY ${yearExpr}, ${monthExpr}, ${lojaExpr}, cnpj_empresa, ${regionExpr}
    `);
  };

  if (fs.existsSync(ANUAL_DB_PATH)) {
    const db = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });
    try {
      // Apenas vendas: os seguros são contabilizados separadamente.
      if (await annualTableExists(db, 'vendas_anuais_raw')) {
        const salesRows = await db.all(`
          SELECT ano, mes,
            COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA') AS loja,
            COALESCE(cnpj_empresa, '') AS cnpj_empresa,
            COALESCE(regiao, '') AS regiao,
            SUM(COALESCE(total_real, total_liquido, 0)) AS venda_total,
            SUM(COALESCE(qtd_real, quantidade, 0)) AS venda_qtd
          FROM vendas_anuais_raw
          WHERE ${securityFilter} ${yearFilter} ${monthFilter}
            AND ano > 0 AND mes BETWEEN 1 AND 12
            AND (cancelado IS NULL OR UPPER(TRIM(CAST(cancelado AS TEXT))) NOT IN
              ('S', 'SIM', 'TRUE', '1', 'CANCELADO', 'CANCELADA'))
            AND NOT (
              UPPER(COALESCE(categoria_real, categoria, '')) LIKE '%SEGURO%'
              OR UPPER(COALESCE(descricao, '')) LIKE '%SEGURO%'
              OR UPPER(COALESCE(descricao, '')) LIKE '%PROTECAO%'
              OR UPPER(COALESCE(descricao, '')) LIKE '%PROTEÇÃO%'
              OR UPPER(COALESCE(descricao, '')) LIKE '%GARANTIA%'
            )
          GROUP BY ano, mes, loja, cnpj_empresa, regiao
        `);
        for (const row of salesRows) {
          const item = ensure(row);
          item.venda_total += annualNumber(row.venda_total);
          item.venda_qtd += annualNumber(row.venda_qtd);
        }
      }

      // Compatibilidade com instalações que guardam as vendas somente na
      // tabela anual consolidada, sem registros na RAW.
      if (map.size === 0 && await annualTableExists(db, 'vendas_anuais')) {
        const info = await db.all(`PRAGMA table_info(vendas_anuais)`);
        const cols = new Set(info.map((row: any) => String(row.name).toLowerCase()));
        if (cols.has('cnpj_empresa') && (cols.has('ano') || cols.has('data_emissao'))) {
          const y = cols.has('ano') ? 'ano' : 'CAST(substr(data_emissao, 1, 4) AS INTEGER)';
          const m = cols.has('mes') ? 'mes' : 'CAST(substr(data_emissao, 6, 2) AS INTEGER)';
          const t = ['total_venda_real', 'total_liquido', 'total_real']
            .filter((col) => cols.has(col));
          const q = ['qtd', 'quantidade', 'qtd_real'].filter((col) => cols.has(col));
          const cat = ['familia', 'descricao', 'categoria_real', 'categoria']
            .filter((col) => cols.has(col))
            .map((col) => `UPPER(COALESCE(${col}, '')) LIKE '%SEGURO%'`).join(' OR ');
          if (t.length) {
            const rows = await db.all(`
              SELECT ${y} AS ano, ${m} AS mes,
                COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA') AS loja,
                COALESCE(cnpj_empresa, '') AS cnpj_empresa,
                ${cols.has('regiao') ? "COALESCE(regiao, '')" : "''"} AS regiao,
                SUM(COALESCE(${t.join(', ')}, 0)) AS venda_total,
                SUM(${q.length ? `COALESCE(${q.join(', ')}, 0)` : '0'}) AS venda_qtd
              FROM vendas_anuais
              WHERE ${securityFilter}
                AND ${y} IN (${Number(params.yearA)}, ${Number(params.yearB)})
                ${params.month >= 1 && params.month <= 12 ? `AND ${m} = ${Number(params.month)}` : ''}
                ${cat ? `AND NOT (${cat})` : ''}
              GROUP BY ${y}, ${m}, loja, cnpj_empresa, regiao
            `);
            for (const row of rows) {
              const item = ensure(row);
              item.venda_total += annualNumber(row.venda_total);
              item.venda_qtd += annualNumber(row.venda_qtd);
            }
          }
        }
      }

      // Importante: consulta TODAS as fontes, e escolhe por loja + mês.
      mergeInsurance(await queryInsuranceSource(db, 'seguros_anuais', false), 50);
      mergeInsurance(await queryInsuranceSource(db, 'agg_lojas_mensal', false), 40);
      mergeInsurance(await queryInsuranceSource(db, 'vendas_anuais_raw', true), 30);
      mergeInsurance(await queryInsuranceSource(db, 'vendas_anuais', true), 20);
    } finally {
      await db.close().catch(() => undefined);
    }
  }

  // Outra base histórica possível: o samsung_vendas.db contém uma tabela
  // vendas_anuais, distinta da tabela vendas (mês corrente).
  if (fs.existsSync(GLOBAL_DB_PATH)) {
    const globalDb = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    try {
      mergeInsurance(await queryInsuranceSource(globalDb, 'vendas_anuais', true), 15);
      mergeInsurance(await queryInsuranceSource(globalDb, 'vendas', true, true), 10);

      // Último recurso SOMENTE para o mês corrente. A tabela vendedores não
      // armazena histórico de anos, portanto jamais deve preencher 2025.
      const now = new Date();
      const currentYear = now.getFullYear();
      const currentMonth = now.getMonth() + 1;
      if (
        (params.yearA === currentYear || params.yearB === currentYear) &&
        (params.month === 0 || params.month === currentMonth) &&
        (await annualTableExists(globalDb, 'vendedores'))
      ) {
        await ensureVendedoresInsuranceColumns(globalDb);
        const kpiRows = await globalDb.all(`
          SELECT loja, COALESCE(regiao, '') AS regiao,
                 SUM(COALESCE(seguros, 0)) AS seguro_total,
                 SUM(COALESCE(qtd_seguros, 0)) AS seguro_qtd
          FROM vendedores
          WHERE ${kpiSecurityFilter}
          GROUP BY loja, regiao
        `);
        mergeInsurance(kpiRows.map((row: any) => ({
          ...row,
          ano: currentYear,
          mes: currentMonth,
          cnpj_empresa: getCnpjByName(annualStoreNameFromRow(row)) || '',
        })), 5);
      }
    } finally {
      await globalDb.close().catch(() => undefined);
    }
  }

  for (const candidate of insuranceByStoreMonth.values()) {
    const item = ensure(candidate);
    item.seguro_total += candidate.seguro_total;
    item.seguro_qtd += candidate.seguro_qtd;
    item.seguro_disponivel = true;
  }

  return Array.from(map.values())
    .filter((row) => row.ano && row.mes)
    .sort((a, b) => a.loja.localeCompare(b.loja) || a.ano - b.ano || a.mes - b.mes);
}


app.get('/sales_anuais', async (req, res) => {
  let db: any;

  try {
    const userId = String(req.query.userId || '');
    const startDate = annualIsoDate(req.query.startDate);
    const endDate = annualIsoDate(req.query.endDate);
    const securityFilter = await getSalesFilter(userId, 'vendas');

    if (!fs.existsSync(ANUAL_DB_PATH)) {
      return res.json({ sales: [] });
    }

    db = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });

    const hasRaw = await annualTableExists(db, 'vendas_anuais_raw');
    const hasAnnual = await annualTableExists(db, 'vendas_anuais');

    let dateFilter = '';
    if (startDate) dateFilter += ` AND data_emissao >= '${annualSqlText(startDate)}' `;
    if (endDate) dateFilter += ` AND data_emissao <= '${annualSqlText(endDate)}' `;

    let salesRaw: any[] = [];

    if (hasRaw) {
      salesRaw = await db.all(`
        SELECT
          printf('%04d-%02d-01', ano, mes) AS data_emissao,
          ano,
          printf('%02d', mes) AS mes,
          COALESCE(cnpj_empresa, '') AS cnpj_empresa,
          COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA') AS loja,
          COALESCE(NULLIF(descricao, ''), NULLIF(referencia, ''), 'PRODUTO NÃO INFORMADO') AS descricao,
          COALESCE(NULLIF(categoria_real, ''), NULLIF(categoria, ''), 'OUTROS') AS familia,
          COALESCE(NULLIF(regiao, ''), '') AS regiao,
          SUM(COALESCE(total_real, total_liquido, 0)) AS total_liquido,
          SUM(COALESCE(qtd_real, quantidade, 0)) AS quantidade
        FROM vendas_anuais_raw
        WHERE ${securityFilter}
          AND ano > 0
          AND mes BETWEEN 1 AND 12
          ${dateFilter}
          AND (
            cancelado IS NULL OR
            UPPER(TRIM(CAST(cancelado AS TEXT))) NOT IN ('S', 'SIM', 'TRUE', '1', 'CANCELADO', 'CANCELADA')
          )
        GROUP BY
          ano,
          mes,
          COALESCE(cnpj_empresa, ''),
          COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA'),
          COALESCE(NULLIF(descricao, ''), NULLIF(referencia, ''), 'PRODUTO NÃO INFORMADO'),
          COALESCE(NULLIF(categoria_real, ''), NULLIF(categoria, ''), 'OUTROS'),
          COALESCE(NULLIF(regiao, ''), '')
        HAVING ABS(SUM(COALESCE(total_real, total_liquido, 0))) > 0.01
            OR ABS(SUM(COALESCE(qtd_real, quantidade, 0))) > 0.001
        ORDER BY ano ASC, mes ASC, loja ASC, descricao ASC
      `);
    } else if (hasAnnual) {
      salesRaw = await db.all(`
        SELECT
          printf('%04d-%02d-01', CAST(substr(data_emissao, 1, 4) AS INTEGER), CAST(substr(data_emissao, 6, 2) AS INTEGER)) AS data_emissao,
          CAST(substr(data_emissao, 1, 4) AS INTEGER) AS ano,
          printf('%02d', CAST(substr(data_emissao, 6, 2) AS INTEGER)) AS mes,
          COALESCE(cnpj_empresa, '') AS cnpj_empresa,
          COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA') AS loja,
          COALESCE(NULLIF(descricao, ''), 'PRODUTO NÃO INFORMADO') AS descricao,
          COALESCE(NULLIF(familia, ''), 'OUTROS') AS familia,
          COALESCE(NULLIF(regiao, ''), '') AS regiao,
          SUM(COALESCE(total_liquido, 0)) AS total_liquido,
          SUM(COALESCE(quantidade, 0)) AS quantidade
        FROM vendas_anuais
        WHERE ${securityFilter}
          AND data_emissao IS NOT NULL
          ${dateFilter}
        GROUP BY
          CAST(substr(data_emissao, 1, 4) AS INTEGER),
          CAST(substr(data_emissao, 6, 2) AS INTEGER),
          COALESCE(cnpj_empresa, ''),
          COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA'),
          COALESCE(NULLIF(descricao, ''), 'PRODUTO NÃO INFORMADO'),
          COALESCE(NULLIF(familia, ''), 'OUTROS'),
          COALESCE(NULLIF(regiao, ''), '')
        HAVING ABS(SUM(COALESCE(total_liquido, 0))) > 0.01
            OR ABS(SUM(COALESCE(quantidade, 0))) > 0.001
        ORDER BY ano ASC, mes ASC, loja ASC, descricao ASC
      `);
    }

    const sales = annualLowerRows(salesRaw).map((row: any) => {
      const loja = annualStoreNameFromRow(row);

      return {
        ...row,
        loja,
        regiao: annualRegionFromStore(loja, row.regiao),
      };
    });

    return res.json({ sales });
  } catch (e: any) {
    console.error('Erro /sales_anuais:', e);
    return res.status(500).json({ error: e.message || 'Erro ao buscar vendas anuais.' });
  } finally {
    if (db) await db.close().catch(() => undefined);
  }
});

// --- ROTAS DO AGENTE CLARK / PREÇOS ONLINE ---
app.get('/api/online-prices/ping', async (_req: Request, res: Response) => {
  return res.json({
    ok: true,
    module: 'Preços Online',
    message: 'Rota de preços online ativa.',
  });
});

app.get('/api/online-prices/history', async (req: any, res: Response) => {
  return listarHistoricoPrecosOnlineController(req, res);
});

app.get('/api/online-prices/latest', async (req: any, res: Response) => {
  return obterUltimaConsultaPrecosOnlineController(req, res);
});

app.post(
  '/api/online-prices/analyze',
  uploadOnlinePrices.single('xlsx'),
  async (req: any, res: Response) => {
    return analisarPrecosOnlineController(req, res);
  }
);

app.get(
  '/api/online-prices/report/:fileName',
  async (req: any, res: Response) => {
    return baixarRelatorioPrecosOnlineController(req, res);
  }
);

// Garante que a pasta existe
if (!fs.existsSync(DATABASE_DIR)) {
    try { fs.mkdirSync(DATABASE_DIR, { recursive: true }); } catch(e) {}
}

console.log("📂 Banco Vendas:", GLOBAL_DB_PATH);
console.log("📂 Banco BestFlow:", BESTFLOW_DB_PATH);

if (!fs.existsSync(COMPRAS_DB_DIR)) {
  try { fs.mkdirSync(COMPRAS_DB_DIR, { recursive: true }); } catch(e) {}
}

function normalizeSerial(value: any) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/\u00A0/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[‐-–—−]/g, '')
    .replace(/\s+/g, '')
    .replace(/\.0+$/g, '')
    .trim();
}

function safeNumber(value: any, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nextIsoDate(isoDate: string) {
  if (!isoDate) return '';
  const d = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

function normalizeReferenceFamily(value: any) {
  return String(value || '')
    .toUpperCase()
    .replace(/\u00A0/g, '')
    .replace(/[‐-–—−]/g, '-')
    .replace(/\s+/g, '')
    .trim()
    .match(/^([A-Z]{2,3}-[A-Z]?\d{3})/i)?.[1] ||
    String(value || '').toUpperCase().replace(/\s+/g, '').trim();
}

function pickExistingPath(paths: string[]) {
  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

// ✅ FILA GLOBAL DE ESCRITA (MUTEX SQLITE)
// ==========================================
let writeQueue = Promise.resolve();

function enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  // mantém a fila viva mesmo se der erro
  writeQueue = run.then(() => undefined, () => undefined);
  return run;
}

// Configuração de Uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const uploadPath = 'uploads/';
        if (!fs.existsSync(uploadPath)) fs.mkdirSync(uploadPath);
        cb(null, uploadPath);
    },
    filename: (req, file, cb) => cb(null, `${Date.now()}-${file.originalname}`)
});
const upload = multer({ storage: storage });

const GSHEET_TRANSLATION_URL =
  'https://docs.google.com/spreadsheets/d/e/2PACX-1vS96tjslp46EX-F8-Q8AfYfanS_DzG-2XpUJ6bjK7xTE73m-7LdsX59sTjRnyPMWcE8niiHpJa-A4pX/pub?output=csv';

type TranslationRow = {
  basicModel: string;
  marketingName: string;
  descricao2: string;
  referencia2: string;
};

function fetchText(url: string, redirectCount = 0): Promise<string> {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      return reject(new Error('Muitos redirecionamentos ao carregar Google Sheets.'));
    }

    https
      .get(url, (resp) => {
        const statusCode = resp.statusCode || 0;
        const location = resp.headers.location;

        // segue redirecionamentos do Google
        if ([301, 302, 303, 307, 308].includes(statusCode) && location) {
          const nextUrl = location.startsWith('http')
            ? location
            : new URL(location, url).toString();

          resp.resume();
          return resolve(fetchText(nextUrl, redirectCount + 1));
        }

        let data = '';

        resp.on('data', (chunk) => {
          data += chunk;
        });

        resp.on('end', () => {
          if (statusCode >= 400) {
            return reject(new Error(`Falha ao carregar URL (${statusCode})`));
          }

          resolve(data);
        });
      })
      .on('error', reject);
  });
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];

    if (ch === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  result.push(current);
  return result.map((s) => s.trim());
}

function normalizeBasicModel(value: any): string {
  return String(value || '')
    .toUpperCase()
    .replace(/\u00A0/g, '')
    .replace(/[‐-–—−]/g, '-')
    .replace(/[\uFFFE\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .replace(/[^A-Z0-9\/-]/g, '')
    .replace(/^BSM(?!-)/, 'BSM-')
    .replace(/^BSM\/?/, 'BSM-')
    .replace(/-+/g, '-')
    .trim();
}

function normalizeReferencePrefix(value: any): string {
  return String(value || '')
    .toUpperCase()
    .replace(/\u00A0/g, '')
    .replace(/[‐-–—−]/g, '-')
    .replace(/[\uFFFE\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

async function loadGoogleSheetTranslations(): Promise<TranslationRow[]> {
  const csvText = await fetchText(GSHEET_TRANSLATION_URL);

  const workbook = XLSX.read(csvText, { type: 'string' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return [];

    const sheet = workbook.Sheets[firstSheetName];
    if (!sheet) {
    throw new Error(`Não consegui abrir a primeira aba da planilha: ${firstSheetName}`);
    }

    const rawRows = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    blankrows: false,
    }) as any[][];

  if (rawRows.length < 2) return [];

  const headers = (rawRows[0] || []).map((h: any) =>
    String(h || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
  );

  const findHeader = (...names: string[]) =>
    headers.findIndex((h) => names.includes(h));

  const idxBasic = findHeader('basic model', 'basicmodel');
  const idxMarketing = findHeader('marketing name', 'marketingname');
  const idxDescricao = findHeader('descrição 2', 'descricao 2', 'descrição2', 'descricao2');
  const idxReferencia = findHeader('referência 2', 'referencia 2', 'referência2', 'referencia2');

  if (idxBasic < 0) {
    throw new Error(`Não encontrei a coluna Basic Model na planilha publicada. Cabeçalhos encontrados: ${headers.join(' | ')}`);
  }

  const rows: TranslationRow[] = [];

  for (let i = 1; i < rawRows.length; i++) {
    const cols = rawRows[i] || [];

    const basicModel = normalizeBasicModel(cols[idxBasic] || '');
    if (!basicModel) continue;

    rows.push({
      basicModel,
      marketingName: String(cols[idxMarketing] || '').trim(),
      descricao2: String(cols[idxDescricao] || '').trim(),
      referencia2: normalizeReferencePrefix(cols[idxReferencia] || ''),
    });
  }

  return rows;
    }

    const COMPARATIVO_ONLINE_SHEET_ID =
      '16CRVacxj0DeV8VLEL4toDE7eA85kI_BIrifh50DwTbw';

    const COMPARATIVO_ONLINE_SHEET_URL =
      `https://docs.google.com/spreadsheets/d/16CRVacxj0DeV8VLEL4toDE7eA85kI_BIrifh50DwTbw/edit?gid=0#gid=0`;

    const COMPARATIVO_ONLINE_TAB_GROUPS = [
      ['ONLINE APARELHOS'],
      ['ONLINE - WEARABLES E DEMAIS', 'ONLINE - REARABLES E DEMAIS'],
    ] as const;

    type ComparativoOnlineSheetPayload = {
      name: string;
      rows: any[][];
    };

    let comparativoOnlineCache: {
      expiresAt: number;
      generatedAt: string;
      sheets: ComparativoOnlineSheetPayload[];
    } | null = null;

    function comparativoOnlineCsvUrl(sheetName: string) {
      return (
        `https://docs.google.com/spreadsheets/d/${COMPARATIVO_ONLINE_SHEET_ID}` +
        `/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`
      );
    }

    function trimComparativoOnlineRows(rows: any[][]) {
      const meaningfulRows = (rows || []).filter((row) =>
        (row || []).some((cell) => String(cell ?? '').trim() !== '')
      );

      let maxColumn = 0;

      for (const row of meaningfulRows) {
        for (let index = (row?.length || 0) - 1; index >= 0; index -= 1) {
          if (String(row?.[index] ?? '').trim() !== '') {
            maxColumn = Math.max(maxColumn, index + 1);
            break;
          }
        }
      }

      if (maxColumn <= 0) return [];

      return meaningfulRows.map((row) =>
        Array.from({ length: maxColumn }, (_, index) => row?.[index] ?? '')
      );
    }

    async function loadComparativoOnlineSheetTab(
        sheetNames: readonly string[]
      ): Promise<ComparativoOnlineSheetPayload> {
        let lastError: any = null;

        for (const sheetName of sheetNames) {
          try {
            const csvText = await fetchText(comparativoOnlineCsvUrl(sheetName));
            const workbook = XLSX.read(csvText, { type: 'string' });
            const firstSheetName = workbook.SheetNames[0];

            if (!firstSheetName) {
              lastError = new Error(`Aba ${sheetName} retornou sem conteúdo.`);
              continue;
            }

            const sheet = workbook.Sheets[firstSheetName];
            if (!sheet) {
              lastError = new Error(`Não consegui ler a aba ${sheetName}.`);
              continue;
            }

            const rawRows = XLSX.utils.sheet_to_json(sheet, {
              header: 1,
              defval: '',
              blankrows: false,
              raw: false,
            }) as any[][];

            const rows = trimComparativoOnlineRows(rawRows);

            if (!looksLikeComparativoOnlinePriceSheet(rows)) {
              lastError = new Error(
                `A aba solicitada "${sheetName}" não retornou a grade ONLINE de preços. ` +
                `Vou tentar o próximo nome configurado.`
              );
              continue;
            }

            console.log(`✅ Comparativo ONLINE carregado: ${sheetName}`);

            return {
              name: sheetName,
              rows,
            };
          } catch (error) {
            lastError = error;
          }
        }

        throw lastError || new Error(
          `Não consegui carregar a aba ONLINE: ${sheetNames.join(' / ')}`
        );
      }

    async function loadComparativoOnlineSheets(forceRefresh = false) {
      const now = Date.now();

      if (
        !forceRefresh &&
        comparativoOnlineCache &&
        comparativoOnlineCache.expiresAt > now
      ) {
        return comparativoOnlineCache;
      }

      const sheets = await Promise.all(
        COMPARATIVO_ONLINE_TAB_GROUPS.map((sheetNames) =>
          loadComparativoOnlineSheetTab(sheetNames)
        )
      );

      comparativoOnlineCache = {
        expiresAt: now + 5 * 60 * 1000,
        generatedAt: new Date().toISOString(),
        sheets,
      };

      return comparativoOnlineCache;
    }


    function looksLikeComparativoOnlinePriceSheet(rows: any[][]): boolean {
      const firstRows = (rows || []).slice(0, 12);
      const normalized = firstRows
        .flatMap((row) => row || [])
        .map((cell) =>
          String(cell ?? '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toUpperCase()
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter(Boolean);

      const joined = normalized.join(' | ');

      const hasModel =
        joined.includes('MODELO') ||
        joined.includes('MODEL') ||
        joined.includes('PRODUTO');

      const onlineSignals = [
        'MERCADO LIVRE',
        'CARREFOUR',
        'MAGALU',
        'FAST SHOP',
        'AMAZON',
        'SITE SAMSUNG',
        'A VISTA',
        '12X',
      ];

      const signalCount = onlineSignals.filter((signal) =>
        joined.includes(signal)
      ).length;

      // Evita aceitar por engano a aba MODELOS, que contém BASIC MODEL,
      // MARKETING NAME, DESCRIÇÃO 2 e REFERÊNCIA 2, mas não possui a grade
      // de preços por loja.
      return hasModel && signalCount >= 2;
    }

// ==========================================
// 1. SISTEMA OPERACIONAL (USUÁRIOS E LOGIN)
// ==========================================

function userWithoutPasswordTree(value: any): any {
    if (Array.isArray(value)) {
        return value.map(userWithoutPasswordTree);
    }

    if (!value || typeof value !== 'object' || value instanceof Date) {
        return value;
    }

    return Object.fromEntries(
        Object.entries(value)
            .filter(([key]) => key !== 'password')
            .map(([key, item]) => [key, userWithoutPasswordTree(item)])
    );
}

app.post('/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        // 1. Busca o usuário apenas pelo email primeiro
        const user = await prisma.user.findUnique({
            where: { email: String(email).trim() },
            include: { manager: true, staff: true }
        });

        if (!user) {
            return res.status(401).json({ error: "Usuário não encontrado." });
        }

        // 2. Verifica se a senha bate com a criptografia (Hash)
        // Se a senha no banco ainda não for hash (usuários antigos), fazemos uma checagem dupla temporária
        const isPasswordValid = await bcrypt.compare(String(password).trim(), user.password);
        
        // (OPCIONAL) Fallback para usuários antigos sem hash:
        const isOldPasswordValid = user.password === String(password).trim();

        if (isPasswordValid || isOldPasswordValid) {
            // Remove a senha do objeto de retorno por segurança
            const { password: _, ...userWithoutPassword } = user;

            const metasToken = issueMetasToken(user.id, user.password);

            res.json({ ...userWithoutPasswordTree(userWithoutPassword), metasToken });
        } else {
            res.status(401).json({ error: "Senha incorreta." });
        }
    } catch (e) { 
        console.error(e);
        res.status(500).json({ error: "Erro no servidor." }); 
    }
});

// ATUALIZAÇÃO DA ROTA POST /users
// ATUALIZAÇÃO DA ROTA POST /users (COM CRIPTOGRAFIA)

// ROTA QUE ESTAVA FALTANDO: LISTAR USUÁRIOS
// ==========================================
app.get('/users', async (req, res) => {
    try {
        const users = await prisma.user.findMany({ 
            include: { manager: true, staff: true }, 
            orderBy: { name: 'asc' } 
        });
        
        // Remove a senha do retorno para segurança (Opcional, mas recomendado)
        const safeUsers = users.map(user => {
            const { password, ...userWithoutPassword } = user;
            return userWithoutPasswordTree(userWithoutPassword);
        });

        res.json(safeUsers);
    } catch (e) { 
        res.status(500).json({ error: "Erro ao buscar equipe" }); 
    }
});

// TIM uses the existing signed session. Restrict role/operation changes so an
// anonymous caller cannot grant themselves access to a commercial operation.
async function requireTeamWrite(req: Request, res: Response, next: express.NextFunction) {
    try {
        const token = String(req.header('authorization') || '').replace(/^Bearer\s+/i, '');
        const uid = readMetasToken(token);
        if (!uid) return res.status(401).json({ error: 'Sessão administrativa ausente. Entre novamente.' });
        const actor = await prisma.user.findUnique({ where: { id: uid } });
        if (!actor || verifyMetasToken(token, actor.password) !== uid || String(actor.status || '').toLowerCase() !== 'active') {
            return res.status(401).json({ error: 'Sessão administrativa inválida.' });
        }
        const role = String(actor.role || '').trim().toUpperCase();
        const op = String(actor.operation || '').trim().toUpperCase();
        const storeRole = /LOJA|VENDEDOR|OPERADOR|COLABORADOR/.test(role);
        const leader = ['CEO', 'DIRETOR', 'DIRETORIA', 'MASTER'].includes(role);
        if (isSamsungAnalyst(actor) || storeRole || (!leader && !actor.isAdmin)) return res.status(403).json({ error: 'Apenas gestores administrativos autorizados podem editar usuários.' });
        const globalAdmin = leader || ['', 'GERAL', 'GESTÃO', 'GESTAO'].includes(op);
        if (!globalAdmin) {
            const target = req.params.id ? await prisma.user.findUnique({ where: { id: req.params.id } }) : null;
            const desired = resolveMenuProfile({ ...target, ...req.body });
            const desiredOp = String(desired.operation || '').trim().toUpperCase();
            const desiredRole = String(desired.role || '').trim().toUpperCase();
            if ((target && (String(target.operation || '').trim().toUpperCase() !== op || ['CEO','DIRETOR','DIRETORIA','MASTER'].includes(String(target.role || '').trim().toUpperCase()))) || desiredOp !== op || ['CEO','DIRETOR','DIRETORIA','MASTER','SOCIO','SÓCIO'].includes(desiredRole)) {
                return res.status(403).json({ error: 'A gestão de usuários de outra operação exige perfil administrativo de rede.' });
            }
        }
        next();
    } catch (error) { console.error('[Equipe] validação de sessão', error); return res.status(500).json({ error: 'Falha na validação de acesso.' }); }
}



app.post('/users', requireTeamWrite, async (req, res) => {
    const { name, email, password, managerId } = req.body;
    const { role, department, operation, isAdmin, allowedStores } = resolveMenuProfile(req.body);
    try {
        const id = crypto.randomUUID(); 
        const opValue = operation || "Outros";
        const adminVal = isAdmin ? 1 : 0;
        
        // Tratamento para salvar array como string no SQLite
        const storesValue = Array.isArray(allowedStores) ? allowedStores.join(',') : (allowedStores || "");

        // === CRIPTOGRAFIA DA SENHA ===
        const salt = await bcrypt.genSalt(10);
        const passwordHash = await bcrypt.hash(String(password), salt);

        await prisma.$executeRawUnsafe(
            `INSERT INTO User (id, name, email, password, role, department, operation, isAdmin, status, managerId, allowedStores) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
            id, String(name), String(email).trim(), passwordHash, String(role), String(department), opValue, adminVal, managerId || null, storesValue
        );

        res.status(201).json({ id, name, message: "Criado com sucesso" });
    } catch (e) { 
        console.error(e);
        res.status(500).json({ error: "Erro ao criar usuário." }); 
    }
});

// ATUALIZAÇÃO DA ROTA PUT /users/:id
// ATUALIZAÇÃO DA ROTA PUT (GARANTINDO QUE SALVA AS LOJAS)
app.put('/users/:id', requireTeamWrite, async (req, res) => {
    const { name, email, managerId, password } = req.body;
    const { role, department, operation, isAdmin, allowedStores } = resolveMenuProfile(req.body);
    const userId = req.params.id;

    if (!userId) {
        return res.status(400).json({
            error: "ID do usuário não informado."
        });
    }

    try {
        const opValue = operation || "Outros";
        const adminVal = isAdmin ? 1 : 0;
        
        // TRATAMENTO DO ARRAY DE LOJAS
        const storesValue = Array.isArray(allowedStores) ? allowedStores.join(',') : (allowedStores || "");

        // Criptografa senha apenas se foi alterada
        if (password && password.trim() !== "") {
            const salt = await bcrypt.genSalt(10);
            const passwordHash = await bcrypt.hash(String(password), salt);

            await prisma.$executeRawUnsafe(
                `UPDATE User SET name=?, email=?, role=?, department=?, operation=?, isAdmin=?, managerId=?, password=?, allowedStores=? WHERE id=?`,
                name, email, role, department, opValue, adminVal, managerId || null, passwordHash, storesValue, userId
            );
        } else {
            await prisma.$executeRawUnsafe(
                `UPDATE User SET name=?, email=?, role=?, department=?, operation=?, isAdmin=?, managerId=?, allowedStores=? WHERE id=?`,
                name, email, role, department, opValue, adminVal, managerId || null, storesValue, userId
            );
        }
        
        const updated = await prisma.user.findUnique({ where: { id: userId } });
        
        // Remove a senha do retorno
        if (updated) {
            const { password: _, ...userSafe } = updated;
            res.json(userSafe);
        } else {  
            res.json(null);
        }

    } catch (e) { 
        console.error("Erro no Update:", e);
        res.status(500).json({ error: "Erro ao atualizar usuário." }); 
    }
});

app.delete('/users/:id', requireTeamWrite, async (req, res) => {
    const userId = req.params.id;

    if (!userId) {
        return res.status(400).json({
            error: "ID do usuário não informado."
        });
    }

    try {
        await prisma.user.delete({
            where: { id: userId }
        });

        res.json({ message: "Usuário removido" });
    } catch (e) {
        res.status(500).json({
            error: "Erro ao excluir usuário."
        });
    }
});

// ==========================================
// 2. GESTÃO DE TAREFAS (DEMANDAS)
// ==========================================

app.get('/tasks', async (req, res) => {
    const { user: userName, viewMode } = req.query;
    const mode = String(viewMode);
    
    try {
        const currentUser = await prisma.user.findFirst({ where: { name: String(userName) }, include: { staff: true } });
        if (!currentUser) return res.json([]);

        // 1. Buscamos TODOS os usuários para saber quem é de qual setor
        const allUsers: any = await prisma.$queryRawUnsafe(`SELECT name, operation FROM User`);
        const myOp = currentUser.operation || "Outros";

        // 2. Buscamos as tarefas (Iniciamos pegando todas para filtrar no código, garantindo o "Elo")
        const tasks = await prisma.task.findMany({ 
            include: { history: true, subTasks: true }, 
            orderBy: { createdAt: 'desc' } 
        });

        // 3. Mapeamos as operações e filtramos pelo "Elo"
        const tasksWithOperation = tasks.map((task: any) => {
            const responsibleRef = allUsers.find((u: any) => u.name === task.user);
            const firstHistory = task.history.find((h:any) => h.text.includes("Iniciou")) || task.history[0];
            const creatorName = firstHistory ? firstHistory.user : "";
            const creatorRef = allUsers.find((u: any) => u.name === creatorName);

            return {
                ...task,
                operation: responsibleRef?.operation || "Outros", // Destino
                creatorOperation: creatorRef?.operation || "Outros" // Origem
            };
        });

        // 4. APLICAÇÃO DO ELO E SEGURANÇA
        const filteredByScope = tasksWithOperation.filter(task => {
            // Admin vê tudo
            if (currentUser.isAdmin) return true;

            // Lógica do Elo: Eu vejo se...
            const isMine = task.user === userName; // Sou o dono
            const iParticipated = task.history.some((h:any) => h.user === userName); // Estou no histórico
            const involvesMyOp = task.operation === myOp || task.creatorOperation === myOp; // Envolve meu setor
            
            // Se for "Minhas Demandas", filtramos apenas o que é meu ou eu criei
            if (mode.startsWith('mine_')) return isMine || (task.creatorOperation === myOp && task.history[0].user === userName);
            
            // Se for Visão Geral ou Histórico, o "Elo" libera a visão
            return isMine || iParticipated || involvesMyOp;
        });

        // 5. Filtro final de Status (Pendente, Fazendo, etc)
        const finalTasks = filteredByScope.filter(task => {
            if (mode === 'completed' || mode === 'all') return true;
            if (mode.endsWith('_pending')) return task.status === 'pending';
            if (mode.endsWith('_doing')) return task.status === 'doing';
            if (mode.endsWith('_done')) return task.status === 'done';
            return task.status !== 'done';
        });

        res.json(finalTasks);
    } catch (e) { 
        console.error(e);
        res.status(500).json({ error: "Erro ao carregar demandas com elo." }); 
    }
});

app.get('/tasks/:id', async (req, res) => {
    try {
        const task = await prisma.task.findUnique({ where: { id: req.params.id }, include: { history: true, subTasks: true } });
        res.json(task);
    } catch (e) { res.status(500).json({ error: "Erro ao buscar tarefa" }); }
});

app.post('/tasks', upload.single('file'), async (req: any, res: Response) => {
    const { title, responsible, priority, deadline, creatorName, description, source, parentId } = req.body;
    const file = req.file;
    try {
        const historyEntries: any[] = [{ user: String(creatorName), text: "Iniciou o fluxo", type: "system", date: new Date().toLocaleString() }];
        
        if (description && description.trim() !== "") {
            historyEntries.push({ user: String(creatorName), text: String(description), type: "message", date: new Date().toLocaleString() });
        }
        
        if (file) {
            historyEntries.push({ user: String(creatorName), text: `Anexou na criação: ${file.originalname}`, type: 'file', fileName: file.originalname, fileUrl: `http://172.34.0.47:3000/uploads/${file.filename}`, date: new Date().toLocaleString() });
        }

        const newTask = await prisma.task.create({
            data: {
                id: `TASK-${Date.now()}`,
                title: String(title),
                user: String(responsible),
                status: "pending",
                priority: String(priority),
                deadline: String(deadline),
                source: source || "Rotina",
                parentId: parentId || null, 
                history: { create: historyEntries }
            }
        });
        
        const target = await prisma.user.findFirst({ where: { name: String(responsible) } });
        if (target) await prisma.notification.create({ data: { userId: target.id, text: `Nova demanda: ${title}` } });
        
        res.status(201).json(newTask);
    } catch (e) { res.status(500).json({ error: "Erro create" }); }
});

app.put('/tasks/:id', async (req, res) => {
    const { status, user, comment, currentUser, actionType } = req.body;
    try {
        const currentTask = await prisma.task.findUnique({ 
            where: { id: req.params.id },
            include: { subTasks: true } 
        });

        if (status === 'done' && currentTask?.subTasks) {
            const filhasPendentes = currentTask.subTasks.some(t => t.status !== 'done');
            if (filhasPendentes) {
                return res.status(400).json({ 
                    error: "Não é possível concluir! Existem subtarefas pendentes vinculadas a esta demanda." 
                });
            }
        }

        if (currentTask?.status === 'done' && status !== 'pending' && actionType !== 'reopen') return res.status(400).json({ error: "Demanda finalizada." });

        let historyText = comment;
        if (actionType === 'start_progress') historyText = "Iniciou a tratativa desta demanda.";
        if (actionType === 'finish') historyText = comment || "Finalizou a demanda.";

        const updated = await prisma.task.update({ where: { id: req.params.id }, data: { status: status || undefined, user: user || undefined, history: { create: { user: currentUser, text: historyText || `Ação: ${actionType}`, type: 'message', date: new Date().toLocaleString() } } } });
        res.json(updated);
    } catch (e) { res.status(500).json({ error: "Erro update" }); }
});

app.post('/tasks/:id/upload', upload.single('file'), async (req: any, res: Response) => {
    const { currentUser } = req.body;
    const file = req.file;
    if (!file) return res.status(400).json({ error: "Sem arquivo" });
    try {
        const task = await prisma.task.findUnique({ where: { id: req.params.id } });
        if (task?.status === 'done') return res.status(400).json({ error: "Tarefa finalizada." });
        await prisma.task.update({ where: { id: req.params.id }, data: { history: { create: { user: currentUser, text: `Anexou: ${file.originalname}`, type: 'file', fileName: file.originalname, fileUrl: `http://172.34.0.47:3000/uploads/${file.filename}`, date: new Date().toLocaleString() } } } });
        res.json({ message: "OK" });
    } catch (e) { res.status(500).json({ error: "Erro upload" }); }
});

// ==========================================
// 3. NOTIFICAÇÕES, AGENDA E ESTATÍSTICAS
// ==========================================

app.get('/notifications', async (req, res) => {
    try {
        const userId = String(req.query.userId);
        const notes = await prisma.notification.findMany({ where: { userId: userId, read: false } as any });
        res.json(notes);
    } catch (e) { res.json([]); }
});

app.get('/agenda', async (req, res) => {
    const { userId, date } = req.query;
    try {
        const events = await prisma.agendaEvent.findMany({ where: { userId: String(userId), date: String(date) } });
        res.json(events);
    } catch (e) { res.json([]); }
});

app.post('/agenda', async (req, res) => {
    const { userId, title, date } = req.body;
    try {
        const newEvent = await prisma.agendaEvent.create({ data: { userId, title, date } });
        res.json(newEvent);
    } catch (e) { res.status(500).json({ error: "Erro" }); }
});

app.put('/agenda/:id', async (req, res) => {
    const { completed } = req.body;
    try {
        const updated = await prisma.agendaEvent.update({ where: { id: req.params.id }, data: { completed: completed } });
        res.json(updated);
    } catch (e) { res.status(500).json({ error: "Erro" }); }
});

app.delete('/agenda/:id', async (req, res) => {
    try {
        await prisma.agendaEvent.delete({ where: { id: req.params.id } });
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: "Erro" }); }
});

app.get('/manager-stats', async (req, res) => {
    const { managerName } = req.query;
    try {
        const currentUser = await prisma.user.findFirst({ where: { name: String(managerName) }, include: { staff: true } });
        if (!currentUser) return res.json([]);
        let usersToAnalyze: string[] = [];
        let tasks: any[] = [];
        if (currentUser.isAdmin) {
            const allUsers = await prisma.user.findMany();
            usersToAnalyze = allUsers.map(u => u.name);
            tasks = await prisma.task.findMany();
        } else if (currentUser.staff.length > 0) {
            usersToAnalyze = currentUser.staff.map(s => s.name);
            tasks = await prisma.task.findMany({ where: { user: { in: usersToAnalyze } } });
        } else {
            return res.json([]);
        }
        const report = usersToAnalyze.map(userName => {
            const userTasks = tasks.filter(t => t.user === userName);
            const total = userTasks.length;
            const done = userTasks.filter(t => t.status === 'done').length;
            const efficiency = total > 0 ? Math.round((done / total) * 100) : 0;
            return { name: userName, total, done, efficiency };
        });
        report.sort((a, b) => b.done - a.done);
        res.json(report);
    } catch (e) { res.status(500).json({ error: "Erro stats" }); }
});

const DB_PATH = GLOBAL_DB_PATH;

app.put('/notifications/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);
        const userId = String(req.body?.userId || req.query.userId || '');

        if (!Number.isInteger(id)) {
            return res.status(400).json({ error: 'ID de notificação inválido.' });
        }

        const result = await prisma.notification.updateMany({
            where: {
                id,
                ...(userId && userId !== 'undefined' && userId !== 'null' ? { userId } : {}),
            },
            data: { read: true },
        });

        if (result.count === 0) {
            return res.status(404).json({ error: 'Notificação não encontrada.' });
        }

        res.json({ success: true });
    } catch (e) {
        console.error('Erro ao marcar notificação como lida:', e);
        res.status(500).json({ error: 'Erro ao marcar notificação como lida.' });
    }
});

// =======================================================
// 4. BI DE VENDAS (SAMSUNG) - COM FILTRO DE ACESSO 🛡️
// =======================================================

// 1. MAPA DE TRADUÇÃO OFICIAL (CNPJ -> NOME)
const LOJAS_MAP_GLOBAL: Record<string, string> = {
    "12309173001309": "ARAGUAIA SHOPPING",
    "12309173000418": "BOULEVARD SHOPPING",
    "12309173000175": "BRASILIA SHOPPING",
    "12309173000680": "CONJUNTO NACIONAL",
    "12309173001228": "CONJUNTO NACIONAL QUIOSQUE",
    "12309173000507": "GOIANIA SHOPPING",
    "12309173000256": "IGUATEMI SHOPPING",
    
    "12309173000841": "JK SHOPPING",
    "12309173000337": "PARK SHOPPING",
    "12309173000922": "PATIO BRASIL",
    "12309173000760": "TAGUATINGA SHOPPING",
    "12309173001147": "TERRAÇO SHOPPING",
    "12309173001651": "PARTAGE",
    "12309173001732": "UBERLÂNDIA SHOPPING",
    "12309173001813": "UBERABA SHOPPING",
    "12309173001570": "FLAMBOYANT SHOPPING",
    "12309173002119": "BURITI SHOPPING",
    "12309173002461": "PASSEIO DAS AGUAS",
    "12309173002038": "PORTAL SHOPPING",
    "12309173002208": "SHOPPING SUL",
    "12309173001902": "BURITI RIO VERDE",
    "12309173002380": "PARK ANAPOLIS",
    "12309173002542": "SHOPPING RECIFE",
    "12309173002895": "MANAIRA SHOPPING",
    "12309173002976": "IGUATEMI FORTALEZA",
    "12309173001066": "CD TAGUATINGA"
};

  const PARTAGE_CNPJ = '12309173001651';
  const PARTAGE_INICIO = '2026-10-19';

  function nomeLojaEstoque(cnpj: any, loja: any): string {
    const codigo = String(cnpj || '').replace(/\D/g, '');
    const nome = String(loja || '').trim().toUpperCase();

    if (
      codigo === PARTAGE_CNPJ ||
      nome === 'TAGUATINGA SHOPPING QQ' ||
      nome === 'QQ TAGUATINGA SHOPPING' ||
      nome === 'PARTAGE'
    ) {
      return 'PARTAGE';
    }

    return String(loja || '').trim();
  }

  function nomeLojaVendaPorData(cnpj: any, data: any): string {
    const codigo = String(cnpj || '').replace(/\D/g, '');

    if (codigo !== PARTAGE_CNPJ) {
      return LOJAS_MAP_GLOBAL[codigo] || 'LOJA NÃO INFORMADA';
    }

    const texto = String(data || '').trim();
    const br = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})/);

    const dataISO = br
      ? `${br[3]}-${br[2]}-${br[1]}`
      : /^\d{4}-\d{2}-\d{2}/.test(texto)
        ? texto.slice(0, 10)
        : '';

    return dataISO && dataISO >= PARTAGE_INICIO
      ? 'PARTAGE'
      : 'TAGUATINGA SHOPPING QQ';
  }

// 2. LISTA DE CORREÇÃO MANUAL NO SERVIDOR
// Se o usuário estiver cadastrado como "PARK", o sistema converte para "PARK SHOPPING"
const CORRECAO_NOMES_SERVER: Record<string, string> = {
    "UBERABA": "UBERABA SHOPPING",
    "UBERLÂNDIA": "UBERLÂNDIA SHOPPING",
    "UBERLANDIA": "UBERLÂNDIA SHOPPING",
    "CNB SHOPPING": "CONJUNTO NACIONAL",
    "CNB QUIOSQUE": "CONJUNTO NACIONAL QUIOSQUE",
    "QQ TAGUATINGA SHOPPING": "TAGUATINGA SHOPPING QQ",
    "ESTOQUE CD": "CD TAGUATINGA",
    "CD": "CD TAGUATINGA",
    "PASSEIO DAS ÁGUAS": "PASSEIO DAS AGUAS",
    "TERRACO SHOPPING": "TERRAÇO SHOPPING",
    "PARK": "PARK SHOPPING",
    "PARKSHOPPING": "PARK SHOPPING",
    "PARK SHOPPING": "PARK SHOPPING"
};


// ==========================================
// 🛡️ SISTEMA DE SEGURANÇA E FILTROS
// ==========================================

// Função Auxiliar: Descobre o CNPJ pelo Nome da Loja (Reverso)

function normStore(s: any): string {
  return String(s ?? "")
    .replace(/\u00A0/g, " ")   // NBSP -> espaço normal
    .replace(/\s+/g, " ")      // colapsa múltiplos espaços/tabs
    .trim()
    .toUpperCase();
}

function getCnpjByName(storeName: string): string | null {
  let cleanName = normStore(storeName);

  if (cleanName === 'PARTAGE') {
  return PARTAGE_CNPJ;
  }

  // 1) aplica correções (PARK -> PARK SHOPPING etc)
  const nomeCorrigido = CORRECAO_NOMES_SERVER[cleanName];
  if (nomeCorrigido) cleanName = normStore(nomeCorrigido);

  // 2) busca no mapa oficial
  for (const [cnpj, name] of Object.entries(LOJAS_MAP_GLOBAL)) {
    if (normStore(name) === cleanName) return cnpj;
  }

  return null;
}

function getAllowedStoreNamesFromUser(user: any): string[] {
  const explicit = String(user?.allowedStores || '')
    .split(',')
    .map((value: string) => normStore(value))
    .filter(Boolean)
    .map((value: string) =>
      CORRECAO_NOMES_SERVER[value]
        ? normStore(CORRECAO_NOMES_SERVER[value])
        : value
    );

  if (explicit.length > 0) {
    return Array.from(new Set(explicit));
  }

  const role = normStore(user?.role);

  // Somente conta de LOJA recebe o fallback pelo nome.
  if (role !== 'LOJA') return [];

  let candidate = normStore(user?.name)
    .replace(/^SSG\s+/, '')
    .trim();

  if (CORRECAO_NOMES_SERVER[candidate]) {
    candidate = normStore(
      CORRECAO_NOMES_SERVER[candidate]
    );
  }

  const official = Object.values(
    LOJAS_MAP_GLOBAL
  ).find((storeName) => {
    const normalizedStore =
      normStore(storeName);

    return (
      normalizedStore === candidate ||
      candidate.includes(normalizedStore) ||
      normalizedStore.includes(candidate)
    );
  });

  return official
    ? [normStore(official)]
    : [];
}

  function userHasNetworkScope(user: any): boolean {
    if (!user) return false;

    const role = normStore(user.role);

    const networkRoles = [
      'CEO',
      'DIRETOR',
      'DIRETORIA',
      'ADM',
      'ADMIN',
      'GESTOR',
      'SOCIO',
      'SÓCIO',
      'MASTER',
    ];

    const storeScopedRoles = [
      'LOJA',
      'VENDEDOR',
      'GERENTE LOJA',
      'GERENTE DE LOJA',
      'OPERADOR',
      'COLABORADOR',
    ];

    const storeScoped =
      storeScopedRoles.some(
        (item) =>
          role === item ||
          role.includes(item)
      );

    return (
      !storeScoped &&
      (
        networkRoles.includes(role) ||
        Boolean(user.isAdmin)
      )
    );
  }

// ==========================================
// 🛡️ SISTEMA DE SEGURANÇA E FILTROS (VERSÃO DEBUG)
// ==========================================

async function getSalesFilter(userId: string, tableType: 'vendas' | 'kpi'): Promise<string> {
    console.log(`\n🔍 [SECURITY CHECK] Validando acesso para UserID: "${userId}"`);

    if (!userId || userId === 'undefined' || userId === 'null' || userId === '') {
        console.warn("⛔ BLOQUEIO: UserID inválido ou não fornecido.");
        return "1=0"; 
    }

    // Busca usuário no Prisma (Agora apontando para o mesmo DB)
    const user = await prisma.user.findUnique({ where: { id: userId } });
    
    if (!user) {
        console.warn("⛔ BLOQUEIO: Usuário não encontrado no Banco de Dados.");
        return "1=0"; 
    }

    console.log(`👤 USUÁRIO: ${user.name} | CARGO: ${user.role}`);

    // 1. ESCOPO DE REDE x ESCOPO DE LOJA
    // Uma conta de LOJA nunca pode ganhar acesso
    // à rede inteira apenas porque possui isAdmin=true.

    const normalizedRole =
      normStore(user.role);

    const networkRoles = [
      'CEO',
      'DIRETOR',
      'DIRETORIA',
      'ADM',
      'ADMIN',
      'GESTOR',
      'SOCIO',
      'SÓCIO',
      'MASTER',
    ];

    const storeScopedRoles = [
      'LOJA',
      'VENDEDOR',
      'GERENTE LOJA',
      'GERENTE DE LOJA',
      'OPERADOR',
      'COLABORADOR',
    ];

    const roleIsStoreScoped =
      storeScopedRoles.some(
        (role) =>
          normalizedRole === role ||
          normalizedRole.includes(role)
      );

    const roleIsNetwork =
      networkRoles.includes(
        normalizedRole
      );

    // Só libera toda a rede se NÃO for conta
    // de loja e possuir perfil de rede.
    if (
      !roleIsStoreScoped &&
      (
        roleIsNetwork ||
        Boolean(user.isAdmin)
      )
    ) {
      console.log(
        "✅ ACESSO LIBERADO: Perfil de rede."
      );

      return "1=1";
    }

    // Usuário de loja / usuário restrito
    const correctedStoreNames =
      getAllowedStoreNamesFromUser(user);

    if (
      correctedStoreNames.length === 0
    ) {
      console.warn(
        "⛔ BLOQUEIO: Usuário não tem lojas vinculadas no cadastro."
      );

      return "1=0";
    }

    console.log(
      `🏢 Lojas Permitidas (Cadastro/Fallback seguro):`,
      correctedStoreNames
    );
    
    if (tableType === 'kpi') {
        // Tabela KPI usa NOME DA LOJA (Texto)
        // BLINDAGEM: Garante que as aspas estão certas
        const storesSql = correctedStoreNames.map(s => `'${s}'`).join(',');
        console.log(`🛡️ Filtro SQL (KPI): UPPER(loja) IN (${storesSql})`);
        return `UPPER(loja) IN (${storesSql})`;
    } else {
        // Tabela VENDAS usa CNPJ
        const cnpjs = correctedStoreNames.map(name => getCnpjByName(name)).filter((c): c is string => c !== null);
        
        if (cnpjs.length === 0) {
            console.error("🔴 ERRO CRÍTICO: Nenhuma das lojas do usuário foi encontrada no Mapa de CNPJ.");
            console.log("Dica: Verifique a grafia em LOJAS_MAP_GLOBAL no server.ts");
            return "1=0";
        }
        
        const cnpjsSql = cnpjs.map(c => `'${c}'`).join(',');
        console.log(`🛡️ Filtro SQL (Vendas): cnpj_empresa IN (${cnpjsSql})`);
        return `cnpj_empresa IN (${cnpjsSql})`;
    }
}

// =======================================================
// PAINEL DE METAS - TELEFLUXO
// =======================================================

app.use('/api/metas', createMetasRoutes({
  prisma,
  globalDbPath: GLOBAL_DB_PATH,
  annualDbPath: ANUAL_DB_PATH,
  getCnpjByName,
  getAllowedStoreNames: getAllowedStoreNamesFromUser,
  hasNetworkScope: userHasNetworkScope,
  knownStores: LOJAS_MAP_GLOBAL,
}));

// =======================================================
// 📦 VISÃO DETALHADA DE ESTOQUE - BASE CONFIÁVEL
// Rota usada pelo submenu "Visão Detalhada"
// Calcula estoque + vendas mês atual + vendas 60/90 dias no backend
// =======================================================

type EstoqueDetalhadoStoreAgg = {
  loja: string;
  regiao: string;
  estoque: number;
  vendasMes: number;
  vendas60: number;
  vendas90: number;
  giroDiario: number;
  coberturaDias: number | null;
};

type EstoqueDetalhadoProductAgg = {
  modelo: string;
  referencia: string;
  categoria: string;
  estoque: number;
  vendasMes: number;
  vendas60: number;
  vendas90: number;
  giroDiario: number;
  coberturaDias: number | null;
  stores: EstoqueDetalhadoStoreAgg[];
  debug: {
    matchedBy: string[];
    salesKeys: string[];
  };
};

const ESTOQUE_DETALHADO_STORE_REGIONS: Record<string, string> = {
  'ARAGUAIA SHOPPING': 'GOIÁS',
  'BOULEVARD SHOPPING': 'DF',
  'BRASILIA SHOPPING': 'DF',
  'CONJUNTO NACIONAL': 'DF',
  'CONJUNTO NACIONAL QUIOSQUE': 'DF',
  'GOIANIA SHOPPING': 'GOIÁS',
  'IGUATEMI SHOPPING': 'DF',
  'JK SHOPPING': 'DF',
  'PARK SHOPPING': 'DF',
  'PATIO BRASIL': 'DF',
  'TAGUATINGA SHOPPING': 'DF',
  'TERRAÇO SHOPPING': 'DF',
  'PARTAGE': 'DF',
  'UBERLÂNDIA SHOPPING': 'MINAS GERAIS',
  'UBERABA SHOPPING': 'MINAS GERAIS',
  'FLAMBOYANT SHOPPING': 'GOIÁS',
  'BURITI SHOPPING': 'GOIÁS',
  'PASSEIO DAS AGUAS': 'GOIÁS',
  'PORTAL SHOPPING': 'GOIÁS',
  'SHOPPING SUL': 'GOIÁS',
  'BURITI RIO VERDE': 'GOIÁS',
  'PARK ANAPOLIS': 'GOIÁS',
  'SHOPPING RECIFE': 'NORDESTE',
  'MANAIRA SHOPPING': 'NORDESTE',
  'IGUATEMI FORTALEZA': 'NORDESTE',
  'CD TAGUATINGA': 'CD',
};

function estoqueDetalhadoNormalizeText(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

type StockType = 'ESTOQUE' | 'AMOSTRA' | 'DOA';

function normalizeStockType(value: any): StockType {
  const text = estoqueDetalhadoNormalizeText(value)
    .replace(/\./g, '')
    .replace(/[_-]+/g, ' ');

  if (
    text.includes('AMOSTRA') ||
    text.includes('MOSTRUARIO') ||
    text.includes('DEMONSTRACAO') ||
    text.includes('EXPOSICAO')
  ) {
    return 'AMOSTRA';
  }

  if (text === 'DOA' || text.startsWith('DOA ') || text.endsWith(' DOA')) {
    return 'DOA';
  }

  return 'ESTOQUE';
}

function extractStockType(item: any): StockType {
  return normalizeStockType(
    item?.stockType ??
      item?.STOCK_TYPE ??
      item?.tipo_estoque ??
      item?.TIPO_ESTOQUE ??
      item?.estoque_tipo ??
      item?.ESTOQUE_TIPO ??
      item?.tipo_saldo ??
      item?.TIPO_SALDO ??
      item?.deposito ??
      item?.DEPOSITO ??
      item?.nome_deposito ??
      item?.NOME_DEPOSITO ??
      item?.descricao_deposito ??
      item?.DESCRICAO_DEPOSITO ??
      item?.desc_deposito ??
      item?.DESC_DEPOSITO ??
      item?.local_estoque ??
      item?.LOCAL_ESTOQUE ??
      item?.origem_estoque ??
      item?.ORIGEM_ESTOQUE ??
      item?.classificacao_estoque ??
      item?.CLASSIFICACAO_ESTOQUE ??
      item?.aba_origem ??
      item?.ABA_ORIGEM ??
      item?.sheet_name ??
      item?.SHEET_NAME ??
      'ESTOQUE'
  );
}

function stockInputHasKey(item: any, keys: string[]): boolean {
  return keys.some((key) =>
    Object.prototype.hasOwnProperty.call(item || {}, key)
  );
}

function stockInputQuantity(item: any, keys: string[]): number {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(item || {}, key)) continue;

    const value = estoqueDetalhadoToNumber(item[key]);

    if (Number.isFinite(value)) {
      return value;
    }
  }

  return 0;
}

function expandStockInputRows(item: any): any[] {
  const normalKeys = [
    'ESTOQUE',
    'estoque',
    'QTD_ESTOQUE',
    'qtd_estoque',
    'QUANTIDADE_ESTOQUE',
    'quantidade_estoque',
    'SALDO_ESTOQUE',
    'saldo_estoque',
  ];

  const sampleKeys = [
    'AMOSTRA',
    'amostra',
    'QTD_AMOSTRA',
    'qtd_amostra',
    'QUANTIDADE_AMOSTRA',
    'quantidade_amostra',
    'SALDO_AMOSTRA',
    'saldo_amostra',
  ];

  const doaKeys = [
    'DOA',
    'doa',
    'QTD_DOA',
    'qtd_doa',
    'QUANTIDADE_DOA',
    'quantidade_doa',
    'SALDO_DOA',
    'saldo_doa',
  ];

  const hasSeparatedQuantities =
    stockInputHasKey(item, normalKeys) ||
    stockInputHasKey(item, sampleKeys) ||
    stockInputHasKey(item, doaKeys);

  if (!hasSeparatedQuantities) {
    return [item];
  }

  const genericQuantity = estoqueDetalhadoToNumber(
    item?.QUANTIDADE ?? item?.quantity ?? item?.QTD ?? item?.qtd ?? 0
  );

  const normalQuantity = stockInputHasKey(item, normalKeys)
    ? stockInputQuantity(item, normalKeys)
    : genericQuantity;

  const candidates: Array<{
    stockType: StockType;
    quantity: number;
  }> = [
    {
      stockType: 'ESTOQUE',
      quantity: normalQuantity,
    },
    {
      stockType: 'AMOSTRA',
      quantity: stockInputQuantity(item, sampleKeys),
    },
    {
      stockType: 'DOA',
      quantity: stockInputQuantity(item, doaKeys),
    },
  ];

  const positiveRows = candidates
    .filter((candidate) => candidate.quantity > 0)
    .map((candidate) => ({
      ...item,
      __stockType: candidate.stockType,
      __stockQuantity: candidate.quantity,
    }));

  if (positiveRows.length > 0) {
    return positiveRows;
  }

  return [
    {
      ...item,
      __stockType: extractStockType(item),
      __stockQuantity: genericQuantity,
    },
  ];
}

function stockDeduplicationKey(row: any): string {
  const serial = estoqueDetalhadoNormalizeText(row?.serial || '');

  if (serial) {
    return `SERIAL|${serial}`;
  }

  return [
    'SEM_SERIAL',
    extractStockType(row),
    estoqueDetalhadoNormalizeKey(row?.cnpj || ''),
    estoqueDetalhadoNormalizeKey(row?.storeName || ''),
    estoqueDetalhadoNormalizeKey(row?.productCode || ''),
    estoqueDetalhadoNormalizeKey(row?.reference || ''),
    estoqueDetalhadoNormalizeKey(row?.description || ''),
    estoqueDetalhadoNormalizeKey(row?.category || ''),
  ].join('|');
}

function deduplicateStockRows<T extends Record<string, any>>(
  rows: T[]
): T[] {
  const unique = new Map<string, T>();

  for (const rawRow of rows) {
    const row = {
      ...rawRow,
      stockType: extractStockType(rawRow),
    } as T;

    const key = stockDeduplicationKey(row);
    const existing = unique.get(key);

    if (!existing) {
      unique.set(key, row);
      continue;
    }

    const existingUpdatedAt = new Date(
      existing.updatedAt || 0
    ).getTime();

    const currentUpdatedAt = new Date(
      row.updatedAt || 0
    ).getTime();

    const existingQty = estoqueDetalhadoToNumber(
      existing.quantity
    );

    const currentQty = estoqueDetalhadoToNumber(
      row.quantity
    );

    if (
      currentUpdatedAt > existingUpdatedAt ||
      (
        currentUpdatedAt === existingUpdatedAt &&
        currentQty > existingQty
      )
    ) {
      unique.set(key, row);
    }
  }

  return Array.from(unique.values());
}

function estoqueDetalhadoNormalizeKey(value: any): string {
  return estoqueDetalhadoNormalizeText(value).replace(/[^A-Z0-9]/g, '');
}

function estoqueDetalhadoToNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  const text = String(value).trim();
  if (!text) return 0;

  const normalized = text.includes(',')
    ? text.replace(/\./g, '').replace(',', '.')
    : text;

  const n = Number(normalized.replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function estoqueDetalhadoDateToIso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function estoqueDetalhadoAddDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function estoqueDetalhadoParseDate(value: any): Date | null {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const d = new Date(value);
    d.setHours(12, 0, 0, 0);
    return d;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 20000 && value < 80000) {
      const excelEpoch = new Date(Date.UTC(1899, 11, 30));
      const d = new Date(excelEpoch.getTime() + value * 86400000);
      return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0, 0, 0);
    }

    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const s = String(value).trim();
  if (!s) return null;

  if (/^\d+(\.\d+)?$/.test(s)) {
    return estoqueDetalhadoParseDate(Number(s));
  }

  const onlyDate = s.split(' ')[0] ?? '';

  const br = onlyDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) {
    return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]), 12, 0, 0, 0);
  }

  const brDash = onlyDate.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (brDash) {
    return new Date(Number(brDash[3]), Number(brDash[2]) - 1, Number(brDash[1]), 12, 0, 0, 0);
  }

  const iso = onlyDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 12, 0, 0, 0);
  }

  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function estoqueDetalhadoStoreName(row: any): string {
  const rawLoja =
    row?.loja ||
    row?.LOJA ||
    row?.nome_fantasia ||
    row?.NOME_FANTASIA ||
    row?.storeName ||
    row?.STORENAME ||
    '';

  const rawCnpj =
    row?.cnpj_empresa ||
    row?.CNPJ_EMPRESA ||
    row?.cnpj ||
    row?.CNPJ ||
    '';

  const cleanCnpj = String(rawCnpj || '').replace(/\D/g, '');

  if (cleanCnpj && LOJAS_MAP_GLOBAL[cleanCnpj]) {
    return LOJAS_MAP_GLOBAL[cleanCnpj];
  }

  const normalized = estoqueDetalhadoNormalizeText(rawLoja);
  return CORRECAO_NOMES_SERVER[normalized] || normalized || 'LOJA NÃO INFORMADA';
}

function estoqueDetalhadoGetAnnualDbPath(): string {
  const candidates = [
    ANUAL_DB_PATH,
    path.join(DATABASE_DIR, 'samsung_vendas_anual.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anuais.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anual.db'),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || ANUAL_DB_PATH;
}

async function estoqueDetalhadoTableExists(db: any, tableName: string): Promise<boolean> {
  const row = await db.get(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName]
  );

  return Boolean(row?.name);
}

function estoqueDetalhadoEnsureStore(
  product: EstoqueDetalhadoProductAgg,
  loja: string
): EstoqueDetalhadoStoreAgg {
  const safeLoja = loja || 'LOJA NÃO INFORMADA';

  let store = product.stores.find((item) => item.loja === safeLoja);

  if (!store) {
    store = {
      loja: safeLoja,
      regiao: ESTOQUE_DETALHADO_STORE_REGIONS[safeLoja] || 'OUTROS',
      estoque: 0,
      vendasMes: 0,
      vendas60: 0,
      vendas90: 0,
      giroDiario: 0,
      coberturaDias: null,
    };

    product.stores.push(store);
  }

  return store;
}

app.get('/api/estoque-visao-detalhada', async (req, res) => {
  let annualDb: any;
  let globalDb: any;

  try {
    const userId = String(req.query.userId || '');

    const now = new Date();
    now.setHours(12, 0, 0, 0);

    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const start60 = estoqueDetalhadoAddDays(now, -60);
    const start90 = estoqueDetalhadoAddDays(now, -90);

    const annualDbPath = estoqueDetalhadoGetAnnualDbPath();
    const securityFilter = await getSalesFilter(userId, 'vendas');

    const user = userId
      ? await prisma.user.findUnique({ where: { id: userId } })
      : null;

    const superRoles = ['CEO', 'DIRETOR', 'ADM', 'ADMIN', 'GESTOR', 'SÓCIO', 'MASTER'];
    const canSeeAll = Boolean(
      user?.isAdmin || superRoles.includes(String(user?.role || '').toUpperCase())
    );

    const allowedStores = String(user?.allowedStores || '')
      .split(',')
      .map((item) =>
        estoqueDetalhadoNormalizeText(
          CORRECAO_NOMES_SERVER[estoqueDetalhadoNormalizeText(item)] || item
        )
      )
      .filter(Boolean);

    const stockRows = await prisma.stock.findMany({
      select: {
        cnpj: true,
        storeName: true,
        productCode: true,
        reference: true,
        description: true,
        category: true,
        quantity: true,
      },
    });

    const productMap = new Map<string, EstoqueDetalhadoProductAgg>();
    const byReference = new Map<string, string>();
    const byDescription = new Map<string, string>();

    const getOrCreateProduct = (params: {
      productKey?: string;
      modelo: string;
      referencia?: string;
      categoria?: string;
      matchedBy: string;
      salesKey?: string;
    }): EstoqueDetalhadoProductAgg => {
      const referenciaKey = estoqueDetalhadoNormalizeKey(params.referencia || '');
      const descKey = estoqueDetalhadoNormalizeKey(params.modelo);

      const productKey =
        params.productKey ||
        byReference.get(referenciaKey) ||
        byDescription.get(descKey) ||
        descKey ||
        referenciaKey;

      let product = productMap.get(productKey);

      if (!product) {
        product = {
          modelo: params.modelo || params.referencia || 'PRODUTO NÃO INFORMADO',
          referencia: params.referencia || '',
          categoria: params.categoria || 'GERAL',
          estoque: 0,
          vendasMes: 0,
          vendas60: 0,
          vendas90: 0,
          giroDiario: 0,
          coberturaDias: null,
          stores: [],
          debug: {
            matchedBy: [],
            salesKeys: [],
          },
        };

        productMap.set(productKey, product);
      }

      if (!product.referencia && params.referencia) product.referencia = params.referencia;
      if ((!product.categoria || product.categoria === 'GERAL') && params.categoria) {
        product.categoria = params.categoria;
      }

      if (!product.debug.matchedBy.includes(params.matchedBy)) {
        product.debug.matchedBy.push(params.matchedBy);
      }

      if (params.salesKey && !product.debug.salesKeys.includes(params.salesKey)) {
        product.debug.salesKeys.push(params.salesKey);
      }

      if (referenciaKey) byReference.set(referenciaKey, productKey);
      if (descKey) byDescription.set(descKey, productKey);

      return product;
    };

    for (const stock of stockRows) {
      const loja = estoqueDetalhadoStoreName(stock);

      if (
        !canSeeAll &&
        allowedStores.length > 0 &&
        !allowedStores.includes(estoqueDetalhadoNormalizeText(loja))
      ) {
        continue;
      }

      const modelo = String(stock.description || '').trim();
      if (!modelo) continue;

      const referencia = String(stock.reference || stock.productCode || '').trim();
      const productKey =
        estoqueDetalhadoNormalizeKey(referencia) || estoqueDetalhadoNormalizeKey(modelo);

      const product = getOrCreateProduct({
        productKey,
        modelo,
        referencia,
        categoria: String(stock.category || 'GERAL').toUpperCase(),
        matchedBy: 'ESTOQUE',
      });

      const qty = estoqueDetalhadoToNumber(stock.quantity);

      product.estoque += qty;
      estoqueDetalhadoEnsureStore(product, loja).estoque += qty;
    }

    const addSale = (row: any, bucket: 'MES' | 'ANUAL') => {
      const date = estoqueDetalhadoParseDate(
        row.data_emissao || row.DATA_EMISSAO || row.data || row.DATA
      );

      if (!date) return;

      const qty = estoqueDetalhadoToNumber(
        row.qtd_real ??
          row.QTD_REAL ??
          row.quantidade ??
          row.QUANTIDADE ??
          row.qtd ??
          row.QTD ??
          1
      );

      if (!qty) return;

      const referencia = String(
        row.referencia || row.REFERENCIA || row.codigo_produto || row.CODIGO_PRODUTO || ''
      ).trim();

      const descricao = String(
        row.descricao || row.DESCRICAO || row.produto || row.PRODUTO || referencia || ''
      ).trim();

      if (!referencia && !descricao) return;

      const referenciaKey = estoqueDetalhadoNormalizeKey(referencia);
      const descKey = estoqueDetalhadoNormalizeKey(descricao);

      const productKey =
        byReference.get(referenciaKey) ||
        byDescription.get(descKey) ||
        referenciaKey ||
        descKey;

      const product = getOrCreateProduct({
        productKey,
        modelo: descricao || referencia,
        referencia,
        categoria: String(
          row.categoria_real ||
            row.CATEGORIA_REAL ||
            row.categoria ||
            row.CATEGORIA ||
            row.familia ||
            row.FAMILIA ||
            'GERAL'
        ).toUpperCase(),
        matchedBy: byReference.get(referenciaKey)
          ? 'REFERENCIA'
          : byDescription.get(descKey)
            ? 'DESCRICAO'
            : 'VENDA_SEM_ESTOQUE',
        salesKey: referenciaKey || descKey,
      });

      const loja = estoqueDetalhadoStoreName(row);
      const store = estoqueDetalhadoEnsureStore(product, loja);

      if (bucket === 'MES' && date >= startMonth && date <= now) {
        product.vendasMes += qty;
        store.vendasMes += qty;
      }

      if (bucket === 'ANUAL') {
        if (date >= start60 && date <= now) {
          product.vendas60 += qty;
          store.vendas60 += qty;
        }

        if (date >= start90 && date <= now) {
          product.vendas90 += qty;
          store.vendas90 += qty;
        }
      }
    };

    if (fs.existsSync(GLOBAL_DB_PATH)) {
      globalDb = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

      const hasDetailed = await estoqueDetalhadoTableExists(globalDb, 'vendas_detalhadas_imei');
      const hasLegacy = await estoqueDetalhadoTableExists(globalDb, 'vendas');

      if (hasDetailed) {
        const rows = await globalDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            nome_fantasia AS loja,
            referencia,
            codigo_produto,
            descricao,
            categoria,
            quantidade
          FROM vendas_detalhadas_imei
          WHERE ${securityFilter}
        `);

        rows.forEach((row: any) => addSale(row, 'MES'));
      } else if (hasLegacy) {
        const rows = await globalDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            NULL AS loja,
            familia AS referencia,
            descricao,
            familia AS categoria,
            quantidade
          FROM vendas
          WHERE ${securityFilter}
        `);

        rows.forEach((row: any) => addSale(row, 'MES'));
      }

      await globalDb.close();
      globalDb = null;
    }

    if (fs.existsSync(annualDbPath)) {
      annualDb = await open({ filename: annualDbPath, driver: sqlite3.Database });

      const hasRaw = await estoqueDetalhadoTableExists(annualDb, 'vendas_anuais_raw');
      const hasAnnual = await estoqueDetalhadoTableExists(annualDb, 'vendas_anuais');

      if (hasRaw) {
        const rows = await annualDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            loja,
            referencia,
            codigo_produto,
            descricao,
            categoria,
            categoria_real,
            quantidade,
            qtd_real,
            cancelado
          FROM vendas_anuais_raw
          WHERE COALESCE(cancelado, 'N') = 'N'
            AND ${securityFilter}
        `);

        rows.forEach((row: any) => addSale(row, 'ANUAL'));
      } else if (hasAnnual) {
        const rows = await annualDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            loja,
            familia AS referencia,
            descricao,
            familia AS categoria,
            quantidade
          FROM vendas_anuais
          WHERE ${securityFilter}
        `);

        rows.forEach((row: any) => addSale(row, 'ANUAL'));
      }

      await annualDb.close();
      annualDb = null;
    }

    const products = Array.from(productMap.values()).map((product) => {
      product.giroDiario = product.vendas90 > 0 ? product.vendas90 / 90 : 0;
      product.coberturaDias = product.giroDiario > 0 ? product.estoque / product.giroDiario : null;

      product.stores = product.stores
        .map((store) => ({
          ...store,
          giroDiario: store.vendas90 > 0 ? store.vendas90 / 90 : 0,
          coberturaDias: store.vendas90 > 0 ? store.estoque / (store.vendas90 / 90) : null,
        }))
        .sort((a, b) => b.estoque - a.estoque || b.vendas90 - a.vendas90 || a.loja.localeCompare(b.loja));

      return product;
    });

    products.sort((a, b) => b.estoque - a.estoque || b.vendas90 - a.vendas90 || a.modelo.localeCompare(b.modelo));

    return res.json({
      success: true,
      generatedAt: new Date().toISOString(),
      periodo: {
        mesAtualInicio: estoqueDetalhadoDateToIso(startMonth),
        ultimos60Inicio: estoqueDetalhadoDateToIso(start60),
        ultimos90Inicio: estoqueDetalhadoDateToIso(start90),
        hoje: estoqueDetalhadoDateToIso(now),
      },
      sources: {
        estoque: 'Prisma Stock / dev.db',
        vendasMes: GLOBAL_DB_PATH,
        vendas60e90: annualDbPath,
      },
      total: products.length,
      products,
    });
  } catch (error: any) {
    console.error('Erro /api/estoque-visao-detalhada:', error);

    try {
      if (globalDb) await globalDb.close();
      if (annualDb) await annualDb.close();
    } catch {}

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao montar visão detalhada de estoque.',
    });
  }
});

// =======================================================
// ⚡ PAINEL DIRETORIA / ACESSO RÁPIDO DE APARELHOS
// Rota usada pelo submenu "Painel Diretoria > Acesso Rápido"
// Consolida: estoque atual + vendas do mês + vendas do ano
// Agrupa aparelhos por modelo base e deixa cores/variações no detalhe
// =======================================================

type AcessoRapidoVariacaoAgg = {
  id: string;
  modeloCompleto: string;
  referencia: string;
  categoria: string;
  cor: string;
  quantidade: number;
  quantidadeAmostra: number;
  quantidadeDoa: number;
  vendasMes: number;
  vendasAno: number;
};

type AcessoRapidoStoreAgg = {
  loja: string;
  regiao: string;
  quantidade: number;
  quantidadeAmostra: number;
  quantidadeDoa: number;
  vendasMes: number;
  vendasAno: number;
  variacoes: AcessoRapidoVariacaoAgg[];
};

type AcessoRapidoProductAgg = {
  id: string;
  modelo: string;
  referencia: string;
  categoria: string;
  quantidade: number;
  quantidadeAmostra: number;
  quantidadeDoa: number;
  vendasMes: number;
  vendasAno: number;
  lojasComEstoque: number;
  status: 'COM_ESTOQUE' | 'SEM_ESTOQUE' | 'SEM_GIRO_MES' | 'ALTO_GIRO';
  lojas: AcessoRapidoStoreAgg[];
  variacoes: AcessoRapidoVariacaoAgg[];
};

function acessoRapidoSearchKey(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]/gi, '')
    .toUpperCase()
    .trim();
}

function acessoRapidoCleanName(value: any): string {
  return String(value || '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function acessoRapidoDetectColor(description: any): string {
  const text = estoqueDetalhadoNormalizeText(description);

  const colorMap: Record<string, string> = {
    JETBLACK: 'JetBlack',
    'JET BLACK': 'JetBlack',
    PRETO: 'Preto',
    BLACK: 'Preto',
    BRANCO: 'Branco',
    WHITE: 'Branco',
    ROSA: 'Rosa',
    PINK: 'Rosa',
    AZUL: 'Azul',
    BLUE: 'Azul',
    VERDE: 'Verde',
    GREEN: 'Verde',
    CINZA: 'Cinza',
    GRAY: 'Cinza',
    GREY: 'Cinza',
    GRAFITE: 'Grafite',
    GRAPHITE: 'Grafite',
    VIOLETA: 'Violeta',
    VIOLET: 'Violeta',
    LAVANDA: 'Lavanda',
    LAVENDER: 'Lavanda',
    AMARELO: 'Amarelo',
    YELLOW: 'Amarelo',
    VERMELHO: 'Vermelho',
    RED: 'Vermelho',
    BEGE: 'Bege',
    BEIGE: 'Bege',
    PRATA: 'Prata',
    SILVER: 'Prata',
    DOURADO: 'Dourado',
    GOLD: 'Dourado',
    CREME: 'Creme',
    CREAM: 'Creme',
    TITANIUM: 'Titânio',
    TITANIO: 'Titânio',
    TITÂNIO: 'Titânio',
  };

  const keys = Object.keys(colorMap).sort((a, b) => b.length - a.length);

  for (const key of keys) {
    const keyNormalized = estoqueDetalhadoNormalizeText(key);
    const pattern = new RegExp(`(^|\\s|-)${keyNormalized.replace(/\s+/g, '\\s+')}(\\s|-|$)`, 'i');

    if (pattern.test(text)) {
      return colorMap[key] || 'Cor não identificada';
    }
  }

  return 'Cor não identificada';
}

function acessoRapidoBaseModel(description: any, reference?: any): string {
  let text = acessoRapidoCleanName(description);

  if (!text && reference) {
    text = acessoRapidoCleanName(reference);
  }

  if (!text) {
    return 'PRODUTO NÃO INFORMADO';
  }

  const colorWords = [
    // CORES COMPOSTAS PRIMEIRO
    'AZUL CLARO',
    'AZUL MARINHO',
    'LIGHT BLUE',
    'ICE BLUE',
    'NATURAL TITANIUM',
    'DESERT TITANIUM',
    'WHITE TITANIUM',
    'BLACK TITANIUM',
    'TITANIUM GRAY',

    // CORES SIMPLES
    'MARINHO',
    'NAVY',
    'JET BLACK',
    'JETBLACK',
    'PRETO',
    'BLACK',
    'BRANCO',
    'WHITE',
    'ROSA',
    'PINK',
    'AZUL',
    'BLUE',
    'VERDE',
    'GREEN',
    'CINZA',
    'GRAY',
    'GREY',
    'GRAFITE',
    'GRAPHITE',
    'VIOLETA',
    'VIOLET',
    'LAVANDA',
    'LAVENDER',
    'AMARELO',
    'YELLOW',
    'VERMELHO',
    'RED',
    'BEGE',
    'BEIGE',
    'PRATA',
    'SILVER',
    'DOURADO',
    'GOLD',
    'CREME',
    'CREAM',
    'TITANIUM',
    'TITANIO',
    'TITÂNIO',
    'NATURAL',
    'DESERT',
    'ULTRAMARINO'
  ];

  let base = ` ${text} `;

  for (const color of colorWords.sort((a, b) => b.length - a.length)) {
    const escaped = color.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    base = base.replace(
      new RegExp(`\\s${escaped}\\s*$`, 'i'),
      ' '
    );

    base = base.replace(
      new RegExp(`\\s${escaped}\\s`, 'gi'),
      ' '
    );
  }

  base = base
    .replace(/\s+/g, ' ')
    .replace(/\s+-\s+/g, ' ')
    .trim();

  return base || text;
}

function acessoRapidoMakeProductId(value: any): string {
  const normalized = acessoRapidoSearchKey(value);
  return normalized || `PRODUTO-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function acessoRapidoGetStatus(params: {
  quantidade: number;
  vendasMes: number;
  vendasAno: number;
}): 'COM_ESTOQUE' | 'SEM_ESTOQUE' | 'SEM_GIRO_MES' | 'ALTO_GIRO' {
  if (params.quantidade <= 0) return 'SEM_ESTOQUE';
  if (params.vendasMes <= 0 && params.vendasAno <= 0) return 'SEM_GIRO_MES';
  if (params.vendasMes >= 10) return 'ALTO_GIRO';
  return 'COM_ESTOQUE';
}

function acessoRapidoEnsureLoja(
  product: AcessoRapidoProductAgg,
  loja: string
): AcessoRapidoStoreAgg {
  const safeLoja = loja || 'LOJA NÃO INFORMADA';

  let store = product.lojas.find((item) => item.loja === safeLoja);

  if (!store) {
    store = {
      loja: safeLoja,
      regiao: ESTOQUE_DETALHADO_STORE_REGIONS[safeLoja] || 'OUTROS',
      quantidade: 0,
      quantidadeAmostra: 0,
      quantidadeDoa: 0,
      vendasMes: 0,
      vendasAno: 0,
      variacoes: [],
    };

    product.lojas.push(store);
  }

  return store;
}

function acessoRapidoEnsureVariacao(
  lista: AcessoRapidoVariacaoAgg[],
  params: {
    modeloCompleto: string;
    referencia: string;
    categoria: string;
    cor: string;
  }
): AcessoRapidoVariacaoAgg {
  const id = acessoRapidoSearchKey(`${params.modeloCompleto} ${params.referencia} ${params.cor}`);

  let variacao = lista.find((item) => item.id === id);

  if (!variacao) {
    variacao = {
      id,
      modeloCompleto: params.modeloCompleto,
      referencia: params.referencia,
      categoria: params.categoria,
      cor: params.cor,
      quantidade: 0,
      quantidadeAmostra: 0,
      quantidadeDoa: 0,
      vendasMes: 0,
      vendasAno: 0,
    };

    lista.push(variacao);
  }

  return variacao;
}

app.get('/api/diretoria/acesso-rapido-aparelhos', async (req, res) => {
  let globalDb: any;
  let annualDb: any;

  try {
    const userId = String(req.query.userId || '');

    if (!userId || userId === 'undefined' || userId === 'null') {
      return res.status(400).json({
        success: false,
        error: 'Usuário não informado.',
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuário não encontrado.',
      });
    }

    const role = estoqueDetalhadoNormalizeText(user.role);
    const superRoles = ['CEO', 'DIRETOR', 'ADM', 'ADMIN', 'GESTOR', 'SÓCIO', 'SOCIO', 'MASTER'];

    const canSeeAll = Boolean(user.isAdmin || superRoles.includes(role));

    if (!canSeeAll) {
      return res.status(403).json({
        success: false,
        error: 'Acesso permitido apenas para diretoria/administradores.',
      });
    }

    const now = new Date();
    now.setHours(12, 0, 0, 0);

    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const startYear = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);

    const startMonthIso = estoqueDetalhadoDateToIso(startMonth);
    const startYearIso = estoqueDetalhadoDateToIso(startYear);
    const todayIso = estoqueDetalhadoDateToIso(now);

    const securityFilter = await getSalesFilter(userId, 'vendas');
    const annualDbPath = estoqueDetalhadoGetAnnualDbPath();

    const productMap = new Map<string, AcessoRapidoProductAgg>();
    const byReference = new Map<string, string>();
    const byDescription = new Map<string, string>();
    const byBaseModel = new Map<string, string>();

        // Catálogo histórico: código/referência -> descrição real do produto
    const descriptionByReference = new Map<string, string>();

    const isWeakProductName = (
      value: any,
      reference?: any
    ): boolean => {
      const name = acessoRapidoCleanName(value);
      const nameKey = acessoRapidoSearchKey(name);
      const referenceKey = acessoRapidoSearchKey(reference);

      if (!nameKey) return true;

      // Exemplos inválidos como nome: 7370, 7368, 7322...
      if (/^\d+$/.test(nameKey)) return true;

      // A descrição é apenas uma repetição do código.
      if (referenceKey && nameKey === referenceKey) return true;

      return false;
    };

    const registerProductDescription = (
      reference: any,
      description: any,
      force = false
    ) => {
      const referenceKey = acessoRapidoSearchKey(reference);
      const cleanDescription =
        acessoRapidoCleanName(description);

      if (
        !referenceKey ||
        !cleanDescription ||
        isWeakProductName(cleanDescription, reference)
      ) {
        return;
      }

      const current =
        descriptionByReference.get(referenceKey);

      if (
        force ||
        !current ||
        isWeakProductName(current, reference)
      ) {
        descriptionByReference.set(
          referenceKey,
          cleanDescription
        );
      }
    };

    const resolveProductDescription = (
      description: any,
      reference: any
    ): string => {
      const cleanDescription =
        acessoRapidoCleanName(description);

      if (
        cleanDescription &&
        !isWeakProductName(cleanDescription, reference)
      ) {
        return cleanDescription;
      }

      const referenceKey =
        acessoRapidoSearchKey(reference);

      const catalogDescription =
        descriptionByReference.get(referenceKey);

      if (catalogDescription) {
        return catalogDescription;
      }

      return cleanDescription ||
        acessoRapidoCleanName(reference);
  };

    const getOrCreateProduct = (params: {
      modeloCompleto: string;
      referencia?: string;
      categoria?: string;
    }): AcessoRapidoProductAgg => {
      const modeloCompleto = acessoRapidoCleanName(params.modeloCompleto || params.referencia || 'PRODUTO NÃO INFORMADO');
      const referencia = acessoRapidoCleanName(params.referencia || '');
      const categoria = acessoRapidoCleanName(params.categoria || 'GERAL').toUpperCase();

      const modeloBase = acessoRapidoBaseModel(modeloCompleto, referencia);
      const baseKey = acessoRapidoSearchKey(modeloBase);
      const referenceKey = acessoRapidoSearchKey(referencia);
      const descriptionKey = acessoRapidoSearchKey(modeloCompleto);

      const mapKey =
        byBaseModel.get(baseKey) ||
        byReference.get(referenceKey) ||
        byDescription.get(descriptionKey) ||
        baseKey ||
        referenceKey ||
        descriptionKey ||
        acessoRapidoMakeProductId(modeloBase);

      let product = productMap.get(mapKey);

      if (!product) {
        product = {
          id: mapKey,
          modelo: modeloBase,
          referencia,
          categoria,
          quantidade: 0,
          quantidadeAmostra: 0,
          quantidadeDoa: 0,
          vendasMes: 0,
          vendasAno: 0,
          lojasComEstoque: 0,
          status: 'SEM_ESTOQUE',
          lojas: [],
          variacoes: [],
        };

        productMap.set(mapKey, product);
      }

      if (!product.referencia && referencia) {
  product.referencia = referencia;
          }

          if (
            (!product.categoria ||
              product.categoria === 'GERAL') &&
            categoria
          ) {
            product.categoria = categoria;
          }

          // Se o produto nasceu como "7370", mas depois encontramos
          // "GALAXY S26 ULTRA...", substitui o nome numérico.
          if (
            isWeakProductName(product.modelo, product.referencia) &&
            !isWeakProductName(modeloBase, referencia)
          ) {
            product.modelo = modeloBase;
          }

      if (baseKey) byBaseModel.set(baseKey, mapKey);
      if (referenceKey) byReference.set(referenceKey, mapKey);
      if (descriptionKey) byDescription.set(descriptionKey, mapKey);

      return product;
    };

    // Recupera descrições de aparelhos que já passaram pelo
    // estoque, mesmo que hoje estejam com estoque zerado.
    const imeiHistoryRows =
      await prisma.imeiHistory.findMany({
        select: {
          productCode: true,
          description: true,
        },
      });

    for (const history of imeiHistoryRows) {
      registerProductDescription(
        history.productCode,
        history.description
      );
    }

    const stockRows = deduplicateStockRows(
      await prisma.stock.findMany({
        orderBy: {
          updatedAt: 'desc',
        },
        select: {
          cnpj: true,
          storeName: true,
          productCode: true,
          reference: true,
          description: true,
          category: true,
          quantity: true,
          serial: true,
          stockType: true,
          updatedAt: true,
        },
      })
    );

    for (const stock of stockRows) {
        const modeloCompleto =
          acessoRapidoCleanName(
            stock.description || ''
          );

        if (!modeloCompleto) continue;

        const loja =
          estoqueDetalhadoStoreName(stock);

        const referencia =
          acessoRapidoCleanName(
            stock.reference ||
            stock.productCode ||
            ''
          );

        registerProductDescription(
          referencia,
          modeloCompleto,
          true
        );

        const categoria =
          acessoRapidoCleanName(
            stock.category || 'GERAL'
          ).toUpperCase();

        const quantidade =
          estoqueDetalhadoToNumber(
            stock.quantity
          );

      const stockType = normalizeStockType(stock.stockType);
      const cor = acessoRapidoDetectColor(modeloCompleto);

      const product = getOrCreateProduct({
        modeloCompleto,
        referencia,
        categoria,
      });

      const store = acessoRapidoEnsureLoja(product, loja);

      const productVariation = acessoRapidoEnsureVariacao(product.variacoes, {
        modeloCompleto,
        referencia,
        categoria,
        cor,
      });

      const storeVariation = acessoRapidoEnsureVariacao(store.variacoes, {
        modeloCompleto,
        referencia,
        categoria,
        cor,
      });

      if (stockType === 'AMOSTRA') {
        product.quantidadeAmostra += quantidade;
        store.quantidadeAmostra += quantidade;
        productVariation.quantidadeAmostra += quantidade;
        storeVariation.quantidadeAmostra += quantidade;
      } else if (stockType === 'DOA') {
        product.quantidadeDoa += quantidade;
        store.quantidadeDoa += quantidade;
        productVariation.quantidadeDoa += quantidade;
        storeVariation.quantidadeDoa += quantidade;
      } else {
        product.quantidade += quantidade;
        store.quantidade += quantidade;
        productVariation.quantidade += quantidade;
        storeVariation.quantidade += quantidade;
      }
    
    }

    const addSale = (row: any, origem: 'MES' | 'ANO') => {
      const date = estoqueDetalhadoParseDate(
        row.data_emissao || row.DATA_EMISSAO || row.data || row.DATA
      );

      if (!date) return;

      const quantidade = estoqueDetalhadoToNumber(
        row.qtd_real ??
          row.QTD_REAL ??
          row.quantidade ??
          row.QUANTIDADE ??
          row.qtd ??
          row.QTD ??
          0
      );

      if (!quantidade) return;

      const referencia = acessoRapidoCleanName(
  row.referencia ||
    row.REFERENCIA ||
    row.codigo_produto ||
    row.CODIGO_PRODUTO ||
    row.familia ||
    row.FAMILIA ||
    ''
);

      const descricaoInformada =
        acessoRapidoCleanName(
          row.descricao ||
            row.DESCRICAO ||
            row.produto ||
            row.PRODUTO ||
            ''
        );

      const categoria =
        acessoRapidoCleanName(
          row.categoria_real ||
            row.CATEGORIA_REAL ||
            row.categoria ||
            row.CATEGORIA ||
            row.familia ||
            row.FAMILIA ||
            'GERAL'
        ).toUpperCase();

      // VALE não é aparelho e não deve aparecer
      // no Acesso Rápido de Aparelhos.
      if (
        acessoRapidoSearchKey(categoria) === 'VALE'
      ) {
        return;
      }

      const descricao =
        resolveProductDescription(
          descricaoInformada,
          referencia
        );

      if (!referencia && !descricao) return;

      if (!referencia && !descricao) return;

      const referenceKey = acessoRapidoSearchKey(referencia);
      const descriptionKey = acessoRapidoSearchKey(descricao);
      const baseKey = acessoRapidoSearchKey(acessoRapidoBaseModel(descricao, referencia));

      const productKey =
        byReference.get(referenceKey) ||
        byDescription.get(descriptionKey) ||
        byBaseModel.get(baseKey) ||
        baseKey ||
        referenceKey ||
        descriptionKey;

      const product =
          productKey && productMap.get(productKey)
            ? productMap.get(productKey)!
            : getOrCreateProduct({
                modeloCompleto: descricao || referencia,
                referencia,
                categoria,
              });

        // Caso o produto tenha sido criado anteriormente apenas com o código,
        // substitui pelo nome verdadeiro quando uma descrição válida aparecer.
        if (
          isWeakProductName(product.modelo, product.referencia) &&
          !isWeakProductName(descricao, referencia)
        ) {
          product.modelo = acessoRapidoBaseModel(
            descricao,
            referencia
          );
        }
      const loja = estoqueDetalhadoStoreName(row);
      const store = acessoRapidoEnsureLoja(product, loja);
      const cor = acessoRapidoDetectColor(descricao);

      const productVariation = acessoRapidoEnsureVariacao(product.variacoes, {
        modeloCompleto: descricao || referencia,
        referencia,
        categoria: product.categoria,
        cor,
      });

      const storeVariation = acessoRapidoEnsureVariacao(store.variacoes, {
        modeloCompleto: descricao || referencia,
        referencia,
        categoria: product.categoria,
        cor,
      });

      if (origem === 'MES') {
        if (date >= startMonth && date <= now) {
          product.vendasMes += quantidade;
          store.vendasMes += quantidade;
          productVariation.vendasMes += quantidade;
          storeVariation.vendasMes += quantidade;
        }

        return;
      }

      if (origem === 'ANO') {
        if (date >= startYear && date <= now) {
          product.vendasAno += quantidade;
          store.vendasAno += quantidade;
          productVariation.vendasAno += quantidade;
          storeVariation.vendasAno += quantidade;
        }
      }
    };

    if (fs.existsSync(GLOBAL_DB_PATH)) {
      globalDb = await open({
        filename: GLOBAL_DB_PATH,
        driver: sqlite3.Database,
      });

      const hasDetailed = await estoqueDetalhadoTableExists(globalDb, 'vendas_detalhadas_imei');
      const hasLegacy = await estoqueDetalhadoTableExists(globalDb, 'vendas');

      if (hasDetailed) {
        const rows = await globalDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            nome_fantasia AS loja,
            referencia,
            codigo_produto,
            descricao,
            categoria,
            quantidade
          FROM vendas_detalhadas_imei
          WHERE ${securityFilter}
            AND data_emissao >= ?
            AND data_emissao <= ?
        `, [startMonthIso, todayIso]);

        rows.forEach((row: any) => addSale(row, 'MES'));
      } else if (hasLegacy) {
        const rows = await globalDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            NULL AS loja,
            familia AS referencia,
            descricao,
            familia AS categoria,
            quantidade
          FROM vendas
          WHERE ${securityFilter}
            AND data_emissao >= ?
            AND data_emissao <= ?
        `, [startMonthIso, todayIso]);

        rows.forEach((row: any) => addSale(row, 'MES'));
      }

      await globalDb.close();
      globalDb = null;
    }

    if (fs.existsSync(annualDbPath)) {
      annualDb = await open({
        filename: annualDbPath,
        driver: sqlite3.Database,
      });

      const hasRaw = await estoqueDetalhadoTableExists(annualDb, 'vendas_anuais_raw');
      const hasAnnual = await estoqueDetalhadoTableExists(annualDb, 'vendas_anuais');

      if (hasRaw) {
        const rows = await annualDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            loja,
            referencia,
            codigo_produto,
            descricao,
            categoria,
            categoria_real,
            qtd_real,
            quantidade
          FROM vendas_anuais_raw
          WHERE ${securityFilter}
            AND data_emissao >= ?
            AND data_emissao <= ?
        `, [startYearIso, todayIso]);

        rows.forEach((row: any) => addSale(row, 'ANO'));
      } else if (hasAnnual) {
        const rows = await annualDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            loja,
            familia AS referencia,
            familia AS descricao,
            familia AS categoria,
            quantidade
          FROM vendas_anuais
          WHERE ${securityFilter}
            AND data_emissao >= ?
            AND data_emissao <= ?
        `, [startYearIso, todayIso]);

        rows.forEach((row: any) => addSale(row, 'ANO'));
      }

      await annualDb.close();
      annualDb = null;
    }

    let produtos = Array.from(productMap.values()).map((product) => {
  product.variacoes = product.variacoes
    .map((variacao) => ({
      ...variacao,
      quantidade: Number(variacao.quantidade.toFixed(2)),
      quantidadeAmostra: Number(
        variacao.quantidadeAmostra.toFixed(2)
      ),
      quantidadeDoa: Number(
        variacao.quantidadeDoa.toFixed(2)
      ),
      vendasMes: Number(variacao.vendasMes.toFixed(2)),
      vendasAno: Number(variacao.vendasAno.toFixed(2)),
    }))
    .filter(
      (variacao) =>
        variacao.quantidade > 0 ||
        variacao.quantidadeAmostra > 0 ||
        variacao.quantidadeDoa > 0 ||
        variacao.vendasMes > 0 ||
        variacao.vendasAno > 0
    )
    .sort(
      (a, b) =>
        b.quantidade - a.quantidade ||
        b.quantidadeAmostra - a.quantidadeAmostra ||
        b.quantidadeDoa - a.quantidadeDoa ||
        a.cor.localeCompare(b.cor)
    );

      product.lojas = product.lojas
        .map((loja) => ({
          ...loja,
          quantidade: Number(loja.quantidade.toFixed(2)),
          quantidadeAmostra: Number(
            loja.quantidadeAmostra.toFixed(2)
          ),
          quantidadeDoa: Number(
            loja.quantidadeDoa.toFixed(2)
          ),
          vendasMes: Number(loja.vendasMes.toFixed(2)),
          vendasAno: Number(loja.vendasAno.toFixed(2)),
          variacoes: loja.variacoes
            .map((variacao) => ({
              ...variacao,
              quantidade: Number(
                variacao.quantidade.toFixed(2)
              ),
              quantidadeAmostra: Number(
                variacao.quantidadeAmostra.toFixed(2)
              ),
              quantidadeDoa: Number(
                variacao.quantidadeDoa.toFixed(2)
              ),
              vendasMes: Number(
                variacao.vendasMes.toFixed(2)
              ),
              vendasAno: Number(
                variacao.vendasAno.toFixed(2)
              ),
            }))
            .filter(
              (variacao) =>
                variacao.quantidade > 0 ||
                variacao.quantidadeAmostra > 0 ||
                variacao.quantidadeDoa > 0 ||
                variacao.vendasMes > 0 ||
                variacao.vendasAno > 0
            )
            .sort(
              (a, b) =>
                b.quantidade - a.quantidade ||
                b.quantidadeAmostra - a.quantidadeAmostra ||
                b.quantidadeDoa - a.quantidadeDoa ||
                a.cor.localeCompare(b.cor)
            ),
        }))
        .filter(
          (loja) =>
            loja.quantidade > 0 ||
            loja.quantidadeAmostra > 0 ||
            loja.quantidadeDoa > 0 ||
            loja.vendasMes > 0 ||
            loja.vendasAno > 0
        )
        .sort(
          (a, b) =>
            b.quantidade - a.quantidade ||
            b.quantidadeAmostra - a.quantidadeAmostra ||
            b.quantidadeDoa - a.quantidadeDoa ||
            b.vendasMes - a.vendasMes ||
            a.loja.localeCompare(b.loja)
        );

      product.quantidade = Number(
        product.quantidade.toFixed(2)
      );

      product.quantidadeAmostra = Number(
        product.quantidadeAmostra.toFixed(2)
      );

      product.quantidadeDoa = Number(
        product.quantidadeDoa.toFixed(2)
      );

      product.vendasMes = Number(
        product.vendasMes.toFixed(2)
      );

      product.vendasAno = Number(
        product.vendasAno.toFixed(2)
      );

      product.lojasComEstoque = product.lojas.filter(
        (loja) => loja.quantidade > 0
      ).length;

      product.status = acessoRapidoGetStatus({
        quantidade: product.quantidade,
        vendasMes: product.vendasMes,
        vendasAno: product.vendasAno,
      });

      return product;
    });

    produtos.sort(
      (a, b) =>
        b.quantidade - a.quantidade ||
        b.quantidadeAmostra - a.quantidadeAmostra ||
        b.quantidadeDoa - a.quantidadeDoa ||
        b.vendasMes - a.vendasMes ||
        b.vendasAno - a.vendasAno ||
        a.modelo.localeCompare(b.modelo)
    );

    const resumo = {
      modelos: produtos.length,
      modelosComEstoque: produtos.filter((item) => item.quantidade > 0).length,
      modelosVendidosMes: produtos.filter((item) => item.vendasMes > 0).length,
      modelosComAmostra: produtos.filter((item) => item.quantidadeAmostra > 0).length,
      modelosComDoa: produtos.filter((item) => item.quantidadeDoa > 0).length,
      quantidade: Number(produtos.reduce((acc, item) => acc + item.quantidade, 0).toFixed(2)),
      quantidadeAmostra: Number(produtos.reduce((acc, item) => acc + item.quantidadeAmostra, 0).toFixed(2)),
      quantidadeDoa: Number(produtos.reduce((acc, item) => acc + item.quantidadeDoa, 0).toFixed(2)),
      vendasMes: Number(produtos.reduce((acc, item) => acc + item.vendasMes, 0).toFixed(2)),
      vendasAno: Number(produtos.reduce((acc, item) => acc + item.vendasAno, 0).toFixed(2)),
      lojas: Array.from(
        new Set(
          produtos.flatMap((item) =>
            item.lojas
              .filter((loja) => loja.quantidade > 0)
              .map((loja) => loja.loja)
          )
        )
      ).length,
    };

    const filtros = {
      categorias: Array.from(new Set(produtos.map((item) => item.categoria).filter(Boolean))).sort(),
      lojas: Array.from(new Set(produtos.flatMap((item) => item.lojas.map((loja) => loja.loja)).filter(Boolean))).sort(),
      status: ['COM_ESTOQUE', 'SEM_ESTOQUE', 'SEM_GIRO_MES', 'ALTO_GIRO'],
    };

    return res.json({
      success: true,
      generatedAt: new Date().toISOString(),
      periodo: {
        mesInicio: startMonthIso,
        anoInicio: startYearIso,
        hoje: todayIso,
      },
      sources: {
        estoque: 'Prisma Stock / dev.db',
        vendasMes: GLOBAL_DB_PATH,
        vendasAno: annualDbPath,
      },

      // Contrato usado pelo frontend atual
      resumo,
      filtros,
      produtos,

      // Compatibilidade com versões anteriores
      cards: resumo,
      filters: filtros,
      products: produtos,
      total: produtos.length,
    });
  } catch (error: any) {
    console.error('Erro /api/diretoria/acesso-rapido-aparelhos:', error);

    try {
      if (globalDb) await globalDb.close();
      if (annualDb) await annualDb.close();
    } catch {}

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao montar acesso rápido de aparelhos.',
    });
  }
});

// =======================================================
// 🚨 CENTRAL DE ALERTAS INTELIGENTES - TELEFLUXO
// =======================================================

type SmartAlertSeverity = 'critica' | 'alta' | 'media' | 'baixa';
type SmartAlertModule = 'estoque' | 'vendas' | 'remanejamento' | 'operacao';

type SmartAlertMetric = {
  label: string;
  value: string | number;
  helper?: string;
};

type SmartAlert = {
  id: string;
  type: string;
  severity: SmartAlertSeverity;
  status: 'aberto';
  title: string;
  description: string;
  module: SmartAlertModule;
  createdAt: string;
  store?: string;
  product?: string;
  category?: string;
  metric?: SmartAlertMetric;
  action?: string;
  details?: Record<string, any>;
};

type SmartStoreProductAgg = {
  key: string;
  product: string;
  reference: string;
  category: string;
  store: string;
  region: string;
  stock: number;
  stockValue: number;
  salesMonth: number;
  sales30: number;
  sales60: number;
  sales90: number;
  previous30: number;
};

type SmartProductNetworkAgg = {
  key: string;
  product: string;
  reference: string;
  category: string;
  stock: number;
  stockValue: number;
  salesMonth: number;
  sales30: number;
  sales60: number;
  sales90: number;
  previous30: number;
  stores: SmartStoreProductAgg[];
};

function smartAlertsNormalizeText(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function smartAlertsNormalizeKey(value: any): string {
  return smartAlertsNormalizeText(value).replace(/[^A-Z0-9]/g, '');
}

function smartAlertsToNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  const text = String(value).trim();
  if (!text) return 0;

  const normalized = text.includes(',')
    ? text.replace(/\./g, '').replace(',', '.')
    : text;

  const parsed = Number(normalized.replace(/[^\d.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function smartAlertsParseDate(value: any): Date | null {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const copy = new Date(value);
    copy.setHours(12, 0, 0, 0);
    return copy;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 20000 && value < 90000) {
      const excelEpoch = new Date(Date.UTC(1899, 11, 30));
      const date = new Date(excelEpoch.getTime() + value * 86400000);
      return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12, 0, 0, 0);
    }

    const direct = new Date(value);
    return Number.isNaN(direct.getTime()) ? null : direct;
  }

  const raw = String(value).trim();
  if (!raw) return null;

  if (/^\d+(\.\d+)?$/.test(raw)) {
    return smartAlertsParseDate(Number(raw));
  }

  const onlyDate = raw.split(' ')[0] ?? '';

  const brSlash = onlyDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brSlash) {
    return new Date(Number(brSlash[3] ?? 0), Number(brSlash[2] ?? 1) - 1, Number(brSlash[1] ?? 1), 12, 0, 0, 0);
  }

  const brDash = onlyDate.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (brDash) {
    return new Date(Number(brDash[3] ?? 0), Number(brDash[2] ?? 1) - 1, Number(brDash[1] ?? 1), 12, 0, 0, 0);
  }

  const iso = onlyDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return new Date(Number(iso[1] ?? 0), Number(iso[2] ?? 1) - 1, Number(iso[3] ?? 1), 12, 0, 0, 0);
  }

  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function smartAlertsAddDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function smartAlertsStoreName(row: any): string {
  const rawCnpj = String(row?.cnpj_empresa || row?.CNPJ_EMPRESA || row?.cnpj || row?.CNPJ || '').replace(/\D/g, '');
  if (rawCnpj && LOJAS_MAP_GLOBAL[rawCnpj]) return LOJAS_MAP_GLOBAL[rawCnpj];

  const rawStore = row?.loja || row?.LOJA || row?.storeName || row?.STORENAME || row?.nome_fantasia || row?.NOME_FANTASIA || '';
  const normalized = smartAlertsNormalizeText(rawStore);

  return CORRECAO_NOMES_SERVER[normalized] || normalized || 'LOJA NÃO INFORMADA';
}

function smartAlertsRegionByStore(store: string): string {
  const normalized = smartAlertsNormalizeText(store);
  const regionMap: Record<string, string> = {
    'ARAGUAIA SHOPPING': 'GOIÁS',
    'BOULEVARD SHOPPING': 'DF',
    'BRASILIA SHOPPING': 'DF',
    'CONJUNTO NACIONAL': 'DF',
    'CONJUNTO NACIONAL QUIOSQUE': 'DF',
    'GOIANIA SHOPPING': 'GOIÁS',
    'IGUATEMI SHOPPING': 'DF',
    'JK SHOPPING': 'DF',
    'PARK SHOPPING': 'DF',
    'PATIO BRASIL': 'DF',
    'PARTAGE': 'DF',
    'TAGUATINGA SHOPPING': 'DF',
    'TERRAÇO SHOPPING': 'DF',
    'UBERLÂNDIA SHOPPING': 'MINAS GERAIS',
    'UBERABA SHOPPING': 'MINAS GERAIS',
    'FLAMBOYANT SHOPPING': 'GOIÁS',
    'BURITI SHOPPING': 'GOIÁS',
    'PASSEIO DAS AGUAS': 'GOIÁS',
    'PORTAL SHOPPING': 'GOIÁS',
    'SHOPPING SUL': 'GOIÁS',
    'BURITI RIO VERDE': 'GOIÁS',
    'PARK ANAPOLIS': 'GOIÁS',
    'SHOPPING RECIFE': 'NORDESTE',
    'MANAIRA SHOPPING': 'NORDESTE',
    'IGUATEMI FORTALEZA': 'NORDESTE',
    'CD TAGUATINGA': 'CD',
  };

  return regionMap[normalized] || 'OUTROS';
}

async function smartAlertsTableExists(db: any, tableName: string): Promise<boolean> {
  const row = await db.get(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName]
  );

  return Boolean(row?.name);
}

function smartAlertsAnnualDbPath(): string {
  const candidates = [
    ANUAL_DB_PATH,
    path.join(DATABASE_DIR, 'samsung_vendas_anual.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anuais.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anual.db'),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || ANUAL_DB_PATH;
}

function smartAlertsBuildId(parts: Array<string | number>): string {
  return parts
    .map((part) => smartAlertsNormalizeKey(part))
    .filter(Boolean)
    .join('-')
    .slice(0, 180);
}

function smartAlertsCoverageDays(stock: number, sales90: number): number | null {
  if (sales90 <= 0) return null;
  return stock / (sales90 / 90);
}

function smartAlertsFormatDays(days: number | null): string {
  if (days === null) return 'sem giro';
  return `${Math.round(days)} dias`;
}

function smartAlertsAddAlert(alerts: SmartAlert[], alert: SmartAlert) {
  alerts.push(alert);
}

app.get('/api/intelligent-alerts', async (req, res) => {
  let globalDb: any;
  let annualDb: any;

  try {
    const userId = String(req.query.userId || '');

    if (!userId || userId === 'undefined' || userId === 'null') {
      return res.status(400).json({
        success: false,
        error: 'Usuário não informado.',
      });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuário não encontrado.',
      });
    }

    
    const canSeeAll = userHasNetworkScope(user);

    const allowedStores = getAllowedStoreNamesFromUser(user)
      .map((store) => smartAlertsNormalizeText(store))
      .filter(Boolean);

    const canUseStore = (store: string) => {
      if (canSeeAll) return true;
      if (allowedStores.length === 0) return false;
      return allowedStores.includes(smartAlertsNormalizeText(store));
    };

    const now = new Date();
    now.setHours(12, 0, 0, 0);
    
    const role = smartAlertsNormalizeText(user.role);

    const startMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const start30 = smartAlertsAddDays(now, -30);
    const start60 = smartAlertsAddDays(now, -60);
    const start90 = smartAlertsAddDays(now, -90);
    const startPrevious30 = smartAlertsAddDays(now, -60);
    const endPrevious30 = smartAlertsAddDays(now, -31);

    const productMap = new Map<string, SmartProductNetworkAgg>();
    const storeProductMap = new Map<string, SmartStoreProductAgg>();
    const byReference = new Map<string, string>();
    const byDescription = new Map<string, string>();

    const getProduct = (params: {
      key?: string;
      product: string;
      reference?: string;
      category?: string;
    }): SmartProductNetworkAgg => {
      const referenceKey = smartAlertsNormalizeKey(params.reference || '');
      const descriptionKey = smartAlertsNormalizeKey(params.product);
      const key = params.key || byReference.get(referenceKey) || byDescription.get(descriptionKey) || referenceKey || descriptionKey;

      let product = productMap.get(key);

      if (!product) {
        product = {
          key,
          product: params.product || params.reference || 'PRODUTO NÃO INFORMADO',
          reference: params.reference || '',
          category: params.category || 'GERAL',
          stock: 0,
          stockValue: 0,
          salesMonth: 0,
          sales30: 0,
          sales60: 0,
          sales90: 0,
          previous30: 0,
          stores: [],
        };

        productMap.set(key, product);
      }

      if (!product.reference && params.reference) product.reference = params.reference;
      if ((!product.category || product.category === 'GERAL') && params.category) product.category = params.category;

      if (referenceKey) byReference.set(referenceKey, key);
      if (descriptionKey) byDescription.set(descriptionKey, key);

      return product;
    };

    const getStoreProduct = (product: SmartProductNetworkAgg, store: string): SmartStoreProductAgg => {
      const normalizedStore = smartAlertsNormalizeText(store);
      const storeKey = `${product.key}::${normalizedStore}`;
      let storeProduct = storeProductMap.get(storeKey);

      if (!storeProduct) {
        storeProduct = {
          key: product.key,
          product: product.product,
          reference: product.reference,
          category: product.category,
          store: normalizedStore || 'LOJA NÃO INFORMADA',
          region: smartAlertsRegionByStore(normalizedStore),
          stock: 0,
          stockValue: 0,
          salesMonth: 0,
          sales30: 0,
          sales60: 0,
          sales90: 0,
          previous30: 0,
        };

        storeProductMap.set(storeKey, storeProduct);
        product.stores.push(storeProduct);
      }

      return storeProduct;
    };

    const stockRows = deduplicateStockRows(
      await prisma.stock.findMany({
        orderBy: {
          updatedAt: 'desc',
        },
        select: {
          storeName: true,
          cnpj: true,
          productCode: true,
          reference: true,
          description: true,
          category: true,
          quantity: true,
          costPrice: true,
          averageCost: true,
          acquisitionCost: true,
          serial: true,
          stockType: true,
          updatedAt: true,
        },
      })
    ).filter(
      (row: any) =>
        extractStockType(row) === 'ESTOQUE'
    );

    for (const stock of stockRows) {
      const store = smartAlertsStoreName(stock);
      if (!canUseStore(store)) continue;

      const productName = String(stock.description || '').trim();
      if (!productName) continue;

      const reference = String(stock.reference || stock.productCode || '').trim();
      const category = String(stock.category || 'GERAL').toUpperCase();
      const key = smartAlertsNormalizeKey(reference) || smartAlertsNormalizeKey(productName);

      const product = getProduct({
        key,
        product: productName,
        reference,
        category,
      });

      const storeProduct = getStoreProduct(product, store);
      const quantity = smartAlertsToNumber(stock.quantity);
      const unitCost =
        smartAlertsToNumber(stock.acquisitionCost) > 0
          ? smartAlertsToNumber(stock.acquisitionCost)
          : smartAlertsToNumber(stock.averageCost) > 0
            ? smartAlertsToNumber(stock.averageCost)
            : smartAlertsToNumber(stock.costPrice);
      const value = quantity * unitCost;

      product.stock += quantity;
      product.stockValue += value;
      storeProduct.stock += quantity;
      storeProduct.stockValue += value;
    }

    const addSale = (row: any, source: 'global' | 'annual') => {
      const date = smartAlertsParseDate(row.data_emissao || row.DATA_EMISSAO || row.data || row.DATA);
      if (!date) return;

      const store = smartAlertsStoreName(row);
      if (!canUseStore(store)) return;

      const quantity = smartAlertsToNumber(
        row.qtd_real ??
          row.QTD_REAL ??
          row.quantidade ??
          row.QUANTIDADE ??
          row.qtd ??
          row.QTD ??
          1
      );

      if (!quantity) return;

      const reference = String(
        row.referencia ||
          row.REFERENCIA ||
          row.codigo_produto ||
          row.CODIGO_PRODUTO ||
          row.productCode ||
          row.PRODUCTCODE ||
          ''
      ).trim();

      const productName = String(
        row.descricao ||
          row.DESCRICAO ||
          row.produto ||
          row.PRODUTO ||
          reference ||
          ''
      ).trim();

      if (!reference && !productName) return;

      const referenceKey = smartAlertsNormalizeKey(reference);
      const descriptionKey = smartAlertsNormalizeKey(productName);
      const productKey = byReference.get(referenceKey) || byDescription.get(descriptionKey) || referenceKey || descriptionKey;

      const product = getProduct({
        key: productKey,
        product: productName || reference,
        reference,
        category: String(row.categoria || row.CATEGORIA || row.categoria_real || row.CATEGORIA_REAL || row.familia || row.FAMILIA || 'GERAL').toUpperCase(),
      });

      const storeProduct = getStoreProduct(product, store);

      if (date >= startMonth && date <= now) {
        product.salesMonth += quantity;
        storeProduct.salesMonth += quantity;
      }

      if (source === 'annual') {
        if (date >= start30 && date <= now) {
          product.sales30 += quantity;
          storeProduct.sales30 += quantity;
        }

        if (date >= start60 && date <= now) {
          product.sales60 += quantity;
          storeProduct.sales60 += quantity;
        }

        if (date >= start90 && date <= now) {
          product.sales90 += quantity;
          storeProduct.sales90 += quantity;
        }

        if (date >= startPrevious30 && date <= endPrevious30) {
          product.previous30 += quantity;
          storeProduct.previous30 += quantity;
        }
      }
    };

    if (fs.existsSync(GLOBAL_DB_PATH)) {
      globalDb = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

      if (await smartAlertsTableExists(globalDb, 'vendas_detalhadas_imei')) {
        const rows = await globalDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            nome_fantasia AS loja,
            referencia,
            codigo_produto,
            descricao,
            categoria,
            quantidade
          FROM vendas_detalhadas_imei
        `);

        rows.forEach((row: any) => addSale(row, 'global'));
      } else if (await smartAlertsTableExists(globalDb, 'vendas')) {
        const rows = await globalDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            NULL AS loja,
            familia AS referencia,
            descricao,
            familia AS categoria,
            quantidade
          FROM vendas
        `);

        rows.forEach((row: any) => addSale(row, 'global'));
      }

      await globalDb.close();
      globalDb = null;
    }

    const annualDbPath = smartAlertsAnnualDbPath();

    if (fs.existsSync(annualDbPath)) {
      annualDb = await open({ filename: annualDbPath, driver: sqlite3.Database });

      if (await smartAlertsTableExists(annualDb, 'vendas_anuais_raw')) {
        const rows = await annualDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            loja,
            referencia,
            codigo_produto,
            descricao,
            categoria,
            categoria_real,
            quantidade,
            qtd_real,
            cancelado
          FROM vendas_anuais_raw
          WHERE COALESCE(cancelado, 'N') = 'N'
        `);

        rows.forEach((row: any) => addSale(row, 'annual'));
      } else if (await smartAlertsTableExists(annualDb, 'vendas_anuais')) {
        const rows = await annualDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            loja,
            familia AS referencia,
            descricao,
            familia AS categoria,
            quantidade
          FROM vendas_anuais
        `);

        rows.forEach((row: any) => addSale(row, 'annual'));
      }

      await annualDb.close();
      annualDb = null;
    }

    const alerts: SmartAlert[] = [];
    const createdAt = new Date().toISOString();

    const storeProducts = Array.from(storeProductMap.values());
    const products = Array.from(productMap.values());

    const storeProductsWithDemand = storeProducts
      .filter((item) => item.sales90 > 0 || item.salesMonth > 0 || item.stock > 0)
      .map((item) => ({
        ...item,
        coverageDays: smartAlertsCoverageDays(item.stock, item.sales90),
        avgDailySales: item.sales90 > 0 ? item.sales90 / 90 : 0,
      }));

    for (const item of storeProductsWithDemand) {
      const coverageDays = item.coverageDays;

      if (item.stock <= 0 && item.sales90 >= 2) {
        smartAlertsAddAlert(alerts, {
          id: smartAlertsBuildId(['stockout', item.store, item.key]),
          type: 'stockout_produto_loja',
          severity: 'critica',
          status: 'aberto',
          title: `${item.product} zerado em ${item.store}`,
          description: `A loja vendeu ${item.sales90} unidade(s) nos últimos 90 dias, mas está sem estoque físico do produto.`,
          module: 'estoque',
          store: item.store,
          product: item.product,
          category: item.category,
          metric: {
            label: 'Estoque',
            value: 0,
            helper: `${item.sales90} venda(s) nos últimos 90 dias`,
          },
          action: `Priorizar reposição ou remanejamento para ${item.store}.`,
          createdAt,
          details: {
            vendas90: item.sales90,
            vendas60: item.sales60,
            vendasMes: item.salesMonth,
            coberturaDias: 0,
          },
        });

        continue;
      }

      if (coverageDays !== null && coverageDays <= 7 && item.sales90 >= 2) {
        smartAlertsAddAlert(alerts, {
          id: smartAlertsBuildId(['ruptura-critica', item.store, item.key]),
          type: 'risco_ruptura_critico',
          severity: 'critica',
          status: 'aberto',
          title: `Risco crítico de ruptura em ${item.store}`,
          description: `${item.product} tem cobertura estimada de apenas ${smartAlertsFormatDays(coverageDays)} na loja.`,
          module: 'estoque',
          store: item.store,
          product: item.product,
          category: item.category,
          metric: {
            label: 'Cobertura',
            value: smartAlertsFormatDays(coverageDays),
            helper: `${item.stock} em estoque / ${item.sales90} venda(s) em 90 dias`,
          },
          action: `Enviar estoque para ${item.store} antes da ruptura.`,
          createdAt,
          details: {
            estoque: item.stock,
            vendas90: item.sales90,
            giroDiario: item.avgDailySales,
          },
        });
      } else if (coverageDays !== null && coverageDays <= 15 && item.sales90 >= 3) {
        smartAlertsAddAlert(alerts, {
          id: smartAlertsBuildId(['ruptura-alta', item.store, item.key]),
          type: 'risco_ruptura_alto',
          severity: 'alta',
          status: 'aberto',
          title: `Baixa cobertura em ${item.store}`,
          description: `${item.product} tem cobertura aproximada de ${smartAlertsFormatDays(coverageDays)}.`,
          module: 'estoque',
          store: item.store,
          product: item.product,
          category: item.category,
          metric: {
            label: 'Cobertura',
            value: smartAlertsFormatDays(coverageDays),
            helper: `${item.stock} em estoque / ${item.sales90} venda(s) em 90 dias`,
          },
          action: 'Avaliar reposição ou remanejamento preventivo.',
          createdAt,
          details: {
            estoque: item.stock,
            vendas90: item.sales90,
            giroDiario: item.avgDailySales,
          },
        });
      }

      if (coverageDays !== null && coverageDays >= 150 && item.stock >= 4) {
        smartAlertsAddAlert(alerts, {
          id: smartAlertsBuildId(['excesso', item.store, item.key]),
          type: 'excesso_estoque_loja',
          severity: coverageDays >= 240 ? 'alta' : 'media',
          status: 'aberto',
          title: `Possível excesso de estoque em ${item.store}`,
          description: `${item.product} possui cobertura estimada de ${smartAlertsFormatDays(coverageDays)}.`,
          module: 'estoque',
          store: item.store,
          product: item.product,
          category: item.category,
          metric: {
            label: 'Cobertura',
            value: smartAlertsFormatDays(coverageDays),
            helper: `${item.stock} em estoque / ${item.sales90} venda(s) em 90 dias`,
          },
          action: 'Avaliar remanejamento para lojas com maior giro.',
          createdAt,
          details: {
            estoque: item.stock,
            vendas90: item.sales90,
            valorEstoque: item.stockValue,
          },
        });
      }

      if (item.stock >= 3 && item.sales90 === 0) {
        smartAlertsAddAlert(alerts, {
          id: smartAlertsBuildId(['parado', item.store, item.key]),
          type: 'estoque_sem_giro',
          severity: item.stock >= 8 ? 'alta' : 'media',
          status: 'aberto',
          title: `Estoque sem giro em ${item.store}`,
          description: `${item.product} possui ${item.stock} unidade(s) em estoque e nenhuma venda nos últimos 90 dias.`,
          module: 'estoque',
          store: item.store,
          product: item.product,
          category: item.category,
          metric: {
            label: 'Estoque sem giro',
            value: item.stock,
            helper: '0 venda nos últimos 90 dias',
          },
          action: 'Analisar preço, exposição, campanha ou remanejamento.',
          createdAt,
          details: {
            estoque: item.stock,
            vendas90: item.sales90,
            valorEstoque: item.stockValue,
          },
        });
      }
    }

    const remapSuggestions =
      await remapGenerateSuggestionsForUser(user);

    for (
      const suggestion of remapSuggestions.slice(0, 60)
    ) {
      smartAlertsAddAlert(alerts, {
        id: smartAlertsBuildId([
          'remanejamento',
          suggestion.reference ||
            suggestion.product,
          suggestion.fromStore,
          suggestion.toStore,
        ]),

        type: 'oportunidade_remanejamento',

        severity:
          suggestion.priority === 'critica'
            ? 'alta'
            : suggestion.priority === 'alta'
              ? 'alta'
              : 'media',

        status: 'aberto',

        title:
          `Remanejamento sugerido: ${suggestion.product}`,

        description:
          suggestion.reason,

        module: 'remanejamento',

        store:
          suggestion.toStore,

        product:
          suggestion.product,

        category:
          suggestion.category,

        metric: {
          label: 'Sugestão segura',
          value:
            `${suggestion.suggestedQty} un.`,
          helper:
            `${suggestion.fromStore} → ${suggestion.toStore}`,
        },

        action:
          `Remanejar ${suggestion.suggestedQty} unidade(s) de ${suggestion.fromStore} para ${suggestion.toStore}.`,

        createdAt,

        details: {
          origem:
            suggestion.fromStore,

          destino:
            suggestion.toStore,

          estoqueOrigem:
            suggestion.originStock,

          estoqueDestino:
            suggestion.destinationStock,

          vendas90Destino:
            suggestion.destinationSales90,

          coberturaDestino:
            suggestion.destinationCoverageDays,

          reservaOrigem:
            suggestion.originSafetyStock,

          estoqueOrigemApos:
            suggestion.originProjectedStock,

          estoqueDestinoApos:
            suggestion.destinationProjectedStock,
        },
      });
    }

    const storeSales = new Map<string, { store: string; sales30: number; previous30: number }>();

    for (const item of storeProductsWithDemand) {
      const key = smartAlertsNormalizeText(item.store);
      const current = storeSales.get(key) || { store: item.store, sales30: 0, previous30: 0 };
      current.sales30 += item.sales30;
      current.previous30 += item.previous30;
      storeSales.set(key, current);
    }

    for (const store of Array.from(storeSales.values())) {
      if (store.previous30 < 10) continue;

      const dropPercent = ((store.previous30 - store.sales30) / store.previous30) * 100;

      if (dropPercent >= 35) {
        smartAlertsAddAlert(alerts, {
          id: smartAlertsBuildId(['queda-vendas', store.store]),
          type: 'queda_vendas_loja',
          severity: dropPercent >= 50 ? 'alta' : 'media',
          status: 'aberto',
          title: `Queda de vendas em ${store.store}`,
          description: `A loja caiu ${Math.round(dropPercent)}% nos últimos 30 dias em comparação aos 30 dias anteriores.`,
          module: 'vendas',
          store: store.store,
          metric: {
            label: 'Queda',
            value: `${Math.round(dropPercent)}%`,
            helper: `${store.previous30} → ${store.sales30} unidade(s)`,
          },
          action: 'Verificar campanha, exposição, escala da equipe e estoque dos produtos de maior giro.',
          createdAt,
          details: {
            vendas30: store.sales30,
            vendasPeriodoAnterior: store.previous30,
          },
        });
      }
    }

    const sortedAlerts = alerts
      .sort((a, b) => {
        const severityScore: Record<SmartAlertSeverity, number> = {
          critica: 4,
          alta: 3,
          media: 2,
          baixa: 1,
        };

        const severityDiff = severityScore[b.severity] - severityScore[a.severity];
        if (severityDiff !== 0) return severityDiff;

        const moduleOrder: Record<SmartAlertModule, number> = {
          remanejamento: 4,
          estoque: 3,
          vendas: 2,
          operacao: 1,
        };

        return moduleOrder[b.module] - moduleOrder[a.module];
      })
      .slice(0, 250);

    const summary = {
      total: sortedAlerts.length,
      criticas: sortedAlerts.filter((alert) => alert.severity === 'critica').length,
      altas: sortedAlerts.filter((alert) => alert.severity === 'alta').length,
      medias: sortedAlerts.filter((alert) => alert.severity === 'media').length,
      baixas: sortedAlerts.filter((alert) => alert.severity === 'baixa').length,
      estoque: sortedAlerts.filter((alert) => alert.module === 'estoque').length,
      vendas: sortedAlerts.filter((alert) => alert.module === 'vendas').length,
      remanejamento: sortedAlerts.filter((alert) => alert.module === 'remanejamento').length,
    };

    return res.json({
      success: true,
      generatedAt: createdAt,
      summary,
      alerts: sortedAlerts,
      sources: {
        estoque: 'Prisma Stock / dev.db',
        vendasMes: GLOBAL_DB_PATH,
        vendasHistoricas: annualDbPath,
      },
      meta: {
        produtosAnalisados: products.length,
        produtosLojaAnalisados: storeProducts.length,
        escopo: canSeeAll ? 'todos' : allowedStores.join(', '),
      },
    });
  } catch (error: any) {
    console.error('Erro /api/intelligent-alerts:', error);

    try {
      if (globalDb) await globalDb.close();
      if (annualDb) await annualDb.close();
    } catch {}

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao gerar alertas inteligentes.',
    });
  }
});

// =======================================================
// 🔁 REMANEJAMENTO COM APROVAÇÃO - PASSO 4
// Cole este bloco no backend/src/server.ts depois da rota
// /api/intelligent-alerts e antes da rota /sales.
// =======================================================

type RemapPriority = 'critica' | 'alta' | 'media' | 'baixa';
type RemapStatus = 'solicitado' | 'aprovado' | 'em_separacao' | 'enviado' | 'recebido' | 'cancelado';

type RemapStoreProductAgg = {
  key: string;
  product: string;
  reference: string;
  category: string;
  store: string;
  stock: number;
  sales90: number;
  coverageDays: number | null;
};

type RemapSuggestion = {
  id: string;
  product: string;
  reference: string;
  category: string;
  fromStore: string;
  toStore: string;
  suggestedQty: number;
  priority: RemapPriority;
  reason: string;
  originStock: number;
  originSales90: number;
  originCoverageDays: number | null;
  originSafetyStock: number;
  originAvailableBefore: number;
  originProjectedStock: number;
  destinationStock: number;
  destinationProjectedStock: number;
  destinationSales90: number;
  destinationCoverageDays: number | null;
  networkStock: number;
  networkSales90: number;
  createdFrom: 'engine';
};

function remapNormalizeText(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function remapNormalizeKey(value: any): string {
  return remapNormalizeText(value).replace(/[^A-Z0-9]/g, '');
}

function remapToNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  const text = String(value).trim();
  if (!text) return 0;

  const normalized = text.includes(',')
    ? text.replace(/\./g, '').replace(',', '.')
    : text;

  const n = Number(normalized.replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function remapAddDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function remapParseDate(value: any): Date | null {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const d = new Date(value);
    d.setHours(12, 0, 0, 0);
    return d;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 20000 && value < 80000) {
      const excelEpoch = new Date(Date.UTC(1899, 11, 30));
      const d = new Date(excelEpoch.getTime() + value * 86400000);
      return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12, 0, 0, 0);
    }

    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const s = String(value).trim();
  if (!s) return null;

  if (/^\d+(\.\d+)?$/.test(s)) {
    return remapParseDate(Number(s));
  }

  const onlyDate = s.split(' ')[0] ?? '';

  const br = onlyDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) {
    return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]), 12, 0, 0, 0);
  }

  const brDash = onlyDate.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (brDash) {
    return new Date(Number(brDash[3]), Number(brDash[2]) - 1, Number(brDash[1]), 12, 0, 0, 0);
  }

  const iso = onlyDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 12, 0, 0, 0);
  }

  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function remapStoreName(row: any): string {
  const rawLoja =
    row?.loja ||
    row?.LOJA ||
    row?.nome_fantasia ||
    row?.NOME_FANTASIA ||
    row?.storeName ||
    row?.STORENAME ||
    '';

  const rawCnpj =
    row?.cnpj_empresa ||
    row?.CNPJ_EMPRESA ||
    row?.cnpj ||
    row?.CNPJ ||
    '';

  const cleanCnpj = String(rawCnpj || '').replace(/\D/g, '');

  if (cleanCnpj && LOJAS_MAP_GLOBAL[cleanCnpj]) {
    return LOJAS_MAP_GLOBAL[cleanCnpj];
  }

  const normalized = remapNormalizeText(rawLoja);
  return CORRECAO_NOMES_SERVER[normalized] || normalized || 'LOJA NÃO INFORMADA';
}

function remapAnnualDbPath(): string {
  const candidates = [
    ANUAL_DB_PATH,
    path.join(DATABASE_DIR, 'samsung_vendas_anual.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anuais.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anual.db'),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || ANUAL_DB_PATH;
}

async function remapTableExists(db: any, tableName: string): Promise<boolean> {
  const row = await db.get(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName]
  );

  return Boolean(row?.name);
}

async function remapEnsureTable(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS RemanejamentoSolicitacao (
      id TEXT PRIMARY KEY,
      product TEXT NOT NULL,
      reference TEXT,
      category TEXT,
      fromStore TEXT NOT NULL,
      toStore TEXT NOT NULL,
      requestedQty REAL NOT NULL DEFAULT 0,
      approvedQty REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'solicitado',
      priority TEXT NOT NULL DEFAULT 'media',
      reason TEXT,
      metricsJson TEXT,
      createdById TEXT,
      createdByName TEXT,
      approvedById TEXT,
      approvedByName TEXT,
      lastActionById TEXT,
      lastActionByName TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      approvedAt TEXT,
      sentAt TEXT,
      receivedAt TEXT,
      cancelledAt TEXT
    )
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS idx_remanejamento_status
    ON RemanejamentoSolicitacao(status)
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS idx_remanejamento_lojas
    ON RemanejamentoSolicitacao(fromStore, toStore)
  `);
}

function remapIsSuperUser(user: any): boolean {
  return userHasNetworkScope(user);
}

function remapAllowedStores(user: any): string[] {
  return getAllowedStoreNamesFromUser(user)
    .map((store) => remapNormalizeText(store))
    .filter(Boolean);
}

function remapCanSeeStore(user: any, store: string): boolean {
  if (remapIsSuperUser(user)) return true;
  const allowed = remapAllowedStores(user);
  if (allowed.length === 0) return false;
  return allowed.includes(remapNormalizeText(store));
}

function remapCanSeeFlow(user: any, fromStore: string, toStore: string): boolean {
  return remapCanSeeStore(user, fromStore) || remapCanSeeStore(user, toStore);
}

function remapPriority(
  destinationStock: number,
  destinationCoverage: number | null,
  destinationSales90: number
): RemapPriority {
  if (destinationStock <= 0 && destinationSales90 > 0) return 'critica';
  if (destinationCoverage !== null && destinationCoverage <= 7) return 'critica';
  if (destinationCoverage !== null && destinationCoverage <= 15) return 'alta';
  if (destinationCoverage !== null && destinationCoverage <= 30) return 'media';
  return 'baixa';
}

function remapSafetyStock(
  origin: RemapStoreProductAgg
): number {
  const originDailySales = Math.max(0, origin.sales90) / 90;

  return Math.max(
    2,
    Math.ceil(originDailySales * 15)
  );
}

function remapDestinationTarget(
  destination: RemapStoreProductAgg
): number {
  const destinationDailySales = Math.max(0, destination.sales90) / 90;

  return Math.max(
    2,
    Math.ceil(destinationDailySales * 15)
  );
}

function remapRecommendedQty(
  origin: RemapStoreProductAgg,
  destination: RemapStoreProductAgg
): number {
  const originSafetyStock = remapSafetyStock(origin);
  const destinationTargetStock = remapDestinationTarget(destination);

  const originExcess = Math.max(
    0,
    Math.floor(origin.stock - originSafetyStock)
  );

  const destinationNeed = Math.max(
    0,
    Math.ceil(destinationTargetStock - destination.stock)
  );

  if (originExcess <= 0 || destinationNeed <= 0) {
    return 0;
  }

  return Math.max(
    0,
    Math.min(originExcess, destinationNeed, 5)
  );
}

async function remapGenerateSuggestionsForUser(
  user: any
): Promise<RemapSuggestion[]> {
  let annualDb: any;

  const now = new Date();
  now.setHours(12, 0, 0, 0);

  const start90 = remapAddDays(now, -90);
  const annualDbPath = remapAnnualDbPath();
  const securityFilter = await getSalesFilter(
    String(user?.id || ''),
    'vendas'
  );

  const productStoreMap =
    new Map<string, RemapStoreProductAgg>();

  const byReference =
    new Map<string, string>();

  const byDescription =
    new Map<string, string>();

  const AMBIGUOUS_REMAP_ALIAS =
    '__AMBIGUOUS__';

  const registerRemapAlias = (
    map: Map<string, string>,
    alias: string,
    productKey: string
  ) => {
    if (!alias) return;

    const existing = map.get(alias);

    if (!existing) {
      map.set(alias, productKey);
      return;
    }

    if (
      existing !== productKey &&
      existing !== AMBIGUOUS_REMAP_ALIAS
    ) {
      map.set(alias, AMBIGUOUS_REMAP_ALIAS);
    }
  };

  const resolveRemapAlias = (
    map: Map<string, string>,
    alias: string
  ): string => {
    const value = alias
      ? map.get(alias)
      : '';

    return (
      value &&
      value !== AMBIGUOUS_REMAP_ALIAS
        ? value
        : ''
    );
  };

  const getStoreProduct = (params: {
    productKey?: string;
    product: string;
    reference?: string;
    category?: string;
    store: string;
  }): RemapStoreProductAgg => {
    const referenceKey =
      remapNormalizeKey(
        params.reference || ''
      );

    const descriptionKey =
      remapNormalizeKey(
        params.product
      );

    const productKey =
      params.productKey ||
      resolveRemapAlias(
        byReference,
        referenceKey
      ) ||
      resolveRemapAlias(
        byDescription,
        descriptionKey
      ) ||
      referenceKey ||
      descriptionKey;

    const store =
      remapNormalizeText(
        params.store ||
        'LOJA NÃO INFORMADA'
      );

    const key =
      `${productKey}::${store}`;

    let item =
      productStoreMap.get(key);

    if (!item) {
      item = {
        key: productKey,
        product:
          params.product ||
          params.reference ||
          'PRODUTO NÃO INFORMADO',
        reference:
          params.reference || '',
        category:
          params.category || 'GERAL',
        store,
        stock: 0,
        sales90: 0,
        coverageDays: null,
      };

      productStoreMap.set(
        key,
        item
      );
    }

    if (
      !item.reference &&
      params.reference
    ) {
      item.reference =
        params.reference;
    }

    if (
      (
        !item.category ||
        item.category === 'GERAL'
      ) &&
      params.category
    ) {
      item.category =
        params.category;
    }

    registerRemapAlias(
      byReference,
      referenceKey,
      productKey
    );

    registerRemapAlias(
      byDescription,
      descriptionKey,
      productKey
    );

    return item;
  };

  const stockRows =
    deduplicateStockRows(
      await prisma.stock.findMany({
        orderBy: {
          updatedAt: 'desc',
        },
        select: {
          cnpj: true,
          storeName: true,
          productCode: true,
          reference: true,
          description: true,
          category: true,
          quantity: true,
          serial: true,
          stockType: true,
          updatedAt: true,
        },
      })
    ).filter(
      (row: any) =>
        extractStockType(row) ===
        'ESTOQUE'
    );

  for (const stock of stockRows) {
    const store =
      remapStoreName(stock);

    if (
      !remapCanSeeStore(
        user,
        store
      )
    ) {
      continue;
    }

    const product =
      String(
        stock.description || ''
      ).trim();

    if (!product) continue;

    const productCode =
      String(
        stock.productCode || ''
      ).trim();

    const reference =
      String(
        stock.reference || ''
      ).trim();

    const productCodeKey =
      remapNormalizeKey(
        productCode
      );

    const referenceKey =
      remapNormalizeKey(
        reference
      );

    const descriptionKey =
      remapNormalizeKey(
        product
      );

    const productKey =
      productCodeKey ||
      referenceKey ||
      descriptionKey;

    if (!productKey) continue;

    const item =
      getStoreProduct({
        productKey,
        product,
        reference:
          reference ||
          productCode,
        category:
          String(
            stock.category ||
            'GERAL'
          ).toUpperCase(),
        store,
      });

    registerRemapAlias(
      byReference,
      productCodeKey,
      productKey
    );

    registerRemapAlias(
      byReference,
      referenceKey,
      productKey
    );

    registerRemapAlias(
      byDescription,
      descriptionKey,
      productKey
    );

    item.stock += Math.max(
      0,
      remapToNumber(
        stock.quantity
      )
    );
  }

  const addSale = (
    row: any
  ) => {
    const date =
      remapParseDate(
        row.data_emissao ||
        row.DATA_EMISSAO ||
        row.data ||
        row.DATA
      );

    if (
      !date ||
      date < start90 ||
      date > now
    ) {
      return;
    }

    const store =
      remapStoreName(row);

    if (
      !remapCanSeeStore(
        user,
        store
      )
    ) {
      return;
    }

    const qty =
      remapToNumber(
        row.qtd_real ??
        row.QTD_REAL ??
        row.quantidade ??
        row.QUANTIDADE ??
        row.qtd ??
        row.QTD ??
        1
      );

    if (!qty) return;

    const productCode =
      String(
        row.codigo_produto ||
        row.CODIGO_PRODUTO ||
        ''
      ).trim();

    const reference =
      String(
        row.referencia ||
        row.REFERENCIA ||
        ''
      ).trim();

    const product =
      String(
        row.descricao ||
        row.DESCRICAO ||
        row.produto ||
        row.PRODUTO ||
        reference ||
        productCode ||
        ''
      ).trim();

    if (
      !productCode &&
      !reference &&
      !product
    ) {
      return;
    }

    const productCodeKey =
      remapNormalizeKey(
        productCode
      );

    const referenceKey =
      remapNormalizeKey(
        reference
      );

    const descriptionKey =
      remapNormalizeKey(
        product
      );

    const productKey =
      resolveRemapAlias(
        byReference,
        productCodeKey
      ) ||
      resolveRemapAlias(
        byReference,
        referenceKey
      ) ||
      resolveRemapAlias(
        byDescription,
        descriptionKey
      ) ||
      productCodeKey ||
      referenceKey ||
      descriptionKey;

    if (!productKey) return;

    const item =
      getStoreProduct({
        productKey,
        product:
          product ||
          reference ||
          productCode,
        reference:
          reference ||
          productCode,
        category:
          String(
            row.categoria_real ||
            row.CATEGORIA_REAL ||
            row.categoria ||
            row.CATEGORIA ||
            row.familia ||
            row.FAMILIA ||
            'GERAL'
          ).toUpperCase(),
        store,
      });

    item.sales90 += qty;
  };

  if (
    fs.existsSync(
      annualDbPath
    )
  ) {
    annualDb = await open({
      filename:
        annualDbPath,
      driver:
        sqlite3.Database,
    });

    const hasRaw =
      await remapTableExists(
        annualDb,
        'vendas_anuais_raw'
      );

    const hasAnnual =
      await remapTableExists(
        annualDb,
        'vendas_anuais'
      );

    if (hasRaw) {
      const rows =
        await annualDb.all(`
          SELECT
            data_emissao,
            cnpj_empresa,
            loja,
            referencia,
            codigo_produto,
            descricao,
            categoria,
            categoria_real,
            quantidade,
            qtd_real,
            cancelado
          FROM vendas_anuais_raw
          WHERE COALESCE(cancelado, 'N') = 'N'
            AND ${securityFilter}
        `);

      rows.forEach(
        (row: any) =>
          addSale(row)
      );
    } else if (hasAnnual) {
      const rows =
        await annualDb.all(
          `
            SELECT
              data_emissao,
              cnpj_empresa,
              loja,
              familia AS referencia,
              descricao,
              familia AS categoria,
              quantidade
            FROM vendas_anuais
            WHERE ${securityFilter}
              AND data_emissao >= ?
              AND data_emissao <= ?
          `,
          [
            estoqueDetalhadoDateToIso(
              start90
            ),
            estoqueDetalhadoDateToIso(
              now
            ),
          ]
        );

      rows.forEach(
        (row: any) =>
          addSale(row)
      );
    }

    await annualDb.close();
    annualDb = null;
  }

  const items =
    Array.from(
      productStoreMap.values()
    ).map((item) => {
      item.coverageDays =
        item.sales90 > 0
          ? item.stock /
            (
              item.sales90 /
              90
            )
          : null;

      return item;
    });

  const groupedByProduct =
    new Map<
      string,
      RemapStoreProductAgg[]
    >();

  for (const item of items) {
    if (
      !groupedByProduct.has(
        item.key
      )
    ) {
      groupedByProduct.set(
        item.key,
        []
      );
    }

    groupedByProduct
      .get(item.key)
      ?.push(item);
  }

  const suggestions:
    RemapSuggestion[] = [];

  for (
    const [
      ,
      storeItems,
    ] of groupedByProduct.entries()
  ) {
    const networkStock =
      storeItems.reduce(
        (
          sum,
          item
        ) =>
          sum +
          item.stock,
        0
      );

    const networkSales90 =
      storeItems.reduce(
        (
          sum,
          item
        ) =>
          sum +
          item.sales90,
        0
      );

    if (
      networkStock <= 1 ||
      networkSales90 <= 0
    ) {
      continue;
    }

    const origins =
      storeItems
        .filter(
          (item) => {
            const coverage =
              item.coverageDays;

            const safetyStock =
              remapSafetyStock(
                item
              );

            const available =
              Math.max(
                0,
                Math.floor(
                  item.stock -
                  safetyStock
                )
              );

            return (
              available > 0 &&
              (
                item.sales90 ===
                  0 ||
                coverage ===
                  null ||
                coverage >= 45
              )
            );
          }
        )
        .sort(
          (a, b) => {
            const ac =
              a.coverageDays ??
              9999;

            const bc =
              b.coverageDays ??
              9999;

            return (
              bc - ac ||
              b.stock -
                a.stock
            );
          }
        )
        .map(
          (item) => ({
            ...item,
          })
        );

    const destinations =
      storeItems
        .filter(
          (item) => {
            const coverage =
              item.coverageDays;

            return (
              item.sales90 > 0 &&
              (
                item.stock <=
                  0 ||
                (
                  coverage !==
                    null &&
                  coverage <=
                    15
                )
              )
            );
          }
        )
        .sort(
          (a, b) => {
            const ap =
              remapPriority(
                a.stock,
                a.coverageDays,
                a.sales90
              );

            const bp =
              remapPriority(
                b.stock,
                b.coverageDays,
                b.sales90
              );

            const order:
              Record<
                RemapPriority,
                number
              > = {
                critica: 4,
                alta: 3,
                media: 2,
                baixa: 1,
              };

            return (
              order[bp] -
                order[ap] ||
              a.stock -
                b.stock
            );
          }
        )
        .map(
          (item) => ({
            ...item,
          })
        );

    for (
      const destination
      of destinations
    ) {
      const candidates =
        origins
          .filter(
            (
              candidate
            ) =>
              candidate.store !==
              destination.store
          )
          .map(
            (
              candidate
            ) => ({
              origin:
                candidate,
              qty:
                remapRecommendedQty(
                  candidate,
                  destination
                ),
            })
          )
          .filter(
            (
              candidate
            ) =>
              candidate.qty >
              0
          )
          .sort(
            (a, b) => {
              const aCoverage =
                a.origin
                  .coverageDays ??
                9999;

              const bCoverage =
                b.origin
                  .coverageDays ??
                9999;

              return (
                b.qty -
                  a.qty ||
                bCoverage -
                  aCoverage ||
                b.origin.stock -
                  a.origin.stock
              );
            }
          );

      const selected =
        candidates[0];

      if (!selected) {
        continue;
      }

      const origin =
        selected.origin;

      const qty =
        selected.qty;

      const originStockBefore =
        Math.max(
          0,
          remapToNumber(
            origin.stock
          )
        );

      const destinationStockBefore =
        Math.max(
          0,
          remapToNumber(
            destination.stock
          )
        );

      const originSafetyStock =
        remapSafetyStock(
          origin
        );

      const originAvailableBefore =
        Math.max(
          0,
          Math.floor(
            originStockBefore -
            originSafetyStock
          )
        );

      const originProjectedStock =
        originStockBefore -
        qty;

      const destinationProjectedStock =
        destinationStockBefore +
        qty;

      if (
        qty <= 0 ||
        qty >
          originAvailableBefore ||
        originProjectedStock <
          originSafetyStock
      ) {
        continue;
      }

      const priority =
        remapPriority(
          destinationStockBefore,
          destination.coverageDays,
          destination.sales90
        );

      const reason =
        destinationStockBefore <=
        0
          ? `${destination.store} está sem estoque e vendeu ${destination.sales90} un. nos últimos 90 dias. ${origin.store} possui ${originStockBefore} un.; reserva ${originSafetyStock}; após enviar ${qty}, ficará com ${originProjectedStock} un.`
          : `${destination.store} está com cobertura baixa (${Math.round(destination.coverageDays || 0)} dias). ${origin.store} possui ${originStockBefore} un.; reserva ${originSafetyStock}; após enviar ${qty}, ficará com ${originProjectedStock} un.`;

      const rawId =
        [
          origin.key,
          origin.store,
          destination.store,
          qty,
          originStockBefore,
        ].join('-');

      const id =
        crypto
          .createHash(
            'md5'
          )
          .update(rawId)
          .digest('hex');

      suggestions.push({
        id,
        product:
          destination.product ||
          origin.product,
        reference:
          destination.reference ||
          origin.reference,
        category:
          destination.category ||
          origin.category ||
          'GERAL',
        fromStore:
          origin.store,
        toStore:
          destination.store,
        suggestedQty:
          qty,
        priority,
        reason,
        originStock:
          originStockBefore,
        originSales90:
          origin.sales90,
        originCoverageDays:
          origin.coverageDays,
        originSafetyStock,
        originAvailableBefore,
        originProjectedStock,
        destinationStock:
          destinationStockBefore,
        destinationProjectedStock,
        destinationSales90:
          destination.sales90,
        destinationCoverageDays:
          destination.coverageDays,
        networkStock,
        networkSales90,
        createdFrom:
          'engine',
      });

      origin.stock =
        originProjectedStock;

      origin.coverageDays =
        origin.sales90 > 0
          ? origin.stock /
            (
              origin.sales90 /
              90
            )
          : null;

      destination.stock =
        destinationProjectedStock;

      destination.coverageDays =
        destination.sales90 >
        0
          ? destination.stock /
            (
              destination
                .sales90 /
              90
            )
          : null;
    }
  }

  suggestions.sort(
    (a, b) => {
      const order:
        Record<
          RemapPriority,
          number
        > = {
          critica: 4,
          alta: 3,
          media: 2,
          baixa: 1,
        };

      return (
        order[b.priority] -
          order[a.priority] ||
        b.destinationSales90 -
          a.destinationSales90
      );
    }
  );

  return suggestions.slice(
    0,
    250
  );
}

function remapDbRowToRequest(row: any) {
  let metrics: any = {};

  try {
    metrics = row.metricsJson ? JSON.parse(row.metricsJson) : {};
  } catch {
    metrics = {};
  }

  const result: any = {
    id: row.id,
    product: row.product,
    reference: row.reference || '',
    category: row.category || 'GERAL',
    fromStore: row.fromStore,
    toStore: row.toStore,
    requestedQty: remapToNumber(row.requestedQty),
    approvedQty: remapToNumber(row.approvedQty),
    status: row.status,
    priority: row.priority,
    reason: row.reason || '',
    metrics,
    createdByName: row.createdByName || '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  if (row.approvedByName) result.approvedByName = row.approvedByName;
  if (row.lastActionByName) result.lastActionByName = row.lastActionByName;
  if (row.approvedAt) result.approvedAt = row.approvedAt;
  if (row.sentAt) result.sentAt = row.sentAt;
  if (row.receivedAt) result.receivedAt = row.receivedAt;
  if (row.cancelledAt) result.cancelledAt = row.cancelledAt;

  return result;
}

app.get('/api/remanejamento-aprovacao/sugestoes', async (req, res) => {
  try {
    await remapEnsureTable();

    const userId = String(req.query.userId || '');

    if (!userId || userId === 'undefined' || userId === 'null') {
      return res.status(400).json({
        success: false,
        error: 'Usuário não informado.',
      });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuário não encontrado.',
      });
    }

    const suggestions = await remapGenerateSuggestionsForUser(user);

    return res.json({
      success: true,
      generatedAt: new Date().toISOString(),
      total: suggestions.length,
      suggestions,
    });
  } catch (error: any) {
    console.error('Erro /api/remanejamento-aprovacao/sugestoes:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao gerar sugestões de remanejamento.',
    });
  }
});

app.get('/api/remanejamento-aprovacao/solicitacoes', async (req, res) => {
  try {
    await remapEnsureTable();

    const userId = String(req.query.userId || '');

    if (!userId || userId === 'undefined' || userId === 'null') {
      return res.status(400).json({
        success: false,
        error: 'Usuário não informado.',
      });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuário não encontrado.',
      });
    }

    const rows = await prisma.$queryRawUnsafe<any[]>(`
      SELECT *
      FROM RemanejamentoSolicitacao
      ORDER BY
        CASE status
          WHEN 'solicitado' THEN 1
          WHEN 'aprovado' THEN 2
          WHEN 'em_separacao' THEN 3
          WHEN 'enviado' THEN 4
          WHEN 'recebido' THEN 5
          WHEN 'cancelado' THEN 6
          ELSE 7
        END,
        datetime(createdAt) DESC
    `);

    const requests = rows
      .map((row) => remapDbRowToRequest(row))
      .filter((item) => remapCanSeeFlow(user, item.fromStore, item.toStore));

    return res.json({
      success: true,
      total: requests.length,
      requests,
    });
  } catch (error: any) {
    console.error('Erro /api/remanejamento-aprovacao/solicitacoes:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao listar solicitações de remanejamento.',
    });
  }
});

app.post('/api/remanejamento-aprovacao/solicitacoes', async (req, res) => {
  try {
    await remapEnsureTable();

    const { userId, suggestion } = req.body || {};
    const safeUserId = String(userId || '');

    if (!safeUserId || safeUserId === 'undefined' || safeUserId === 'null') {
      return res.status(400).json({
        success: false,
        error: 'Usuário não informado.',
      });
    }

    const user = await prisma.user.findUnique({ where: { id: safeUserId } });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuário não encontrado.',
      });
    }

    if (!suggestion || typeof suggestion !== 'object') {
      return res.status(400).json({
        success: false,
        error: 'Sugestão inválida.',
      });
    }

    const fromStore = remapNormalizeText(suggestion.fromStore);
    const toStore = remapNormalizeText(suggestion.toStore);

    if (!fromStore || !toStore || fromStore === toStore) {
      return res.status(400).json({
        success: false,
        error: 'Origem e destino inválidos.',
      });
    }

    if (!remapCanSeeFlow(user, fromStore, toStore)) {
      return res.status(403).json({
        success: false,
        error: 'Usuário sem acesso às lojas deste remanejamento.',
      });
    }

    const product = String(suggestion.product || '').trim();
    const reference = String(suggestion.reference || '').trim();
    const category = String(suggestion.category || 'GERAL').trim();
    const requestedQty = Math.max(0, Math.round(remapToNumber(suggestion.suggestedQty)));
    const priority = ['critica', 'alta', 'media', 'baixa'].includes(String(suggestion.priority))
      ? String(suggestion.priority)
      : 'media';

    if (!product || requestedQty <= 0) {
      return res.status(400).json({
        success: false,
        error: 'Produto ou quantidade inválida.',
      });
    }

    const liveSuggestions =
      await remapGenerateSuggestionsForUser(user);

    const productIdentity =
      remapNormalizeKey(reference) ||
      remapNormalizeKey(product);

    const liveSuggestion =
      liveSuggestions.find((item) => {
        const liveIdentity =
          remapNormalizeKey(item.reference) ||
          remapNormalizeKey(item.product);

        return (
          remapNormalizeText(item.fromStore) === fromStore &&
          remapNormalizeText(item.toStore) === toStore &&
          liveIdentity === productIdentity
        );
      });

    if (!liveSuggestion) {
      return res.status(409).json({
        success: false,
        error:
          'Esta sugestão não é mais segura com o estoque atual. Atualize o remanejamento antes de solicitar.',
      });
    }

    if (
      requestedQty >
      liveSuggestion.suggestedQty
    ) {
      return res.status(409).json({
        success: false,
        error:
          `Quantidade indisponível. O máximo seguro neste momento é ${liveSuggestion.suggestedQty} unidade(s).`,
      });
    }

    const openDuplicate = await prisma.$queryRawUnsafe<any[]>(
      `
        SELECT id
        FROM RemanejamentoSolicitacao
        WHERE product = ?
          AND COALESCE(reference, '') = ?
          AND fromStore = ?
          AND toStore = ?
          AND status NOT IN ('recebido', 'cancelado')
        LIMIT 1
      `,
      product,
      reference,
      fromStore,
      toStore
    );

    if (openDuplicate.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'Já existe uma solicitação aberta para este produto entre essas lojas.',
      });
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const createdByName = String(user.name || user.email || 'Usuário');

    await prisma.$executeRawUnsafe(
      `
        INSERT INTO RemanejamentoSolicitacao (
          id,
          product,
          reference,
          category,
          fromStore,
          toStore,
          requestedQty,
          approvedQty,
          status,
          priority,
          reason,
          metricsJson,
          createdById,
          createdByName,
          lastActionById,
          lastActionByName,
          createdAt,
          updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      id,
      product,
      reference,
      category,
      fromStore,
      toStore,
      requestedQty,
      requestedQty,
      'solicitado',
      priority,
      String(
        liveSuggestion.reason ||
        suggestion.reason ||
        ''
      ),

      JSON.stringify({
        ...liveSuggestion,
        suggestedQty: requestedQty,
        validatedAt: nowIso,
      }),
      safeUserId,
      createdByName,
      safeUserId,
      createdByName,
      nowIso,
      nowIso
    );

    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM RemanejamentoSolicitacao WHERE id = ? LIMIT 1`,
      id
    );

    return res.status(201).json({
      success: true,
      data: remapDbRowToRequest(rows[0]),
    });
  } catch (error: any) {
    console.error('Erro POST /api/remanejamento-aprovacao/solicitacoes:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao criar solicitação de remanejamento.',
    });
  }
});

app.patch('/api/remanejamento-aprovacao/solicitacoes/:id/status', async (req, res) => {
  try {
    await remapEnsureTable();

    const id = String(req.params.id || '');
    const { userId, status } = req.body || {};
    const safeUserId = String(userId || '');
    const nextStatus = String(status || '') as RemapStatus;

    const validStatuses: RemapStatus[] = ['solicitado', 'aprovado', 'em_separacao', 'enviado', 'recebido', 'cancelado'];

    if (!id) {
      return res.status(400).json({
        success: false,
        error: 'Solicitação não informada.',
      });
    }

    if (!safeUserId || safeUserId === 'undefined' || safeUserId === 'null') {
      return res.status(400).json({
        success: false,
        error: 'Usuário não informado.',
      });
    }

    if (!validStatuses.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        error: 'Status inválido.',
      });
    }

    const user = await prisma.user.findUnique({ where: { id: safeUserId } });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'Usuário não encontrado.',
      });
    }

    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM RemanejamentoSolicitacao WHERE id = ? LIMIT 1`,
      id
    );

    const current = rows[0];

    if (!current) {
      return res.status(404).json({
        success: false,
        error: 'Solicitação não encontrada.',
      });
    }

    if (!remapCanSeeFlow(user, current.fromStore, current.toStore)) {
      return res.status(403).json({
        success: false,
        error: 'Usuário sem acesso às lojas deste remanejamento.',
      });
    }

    const isSuper = remapIsSuperUser(user);

    if (nextStatus === 'aprovado' || nextStatus === 'cancelado') {
      if (!isSuper) {
        return res.status(403).json({
          success: false,
          error: 'Apenas gestão/diretoria pode aprovar ou cancelar remanejamentos.',
        });
      }
    }

    const transitionAllowed: Record<RemapStatus, RemapStatus[]> = {
      solicitado: ['aprovado', 'cancelado'],
      aprovado: ['em_separacao', 'cancelado'],
      em_separacao: ['enviado', 'cancelado'],
      enviado: ['recebido', 'cancelado'],
      recebido: [],
      cancelado: [],
    };

    const currentStatus = String(current.status || 'solicitado') as RemapStatus;

    if (!transitionAllowed[currentStatus]?.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        error: `Transição inválida: ${currentStatus} → ${nextStatus}.`,
      });
    }

    const nowIso = new Date().toISOString();
    const userName = String(user.name || user.email || 'Usuário');

    const setParts = [
      'status = ?',
      'updatedAt = ?',
      'lastActionById = ?',
      'lastActionByName = ?',
    ];
    const values: any[] = [nextStatus, nowIso, safeUserId, userName];

    if (nextStatus === 'aprovado') {
      setParts.push('approvedById = ?');
      setParts.push('approvedByName = ?');
      setParts.push('approvedAt = ?');
      values.push(safeUserId, userName, nowIso);
    }

    if (nextStatus === 'enviado') {
      setParts.push('sentAt = ?');
      values.push(nowIso);
    }

    if (nextStatus === 'recebido') {
      setParts.push('receivedAt = ?');
      values.push(nowIso);
    }

    if (nextStatus === 'cancelado') {
      setParts.push('cancelledAt = ?');
      values.push(nowIso);
    }

    values.push(id);

    await prisma.$executeRawUnsafe(
      `
        UPDATE RemanejamentoSolicitacao
        SET ${setParts.join(', ')}
        WHERE id = ?
      `,
      ...values
    );

    const updatedRows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT * FROM RemanejamentoSolicitacao WHERE id = ? LIMIT 1`,
      id
    );

    return res.json({
      success: true,
      data: remapDbRowToRequest(updatedRows[0]),
    });
  } catch (error: any) {
    console.error('Erro PATCH /api/remanejamento-aprovacao/solicitacoes/:id/status:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao atualizar solicitação de remanejamento.',
    });
  }
});

// =======================================================
// 🧭 PAINEL DIRETORIA / RESUMO EXECUTIVO
// Acesso exclusivo ADM/isAdmin
// Cole este bloco depois das rotas de remanejamento e antes da rota /sales
// =======================================================

type ExecutiveStoreAgg = {
  loja: string;
  faturamentoMes: number;
  pecasMes: number;
  faturamento30: number;
  faturamento30Anterior: number;
  vendas30: number;
  vendas90: number;
  estoque: number;
  valorEstoque: number;
  coberturaDias: number | null;
  status: 'saudavel' | 'atencao' | 'critico';
};

type ExecutiveProductAgg = {
  produto: string;
  referencia: string;
  categoria: string;
  faturamentoMes: number;
  pecasMes: number;
  faturamento30: number;
  vendas30: number;
  vendas90: number;
  estoque: number;
  valorEstoque: number;
  coberturaDias: number | null;
};

type ExecutiveProductIdentity = {
  produto: string;
  referencia: string;
  codigoProduto: string;
  categoria: string;
};

type ExecutiveInsight = {
  id: string;
  tipo: 'risco' | 'oportunidade' | 'acao' | 'alerta';
  prioridade: 'critica' | 'alta' | 'media' | 'baixa';
  titulo: string;
  descricao: string;
  acao: string;
  loja?: string;
  produto?: string;
};

function execDashNormalizeText(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function execDashNormalizeKey(value: any): string {
  return execDashNormalizeText(value).replace(/[^A-Z0-9]/g, '');
}

function execDashToNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  const text = String(value).trim();
  if (!text) return 0;

  const normalized = text.includes(',')
    ? text.replace(/\./g, '').replace(',', '.')
    : text;

  const numberValue = Number(normalized.replace(/[^\d.-]/g, ''));
  return Number.isFinite(numberValue) ? numberValue : 0;
}

function execDashAddDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function execDashDateToIso(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function execDashParseDate(value: any): Date | null {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const date = new Date(value);
    date.setHours(12, 0, 0, 0);
    return date;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 20000 && value < 80000) {
      const excelEpoch = new Date(Date.UTC(1899, 11, 30));
      const parsed = new Date(excelEpoch.getTime() + value * 86400000);
      return new Date(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate(), 12, 0, 0, 0);
    }

    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const text = String(value).trim();
  if (!text) return null;

  if (/^\d+(\.\d+)?$/.test(text)) {
    return execDashParseDate(Number(text));
  }

  const onlyDate = text.split(' ')[0] ?? '';

  const br = onlyDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) {
    return new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]), 12, 0, 0, 0);
  }

  const brDash = onlyDate.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (brDash) {
    return new Date(Number(brDash[3]), Number(brDash[2]) - 1, Number(brDash[1]), 12, 0, 0, 0);
  }

  const iso = onlyDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 12, 0, 0, 0);
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function execDashStoreName(row: any): string {
  const rawCnpj = row?.cnpj_empresa || row?.CNPJ_EMPRESA || row?.cnpj || row?.CNPJ || row?.cnpjEmpresa || '';
  const cleanCnpj = String(rawCnpj || '').replace(/\D/g, '');

  if (cleanCnpj && LOJAS_MAP_GLOBAL[cleanCnpj]) {
    return LOJAS_MAP_GLOBAL[cleanCnpj];
  }

  const rawStore = row?.loja || row?.LOJA || row?.nome_fantasia || row?.NOME_FANTASIA || row?.storeName || row?.STORENAME || '';
  const normalized = execDashNormalizeText(rawStore);
  return CORRECAO_NOMES_SERVER[normalized] || normalized || 'LOJA NÃO INFORMADA';
}

function execDashProductLabel(row: any): string {
  return String(
    row?.descricao ||
    row?.DESCRICAO ||
    row?.produto ||
    row?.PRODUTO ||
    row?.description ||
    ''
  ).trim();
}

function execDashReference(row: any): string {
  return String(
    row?.referencia ||
    row?.REFERENCIA ||
    row?.reference ||
    row?.familia ||
    row?.FAMILIA ||
    ''
  ).trim();
}

function execDashProductCode(row: any): string {
  return String(
    row?.codigo_produto ||
    row?.CODIGO_PRODUTO ||
    row?.productCode ||
    ''
  ).trim();
}

function execDashIsWeakProductName(
  value: any,
  reference?: any,
): boolean {
  const nameKey = execDashNormalizeKey(value);
  const referenceKey = execDashNormalizeKey(reference);

  if (!nameKey) return true;
  if (/^\d+$/.test(nameKey)) return true;
  if (referenceKey && nameKey === referenceKey) return true;

  return [
    'PRODUTONAOINFORMADO',
    'SEMDESCRICAO',
    'NAOINFORMADO',
    'PRODUTO',
  ].includes(nameKey);
}

function execDashCategory(row: any): string {
  return execDashNormalizeText(row?.categoria_real || row?.CATEGORIA_REAL || row?.categoria || row?.CATEGORIA || row?.category || row?.familia || 'GERAL');
}

async function execDashTableExists(db: any, tableName: string): Promise<boolean> {
  const row = await db.get(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName],
  );

  return Boolean(row?.name);
}

function execDashAnnualDbPath(): string {
  const candidates = [
    ANUAL_DB_PATH,
    path.join(DATABASE_DIR, 'samsung_vendas_anual.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anuais.db'),
    path.join(ROOT_DIR, 'database', 'samsung_vendas_anual.db'),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || ANUAL_DB_PATH;
}

function execDashGetStore(map: Map<string, ExecutiveStoreAgg>, loja: string): ExecutiveStoreAgg {
  const safeLoja = loja || 'LOJA NÃO INFORMADA';
  const existing = map.get(safeLoja);
  if (existing) return existing;

  const created: ExecutiveStoreAgg = {
    loja: safeLoja,
    faturamentoMes: 0,
    pecasMes: 0,
    faturamento30: 0,
    faturamento30Anterior: 0,
    vendas30: 0,
    vendas90: 0,
    estoque: 0,
    valorEstoque: 0,
    coberturaDias: null,
    status: 'saudavel',
  };

  map.set(safeLoja, created);
  return created;
}

function execDashGetProduct(map: Map<string, ExecutiveProductAgg>, params: {
  produto: string;
  referencia: string;
  categoria: string;
}): ExecutiveProductAgg {
  const key = execDashNormalizeKey(params.referencia) || execDashNormalizeKey(params.produto);
  const safeKey = key || `PRODUTO_${map.size + 1}`;
  const existing = map.get(safeKey);

  if (existing) {
  if (!existing.referencia && params.referencia) {
    existing.referencia = params.referencia;
  }

  if (
    (!existing.categoria || existing.categoria === 'GERAL') &&
    params.categoria
  ) {
    existing.categoria = params.categoria;
  }

  if (
    execDashIsWeakProductName(
      existing.produto,
      existing.referencia,
    ) &&
    !execDashIsWeakProductName(
      params.produto,
      params.referencia,
    )
  ) {
    existing.produto = params.produto;
  }

  return existing;
}

  const created: ExecutiveProductAgg = {
    produto: params.produto || params.referencia || 'PRODUTO NÃO INFORMADO',
    referencia: params.referencia || '',
    categoria: params.categoria || 'GERAL',
    faturamentoMes: 0,
    pecasMes: 0,
    faturamento30: 0,
    vendas30: 0,
    vendas90: 0,
    estoque: 0,
    valorEstoque: 0,
    coberturaDias: null,
  };

  map.set(safeKey, created);
  return created;
}

function execDashCalculateCoverage(estoque: number, vendas90: number): number | null {
  if (!vendas90 || vendas90 <= 0) return null;
  return estoque / (vendas90 / 90);
}

function execDashStatus(store: ExecutiveStoreAgg): 'saudavel' | 'atencao' | 'critico' {
  if (store.pecasMes <= 0 && store.estoque > 0) return 'critico';
  if (store.coberturaDias !== null && store.coberturaDias <= 7) return 'critico';
  if (store.faturamento30Anterior > 0 && store.faturamento30 < store.faturamento30Anterior * 0.75) return 'atencao';
  if (store.coberturaDias !== null && store.coberturaDias <= 15) return 'atencao';
  if (store.coberturaDias === null && store.estoque > 15) return 'atencao';
  return 'saudavel';
}

function execDashCreateBriefing(params: {
  faturamentoMes: number;
  pecasMes: number;
  crescimento: number | null;
  topStores: ExecutiveStoreAgg[];
  risks: ExecutiveInsight[];
  opportunities: ExecutiveInsight[];
  actions: ExecutiveInsight[];
}) {
  const topStore = params.topStores[0]?.loja || 'sem loja líder definida';
  const crescimentoTexto = params.crescimento === null
    ? 'sem base segura de comparação com os 30 dias anteriores'
    : `${params.crescimento.toFixed(1).replace('.', ',')}% vs. os 30 dias anteriores`;

  const riskText = params.risks[0]?.descricao || 'não há risco crítico claro neste momento.';
  const actionText = params.actions[0]?.acao || params.opportunities[0]?.acao || 'manter acompanhamento diário de vendas, estoque e remanejamento.';

  return `A operação está com faturamento mensal de ${params.faturamentoMes.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}, totalizando ${params.pecasMes.toLocaleString('pt-BR')} peças vendidas no mês. A loja de maior destaque é ${topStore}. O desempenho recente está ${crescimentoTexto}. Principal ponto de atenção: ${riskText} Ação recomendada: ${actionText}`;
}

app.get('/api/painel-diretoria/resumo', async (req, res) => {
  let globalDb: any;
  let annualDb: any;

  try {
    const userId = String(req.query.userId || '').trim();

    if (!userId || userId === 'undefined' || userId === 'null') {
      return res.status(400).json({ success: false, error: 'Usuário não informado.' });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });

    if (!user) {
      return res.status(404).json({ success: false, error: 'Usuário não encontrado.' });
    }

    const role = execDashNormalizeText(user.role);
    const canAccess = role === 'ADM' || Boolean(user.isAdmin);

    if (!canAccess) {
      return res.status(403).json({ success: false, error: 'Painel Diretoria disponível apenas para usuários ADM.' });
    }

    const now = new Date();
    now.setHours(12, 0, 0, 0);

    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    const start30 = execDashAddDays(now, -30);
    const start90 = execDashAddDays(now, -90);
    const startPrevious30 = execDashAddDays(now, -60);
    const endPrevious30 = execDashAddDays(now, -31);

    const storeMap = new Map<string, ExecutiveStoreAgg>();
    const productMap = new Map<string, ExecutiveProductAgg>();
    const seenStores = new Set<string>();
    const seenProducts = new Set<string>();

    const productByCode =
      new Map<string, ExecutiveProductIdentity>();

    const productByReference =
      new Map<string, ExecutiveProductIdentity>();

    const productByDescription =
      new Map<string, ExecutiveProductIdentity>();

    const registerProductIdentity = (params: {
      produto?: any;
      referencia?: any;
      codigoProduto?: any;
      categoria?: any;
    }) => {
    const produto = String(params.produto || '').trim();
    const referencia = String(params.referencia || '').trim();
    const codigoProduto = String(
      params.codigoProduto || '',
    ).trim();

    const categoria = execDashCategory({
      categoria: params.categoria,
    });

    const codeKey = execDashNormalizeKey(codigoProduto);
    const referenceKey = execDashNormalizeKey(referencia);
    const descriptionKey = execDashNormalizeKey(produto);

    let identity =
      productByCode.get(codeKey) ||
      productByReference.get(referenceKey) ||
      productByDescription.get(descriptionKey);

    if (!identity) {
      identity = {
        produto: '',
        referencia: '',
        codigoProduto: '',
        categoria: 'GERAL',
      };
    }

    if (
      !execDashIsWeakProductName(produto, referencia) &&
      execDashIsWeakProductName(
        identity.produto,
        identity.referencia,
      )
    ) {
      identity.produto = produto;
    }

    if (!identity.referencia && referencia) {
      identity.referencia = referencia;
    }

    if (!identity.codigoProduto && codigoProduto) {
      identity.codigoProduto = codigoProduto;
    }

    if (
      (!identity.categoria ||
        identity.categoria === 'GERAL') &&
      categoria
    ) {
      identity.categoria = categoria;
    }

    if (codeKey) {
      productByCode.set(codeKey, identity);
    }

    if (referenceKey) {
      productByReference.set(referenceKey, identity);
    }

    if (
      descriptionKey &&
      !execDashIsWeakProductName(produto, referencia)
    ) {
      productByDescription.set(descriptionKey, identity);
    }

    return identity;
  };

// Recupera o nome mesmo quando o produto já está sem estoque.
    const imeiHistoryRows =
      await prisma.imeiHistory.findMany({
        select: {
          productCode: true,
          description: true,
        },
      });

    for (const history of imeiHistoryRows) {
      registerProductIdentity({
        produto: history.description,
        referencia: '',
        codigoProduto: history.productCode,
        categoria: 'GERAL',
      });
    }

    const stockRows = deduplicateStockRows(
      await prisma.stock.findMany({
        orderBy: {
          updatedAt: 'desc',
        },

        select: {
          cnpj: true,
          storeName: true,
          productCode: true,
          reference: true,
          description: true,
          category: true,
          quantity: true,
          salePrice: true,
          serial: true,
          stockType: true,
          updatedAt: true,
        },
      })
    ).filter(
      (row: any) =>
        extractStockType(row) === 'ESTOQUE'
    );

    for (const stock of stockRows) {
      const loja = execDashStoreName(stock);
      const produto = String(stock.description || '').trim() || 'PRODUTO NÃO INFORMADO';
      const referencia = String(stock.reference || stock.productCode || '').trim();
      const categoria = execDashCategory(stock);
      const quantidade = execDashToNumber(stock.quantity);
      const valorVenda =
        quantidade * execDashToNumber(stock.salePrice);

      registerProductIdentity({
        produto,
        referencia,
        codigoProduto: stock.productCode,
        categoria,
      });

      const store = execDashGetStore(storeMap, loja);
      store.estoque += quantidade;
      store.valorEstoque += valorVenda;

      const product = execDashGetProduct(productMap, { produto, referencia, categoria });
      product.estoque += quantidade;
      product.valorEstoque += valorVenda;

      if (loja !== 'LOJA NÃO INFORMADA') seenStores.add(loja);
      seenProducts.add(execDashNormalizeKey(referencia) || execDashNormalizeKey(produto));
    }

  const addSale = (row: any) => {
  const date = execDashParseDate(
    row.data_emissao ||
    row.DATA_EMISSAO ||
    row.data ||
    row.DATA,
  );

  if (!date) return;

  const qty = execDashToNumber(
    row.qtd_real ??
    row.QTD_REAL ??
    row.quantidade ??
    row.QUANTIDADE ??
    row.qtd ??
    row.QTD ??
    1,
  );

  if (!qty) return;

  const totalReal = execDashToNumber(
    row.total_real ?? row.TOTAL_REAL,
  );

  const total =
    totalReal ||
    execDashToNumber(
      row.total_liquido ??
      row.TOTAL_LIQUIDO ??
      row.valor_total ??
      row.VALOR_TOTAL ??
      row.total ??
      row.TOTAL ??
      row.preco ??
      row.PRECO ??
      0,
    );

  const loja = execDashStoreName(row);
  const produtoInformado = execDashProductLabel(row);
  const referenciaInformada = execDashReference(row);
  const codigoProduto = execDashProductCode(row);
  const categoriaInformada = execDashCategory(row);

  const identity =
    productByReference.get(
      execDashNormalizeKey(referenciaInformada),
    ) ||
    productByCode.get(
      execDashNormalizeKey(referenciaInformada),
    ) ||
    productByCode.get(
      execDashNormalizeKey(codigoProduto),
    ) ||
    productByReference.get(
      execDashNormalizeKey(codigoProduto),
    ) ||
    productByDescription.get(
      execDashNormalizeKey(produtoInformado),
    );

  const referencia =
    identity?.referencia ||
    referenciaInformada ||
    identity?.codigoProduto ||
    codigoProduto;

  const referenceIsOnlyCode = /^\d+$/.test(
    execDashNormalizeKey(referencia),
  );

  const fallbackCode =
    codigoProduto ||
    (referenceIsOnlyCode ? referencia : '');

  const produto =
    (
      !execDashIsWeakProductName(
        produtoInformado,
        referenciaInformada || codigoProduto,
      )
        ? produtoInformado
        : identity?.produto
    ) ||
    (!referenceIsOnlyCode ? referencia : '') ||
    (
      fallbackCode
        ? `PRODUTO CÓDIGO ${fallbackCode}`
        : ''
    );

  const categoria =
    categoriaInformada !== 'GERAL'
      ? categoriaInformada
      : identity?.categoria || 'GERAL';

  const store = execDashGetStore(storeMap, loja);

  const hasProductIdentity = Boolean(
    execDashNormalizeKey(referencia) ||
    (
      produto &&
      !execDashIsWeakProductName(
        produto,
        referencia,
      )
    ),
  );

  const product = hasProductIdentity
    ? execDashGetProduct(productMap, {
        produto,
        referencia,
        categoria,
      })
    : null;

  if (date >= monthStart && date <= now) {
    store.faturamentoMes += total;
    store.pecasMes += qty;

    if (product) {
      product.faturamentoMes += total;
      product.pecasMes += qty;
    }
  }

  if (date >= start30 && date <= now) {
    store.faturamento30 += total;
    store.vendas30 += qty;

    if (product) {
      product.faturamento30 += total;
      product.vendas30 += qty;
    }
  }

  if (
    date >= startPrevious30 &&
    date <= endPrevious30
  ) {
    store.faturamento30Anterior += total;
  }

  if (date >= start90 && date <= now) {
    store.vendas90 += qty;

    if (product) {
      product.vendas90 += qty;
    }
  }
};

  const annualPath = execDashAnnualDbPath();
  let annualMaxTimestamp = 0;

  const addAnnualRows = (rows: any[]) => {
    for (const row of rows) {
      const rowDate = execDashParseDate(
        row.data_emissao || row.DATA_EMISSAO
      );

      if (
        rowDate &&
        rowDate.getTime() > annualMaxTimestamp
      ) {
        annualMaxTimestamp = rowDate.getTime();
      }

      addSale(row);
    }
  };

if (fs.existsSync(annualPath)) {
  annualDb = await open({
    filename: annualPath,
    driver: sqlite3.Database,
  });

  const hasRaw = await execDashTableExists(
    annualDb,
    'vendas_anuais_raw'
  );

  const hasAnnual = await execDashTableExists(
    annualDb,
    'vendas_anuais'
  );

  let annualRows: any[] = [];

  if (hasRaw) {
    annualRows = await annualDb.all(`
      SELECT
        data_emissao,
        cnpj_empresa,
        loja,
        referencia,
        codigo_produto,
        descricao,
        categoria,
        categoria_real,
        quantidade,
        qtd_real,
        total_liquido,
        total_real,
        cancelado
      FROM vendas_anuais_raw
      WHERE COALESCE(cancelado, 'N') = 'N'
    `);
  }

  if (annualRows.length === 0 && hasAnnual) {
    annualRows = await annualDb.all(`
      SELECT
        data_emissao,
        cnpj_empresa,
        loja,
        familia AS referencia,
        descricao,
        familia AS categoria,
        quantidade,
        total_liquido
      FROM vendas_anuais
    `);
  }

  addAnnualRows(annualRows);

  await annualDb.close();
  annualDb = null;
}

/*
 * O banco anual contém o histórico fechado.
 * O banco diário entra somente depois da última data anual.
 */
const dailySupplementStart =
  annualMaxTimestamp >= start90.getTime()
    ? execDashAddDays(
        new Date(annualMaxTimestamp),
        1
      )
    : start90;

const isDailySupplement = (row: any) => {
  const rowDate = execDashParseDate(
    row.data_emissao || row.DATA_EMISSAO
  );

  return Boolean(
    rowDate &&
    rowDate >= dailySupplementStart &&
    rowDate <= now
  );
};

  if (fs.existsSync(GLOBAL_DB_PATH)) {
    globalDb = await open({
      filename: GLOBAL_DB_PATH,
      driver: sqlite3.Database,
    });

    const hasDetailed = await execDashTableExists(
      globalDb,
      'vendas_detalhadas_imei'
    );

    const hasLegacy = await execDashTableExists(
      globalDb,
      'vendas'
    );

    let dailyRows: any[] = [];

    if (hasDetailed) {
      const detailedRows = await globalDb.all(`
        SELECT
          data_emissao,
          cnpj_empresa,
          nome_fantasia AS loja,
          referencia,
          codigo_produto,
          descricao,
          categoria,
          quantidade,
          total_liquido
        FROM vendas_detalhadas_imei
      `);

      dailyRows = detailedRows.filter(
        isDailySupplement
      );
    }

    /*
    * Se a tabela detalhada não tiver registros no período,
    * utiliza a tabela mensal legada.
    */
    if (dailyRows.length === 0 && hasLegacy) {
      const legacyRows = await globalDb.all(`
        SELECT
          data_emissao,
          cnpj_empresa,
          NULL AS loja,
          familia AS referencia,
          descricao,
          familia AS categoria,
          quantidade,
          total_liquido
        FROM vendas
      `);

      dailyRows = legacyRows.filter(
        isDailySupplement
      );
    }

    dailyRows.forEach(addSale);

    await globalDb.close();
    globalDb = null;
  }

  
    const stores = Array.from(storeMap.values()).map((store) => {
      store.coberturaDias = execDashCalculateCoverage(store.estoque, store.vendas90);
      store.status = execDashStatus(store);
      return store;
    });

    const products = Array.from(productMap.values()).map((product) => {
      product.coberturaDias = execDashCalculateCoverage(product.estoque, product.vendas90);
      return product;
    });

    const faturamentoMes = stores.reduce((sum, item) => sum + item.faturamentoMes, 0);
    const pecasMes = stores.reduce((sum, item) => sum + item.pecasMes, 0);
    const faturamentoUltimos30 = stores.reduce((sum, item) => sum + item.faturamento30, 0);
    const faturamento30Anterior = stores.reduce((sum, item) => sum + item.faturamento30Anterior, 0);
    const vendasUltimos30 = stores.reduce(
          (sum, item) => sum + item.vendas30,
          0
        );
    const estoqueTotal = stores.reduce((sum, item) => sum + item.estoque, 0);
    const valorEstoque = stores.reduce((sum, item) => sum + item.valorEstoque, 0);
    const crescimentoVs30Anterior = faturamento30Anterior > 0
      ? ((faturamentoUltimos30 - faturamento30Anterior) / faturamento30Anterior) * 100
      : null;

    const topStores = stores
      .filter((item) => item.faturamentoMes > 0 || item.estoque > 0)
      .sort((a, b) => b.faturamentoMes - a.faturamentoMes)
      .slice(0, 8);

    const bottomStores = stores
      .filter((item) => item.estoque > 0 || item.pecasMes > 0)
      .sort((a, b) => {
        const statusRank: Record<'critico' | 'atencao' | 'saudavel', number> = { critico: 0, atencao: 1, saudavel: 2 };
        return statusRank[a.status] - statusRank[b.status] || a.faturamentoMes - b.faturamentoMes;
      })
      .slice(0, 8);

    const topProducts = products
      .filter((item) => item.faturamentoMes > 0 || item.vendas90 > 0)
      .sort((a, b) => b.faturamentoMes - a.faturamentoMes || b.pecasMes - a.pecasMes)
      .slice(0, 10);

    const risks: ExecutiveInsight[] = [];
    const opportunities: ExecutiveInsight[] = [];
    const actions: ExecutiveInsight[] = [];

    for (const product of products) {
      if (product.vendas90 > 0 && product.estoque <= 0) {
        risks.push({
          id: `risk-stockout-${risks.length + 1}`,
          tipo: 'risco',
          prioridade: 'critica',
          titulo: 'Produto com venda recente e estoque zerado',
          descricao: `${product.produto} vendeu ${product.vendas90.toLocaleString('pt-BR')} un. nos últimos 90 dias e está sem estoque atual.`,
          acao: 'Priorizar compra ou remanejamento imediato.',
          produto: product.produto,
        });
      } else if (product.coberturaDias !== null && product.coberturaDias <= 7) {
        risks.push({
          id: `risk-coverage-${risks.length + 1}`,
          tipo: 'risco',
          prioridade: 'alta',
          titulo: 'Baixa cobertura de produto',
          descricao: `${product.produto} tem cobertura estimada de ${product.coberturaDias.toFixed(0)} dias.`,
          acao: 'Verificar estoque no CD e lojas com excesso para remanejamento.',
          produto: product.produto,
        });
      } else if (product.estoque >= 20 && product.vendas90 <= 0) {
        opportunities.push({
          id: `opp-slow-${opportunities.length + 1}`,
          tipo: 'oportunidade',
          prioridade: 'media',
          titulo: 'Estoque parado ou baixo giro',
          descricao: `${product.produto} possui ${product.estoque.toLocaleString('pt-BR')} un. em estoque e não teve venda relevante nos últimos 90 dias.`,
          acao: 'Criar ação comercial, revisar preço ou redistribuir para lojas com demanda.',
          produto: product.produto,
        });
      }
    }

    for (const store of stores) {
      if (store.status === 'critico') {
        risks.push({
          id: `risk-store-${risks.length + 1}`,
          tipo: 'risco',
          prioridade: 'alta',
          titulo: 'Loja em atenção operacional',
          descricao: `${store.loja} está com ${store.estoque.toLocaleString('pt-BR')} un. em estoque, ${store.pecasMes.toLocaleString('pt-BR')} peças vendidas no mês e cobertura ${store.coberturaDias === null ? 'sem giro' : `${store.coberturaDias.toFixed(0)} dias`}.`,
          acao: 'Avaliar venda, mix de produtos, ruptura e necessidade de remanejamento.',
          loja: store.loja,
        });
      }
    }

    const suggestedRemapCount = products.filter((product) => {
      return product.coberturaDias !== null && product.coberturaDias <= 15 && product.vendas90 > 0;
    }).length;

    if (suggestedRemapCount > 0) {
      actions.push({
        id: 'action-remap-1',
        tipo: 'acao',
        prioridade: 'alta',
        titulo: 'Remanejamento recomendado',
        descricao: `${suggestedRemapCount.toLocaleString('pt-BR')} produtos apresentam baixa cobertura com venda recente.`,
        acao: 'Abrir o submenu Remanejamento e criar solicitações para os itens críticos.',
      });
    }

    const topStoreName = topStores[0]?.loja;
    if (topStoreName) {
      actions.push({
        id: 'action-top-store-1',
        tipo: 'acao',
        prioridade: 'media',
        titulo: 'Replicar boa performance',
        descricao: `${topStoreName} lidera o faturamento do mês.`,
        acao: 'Comparar mix, estoque e abordagem comercial com lojas em atenção.',
        loja: topStoreName,
      });
    }

    const kpis = {
      faturamentoMes,
      pecasMes,
      ticketMedio: pecasMes > 0 ? faturamentoMes / pecasMes : 0,
      vendasUltimos30,
      faturamentoUltimos30,
      faturamento30Anterior,
      crescimentoVs30Anterior,
      estoqueTotal,
      valorEstoque,
      lojasAtivas: seenStores.size || stores.filter((item) => item.loja !== 'LOJA NÃO INFORMADA').length,
      produtosAtivos: seenProducts.size || products.length,
      alertasCriticos: risks.filter((item) => item.prioridade === 'critica' || item.prioridade === 'alta').length,
      sugestoesRemanejamento: suggestedRemapCount,
    };

    return res.json({
      success: true,
      generatedAt: new Date().toISOString(),
      periodo: {
        mesInicio: execDashDateToIso(monthStart),
        hoje: execDashDateToIso(now),
        ultimos30Inicio: execDashDateToIso(start30),
        ultimos90Inicio: execDashDateToIso(start90),
      },
      kpis,
      topStores,
      bottomStores,
      topProducts,
      risks: risks.slice(0, 10),
      opportunities: opportunities.slice(0, 10),
      actions: actions.slice(0, 10),
      clarkBriefing: execDashCreateBriefing({
        faturamentoMes,
        pecasMes,
        crescimento: crescimentoVs30Anterior,
        topStores,
        risks,
        opportunities,
        actions,
      }),
    });
  } catch (error: any) {
    console.error('Erro /api/painel-diretoria/resumo:', error);

    try {
      if (globalDb) await globalDb.close();
      if (annualDb) await annualDb.close();
    } catch {}

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao montar Painel Diretoria.',
    });
  }
});


  // =======================================================
  // 🏠 HOME EXECUTIVA / OPERACIONAL - RESUMO COM ESCOPO
  // =======================================================
  // A mesma rota atende diretoria e lojas. O backend decide o escopo:
  // - perfis de rede: visão consolidada;
  // - perfis de loja: somente allowedStores do usuário.
  // O frontend nunca define quais lojas podem ser consultadas.

    async function getExecutiveYearProjection(params: {
    userId: string;
    currentMonthActual: number;
    cnpj?: string | null;
    now?: Date;
    }) {
    const now = params.now || new Date();
    const year = now.getFullYear();
    const currentMonth = now.getMonth() + 1;

    const monthStart = `${year}-${String(currentMonth).padStart(2, '0')}-01`;
    const yearStart = `${year}-01-01`;

    const utcToday = Date.UTC(
      year,
      now.getMonth(),
      now.getDate()
    );

    const utcYearStart = Date.UTC(
      year,
      0,
      1
    );

    const elapsedDays = Math.max(
      1,
      Math.floor(
        (utcToday - utcYearStart) / 86400000
      ) + 1
    );

    const totalDays =
      new Date(year, 1, 29).getMonth() === 1
        ? 366
        : 365;

    let previousMonthsActual = 0;

    if (currentMonth > 1) {
      const salesFilter = params.cnpj
        ? `cnpj_empresa = '${String(params.cnpj).replace(/'/g, "''")}'`
        : await getSalesFilter(
            params.userId,
            'vendas'
          );

      let annualDb: any;

      try {
        if (fs.existsSync(ANUAL_DB_PATH)) {
          annualDb = await open({
            filename: ANUAL_DB_PATH,
            driver: sqlite3.Database,
          });

          const hasRaw =
            await annualTableExists(
              annualDb,
              'vendas_anuais_raw'
            );

          const hasAnnual =
            await annualTableExists(
              annualDb,
              'vendas_anuais'
            );

          if (hasRaw) {
            const row = await annualDb.get(`
              SELECT
                COALESCE(
                  SUM(
                    COALESCE(
                      total_real,
                      total_liquido,
                      0
                    )
                  ),
                  0
                ) AS total
              FROM vendas_anuais_raw
              WHERE ${salesFilter}
                AND ano = ${year}
                AND mes >= 1
                AND mes < ${currentMonth}
                AND (
                  cancelado IS NULL
                  OR UPPER(
                    TRIM(
                      CAST(cancelado AS TEXT)
                    )
                  ) NOT IN (
                    'S',
                    'SIM',
                    'TRUE',
                    '1',
                    'CANCELADO',
                    'CANCELADA'
                  )
                )
            `);

            previousMonthsActual =
              Number(row?.total || 0);

          } else if (hasAnnual) {
            const row = await annualDb.get(`
              SELECT
                COALESCE(
                  SUM(
                    COALESCE(
                      total_liquido,
                      0
                    )
                  ),
                  0
                ) AS total
              FROM vendas_anuais
              WHERE ${salesFilter}
                AND data_emissao >= '${yearStart}'
                AND data_emissao < '${monthStart}'
            `);

            previousMonthsActual =
              Number(row?.total || 0);
          }
        }
      } catch (error) {
        console.warn(
          '⚠️ Home: não foi possível calcular realizado anual pelo banco anual:',
          error
        );
      } finally {
        try {
          if (annualDb) {
            await annualDb.close();
          }
        } catch {}
      }

      // Fallback para o banco operacional.
      if (
        previousMonthsActual <= 0 &&
        fs.existsSync(GLOBAL_DB_PATH)
      ) {
        let fallbackDb: any;

        try {
          fallbackDb = await open({
            filename: GLOBAL_DB_PATH,
            driver: sqlite3.Database,
          });

          const row = await fallbackDb.get(`
            SELECT
              COALESCE(
                SUM(
                  COALESCE(
                    total_liquido,
                    0
                  )
                ),
                0
              ) AS total
            FROM vendas
            WHERE ${salesFilter}
              AND data_emissao >= '${yearStart}'
              AND data_emissao < '${monthStart}'
          `);

          previousMonthsActual =
            Number(row?.total || 0);

        } catch (error) {
          console.warn(
            '⚠️ Home: fallback anual indisponível:',
            error
          );
        } finally {
          try {
            if (fallbackDb) {
              await fallbackDb.close();
            }
          } catch {}
        }
      }
    }

    const realizadoAno =
      previousMonthsActual +
      Math.max(
        0,
        Number(
          params.currentMonthActual || 0
        )
      );

    const tendenciaAno =
      realizadoAno > 0
        ? (
            realizadoAno /
            elapsedDays
          ) * totalDays
        : 0;

    return {
      realizadoAno,
      tendenciaAno,
      elapsedDays,
      totalDays,
    };
  }

  type HomeConversionCounts = {
    aparelhos: number;
    acessorios: number;
    peliculas: number;
    seguros: number;
  };

  type HomeResolvedPeriod = {
    startDate: string;
    endDate: string;
    monthStart: string;
    monthEnd: string;
    label: string;
    isCurrentMonth: boolean;
    isHistorical: boolean;
    isFullMonth: boolean;
    daysSelected: number;
    daysInMonth: number;
  };

  type HomeSalesLoadResult = {
    rows: any[];
    source: 'current' | 'annual_raw' | 'annual' | 'none';
  };

  type HomeInsuranceAggregate = {
    valor: number;
    qtd: number;
  };

  function homeEmptyConversionCounts(): HomeConversionCounts {
    return {
      aparelhos: 0,
      acessorios: 0,
      peliculas: 0,
      seguros: 0,
    };
  }

  function homeNormalizeCategory(value: any): string {
    return String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toUpperCase();
  }

  function homeToNumber(value: any): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function homeAddConversionSale(
    target: HomeConversionCounts,
    row: any
  ) {
    const categoria = homeNormalizeCategory(row?.familia);
    const quantidade = homeToNumber(row?.quantidade);

    if (!Number.isFinite(quantidade) || quantidade === 0) return;

    if (categoria.includes('APARELH')) {
      target.aparelhos += quantidade;
      return;
    }

    if (categoria.includes('ACESS')) {
      target.acessorios += quantidade;
      return;
    }

    if (categoria.includes('PELIC')) {
      target.peliculas += quantidade;
      return;
    }

    if (
      categoria.includes('SEGURO') ||
      categoria.includes('PROTECAO') ||
      categoria.includes('GARANTIA')
    ) {
      target.seguros += quantidade;
    }
  }

  function homeConversionPercent(
    numerator: number,
    denominator: number
  ): number {
    if (denominator <= 0) return 0;
    return (numerator / denominator) * 100;
  }

  function homeIsInsuranceEligibleCategory(value: any): boolean {
    const categoria = homeNormalizeCategory(value);

    return (
      categoria.includes('APARELHO') ||
      categoria.includes('SMARTPHONE') ||
      categoria.includes('CELULAR') ||
      categoria.includes('TABLET') ||
      categoria.includes('WEAR') ||
      categoria.includes('BUDS') ||
      categoria.includes('FONE') ||
      categoria.includes('EARBUD')
    );
  }

  function homeValidIsoDate(value: any): string {
    const raw = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';

    const date = new Date(`${raw}T12:00:00`);
    if (Number.isNaN(date.getTime())) return '';

    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    const normalized = `${yyyy}-${mm}-${dd}`;

    return normalized === raw ? raw : '';
  }

  function homeDaysInclusive(startDate: string, endDate: string): number {
    const start = new Date(`${startDate}T12:00:00`);
    const end = new Date(`${endDate}T12:00:00`);
    return Math.max(1, Math.floor((end.getTime() - start.getTime()) / 86400000) + 1);
  }

  function homeMonthName(month: number): string {
    const names = [
      'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
      'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
    ];
    return names[Math.max(0, Math.min(11, month - 1))] || '';
  }

  function homeResolvePeriod(startRaw: any, endRaw: any): HomeResolvedPeriod {
    const today = getBrazilTodayIso();
    const currentPrefix = today.slice(0, 7);

    let startDate = homeValidIsoDate(startRaw);
    let endDate = homeValidIsoDate(endRaw);

    if (!startDate || !endDate || startDate.slice(0, 7) !== endDate.slice(0, 7)) {
      startDate = `${currentPrefix}-01`;
      endDate = today;
    }

    if (endDate > today) endDate = today;
    if (startDate > endDate) {
      startDate = `${endDate.slice(0, 7)}-01`;
    }

    const year = Number(startDate.slice(0, 4));
    const month = Number(startDate.slice(5, 7));
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthStart = `${startDate.slice(0, 7)}-01`;
    const monthEnd = `${startDate.slice(0, 7)}-${String(daysInMonth).padStart(2, '0')}`;
    const isCurrentMonth = startDate.slice(0, 7) === currentPrefix;
    const isFullMonth = startDate === monthStart && endDate === (isCurrentMonth ? today : monthEnd);
    const isHistorical = !isCurrentMonth;

    const label = isCurrentMonth
      ? startDate === monthStart && endDate === today
        ? 'Este mês'
        : `${startDate.slice(8, 10)}/${startDate.slice(5, 7)} a ${endDate.slice(8, 10)}/${endDate.slice(5, 7)}`
      : startDate === monthStart && endDate === monthEnd
        ? `${homeMonthName(month)} de ${year}`
        : `${startDate.slice(8, 10)}/${startDate.slice(5, 7)} a ${endDate.slice(8, 10)}/${endDate.slice(5, 7)}/${year}`;

    return {
      startDate,
      endDate,
      monthStart,
      monthEnd,
      label,
      isCurrentMonth,
      isHistorical,
      isFullMonth,
      daysSelected: homeDaysInclusive(startDate, endDate),
      daysInMonth,
    };
  }

  function homePreviousComparablePeriod(period: HomeResolvedPeriod) {
  const year = Number(period.startDate.slice(0, 4)) - 1;
  const month = Number(period.startDate.slice(5, 7));
  const prefix = `${year}-${String(month).padStart(2, '0')}`;

  const lastDay = new Date(year, month, 0).getDate();

  const startDay = Math.min(
    Number(period.startDate.slice(8, 10)),
    lastDay
  );

  const endDay = Math.min(
    Number(period.endDate.slice(8, 10)),
    lastDay
  );

  const day = (value: number) => String(value).padStart(2, '0');

  return {
    startDate: `${prefix}-${day(startDay)}`,
    endDate: `${prefix}-${day(Math.max(startDay, endDay))}`,
    fullMonthStart: `${prefix}-01`,
    fullMonthEnd: `${prefix}-${day(lastDay)}`,
  };
}

  // Verifica se há cobertura temporal suficiente
  // no histórico antes de calcular crescimento.
  function homeHistoricalPeriodCovered(
    rows: any[],
    start: string,
    end: string
  ): boolean {
    const dates = (rows || [])
      .map((row: any) =>
        String(row?.data_emissao || '').slice(0, 10)
      )
      .filter((date: string) =>
        date >= start && date <= end
      );

    if (!dates.length) return false;

    const days = homeDaysInclusive(start, end);

    if (days <= 3) return true;

    const toleranceDays = Math.min(
      3,
      Math.floor(days / 3)
    );

    const startLimit = new Date(`${start}T12:00:00Z`);
    const endLimit = new Date(`${end}T12:00:00Z`);

    startLimit.setUTCDate(
      startLimit.getUTCDate() + toleranceDays
    );

    endLimit.setUTCDate(
      endLimit.getUTCDate() - toleranceDays
    );

    const latestAcceptableStart =
      startLimit.toISOString().slice(0, 10);

    const earliestAcceptableEnd =
      endLimit.toISOString().slice(0, 10);

    return dates.some(
      (date: string) => date <= latestAcceptableStart
    ) && dates.some(
      (date: string) => date >= earliestAcceptableEnd
    );
  }

  async function ensureVendedoresInsuranceColumns(db: any) {
    const tableExists = await db.get(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name = 'vendedores'
    `);

    if (!tableExists) return;

    const columns = await db.all(`PRAGMA table_info(vendedores)`);
    const names = new Set(
      (columns || []).map((column: any) =>
        String(column?.name || '').trim().toLowerCase()
      )
    );

    if (!names.has('qtd_seguros')) {
      await db.exec(`
        ALTER TABLE vendedores
        ADD COLUMN qtd_seguros REAL DEFAULT 0
      `);
    }

    if (!names.has('qtd_produtos_com_seguro')) {
      await db.exec(`
        ALTER TABLE vendedores
        ADD COLUMN qtd_produtos_com_seguro REAL DEFAULT 0
      `);
    }
  }

  function homeStoreNameFromRow(row: any): string {
    const cnpj = String(row?.cnpj_empresa || '').replace(/\D/g, '');
    if (cnpj && LOJAS_MAP_GLOBAL[cnpj]) return LOJAS_MAP_GLOBAL[cnpj];

    const raw = normStore(row?.loja || '');
    if (!raw) return 'LOJA NÃO IDENTIFICADA';

    return CORRECAO_NOMES_SERVER[raw]
      ? normStore(CORRECAO_NOMES_SERVER[raw])
      : raw;
  }

  async function homeLoadSalesRows(params: {
    userId: string;
    startDate: string;
    endDate: string;
    cnpj?: string | null;
  }): Promise<HomeSalesLoadResult> {
    const salesFilter = await getSalesFilter(params.userId, 'vendas');
    const currentPrefix = getBrazilTodayIso().slice(0, 7);
    const selectedPrefix = params.startDate.slice(0, 7);
    const cnpj = String(params.cnpj || '').replace(/\D/g, '');
    const storeSql = cnpj ? ` AND cnpj_empresa = '${annualSqlText(cnpj)}' ` : '';

    const readCurrent = async (): Promise<any[]> => {
      if (!fs.existsSync(GLOBAL_DB_PATH)) return [];
      let db: any;
      try {
        db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        return await db.all(`
          SELECT
            data_emissao,
            COALESCE(cnpj_empresa, '') AS cnpj_empresa,
            '' AS loja,
            COALESCE(nome_vendedor, '') AS nome_vendedor,
            COALESCE(descricao, '') AS descricao,
            COALESCE(familia, 'OUTROS') AS familia,
            COALESCE(regiao, '') AS regiao,
            COALESCE(total_liquido, 0) AS total_liquido,
            COALESCE(quantidade, 0) AS quantidade
          FROM vendas
          WHERE ${salesFilter}
            ${storeSql}
            AND data_emissao >= ?
            AND data_emissao <= ?
          ORDER BY data_emissao ASC
        `, [params.startDate, params.endDate]);
      } finally {
        if (db) await db.close().catch(() => undefined);
      }
    };

    const readAnnual =
  async (): Promise<HomeSalesLoadResult> => {
    if (!fs.existsSync(ANUAL_DB_PATH)) {
      return {
        rows: [],
        source: 'none',
      };
    }

    let db: any;

    try {
      db = await open({
        filename: ANUAL_DB_PATH,
        driver: sqlite3.Database,
      });

      const getColumns = async (
        tableName: string
      ): Promise<Set<string>> => {
        const info =
          await db.all(
            `PRAGMA table_info(${tableName})`
          );

        return new Set(
          (info || []).map(
            (row: any) =>
              String(row?.name || '')
                .trim()
                .toLowerCase()
          )
        );
      };

      const numberExpr = (
        columns: Set<string>,
        candidates: string[]
      ): string => {
        const available =
          candidates.filter(
            (column) =>
              columns.has(
                column.toLowerCase()
              )
          );

        if (!available.length) {
          return '0';
        }

        return `COALESCE(
          ${available.join(', ')},
          0
        )`;
      };

      const textExpr = (
        columns: Set<string>,
        candidates: string[],
        fallback = ''
      ): string => {
        const available =
          candidates.filter(
            (column) =>
              columns.has(
                column.toLowerCase()
              )
          );

        if (!available.length) {
          return `'${annualSqlText(
            fallback
          )}'`;
        }

        const nullable =
          available.map(
            (column) =>
              `NULLIF(${column}, '')`
          );

        return `COALESCE(
          ${nullable.join(', ')},
          '${annualSqlText(fallback)}'
        )`;
      };

      const hasRaw =
        await annualTableExists(
          db,
          'vendas_anuais_raw'
        );

      const hasAnnual =
        await annualTableExists(
          db,
          'vendas_anuais'
        );

      // =====================================
      // 1. BASE ANUAL RAW
      // =====================================
      if (hasRaw) {
        const columns =
          await getColumns(
            'vendas_anuais_raw'
          );

        if (
          columns.has('data_emissao') &&
          columns.has('cnpj_empresa')
        ) {
          const totalExpr =
            numberExpr(
              columns,
              [
                'total_real',
                'total_liquido',
                'vendas_total',
                'venda_total',
                'valor_total',
                'total',
              ]
            );

          const quantityExpr =
            numberExpr(
              columns,
              [
                'qtd_real',
                'quantidade',
                'vendas_qtd',
                'venda_qtd',
                'qtd',
              ]
            );

          const storeExpr =
            textExpr(
              columns,
              ['loja']
            );

          const sellerExpr =
            textExpr(
              columns,
              [
                'nome_vendedor',
                'vendedor',
              ],
              'VENDEDOR NÃO INFORMADO'
            );

          const descriptionExpr =
            textExpr(
              columns,
              [
                'descricao',
                'referencia',
                'familia',
              ]
            );

          const familyExpr =
            textExpr(
              columns,
              [
                'categoria_real',
                'familia',
                'categoria',
              ],
              'OUTROS'
            );

          const regionExpr =
            textExpr(
              columns,
              ['regiao']
            );

          const cancelClause =
            columns.has('cancelado')
              ? `
                AND (
                  cancelado IS NULL
                  OR UPPER(
                    TRIM(
                      CAST(
                        cancelado AS TEXT
                      )
                    )
                  ) NOT IN (
                    'S',
                    'SIM',
                    'TRUE',
                    '1',
                    'CANCELADO',
                    'CANCELADA'
                  )
                )
              `
              : '';

          const rows =
            await db.all(
              `
                SELECT
                  data_emissao,

                  COALESCE(
                    cnpj_empresa,
                    ''
                  ) AS cnpj_empresa,

                  ${storeExpr}
                    AS loja,

                  ${sellerExpr}
                    AS nome_vendedor,

                  ${descriptionExpr}
                    AS descricao,

                  ${familyExpr}
                    AS familia,

                  ${regionExpr}
                    AS regiao,

                  ${totalExpr}
                    AS total_liquido,

                  ${quantityExpr}
                    AS quantidade

                FROM vendas_anuais_raw

                WHERE ${salesFilter}

                  ${storeSql}

                  AND data_emissao >= ?
                  AND data_emissao <= ?

                  ${cancelClause}

                ORDER BY
                  data_emissao ASC
              `,
              [
                params.startDate,
                params.endDate,
              ]
            );

          if (rows.length) {
            return {
              rows,
              source: 'annual_raw',
            };
          }
        }
      }

      // =====================================
      // 2. BASE ANUAL CONSOLIDADA
      // =====================================
      if (hasAnnual) {
        const columns =
          await getColumns(
            'vendas_anuais'
          );

        if (
          columns.has('data_emissao') &&
          columns.has('cnpj_empresa')
        ) {
          const totalExpr =
            numberExpr(
              columns,
              [
                'total_liquido',
                'total_real',
                'vendas_total',
                'venda_total',
                'valor_total',
                'total',
              ]
            );

          const quantityExpr =
            numberExpr(
              columns,
              [
                'quantidade',
                'qtd_real',
                'vendas_qtd',
                'venda_qtd',
                'qtd',
              ]
            );

          const storeExpr =
            textExpr(
              columns,
              ['loja']
            );

          const sellerExpr =
            textExpr(
              columns,
              [
                'nome_vendedor',
                'vendedor',
              ],
              'VENDEDOR NÃO INFORMADO'
            );

          const descriptionExpr =
            textExpr(
              columns,
              [
                'descricao',
                'familia',
                'categoria',
              ]
            );

          const familyExpr =
            textExpr(
              columns,
              [
                'familia',
                'categoria_real',
                'categoria',
              ],
              'OUTROS'
            );

          const regionExpr =
            textExpr(
              columns,
              ['regiao']
            );

          const rows =
            await db.all(
              `
                SELECT
                  data_emissao,

                  COALESCE(
                    cnpj_empresa,
                    ''
                  ) AS cnpj_empresa,

                  ${storeExpr}
                    AS loja,

                  ${sellerExpr}
                    AS nome_vendedor,

                  ${descriptionExpr}
                    AS descricao,

                  ${familyExpr}
                    AS familia,

                  ${regionExpr}
                    AS regiao,

                  ${totalExpr}
                    AS total_liquido,

                  ${quantityExpr}
                    AS quantidade

                FROM vendas_anuais

                WHERE ${salesFilter}

                  ${storeSql}

                  AND data_emissao >= ?
                  AND data_emissao <= ?

                ORDER BY
                  data_emissao ASC
              `,
              [
                params.startDate,
                params.endDate,
              ]
            );

          if (rows.length) {
            return {
              rows,
              source: 'annual',
            };
          }
        }
      }

      return {
        rows: [],
        source: 'none',
      };

    } finally {
      if (db) {
        await db
          .close()
          .catch(
            () => undefined
          );
      }
    }
  };

    if (selectedPrefix === currentPrefix) {
      const rows = await readCurrent();
      if (rows.length) return { rows, source: 'current' };
      return readAnnual();
    }

    const annual = await readAnnual();
    if (annual.rows.length) return annual;

    const fallbackRows = await readCurrent();
    return {
      rows: fallbackRows,
      source: fallbackRows.length ? 'current' : 'none',
    };
  }

  async function homeLoadCurrentKpiRows(params: {
    userId: string;
    cnpj?: string | null;
    store?: string | null;
  }): Promise<any[]> {
    if (!fs.existsSync(GLOBAL_DB_PATH)) return [];

    let db: any;
    try {
      db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
      await ensureVendedoresInsuranceColumns(db);

      const kpiFilter = await getSalesFilter(params.userId, 'kpi');
      const cnpj = String(params.cnpj || '').replace(/\D/g, '');
      const store = normStore(params.store || '');

      const clauses: string[] = [`(${kpiFilter})`];
      const values: any[] = [];

      if (cnpj || store) {
        clauses.push(`(
          REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(cnpj_empresa, ''), '.', ''), '/', ''), '-', ''), ' ', '') = ?
          OR UPPER(COALESCE(loja, '')) = UPPER(?)
        )`);
        values.push(cnpj, store);
      }

      return await db.all(`
        SELECT
          loja,
          cnpj_empresa,
          vendedor,
          COALESCE(fat_atual, 0) AS fat_atual,
          COALESCE(fat_anterior, 0) AS fat_anterior,
          COALESCE(pct_acessorios, 0) AS pct_acessorios,
          COALESCE(conv_peliculas, 0) AS conv_peliculas,
          COALESCE(seguros, 0) AS seguros,
          COALESCE(pct_seguro, 0) AS pct_seguro,
          COALESCE(qtd_seguros, 0) AS qtd_seguros,
          COALESCE(qtd_produtos_com_seguro, 0) AS qtd_produtos_com_seguro,
          COALESCE(ticket, 0) AS ticket,
          COALESCE(qtd, 0) AS qtd,
          COALESCE(tendencia, 0) AS tendencia,
          COALESCE(rs_aparelho, 0) AS rs_aparelho,
          COALESCE(rs_acessorio, 0) AS rs_acessorio,
          COALESCE(rs_tablet, 0) AS rs_tablet,
          COALESCE(rs_wearable, 0) AS rs_wearable
        FROM vendedores
        WHERE ${clauses.join(' AND ')}
        ORDER BY fat_atual DESC, vendedor ASC
      `, values);
    } catch (error) {
      console.warn('⚠️ Home: KPIs atuais indisponíveis:', error);
      return [];
    } finally {
      if (db) await db.close().catch(() => undefined);
    }
  }

  async function homeLoadAnnualInsurance(params: {
    userId: string;
    startDate: string;
    endDate: string;
    cnpj?: string | null;
  }): Promise<Map<string, HomeInsuranceAggregate>> {
    const result = new Map<string, HomeInsuranceAggregate>();
    if (!fs.existsSync(ANUAL_DB_PATH)) return result;

    const salesFilter = await getSalesFilter(params.userId, 'vendas');
    const cnpj = String(params.cnpj || '').replace(/\D/g, '');
    const storeSql = cnpj
      ? ` AND cnpj_empresa = '${annualSqlText(cnpj)}' `
      : '';

    const startYear = Number(params.startDate.slice(0, 4));
    const startMonth = Number(params.startDate.slice(5, 7));
    const endYear = Number(params.endDate.slice(0, 4));
    const endMonth = Number(params.endDate.slice(5, 7));
    const startYm = startYear * 100 + startMonth;
    const endYm = endYear * 100 + endMonth;
    const startDay = Number(params.startDate.slice(8, 10));
    const endDay = Number(params.endDate.slice(8, 10));
    const endMonthLastDay = new Date(endYear, endMonth, 0).getDate();
    const isWholeMonthRange =
      startDay === 1 && endDay === endMonthLastDay;

    let db: any;

    try {
      db = await open({
        filename: ANUAL_DB_PATH,
        driver: sqlite3.Database,
      });

      const getColumns = async (tableName: string): Promise<Set<string>> => {
        const info = await db.all(`PRAGMA table_info(${tableName})`);
        return new Set(
          (info || []).map((row: any) =>
            String(row?.name || '').trim().toLowerCase()
          )
        );
      };

      const numberExpr = (
        columns: Set<string>,
        candidates: string[]
      ): string => {
        const available = candidates.filter((column) =>
          columns.has(column.toLowerCase())
        );

        return available.length
          ? `COALESCE(${available.join(', ')}, 0)`
          : '0';
      };

      const textExpr = (
        columns: Set<string>,
        candidates: string[],
        fallback = ''
      ): string => {
        const available = candidates.filter((column) =>
          columns.has(column.toLowerCase())
        );

        if (!available.length) {
          return `'${annualSqlText(fallback)}'`;
        }

        return `COALESCE(${available
          .map((column) => `NULLIF(${column}, '')`)
          .join(', ')}, '${annualSqlText(fallback)}')`;
      };

      const buildPeriodFilter = (columns: Set<string>) => {
      // Para mês completo, ano + mês é a fonte mais segura.
      // Evita depender do formato em que data_emissao foi gravada
      // nos dados históricos.
      if (isWholeMonthRange && columns.has('ano') && columns.has('mes')) {
        return {
          sql: ' AND ((ano * 100) + mes) BETWEEN ? AND ? ',
          params: [startYm, endYm] as any[],
        };
      }

    // Para períodos personalizados dentro do mês,
    // precisamos trabalhar com a data exata.
    if (columns.has('data_emissao')) {
      const rawDate = `TRIM(COALESCE(data_emissao, ''))`;

      const normalizedDate = `
        CASE
          WHEN substr(${rawDate}, 3, 1) = '/'
            AND substr(${rawDate}, 6, 1) = '/'
            THEN substr(${rawDate}, 7, 4)
              || '-' || substr(${rawDate}, 4, 2)
              || '-' || substr(${rawDate}, 1, 2)
          ELSE substr(${rawDate}, 1, 10)
        END
      `;

      return {
          sql: ` AND (${normalizedDate}) >= ? AND (${normalizedDate}) <= ? `,
          params: [params.startDate, params.endDate] as any[],
        };
      }

      // Fallback caso a tabela não tenha data_emissao.
      if (columns.has('ano') && columns.has('mes')) {
        return {
          sql: ' AND ((ano * 100) + mes) BETWEEN ? AND ? ',
          params: [startYm, endYm] as any[],
        };
      }

      return {
        sql: '',
        params: [] as any[],
      };
    };

      const mergeRows = (rows: any[]): boolean => {
        let useful = false;

        for (const row of rows || []) {
          const valor = homeToNumber(row.valor);
          const qtd = homeToNumber(row.qtd);

          if (valor !== 0 || qtd !== 0) useful = true;

          const key =
            String(row.cnpj_empresa || '').replace(/\D/g, '') ||
            normStore(row.loja || '');

          if (!key) continue;

          const current = result.get(key) || { valor: 0, qtd: 0 };
          current.valor += valor;
          current.qtd += qtd;
          result.set(key, current);
        }

        return useful;
      };

      // 1) Fonte oficial de seguros anuais, quando estiver populada.
      if (await annualTableExists(db, 'seguros_anuais')) {
        const columns = await getColumns('seguros_anuais');

        if (columns.has('cnpj_empresa')) {
          const valorExpr = numberExpr(columns, [
            'premio',
            'seguros_total',
            'seguro_total',
            'valor',
            'total_real',
            'total_liquido',
          ]);

          const qtdExpr = numberExpr(columns, [
            'qtd',
            'seguros_qtd',
            'seguro_qtd',
            'qtd_real',
            'quantidade',
          ]);

          const lojaExpr = textExpr(columns, ['loja']);

          const periodFilter = buildPeriodFilter(columns);

          const rows = await db.all(
            `
              SELECT
                COALESCE(cnpj_empresa, '') AS cnpj_empresa,
                ${lojaExpr} AS loja,
                SUM(${valorExpr}) AS valor,
                SUM(${qtdExpr}) AS qtd
              FROM seguros_anuais
              WHERE ${salesFilter}
                ${storeSql}
                ${periodFilter.sql}
              GROUP BY
                COALESCE(cnpj_empresa, ''),
                ${lojaExpr}
            `,
            periodFilter.params
          );

          if (mergeRows(rows)) {
            console.log('✅ Home seguros históricos: fonte seguros_anuais');
            return result;
          }
          result.clear();
        }
      }

      // 2) Agregado mensal, caso o banco anual já possua esse snapshot.
      if (await annualTableExists(db, 'agg_lojas_mensal')) {
        const columns = await getColumns('agg_lojas_mensal');

        if (
          columns.has('cnpj_empresa') &&
          columns.has('ano') &&
          columns.has('mes')
        ) {
          const valorExpr = numberExpr(columns, [
            'seguros_total',
            'seguro_total',
          ]);

          const qtdExpr = numberExpr(columns, [
            'seguros_qtd',
            'seguro_qtd',
          ]);

          const lojaExpr = textExpr(columns, ['loja']);

          const rows = await db.all(
            `
              SELECT
                COALESCE(cnpj_empresa, '') AS cnpj_empresa,
                ${lojaExpr} AS loja,
                SUM(${valorExpr}) AS valor,
                SUM(${qtdExpr}) AS qtd
              FROM agg_lojas_mensal
              WHERE ${salesFilter}
                ${storeSql}
                AND ((ano * 100) + mes) BETWEEN ? AND ?
              GROUP BY
                COALESCE(cnpj_empresa, ''),
                ${lojaExpr}
            `,
            [startYm, endYm]
          );

          if (mergeRows(rows)) {
            console.log('✅ Home seguros históricos: fonte agg_lojas_mensal');
            return result;
          }
          result.clear();
        }
      }

      // 3) Fallback: identifica as linhas de seguro dentro da base anual bruta.
      if (await annualTableExists(db, 'vendas_anuais_raw')) {
        const columns = await getColumns('vendas_anuais_raw');

        if (columns.has('cnpj_empresa')) {
          const valorExpr = numberExpr(columns, [
            'total_real',
            'total_liquido',
            'premio',
            'valor_total',
            'total',
          ]);

          const qtdExpr = numberExpr(columns, [
            'qtd_real',
            'quantidade',
            'qtd',
          ]);

          const lojaExpr = textExpr(columns, ['loja']);

          const insuranceFields = [
            'categoria_real',
            'categoria',
            'familia',
            'descricao',
            'referencia',
          ].filter((field) => columns.has(field));

          if (insuranceFields.length) {
            const insuranceSql = insuranceFields
              .flatMap((field) => [
                `UPPER(COALESCE(${field}, '')) LIKE '%SEGURO%'`,
                `UPPER(COALESCE(${field}, '')) LIKE '%PROTECAO%'`,
                `UPPER(COALESCE(${field}, '')) LIKE '%PROTEÇÃO%'`,
                `UPPER(COALESCE(${field}, '')) LIKE '%GARANTIA%'`,
              ])
              .join(' OR ');

            let periodSql = '';
            const periodFilter = buildPeriodFilter(columns);

            const cancelClause = columns.has('cancelado')
              ? `
                  AND (
                    cancelado IS NULL
                    OR UPPER(TRIM(CAST(cancelado AS TEXT))) NOT IN (
                      'S', 'SIM', 'TRUE', '1', 'CANCELADO', 'CANCELADA'
                    )
                  )
                `
              : '';

            const rows = await db.all(
              `
                SELECT
                  COALESCE(cnpj_empresa, '') AS cnpj_empresa,
                  ${lojaExpr} AS loja,
                  SUM(${valorExpr}) AS valor,
                  SUM(${qtdExpr}) AS qtd
                FROM vendas_anuais_raw
                WHERE ${salesFilter}
                  ${storeSql}
                  ${periodFilter.sql}
                  ${cancelClause}
                  AND (${insuranceSql})
                GROUP BY
                  COALESCE(cnpj_empresa, ''),
                  ${lojaExpr}
              `,
              periodFilter.params
            );

            if (mergeRows(rows)) {
              console.log('✅ Home seguros históricos: fonte vendas_anuais_raw');
            }
          }
        }
      }

      return result;
    } catch (error) {
      console.warn('⚠️ Home: seguros anuais indisponíveis:', error);
      return result;
    } finally {
      if (db) await db.close().catch(() => undefined);
    }
  }


  function homeWeightedMetric(rows: any[], field: string): number {
    let weighted = 0;
    let weight = 0;
    let simple = 0;
    let valid = 0;

    for (const row of rows) {
      const rawValue = homeToNumber(row[field]);
      const qtd = Math.max(0, homeToNumber(row.qtd));
      simple += rawValue;
      valid += 1;
      if (qtd > 0) {
        weighted += rawValue * qtd;
        weight += qtd;
      }
    }

    const ratio = weight > 0 ? weighted / weight : valid > 0 ? simple / valid : 0;
    return Math.abs(ratio) <= 5 ? ratio * 100 : ratio;
  }

  function homeBuildHistoricalSellers(rows: any[]) {
    const sellers = new Map<string, any>();

    for (const row of rows) {
      const vendedor = normStore(row.nome_vendedor || 'VENDEDOR NÃO INFORMADO');
      if (!vendedor) continue;

      const current = sellers.get(vendedor) || {
        vendedor,
        faturamento: 0,
        qtd: 0,
        conversao: homeEmptyConversionCounts(),
      };

      current.faturamento += homeToNumber(row.total_liquido);
      current.qtd += Math.max(0, homeToNumber(row.quantidade));
      homeAddConversionSale(current.conversao, row);
      sellers.set(vendedor, current);
    }

    return Array.from(sellers.values())
      .map((seller: any) => ({
        vendedor: seller.vendedor,
        faturamento: seller.faturamento,
        qtd: seller.qtd,
        pct_acessorios: seller.conversao.aparelhos > 0
          ? homeConversionPercent(seller.conversao.acessorios, seller.conversao.aparelhos) / 100
          : 0,
        conv_peliculas: seller.conversao.aparelhos > 0
          ? homeConversionPercent(seller.conversao.peliculas, seller.conversao.aparelhos) / 100
          : 0,
        pct_seguro: 0,
        seguros: 0,
      }))
      .sort((a, b) => b.faturamento - a.faturamento);
  }

  async function homeBuildSnapshot(params: {
    userId: string;
    period: HomeResolvedPeriod;
    cnpj?: string | null;
    store?: string | null;
  }) {
    const { userId, period } = params;
    const cnpj = String(params.cnpj || '').replace(/\D/g, '');

    const previousPeriod = homePreviousComparablePeriod(period);
const todayIso = getBrazilTodayIso();

// PERFORMANCE - Reaproveitamento de consultas simultâneas
const reads = new Map<
  string,
  ReturnType<typeof homeLoadSalesRows>
>();

const sales = (startDate: string, endDate: string) => {
  const key = `${startDate}|${endDate}`;

  let pending = reads.get(key);

  if (!pending) {
    pending = homeLoadSalesRows({
      userId,
      startDate,
      endDate,
      cnpj,
    });

    reads.set(key, pending);
  }

  return pending;
};

  // PERFORMANCE - Processamento paralelo
  const [
    selectedLoad,
    previousFullMonthLoad,
    monthToEndLoad,
    todayLoad,
    kpiRows,
    annualInsurance,
  ] = await Promise.all([
    sales(period.startDate, period.endDate),

    sales(
      previousPeriod.fullMonthStart,
      previousPeriod.fullMonthEnd
    ),

    sales(period.monthStart, period.endDate),

    sales(todayIso, todayIso),

    period.isCurrentMonth
      ? homeLoadCurrentKpiRows({
          userId,
          cnpj,
          store: params.store ?? null,
        })
      : Promise.resolve([]),

    homeLoadAnnualInsurance({
      userId,
      startDate: period.startDate,
      endDate: period.endDate,
      cnpj,
    }),
  ]);

    

    const salesRows = selectedLoad.rows;

    const previousRows = previousFullMonthLoad.rows.filter(
      (row: any) => {
        const date = String(
          row.data_emissao || ''
        ).slice(0, 10);

        return (
          date >= previousPeriod.startDate &&
          date <= previousPeriod.endDate
        );
      }
    );

    const previousFullMonthAvailable =
      homeHistoricalPeriodCovered(
        previousFullMonthLoad.rows,
        previousPeriod.fullMonthStart,
        previousPeriod.fullMonthEnd
      );

    const previousPeriodAvailable =
      homeHistoricalPeriodCovered(
        previousRows,
        previousPeriod.startDate,
        previousPeriod.endDate
      );

    const faturamentoMes = salesRows.reduce(
      (sum: number, row: any) => sum + homeToNumber(row.total_liquido),
      0
    );

    const vendasDia = todayLoad.rows.reduce(
      (sum: number, row: any) => sum + homeToNumber(row.total_liquido),
      0
    );

    const pecasMes = salesRows.reduce(
      (sum: number, row: any) => sum + Math.max(0, homeToNumber(row.quantidade)),
      0
    );

    const faturamentoAnterior = previousRows.reduce(
      (sum: number, row: any) => sum + homeToNumber(row.total_liquido),
      0
    );

    const crescimento =
      previousPeriodAvailable && faturamentoAnterior > 0
        ? (
            (faturamentoMes - faturamentoAnterior) /
            faturamentoAnterior
          ) * 100
        : null;

    const faturamentoAnteriorMesCompleto =
      previousFullMonthLoad.rows.reduce(
        (sum: number, row: any) =>
          sum + homeToNumber(row.total_liquido),
        0
      );

    const diasBase = Math.max(1, period.daysSelected);
    const tendenciaMes = period.isHistorical && period.isFullMonth
      ? faturamentoMes
      : faturamentoMes > 0
        ? (faturamentoMes / diasBase) * period.daysInMonth
        : 0;

    const crescimentoTendencia =
          previousFullMonthAvailable &&
          faturamentoAnteriorMesCompleto > 0
            ? (
                (tendenciaMes - faturamentoAnteriorMesCompleto) /
                faturamentoAnteriorMesCompleto
              ) * 100
            : null;

    const monthActualThroughEnd = monthToEndLoad.rows.reduce(
      (sum: number, row: any) => sum + homeToNumber(row.total_liquido),
      0
    );

    const projectionDate = new Date(`${period.endDate}T12:00:00`);
    const yearProjection = await getExecutiveYearProjection({
      userId,
      currentMonthActual: monthActualThroughEnd,
      cnpj: cnpj || null,
      now: projectionDate,
    });

    const conversionNetwork = homeEmptyConversionCounts();
    for (const row of salesRows) homeAddConversionSale(conversionNetwork, row);

    const conversaoAcessoriosRede = conversionNetwork.aparelhos > 0
      ? homeConversionPercent(conversionNetwork.acessorios, conversionNetwork.aparelhos)
      : homeWeightedMetric(kpiRows, 'pct_acessorios');

    const conversaoPeliculasRede = conversionNetwork.aparelhos > 0
      ? homeConversionPercent(conversionNetwork.peliculas, conversionNetwork.aparelhos)
      : homeWeightedMetric(kpiRows, 'conv_peliculas');

    const kpiInsuranceValue = kpiRows.reduce(
      (sum: number, row: any) => sum + homeToNumber(row.seguros),
      0
    );

    const kpiInsuranceQty = kpiRows.reduce(
      (sum: number, row: any) =>
        sum + Math.max(0, homeToNumber(row.qtd_seguros)),
      0
    );

    const annualInsuranceTotal = Array.from(
      annualInsurance.values()
    ).reduce(
      (sum, item) => ({
        valor: sum.valor + item.valor,
        qtd: sum.qtd + item.qtd,
      }),
      {
        valor: 0,
        qtd: 0,
      }
    );

    const smartphonesRede = salesRows.reduce(
      (sum: number, row: any) =>
        sum +
        (
          homeIsInsuranceEligibleCategory(row.familia)
            ? Math.max(
                0,
                homeToNumber(row.quantidade)
              )
            : 0
        ),
      0
    );

    // Percentual que já vem do KPI atual.
    const kpiSeguroPctRede = homeWeightedMetric(
      kpiRows,
      'pct_seguro'
    );

    // Quantidade de seguros:
    //
    // 1. Prioridade: quantidade real encontrada na base anual/raw.
    // 2. Depois: qtd_seguros recebida no KPI.
    // 3. Último fallback: reconstrói pela conversão já existente.
    const segurosQtdRede =
      annualInsuranceTotal.qtd > 0
        ? annualInsuranceTotal.qtd
        : kpiInsuranceQty > 0
          ? kpiInsuranceQty
          : smartphonesRede > 0 &&
              kpiSeguroPctRede > 0
            ? Math.round(
                (
                  smartphonesRede *
                  kpiSeguroPctRede
                ) / 100
              )
            : 0;

    // Para valor de seguro, o KPI atual continua sendo a prioridade
    // porque é a fonte que já está alimentando corretamente o card.
    const segurosValorRede =
      period.isCurrentMonth &&
      kpiInsuranceValue > 0
        ? kpiInsuranceValue
        : annualInsuranceTotal.valor;

    // Conversão da rede.
    const conversaoSeguroRede =
      smartphonesRede > 0 &&
      segurosQtdRede > 0
        ? homeConversionPercent(
            segurosQtdRede,
            smartphonesRede
          )
        : period.isCurrentMonth
          ? kpiSeguroPctRede
          : 0;

    const daily = new Map<string, { date: string; faturamento: number; quantidade: number }>();
    const categoryMap = new Map<string, { categoria: string; faturamento: number; quantidade: number }>();
    const regionMap = new Map<string, { regiao: string; faturamento: number; quantidade: number }>();
    const storesMap = new Map<string, any>();

    for (const row of salesRows) {
      const date = String(row.data_emissao || '').slice(0, 10);
      if (date) {
        const current = daily.get(date) || { date, faturamento: 0, quantidade: 0 };
        current.faturamento += homeToNumber(row.total_liquido);
        current.quantidade += Math.max(0, homeToNumber(row.quantidade));
        daily.set(date, current);
      }

      const category = homeNormalizeCategory(row.familia) || 'OUTROS';
      if (!category.includes('SEGURO') && !category.includes('PROTECAO') && !category.includes('GARANTIA')) {
        const categoryCurrent = categoryMap.get(category) || { categoria: category, faturamento: 0, quantidade: 0 };
        categoryCurrent.faturamento += homeToNumber(row.total_liquido);
        categoryCurrent.quantidade += Math.max(0, homeToNumber(row.quantidade));
        categoryMap.set(category, categoryCurrent);
      }

      const loja = homeStoreNameFromRow(row);
      const region = annualRegionFromStore(loja, row.regiao || '');
      const regionCurrent = regionMap.get(region) || { regiao: region, faturamento: 0, quantidade: 0 };
      regionCurrent.faturamento += homeToNumber(row.total_liquido);
      regionCurrent.quantidade += Math.max(0, homeToNumber(row.quantidade));
      regionMap.set(region, regionCurrent);

      const store = storesMap.get(loja) || {
        loja,
        cnpj: String(row.cnpj_empresa || '').replace(/\D/g, '') || getCnpjByName(loja) || '',
        regiao: region,
        faturamento: 0,
        quantidade: 0,
        conversao: homeEmptyConversionCounts(),
        conversaoAcessorios: 0,
        conversaoPeliculas: 0,
        seguroPct: 0,
        seguros: 0,
        qtdSeguros: 0,
        qtdAparelhosSeguro: 0,
        vendedores: 0,
      };

      store.faturamento += homeToNumber(row.total_liquido);
      store.quantidade += Math.max(0, homeToNumber(row.quantidade));
      homeAddConversionSale(store.conversao, row);
      storesMap.set(loja, store);
    }

    const kpiByStore = new Map<string, any[]>();
    for (const row of kpiRows) {
      const rawStore = normStore(row.loja || '');
      const cnpjKpi = String(row.cnpj_empresa || '').replace(/\D/g, '');
      const loja = cnpjKpi && LOJAS_MAP_GLOBAL[cnpjKpi]
        ? LOJAS_MAP_GLOBAL[cnpjKpi]
        : rawStore || 'LOJA NÃO IDENTIFICADA';
      const items = kpiByStore.get(loja) || [];
      items.push(row);
      kpiByStore.set(loja, items);

      if (!storesMap.has(loja)) {
        storesMap.set(loja, {
          loja,
          cnpj: cnpjKpi || getCnpjByName(loja) || '',
          regiao: annualRegionFromStore(loja),
          faturamento: items.reduce((sum: number, item: any) => sum + homeToNumber(item.fat_atual), 0),
          quantidade: items.reduce((sum: number, item: any) => sum + Math.max(0, homeToNumber(item.qtd)), 0),
          conversao: homeEmptyConversionCounts(),
          conversaoAcessorios: 0,
          conversaoPeliculas: 0,
          seguroPct: 0,
          seguros: 0,
          qtdSeguros: 0,
          qtdAparelhosSeguro: 0,
          vendedores: 0,
        });
      }
    }

    for (const [loja, store] of storesMap.entries()) {
      const rows = kpiByStore.get(loja) || [];

      store.conversaoAcessorios = store.conversao.aparelhos > 0
        ? homeConversionPercent(store.conversao.acessorios, store.conversao.aparelhos)
        : homeWeightedMetric(rows, 'pct_acessorios');

      store.conversaoPeliculas = store.conversao.aparelhos > 0
        ? homeConversionPercent(store.conversao.peliculas, store.conversao.aparelhos)
        : homeWeightedMetric(rows, 'conv_peliculas');

        if (period.isCurrentMonth) {
          const key =
            String(store.cnpj || '')
              .replace(/\D/g, '') ||
            normStore(loja);

          const insurance =
            annualInsurance.get(key) || {
              valor: 0,
              qtd: 0,
            };

          // Valor de seguros que já vem corretamente
          // da tabela vendedores.
          const seguroValorKpi = rows.reduce(
            (sum: number, item: any) =>
              sum + homeToNumber(item.seguros),
            0
          );

          // Caso o sincronizador já esteja enviando
          // quantidade de seguros, utilizamos também.
          const seguroQtdKpi = rows.reduce(
            (sum: number, item: any) =>
              sum +
              Math.max(
                0,
                homeToNumber(item.qtd_seguros)
              ),
            0
          );

          // Conversão de seguro que atualmente
          // já está aparecendo corretamente na Home.
          const seguroPctKpi = homeWeightedMetric(
            rows,
            'pct_seguro'
          );

          // =====================================================
          // QUANTIDADE DE APARELHOS
          // =====================================================
          // Busca diretamente nas vendas da loja.
          // homeIsInsuranceEligibleCategory agora considera
          // somente smartphones.
          const qtdSmartphones = salesRows
            .filter(
              (row: any) =>
                homeStoreNameFromRow(row) === loja &&
                homeIsInsuranceEligibleCategory(
                  row.familia
                )
            )
            .reduce(
              (sum: number, row: any) =>
                sum +
                Math.max(
                  0,
                  homeToNumber(row.quantidade)
                ),
              0
            );

          // =====================================================
          // QUANTIDADE DE SEGUROS
          // =====================================================
          //
          // Prioridade:
          //
          // 1) quantidade real encontrada na base anual/raw
          // 2) quantidade recebida no KPI
          // 3) reconstrução pela conversão existente
          //
          const qtdSeguros =
            insurance.qtd > 0
              ? insurance.qtd
              : seguroQtdKpi > 0
                ? seguroQtdKpi
                : qtdSmartphones > 0 &&
                    seguroPctKpi > 0
                  ? Math.round(
                      (
                        qtdSmartphones *
                        seguroPctKpi
                      ) / 100
                    )
                  : 0;

          // O faturamento de seguro já estava correto.
          // Mantemos o KPI como primeira fonte.
          store.seguros =
            seguroValorKpi > 0
              ? seguroValorKpi
              : insurance.valor;

          // Estes são exatamente os dois campos
          // utilizados pelo novo Ranking de Seguros.
          store.qtdSeguros = qtdSeguros;
          store.qtdAparelhosSeguro =
            qtdSmartphones;

          // Se conseguimos as quantidades, calculamos
          // novamente a conversão real.
          // Caso contrário, mantemos o percentual
          // que já vem do KPI.
          store.seguroPct =
            qtdSmartphones > 0 &&
            qtdSeguros > 0
              ? homeConversionPercent(
                  qtdSeguros,
                  qtdSmartphones
                )
              : seguroPctKpi;

          store.vendedores = rows.length;

        } else {
        const key = String(store.cnpj || '').replace(/\D/g, '') || normStore(loja);
        const insurance = annualInsurance.get(key) || { valor: 0, qtd: 0 };
        const eligible = salesRows
          .filter((row: any) => homeStoreNameFromRow(row) === loja && homeIsInsuranceEligibleCategory(row.familia))
          .reduce((sum: number, row: any) => sum + Math.max(0, homeToNumber(row.quantidade)), 0);
        store.seguros = insurance.valor;
        store.qtdSeguros = insurance.qtd;
        store.qtdAparelhosSeguro = eligible;

        store.seguroPct =
          eligible > 0
            ? homeConversionPercent(insurance.qtd, eligible)
            : 0;
        store.vendedores = new Set(
          salesRows
            .filter((row: any) => homeStoreNameFromRow(row) === loja)
            .map((row: any) => normStore(row.nome_vendedor || ''))
            .filter(Boolean)
        ).size;
      }

      delete store.conversao;
      storesMap.set(loja, store);
    }

    const stores = Array.from(storesMap.values())
      .filter((item: any) => item.loja && item.loja !== 'LOJA NÃO IDENTIFICADA')
      .sort((a: any, b: any) => b.faturamento - a.faturamento);

    const categorias = Array.from(categoryMap.values())
      .sort((a, b) => b.faturamento - a.faturamento)
      .slice(0, 6)
      .map((item) => ({
        ...item,
        participacao: faturamentoMes > 0 ? (item.faturamento / faturamentoMes) * 100 : 0,
      }));

    const regioes = Array.from(regionMap.values())
      .sort((a, b) => b.faturamento - a.faturamento)
      .slice(0, 6)
      .map((item) => ({
        ...item,
        participacao: faturamentoMes > 0 ? (item.faturamento / faturamentoMes) * 100 : 0,
      }));

    return {
      salesRows,
      kpiRows,
      source: selectedLoad.source,
      period,
      kpis: {
        faturamentoMes,
        vendasDia,
        faturamentoAnterior,
        faturamentoAnteriorMesCompleto,
        referenciaAnoAnterior: previousPeriod.fullMonthStart.slice(0, 7),
        crescimento,
        tendenciaMes,
        tendenciaAno: yearProjection.tendenciaAno,
        realizadoAno: yearProjection.realizadoAno,
        crescimentoTendencia,
        pecasMes,
        ticketMedio: pecasMes > 0 ? faturamentoMes / pecasMes : 0,
        conversaoAcessorios: conversaoAcessoriosRede,
        conversaoPeliculas: conversaoPeliculasRede,
        seguroPct: conversaoSeguroRede,
        seguros: segurosValorRede,
        lojasAtivas: stores.length,
      },
      trend: Array.from(daily.values()).sort((a, b) => a.date.localeCompare(b.date)),
      stores,
      operations: {
        mediaDiaria: period.daysSelected > 0 ? faturamentoMes / period.daysSelected : 0,
        quantidade: pecasMes,
        lojasAtivas: stores.length,
        vendedoresAtivos: period.isCurrentMonth
          ? new Set(kpiRows.map((row: any) => normStore(row.vendedor || '')).filter(Boolean)).size
          : new Set(salesRows.map((row: any) => normStore(row.nome_vendedor || '')).filter(Boolean)).size,
        topLoja: stores[0] ? { loja: stores[0].loja, faturamento: stores[0].faturamento } : null,
        categorias,
        regioes,
        source: selectedLoad.source,
        insuranceScope: period.isCurrentMonth && !period.isFullMonth ? 'month_to_date' : 'selected_period',
      },
    };
  }

  // ============================================================
// PERFORMANCE - CACHE POR USUÁRIO E PERMISSÕES
// ============================================================

function performanceScopeKey(
  req: Request,
  user: any
): string | null {

  const token = String(req.header('authorization') || '')
    .replace(/^Bearer\s+/i, '')
    .trim();

  if (
    !token ||
    !user ||
    verifyMetasToken(token, user.password) !== String(user.id)
  ) {
    return null;
  }

  return JSON.stringify([
    user.id,
    user.role,
    user.isAdmin,
    user.operation,
    user.status,
    getAllowedStoreNamesFromUser(user).sort(),
    userHasNetworkScope(user),
    getBrazilTodayIso(),
  ]);
}

// ============================================================
// PERFORMANCE - CACHE DO COMPARATIVO ANUAL
// ============================================================

async function cachedAnnualStoreCompare(
  req: Request,
  params: {
    userId: string;
    yearA: number;
    yearB: number;
    month: number;
  }
) {

  const token = String(req.header('authorization') || '')
    .replace(/^Bearer\s+/i, '')
    .trim();

  const user = token && params.userId
    ? await prisma.user.findUnique({
        where: { id: params.userId }
      })
    : null;

  const scope = performanceScopeKey(req, user);

  const key = scope
    ? JSON.stringify([
        'annual-store',
        scope,
        params.yearA,
        params.yearB,
        params.month,
      ])
    : null;

  return samsungReadCache.load(
    key,
    () => buildAnnualStoreCompareRows(params)
  );
}


app.get('/api/home/vendas-mes', async (req, res) => {
  try {
    const token = String(req.header('authorization') || '').replace(/^Bearer\s+/i, '');
    const userId = readMetasToken(token);
    const user = userId ? await prisma.user.findUnique({ where: { id: userId } }) : null;
    const scopeKey = user && performanceScopeKey(req, user);

    if (!userId || !scopeKey || String(user?.status).toLowerCase() !== 'active') {
      return res.status(401).json({ error: 'Sessão inválida. Entre novamente.' });
    }

    if (!userHasNetworkScope(user) && !getAllowedStoreNamesFromUser(user).length) {
      return res.status(403).json({ error: 'Usuário sem loja vinculada.' });
    }

    const year = Number(req.query.year);
    const month = Number(req.query.month);

    if (
      !Number.isInteger(year) || year < 2020 || year > 2100 ||
      !Number.isInteger(month) || month < 1 || month > 12
    ) {
      return res.status(400).json({ error: 'Ano ou mês inválido.' });
    }

    const yyyyMm = `${year}-${String(month).padStart(2, '0')}`;
    const from = `${yyyyMm}-01`;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const until = `${yyyyMm}-${String(lastDay).padStart(2, '0')}`;
    const today = getBrazilTodayIso();

    const result = await samsungReadCache.load(
      JSON.stringify(['vendas-mes', scopeKey, year, month]),
      async () => {
        if (from > today) return [];

        const { rows } = await homeLoadSalesRows({
          userId,
          startDate: from,
          endDate: until < today ? until : today,
        });

        const totals = new Map<
          string,
          { date: string; store: string; revenue: number }
        >();

        for (const row of rows) {
          const date = String(row.data_emissao).slice(0, 10);

          if (date < from || date > until) continue;

          const store = homeStoreNameFromRow(row);
          const key = date + '|' + store;

          const total = totals.get(key) || {
            date,
            store,
            revenue: 0
          };

          total.revenue += homeToNumber(row.total_liquido);
          totals.set(key, total);
        }

        return Array.from(totals.values());
      }
    );

    res.setHeader('Cache-Control', 'private, no-store');
    return res.json(result);
  } catch (error) {
    console.error('Erro ao consultar vendas por mês:', error);
    return res.status(500).json({
      error: 'Falha ao consultar vendas do mês.'
    });
  }
});


  app.get('/api/home/resumo', async (req, res) => {
  try {

    const userId = String(req.query.userId || '').trim();

    if (
      !userId ||
      userId === 'undefined' ||
      userId === 'null'
    ) {
      return res.status(401).json({
        success: false,
        error: 'Usuário não informado.'
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId }
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Usuário não encontrado.'
      });
    }

    const hasNetworkScope = userHasNetworkScope(user);

    const isClarkDirector = [
      'CEO',
      'DIRETOR',
      'DIRETORIA'
    ].includes(normStore(user.role));

    const allowedStores = getAllowedStoreNamesFromUser(user);

    if (!hasNetworkScope && allowedStores.length === 0) {
      return res.status(403).json({
        success: false,
        error: 'Usuário sem loja vinculada.'
      });
    }

    const period = homeResolvePeriod(
      req.query.startDate,
      req.query.endDate
    );

    // PERFORMANCE - Chave individual de cache
    const scopeKey = performanceScopeKey(req, user);

    const cacheKey = scopeKey
      ? JSON.stringify([
          'home',
          scopeKey,
          period.startDate,
          period.endDate,
        ])
      : null;

    res.setHeader('Cache-Control', 'private, no-store');

    const started = Date.now();

    const result = await samsungReadCache.load(
      cacheKey,
      async () => {

        const snapshot = await homeBuildSnapshot({
          userId,
          period
        });

        const visibleStores = snapshot.stores;

        let salesUpdatedAt: string | null = null;
        if (fs.existsSync(GLOBAL_DB_PATH)) {
          const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
          try {
            const installed = await db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='telefluxo_sync_vendas'");
            if (installed) {
              const row = await db.get<{ atualizado_em: string }>("SELECT atualizado_em FROM telefluxo_sync_vendas WHERE id=1");
              salesUpdatedAt = row?.atualizado_em ?? null;
            }
          } finally {
            await db.close();
          }
        }

        return {
          success: true,
          salesUpdatedAt,
          generatedAt: new Date().toISOString(),

          scope: {
            type: hasNetworkScope ? 'network' : 'store',

            label: hasNetworkScope
              ? 'Visão consolidada da rede'
              : allowedStores.length > 1
                ? 'Visão consolidada das lojas permitidas'
                : 'Dados restritos à sua unidade',

            stores: hasNetworkScope
              ? snapshot.stores.map((item: any) => item.loja)
              : allowedStores,

            canCompareStores:
              hasNetworkScope || allowedStores.length > 1,

            canUseClark: isClarkDirector,
          },

          period: snapshot.period,

          kpis: {
            ...snapshot.kpis,
            llojasAtivas: visibleStores.length,
          },

          trend: snapshot.trend,

          stores: visibleStores,

          operations: snapshot.operations,

          radar: [],

          clarkBriefing: null,
        };
      }
    );

    // PERFORMANCE - Medição do tempo de processamento
    res.setHeader(
      'Server-Timing',
      `home;dur=${Date.now() - started}`
    );

    return res.json(result);

  } catch (error: any) {

    console.error('❌ Erro /api/home/resumo:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao montar resumo da home.',
    });
  }
});

// =======================================================
// 🔎 BUSCA GLOBAL + DRILL-DOWN DE LOJA + RELATÓRIO EXECUTIVO
// =======================================================
function executiveNormalizeStoreName(value: any): string {
  const normalized = normStore(value);
  return CORRECAO_NOMES_SERVER[normalized]
    ? normStore(CORRECAO_NOMES_SERVER[normalized])
    : normalized;
}

function executiveEscapeHtml(value: any): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function executiveMoney(value: any): string {
  return Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    maximumFractionDigits: 0,
  });
}

function executivePct(value: any): string {
  return `${Number(value || 0).toFixed(1).replace('.', ',')}%`;
}

app.get('/api/home/store-detail', async (req, res) => {
    try {
      const userId = String(req.query.userId || '').trim();
      const requestedStore = executiveNormalizeStoreName(req.query.store);

      if (!userId || !requestedStore) {
        return res.status(400).json({
          success: false,
          error: 'Usuário e loja são obrigatórios.',
        });
      }

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        return res.status(401).json({ success: false, error: 'Usuário não encontrado.' });
      }

      const hasNetworkScope = userHasNetworkScope(user);
      const allowedStores = getAllowedStoreNamesFromUser(user).map(executiveNormalizeStoreName);

      if (!hasNetworkScope && !allowedStores.includes(requestedStore)) {
        return res.status(403).json({
          success: false,
          error: 'Você não possui acesso a esta loja.',
        });
      }

      const cnpj = getCnpjByName(requestedStore);
      if (!cnpj) {
        return res.status(404).json({
          success: false,
          error: 'Loja não encontrada no mapa oficial.',
        });
      }

      const period = homeResolvePeriod(req.query.startDate, req.query.endDate);
      const snapshot = await homeBuildSnapshot({
        userId,
        period,
        cnpj,
        store: requestedStore,
      });

      const sellers = period.isCurrentMonth
        ? snapshot.kpiRows.map((row: any) => ({
            vendedor: row.vendedor,
            faturamento: homeToNumber(row.fat_atual),
            pct_acessorios: homeWeightedMetric([row], 'pct_acessorios'),
            conv_peliculas: homeWeightedMetric([row], 'conv_peliculas'),
            pct_seguro: homeWeightedMetric([row], 'pct_seguro'),
            seguros: homeToNumber(row.seguros),
            qtd: homeToNumber(row.qtd),
          }))
        : homeBuildHistoricalSellers(snapshot.salesRows);

      return res.json({
        success: true,
        store: requestedStore,
        period: snapshot.period,
        kpis: {
          faturamento: snapshot.kpis.faturamentoMes,
          vendasDia: snapshot.kpis.vendasDia,
          faturamentoAnterior: snapshot.kpis.faturamentoAnterior,
          faturamentoAnteriorMesCompleto: snapshot.kpis.faturamentoAnteriorMesCompleto,
          referenciaAnoAnterior: snapshot.kpis.referenciaAnoAnterior,
          crescimento: snapshot.kpis.crescimento,
          tendenciaMes: snapshot.kpis.tendenciaMes,
          tendenciaAno: snapshot.kpis.tendenciaAno,
          realizadoAno: snapshot.kpis.realizadoAno,
          crescimentoTendencia: snapshot.kpis.crescimentoTendencia,
          quantidade: snapshot.kpis.pecasMes,
          ticketMedio: snapshot.kpis.ticketMedio,
          conversaoAcessorios: snapshot.kpis.conversaoAcessorios,
          conversaoPeliculas: snapshot.kpis.conversaoPeliculas,
          seguroPct: snapshot.kpis.seguroPct,
          seguros: snapshot.kpis.seguros,
          vendedores: sellers.length,
        },
        trend: snapshot.trend,
        operations: snapshot.operations,
        sellers: sellers.slice(0, 20),
      });
    } catch (error: any) {
      console.error('❌ Erro /api/home/store-detail:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Erro ao carregar detalhes da loja.',
      });
    }
  });

app.get('/api/global-search', async (req, res) => {
  let db: any;

  try {
    const userId = String(req.query.userId || '').trim();
    const query = String(req.query.q || '').trim();

    if (!userId) {
      return res.status(401).json({ success: false, error: 'Usuário não informado.' });
    }

    if (query.length < 2) {
      return res.json({ success: true, results: [] });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(401).json({ success: false, error: 'Usuário não encontrado.' });
    }

    const hasNetworkScope = userHasNetworkScope(user);
    const allowedStores = getAllowedStoreNamesFromUser(user).map(executiveNormalizeStoreName);
    const normalizedQuery = normStore(query);
    const results: any[] = [];

    const visibleStores = hasNetworkScope
      ? Array.from(new Set(Object.values(LOJAS_MAP_GLOBAL).map(executiveNormalizeStoreName)))
      : allowedStores;

    visibleStores
      .filter((store) => store.includes(normalizedQuery))
      .slice(0, 8)
      .forEach((store) => {
        results.push({
          id: `store:${store}`,
          kind: 'store',
          label: store,
          subtitle: hasNetworkScope ? 'Abrir detalhes da loja' : 'Sua unidade',
          store,
        });
      });

    if (!fs.existsSync(GLOBAL_DB_PATH)) {
      return res.json({ success: true, results });
    }

    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    const kpiFilter = await getSalesFilter(userId, 'kpi');
    const salesFilter = await getSalesFilter(userId, 'vendas');
    const like = `%${query.replace(/[%_]/g, '')}%`;

    try {
      const sellers = await db.all(
        `
          SELECT loja, vendedor, COALESCE(fat_atual, 0) AS faturamento
          FROM vendedores
          WHERE ${kpiFilter}
            AND UPPER(vendedor) LIKE UPPER(?)
          ORDER BY fat_atual DESC
          LIMIT 8
        `,
        [like]
      );

      for (const seller of sellers) {
        results.push({
          id: `seller:${seller.loja}:${seller.vendedor}`,
          kind: 'seller',
          label: seller.vendedor,
          subtitle: `${seller.loja} • ${executiveMoney(seller.faturamento)}`,
          store: seller.loja,
        });
      }
    } catch (error) {
      console.warn('⚠️ Busca global: vendedores indisponíveis:', error);
    }

    try {
      const products = await db.all(
        `
          SELECT
            descricao,
            SUM(COALESCE(quantidade, 0)) AS quantidade,
            SUM(COALESCE(total_liquido, 0)) AS faturamento
          FROM vendas
          WHERE ${salesFilter}
            AND UPPER(descricao) LIKE UPPER(?)
          GROUP BY descricao
          ORDER BY quantidade DESC, faturamento DESC
          LIMIT 8
        `,
        [like]
      );

      for (const product of products) {
        results.push({
          id: `product:${product.descricao}`,
          kind: 'product',
          label: product.descricao,
          subtitle: `${Number(product.quantidade || 0).toLocaleString('pt-BR')} un. • ${executiveMoney(product.faturamento)}`,
        });
      }
    } catch (error) {
      console.warn('⚠️ Busca global: produtos indisponíveis:', error);
    }

    return res.json({ success: true, results: results.slice(0, 20) });
  } catch (error: any) {
    console.error('❌ Erro /api/global-search:', error);
    return res.status(500).json({ success: false, error: error?.message || 'Erro na busca global.' });
  } finally {
    try { if (db) await db.close(); } catch {}
  }
});

    function executiveReportShiftMonth(monthKey: string, offset: number): string {
    const [yearRaw, monthRaw] = String(monthKey || '').split('-');
    const year = Number(yearRaw);
    const month = Number(monthRaw);

    if (!year || !month) return '';

    const date = new Date(year, month - 1 + offset, 15, 12, 0, 0);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  function executiveReportMonthLabel(monthKey: string): string {
    const [yearRaw, monthRaw] = String(monthKey || '').split('-');
    const year = Number(yearRaw);
    const month = Number(monthRaw);
    if (!year || !month) return monthKey;

    const label = new Intl.DateTimeFormat('pt-BR', {
      month: 'short',
      year: 'numeric',
      timeZone: 'America/Sao_Paulo',
    }).format(new Date(year, month - 1, 15, 12, 0, 0));

    return label.replace('.', '').replace(' de ', '/');
  }

  function executiveReportNormalizeDeviceModel(value: any): string {
    const normalized = String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/\bSAMSUNG\b/g, ' ')
      .replace(/\bSMARTPHONE\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const storageMatch = normalized.match(/^(.+?\b\d+\s*(?:GB|TB)\b)/i);
    return (storageMatch?.[1] || normalized)
      .replace(/\s+/g, ' ')
      .trim();
  }

  function executiveReportLooksLikeDevice(row: any): boolean {
    const family = annualNorm(
      row?.familia ||
      row?.categoria_real ||
      row?.categoria ||
      ''
    );

    const description = annualNorm(row?.descricao || '');

    if (
      family.includes('APARELHO') ||
      family.includes('SMARTPHONE') ||
      family === 'CELULAR' ||
      family.includes('TELEFONE')
    ) {
      return true;
    }

    if (
      family.includes('TABLET') ||
      family.includes('WEARABLE') ||
      family.includes('ACESSORIO') ||
      family.includes('PELICULA') ||
      family.includes('FONE')
    ) {
      return false;
    }

    return /\bGALAXY\s+(?:A\d|S\d|M\d|Z\s*FOLD|Z\s*FLIP|FOLD|FLIP)/.test(description);
  }

  type ExecutiveReportDeviceInsight = {
    months: Array<{
      key: string;
      label: string;
      quantidade: number;
      faturamento: number;
    }>;
    topProducts: Array<{
      modelo: string;
      quantidade: number;
      faturamento: number;
    }>;
    growthProducts: Array<{
      modelo: string;
      anterior: number;
      atual: number;
      crescimentoPct: number;
      delta: number;
    }>;
    comparison: {
      previousKey: string;
      latestKey: string;
      previousQty: number;
      latestQty: number;
      growthPct: number | null;
    };
  };

  async function executiveReportLoadDeviceInsights(params: {
    userId: string;
    stores: string[];
    endDate?: string;
  }): Promise<ExecutiveReportDeviceInsight> {
    const today = getBrazilTodayIso();
    const safeEndDate = /^\d{4}-\d{2}-\d{2}$/.test(String(params.endDate || ''))
      ? String(params.endDate)
      : today;

    const endMonthKey = safeEndDate.slice(0, 7);
    const monthKeys = [
      executiveReportShiftMonth(endMonthKey, -2),
      executiveReportShiftMonth(endMonthKey, -1),
      endMonthKey,
    ].filter(Boolean);

    const salesFilter = await getSalesFilter(params.userId, 'vendas');
    const requestedCnpjs = Array.from(
      new Set(
        (params.stores || [])
          .map((store) => String(getCnpjByName(store) || '').replace(/\D/g, ''))
          .filter(Boolean)
      )
    );

    const cnpjClause = requestedCnpjs.length
      ? ` AND REPLACE(REPLACE(REPLACE(COALESCE(cnpj_empresa, ''), '.', ''), '/', ''), '-', '') IN (${requestedCnpjs.map((cnpj) => `'${cnpj}'`).join(',')}) `
      : '';

    const rows: any[] = [];

    if (fs.existsSync(ANUAL_DB_PATH)) {
      let annualDb: any;
      try {
        annualDb = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });
        const hasRaw = await annualTableExists(annualDb, 'vendas_anuais_raw');

        if (hasRaw && monthKeys.length) {
          const monthClause = monthKeys
            .map((key) => {
              const [year, month] = key.split('-').map(Number);
              return `(ano = ${year} AND mes = ${month})`;
            })
            .join(' OR ');

          const annualRows = await annualDb.all(`
            SELECT
              printf('%04d-%02d', ano, mes) AS month_key,
              COALESCE(NULLIF(descricao, ''), NULLIF(referencia, ''), 'PRODUTO NÃO INFORMADO') AS descricao,
              COALESCE(NULLIF(categoria_real, ''), NULLIF(categoria, ''), '') AS familia,
              SUM(COALESCE(qtd_real, quantidade, 0)) AS quantidade,
              SUM(COALESCE(total_real, total_liquido, 0)) AS faturamento
            FROM vendas_anuais_raw
            WHERE ${salesFilter}
              ${cnpjClause}
              AND (${monthClause})
              AND (
                cancelado IS NULL OR
                UPPER(TRIM(CAST(cancelado AS TEXT))) NOT IN ('S', 'SIM', 'TRUE', '1', 'CANCELADO', 'CANCELADA')
              )
            GROUP BY
              ano,
              mes,
              COALESCE(NULLIF(descricao, ''), NULLIF(referencia, ''), 'PRODUTO NÃO INFORMADO'),
              COALESCE(NULLIF(categoria_real, ''), NULLIF(categoria, ''), '')
          `);

          rows.push(...annualRows);
        }
      } catch (error) {
        console.warn('⚠️ Relatório executivo: não foi possível carregar os aparelhos da base anual:', error);
      } finally {
        try { if (annualDb) await annualDb.close(); } catch {}
      }
    }

    // O banco mensal é a fonte preferencial do mês corrente, porque contém
    // o movimento mais recente e evita esperar a consolidação anual.
    const currentMonthKey = today.slice(0, 7);
    if (monthKeys.includes(currentMonthKey) && fs.existsSync(GLOBAL_DB_PATH)) {
      let currentDb: any;
      try {
        currentDb = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        const currentEnd = safeEndDate < today ? safeEndDate : today;
        const currentRows = await currentDb.all(`
          SELECT
            substr(data_emissao, 1, 7) AS month_key,
            COALESCE(NULLIF(descricao, ''), 'PRODUTO NÃO INFORMADO') AS descricao,
            COALESCE(NULLIF(familia, ''), '') AS familia,
            SUM(COALESCE(quantidade, 0)) AS quantidade,
            SUM(COALESCE(total_liquido, 0)) AS faturamento
          FROM vendas
          WHERE ${salesFilter}
            ${cnpjClause}
            AND data_emissao >= '${currentMonthKey}-01'
            AND data_emissao <= '${annualSqlText(currentEnd)}'
          GROUP BY
            substr(data_emissao, 1, 7),
            COALESCE(NULLIF(descricao, ''), 'PRODUTO NÃO INFORMADO'),
            COALESCE(NULLIF(familia, ''), '')
        `);

        if (currentRows.length) {
          for (let index = rows.length - 1; index >= 0; index -= 1) {
            if (String(rows[index]?.month_key || '') === currentMonthKey) {
              rows.splice(index, 1);
            }
          }
          rows.push(...currentRows);
        }
      } catch (error) {
        console.warn('⚠️ Relatório executivo: não foi possível complementar o mês corrente:', error);
      } finally {
        try { if (currentDb) await currentDb.close(); } catch {}
      }
    }

    const monthTotals = new Map<string, { quantidade: number; faturamento: number }>();
    const productTotals = new Map<string, { quantidade: number; faturamento: number }>();
    const productByMonth = new Map<string, Map<string, number>>();

    for (const row of rows) {
      if (!executiveReportLooksLikeDevice(row)) continue;

      const monthKey = String(row?.month_key || '').slice(0, 7);
      if (!monthKeys.includes(monthKey)) continue;

      const model = executiveReportNormalizeDeviceModel(row?.descricao);
      if (!model) continue;

      const quantidade = Math.max(0, Number(row?.quantidade || 0));
      const faturamento = Math.max(0, Number(row?.faturamento || 0));

      const month = monthTotals.get(monthKey) || { quantidade: 0, faturamento: 0 };
      month.quantidade += quantidade;
      month.faturamento += faturamento;
      monthTotals.set(monthKey, month);

      const product = productTotals.get(model) || { quantidade: 0, faturamento: 0 };
      product.quantidade += quantidade;
      product.faturamento += faturamento;
      productTotals.set(model, product);

      const monthlyProducts = productByMonth.get(monthKey) || new Map<string, number>();
      monthlyProducts.set(model, (monthlyProducts.get(model) || 0) + quantidade);
      productByMonth.set(monthKey, monthlyProducts);
    }

    const months = monthKeys.map((key) => ({
      key,
      label: executiveReportMonthLabel(key),
      quantidade: monthTotals.get(key)?.quantidade || 0,
      faturamento: monthTotals.get(key)?.faturamento || 0,
    }));

    const topProducts = Array.from(productTotals.entries())
      .map(([modelo, values]) => ({ modelo, ...values }))
      .sort((a, b) => b.quantidade - a.quantidade || b.faturamento - a.faturamento)
      .slice(0, 5);

    const endDateParts = safeEndDate.split('-');

    const endYear = Number(
      endDateParts[0] || new Date().getFullYear()
    );

    const endMonth = Number(
      endDateParts[1] || 1
    );

    const endDay = Number(
      endDateParts[2] || 1
    );

    const lastDay = new Date(
      endYear,
      endMonth,
      0
    ).getDate();

    const lastMonthKey =
      monthKeys[monthKeys.length - 1] ||
      endMonthKey;

    const previousAvailableMonthKey =
      monthKeys[monthKeys.length - 2] ||
      lastMonthKey;

    const latestComparisonKey =
      endDay < lastDay && monthKeys.length >= 2
        ? previousAvailableMonthKey
        : lastMonthKey;

    const previousComparisonKey =
      executiveReportShiftMonth(
        latestComparisonKey,
        -1
      ) ||
      executiveReportShiftMonth(
        endMonthKey,
        -1
      );

    const previousProducts =
      productByMonth.get(
        previousComparisonKey
      ) ||
      new Map<string, number>();

    const latestProducts =
      productByMonth.get(
        latestComparisonKey
      ) ||
      new Map<string, number>();

    const growthProducts = Array.from(new Set([...previousProducts.keys(), ...latestProducts.keys()]))
      .map((modelo) => {
        const anterior = previousProducts.get(modelo) || 0;
        const atual = latestProducts.get(modelo) || 0;
        const delta = atual - anterior;
        const crescimentoPct = anterior > 0 ? (delta / anterior) * 100 : atual > 0 ? 100 : 0;
        return { modelo, anterior, atual, delta, crescimentoPct };
      })
      .filter((item) => item.delta > 0 && item.atual > 0)
      .sort((a, b) => b.delta - a.delta || b.crescimentoPct - a.crescimentoPct)
      .slice(0, 4);

    const previousQty = monthTotals.get(previousComparisonKey)?.quantidade || 0;
    const latestQty = monthTotals.get(latestComparisonKey)?.quantidade || 0;
    const growthPct = previousQty > 0
      ? ((latestQty - previousQty) / previousQty) * 100
      : null;

    return {
      months,
      topProducts,
      growthProducts,
      comparison: {
        previousKey: previousComparisonKey,
        latestKey: latestComparisonKey,
        previousQty,
        latestQty,
        growthPct,
      },
    };
  }


  app.post('/api/executive-report/pdf', async (req, res) => {
  let browser: any;

  try {
    const userId = String(req.body?.userId || '').trim();
    const dashboard = req.body?.dashboard;

    if (!userId || !dashboard) {
      return res.status(400).json({
        success: false,
        error: 'Usuário e dados do relatório são obrigatórios.',
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Usuário não encontrado.',
      });
    }

    const hasNetworkScope = userHasNetworkScope(user);

    const allowedStores = getAllowedStoreNamesFromUser(user).map(
      executiveNormalizeStoreName,
    );

    const requestedScope = String(dashboard?.scope?.type || 'store');

    const payloadStores = Array.isArray(dashboard?.scope?.stores)
      ? dashboard.scope.stores.map(executiveNormalizeStoreName)
      : [];

    if (!hasNetworkScope) {
      if (requestedScope === 'network') {
        return res.status(403).json({
          success: false,
          error: 'Relatório consolidado não permitido para este perfil.',
        });
      }

      if (
        payloadStores.some(
          (store: string) => !allowedStores.includes(store),
        )
      ) {
        return res.status(403).json({
          success: false,
          error: 'O relatório contém loja fora do seu escopo.',
        });
      }
    }

    const kpis = dashboard?.kpis || {};

    // CORREÇÃO:
    // Não limitar a lista às primeiras 20 lojas.
    // A Home já envia o dashboard correspondente ao escopo selecionado.
    const stores = Array.isArray(dashboard?.stores)
      ? dashboard.stores
      : [];

    const trend = Array.isArray(dashboard?.trend)
      ? dashboard.trend.slice(-31)
      : [];

    const scopeLabel =
      dashboard?.scope?.label ||
      (hasNetworkScope ? 'Visão consolidada da rede' : 'Sua unidade');

    const periodLabel = dashboard?.period?.label || 'Este mês';

    const reportEndDate = String(
      dashboard?.period?.endDate || getBrazilTodayIso(),
    ).slice(0, 10);

    const generatedAt = new Date().toLocaleString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
    });

    const maxTrend = Math.max(
      1,
      ...trend.map((item: any) => Number(item?.faturamento || 0)),
    );

    // Mantém a consulta dos três meses mais recentes,
    // respeitando as lojas selecionadas e as regras do serviço.
    const deviceInsights = await executiveReportLoadDeviceInsights({
      userId,
      stores: payloadStores,
      endDate: reportEndDate,
    });

    const storeRows = stores
      .map(
        (store: any, index: number) => `
          <tr>
            <td>${String(index + 1).padStart(2, '0')}</td>
            <td class="store">${executiveEscapeHtml(store.loja)}</td>
            <td>${executiveMoney(store.faturamento)}</td>
            <td>${executivePct(store.conversaoAcessorios)}</td>
            <td>${executivePct(store.conversaoPeliculas)}</td>
            <td>${executivePct(store.seguroPct)}</td>
          </tr>
        `,
      )
      .join('');

    const trendBars = trend
      .map((item: any) => {
        const height = Math.max(
          3,
          Math.round(
            (Number(item.faturamento || 0) / maxTrend) * 100,
          ),
        );

        return `
          <div class="bar-wrap">
            <div class="bar" style="height:${height}%"></div>
            <span>
              ${executiveEscapeHtml(
                String(item.date || '').slice(8, 10),
              )}
            </span>
          </div>
        `;
      })
      .join('');

    const monthCards = deviceInsights.months
      .map(
        (month) => `
          <div class="month-card">
            <div class="month-label">
              ${executiveEscapeHtml(month.label)}
            </div>
            <strong>
              ${Number(month.quantidade || 0).toLocaleString('pt-BR')}
              aparelhos
            </strong>
            <span>${executiveMoney(month.faturamento)}</span>
          </div>
        `,
      )
      .join('');

    const topProductRows = deviceInsights.topProducts
      .map(
        (item, index) => `
          <div class="product-row">
            <span class="rank">
              ${String(index + 1).padStart(2, '0')}
            </span>
            <span class="product-name">
              ${executiveEscapeHtml(item.modelo)}
            </span>
            <strong>
              ${Number(item.quantidade || 0).toLocaleString('pt-BR')} un.
            </strong>
          </div>
        `,
      )
      .join('');

    const growthRows = deviceInsights.growthProducts
      .map(
        (item) => `
          <div class="growth-row">
            <span class="product-name">
              ${executiveEscapeHtml(item.modelo)}
            </span>
            <strong>
              +${Number(item.delta || 0).toLocaleString('pt-BR')} un.
            </strong>
            <span>
              ${item.anterior.toLocaleString('pt-BR')}
              →
              ${item.atual.toLocaleString('pt-BR')}
            </span>
          </div>
        `,
      )
      .join('');

    const comparison = deviceInsights.comparison;

    const comparisonText =
      comparison.growthPct === null
        ? `Sem base suficiente para comparar ${executiveReportMonthLabel(
            comparison.previousKey,
          )} com ${executiveReportMonthLabel(comparison.latestKey)}.`
        : `${executiveReportMonthLabel(comparison.latestKey)} ${
            comparison.growthPct >= 0 ? 'cresceu' : 'recuou'
          } ${Math.abs(comparison.growthPct)
            .toFixed(1)
            .replace('.', ',')}% em aparelhos versus ${executiveReportMonthLabel(
            comparison.previousKey,
          )} (${comparison.previousQty.toLocaleString(
            'pt-BR',
          )} → ${comparison.latestQty.toLocaleString('pt-BR')} un.).`;

    const leader = deviceInsights.topProducts[0];
    const growthLeader = deviceInsights.growthProducts[0];

    const smartHighlights = [
      comparisonText,
      leader
        ? `${leader.modelo} foi o aparelho mais vendido no recorte de 3 meses, com ${leader.quantidade.toLocaleString(
            'pt-BR',
          )} unidades.`
        : '',
      growthLeader
        ? `${growthLeader.modelo} foi o principal avanço entre os dois últimos meses comparáveis: +${growthLeader.delta.toLocaleString(
            'pt-BR',
          )} unidades.`
        : '',
    ].filter(Boolean);

    const insightBullets = smartHighlights
      .map(
        (text) => `
          <div class="insight-bullet">
            <span></span>
            <p>${executiveEscapeHtml(text)}</p>
          </div>
        `,
      )
      .join('');

    const html = `<!doctype html>
    <html lang="pt-BR">
      <head>
        <meta charset="utf-8" />
        <style>
          * {
            box-sizing: border-box;
          }

          body {
            margin: 0;
            background: #f5f7fb;
            color: #0f172a;
            font-family: Arial, Helvetica, sans-serif;
            font-size: 12px;
          }

          .page {
            padding: 28px 30px 34px;
          }

          .header {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            margin-bottom: 22px;
          }

          .brand {
            font-size: 10px;
            font-weight: 800;
            letter-spacing: .18em;
            color: #f97316;
            text-transform: uppercase;
          }

          .title {
            font-size: 28px;
            font-weight: 900;
            letter-spacing: -.04em;
            margin: 5px 0 4px;
          }

          .muted {
            color: #64748b;
            font-size: 10px;
          }

          .badge {
            background: #0f172a;
            color: white;
            border-radius: 999px;
            padding: 8px 12px;
            font-size: 9px;
            font-weight: 800;
            text-transform: uppercase;
            letter-spacing: .1em;
          }

          .kpis {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            gap: 10px;
            margin-bottom: 16px;
          }

          .kpi {
            background: white;
            border: 1px solid #e2e8f0;
            border-radius: 16px;
            padding: 14px;
          }

          .kpi label {
            display: block;
            color: #94a3b8;
            font-size: 8px;
            font-weight: 800;
            letter-spacing: .12em;
            text-transform: uppercase;
          }

          .kpi strong {
            display: block;
            font-size: 18px;
            margin-top: 7px;
            letter-spacing: -.03em;
          }

          .section {
            background: white;
            border: 1px solid #e2e8f0;
            border-radius: 18px;
            padding: 16px;
            margin-top: 12px;
          }

          .section h2 {
            font-size: 14px;
            margin: 0 0 12px;
          }

          .grid {
            display: grid;
            grid-template-columns: 1.15fr 1fr;
            gap: 12px;
          }

          .chart {
            height: 184px;
            display: flex;
            align-items: flex-end;
            gap: 4px;
            border-bottom: 1px solid #e2e8f0;
            padding: 10px 3px 0;
          }

          .bar-wrap {
            height: 100%;
            flex: 1;
            display: flex;
            flex-direction: column;
            justify-content: flex-end;
            align-items: center;
            gap: 4px;
          }

          .bar {
            width: 100%;
            max-width: 16px;
            background: #f97316;
            border-radius: 4px 4px 0 0;
          }

          .bar-wrap span {
            font-size: 6px;
            color: #94a3b8;
          }

          .months {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 6px;
          }

          .month-card {
            border: 1px solid #e2e8f0;
            background: #f8fafc;
            border-radius: 10px;
            padding: 8px;
          }

          .month-label {
            font-size: 7px;
            font-weight: 900;
            letter-spacing: .08em;
            text-transform: uppercase;
            color: #64748b;
          }

          .month-card strong {
            display: block;
            margin-top: 4px;
            font-size: 10px;
          }

          .month-card span {
            display: block;
            margin-top: 2px;
            font-size: 7px;
            color: #64748b;
            font-weight: 700;
          }

          .insight-bullets {
            display: grid;
            gap: 4px;
            margin-top: 8px;
          }

          .insight-bullet {
            display: flex;
            gap: 6px;
            align-items: flex-start;
          }

          .insight-bullet > span {
            width: 5px;
            height: 5px;
            border-radius: 50%;
            background: #f97316;
            margin-top: 4px;
            flex: 0 0 auto;
          }

          .insight-bullet p {
            margin: 0;
            color: #475569;
            font-size: 7.5px;
            line-height: 1.45;
            font-weight: 700;
          }

          .mini-title {
            font-size: 7px;
            font-weight: 900;
            letter-spacing: .1em;
            text-transform: uppercase;
            color: #94a3b8;
            margin: 9px 0 5px;
          }

          .product-list,
          .growth-list {
            display: grid;
            gap: 3px;
          }

          .product-row,
          .growth-row {
            display: grid;
            align-items: center;
            gap: 5px;
            border-top: 1px solid #f1f5f9;
            padding-top: 4px;
            font-size: 7.5px;
          }

          .product-row {
            grid-template-columns: 18px 1fr auto;
          }

          .growth-row {
            grid-template-columns: 1fr auto auto;
          }

          .rank {
            display: flex;
            width: 16px;
            height: 16px;
            align-items: center;
            justify-content: center;
            border-radius: 5px;
            background: #fff7ed;
            color: #ea580c;
            font-size: 6px;
            font-weight: 900;
          }

          .product-name {
            font-weight: 900;
            color: #0f172a;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }

          .growth-row > span:last-child {
            color: #64748b;
            font-weight: 700;
          }

          table {
            width: 100%;
            border-collapse: collapse;
          }

          th {
            font-size: 7px;
            color: #94a3b8;
            text-transform: uppercase;
            letter-spacing: .1em;
            text-align: right;
            padding: 8px;
            border-bottom: 1px solid #e2e8f0;
          }

          th:nth-child(1),
          th:nth-child(2) {
            text-align: left;
          }

          td {
            padding: 9px 8px;
            border-bottom: 1px solid #f1f5f9;
            text-align: right;
            font-size: 9px;
            font-weight: 700;
          }

          td:first-child,
          td:nth-child(2) {
            text-align: left;
          }

          .store {
            font-weight: 900;
          }

          .footer {
            display: flex;
            justify-content: space-between;
            margin-top: 16px;
            color: #94a3b8;
            font-size: 7px;
          }

          .orange-text {
            color: #f97316;
          }

          /* Permite que a tabela continue nas páginas seguintes. */
          @media print {
            body {
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }

            .stores-section {
              overflow: visible;
              break-inside: auto;
              page-break-inside: auto;
            }

            .stores-section table {
              break-inside: auto;
              page-break-inside: auto;
            }

            .stores-section thead {
              display: table-header-group;
            }

            .stores-section thead th {
              background: #ffffff;
            }

            .stores-section tbody {
              break-inside: auto;
              page-break-inside: auto;
            }

            .stores-section tr {
              break-inside: avoid;
              page-break-inside: avoid;
            }

            .section h2 {
              break-after: avoid;
              page-break-after: avoid;
            }

            .header,
            .kpis,
            .grid,
            .footer {
              break-inside: avoid;
              page-break-inside: avoid;
            }
          }
        </style>
      </head>
      <body>
        <div class="page">
          <div class="header">
            <div>
              <div class="brand">TeleFluxo Intelligence</div>
              <div class="title">Relatório Executivo</div>
              <div class="muted">
                ${executiveEscapeHtml(scopeLabel)}
                •
                ${executiveEscapeHtml(periodLabel)}
              </div>
            </div>
            <div class="badge">
              ${executiveEscapeHtml(
                user.name || user.role || 'TeleFluxo',
              )}
            </div>
          </div>

          <div class="kpis">
            <div class="kpi">
              <label>Faturamento do mês</label>
              <strong>${executiveMoney(kpis.faturamentoMes)}</strong>
            </div>
            <div class="kpi">
              <label>Tendência mês</label>
              <strong>${executiveMoney(kpis.tendenciaMes)}</strong>
            </div>
            <div class="kpi">
              <label>Tendência ano</label>
              <strong>${executiveMoney(kpis.tendenciaAno)}</strong>
            </div>
            <div class="kpi">
              <label>Conversões</label>
              <strong style="font-size:12px;line-height:1.55">
                Acess. ${executivePct(kpis.conversaoAcessorios)}<br/>
                Pelíc. ${executivePct(kpis.conversaoPeliculas)}<br/>
                Seguro ${executivePct(kpis.seguroPct)}
              </strong>
            </div>
          </div>

          <div class="grid">
            <div class="section">
              <h2>Faturamento diário</h2>
              <div class="chart">
                ${
                  trendBars ||
                  '<div class="muted">Sem dados suficientes.</div>'
                }
              </div>
            </div>

            <div class="section">
              <h2>Últimos 3 meses • aparelhos</h2>

              <div class="months">${monthCards}</div>

              <div class="insight-bullets">
                ${
                  insightBullets ||
                  '<div class="muted">Sem informação comparável suficiente.</div>'
                }
              </div>

              <div class="mini-title">Mais vendidos no período</div>
              <div class="product-list">
                ${
                  topProductRows ||
                  '<div class="muted">Sem aparelhos identificados.</div>'
                }
              </div>

              <div class="mini-title">Produtos em crescimento</div>
              <div class="growth-list">
                ${
                  growthRows ||
                  '<div class="muted">Nenhum crescimento relevante entre os meses comparáveis.</div>'
                }
              </div>
            </div>
          </div>

          <div class="section stores-section">
            <h2>
              ${
                requestedScope === 'network'
                  ? 'Performance das lojas'
                  : 'Resumo da unidade'
              }
            </h2>

            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Loja</th>
                  <th>Faturamento</th>
                  <th>Acessórios</th>
                  <th>Películas</th>
                  <th>Seguro</th>
                </tr>
              </thead>
              <tbody>
                ${
                  storeRows ||
                  '<tr><td colspan="6">Sem dados disponíveis.</td></tr>'
                }
              </tbody>
            </table>
          </div>

          <div class="footer">
            <span>
              Gerado pelo
              <strong class="orange-text">TeleFluxo</strong>
            </span>
            <span>${executiveEscapeHtml(generatedAt)}</span>
          </div>
        </div>
      </body>
    </html>`;

    const date = getBrazilTodayIso();

    const scopeName =
      requestedScope === 'network'
        ? 'rede'
        : executiveNormalizeStoreName(
            payloadStores[0] || user.name || 'loja',
          )
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-');

    try {
      const { chromium } = await import('playwright');

      browser = await chromium.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });

      const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
      });

      await page.setContent(html, { waitUntil: 'load' });

      const pdf = await page.pdf({
        format: 'A4',
        landscape: true,
        printBackground: true,
        margin: {
          top: '10mm',
          right: '10mm',
          bottom: '10mm',
          left: '10mm',
        },
      });

      const fileName = `telefluxo-relatorio-${scopeName}-${date}.pdf`;

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${fileName}"`,
      );
      res.setHeader('Cache-Control', 'no-store');

      return res.send(pdf);
    } catch (pdfError) {
      console.warn(
        '⚠️ Chromium indisponível para PDF. Entregando relatório HTML imprimível:',
        pdfError,
      );

      const fileName = `telefluxo-relatorio-${scopeName}-${date}.html`;

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${fileName}"`,
      );
      res.setHeader('X-Telefluxo-Report-Fallback', 'html');
      res.setHeader('Cache-Control', 'no-store');

      return res.send(html);
    }
  } catch (error: any) {
    console.error('❌ Erro /api/executive-report/pdf:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao gerar relatório executivo.',
    });
  } finally {
    try {
      if (browser) {
        await browser.close();
      }
    } catch {
      // Não sobrescrever a resposta caso o fechamento falhe.
    }
  }
});

// ==========================================
// 2. ROTA /sales (VERSÃO FINAL LIMPA) -- ROTA DE VENDAS
// ==========================================
app.get('/sales', async (req, res) => {
  try {
    if (!fs.existsSync(GLOBAL_DB_PATH)) return res.json({ sales: [] });

    // 1. Pega os parâmetros da URL
    const userId = String(req.query.userId || '');

    const startDate = req.query.startDate
      ? String(req.query.startDate)
      : null;

    const endDate = req.query.endDate
      ? String(req.query.endDate)
      : null;

    // 2. Filtro de Segurança
    const securityFilter = await getSalesFilter(userId, 'vendas');

    // 3. Monta o filtro de datas
    let dateFilter = "";

    if (startDate && endDate) {
      dateFilter =
        ` AND data_emissao >= '${startDate}' AND data_emissao <= '${endDate}'`;
    }

    // 4. Conecta e Busca
    const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    
    // A query final combina e FORÇA o nome das colunas em MAIÚSCULO para o React ler perfeitamente
    const query = `
        SELECT 
            data_emissao AS DATA_EMISSAO,
            nome_vendedor AS NOME_VENDEDOR,
            descricao AS DESCRICAO,
            quantidade AS QUANTIDADE,
            total_liquido AS TOTAL_LIQUIDO,
            cnpj_empresa AS CNPJ_EMPRESA,
            familia AS FAMILIA,
            regiao AS REGIAO
        FROM vendas
        WHERE ${securityFilter} ${dateFilter}
        ORDER BY data_emissao ASC
    `;

    console.log("🔍 Executando Query de Vendas:", query); // Log para você ver no terminal se a data chegou

    const salesRaw = await db.all(query);
    await db.close();
    
    // APLICA A CORREÇÃO AQUI
    const sales = normalizeKeys(salesRaw);
    
    res.json({ sales });

  } catch (error: any) {
    console.error("❌ Erro na rota /sales:", error.message);
    res.status(500).json({ error: "Erro ao buscar vendas" });
  }
});

// ==========================================
// 🛡️ FUNÇÕES AUXILIARES DE BI (CORREÇÃO DE DATA BR)
// ==========================================

// Função que monta o WHERE convertendo DD/MM/YYYY para YYYY-MM-DD na voo
const getDateFilter = (start?: any, end?: any) => {
    if (start && end) {
        // Como o Python já salva como YYYY-MM-DD, não precisamos converter nada!
        // Apenas comparamos a coluna data_emissao direto.
        return ` AND data_emissao >= '${start}' AND data_emissao <= '${end}' `;
    }
    return ""; 
};

// 1. ROTA DE RESUMO (CARDS)
app.get('/bi/summary', async (req, res) => {
    try {
        const { userId, startDate, endDate } = req.query;
        const securityFilter = await getSalesFilter(String(userId), 'vendas');
        const dateFilter = getDateFilter(startDate, endDate); // Usa o novo filtro conversor

        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        
        const query = `
            SELECT 
                SUM(total_liquido) as total_vendas,
                SUM(quantidade) as total_pecas,
                AVG(total_liquido) as ticket_medio
            FROM vendas 
            WHERE ${securityFilter} ${dateFilter}
        `;
        
        const result = await db.get(query);
        await db.close();
        
        res.json({
            total_vendas: result?.total_vendas || 0,
            total_pecas: result?.total_pecas || 0,
            ticket_medio: result?.total_vendas && result?.total_pecas ? result.total_vendas / result.total_pecas : 0
        });
    } catch (e) { console.error(e); res.status(500).json({}); }
});

// 2. ROTA DE GRÁFICO (EVOLUÇÃO)
app.get('/bi/chart', async (req, res) => {
    try {
        const { userId, startDate, endDate } = req.query;
        const securityFilter = await getSalesFilter(String(userId), 'vendas');
        const dateFilter = getDateFilter(startDate, endDate);

        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

        // Aqui também convertemos para garantir a ordenação correta
        const query = `
            SELECT 
                substr(data_emissao, 1, 5) as dia, -- Pega '06/02' direto da string BR
                (substr(data_emissao, 7, 4) || '-' || substr(data_emissao, 4, 2) || '-' || substr(data_emissao, 1, 2)) as dateIso, 
                SUM(total_liquido) as valor
            FROM vendas 
            WHERE ${securityFilter} ${dateFilter}
            GROUP BY dateIso
            ORDER BY dateIso ASC
        `;

        const result = await db.all(query);
        await db.close();
        res.json(result);
    } catch (e) { console.error(e); res.json([]); }
});

// 3. ROTA DE RANKING
app.get('/bi/ranking', async (req, res) => {
    try {
        const { userId, startDate, endDate } = req.query;
        const securityFilter = await getSalesFilter(String(userId), 'vendas');
        const dateFilter = getDateFilter(startDate, endDate);

        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

        const query = `
            SELECT 
                vendedor_nome as nome,
                loja, 
                SUM(total_liquido) as total,
                SUM(quantidade) as qtd
            FROM vendas 
            WHERE ${securityFilter} ${dateFilter}
            GROUP BY vendedor_nome
            ORDER BY total DESC
        `;

        const result = await db.all(query);
        await db.close();
        res.json(result);
    } catch (e) { console.error(e); res.json([]); }
});

// ==========================================
// 5. IMPORTAÇÃO DE PAGAMENTOS (CSV) - VERSÃO BLINDADA 🛡️
// ==========================================
app.post('/import-payments', upload.single('file'), async (req: any, res: Response) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "Nenhum arquivo enviado." });

    const results: any[] = [];
    const createdTasks: any[] = [];

    // 🔥 CORREÇÃO DA DATA: Usando .substring() que é mais seguro para string
    const converterData = (dataStr: any): string => {
        if (!dataStr) return new Date().toISOString().substring(0, 10);
        
        const s = String(dataStr).trim();
        
        if (s.includes('-')) return s;
        const partes = s.split('/');
        if (partes.length === 3) return `${partes[2]}-${partes[1]}-${partes[0]}`;
        return s;
    };

    fs.createReadStream(file.path)
        .pipe(csv({ separator: ';' })) 
        .on('data', (data) => results.push(data))
        .on('end', async () => {
            try {
                if (results.length === 0) {
                    throw new Error("O arquivo parece vazio ou o formato está incorreto.");
                }

                for (const row of results) {
                    const tituloRaw = row.Titulo || row.titulo || "Pagamento";
                    const valorRaw = row.Valor || row.valor || "0,00";
                    const respRaw = row.Responsavel || row.responsavel;
                    const vencRaw = row.Vencimento || row.vencimento;
                    const origemRaw = row.Origem || row.origem;

                    const title = `💰 ${tituloRaw} - R$ ${valorRaw}`;
                    
                    const userExists = await prisma.user.findFirst({ where: { name: String(respRaw).trim() } });
                    const assignedUser = userExists ? userExists.name : "Andre"; 

                    const newTask = await prisma.task.create({
                        data: {
                            id: `TASK-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
                            title: title,
                            user: assignedUser,
                            status: "pending",
                            priority: "Alta",
                            deadline: converterData(vencRaw),
                            source: "Planilha Recorrente",
                            parentId: null,
                            
                            history: {
                                create: [{
                                    user: "Sistema Importador",
                                    text: `Gerado via Planilha. Origem: ${origemRaw}`,
                                    type: "system",
                                    date: new Date().toLocaleString()
                                }]
                            }
                        }
                    });
                    createdTasks.push(newTask);
                    
                    if (userExists) {
                        await prisma.notification.create({ 
                            data: { userId: userExists.id, text: `Novo pagamento agendado: ${title}` } 
                        });
                    }
                }
                
                try { fs.unlinkSync(file.path); } catch(e) {}
                res.json({ message: "Importação concluída!", total: createdTasks.length });

            } catch (e: any) {
                console.error("Erro import:", e);
                try { fs.unlinkSync(file.path); } catch(e) {}
                res.status(500).json({ error: e.message || "Erro ao processar CSV." });
            }
        });
});

// ==========================================
// 6. ROTAS EXTRAS (DELETE E OUTROS)
// ==========================================

// TAREFAS - EXCLUIR (COM SEGURANÇA PARA PAIS/FILHOS)
app.delete('/tasks/:id', async (req, res) => {
    try {
        const { id } = req.params;

        // 1. Segurança: Se essa tarefa for "Pai", soltamos os "Filhos" antes de apagar
        // (Isso evita erro de vínculo no banco)
        await prisma.task.updateMany({
            where: { parentId: id },
            data: { parentId: null } 
        });

        // 2. Apaga a tarefa (O Histórico apaga junto automaticamente por causa do Cascade)
        await prisma.task.delete({ where: { id } });

        res.json({ message: "Demanda excluída com sucesso." });
    } catch (e) {
        console.error("Erro ao excluir:", e);
        res.status(500).json({ error: "Erro ao excluir demanda." });
    }
});

// ==========================================
// 7. ANÚNCIOS E MURAL (HOME)
// ==========================================

// Listar avisos (Home)
app.get('/announcements', async (req, res) => {
    try {
        const notices = await prisma.announcement.findMany({
            orderBy: { createdAt: 'desc' },
            take: 10 // Pega os últimos 10
        });
        res.json(notices);
    } catch (e) { res.status(500).json({ error: "Erro ao buscar avisos" }); }
});

// Criar um novo informativo
app.post('/announcements', async (req, res) => {
    const { title, content, author, priority, category } = req.body;
    try {
        const notice = await prisma.announcement.create({
            data: { 
                title: String(title), 
                content: String(content), 
                author: String(author), 
                priority: priority || "Normal",
                category: category || "Aviso"
            }
        });
        res.json(notice);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Erro ao criar informativo" });
    }
});

// Deletar um informativo (Poder de ADM/Gestor)
app.delete('/announcements/:id', async (req, res) => {
    try {
        await prisma.announcement.delete({
            where: { id: req.params.id }
        });
        res.json({ message: "Removido com sucesso" });
    } catch (e) {
        res.status(500).json({ error: "Erro ao deletar informativo" });
    }
});

// ==========================================
// 8. INFORMATIVOS POR SETOR (ESTILO CHAT)
// ==========================================

app.get('/dept-messages/:dept', async (req, res) => {
    try {
        const messages = await prisma.deptMessage.findMany({
            where: { department: req.params.dept },
            orderBy: { createdAt: 'asc' } // Ordem cronológica
        });
        res.json(messages);
    } catch (e) { res.status(500).json({ error: "Erro ao buscar mensagens" }); }
});

app.post('/dept-messages', async (req, res) => {
    const { content, author, department } = req.body;
    try {
        const msg = await prisma.deptMessage.create({
            data: { content, author, department }
        });
        res.json(msg);
    } catch (e) { res.status(500).json({ error: "Erro ao enviar" }); }
});

// Listar Títulos Financeiros

// Criar Novo Título (Conforme Planilha)
app.post('/finance', async (req, res) => {
  const { 
    supplier, description, category, unit, value, 
    issueDate, dueDate, installments, isRecurring 
  } = req.body;

  try {
    const groupId = crypto.randomUUID();
    const entries = [];
    const baseDate = new Date(dueDate);

    // Se for Recorrente (mensal sem fim definido), podemos criar os próximos 12 meses
    // Se for Parcelado, criamos o número exato de parcelas
    const loops = isRecurring ? 12 : (parseInt(installments) || 1);

    for (let i = 0; i < loops; i++) {
      const currentDueDate = new Date(baseDate);
      currentDueDate.setMonth(baseDate.getMonth() + i); // Pula 1 mês a cada loop

      entries.push({
        supplier,
        description: isRecurring ? `${description} (Recorrente)` : `${description} (${i + 1}/${loops})`,
        category,
        unit,
        value: parseFloat(value),
        issueDate: new Date(issueDate),
        dueDate: currentDueDate,
        isRecurring: !!isRecurring,
        totalInstallments: loops,
        currentInstallment: i + 1,
        groupId: groupId
      });
    }

    await prisma.finance.createMany({ data: entries });
    res.json({ message: "Títulos gerados com sucesso!" });
  } catch (e) {
    res.status(500).json({ error: "Erro ao gerar títulos inteligentes" });
  }
});

// ==========================================
// 9. IMPORTAÇÃO FINANCEIRA (COM LEITURA DE STATUS OK)
// ==========================================

app.post('/finance/import', upload.single('file'), async (req: any, res: Response) => {
  console.log("\n--- 🕵️ INICIANDO IMPORTAÇÃO ---");
  const file = req.file;
  
  // 1. AQUI: Pegamos o tipo enviado pelo Frontend (INCOME ou EXPENSE)
  const transactionType = req.body.type || 'EXPENSE';

  if (!file) return res.status(400).json({ error: "Arquivo não enviado." });

  try {
    const filePath = file.path;
    const ext = path.extname(file.originalname).toLowerCase();
    
    let results: any[] = [];

    if (['.xlsx', '.xls', '.xlsm'].includes(ext)) {
        const workbook = XLSX.readFile(filePath);
        const sheetName = workbook.SheetNames[0];
        
        if (!sheetName) throw new Error("Excel sem abas.");
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) throw new Error("Erro ao ler aba.");

        const rawData = XLSX.utils.sheet_to_json(sheet, { header: 1 }) as any[][];

        // 1. Procurar Cabeçalho (ALTERADO PARA SER MAIS FLEXÍVEL)
        let headerIndex = -1;
        for (let i = 0; i < Math.min(rawData.length, 30); i++) {
            const rowStr = JSON.stringify(rawData[i] || []).toUpperCase();
            // Aceita FORNECEDOR ou CLIENTE ou NOME
            if ((rowStr.includes("FORNECEDOR") || rowStr.includes("CLIENTE") || rowStr.includes("NOME")) && rowStr.includes("VALOR")) {
                headerIndex = i;
                break;
            }
        }

        if (headerIndex === -1) throw new Error("Não encontrei o cabeçalho 'FORNECEDOR/CLIENTE' e 'VALOR'.");
        const headerRow = rawData[headerIndex];
        if (!headerRow) throw new Error("Linha de cabeçalho inválida.");

        const headers = headerRow.map((h: any) => String(h).trim().toUpperCase());
        const dataRows = rawData.slice(headerIndex + 1);
        
        results = dataRows.map((row: any) => {
            const rowData: any = {};
            headers.forEach((h, index) => {
                rowData[h] = row[index];
            });
            return rowData;
        });

    } else {
         throw new Error("Formato inválido. Use Excel.");
    }

    // --- FUNÇÕES AUXILIARES (MANTIDAS) ---
    const parseExcelDate = (input: any) => {
        let finalDate = new Date();
        try {
            if (!input) return finalDate;
            if (input instanceof Date) finalDate = input;
            else if (typeof input === 'number') {
                finalDate = new Date(Math.round((input - 25569) * 86400 * 1000));
            }
            else if (typeof input === 'string') {
                const cleanInput = input.trim();
                const parts = cleanInput.split('/');
                if (parts.length === 3) finalDate = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
                else finalDate = new Date(cleanInput);
            }
        } catch (e) { finalDate = new Date(); }
        if (isNaN(finalDate.getTime())) return new Date();
        return finalDate;
    };

    const formattedData = results
        .filter((row: any) => {
            // ALTERADO: Verifica se tem Fornecedor OU Cliente
            const temForn = !!row['FORNECEDOR'] || !!row['CLIENTE'] || !!row['NOME'];
            const temValor = !!row['VALOR'];
            return temForn && temValor;
        }) 
        .map((row: any) => {
            
            // --- LÓGICA DE STATUS INTELIGENTE (MANTIDA) ---
            const statusExcel = String(row['STATUS'] || '').trim().toUpperCase();
            
            let finalStatus = 'PENDENTE';
            if (statusExcel === 'OK' || statusExcel === 'PAGO' || statusExcel === 'BAIXADO') {
                finalStatus = 'PAGO';
            }

            // Tratamento de valor para garantir float correto
            let valString = String(row['VALOR']);
            // Remove R$, troca vírgula por ponto se necessário
            if (valString.includes(',') && !valString.includes('e')) { 
                valString = valString.replace(/\./g, '').replace(',', '.'); 
            }
            const finalValue = parseFloat(valString.replace(/[^\d.-]/g, '')) || 0;

            return {
                // ALTERADO: Pega Fornecedor OU Cliente
                supplier: String(row['FORNECEDOR'] || row['CLIENTE'] || row['NOME'] || 'Não informado').trim().toUpperCase(),
                description: String(row['DESCRIÇÃO'] || row['HISTORICO'] || '').trim(),
                category: String(row['TIPO DE DESPESA'] || (transactionType === 'INCOME' ? 'VENDAS' : 'FORNECEDORES')).trim().toUpperCase(),
                unit: String(row['LOJA'] || 'Matriz').trim(),
                payer: String(row['RAZÃO SOCIAL'] || 'Matriz').trim(),
                issueDate: parseExcelDate(row['DATA DA NF'] || new Date()),
                dueDate: parseExcelDate(row['VENCIMENTO']),
                value: finalValue,
                
                status: finalStatus,
                
                // 2. AQUI: ADICIONADO O TYPE PARA SALVAR CORRETAMENTE
                type: transactionType,

                isRecurring: false, totalInstallments: 1, currentInstallment: 1
            };
        });

    console.log(`🚀 PROCESSADO: ${formattedData.length} registros válidos.`);

    if (formattedData.length > 0) {
        await prisma.finance.createMany({ data: formattedData });
        console.log("💾 Gravado no banco com sucesso!");
    }
    
    try { fs.unlinkSync(filePath); } catch(e) {}
    res.json({ message: `Sucesso! Importado.`, type: transactionType });

  } catch (error: any) {
    console.error("❌ ERRO:", error);
    try { fs.unlinkSync(file.path); } catch(e) {}
    res.status(500).json({ error: error.message });
  }
});

//==========================================
// ROTAS DE MANUTENÇÃO E EXCLUSÃO
// ==========================================

// 1. APAGAR TUDO (O botão Reset)
app.delete('/finance/all', async (req, res) => {
  try {
    await prisma.finance.deleteMany({});
    console.log("🧹 Banco de dados financeiro limpo com sucesso!");
    res.json({ message: "Todos os registros foram apagados." });
  } catch (e) {
    res.status(500).json({ error: "Erro ao resetar banco." });
  }
});

// 2. EXCLUIR ITEM ÚNICO (A lixeira individual)
app.delete('/finance/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await prisma.finance.delete({ where: { id } });
    console.log(`🗑️ Item ${id} excluído.`);
    res.json({ message: "Item removido com sucesso." });
  } catch (e) {
    res.status(500).json({ error: "Erro ao excluir item." });
  }
});

// 3. MUDAR STATUS (PAGO / PENDENTE)
app.put('/finance/:id/status', async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;
      const updated = await prisma.finance.update({
        where: { id },
        data: { status }
      });
      res.json(updated);
    } catch (e) {
      res.status(500).json({ error: "Erro ao atualizar status." });
    }
});

// rota com paginação
app.get('/finance', async (req, res) => {
  try {
    // Recebe a página e o limite da URL
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 50;
    const skip = (page - 1) * limit;

    // --- MUDANÇA 1: Captura o tipo (Se não vier nada, assume que é DESPESA) ---
    const type = req.query.type ? String(req.query.type) : 'EXPENSE';

    // Cria o objeto de filtro para usar nas duas buscas abaixo
    const where = { type: type };

    const [total, items] = await Promise.all([
      // --- MUDANÇA 2: Adiciona o 'where' na contagem ---
      prisma.finance.count({ where }), 
      
      // --- MUDANÇA 3: Adiciona o 'where' na busca ---
      prisma.finance.findMany({
        where, 
        skip: skip,
        take: limit,
        orderBy: { dueDate: 'asc' },
      })
    ]);

    res.json({
      data: items,
      total: total,
      totalPages: Math.ceil(total / limit),
      currentPage: page
    });
  } catch (e) {
    console.error(e); // Ajuda a ver o erro no terminal se der pau
    res.status(500).json({ error: "Erro ao procurar dados" });
  }
});

app.post('/stock/sync', async (req, res) => {
  const data = req.body;
  const shouldReset = req.query.reset === 'true';

  console.log(
    `📦 Recebendo lote de estoque... Resetar Banco: ${shouldReset}`
  );

  if (!Array.isArray(data)) {
  return res.status(400).json({
    error: 'Formato inválido. Envie uma lista.',
  });
  }

  if (shouldReset && data.length === 0) {
    return res.status(400).json({
      error: 'Reset recusado: lote de estoque vazio.',
    });
  }

  try {
    const safeNum = (value: any): number =>
      estoqueDetalhadoToNumber(value);

    const safeStr = (
      value: any,
      fallback = ''
    ): string => {
      if (value === null || value === undefined) {
        return fallback;
      }

      return String(value).trim();
    };

    const expandedInputRows = data.flatMap(
      (item: any) => expandStockInputRows(item)
    );

    const formattedData = deduplicateStockRows(
      expandedInputRows.map((item: any) => {
        const emLinhaValue = safeStr(
          item.EM_LINHA ??
            item.em_linha ??
            item.emLinha ??
            item.linha,
          ''
        );

        const clusterValue = safeStr(
          item.CLUSTER ??
            item.cluster ??
            item.Cluster,
          ''
        );

        return {
          cnpj: safeStr(
            item.CNPJ_ORIGEM ?? item.cnpj
          ),

          storeName: safeStr(
            item.NOME_FANTASIA ?? item.storeName,
            'LOJA'
          ),

          productCode: safeStr(
            item.CODIGO_PRODUTO ?? item.productCode
          ),

          reference: safeStr(
            item.REFERENCIA ?? item.reference
          ),

          description: safeStr(
            item.DESCRICAO ?? item.description,
            'SEM DESCRIÇÃO'
          ),

          category: safeStr(
            item.CATEGORIA ?? item.category,
            'GERAL'
          ),

          quantity: safeNum(
            item.__stockQuantity ??
              item.QUANTIDADE ??
              item.quantity
          ),

          costPrice: safeNum(
            item.PRECO_CUSTO ?? item.costPrice
          ),

          salePrice: safeNum(
            item.PRECO_VENDA ?? item.salePrice
          ),

          averageCost: safeNum(
            item.CUSTO_MEDIO ??
              item.averageCost
          ),

          acquisitionCost: safeNum(
            item.CUSTO_SERIAL_ENTRADA ??
              item.acquisitionCost ??
              item.ACQUISITION_COST
          ),

          serial: safeStr(
            item.SERIAL ?? item.serial
          ),

          barcode: safeStr(
            item.CODIGO_BARRAS ??
              item.COD_BARRA ??
              item.CODIGO_BARRA ??
              item.EAN ??
              item.GTIN ??
              item.barcode
          ),

          emLinha: emLinhaValue,
          cluster: clusterValue,

          stockType: normalizeStockType(
            item.__stockType ?? extractStockType(item)
          ),
        };
      })
    );

    if (shouldReset && formattedData.length === 0) {
      console.error('RESET BLOQUEADO: nenhum estoque válido.');

      return res.status(400).json({
        error: 'Reset bloqueado: nenhum registro válido foi processado.',
      });
    }

    /*
 * A limpeza e a inserção precisam acontecer na mesma transação.
 * Se o createMany falhar, o estoque anterior é restaurado
 * automaticamente pelo SQLite.
 */
await prisma.$transaction(
  async (tx) => {
    if (shouldReset) {
      await tx.stock.deleteMany();
    } else if (formattedData.length > 0) {
      /*
       * Se o mesmo lote for reenviado por timeout,
       * removemos os mesmos itens antes de inserir.
       */
      const serials = formattedData
        .map((item) => item.serial.trim())
        .filter(Boolean);

      if (serials.length > 0) {
        await tx.stock.deleteMany({
          where: {
            serial: {
              in: serials,
            },
          },
        });
      }

      const rowsWithoutSerial = formattedData.filter(
              (item) => !item.serial.trim()
            );

            for (const item of rowsWithoutSerial) {
              await tx.stock.deleteMany({
                where: {
                  cnpj: item.cnpj,
                  storeName: item.storeName,
                  productCode: item.productCode,
                  reference: item.reference,
                  description: item.description,
                  category: item.category,
                  serial: '',
                  stockType: item.stockType,
                },
              });
            }
          }

          await tx.stock.createMany({
            data: formattedData,
          });
        },
        {
          maxWait: 10000,
          timeout: 30000,
        }
      );

      if (shouldReset) {
        console.log(
          '🗑️ Banco de estoque substituído pelo primeiro lote da nova carga.'
        );
      }

    
    // =======================================================
    // INTELIGÊNCIA DE RASTREAMENTO DE IMEI
    // =======================================================
    for (const item of formattedData) {
      if (item.serial && item.serial.trim() !== '') {
        const serialClean = item.serial.trim();

        const existing =
          await prisma.imeiHistory.findUnique({
            where: {
              serial: serialClean,
            },
          });

        if (!existing) {
          await prisma.imeiHistory.create({
            data: {
              serial: serialClean,
              productCode: item.productCode,
              description: item.description,
              currentStore: item.storeName,

              acquisitionCost:
                item.acquisitionCost > 0
                  ? item.acquisitionCost
                  : null,
            },
          });
        } else {
          const historyUpdate: any = {};

          if (item.acquisitionCost > 0) {
            historyUpdate.acquisitionCost =
              item.acquisitionCost;
          }

          if (
            existing.currentStore !==
            item.storeName
          ) {
            historyUpdate.currentStore =
              item.storeName;

            historyUpdate.entryDateStore =
              new Date();

            historyUpdate.transferCount =
              existing.transferCount + 1;
          }

          if (
            Object.keys(historyUpdate).length > 0
          ) {
            await prisma.imeiHistory.update({
              where: {
                serial: serialClean,
              },
              data: historyUpdate,
            });
          }
        }
      }
    }  

    console.log(
      `✅ Lote processado com sucesso: ${formattedData.length} registros.`
    );

    console.log(
      '🔎 Exemplo do primeiro item salvo:',
      formattedData[0]
    );

    return res.json({
      success: true,
      count: formattedData.length,
    });
  } catch (error: any) {
    console.error(
      '❌ ERRO CRÍTICO NO PRISMA:',
      error
    );

    return res.status(500).json({
      error: 'Erro ao sincronizar estoque.',
      details: error.message,
    });
  }
});

// ==========================================
// 📦 ROTA QUE O REACT USA PARA LER O ESTOQUE
// ==========================================

  async function getStockScopeByUserId(
    userId: string
  ): Promise<{
    global: boolean;
    stores: string[];
  }> {
    if (
      !userId ||
      userId === 'undefined' ||
      userId === 'null'
    ) {
      return {
        global: false,
        stores: [],
      };
    }

    const user =
      await prisma.user.findUnique({
        where: {
          id: userId,
        },
      });

    if (!user) {
      return {
        global: false,
        stores: [],
      };
    }

    const role =
      normStore(user.role);

    const networkRoles = [
      'CEO',
      'DIRETOR',
      'DIRETORIA',
      'ADM',
      'ADMIN',
      'GESTOR',
      'SOCIO',
      'SÓCIO',
      'MASTER',
    ];

    const storeScopedRoles = [
      'LOJA',
      'VENDEDOR',
      'GERENTE LOJA',
      'GERENTE DE LOJA',
      'OPERADOR',
      'COLABORADOR',
    ];

    const roleIsStoreScoped =
      storeScopedRoles.some(
        (item) =>
          role === item ||
          role.includes(item)
      );

    if (
      !roleIsStoreScoped &&
      (
        networkRoles.includes(role) ||
        Boolean(user.isAdmin)
      )
    ) {
      return {
        global: true,
        stores: [],
      };
    }

    const stores =
      getAllowedStoreNamesFromUser(
        user
      );

    return {
      global: false,
      stores,
    };
  }


  function stockRowAllowedForScope(
    item: any,
    scope: {
      global: boolean;
      stores: string[];
    }
  ) {
    if (scope.global) {
      return true;
    }

    if (!scope.stores.length) {
      return false;
    }

    const rawRowStore =
      normStore(
        item?.storeName ||
        item?.loja ||
        ''
      );

    const rowStore =
      CORRECAO_NOMES_SERVER[
        rawRowStore
      ]
        ? normStore(
            CORRECAO_NOMES_SERVER[
              rawRowStore
            ]
          )
        : rawRowStore;

    const normalizarAcessoLoja = (nome: string) => {
    const valor = normStore(nome);

    return (
      valor === 'TAGUATINGA SHOPPING QQ' ||
      valor === 'QQ TAGUATINGA SHOPPING' ||
      valor === 'PARTAGE'
    )
      ? 'PARTAGE'
      : valor;
  };

    return scope.stores.some(
    (store) =>
      normalizarAcessoLoja(rowStore) ===
      normalizarAcessoLoja(store)
  );
}

app.get('/stock', async (req, res) => {
  try {
    const userId =
      String(
        req.query.userId || ''
      ).trim();

    const scope =
      await getStockScopeByUserId(
        userId
      );

    if (
      !scope.global &&
      scope.stores.length === 0
    ) {
      return res.status(403).json({
        error:
          'Usuário sem permissão de estoque ou sem loja vinculada.',
      });
    }

    const stock = deduplicateStockRows(
      (
        await prisma.stock.findMany({
          orderBy: {
            updatedAt: 'desc',
          },
        })
      ).filter(
        (item: any) =>
          stockRowAllowedForScope(
            item,
            scope
          )
      )
    );

    return res.json(
      stock.map((item: any) => {
        const acquisitionCost =
          estoqueDetalhadoToNumber(
            item.acquisitionCost
          );

        const averageCost =
          estoqueDetalhadoToNumber(
            item.averageCost
          );

        const costPrice =
          estoqueDetalhadoToNumber(
            item.costPrice
          );

        return {
          ...item,
          storeName: nomeLojaEstoque(item.cnpj, item.storeName),

          costConsidered:
            acquisitionCost > 0
              ? acquisitionCost
              : averageCost > 0
                ? averageCost
                : costPrice,

          costSource:
            acquisitionCost > 0
              ? 'CUSTO_SERIAL_ENTRADA'
              : averageCost > 0
                ? 'CUSTO_MEDIO_FALLBACK'
                : 'PRECO_CUSTO_FALLBACK',
        };
      })
    );
  } catch (error) {
    console.error(
      'Erro ao buscar estoque:',
      error
    );

    return res.status(500).json({
      error: 'Erro ao carregar estoque',
    });
  }
});

app.get('/comparativos/google-sheet-base', async (_req, res) => {
  try {
    const rows = await loadGoogleSheetTranslations();

    res.json({
      success: true,
      total: rows.length,
      rows,
    });
  } catch (error: any) {
    console.error('Erro ao carregar Google Sheets:', error);

    res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao carregar base do Google Sheets.',
    });
  }
});

app.get('/api/comparativos/mkt-base', async (_req, res) => {
  try {
    const rows = await loadGoogleSheetTranslations();

    res.json({
      success: true,
      total: rows.length,
      rows,
    });
  } catch (error: any) {
    console.error('Erro ao carregar Google Sheets:', error);

    res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao carregar base do Google Sheets.',
    });
  }
});

app.get('/api/comparativos/online-sheet', async (req, res) => {
  try {
    const forceRefresh = String(req.query.refresh || '') === '1';
    const payload = await loadComparativoOnlineSheets(forceRefresh);

    return res.json({
      ok: true,
      sourceUrl: COMPARATIVO_ONLINE_SHEET_URL,
      generatedAt: payload.generatedAt,
      sheets: payload.sheets,
    });
  } catch (error: any) {
    console.error('Erro ao carregar abas ONLINE do Google Sheets:', error);

    return res.status(500).json({
      ok: false,
      error:
        error?.message ||
        'Erro ao carregar as abas ONLINE do Google Sheets.',
    });
  }
});

// --- ROTA DE ANÁLISE (AGING DE ESTOQUE) ---
app.get('/stock/analysis', async (req, res) => {
    try {
        const userId =
        String(
          req.query.userId || ''
          ).trim();

        const scope =
          await getStockScopeByUserId(
            userId
          );

        if (
          !scope.global &&
          scope.stores.length === 0
        ) {
          return res.status(403).json({
            error:
              'Usuário sem permissão de estoque ou sem loja vinculada.',
          });
        }

        const currentStock =
        (
          await prisma.stock.findMany({
            where: {
              serial: {
                not: ''
              }
            }
          })
        ).filter(
          (item: any) =>
            stockRowAllowedForScope(
              item,
              scope
            )
        );

        const histories = await prisma.imeiHistory.findMany();

        const historyMap = new Map();
        histories.forEach((h: any) => historyMap.set(h.serial, h)); // <-- Usando h.serial

        const analysisData = currentStock.map((item: any) => {
            const hist = historyMap.get(item.serial as string);
            
            const today = new Date();
            const entryDate = hist ? new Date(hist.entryDateCompany) : today; // <-- Ajustado
            const storeEntryDate = hist ? new Date(hist.entryDateStore) : today; // <-- Ajustado
            
            const msPerDay = 1000 * 3600 * 24;
            const daysInCompany = Math.floor((today.getTime() - entryDate.getTime()) / msPerDay);
            const daysInStore = Math.floor((today.getTime() - storeEntryDate.getTime()) / msPerDay);

            return {
                id: item.id,
                storeName: nomeLojaEstoque(item.cnpj, item.storeName),
                productCode: item.productCode,
                description: item.description,
                category: item.category,
                serial: item.serial,
                daysInCompany,
                daysInStore,
                transferCount: hist ? hist.transferCount : 0
            };
        });

        res.json(analysisData);
    } catch (error: any) {
        console.error("Erro na rota de análise:", error);
        res.status(500).json({ error: "Erro ao buscar análise de IMEI." });
    }
});



app.get('/api/comparativos/mkt-base', async (_req, res) => {
  try {
    const rows = await loadGoogleSheetTranslations();

    res.json({
      success: true,
      total: rows.length,
      rows,
    });
  } catch (error: any) {
    console.error('Erro ao carregar Google Sheets:', error);

    res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao carregar base do Google Sheets.',
    });
  }
});
// ROTA /sales (VERSÃO BLINDADA & DETETIVE)

// 2. Rota para Atualizar (Dispara o Script Python)
app.post('/sales/refresh', (req, res) => {
  const { exec } = require('child_process');
  
  // Caminhos ABSOLUTOS (Garante que ele chame o arquivo certo)
  const pythonPath = 'C:/Python312/python.exe';
  
  // ATENÇÃO: Mudamos para a pasta DATABASE onde o script correto está
  const scriptPath = 'c:/Users/Usuario/Desktop/TeleFluxo_Instalador/database/extrator_vendas.py';

  console.log("🔄 Iniciando atualização de vendas via Python...");

  exec(`"${pythonPath}" "${scriptPath}"`, (error: any, stdout: any, stderr: any) => {
    if (error) {
        console.error("❌ Erro ao rodar script Python:", stderr);
        return res.status(500).json({ error: stderr });
    }
    console.log("✅ Script Python finalizado:", stdout);
    res.json({ message: "Vendas atualizadas com sucesso!" });
  });
});

// =======================================================
// ROTA /sellers-kpi (O Front-end chama essa!)
// =======================================================
const handleSellersKpi = async (req: Request, res: Response) => {
  try {
    if (!fs.existsSync(GLOBAL_DB_PATH)) {
      return res.json([]);
    }

    const userId = String(req.query.userId || "");
    const user: any = await prisma.user.findUnique({ where: { id: userId } });

    const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
                await ensureVendedoresInsuranceColumns(db);

    const baseSelect = `
      SELECT
        loja,
        vendedor,
        fat_atual,
        fat_atual AS faturamento,
        tendencia,
        fat_anterior,
        fat_anterior AS mes_anterior,
        crescimento,
        pct_acessorios,
        conv_peliculas,
        seguros,
        pct_seguro,
        qtd_seguros,
        qtd_produtos_com_seguro,
        pa,
        ticket,
        ticket AS ticket_medio,
        qtd,
        regiao,
        rs_aparelho,
        rs_acessorio,
        rs_tablet,
        rs_wearable
      FROM vendedores
    `;

    let query = `${baseSelect} ORDER BY fat_atual DESC, vendedor ASC`;
    let params: any[] = [];

    const normalizedKpiRole =
    normStore(user?.role);

    const kpiNetworkRoles = [
      'CEO',
      'DIRETOR',
      'DIRETORIA',
      'ADM',
      'ADMIN',
      'GESTOR',
      'SOCIO',
      'SÓCIO',
      'MASTER',
    ];

    const kpiStoreScopedRoles = [
      'LOJA',
      'VENDEDOR',
      'GERENTE LOJA',
      'GERENTE DE LOJA',
      'OPERADOR',
      'COLABORADOR',
    ];

    const kpiRoleIsStoreScoped =
      kpiStoreScopedRoles.some(
        (role) =>
          normalizedKpiRole === role ||
          normalizedKpiRole.includes(
            role
          )
      );

    const isPrivileged =
      Boolean(
        user &&
        !kpiRoleIsStoreScoped &&
        (
          kpiNetworkRoles.includes(
            normalizedKpiRole
          ) ||
          user.isAdmin
        )
      );

    if (!isPrivileged) {
      const allowedStores =
        getAllowedStoreNamesFromUser(
          user
        );

      if (allowedStores.length === 0) {
        await db.close();
        return res.json([]);
      }

      const placeholders = allowedStores.map(() => "?").join(", ");
      query = `${baseSelect} WHERE loja IN (${placeholders}) ORDER BY fat_atual DESC, vendedor ASC`;
      params = allowedStores;
    }

    const rows = await db.all(query, params);
    await db.close();

    return res.json(rows || []);
  } catch (e: any) {
    console.error("Erro /sellers-kpi:", e);
    return res.status(500).json({ error: e.message || "Erro ao buscar KPI de vendedores" });
  }
};

app.get('/sellers-kpi', handleSellersKpi);
app.get('/api/kpi-vendedores', handleSellersKpi);

// Aumentamos o limite para 50mb para aguentar o Excel
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.post(
  '/api/online-prices/analyze',
  uploadOnlinePrices.single('xlsx'),
  async (req: any, res: Response) => {
    return analisarPrecosOnlineController(req, res);
  }
);

app.get(
  '/api/online-prices/report/:fileName',
  async (req: any, res: Response) => {
    return baixarRelatorioPrecosOnlineController(req, res);
  }
);

// ============================================================
// ⚠️ ROTA DO HISTÓRICO ANUAL OTIMIZADA - COM FILTRO DE PERÍODO
// ============================================================
app.get('/sales_anuais', async (req, res) => {
  let db: any;

  try {
    const userId = String(req.query.userId || '');
    const startDateRaw = String(req.query.startDate || '').trim();
    const endDateRaw = String(req.query.endDate || '').trim();

    const securityFilter = await getSalesFilter(userId, 'vendas');

    const isValidIsoDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

    const startDate = isValidIsoDate(startDateRaw) ? startDateRaw : '';
    const endDate = isValidIsoDate(endDateRaw) ? endDateRaw : '';

    let dateFilter = '';

    if (startDate && endDate) {
      dateFilter = ` AND data_emissao >= '${startDate}' AND data_emissao <= '${endDate}' `;
    } else if (startDate) {
      dateFilter = ` AND data_emissao >= '${startDate}' `;
    } else if (endDate) {
      dateFilter = ` AND data_emissao <= '${endDate}' `;
    }

    if (!fs.existsSync(ANUAL_DB_PATH)) {
      return res.json({ sales: [] });
    }

    db = await open({
      filename: ANUAL_DB_PATH,
      driver: sqlite3.Database,
    });

    const query = `
      SELECT
        MIN(data_emissao) as data_emissao,
        cnpj_empresa,
        loja,
        descricao,
        COALESCE(familia, 'OUTROS') as familia,
        COALESCE(regiao, '') as regiao,
        SUM(COALESCE(total_liquido, 0)) as total_liquido,
        SUM(COALESCE(quantidade, 0)) as quantidade
      FROM vendas_anuais
      WHERE ${securityFilter}
        AND data_emissao IS NOT NULL
        ${dateFilter}
      GROUP BY
        cnpj_empresa,
        loja,
        descricao,
        COALESCE(familia, 'OUTROS'),
        COALESCE(regiao, '')
      HAVING ABS(SUM(COALESCE(total_liquido, 0))) > 0.01
          OR ABS(SUM(COALESCE(quantidade, 0))) > 0.001
      ORDER BY data_emissao ASC
    `;

    console.log('🔍 Executando Query de Vendas Anuais:', {
      startDate,
      endDate,
    });

    const salesRaw = await db.all(query);

    return res.json({
      sales: normalizeKeys(salesRaw),
    });
  } catch (e: any) {
    console.error('Erro /sales_anuais:', e);

    return res.status(500).json({
      error: e.message || 'Erro ao buscar vendas anuais.',
    });
  } finally {
    if (db) {
      await db.close().catch(() => undefined);
    }
  }
});

// 🛒 ROTA DE SINCRONIZAÇÃO DE VENDAS (RECEBE DO PYTHON)
// ==========================================

app.post('/api/sync/vendas', async (req, res) => {
    const dados = req.body;
    const reset = req.query.reset === 'true';

    if (!Array.isArray(dados)) {
        return res.status(400).json({ error: "Formato inválido" });
    }

    let db: Awaited<ReturnType<typeof open>> | undefined;
    try {
        db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        await db.exec("BEGIN TRANSACTION");

        // SEGREDO AQUI: O DROP TABLE apaga a tabela antiga para recriar com a nova coluna "familia"
        if (reset) {
            await db.exec("DROP TABLE IF EXISTS vendas");
        }

        // Cria a tabela garantindo que a coluna familia exista
        await db.exec(`
            CREATE TABLE IF NOT EXISTS vendas (
                data_emissao TEXT,
                nome_vendedor TEXT,
                descricao TEXT,
                quantidade REAL,
                total_liquido REAL,
                cnpj_empresa TEXT,
                regiao TEXT,
                familia TEXT
            )
        `);

        // Ensina o servidor a inserir a familia
        const stmt = await db.prepare(`
            INSERT INTO vendas (data_emissao, nome_vendedor, descricao, quantidade, total_liquido, cnpj_empresa, regiao, familia)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        try {
          for (const item of dados) {
            await stmt.run(
                item.data_emissao,
                item.nome_vendedor,
                item.descricao,
                item.quantidade,
                item.total_liquido,
                item.cnpj_empresa,
                item.regiao,
                item.familia || 'OUTROS' // Salva a categoria enviada pelo Python
            );
          }
        } finally {
          await stmt.finalize();
        }
        if (reset || dados.length > 0) {
            await db.exec(`
                CREATE TABLE IF NOT EXISTS telefluxo_sync_vendas (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    atualizado_em TEXT NOT NULL
                );
                INSERT INTO telefluxo_sync_vendas (id, atualizado_em)
                VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                ON CONFLICT(id) DO UPDATE SET atualizado_em = excluded.atualizado_em;
            `);
        }
        await db.exec("COMMIT");

        res.json({ success: true, gravados: dados.length });
    } catch (e: any) {
        if (db) await db.exec("ROLLBACK").catch(() => undefined);
        console.error("Erro Sync Vendas:", e);
        res.status(500).json({ error: e.message });
    } finally {
        if (db) await db.close().catch(() => undefined);
    }
});

// ============================================================
// ⚠️ [NOVO] ROTAS DE SYNC ANUAL (Para o Python enviar os lotes)
// ============================================================

// 1. Recebe Lotes de Vendas Anuais
app.post('/api/sync/vendas_anuais', async (req, res) => {
  const dados = req.body;
  const shouldReset = req.query.reset !== 'false';

  if (!dados || !Array.isArray(dados)) {
    return res.status(400).json({ error: "Formato inválido." });
  }

  const fixDate = (d: string) => {
    if (!d) return null;
    if (d.includes('/')) {
      const parts = d.split('/');
      if (parts.length === 3) return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return d;
  };

  try {
    await enqueueWrite(() => new Promise<void>((resolve, reject) => {
      const db = new sqlite3.Database(ANUAL_DB_PATH);
      db.configure("busyTimeout", 15000);

      db.serialize(() => {
        db.run("PRAGMA journal_mode=WAL;");
        db.run("PRAGMA synchronous=NORMAL;");
        db.run("BEGIN IMMEDIATE TRANSACTION");

        const preQuery = shouldReset ? "DELETE FROM vendas_anuais" : "SELECT 1";

        db.run(preQuery, (err) => {
          if (err) {
            db.run("ROLLBACK", () => db.close(() => reject(err)));
            return;
          }

          const stmt = db.prepare(`
            INSERT INTO vendas_anuais (
              data_emissao,
              ano,
              mes,
              loja,
              cnpj_empresa,
              nome_vendedor,
              descricao,
              familia,
              regiao,
              quantidade,
              total_liquido
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

          for (const item of dados) {
            const data = fixDate(item.data_emissao);
            const ano = data ? Number(String(data).slice(0, 4)) : null;
            const mes = data ? Number(String(data).slice(5, 7)) : null;

            stmt.run(
              data,
              ano,
              mes,
              item.loja || null,
              item.cnpj_empresa || null,
              item.nome_vendedor || null,
              item.descricao || null,
              item.familia || 'OUTROS',
              item.regiao || null,
              Number(item.quantidade || 0),
              Number(item.total_liquido || 0)
            );
          }

          stmt.finalize((err2) => {
            if (err2) {
              db.run("ROLLBACK", () => db.close(() => reject(err2)));
              return;
            }

            db.run("COMMIT", (err3) => {
              if (err3) {
                db.run("ROLLBACK", () => db.close(() => reject(err3)));
                return;
              }

              db.close((err4) => {
                if (err4) return reject(err4);
                resolve();
              });
            });
          });
        });
      });
    }));

    res.json({ message: `Lote de Vendas Anuais Sincronizado (Reset: ${shouldReset})` });
  } catch (e: any) {
    console.error("Erro /api/sync/vendas_anuais:", e);
    res.status(500).json({ error: "Erro banco anual", details: e.message });
  }
});

// 2. Recebe Lotes de KPI Anuais (Vendedores)
app.post('/api/sync/vendedores_anuais', async (req, res) => {
    const dados = req.body;
    if (!dados || !Array.isArray(dados)) return res.status(400).json({ error: "Dados inválidos" });
    try {
      await enqueueWrite(() => new Promise<void>((resolve, reject) => {
        const db = new sqlite3.Database(GLOBAL_DB_PATH);
        db.configure("busyTimeout", 15000);
        db.serialize(() => {
          db.run("PRAGMA journal_mode=WAL;");
          db.run("BEGIN IMMEDIATE TRANSACTION");
          db.run("DELETE FROM vendedores_anuais", (err) => {
            if (err) { db.run("ROLLBACK", () => db.close(() => reject(err))); return; }
            const stmt = db.prepare(`
              INSERT INTO vendedores_anuais (
                loja, vendedor, fat_atual, tendencia, fat_anterior,
                crescimento, pa, ticket, qtd, regiao, pct_seguro, seguros
              ) VALUES (
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
              )
            `);
            for (const item of dados) {
              stmt.run(
                item.loja, item.vendedor, item.fat_atual, item.tendencia, item.fat_anterior,
                item.crescimento, item.pa, item.ticket, item.qtd, item.regiao, item.pct_seguro, item.seguros
              );
            }
            stmt.finalize((err2) => {
              if (err2) { db.run("ROLLBACK", () => db.close(() => reject(err2))); return; }
              db.run("COMMIT", (err3) => {
                if (err3) { db.run("ROLLBACK", () => db.close(() => reject(err3))); return; }
                db.close((err4) => { if (err4) return reject(err4); resolve(); });
              });
            });
          });
        });
      }));
      res.json({ message: "KPIs Anuais atualizados com sucesso!" });
    } catch (e: any) { res.status(500).json({ error: "Erro banco KPI Anual" }); }
});
// --- FIM DO BLOCO DE SINCRONIZAÇÃO ---

// Exige ANNUAL_SYNC_TOKEN no ambiente do Render e X-Annual-Sync-Token no Python.
app.post('/api/sync/seguros_anuais', async (req, res) => {
  const expectedToken = String(process.env.ANNUAL_SYNC_TOKEN || '').trim();
  const receivedToken = String(req.header('x-annual-sync-token') || '').trim();

  if (!expectedToken || !receivedToken) {
    return res.status(401).json({ error: 'Token de sincronização anual não configurado.' });
  }
  const expected = Buffer.from(expectedToken, 'utf8');
  const received = Buffer.from(receivedToken, 'utf8');
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    return res.status(403).json({ error: 'Token de sincronização inválido.' });
  }

  const dados = req.body;
  const shouldReset = req.query.reset === 'true';
  if (!Array.isArray(dados) || dados.length === 0 || dados.length > 500) {
    return res.status(400).json({ error: 'Envie de 1 a 500 seguros por lote.' });
  }

  // Rejeita dados inválidos ANTES de apagar os registros existentes.
  const validated: Array<{
    data_emissao: string; ano: number; mes: number; loja: string;
    cnpj_empresa: string; nome_vendedor: string; descricao: string;
    regiao: string; qtd: number; premio: number; nf: string;
  }> = [];

  for (const item of dados) {
    const date = String(item?.data_emissao || '').trim();
    const ano = Number(item?.ano);
    const mes = Number(item?.mes);
    const premio = Number(item?.premio);
    const qtd = Number(item?.qtd);
    const loja = String(item?.loja || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isInteger(ano) || !Number.isInteger(mes) || mes < 1 || mes > 12 ||
        Number(date.slice(0, 4)) !== ano || Number(date.slice(5, 7)) !== mes ||
        !Number.isFinite(premio) || !Number.isFinite(qtd) || !loja) {
      return res.status(400).json({ error: 'Lote contém data, loja, prêmio ou quantidade inválidos.' });
    }

    validated.push({
      data_emissao: date,
      ano, mes, loja,
      cnpj_empresa: String(item?.cnpj_empresa || '').replace(/\D/g, ''),
      nome_vendedor: String(item?.nome_vendedor || ''),
      descricao: String(item?.descricao || ''),
      regiao: String(item?.regiao || ''),
      qtd, premio,
      nf: String(item?.nf || ''),
    });
  }

  try {
    await enqueueWrite(async () => {
      const db = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });
      let transactionOpen = false;
      try {
        await db.exec('PRAGMA busy_timeout = 15000;');
        await db.exec('BEGIN IMMEDIATE TRANSACTION;');
        transactionOpen = true;
        if (shouldReset) await db.run('DELETE FROM seguros_anuais');
        const sql = `INSERT INTO seguros_anuais
          (data_emissao, ano, mes, loja, cnpj_empresa, nome_vendedor, descricao, regiao, qtd, premio, nf)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
        for (const item of validated) {
          await db.run(sql, [
            item.data_emissao, item.ano, item.mes, item.loja, item.cnpj_empresa,
            item.nome_vendedor, item.descricao, item.regiao,
            item.qtd, item.premio, item.nf,
          ]);
        }
        await db.exec('COMMIT;');
        transactionOpen = false;
      } catch (error) {
        if (transactionOpen) await db.exec('ROLLBACK;').catch(() => undefined);
        throw error;
      } finally {
        await db.close();
      }
    });
    return res.json({ ok: true, registros: validated.length, reset: shouldReset });
  } catch (error: any) {
    console.error('Erro /api/sync/seguros_anuais:', error);
    return res.status(500).json({ error: 'Falha ao sincronizar seguros anuais.' });
  }
});

app.post('/api/sync/vendas_anuais_raw', async (req, res) => {
  const dados = req.body;
  const shouldReset = req.query.reset !== 'false';

  if (!dados || !Array.isArray(dados)) {
    return res.status(400).json({ error: "Formato inválido." });
  }

  try {
    await enqueueWrite(() => new Promise<void>((resolve, reject) => {
      const db = new sqlite3.Database(ANUAL_DB_PATH);
      db.configure("busyTimeout", 15000);

      db.serialize(() => {
        db.run("PRAGMA journal_mode=WAL;");
        db.run("BEGIN IMMEDIATE TRANSACTION");

        const preQuery = shouldReset ? "DELETE FROM vendas_anuais_raw" : "SELECT 1";

        db.run(preQuery, (err) => {
          if (err) {
            db.run("ROLLBACK", () => db.close(() => reject(err)));
            return;
          }

          const stmt = db.prepare(`
            INSERT INTO vendas_anuais_raw (
              nota_fiscal,
              cancelado,
              tipo_transacao,
              natureza_operacao,
              data_emissao,
              nome_vendedor,
              codigo_produto,
              referencia,
              descricao,
              categoria,
              imei,
              quantidade,
              total_liquido,
              qtd_real,
              total_real,
              categoria_real,
              loja,
              regiao,
              ano,
              mes,
              cnpj_empresa
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

          for (const item of dados) {
            stmt.run(
              item.nota_fiscal || null,
              item.cancelado || null,
              item.tipo_transacao || null,
              item.natureza_operacao || null,
              item.data_emissao || null,
              item.nome_vendedor || null,
              item.codigo_produto || null,
              item.referencia || null,
              item.descricao || null,
              item.categoria || null,
              item.imei || null,
              Number(item.quantidade || 0),
              Number(item.total_liquido || 0),
              (
                item.qtd_real === null ||
                item.qtd_real === undefined ||
                String(item.qtd_real).trim() === ''
                  ? null
                  : Number(item.qtd_real)
              ),
              Number(item.total_real || 0),
              item.categoria_real || null,
              item.loja || null,
              item.regiao || null,
              Number(item.ano || 0),
              Number(item.mes || 0),
              item.cnpj_empresa || null
            );
          }

          stmt.finalize((err2) => {
            if (err2) {
              db.run("ROLLBACK", () => db.close(() => reject(err2)));
              return;
            }

            db.run("COMMIT", (err3) => {
              if (err3) {
                db.run("ROLLBACK", () => db.close(() => reject(err3)));
                return;
              }

              db.close((err4) => {
                if (err4) return reject(err4);
                resolve();
              });
            });
          });
        });
      });
    }));

    res.json({ message: `Lote de Vendas Anuais RAW sincronizado (Reset: ${shouldReset})` });
  } catch (e: any) {
    console.error("Erro /api/sync/vendas_anuais_raw:", e);
    res.status(500).json({ error: "Erro banco anual RAW", details: e.message });
  }
});

// ==========================================
// ROTA FALTANTE: LISTAR LOJAS PARA CADASTRO
// ==========================================
app.get('/external-stores', async (req, res) => {
    // Se o banco estiver vazio (deploy novo), retorna a lista fixa do código
    if (!fs.existsSync(GLOBAL_DB_PATH)) { 
        return res.json(Object.values(LOJAS_MAP_GLOBAL).sort()); 
    }

    const db = new sqlite3.Database(GLOBAL_DB_PATH);
    const sql = `SELECT DISTINCT CNPJ_EMPRESA as cnpj FROM vendas WHERE CNPJ_EMPRESA IS NOT NULL`;

    db.all(sql, [], (err, rows: any[]) => {
        db.close();
        
        // Se der erro ou não tiver vendas ainda, usa a lista fixa (Backup Seguro)
        if (err || !rows || rows.length === 0) {
            return res.json(Object.values(LOJAS_MAP_GLOBAL).sort());
        }

        // Tenta pegar do banco, mas se falhar, garante com a lista global
        const storeNames = rows.map((r: any) => {
            const cleanCnpj = String(r.cnpj).replace(/\D/g, '').trim();
            return LOJAS_MAP_GLOBAL[cleanCnpj] || null;
        });

        const uniqueStores = [...new Set(storeNames.filter((name: any) => name !== null))];
        uniqueStores.sort();

        // Se a lista do banco vier vazia, manda a completa
        if (uniqueStores.length === 0) {
            return res.json(Object.values(LOJAS_MAP_GLOBAL).sort());
        }

        res.json(uniqueStores);
    });
});

// ROTA: TABELA DE PREÇOS (COM TRADUÇÃO DE CATEGORIA)
app.get('/price-table', async (req, res) => {
    try {
        const { category } = req.query;
        
        const whereClause: any = {};

        // --- AQUI ESTÁ A CORREÇÃO MÁGICA ---
        if (category) {
             const cat = String(category);
             
             if (cat === 'Aparelhos') {
                 whereClause.category = 'Tabela Aparelhos';
             } 
             else if (cat === 'Obsoletos') {
                 whereClause.category = 'Tabela Obsoletos';
             } 
             else if (cat === 'Acessorios') {
                 // O Python salva como "Tabela Acessorios" (sem acento no código python)
                 whereClause.category = 'Tabela Acessorios'; 
             }
             else {
                 // Caso venha algo diferente, tenta buscar direto
                 whereClause.category = cat;
             }
        }
        // ------------------------------------
        
        const prices = await prisma.priceTable.findMany({
            where: whereClause,
            orderBy: [
                { highlight: 'desc' }, // Destaques primeiro
                { model: 'asc' }       // Ordem alfabética
            ]
        });
        
        res.json(prices);
    } catch (e) {
        console.error("Erro rota price-table:", e);
        res.status(500).json({ error: "Erro ao buscar preços" });
    }
});

// ==========================================
// MÓDULO DE COMPRAS (VERSÃO CORRIGIDA E SIMPLIFICADA)
// ==========================================

// 1. Rota de Escrita (Sync) - Sem WAL, Sem Transações complexas
app.post('/api/sync/compras', async (req, res) => {
    let dbConn;
    try {
        const { compras } = req.body;
        if (!compras || !Array.isArray(compras)) return res.status(400).json({ error: "Dados inválidos" });

        // Abre conexão direta
        dbConn = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        
        // Garante tabela
        await dbConn.exec(`CREATE TABLE IF NOT EXISTS compras (id INTEGER PRIMARY KEY AUTOINCREMENT, descricao TEXT, regiao TEXT, qtd_total INTEGER, previsao_info TEXT, data_atualizacao DATETIME DEFAULT CURRENT_TIMESTAMP)`);

        // Limpa tudo
        await dbConn.run('DELETE FROM compras'); 
        
        // Prepara inserção
        const stmt = await dbConn.prepare('INSERT INTO compras (descricao, regiao, qtd_total, previsao_info) VALUES (?, ?, ?, ?)');
        
        let inseridos = 0;
        for (const c of compras) {
            const desc = c.descricao || "N/D";
            const reg = c.regiao || "OUTROS";
            const qtd = Number(c.qtd) || 0;
            const prev = JSON.stringify(c.previsao || {});
            
            await stmt.run(desc, reg, qtd, prev);
            inseridos++;
        }
        
        await stmt.finalize();
        
        // VERIFICAÇÃO FINAL (O "Dedo-Duro")
        const count = await dbConn.get('SELECT count(*) as total FROM compras');
        
        await dbConn.close(); // Fecha para garantir gravação no disco
        
        console.log(`📦 Sincronização finalizada. Itens no banco: ${count.total}`);
        
        res.json({ 
            message: "Sincronização concluída", 
            enviados: compras.length, 
            gravados: count.total // O Python vai mostrar isso
        });

    } catch (error: any) {
        console.error("❌ Erro no backend:", error);
        res.status(500).json({ error: error.message });
    }
});

// 2. Rota de Leitura (Frontend)
app.get('/purchases', async (req, res) => {
    try {
        // Abre conexão nova para garantir leitura atualizada
        const dbConn = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        const compras = await dbConn.all('SELECT * FROM compras');
        await dbConn.close();
        res.json(compras);
    } catch (error) {
        res.status(500).json({ error: "Erro ao ler compras" });
    }
});

function bestflowDigits(value: any): string {
  return String(value ?? '')
    .replace(/\D/g, '')
    .slice(0, 14);
}

async function ensureBestflowTable(db: any) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS resumo_diario (
      data TEXT NOT NULL,
      cnpj14 TEXT NOT NULL,
      loja TEXT NOT NULL,
      entradas INTEGER NOT NULL DEFAULT 0,
      saidas INTEGER NOT NULL DEFAULT 0,
      qtd_vendida REAL NOT NULL DEFAULT 0,
      valor_vendido REAL NOT NULL DEFAULT 0,
      conversao REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (data, cnpj14)
    )
  `);

  const columns = await db.all(`
    PRAGMA table_info(resumo_diario)
  `);

  const names = new Set(
    (columns || []).map(
      (row: any) => String(row.name || '').toLowerCase()
    )
  );

  if (!names.has('qtd_vendida')) {
    await db.exec(`
      ALTER TABLE resumo_diario
      ADD COLUMN qtd_vendida REAL NOT NULL DEFAULT 0
    `);
  }

  if (!names.has('valor_vendido')) {
    await db.exec(`
      ALTER TABLE resumo_diario
      ADD COLUMN valor_vendido REAL NOT NULL DEFAULT 0
    `);
  }

  if (!names.has('conversao')) {
    await db.exec(`
      ALTER TABLE resumo_diario
      ADD COLUMN conversao REAL NOT NULL DEFAULT 0
    `);
  }
}


async function refreshBestflowSalesLink(bestflowDb: any) {
  if (!fs.existsSync(GLOBAL_DB_PATH)) {
    return;
  }

  const range = await bestflowDb.get(`
    SELECT
      MIN(data) AS min_data,
      MAX(data) AS max_data
    FROM resumo_diario
  `);

  if (!range?.min_data || !range?.max_data) {
    return;
  }

  const salesDb = await open({
    filename: GLOBAL_DB_PATH,
    driver: sqlite3.Database
  });

  try {
    const salesRows = await salesDb.all(
      `
      SELECT
        substr(data_emissao, 1, 10) AS data,
        cnpj_empresa,
        SUM(COALESCE(quantidade, 0)) AS qtd_vendida,
        SUM(COALESCE(total_liquido, 0)) AS valor_vendido
      FROM vendas
      WHERE substr(data_emissao, 1, 10) >= ?
        AND substr(data_emissao, 1, 10) <= ?
      GROUP BY
        substr(data_emissao, 1, 10),
        cnpj_empresa
      `,
      [
        String(range.min_data),
        String(range.max_data)
      ]
    );

    const salesMap =
      new Map<string, { qtd: number; valor: number }>();

    for (const row of salesRows || []) {
      const data =
        String(row.data || '').slice(0, 10);

      const cnpj =
        bestflowDigits(row.cnpj_empresa);

      if (!data || !cnpj) {
        continue;
      }

      salesMap.set(
        `${data}|${cnpj}`,
        {
          qtd: Number(row.qtd_vendida || 0),
          valor: Number(row.valor_vendido || 0)
        }
      );
    }

    const flowRows = await bestflowDb.all(`
      SELECT
        data,
        cnpj14,
        entradas
      FROM resumo_diario
    `);

    const stmt = await bestflowDb.prepare(`
      UPDATE resumo_diario
      SET
        qtd_vendida = ?,
        valor_vendido = ?,
        conversao = ?
      WHERE data = ?
        AND cnpj14 = ?
    `);

    try {
      for (const row of flowRows || []) {
        const cnpj =
          bestflowDigits(row.cnpj14);

        const key =
          `${String(row.data || '').slice(0, 10)}|${cnpj}`;

        const sales =
          salesMap.get(key) || {
            qtd: 0,
            valor: 0
          };

        const entradas =
          Number(row.entradas || 0);

        const conversao =
          entradas > 0
            ? sales.qtd / entradas
            : 0;

        await stmt.run(
          sales.qtd,
          sales.valor,
          conversao,
          String(row.data || '').slice(0, 10),
          cnpj
        );
      }
    } finally {
      await stmt.finalize();
    }

  } finally {
    await salesDb
      .close()
      .catch(() => undefined);
  }
}


async function getAllowedBestflowCnpjs(
  userId: string
): Promise<string[] | null> {

  if (
    !userId ||
    userId === 'undefined' ||
    userId === 'null'
  ) {
    return null;
  }

  const user = await prisma.user.findUnique({
    where: {
      id: userId
    }
  });

  if (!user) {
    return [];
  }

  const superRoles = [
    'CEO',
    'DIRETOR',
    'ADM',
    'ADMIN',
    'GESTOR',
    'SÓCIO',
    'MASTER'
  ];

  if (
    user.isAdmin ||
    superRoles.includes(
      String(user.role || '').toUpperCase()
    )
  ) {
    return null;
  }

  if (
    !user.allowedStores ||
    !String(user.allowedStores).trim()
  ) {
    return [];
  }

  const stores =
    String(user.allowedStores)
      .split(',')
      .map((store) =>
        normStore(store)
      )
      .map((store) =>
        CORRECAO_NOMES_SERVER[store]
          ? normStore(
              CORRECAO_NOMES_SERVER[store]
            )
          : store
      );

  return Array.from(
    new Set(
      stores
        .map((store) =>
          getCnpjByName(store)
        )
        .filter(
          (cnpj): cnpj is string =>
            Boolean(cnpj)
        )
    )
  );
}


app.get('/api/bestflow', async (req, res) => {
  let dbConn: any;

  try {
    const userId =
      String(req.query.userId || '');

    const { startDate, endDate } =
      normalizeCurrentMonthRange(
        req.query.startDate,
        req.query.endDate
      );

    dbConn = await open({
      filename: BESTFLOW_DB_PATH,
      driver: sqlite3.Database
    });

    await ensureBestflowTable(dbConn);

    // Atualiza o vínculo CNPJ + data
    // com a base de vendas.
    await refreshBestflowSalesLink(dbConn);

    const allowedCnpjs =
      await getAllowedBestflowCnpjs(userId);

    if (
      Array.isArray(allowedCnpjs) &&
      allowedCnpjs.length === 0
    ) {
      return res.json([]);
    }

    let sql = `
      SELECT
        data,
        cnpj14,
        loja,
        entradas,
        saidas,
        qtd_vendida,
        valor_vendido,
        conversao
      FROM resumo_diario
      WHERE data >= ?
        AND data <= ?
    `;

    const params: any[] = [
      startDate,
      endDate
    ];

    if (Array.isArray(allowedCnpjs)) {
      const placeholders =
        allowedCnpjs
          .map(() => '?')
          .join(',');

      sql += `
        AND cnpj14 IN (${placeholders})
      `;

      params.push(...allowedCnpjs);
    }

    sql += `
      ORDER BY data ASC, loja ASC
    `;

    const dados =
      await dbConn.all(
        sql,
        params
      );

    res.json(dados || []);

  } catch (error: any) {

    console.error(
      'Erro Bestflow:',
      error
    );

    res.status(500).json({
      error:
        error?.message ||
        'Erro ao ler fluxo BestFlow.'
    });

  } finally {

    if (dbConn) {
      await dbConn
        .close()
        .catch(() => undefined);
    }
  }
});

// --- ROTA DE KPIS (TENDÊNCIA, SEGUROS) ---
app.get('/api/kpi-vendedores', async (req, res) => {
    try {
        const db = await open({ filename: SAMSUNG_DB_PATH, driver: sqlite3.Database });
        
        // Lendo DIRETAMENTE E APENAS da tabela 'vendedores' conforme solicitado
        const kpis = await db.all("SELECT * FROM vendedores");
        
        await db.close();
        res.json(normalizeKeys(kpis));
    } catch (error) {
        console.error("Erro KPI:", error);
        res.json([]);
    }
});

// --- ROTAS DE SINCRONIZAÇÃO (RECEBEM DADOS DO PYTHON) ---

// 1. Recebe BESTFLOW (Fluxo)
app.post('/api/sync/bestflow', async (req, res) => {
  let db: any;

  try {
    const dados = req.body;

    const shouldReset =
      String(req.query.reset || 'true') !== 'false';

    if (!Array.isArray(dados)) {
      return res.status(400).json({
        error: 'Dados inválidos. Envie uma lista.'
      });
    }

    const current =
      getCurrentMonthRange();

    const normalized =
      dados
        .map((row: any) => {

          const data =
            String(row?.data || '')
              .slice(0, 10);

          const cnpj14 =
            bestflowDigits(
              row?.cnpj14 ??
              row?.cnpj ??
              row?.idloja
            );

          // Nome oficial da loja pelo CNPJ
          const officialStore =
            LOJAS_MAP_GLOBAL[cnpj14];

          const loja =
            officialStore ||
            String(
              row?.loja ||
              row?.nome_loja ||
              ''
            )
              .trim()
              .toUpperCase();

          const entradas =
            Math.max(
              0,
              Math.round(
                Number(
                  row?.entradas || 0
                )
              )
            );

          const saidas =
            Math.max(
              0,
              Math.round(
                Number(
                  row?.saidas || 0
                )
              )
            );

          return {
            data,
            cnpj14,
            loja,
            entradas,
            saidas
          };
        })

        .filter((row: any) => {
          return (
            /^\d{4}-\d{2}-\d{2}$/.test(row.data) &&
            row.data >= current.startDate &&
            row.data <= current.endDate &&
            row.cnpj14.length === 14
          );
        });

    // IMPORTANTE:
    // se o BestFlow vier vazio,
    // não apaga o snapshot atual.
    if (normalized.length === 0) {
      return res.status(400).json({
        error:
          'Nenhum registro válido do mês corrente foi recebido. O snapshot atual foi preservado.',
        periodo: current
      });
    }

    db = await open({
      filename: BESTFLOW_DB_PATH,
      driver: sqlite3.Database
    });

    await ensureBestflowTable(db);

    await db.exec(
      'BEGIN TRANSACTION'
    );

    if (shouldReset) {
      await db.exec(
        'DELETE FROM resumo_diario'
      );
    }

    const stmt =
      await db.prepare(`
        INSERT INTO resumo_diario (
          data,
          cnpj14,
          loja,
          entradas,
          saidas,
          qtd_vendida,
          valor_vendido,
          conversao
        )
        VALUES (?, ?, ?, ?, ?, 0, 0, 0)

        ON CONFLICT(data, cnpj14)
        DO UPDATE SET
          loja = excluded.loja,
          entradas = excluded.entradas,
          saidas = excluded.saidas
      `);

    try {

      for (const row of normalized) {

        await stmt.run(
          row.data,
          row.cnpj14,
          row.loja,
          row.entradas,
          row.saidas
        );

      }

    } finally {
      await stmt.finalize();
    }

    await db.exec('COMMIT');

    // Depois de receber o BestFlow,
    // cruza imediatamente com vendas.
    await refreshBestflowSalesLink(db);

    const count =
      await db.get(`
        SELECT COUNT(*) AS total
        FROM resumo_diario
      `);

    console.log(
      `✅ BestFlow Sync: ${normalized.length} registros recebidos | ` +
      `snapshot: ${Number(count?.total || 0)} | ` +
      `reset=${shouldReset}`
    );

    res.json({
      success: true,

      gravados:
        normalized.length,

      totalSnapshot:
        Number(
          count?.total || 0
        ),

      ignoradosForaMes:
        Math.max(
          0,
          dados.length -
          normalized.length
        ),

      periodo:
        current
    });

  } catch (e: any) {

    if (db) {
      try {
        await db.exec('ROLLBACK');
      } catch {}
    }

    console.error(
      'Erro sync Bestflow:',
      e
    );

    res.status(500).json({
      error:
        e?.message ||
        'Erro ao sincronizar BestFlow.'
    });

  } finally {

    if (db) {
      await db
        .close()
        .catch(() => undefined);
    }
  }
});

// ==========================================
// 🛒 SINCRONIZAÇÃO DE VENDEDORES (Para o Python)
// ==========================================

app.post('/api/sync/vendedores', async (req, res) => {
  let db: any;

  try {
    const dados = req.body;
    const reset = String(req.query.reset || "true") !== "false";

    if (!Array.isArray(dados)) {
      return res.status(400).json({ error: "Dados inválidos" });
    }

    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    await db.exec("BEGIN TRANSACTION");

    if (reset) {
      await db.exec("DROP TABLE IF EXISTS vendedores");

      await db.exec(`
        CREATE TABLE vendedores (
          loja TEXT,
          cnpj_empresa TEXT,
          vendedor TEXT,
          fat_atual REAL,
          tendencia REAL,
          fat_anterior REAL,
          crescimento REAL,
          pa REAL,
          ticket REAL,
          qtd REAL,
          regiao TEXT,
          pct_seguro REAL,
          seguros REAL,
          qtd_seguros REAL DEFAULT 0,
          qtd_produtos_com_seguro REAL DEFAULT 0,
          pct_acessorios REAL,
          conv_peliculas REAL,
          rs_aparelho REAL,
          rs_acessorio REAL,
          rs_tablet REAL,
          rs_wearable REAL
        )
      `);
    } else {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS vendedores (
          loja TEXT,
          cnpj_empresa TEXT,
          vendedor TEXT,
          fat_atual REAL,
          tendencia REAL,
          fat_anterior REAL,
          crescimento REAL,
          pa REAL,
          ticket REAL,
          qtd REAL,
          regiao TEXT,
          pct_seguro REAL,
          seguros REAL,
          qtd_seguros REAL DEFAULT 0,
          qtd_produtos_com_seguro REAL DEFAULT 0,
          pct_acessorios REAL,
          conv_peliculas REAL,
          rs_aparelho REAL,
          rs_acessorio REAL,
          rs_tablet REAL,
          rs_wearable REAL
        )
      `);
    }

    await ensureVendedoresInsuranceColumns(db);

    const stmt = await db.prepare(`
      INSERT INTO vendedores (
        loja,
        cnpj_empresa,
        vendedor,
        fat_atual,
        tendencia,
        fat_anterior,
        crescimento,
        pa,
        ticket,
        qtd,
        regiao,
        pct_seguro,
        seguros,
        qtd_seguros,
        qtd_produtos_com_seguro,
        pct_acessorios,
        conv_peliculas,
        rs_aparelho,
        rs_acessorio,
        rs_tablet,
        rs_wearable
      )
      VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `);

    for (const item of dados) {
      await stmt.run(
        item.loja ?? null,
        item.cnpj_empresa ?? null,
        item.vendedor ?? null,
        Number(item.fat_atual ?? item.faturamento ?? 0),
        Number(item.tendencia ?? 0),
        Number(item.fat_anterior ?? item.mes_anterior ?? 0),
        Number(item.crescimento ?? 0),
        Number(item.pa ?? 0),
        Number(item.ticket ?? item.ticket_medio ?? 0),
        Number(item.qtd ?? 0),
        item.regiao ?? null,
        Number(item.pct_seguro ?? item.pct_seguros ?? 0),
        Number(item.seguros ?? 0),
        Number(
          item.qtd_seguros ?? 0
        ),
        Number(
          item.qtd_produtos_com_seguro ?? 0
        ),
        Number(item.pct_acessorios ?? 0),
        Number(item.conv_peliculas ?? 0),
        Number(item.rs_aparelho ?? 0),
        Number(item.rs_acessorio ?? 0),
        Number(item.rs_tablet ?? 0),
        Number(item.rs_wearable ?? 0)
      );
    }

    await stmt.finalize();
    await db.exec("COMMIT");

    const resumoSync = await db.get(`
      SELECT COUNT(*) as total, COUNT(DISTINCT loja) as lojas
      FROM vendedores
    `);

    console.log("SYNC /api/sync/vendedores -> reset:", reset);
    console.log("SYNC /api/sync/vendedores -> DB:", GLOBAL_DB_PATH);
    console.log("SYNC /api/sync/vendedores -> RESUMO:", resumoSync);

    await db.close();

    return res.json({ success: true, gravados: dados.length, reset });
  } catch (e: any) {
    if (db) {
      try { await db.exec("ROLLBACK"); } catch {}
      try { await db.close(); } catch {}
    }
    console.error("Erro sync Vendedores:", e);
    return res.status(500).json({ error: e.message });
  }
});

// --- ROTA DE RAIO-X (DEBUG) ---
app.get('/api/debug', async (req, res) => {
    try {
        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        
        // Conta quantos registros existem de verdade
        const totalVendas = await db.get("SELECT count(*) as total FROM vendas");
        const totalKPI = await db.get("SELECT count(*) as total FROM vendedores_kpi");
        
        // Pega as 3 primeiras vendas para conferir a data
        const amostra = await db.all("SELECT data_emissao, total_liquido FROM vendas LIMIT 3");

        await db.close();

        res.json({
            status: "Online",
            banco_vendas_existe: fs.existsSync(GLOBAL_DB_PATH),
            total_linhas_vendas: totalVendas?.total || 0,
            total_linhas_kpi: totalKPI?.total || 0,
            exemplo_datas_no_banco: amostra
        });
    } catch (e: any) {
        res.json({ erro: e.message });
    }
});

// --- FUNÇÃO AUXILIAR PARA CORRIGIR MAIÚSCULAS/MINÚSCULAS ---
const normalizeKeys = (rows: any[]) => {
    if (!rows || !Array.isArray(rows)) return [];
    return rows.map((row: any) => {
        const newRow: any = {};
        Object.keys(row).forEach(key => {
            newRow[key.toLowerCase()] = row[key];
        });
        return newRow;
    });
};


// 📦 PONTO DE PEDIDO 2.0 - GOOGLE SHEETS + VENDAS + ESTOQUE + PEDIDOS
// ==========================================

const PONTO_PEDIDO_SHEET_ID = '1D3BpE__wEiw48CmsMEfkQwMeeTzV13p45ZgKhgci4bA';
// ==========================================
const PONTO_PEDIDO_SHEET_URL =
  `https://docs.google.com/spreadsheets/d/${PONTO_PEDIDO_SHEET_ID}/edit?usp=sharing`;
const PONTO_PEDIDO_CACHE_MS = 5 * 60 * 1000;

type PontoPedidoWorkbookCache = {
  expiresAt: number;
  loadedAt: string;
  workbook: XLSX.WorkBook;
};

let pontoPedidoWorkbookCache: PontoPedidoWorkbookCache | null = null;

function pontoPedidoBrazilTodayIso(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());

  const values: Record<string, string> = {};
  parts.forEach((part) => {
    if (part.type !== 'literal') values[part.type] = part.value;
  });

  return `${values.year}-${values.month}-${values.day}`;
}

function pontoPedidoNormalizeHeader(value: any): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\u00A0/g, ' ')
    .replace(/[‐‑–—−]/g, '-')
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type PontoPedidoGeoScope =
  | 'STATE'
  | 'DF_GO_SEM_RIO_VERDE'
  | 'GO_SEM_RIO_VERDE'
  | 'RIO_VERDE_ONLY';

type PontoPedidoPlanningTabMeta = {
  id: string;
  label: string;
  category: string;
  state: string;
  stateLabel: string;
  geoScope: PontoPedidoGeoScope;
};

  // GO consulta a mesma relação de produtos de Brasília, mas com volumes
  // independentes de GO e sem Buriti Rio Verde. Não é uma aba física do Sheets.
  const PONTO_PEDIDO_GO_PREFIX = 'GO::';
  function pontoPedidoPhysicalSheet(value: string): string {
    return value.startsWith(PONTO_PEDIDO_GO_PREFIX)
      ? value.slice(PONTO_PEDIDO_GO_PREFIX.length)
      : value;
  }
  function pontoPedidoAvailableTabNames(workbook: XLSX.WorkBook): string[] {
    const physical = workbook.SheetNames.filter(pontoPedidoIsPlanningSheet);
    const result = [...physical];
    const explicitGo = (category: string) => physical.some((s) => {
      const text = pontoPedidoNormalizeHeader(s);
      return pontoPedidoPlanningTabMeta(s).category === category &&
        /\b(?:GO|GOIAS)\b/.test(text) && !text.includes('RIO VERDE');
    });
    for (const s of physical) {
      const meta = pontoPedidoPlanningTabMeta(s);
      if (meta.geoScope !== 'DF_GO_SEM_RIO_VERDE') continue;
      if (explicitGo(meta.category)) continue;
      result.push(`${PONTO_PEDIDO_GO_PREFIX}${s}`);
    }
    return result;
  }

  function pontoPedidoIsPlanningSheet(value: any): boolean {
    const normalized = pontoPedidoNormalizeHeader(pontoPedidoPhysicalSheet(String(value || '')));

    return (
      normalized.startsWith('APA') ||
      normalized.startsWith('API') ||
      normalized.startsWith('AP ') ||
      normalized.startsWith('TAB') ||
      normalized.startsWith('NOTEBOOK') ||
      normalized.startsWith('NOTE ') ||
      normalized.startsWith('NB ') ||
      normalized.startsWith('WEA') ||
      normalized.startsWith('ACE') ||
      normalized.startsWith('ACESS')
    );
}

function pontoPedidoPlanningTabMeta(value: any): PontoPedidoPlanningTabMeta {
  const raw = String(value || '').trim();

  if (raw.startsWith(PONTO_PEDIDO_GO_PREFIX)) {
    const base = pontoPedidoPlanningTabMeta(pontoPedidoPhysicalSheet(raw));
    return {
      ...base, id: raw, label: 'GOIÁS', state: 'GO',
      stateLabel: 'GO (SEM RIO VERDE)', geoScope: 'GO_SEM_RIO_VERDE',
    };
  }
  const normalized = pontoPedidoNormalizeHeader(raw);

  let state = 'OUTROS';
  let stateLabel = 'OUTROS';
  let label = raw;
  let geoScope: PontoPedidoGeoScope = 'STATE';

  if (normalized.includes('BRASILIA')) {
    state = 'DF';
    stateLabel = 'DF+GO';
    label = 'BRASÍLIA';
    geoScope = 'DF_GO_SEM_RIO_VERDE';
  } else if (normalized.includes('UBERLANDIA')) {
    state = 'MG';
    stateLabel = 'MINAS GERAIS';
    label = 'UBERLÂNDIA';
  } else if (normalized.includes('RIO VERDE')) {
    state = 'GO';
    stateLabel = 'RIO VERDE';
    label = 'RIO VERDE';
    geoScope = 'RIO_VERDE_ONLY';
  } else if (/\b(?:GO|GOIAS)\b/.test(normalized)) {
    state = 'GO';
    stateLabel = 'GO (SEM RIO VERDE)';
    label = 'GOIÁS';
    geoScope = 'GO_SEM_RIO_VERDE';
  } else if (normalized.includes('RECIFE')) {
    state = 'PE';
    stateLabel = 'PERNAMBUCO';
    label = 'RECIFE';
  } else if (normalized.includes('CABEDELO') || normalized.includes('MANAIRA') || normalized.includes('MANAIRA')) {
    state = 'PB';
    stateLabel = 'PARAÍBA';
    label = 'MANAÍRA (CABEDELO)';
  } else if (normalized.includes('FORTALEZA')) {
    state = 'CE';
    stateLabel = 'CEARÁ';
    label = 'FORTALEZA';
  }

  let category = 'APARELHOS';
  if (normalized.includes('WEAR') || normalized.includes('WATCH') || normalized.includes('BUDS')) {
        category = 'WEARABLES';
    } else if (normalized.includes('TABLET') || normalized.startsWith('TAB')) {
        category = 'TABLETS';
    } else if (normalized.includes('NOTEBOOK') || normalized.startsWith('NOTE ') || normalized.startsWith('NB ')) {
        category = 'NOTEBOOKS';
    } else if (normalized.includes('ACESS') || normalized.startsWith('ACE')) {
        category = 'ACESSÓRIOS';
    }

  return {
    id: raw,
    label,
    category,
    state,
    stateLabel,
    geoScope,
  };
}

function pontoPedidoPlanningTabLabel(value: any): string {
  return pontoPedidoPlanningTabMeta(value).label;
}

function pontoPedidoStateFromText(value: any): string {
  const normalized = pontoPedidoNormalizeHeader(value);
  if (!normalized) return '';

  if (normalized === 'CE' || normalized.includes('CEARA') || normalized.includes('FORTALEZA')) return 'CE';
  if (normalized === 'PB' || normalized.includes('PARAIBA') || normalized.includes('CABEDELO') || normalized.includes('MANAIRA') || normalized.includes('MANAIRA') || normalized.includes('JOAO PESSOA')) return 'PB';
  if (normalized === 'PE' || normalized.includes('PERNAMBUCO') || normalized.includes('RECIFE')) return 'PE';
  if (normalized === 'MG' || normalized.includes('MINAS GERAIS') || normalized.includes('UBERLANDIA') || normalized.includes('UBERABA')) return 'MG';
  if (normalized === 'GO' || normalized.includes('GOIAS') || normalized.includes('GOIANIA') || normalized.includes('FLAMBOYANT') || normalized.includes('PASSEIO DAS AGUAS') || normalized.includes('BURITI SHOPPING') || normalized.includes('PORTAL SHOPPING') || normalized.includes('SHOPPING SUL') || normalized.includes('RIO VERDE') || normalized.includes('ARAGUAIA') || normalized.includes('ANAPOLIS')) return 'GO';
  if (normalized === 'DF' || normalized.includes('PARTAGE') || normalized.includes('DISTRITO FEDERAL') || normalized.includes('BRASILIA') || normalized.includes('TAGUATINGA') || normalized.includes('CONJUNTO NACIONAL') || normalized.includes('PARK SHOPPING') || normalized.includes('JK SHOPPING') || normalized.includes('PATIO BRASIL') || normalized.includes('TERRACO') || normalized.includes('BOULEVARD') || normalized.includes('IGUATEMI SHOPPING')) return 'DF';
  return '';
}

function pontoPedidoStateFromSalesRow(row: any): string {
  const cnpj = String(row?.cnpj_empresa || row?.CNPJ_EMPRESA || '').replace(/\D/g, '');
  if (cnpj && LOJAS_MAP_GLOBAL[cnpj]) {
    const byStore = pontoPedidoStateFromText(LOJAS_MAP_GLOBAL[cnpj]);
    if (byStore) return byStore;
  }

  return (
    pontoPedidoStateFromText(row?.loja || row?.LOJA) ||
    pontoPedidoStateFromText(row?.regiao || row?.REGIAO)
  );
}

function pontoPedidoIsRioVerdeText(value: any): boolean {
  const normalized = pontoPedidoNormalizeHeader(value);
  return normalized.includes('BURITI RIO VERDE');
}

function pontoPedidoIsRioVerdeSalesRow(row: any): boolean {
  const cnpj = String(row?.cnpj_empresa || row?.CNPJ_EMPRESA || '').replace(/\D/g, '');
  const mappedStore = cnpj && LOJAS_MAP_GLOBAL[cnpj]
    ? LOJAS_MAP_GLOBAL[cnpj]
    : '';

  return pontoPedidoIsRioVerdeText([
    mappedStore,
    row?.loja,
    row?.LOJA,
    row?.regiao,
    row?.REGIAO,
  ].filter(Boolean).join(' '));
}

function pontoPedidoMatchesGeoScope(
  rowState: string,
  isRioVerde: boolean,
  stateCode = '',
  geoScope: PontoPedidoGeoScope = 'STATE'
): boolean {
  if (geoScope === 'DF_GO_SEM_RIO_VERDE') {
    return rowState === 'DF' || (rowState === 'GO' && !isRioVerde);
  }

  if (geoScope === 'RIO_VERDE_ONLY') {
    return rowState === 'GO' && isRioVerde;
  }
  if (geoScope === 'GO_SEM_RIO_VERDE') {
    return rowState === 'GO' && !isRioVerde;
  }

  return !stateCode || rowState === stateCode;
}

function pontoPedidoProductKey(value: any): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\u00A0/g, ' ')
    .replace(/[‐‑–—−]/g, '-')
    .replace(/\bSAMSUNG\b/g, ' ')
    .replace(/\bSMARTPHONE\b/g, ' ')
    .replace(/\bCELULAR\b/g, ' ')
    .replace(/\bAPARELHO\b/g, ' ')
    .replace(/([A-Z]\d{2,3})\s*\+/g, '$1 PLUS ')
    .replace(/\bFAN\s+EDITION\b/g, ' FE ')
    .replace(/\bFE\s*\+/g, ' FEPLUS ')
    .replace(/\bFE\s+PLUS\b/g, ' FEPLUS ')
    .replace(/\bSEM\s+FIO\b/g, ' WIRELESS ')

    // Padroniza gerações Fold e Flip.
    // FOLD 8, FOLD-8 e FOLD8 passam a usar FOLD8.
    // FLIP 8, FLIP-8 e FLIP8 passam a usar FLIP8.
    .replace(/\b(FOLD|FLIP)[\s-]+(\d{1,2})\b/g, '$1$2')
    .replace(/\bSEM\s+FIO\b/g, ' WIRELESS ')
    // Normaliza nomes comerciais/ingleses de cores usados pela Samsung/Linx.
    // Isso evita perder vendas quando o Sheets usa "PRETO/AZUL/CINZA" e
    // a venda chega como "BLACK/NAVY/LIGHTGRAY/AWESOME ...".
    .replace(/\bAWESOME\b/g, ' ')
    .replace(/\bJET\s*BLACK\b/g, ' PRETO ')
    .replace(/\bJETBLACK\b/g, ' PRETO ')
    .replace(/\bLIGHT\s*GRAY\b/g, ' CINZA ')
    .replace(/\bLIGHTGRAY\b/g, ' CINZA ')
    .replace(/\bGRAPHITE\b/g, ' GRAFITE ')
    .replace(/\bBLACK\b/g, ' PRETO ')
    .replace(/\bWHITE\b/g, ' BRANCO ')
    .replace(/\bGRAY\b/g, ' CINZA ')
    .replace(/\bGREY\b/g, ' CINZA ')
    .replace(/\bNAVY\b/g, ' AZUL MARINHO ')
    .replace(/\bICE\s*BLUE\b/g, ' AZUL GELO ')
    .replace(/\bICEBLUE\b/g, ' AZUL GELO ')
    .replace(/\bCOBALT\b/g, ' COBALTO ')
    .replace(/\bBLUE\b/g, ' AZUL ')
    .replace(/\bMINT\b/g, ' VERDE ')
    .replace(/\bGREEN\b/g, ' VERDE ')
    .replace(/\bLAVENDER\b/g, ' LAVANDA ')
    .replace(/\bPURPLE\b/g, ' VIOLETA ')
    .replace(/\bVIOLET\b/g, ' VIOLETA ')
    .replace(/\bDARK\b/g, ' ESCURO ')
    .replace(/\bSILVER\b/g, ' PRATA ')
    .replace(/\bPINK\b/g, ' ROSA ')
    .replace(/\bGOLD\b/g, ' DOURADO ')
    .replace(/\bCREAM\b/g, ' CREME ')
    .replace(/\bRED\b/g, ' VERMELHO ')
    .replace(/(\d+)\s*(GB|TB)\b/g, '$1$2')
    .replace(/\b(4|5)\s*G\b/g, '$1G')
    .replace(/[^A-Z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pontoPedidoNetworkAgnosticKey(value: any): string {
  return pontoPedidoProductKey(value)
    .replace(/\b(?:4G|5G)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pontoPedidoAccessoryLikeKey(value: any): boolean {
  const key = pontoPedidoProductKey(value);
  return /\b(?:CAPA|PELICULA|CARREGADOR|CABO|ADAPTADOR|SUPORTE|CASE|PROTETOR|CARTEIRA|BATERIA|POWER BANK|POWERBANK|SMARTTAG|PROJETOR|FONE|BUDS|HEADPHONE|HEADSET)\b/.test(key);
}

type PontoPedidoModelSignature = {
  model: string;
  storage: string;
  network: string;
  variant: string;
};

function pontoPedidoModelSignature(value: any): PontoPedidoModelSignature {
  const key = pontoPedidoProductKey(value);
  const tokens = key.split(' ').filter(Boolean);

  const rawModel = tokens.find((token) =>
    /^(?:A\d{2,3}|S\d{2,3}|M\d{2,3}|F\d{2,3}|X\d{3,4}|R\d{3,4}|FOLD\d+|FLIP\d+|BOOK\d+)$/.test(token)
  ) || '';
  const model = rawModel && tokens.includes('TAB') ? `TAB:${rawModel}`
    : rawModel && tokens.includes('BOOK') ? `BOOK:${rawModel}` : rawModel;

  const storage =
    tokens.find((token) => /^\d+(?:GB|TB)$/.test(token)) || '';

  const network = tokens.includes('WIFI') || tokens.includes('WI') && tokens.includes('FI')
    ? 'WIFI' : tokens.find((token) => /^(?:4G|5G)$/.test(token)) || '';

  const variantOrder = ['FEPLUS', 'FE', 'ULTRA', 'PLUS', 'EDGE', 'LITE', 'FOLD', 'FLIP'];
  const variant =
    variantOrder.find((candidate) =>
      tokens.some((token) => token === candidate || token.startsWith(candidate))
    ) || '';

  return { model, storage, network, variant };
}

function pontoPedidoNormalizeIdentity(value: any): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .trim();
}

function pontoPedidoAccessorySpecTokens(value: any): Set<string> {
  let key = pontoPedidoProductKey(value);

  key = key
    .replace(/\b(\d+)\s+(\d{3})\s+MAH\b/g, '$1$2MAH')
    .replace(/\b(\d+)\s+(W|MAH|AH|MM|CM|M)\b/g, '$1$2')
    .replace(/\bUSB\s+C\b/g, 'USBC')
    .replace(/\bUSB\s+A\b/g, 'USBA')
    .replace(/\bTYPE\s+C\b/g, 'USBC');

  const specs = new Set<string>();
  key.split(' ').forEach((token) => {
    if (
      /^\d+(?:W|MAH|AH|MM|CM|M|GB|TB)$/.test(token) ||
      /^(?:USBC|USBA|LIGHTNING|WIRELESS|MAGNETICO|MAGNETICA)$/.test(token)
    ) {
      specs.add(token);
    }
  });

  return specs;
}

function pontoPedidoAccessoryCoreKey(value: any): string {
  const colorWords = new Set([
    'PRETO', 'BRANCO', 'AZUL', 'VERDE', 'CINZA', 'GRAFITE', 'LAVANDA',
    'VIOLETA', 'PRATA', 'ROSA', 'DOURADO', 'CREME', 'VERMELHO', 'BEGE',
    'COBALTO', 'MARINHO',
  ]);

  let key = pontoPedidoProductKey(value)
    .replace(/\b(\d+)\s+(\d{3})\s+MAH\b/g, '$1$2MAH')
    .replace(/\b(\d+)\s+(W|MAH|AH|MM|CM|M)\b/g, '$1$2')
    .replace(/\bUSB\s+C\b/g, 'USBC')
    .replace(/\bUSB\s+A\b/g, 'USBA')
    .replace(/\bTYPE\s+C\b/g, 'USBC');

  const specs = pontoPedidoAccessorySpecTokens(key);
  return key
    .split(' ')
    .filter((token) => token && !specs.has(token) && !colorWords.has(token))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pontoPedidoColorSpecificTokens(colorKey: string, baseKey: string): Set<string> {
  const base = new Set(
    pontoPedidoProductKey(baseKey)
      .split(' ')
      .filter(Boolean)
  );

  return new Set(
    pontoPedidoProductKey(colorKey)
      .split(' ')
      .filter((token) => token && !base.has(token))
  );
}

function pontoPedidoNumber(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  let raw = String(value)
    .replace(/\u00A0/g, ' ')
    .replace(/R\$/gi, '')
    .replace(/\s/g, '')
    .trim();

  if (!raw || raw === '-' || raw === '—') return 0;

  if (raw.includes(',')) {
    raw = raw.replace(/\./g, '').replace(',', '.');
  } else {
    raw = raw.replace(/[^0-9.-]/g, '');
  }

  const parsed = Number(raw.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function pontoPedidoSqlDateExpr(column: string): string {
  return `
    CASE
      WHEN TRIM(CAST(${column} AS TEXT)) LIKE '____-__-__%' THEN
        substr(TRIM(CAST(${column} AS TEXT)), 1, 10)
      WHEN TRIM(CAST(${column} AS TEXT)) LIKE '__/__/____%' THEN
        substr(TRIM(CAST(${column} AS TEXT)), 7, 4) || '-' ||
        substr(TRIM(CAST(${column} AS TEXT)), 4, 2) || '-' ||
        substr(TRIM(CAST(${column} AS TEXT)), 1, 2)
      ELSE substr(TRIM(CAST(${column} AS TEXT)), 1, 10)
    END
  `;
}

function pontoPedidoDateAddDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function pontoPedidoIsoWeek(dateInput: string | Date): { year: number; week: number } {
  const date =
    typeof dateInput === 'string'
      ? new Date(`${dateInput}T12:00:00Z`)
      : new Date(dateInput.getTime());

  const target = new Date(Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate()
  ));

  const day = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - day);

  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((target.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);

  return { year: target.getUTCFullYear(), week };
}

function pontoPedidoIsoWeekMonday(year: number, week: number): Date {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - jan4Day + 1 + (week - 1) * 7);
  monday.setUTCHours(12, 0, 0, 0);
  return monday;
}

function pontoPedidoFormatDateBr(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = date.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function pontoPedidoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function pontoPedidoWeekRefFromDate(date: Date) {
  const { year, week } = pontoPedidoIsoWeek(date);
  const monday = pontoPedidoIsoWeekMonday(year, week);

  // Ex.: W39/2026 = 20/09/2026 a 27/09/2026.
  const sundayStart = new Date(monday);
  sundayStart.setUTCDate(monday.getUTCDate() - 1);

  const sundayEnd = new Date(monday);
  sundayEnd.setUTCDate(monday.getUTCDate() + 6);

  const label = `W${String(week).padStart(2, '0')}`;

  return {
    year,
    week,
    key: `${year}-${label}`,
    label,
    displayLabel:
      `Semana ${label} de ${pontoPedidoFormatDateBr(sundayStart)} ` +
      `a ${pontoPedidoFormatDateBr(sundayEnd)}`,
    startDate: pontoPedidoDateOnly(sundayStart),
    endDate: pontoPedidoDateOnly(sundayEnd),
    monday,
    sundayStart,
    sundayEnd,
  };
}

function pontoPedidoWeekRefs(todayIso: string, count = 5) {
  const current = pontoPedidoIsoWeek(todayIso);
  const currentMonday = pontoPedidoIsoWeekMonday(
    current.year,
    current.week
  );

  return Array.from({ length: count }, (_, index) => {
    const monday = new Date(currentMonday);
    monday.setUTCDate(
      currentMonday.getUTCDate() + index * 7
    );
    return pontoPedidoWeekRefFromDate(monday);
  });
}

function pontoPedidoParseWeek(value: any, currentYear: number): { year: number; week: number; monday: Date } | null {
  const text = String(value ?? '').toUpperCase().trim();
  if (!text) return null;

  // Exemplos aceitos:
  // Shopping Recife 2_A_LJ_26W33
  // 26W33
  // W33 (assume o ano ISO atual)
  const match = text.match(/(?:(\d{2}|\d{4}))?W(\d{1,2})\s*$/i);
  if (!match) return null;

  const rawYear = match[1];
  const week = Number(match[2]);
  if (!Number.isFinite(week) || week < 1 || week > 53) return null;

  let year = currentYear;
  if (rawYear) {
    year = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
  }

  if (!Number.isFinite(year) || year < 2000 || year > 2200) return null;

  return {
    year,
    week,
    monday: pontoPedidoIsoWeekMonday(year, week),
  };
}

function pontoPedidoFindHeaderRow(rows: any[][], wanted: string[]): number {
  const wantedNormalized = wanted.map(pontoPedidoNormalizeHeader);

  let bestIndex = -1;
  let bestScore = 0;

  rows.slice(0, 30).forEach((row, index) => {
    const normalizedCells = (row || []).map(pontoPedidoNormalizeHeader);
    const score = wantedNormalized.reduce((sum, target) => {
      const found = normalizedCells.some(
        (cell) => Boolean(cell) && Boolean(target) &&
          (cell === target || cell.includes(target) || target.includes(cell))
      );
      return sum + (found ? 1 : 0);
    }, 0);

    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  });

  return bestScore >= 2 ? bestIndex : 0;
}

function pontoPedidoFindColumn(headers: any[], candidates: string[], fallback = -1): number {
  const normalizedHeaders = headers.map(pontoPedidoNormalizeHeader);
  const normalizedCandidates = candidates.map(pontoPedidoNormalizeHeader);

  for (const candidate of normalizedCandidates) {
    const exact = normalizedHeaders.findIndex((header) => header === candidate);
    if (exact >= 0) return exact;
  }

  for (const candidate of normalizedCandidates) {
    const partial = normalizedHeaders.findIndex(
      (header) => Boolean(header) && Boolean(candidate) &&
        (header.includes(candidate) || candidate.includes(header))
    );
    if (partial >= 0) return partial;
  }

  return fallback;
}

function pontoPedidoSheetRows(workbook: XLSX.WorkBook, sheetName: string): any[][] {
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) return [];

  // Garante que o índice 10 corresponda à coluna física K
  const range = XLSX.utils.decode_range(
    sheet['!ref'] || 'A1'
  );

  range.s.c = 0;
  range.s.r = 0;

  return XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    range,
    defval: '',
    blankrows: false,
    raw: false,
  }) as any[][];
}

async function pontoPedidoLoadWorkbook(forceRefresh = false): Promise<PontoPedidoWorkbookCache> {
  const now = Date.now();

  if (
    !forceRefresh &&
    pontoPedidoWorkbookCache &&
    pontoPedidoWorkbookCache.expiresAt > now
  ) {
    return pontoPedidoWorkbookCache;
  }

  let buffer: Buffer | null = null;
  let publicError = '';

  // 1) Tenta exportar diretamente. Funciona quando o Sheets está compartilhado
  //    para leitura por link.
  try {
    const exportUrl =
      `https://docs.google.com/spreadsheets/d/1D3BpE__wEiw48CmsMEfkQwMeeTzV13p45ZgKhgci4bA/export?format=xlsx`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    let response: globalThis.Response;

    try {
      response = await fetch(exportUrl, {
        redirect: 'follow',
        headers: { 'User-Agent': 'TeleFluxo/1.0' },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }

    if (response.ok) {
      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      const candidate = Buffer.from(await response.arrayBuffer());

      if (candidate.length > 1000 && !contentType.includes('text/html')) {
        buffer = candidate;
      } else {
        publicError = `Export público retornou conteúdo inválido (${contentType || 'sem content-type'}).`;
      }
    } else {
      publicError = `Export público retornou HTTP ${response.status}.`;
    }
  } catch (error: any) {
    publicError = error?.message || 'Falha no export público.';
  }

  // 2) Fallback usando a mesma conta Google já conectada ao TeleFluxo.
  //    Basta que o arquivo esteja compartilhado com essa conta.
  if (!buffer) {
    try {
      const exported = await drive.files.export(
          {
            fileId: PONTO_PEDIDO_SHEET_ID,
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          },
          {
            responseType: 'arraybuffer',
            timeout: 20000,
          }
        );

      buffer = Buffer.from(exported.data as ArrayBuffer);
    } catch (error: any) {
      throw new Error(
        `Não consegui ler o Google Sheets do Ponto de Pedido. ` +
        `Export público: ${publicError || 'indisponível'}. ` +
        `Drive conectado: ${error?.message || 'sem acesso ao arquivo'}.`
      );
    }
  }

  const workbook = XLSX.read(buffer, {
    type: 'buffer',
    cellDates: false,
    cellNF: false,
    cellText: true,
  });

  const planningTabs = pontoPedidoAvailableTabNames(workbook);
  if (!planningTabs.length) {
    throw new Error('A planilha foi carregada, mas nenhuma aba de Ponto de Pedido foi encontrada.');
  }

  const consolidated = workbook.SheetNames.find(
    (name) => pontoPedidoNormalizeHeader(name) === 'CONSOLIDADO PEDIDOS'
  );

  if (!consolidated) {
    throw new Error('A aba CONSOLIDADO_PEDIDOS não foi encontrada na planilha.');
  }

  pontoPedidoWorkbookCache = {
    expiresAt: now + PONTO_PEDIDO_CACHE_MS,
    loadedAt: new Date().toISOString(),
    workbook,
  };

  return pontoPedidoWorkbookCache;
}

type PontoPedidoSalesMetric = {
  descricao: string;
  key: string;
  productCode?: string;
  reference?: string;
  vendas15: number;
  vendas30: number;
  vendas45: number;
  vendas60: number;
  sources?: Array<{
    descricao: string;
    loja: string;
    cnpj: string;
    regiao: string;
    productCode: string;
    reference: string;
    vendas15: number;
    vendas30: number;
    vendas45: number;
    vendas60: number;
  }>;
};

async function pontoPedidoLoadSalesMetrics(
  todayIso: string,
  stateCode = '',
  geoScope: PontoPedidoGeoScope = 'STATE'
): Promise<PontoPedidoSalesMetric[]> {
  const start15 = pontoPedidoDateAddDays(todayIso, -14);
  const start30 = pontoPedidoDateAddDays(todayIso, -29);
  const start45 = pontoPedidoDateAddDays(todayIso, -44);
  const start60 = pontoPedidoDateAddDays(todayIso, -59);

  const combined = new Map<string, PontoPedidoSalesMetric>();
  const rawCoverage = new Set<string>();
  const annualCoverage = new Set<string>();
  const masterCache = new Map<string, any>();
  const reportedIssues = new Set<string>();

  const sourceDays = {
    raw: new Set<string>(),
    annual: new Set<string>(),
    monthly: new Set<string>(),
  };

  // Identifica o mesmo produto, na mesma loja e no mesmo dia.
  // Evita duplicidade entre as bases mensal e anual.
  const saleIdentity = (row: any): string => {
    const day = String(row.data_venda || '').slice(0, 10);
    const cnpj = String(row.cnpj_empresa || '').replace(/\D/g, '');
    const store =
      cnpj ||
      pontoPedidoNormalizeHeader(row.loja || row.regiao || '');
    const product = pontoPedidoProductKey(row.descricao);

    return `${day}|${store}|${product}`;
  };

  const inScope = (row: any): boolean =>
    Boolean(pontoPedidoProductKey(row.descricao)) &&
    pontoPedidoMatchesGeoScope(
      pontoPedidoStateFromSalesRow(row),
      pontoPedidoIsRioVerdeSalesRow(row),
      stateCode,
      geoScope
    );

  const addRows = async (rows: any[]) => {
    for (const row of rows) {
      const descricao = String(row.descricao || '').trim();
      const key = pontoPedidoProductKey(descricao);
      if (!key) continue;

      const productCode = String(row.codigo_produto || '').trim();
      const reference = String(row.referencia || '').trim();

      let masterResolution: any = null;

      if (productCode) {
        const masterKey = `${productCode}|${reference}|${descricao}`;

        if (!masterCache.has(masterKey)) {
          masterCache.set(
            masterKey,
            await resolveProductMaster({
              productCode,
              reference,
              description: descricao,
              source: 'PONTO_PEDIDO_VENDAS',
            })
          );
        }

        masterResolution = masterCache.get(masterKey);

        if (
          masterResolution &&
          masterResolution.status !== 'MASTER' &&
          !reportedIssues.has(masterKey)
        ) {
          reportedIssues.add(masterKey);

          await recordProductMasterIssue({
            source: 'PONTO_PEDIDO_VENDAS',
            productCode,
            reference,
            description: descricao,
            status:
              masterResolution.status === 'FALLBACK'
                ? 'FALLBACK'
                : masterResolution.status === 'AMBIGUOUS'
                  ? 'AMBIGUOUS'
                  : 'UNMAPPED',
            telefluxoCode: masterResolution.telefluxoCode,
            matchBy: masterResolution.matchBy,
            details: masterResolution.message,
          });
        }
      }

      let identityKey = masterResolution?.telefluxoCode
        ? `TF::${pontoPedidoNormalizeIdentity(
            masterResolution.telefluxoCode
          )}`
        : [
            key,
            pontoPedidoNormalizeIdentity(productCode),
            pontoPedidoNormalizeIdentity(reference),
          ].join('::');

      // Quando a base não possui código, somente associa
      // a um SKU detalhado se houver um único candidato.
      if (!productCode && !reference) {
        const sameDescription = Array.from(
          combined.entries()
        ).filter(([, item]) => item.key === key);

        if (sameDescription.length === 1 && sameDescription[0]) {
          identityKey = sameDescription[0][0];
        }
      }

      const target: PontoPedidoSalesMetric =
        combined.get(identityKey) || {
          descricao,
          key,
          productCode,
          reference,
          vendas15: 0,
          vendas30: 0,
          vendas45: 0,
          vendas60: 0,
          sources: [],
        };

      const vendas15 = pontoPedidoNumber(row.vendas15);
      const vendas30 = pontoPedidoNumber(row.vendas30);
      const vendas45 = pontoPedidoNumber(row.vendas45);
      const vendas60 = pontoPedidoNumber(row.vendas60);

      target.vendas15 += vendas15;
      target.vendas30 += vendas30;
      target.vendas45 += vendas45;
      target.vendas60 += vendas60;

      target.sources?.push({
        descricao,
        loja: String(row.loja || '').trim(),
        cnpj: String(row.cnpj_empresa || '').trim(),
        regiao: String(row.regiao || '').trim(),
        productCode,
        reference,
        vendas15,
        vendas30,
        vendas45,
        vendas60,
      });

      combined.set(identityKey, target);
    }
  };

  const processSource = async (
    rows: any[],
    higherPriority: Set<string>[],
    coverage: Set<string>,
    days: Set<string>
  ) => {
    const selected = rows
      .filter(inScope)
      .filter(
        (row) =>
          !higherPriority.some((used) =>
            used.has(saleIdentity(row))
          )
      );

    // Respeita também vendas calculadas como zero.
    for (const row of selected) {
      coverage.add(saleIdentity(row));
      days.add(String(row.data_venda).slice(0, 10));
    }

    await addRows(selected);
  };

  // =====================================================
  // 1. HISTÓRICO ANUAL — FONTE PRINCIPAL
  // =====================================================

  if (!fs.existsSync(ANUAL_DB_PATH)) {
    throw new Error(
      'Banco de vendas anuais não encontrado. ' +
      'Vendas 60 não pode ser calculado com segurança.'
    );
  }

  let annualDb: any;

  try {
    annualDb = await open({
      filename: ANUAL_DB_PATH,
      driver: sqlite3.Database,
    });

    const dateExpr = pontoPedidoSqlDateExpr('data_emissao');

    // Base anual detalhada
    const rawExists = await annualDb.get(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vendas_anuais_raw'"
    );

    if (rawExists?.name) {
      const rawRows = await annualDb.all(
        `
        SELECT
          ${dateExpr} AS data_venda,
          descricao,
          COALESCE(codigo_produto, '') AS codigo_produto,
          COALESCE(referencia, '') AS referencia,
          COALESCE(loja, '') AS loja,
          COALESCE(cnpj_empresa, '') AS cnpj_empresa,
          COALESCE(regiao, '') AS regiao,

          SUM(CASE WHEN ${dateExpr} >= ?
            THEN COALESCE(qtd_real, quantidade, 0)
            ELSE 0 END) AS vendas15,

          SUM(CASE WHEN ${dateExpr} >= ?
            THEN COALESCE(qtd_real, quantidade, 0)
            ELSE 0 END) AS vendas30,

          SUM(CASE WHEN ${dateExpr} >= ?
            THEN COALESCE(qtd_real, quantidade, 0)
            ELSE 0 END) AS vendas45,

          SUM(COALESCE(qtd_real, quantidade, 0)) AS vendas60

        FROM vendas_anuais_raw

        WHERE ${dateExpr} BETWEEN ? AND ?
          AND (
            cancelado IS NULL
            OR UPPER(TRIM(CAST(cancelado AS TEXT))) NOT IN
              ('S', 'SIM', 'TRUE', '1', 'CANCELADO', 'CANCELADA')
          )

        GROUP BY
          ${dateExpr},
          descricao,
          codigo_produto,
          referencia,
          loja,
          cnpj_empresa,
          regiao
        `,
        [start15, start30, start45, start60, todayIso]
      );

      await processSource(
        rawRows,
        [],
        rawCoverage,
        sourceDays.raw
      );
    }

    // Base anual consolidada: complementa o RAW.
    const annualExists = await annualDb.get(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vendas_anuais'"
);

// Verifica as colunas existentes no banco anual
const annualColumns = annualExists?.name
  ? new Set<string>(
      (
        await annualDb.all(
          'PRAGMA table_info("vendas_anuais")'
        )
      ).map((column: any) =>
        String(column.name || '').toLowerCase()
      )
    )
  : new Set<string>();

    // Confirma se a tabela possui vendas detalhadas por produto
    const annualHasProductDetail = [
      'data_emissao',
      'descricao',
      'quantidade',
      'loja',
      'cnpj_empresa',
      'regiao',
    ].every((name) => annualColumns.has(name));

    // Evita consultar uma tabela antiga incompatível
    if (annualExists?.name && !annualHasProductDetail) {
      console.warn(
        'Ponto de Pedido: tabela vendas_anuais sem detalhamento de produto; ignorada.'
      );
    }

    // Só consulta a base consolidada quando ela possui as colunas necessárias
    if (annualExists?.name && annualHasProductDetail) {
      const annualRows = await annualDb.all(
        `
        SELECT
          ${dateExpr} AS data_venda,
          descricao,
          '' AS codigo_produto,
          '' AS referencia,
          COALESCE(loja, '') AS loja,
          COALESCE(cnpj_empresa, '') AS cnpj_empresa,
          COALESCE(regiao, '') AS regiao,

          SUM(CASE WHEN ${dateExpr} >= ?
            THEN COALESCE(quantidade, 0)
            ELSE 0 END) AS vendas15,

          SUM(CASE WHEN ${dateExpr} >= ?
            THEN COALESCE(quantidade, 0)
            ELSE 0 END) AS vendas30,

          SUM(CASE WHEN ${dateExpr} >= ?
            THEN COALESCE(quantidade, 0)
            ELSE 0 END) AS vendas45,

          SUM(COALESCE(quantidade, 0)) AS vendas60

        FROM vendas_anuais

        WHERE ${dateExpr} BETWEEN ? AND ?

        GROUP BY
          ${dateExpr},
          descricao,
          loja,
          cnpj_empresa,
          regiao
        `,
        [start15, start30, start45, start60, todayIso]
      );

      await processSource(
        annualRows,
        [rawCoverage],
        annualCoverage,
        sourceDays.annual
      );
    }

    if (!rawExists?.name && !annualHasProductDetail) {
      throw new Error(
        'Não há vendas anuais detalhadas por produto. Verifique a sincronização RAW.'
      );
    }
  } catch (error) {
    console.error(
      'Ponto de Pedido: falha ao consultar vendas anuais:',
      error
    );
    throw error;
  } finally {
    if (annualDb) {
      await annualDb.close().catch(() => undefined);
    }
  }

  // =====================================================
  // 2. VENDAS MENSAIS — COMPLEMENTO
  // =====================================================

  let monthlyDb: any;

  try {
    monthlyDb = await open({
      filename: GLOBAL_DB_PATH,
      driver: sqlite3.Database,
    });

    const dateExpr = pontoPedidoSqlDateExpr('data_emissao');

    const monthlyRows = await monthlyDb.all(
      `
      SELECT
        ${dateExpr} AS data_venda,
        descricao,
        '' AS codigo_produto,
        '' AS referencia,
        '' AS loja,
        COALESCE(cnpj_empresa, '') AS cnpj_empresa,
        COALESCE(regiao, '') AS regiao,

        SUM(CASE WHEN ${dateExpr} >= ?
          THEN COALESCE(quantidade, 0)
          ELSE 0 END) AS vendas15,

        SUM(CASE WHEN ${dateExpr} >= ?
          THEN COALESCE(quantidade, 0)
          ELSE 0 END) AS vendas30,

        SUM(CASE WHEN ${dateExpr} >= ?
          THEN COALESCE(quantidade, 0)
          ELSE 0 END) AS vendas45,

        SUM(COALESCE(quantidade, 0)) AS vendas60

      FROM vendas

      WHERE ${dateExpr} BETWEEN ? AND ?

      GROUP BY
        ${dateExpr},
        descricao,
        cnpj_empresa,
        regiao
      `,
      [start15, start30, start45, start60, todayIso]
    );

    await processSource(
      monthlyRows,
      [rawCoverage, annualCoverage],
      new Set<string>(),
      sourceDays.monthly
    );
  } catch (error) {
    console.error(
      'Ponto de Pedido: falha ao consultar vendas mensais:',
      error
    );
    throw error;
  } finally {
    if (monthlyDb) {
      await monthlyDb.close().catch(() => undefined);
    }
  }

  // =====================================================
  // 3. DIAGNÓSTICO
  // =====================================================

  console.info('Ponto de Pedido - fontes Vendas 60:', {
    periodo: `${start60} a ${todayIso}`,
    rawDias: sourceDays.raw.size,
    anualDiasAdicionais: sourceDays.annual.size,
    mensalDiasAdicionais: sourceDays.monthly.size,
    vendas60: Array.from(combined.values()).reduce(
      (sum, item) => sum + item.vendas60,
      0
    ),
  });

  return Array.from(combined.values()).map((item) => ({
    ...item,
    vendas15: Math.max(0, item.vendas15),
    vendas30: Math.max(0, item.vendas30),
    vendas45: Math.max(0, item.vendas45),
    vendas60: Math.max(0, item.vendas60),
  }));
}

type PontoPedidoStockMetric = {
  descricao: string;
  key: string;
  productCode?: string;
  reference?: string;
  estoque: number;
  sources?: Array<{
    loja: string;
    descricao: string;
    productCode: string;
    reference: string;
    quantidade: number;
  }>;
};

async function pontoPedidoLoadStockMetrics(
  stateCode = '',
  geoScope: PontoPedidoGeoScope = 'STATE'
): Promise<PontoPedidoStockMetric[]> {
  const rows = await prisma.stock.findMany({
    where: { stockType: 'ESTOQUE' },
    select: {
      description: true,
      quantity: true,
      storeName: true,
      cnpj: true,
      productCode: true,
      reference: true,
    },
  });

  const map = new Map<string, PontoPedidoStockMetric>();
  // O estoque possui muitas linhas do mesmo SKU por loja/IMEI.
  // Evita consultar BASE_MESTRE e registrar pendência a cada unidade.
  const stockMasterCache = new Map<string, any>();
  const stockReportedIssues = new Set<string>();

  for (const row of rows as any[]) {
    const rowState = pontoPedidoStateFromSalesRow({
      cnpj_empresa: row.cnpj,
      loja: row.storeName,
    });
    const isRioVerde = pontoPedidoIsRioVerdeSalesRow({
      cnpj_empresa: row.cnpj,
      loja: row.storeName,
    });

    if (!pontoPedidoMatchesGeoScope(rowState, isRioVerde, stateCode, geoScope)) {
          continue;
        }
    const descricao = String(row.description || '').trim();
    const key = pontoPedidoProductKey(descricao);
        if (!key) continue;

    const productCode = String(row.productCode || '').trim();
    const reference = String(row.reference || '').trim();
    const masterKey = `${productCode}|${reference}|${descricao}`;
    if (productCode && !stockMasterCache.has(masterKey)) {
      stockMasterCache.set(masterKey, await resolveProductMaster({
        productCode, reference, description: descricao, source: 'PONTO_PEDIDO_ESTOQUE',
      }));
    }
    const masterResolution = productCode ? stockMasterCache.get(masterKey) : null;

    if (masterResolution && masterResolution.status !== 'MASTER' && !stockReportedIssues.has(masterKey)) {
      stockReportedIssues.add(masterKey);
      await recordProductMasterIssue({
        source: 'PONTO_PEDIDO_ESTOQUE',
        productCode,
        reference,
        description: descricao,
        status: masterResolution.status === 'FALLBACK'
          ? 'FALLBACK'
          : masterResolution.status === 'AMBIGUOUS'
            ? 'AMBIGUOUS'
            : 'UNMAPPED',
        telefluxoCode: masterResolution.telefluxoCode,
        matchBy: masterResolution.matchBy,
        details: masterResolution.message,
      });
    }

    const identityKey = masterResolution?.telefluxoCode
      ? `TF::${pontoPedidoNormalizeIdentity(masterResolution.telefluxoCode)}`
      : [
          key,
          pontoPedidoNormalizeIdentity(productCode),
          pontoPedidoNormalizeIdentity(reference),
        ].join('::');

    const current = map.get(identityKey) || {
      descricao,
      key,
      productCode,
      reference,
      estoque: 0,
      sources: [],
    };
    const quantidade = pontoPedidoNumber(row.quantity);
    current.estoque += quantidade;
    current.sources?.push({
      loja: String(row.storeName || '').trim(),
      descricao,
      productCode,
      reference,
      quantidade,
    });
    map.set(identityKey, current);
  }
  return Array.from(map.values()).map((item) => ({
    ...item,
    estoque: Math.max(0, item.estoque),
  }));
}

type PontoPedidoMetricMatchCandidate = {
  descricao: string;
  key: string;
  productCode: string;
  reference: string;
  score: number;
  reason: string;
};

type PontoPedidoMetricMatch<T> = {
  item: T | null;
  method: string;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
  ambiguous: boolean;
  candidates: PontoPedidoMetricMatchCandidate[];
};

type PontoPedidoMetricMatchOptions = {
  category?: string;
  aliases?: any[];
  accessorySiblingCount?: number;
};

function pontoPedidoMetricIdentityValues(item: any): Set<string> {
  return new Set(
    [item?.productCode, item?.reference]
      .map(pontoPedidoNormalizeIdentity)
      .filter(Boolean)
  );
}

function pontoPedidoAccessorySpecsCompatible(
  targetSpecs: Set<string>,
  candidateSpecs: Set<string>
): boolean {
  const dimensions = [
    /W$/,
    /MAH$/,
    /AH$/,
    /MM$/,
    /CM$/,
    /M$/,
    /GB$/,
    /TB$/,
    /^(?:USBC|USBA|LIGHTNING)$/,
    /^(?:WIRELESS)$/,
    /^(?:MAGNETICO|MAGNETICA)$/,
  ];

  for (const dimension of dimensions) {
    const target = Array.from(targetSpecs).filter((token) => dimension.test(token));
    const candidate = Array.from(candidateSpecs).filter((token) => dimension.test(token));

    if (target.length && candidate.length) {
      const overlap = target.some((token) => candidate.includes(token));
      if (!overlap) return false;
    }
  }

  return true;
}

function pontoPedidoSignificantTokens(value: any): string[] {
  const stopWords = new Set([
    'GALAXY', 'PARA', 'COM', 'SEM', 'DE', 'DA', 'DO', 'DAS', 'DOS', 'E',
    'THE', 'PRETO', 'BRANCO', 'AZUL', 'VERDE', 'CINZA', 'GRAFITE', 'LAVANDA',
    'VIOLETA', 'PRATA', 'ROSA', 'DOURADO', 'CREME', 'VERMELHO', 'BEGE',
    'COBALTO', 'MARINHO',
  ]);

  return pontoPedidoProductKey(value)
    .split(' ')
    .filter((token) => token.length >= 2 && !stopWords.has(token));
}

function pontoPedidoMetricMatch<T extends {
  key: string;
  descricao?: string;
  productCode?: string;
  reference?: string;
}>(
  metrics: T[],
  colorKey: string,
  baseKey: string,
  allowBaseFallback: boolean,
  allowNetworkFallback = false,
  options: PontoPedidoMetricMatchOptions = {}
): PontoPedidoMetricMatch<T> {
  const normalizedColor = pontoPedidoProductKey(colorKey);
  const normalizedBase = pontoPedidoProductKey(baseKey);
  const category = pontoPedidoNormalizeHeader(options.category || 'APARELHOS');
  const isAccessory = category === 'ACESSORIOS' || pontoPedidoAccessoryLikeKey(normalizedColor || normalizedBase);

  if (!normalizedColor && !normalizedBase) {
    return { item: null, method: 'EMPTY_KEY', confidence: 'NONE', ambiguous: false, candidates: [] };
  }

  const targetAliases = new Set(
    (options.aliases || [])
      .map(pontoPedidoNormalizeIdentity)
      .filter(Boolean)
  );

  const candidateView = (item: T, score: number, reason: string): PontoPedidoMetricMatchCandidate => ({
    descricao: String((item as any)?.descricao || ''),
    key: pontoPedidoProductKey(item.key),
    productCode: String((item as any)?.productCode || ''),
    reference: String((item as any)?.reference || ''),
    score,
    reason,
  });

  // Notebooks: exigem geração, variante, RAM, SSD e processador compatíveis.
  // Sem SKU ou informações suficientes, nunca escolhe um candidato ao acaso.
  const notebookTarget = parseNotebookIdentity(normalizedColor || normalizedBase);
  if (!isAccessory && notebookTarget) {
    const matched = matchNotebook(
      metrics, normalizedColor || normalizedBase,
      (item) => (item as any).descricao || item.key,
      Array.from(targetAliases),
      (item) => [String(item.productCode || ''), String(item.reference || '')],
    );
    return {
      item: matched.item,
      method: matched.item ? 'NOTEBOOK_SAFE_MATCH' : matched.ambiguous ? 'NOTEBOOK_AMBIGUOUS' : 'NOTEBOOK_NO_SAFE_MATCH',
      confidence: matched.item ? 'HIGH' : 'NONE',
      ambiguous: matched.ambiguous,
      candidates: matched.candidates.slice(0, 8).map((x) => candidateView(x, 70000, 'Notebook com especificações compatíveis')),
    };
  }

  // 1) Identificador explícito (Referência/Código/PROCV): prioridade máxima.
  if (targetAliases.size) {
    const expectedSignature = pontoPedidoModelSignature(normalizedColor || normalizedBase);
    const aliasMatches = metrics.filter((item) => {
      const identities = pontoPedidoMetricIdentityValues(item);
      if (!Array.from(targetAliases).some((alias) => identities.has(alias))) return false;
      if (isAccessory || !expectedSignature.model) return true;
      const actual = pontoPedidoModelSignature(item.key);
      return Boolean(actual.model) && actual.model === expectedSignature.model &&
        (!expectedSignature.storage || !actual.storage || actual.storage === expectedSignature.storage) &&
        expectedSignature.variant === actual.variant &&
        (!expectedSignature.network || !actual.network || expectedSignature.network === actual.network);
    });

    const onlyAliasMatch = aliasMatches.length === 1 ? aliasMatches[0] : undefined;
    if (onlyAliasMatch) {
      return {
        item: onlyAliasMatch,
        method: 'IDENTIFIER_EXACT',
        confidence: 'HIGH',
        ambiguous: false,
        candidates: [candidateView(onlyAliasMatch, 100000, 'Referência/código exato')],
      };
    }

    if (aliasMatches.length > 1) {
      const exactDescription = aliasMatches.filter(
        (item) => pontoPedidoProductKey(item.key) === normalizedColor
      );
      const onlyExactDescription = exactDescription.length === 1
        ? exactDescription[0]
        : undefined;

      if (onlyExactDescription) {
        return {
          item: onlyExactDescription,
          method: 'IDENTIFIER_AND_DESCRIPTION_EXACT',
          confidence: 'HIGH',
          ambiguous: false,
          candidates: [candidateView(onlyExactDescription, 110000, 'Identificador e descrição exatos')],
        };
      }

      return {
        item: null,
        method: 'IDENTIFIER_AMBIGUOUS',
        confidence: 'NONE',
        ambiguous: true,
        candidates: aliasMatches.slice(0, 8).map((item) => candidateView(item, 90000, 'Mesmo identificador em mais de um candidato')),
      };
    }
  }

  // 2) Descrição completa exata.
  const exactMatches = metrics.filter(
    (item) => pontoPedidoProductKey(item.key) === normalizedColor
  );

  const onlyExactMatch = exactMatches.length === 1 ? exactMatches[0] : undefined;
  if (onlyExactMatch) {
    return {
      item: onlyExactMatch,
      method: 'DESCRIPTION_EXACT',
      confidence: 'HIGH',
      ambiguous: false,
      candidates: [candidateView(onlyExactMatch, 80000, 'Descrição normalizada exata')],
    };
  }

  if (exactMatches.length > 1) {
    return {
      item: null,
      method: 'DESCRIPTION_AMBIGUOUS',
      confidence: 'NONE',
      ambiguous: true,
      candidates: exactMatches.slice(0, 8).map((item) => candidateView(item, 75000, 'Descrição exata repetida em mais de um SKU')),
    };
  }

  // 3) Acessórios: casamento por descrição, mas com proteção de especificações.
  if (isAccessory) {
    const targetSpecs = pontoPedidoAccessorySpecTokens(normalizedColor || normalizedBase);
    const targetCore = pontoPedidoAccessoryCoreKey(normalizedColor || normalizedBase);
    const targetTokens = pontoPedidoSignificantTokens(targetCore);
    const siblingCount = Math.max(1, Number(options.accessorySiblingCount || 1));

    const ranked = metrics
      .map((item) => {
        const itemKey = pontoPedidoProductKey(item.key);
        if (!itemKey) return null;

        const candidateSpecs = pontoPedidoAccessorySpecTokens(itemKey);
        if (!pontoPedidoAccessorySpecsCompatible(targetSpecs, candidateSpecs)) return null;
        if (targetSpecs.size > 0 && candidateSpecs.size === 0) return null;

        // Se existem vários acessórios irmãos (ex.: 15W, 25W e 45W), uma
        // descrição genérica sem a especificação não pode ser atribuída a um deles.
        if (siblingCount > 1 && targetSpecs.size > 0) {
          const hasTargetSpec = Array.from(targetSpecs).some((spec) => candidateSpecs.has(spec));
          if (!hasTargetSpec) return null;
        }

        const candidateCore = pontoPedidoAccessoryCoreKey(itemKey);
        const candidateTokens = pontoPedidoSignificantTokens(candidateCore);
        if (!candidateTokens.length || !targetTokens.length) return null;

        const candidateSet = new Set(candidateTokens);
        const overlap = targetTokens.filter((token) => candidateSet.has(token));
        const targetRatio = overlap.length / Math.max(1, targetTokens.length);
        const candidateRatio = overlap.length / Math.max(1, candidateTokens.length);
        const contains =
          candidateCore.includes(targetCore) ||
          targetCore.includes(candidateCore);

        if (!contains && targetRatio < 0.70 && candidateRatio < 0.80) return null;

        const specsMatched = Array.from(targetSpecs).filter((spec) => candidateSpecs.has(spec)).length;
        const score =
          (contains ? 30000 : 0) +
          Math.round(targetRatio * 10000) +
          Math.round(candidateRatio * 8000) +
          specsMatched * 6000 +
          Math.min(itemKey.length, 500);

        return {
          item,
          score,
          reason: specsMatched > 0
            ? 'Descrição compatível + especificações compatíveis'
            : 'Descrição compatível sem conflito de especificação',
        };
      })
      .filter(Boolean)
      .sort((a: any, b: any) => b.score - a.score) as Array<{ item: T; score: number; reason: string }>;

    if (!ranked.length) {
      return { item: null, method: 'ACCESSORY_NO_SAFE_MATCH', confidence: 'NONE', ambiguous: false, candidates: [] };
    }

    const top = ranked[0];
    if (!top) {
      return { item: null, method: 'ACCESSORY_NO_SAFE_MATCH', confidence: 'NONE', ambiguous: false, candidates: [] };
    }

    const second = ranked[1];
    const ambiguous = Boolean(second && Math.abs(top.score - second.score) < 1500);

    if (ambiguous) {
      return {
        item: null,
        method: 'ACCESSORY_AMBIGUOUS',
        confidence: 'NONE',
        ambiguous: true,
        candidates: ranked.slice(0, 8).map((entry) => candidateView(entry.item, entry.score, entry.reason)),
      };
    }

    return {
      item: top.item,
      method: 'ACCESSORY_DESCRIPTION_SAFE',
      confidence: targetSpecs.size ? 'HIGH' : 'MEDIUM',
      ambiguous: false,
      candidates: ranked.slice(0, 5).map((entry) => candidateView(entry.item, entry.score, entry.reason)),
    };
  }

  // 4) Aparelhos: NUNCA misturar FE / Plus / Ultra / Edge ou memória diferente.
  const baseSignature = pontoPedidoModelSignature(normalizedBase || normalizedColor);
  const coloredSignature = pontoPedidoModelSignature(normalizedColor);
  const targetSignature: PontoPedidoModelSignature = {
    ...baseSignature,
    network: coloredSignature.network || baseSignature.network,
    storage: coloredSignature.storage || baseSignature.storage,
    variant: coloredSignature.variant || baseSignature.variant,
    model: coloredSignature.model || baseSignature.model,
  };
  const colorTokens = pontoPedidoColorSpecificTokens(normalizedColor, normalizedBase);

  if (allowBaseFallback && normalizedBase) {
    const exactBase = metrics.filter(
      (item) => pontoPedidoProductKey(item.key) === normalizedBase
    );
    const onlyExactBase = exactBase.length === 1 ? exactBase[0] : undefined;
    if (onlyExactBase) {
      return {
        item: onlyExactBase,
        method: 'BASE_EXACT_UNIQUE',
        confidence: 'HIGH',
        ambiguous: false,
        candidates: [candidateView(onlyExactBase, 70000, 'Modelo-base exato e único na aba')],
      };
    }
  }

  if (targetSignature.model && targetSignature.storage) {
    const ranked = metrics
      .map((item) => {
        const itemKey = pontoPedidoProductKey(item.key);
        if (!itemKey || pontoPedidoAccessoryLikeKey(itemKey)) return null;

        const signature = pontoPedidoModelSignature(itemKey);
        if (
          signature.model !== targetSignature.model ||
          signature.storage !== targetSignature.storage ||
          signature.variant !== targetSignature.variant
        ) {
          return null;
        }

        if (
          signature.network &&
          targetSignature.network &&
          signature.network !== targetSignature.network
        ) {
          return null;
        }

        if (targetSignature.network && !signature.network) return null;
        if (
          signature.network !== targetSignature.network &&
          !allowNetworkFallback
        ) {
          return null;
        }

        const itemTokens = new Set(itemKey.split(' ').filter(Boolean));
        if (colorTokens.size > 0) {
          const allColorTokensPresent = Array.from(colorTokens).every((token) => itemTokens.has(token));
          if (!allColorTokensPresent) return null;
        }

        const overlap = normalizedColor
          .split(' ')
          .filter((token) => itemTokens.has(token))
          .length;

        const direct =
          itemKey.includes(normalizedColor) ||
          normalizedColor.includes(itemKey);

        const score =
          50000 +
          (direct ? 10000 : 0) +
          overlap * 250 +
          (signature.network === targetSignature.network ? 1500 : 0) +
          itemKey.length;

        return {
          item,
          score,
          reason: `Assinatura rígida ${targetSignature.model} ${targetSignature.variant || ''} ${targetSignature.storage} ${targetSignature.network || ''}`.replace(/\s+/g, ' ').trim(),
        };
      })
      .filter(Boolean)
      .sort((a: any, b: any) => b.score - a.score) as Array<{ item: T; score: number; reason: string }>;

    if (ranked.length) {
      const top = ranked[0];
      if (!top) {
        return {
          item: null,
          method: 'NO_SAFE_MATCH',
          confidence: 'NONE',
          ambiguous: false,
          candidates: [],
        };
      }

      const second = ranked[1];
      const ambiguous = Boolean(second && Math.abs(top.score - second.score) < 750);

      if (ambiguous) {
        return {
          item: null,
          method: 'DEVICE_AMBIGUOUS',
          confidence: 'NONE',
          ambiguous: true,
          candidates: ranked.slice(0, 8).map((entry) => candidateView(entry.item, entry.score, entry.reason)),
        };
      }

      return {
        item: top.item,
        method: 'DEVICE_SIGNATURE_STRICT',
        confidence: 'HIGH',
        ambiguous: false,
        candidates: ranked.slice(0, 5).map((entry) => candidateView(entry.item, entry.score, entry.reason)),
      };
    }
  }

  return {
    item: null,
    method: 'NO_SAFE_MATCH',
    confidence: 'NONE',
    ambiguous: false,
    candidates: [],
  };
}

function pontoPedidoMetricForModel<T extends {
  key: string;
  descricao?: string;
  productCode?: string;
  reference?: string;
}>(
  metrics: T[],
  colorKey: string,
  baseKey: string,
  allowBaseFallback: boolean,
  allowNetworkFallback = false,
  options: PontoPedidoMetricMatchOptions = {}
): T | null {
  return pontoPedidoMetricMatch(
    metrics,
    colorKey,
    baseKey,
    allowBaseFallback,
    allowNetworkFallback,
    options
  ).item;
}

type PontoPedidoOrderRow = {
  searchKey: string;
  materialCode: string;
  weekRaw: string;
  quantity: number;
  invoicedQuantity: number;
  state: string;
  isRioVerde: boolean;
  sourceText: string;
};

function pontoPedidoLoadOpenOrders(
  workbook: XLSX.WorkBook
): PontoPedidoOrderRow[] {

  const sheetName = workbook.SheetNames.find(
    (name) =>
      pontoPedidoNormalizeHeader(name) ===
      'CONSOLIDADO PEDIDOS'
  );

  if (!sheetName) {
    throw new Error(
      'Aba CONSOLIDADO_PEDIDOS não encontrada no Google Sheets.'
    );
  }

  const rows = pontoPedidoSheetRows(workbook, sheetName);

  if (!rows.length) {
    throw new Error(
      'A aba CONSOLIDADO_PEDIDOS está vazia.'
    );
  }

  const headerIndex = pontoPedidoFindHeaderRow(rows, [
    'SEMANA',
    'DESCRICAO',
    'PEDIDO FATURADO',
    'EM ABERTO',
    'UF'
  ]);

  const headers = rows[headerIndex] || [];

  if (
    pontoPedidoNormalizeHeader(headers[10]) !==
      'PEDIDO FATURADO' ||
    pontoPedidoNormalizeHeader(headers[11]) !==
      'EM ABERTO'
  ) {
    throw new Error(
      'Layout de CONSOLIDADO_PEDIDOS incompatível: ' +
      'esperadas K=PEDIDO FATURADO e L=EM ABERTO.'
    );
  }

  const result: PontoPedidoOrderRow[] = rows
    .slice(headerIndex + 1)
    .map((row) => {

      const quantity = pontoPedidoNumber(row?.[11]);

      const invoicedQuantity =
        pontoPedidoNumber(row?.[10]);

      const weekRaw = String(row?.[3] ?? '').trim();

      const description =
        String(row?.[8] ?? '').trim();

      const materialCode =
        pontoPedidoNormalizeIdentity(row?.[7]);

      const destination =
        String(row?.[12] ?? '').trim();

      const uf =
        String(row?.[13] ?? '').trim();

      const normalizedDestination =
        pontoPedidoNormalizeHeader(destination);

      return {
        quantity,
        invoicedQuantity,
        weekRaw,
        materialCode,

        searchKey:
          pontoPedidoProductKey(description),

        state:
          pontoPedidoStateFromText(uf) ||
          pontoPedidoStateFromText(destination) ||
          pontoPedidoStateFromText(weekRaw),

        isRioVerde:
          normalizedDestination.includes('RIO VERDE'),

        sourceText:
          `${description} | ${destination} | ${uf}`,
      };
    })
    .filter(
      (row) =>
        (row.quantity > 0 ||
          row.invoicedQuantity !== 0) &&
        Boolean(row.searchKey || row.materialCode)
    );

  console.info(
    '[PONTO DE PEDIDO] CONSOLIDADO_PEDIDOS',
    {
      linhasValidas: result.length,
      linhasComFaturado: result.filter(
        (r) => r.invoicedQuantity !== 0
      ).length,
      faturadoTotal: result.reduce(
        (sum, r) => sum + r.invoicedQuantity,
        0
      ),
    }
  );

  return result;
}

function pontoPedidoOrdersForModel(
  orders: PontoPedidoOrderRow[],
  colorKey: string,
  baseKey: string,
  allowBaseFallback: boolean,
  stateCode = '',
  geoScope: PontoPedidoGeoScope = 'STATE'
): PontoPedidoOrderRow[] {
  return orders.filter((order) => {
    const isRioVerde =
    order.isRioVerde ||
    pontoPedidoIsRioVerdeText(
      order.sourceText || order.weekRaw
    );

    if (!pontoPedidoMatchesGeoScope(order.state, isRioVerde, stateCode, geoScope)) {
      return false;
    }

    // Pedido genérico sem cor não pode ser atribuído a todas as cores.
    if (colorKey && (order.searchKey === colorKey || order.searchKey.startsWith(`${colorKey} `))) {
      return true;
    }

    if (allowBaseFallback && baseKey && colorKey === baseKey && order.searchKey === baseKey) {
      return true;
    }

      return false;
  });
}

function pontoPedidoParseApaSheet(workbook: XLSX.WorkBook, sheetName: string) {
  const rows = pontoPedidoSheetRows(workbook, sheetName);
  if (!rows.length) return [];

  const headerIndex = pontoPedidoFindHeaderRow(rows, [
    'MODELO',
    'MODELO COM COR',
    'PRECO SAMSUNG',
    'PRECO TELECEL',
    'PRECO FINAL',
    'SELL IN',
  ]);

  const headers = rows[headerIndex] || [];
  const idxModelo = pontoPedidoFindColumn(headers, ['MODELO']);
  const idxModeloCor = pontoPedidoFindColumn(headers, ['MODELO COM COR']);
  const idxReferencia = pontoPedidoFindColumn(headers, ['REFERENCIA', 'REFERÊNCIA']);
  const idxCodigo = pontoPedidoFindColumn(headers, ['CODIGO', 'CÓDIGO']);
  const idxProcv = pontoPedidoFindColumn(headers, ['PROCV']);
  const idxSamsung = pontoPedidoFindColumn(headers, ['PRECO SAMSUNG', 'PREÇO SAMSUNG']);
  const idxTelecel = pontoPedidoFindColumn(headers, ['PRECO TELECEL', 'PREÇO TELECEL']);
  const idxDesc = pontoPedidoFindColumn(headers, ['DESC', 'DESCONTO']);
  const idxFinal = pontoPedidoFindColumn(headers, ['PRECO FINAL', 'PREÇO FINAL']);
  const idxSellIn = pontoPedidoFindColumn(headers, ['SELL IN', 'SELLIN']);
  const idxAlteracao = pontoPedidoFindColumn(headers, ['ALTERACAO', 'ALTERAÇÃO']);
  const idxStatus = pontoPedidoFindColumn(headers, ['STATUS', 'SITUACAO', 'SITUAÇÃO']);
  // PEDIDO FATURADO - COLUNA K DO GOOGLE SHEETS
  
  if (idxModelo < 0 && idxModeloCor < 0) {
    throw new Error(`A aba ${sheetName} não possui coluna MODELO/MODELO COM COR reconhecível.`);
  }

  return rows
    .slice(headerIndex + 1)
    .map((row, rowIndex) => {
      const modelo = String(row?.[idxModelo] ?? '').trim();
      const modeloComCor = String(row?.[idxModeloCor] ?? modelo).trim();

      if (!modelo && !modeloComCor) return null;

      return {
        sourceRow: headerIndex + rowIndex + 2,
        modelo: modelo || modeloComCor,
        modeloComCor: modeloComCor || modelo,
        referencia: idxReferencia >= 0 ? String(row?.[idxReferencia] ?? '').trim() : '',
        codigo: idxCodigo >= 0 ? String(row?.[idxCodigo] ?? '').trim() : '',
        procv: idxProcv >= 0 ? String(row?.[idxProcv] ?? '').trim() : '',
        precoSamsung: pontoPedidoNumber(row?.[idxSamsung]),
        precoTelecel: pontoPedidoNumber(row?.[idxTelecel]),
        desc: pontoPedidoNumber(row?.[idxDesc]),
        precoFinal: pontoPedidoNumber(row?.[idxFinal]),
        sellIn: pontoPedidoNumber(row?.[idxSellIn]),
        alteracao: idxAlteracao >= 0 ? String(row?.[idxAlteracao] ?? '').trim() : '',
        status: idxStatus >= 0 ? String(row?.[idxStatus] ?? '').trim() : '',
        pedidoFaturado: 0,
      };
    })
    .filter(Boolean) as Array<{
      sourceRow: number;
      modelo: string;
      modeloComCor: string;
      referencia: string;
      codigo: string;
      procv: string;
      precoSamsung: number;
      precoTelecel: number;
      desc: number;
      precoFinal: number;
      sellIn: number;
      alteracao: string;
      status: string;
      pedidoFaturado: number;
    }>;
}

function pontoPedidoParseAceSheet(workbook: XLSX.WorkBook, sheetName: string) {
  const rows = pontoPedidoSheetRows(workbook, sheetName);
  if (!rows.length) return [];

  // Estrutura oficial das abas ACE:
  // A = Referência
  // B = Código
  // C = Procv
  // D = Status
  // E = Modelo com cor
  // F = Samsung
  // G = Telecel
  // H = DESC
  // I = Final
  const headerIndex = pontoPedidoFindHeaderRow(rows, [
    'REFERENCIA',
    'CODIGO',
    'PROCV',
    'STATUS',
    'MODELO COM COR',
    'SAMSUNG',
    'TELECEL',
    'DESC',
    'FINAL',
  ]);

  const headers = rows[headerIndex] || [];
  const idxReferencia = pontoPedidoFindColumn(headers, ['REFERENCIA', 'REFERÊNCIA'], 0);
  const idxCodigo = pontoPedidoFindColumn(headers, ['CODIGO', 'CÓDIGO'], 1);
  const idxProcv = pontoPedidoFindColumn(headers, ['PROCV'], 2);
  const idxStatus = pontoPedidoFindColumn(headers, ['STATUS', 'SITUACAO', 'SITUAÇÃO'], 3);
  const idxModeloCor = pontoPedidoFindColumn(headers, ['MODELO COM COR'], 4);
  const idxSamsung = pontoPedidoFindColumn(headers, ['SAMSUNG', 'PRECO SAMSUNG', 'PREÇO SAMSUNG'], 5);
  const idxTelecel = pontoPedidoFindColumn(headers, ['TELECEL', 'PRECO TELECEL', 'PREÇO TELECEL'], 6);
  const idxDesc = pontoPedidoFindColumn(headers, ['DESC', 'DESCONTO'], 7);
  const idxFinal = pontoPedidoFindColumn(headers, ['FINAL', 'PRECO FINAL', 'PREÇO FINAL'], 8);

  return rows
    .slice(headerIndex + 1)
    .map((row, rowIndex) => {
      const referencia = String(row?.[idxReferencia] ?? '').trim();
      const codigo = String(row?.[idxCodigo] ?? '').trim();
      const procv = String(row?.[idxProcv] ?? '').trim();
      const modeloComCor = String(row?.[idxModeloCor] ?? '').trim();

      // Para acessórios, Modelo com cor é a chave descritiva principal usada
      // para cruzar com vendas, estoque e backlog. Não usamos Referência/Código
      // como modelo porque essas bases trazem descrições como
      // "CARREGADOR DE PAREDE SUPER FAST".
      if (!modeloComCor) return null;

      return {
        sourceRow: headerIndex + rowIndex + 2,
        referencia,
        codigo,
        procv,
        modelo: modeloComCor,
        modeloComCor,
        precoSamsung: pontoPedidoNumber(row?.[idxSamsung]),
        precoTelecel: pontoPedidoNumber(row?.[idxTelecel]),
        desc: pontoPedidoNumber(row?.[idxDesc]),
        precoFinal: pontoPedidoNumber(row?.[idxFinal]),
        sellIn: 0,
        alteracao: '',
        status: String(row?.[idxStatus] ?? '').trim(),
        pedidoFaturado: 0,
      };
    })
    .filter(Boolean) as Array<{
      sourceRow: number;
      referencia: string;
      codigo: string;
      procv: string;
      modelo: string;
      modeloComCor: string;
      precoSamsung: number;
      precoTelecel: number;
      desc: number;
      precoFinal: number;
      sellIn: number;
      alteracao: string;
      status: string;
      pedidoFaturado: number;
    }>;
}


type PontoPedidoManualValues = {
  pedidoRufino: number;
  pedidoControladoria: number;
};

type PontoPedidoStateMetricCache = {
  expiresAt: number;
  sales: PontoPedidoSalesMetric[];
  stock: PontoPedidoStockMetric[];
};

const pontoPedidoStateMetricCache = new Map<string, PontoPedidoStateMetricCache>();

async function pontoPedidoLoadStateMetrics(
  today: string,
  stateCode: string,
  geoScope: PontoPedidoGeoScope = 'STATE',
  forceRefresh = false
) {
  const key = `${today}|${stateCode || 'ALL'}|${geoScope}`;
  const cached = pontoPedidoStateMetricCache.get(key);

  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return { salesMetrics: cached.sales, stockMetrics: cached.stock };
  }

  const [salesMetrics, stockMetrics] = await Promise.all([
    pontoPedidoLoadSalesMetrics(today, stateCode, geoScope),
    pontoPedidoLoadStockMetrics(stateCode, geoScope),
  ]);

  pontoPedidoStateMetricCache.set(key, {
    expiresAt: Date.now() + 2 * 60 * 1000,
    sales: salesMetrics,
    stock: stockMetrics,
  });

  return { salesMetrics, stockMetrics };
}

async function pontoPedidoLoadManualMap(
  sheetName: string
): Promise<Map<string, PontoPedidoManualValues>> {
  let db: any;
  const map = new Map<string, PontoPedidoManualValues>();

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    const rows = await db.all(`
      SELECT modelo, pedido_rufino, sugestao_coordenador
      FROM sugestao_compras_manual
      WHERE regiao_aba = ?
    `, [sheetName]);

    (rows || []).forEach((row: any) => {
      const key = pontoPedidoProductKey(row.modelo);
      if (!key) return;
      map.set(key, {
        pedidoRufino: Math.max(0, pontoPedidoNumber(row.pedido_rufino)),
        pedidoControladoria: Math.max(0, pontoPedidoNumber(row.sugestao_coordenador)),
      });
    });
  } finally {
    if (db) {
      try { await db.close(); } catch {}
    }
  }

  return map;
}

async function pontoPedidoBuildSheetData(params: {
  workbook: XLSX.WorkBook;
  sheetName: string;
  today: string;
  forceRefresh?: boolean;
  includeManual?: boolean;
}) {
  const { workbook, sheetName, today } = params;
  const forceRefresh = Boolean(params.forceRefresh);
  const includeManual = params.includeManual !== false;
  const tabMeta = pontoPedidoPlanningTabMeta(sheetName);

  const currentIsoWeek = pontoPedidoIsoWeek(today);
  const weekRefs = pontoPedidoWeekRefs(today, 5);
  const currentMonday =
    weekRefs[0]?.monday ||
    pontoPedidoIsoWeekMonday(currentIsoWeek.year, currentIsoWeek.week);
  const horizon60 = new Date(`${pontoPedidoDateAddDays(today, 60)}T12:00:00Z`);

  const [{ salesMetrics, stockMetrics }, manualMap] = await Promise.all([
    pontoPedidoLoadStateMetrics(
      today,
      tabMeta.state,
      tabMeta.geoScope,
      forceRefresh
    ),
    includeManual
      ? pontoPedidoLoadManualMap(sheetName)
      : Promise.resolve(new Map<string, PontoPedidoManualValues>()),
  ]);

  const sheetRows = tabMeta.category === 'ACESSÓRIOS'
    ? pontoPedidoParseAceSheet(workbook, pontoPedidoPhysicalSheet(sheetName))
    : pontoPedidoParseApaSheet(workbook, pontoPedidoPhysicalSheet(sheetName));
    const openOrders = pontoPedidoLoadOpenOrders(workbook);

  // Distribui a coluna K por SKU e região, independentemente da coluna L.
  // Cada registro faturado pode pertencer a no máximo uma linha desta aba.
  const modelosDaAba = sheetRows.map((item) => ({
    linha: item.sourceRow,
    descricao: pontoPedidoProductKey(item.modeloComCor || item.modelo),
    codigos: new Set(
      [item.referencia, item.codigo, item.procv]
        .map(pontoPedidoNormalizeIdentity)
        .filter((codigo) => codigo.length >= 4)
    ),
  }));

  const faturadoPorLinha = new Map<number, number>();
  let registrosComFaturado = 0;
  let registrosSemCorrespondencia = 0;

  for (const pedido of openOrders) {
    const quantidade = pontoPedidoNumber(pedido.invoicedQuantity);

    if (quantidade === 0) continue;

    if (!pontoPedidoMatchesGeoScope(
      pedido.state,
      pedido.isRioVerde,
      tabMeta.state,
      tabMeta.geoScope
    )) continue;

    registrosComFaturado++;

    // Primeiro tenta relacionar pelo código oficial do produto.
    const porCodigo = pedido.materialCode
      ? modelosDaAba.filter((item) =>
          item.codigos.has(pedido.materialCode)
        )
      : [];

    // Se não encontrar o código, tenta a descrição normalizada exata.
    let candidatos = porCodigo.length > 0
      ? porCodigo
      : modelosDaAba.filter(
          (item) =>
            item.descricao &&
            item.descricao === pedido.searchKey
        );

    // Havendo mais de um candidato, tenta desempatar pela descrição.
    if (candidatos.length > 1) {
      candidatos = candidatos.filter(
        (item) => item.descricao === pedido.searchKey
      );
    }

    // Nunca atribui o mesmo faturamento a vários modelos.
    if (candidatos.length !== 1) {
      registrosSemCorrespondencia++;
      continue;
    }

    const linha = candidatos[0]!.linha;

    faturadoPorLinha.set(
      linha,
      (faturadoPorLinha.get(linha) || 0) + quantidade
    );
  }

  console.info('[PONTO DE PEDIDO] Faturamento consolidado por região', {
    aba: sheetName,
    regiao: tabMeta.state,
    escopo: tabMeta.geoScope,
    registrosComFaturado,
    registrosSemCorrespondencia,
    totalVinculado: Array.from(faturadoPorLinha.values()).reduce(
      (a, b) => a + b,
      0
    ),
  });

  const baseCounts = new Map<string, number>();
  const networkVariants = new Map<string, Set<string>>();
  const accessoryCoreCounts = new Map<string, number>();

  sheetRows.forEach((row) => {
    const baseKey = pontoPedidoProductKey(row.modelo);
    if (!baseKey) return;

    baseCounts.set(baseKey, (baseCounts.get(baseKey) || 0) + 1);

    const agnosticKey = pontoPedidoNetworkAgnosticKey(baseKey);
    const set = networkVariants.get(agnosticKey) || new Set<string>();
    set.add(baseKey);
    networkVariants.set(agnosticKey, set);

    if (tabMeta.category === 'ACESSÓRIOS') {
      const coreKey = pontoPedidoAccessoryCoreKey(row.modeloComCor || row.modelo);
      if (coreKey) {
        accessoryCoreCounts.set(coreKey, (accessoryCoreCounts.get(coreKey) || 0) + 1);
      }
    }
  });

  const result = sheetRows.map((row) => {
    const colorKey = pontoPedidoProductKey(row.modeloComCor || row.modelo);
    const baseKey = pontoPedidoProductKey(row.modelo);
    const allowBaseFallback =
      Boolean(baseKey) && (baseCounts.get(baseKey) || 0) === 1;

    const agnosticKey = pontoPedidoNetworkAgnosticKey(baseKey);
    const allowNetworkFallback =
      Boolean(agnosticKey) &&
      (networkVariants.get(agnosticKey)?.size || 0) === 1;

    const accessoryCoreKey = tabMeta.category === 'ACESSÓRIOS'
      ? pontoPedidoAccessoryCoreKey(row.modeloComCor || row.modelo)
      : '';
    const matchOptions: PontoPedidoMetricMatchOptions = {
      category: tabMeta.category,
      aliases: [
        (row as any).referencia,
        (row as any).codigo,
        (row as any).procv,
      ],
      accessorySiblingCount: accessoryCoreKey
        ? (accessoryCoreCounts.get(accessoryCoreKey) || 1)
        : 1,
    };

    const sales = pontoPedidoMetricForModel(
      salesMetrics,
      colorKey,
      baseKey,
      allowBaseFallback,
      allowNetworkFallback,
      matchOptions
    );
    const stock = pontoPedidoMetricForModel(
      stockMetrics,
      colorKey,
      baseKey,
      allowBaseFallback,
      allowNetworkFallback,
      matchOptions
    );

    const orders = pontoPedidoOrdersForModel(
      openOrders,
      colorKey,
      baseKey,
      allowBaseFallback,
      tabMeta.state,
      tabMeta.geoScope
    );

    const vendas15 = Math.max(0, pontoPedidoNumber((sales as any)?.vendas15));
    const vendas30 = Math.max(0, pontoPedidoNumber((sales as any)?.vendas30));
    const vendas45 = Math.max(0, pontoPedidoNumber((sales as any)?.vendas45));
    const vendas60 = Math.max(0, pontoPedidoNumber((sales as any)?.vendas60));
    const estoque = Math.max(0, pontoPedidoNumber((stock as any)?.estoque));

    const vmd15 = vendas15 / 15;
    const vmd30 = vendas30 / 30;
    const vmd45 = vendas45 / 45;
    const vmd60 = vendas60 / 60;

    const vmdPonderada =
      vmd15 * 0.40 +
      vmd30 * 0.30 +
      vmd45 * 0.20 +
      vmd60 * 0.10;

    const weekQty: Record<string, number> = {};
    weekRefs.forEach((week) => { weekQty[week.key] = 0; });

    let pendente = 0;
    let incoming15 = 0;
    let incoming30 = 0;
    let incoming45 = 0;
    let incoming60 = 0;

    orders.forEach((order) => {
      const parsedWeek = pontoPedidoParseWeek(order.weekRaw, currentIsoWeek.year);

      if (!parsedWeek || parsedWeek.monday.getTime() < currentMonday.getTime()) {
        pendente += order.quantity;
        return;
      }

      const ref = pontoPedidoWeekRefFromDate(parsedWeek.monday);
      if (Object.prototype.hasOwnProperty.call(weekQty, ref.key)) {
        weekQty[ref.key] = (weekQty[ref.key] ?? 0) + order.quantity;
      }

      const diffDays = Math.floor(
        (parsedWeek.monday.getTime() - new Date(`${today}T12:00:00Z`).getTime()) /
          86400000
      );

      if (diffDays <= 15) incoming15 += order.quantity;
      if (diffDays <= 30) incoming30 += order.quantity;
      if (diffDays <= 45) incoming45 += order.quantity;
      if (parsedWeek.monday.getTime() <= horizon60.getTime()) incoming60 += order.quantity;
    });

    const backlogTotal =
      pendente +
      weekRefs.reduce(
        (sum, week) =>
          sum + pontoPedidoNumber(weekQty[week.key] ?? 0),
        0
      );

    const demand15 = vmdPonderada * 15;
    const demand30 = vmdPonderada * 30;
    const demand45 = vmdPonderada * 45;
    const demand60 = vmdPonderada * 60;

    const proj15 = estoque + incoming15 - demand15;
    const proj30 = estoque + incoming30 - demand30;
    const proj45 = estoque + incoming45 - demand45;
    const proj60 = estoque + incoming60 - demand60;

    // Regras operacionais solicitadas:
    // 1) foco principal = venda dos últimos 60 dias;
    // 2) faturar backlog = quanto falta para cobrir V60 após considerar estoque,
    //    limitado ao saldo realmente existente no backlog;
    // 3) novo pedido = necessidade remanescente depois de estoque + TODO backlog.
    const necessidade60 = Math.max(0, Math.ceil(vendas60 - estoque));
    const sugestaoFaturarBacklog = Math.max(
      0,
      Math.min(Math.ceil(backlogTotal), necessidade60)
    );
    const statusNorm = pontoPedidoNormalizeHeader((row as any).status || '');
    const bloqueiaNovoPedido =
      statusNorm.includes('NAO HA COMO PEDIR') ||
      statusNorm.includes('OBSOLETO');

    const sugestaoEstoqueDobrado = bloqueiaNovoPedido
    ? 0
    : Math.max(0, Math.ceil(vendas60 * 2));

    const pedidoFaturado = Math.max(
      0,
      pontoPedidoNumber(faturadoPorLinha.get(row.sourceRow))
    );

    const sugestaoNovoPedido = bloqueiaNovoPedido
      ? 0
      : Math.max(
          0,
          Math.ceil(
            vendas60 * 2 -
            (estoque + backlogTotal + pedidoFaturado)
          )
        );

    // SOBRA = estoque físico acima de quatro semanas de cobertura.
    // Não mistura backlog com sobra: backlog é entrada futura, sobra é excesso
    // já disponível no estoque atual.
    const estoqueAlvo4Semanas = Math.max(0, Math.ceil(vmd60 * 28));
    const isLancamento = statusNorm.includes('LANCAMENTO');
    const sobra =
      vendas60 > 0
        ? Math.max(0, estoque - estoqueAlvo4Semanas)
        : isLancamento
          ? 0
          : Math.max(0, estoque);

    // COBERTURA ATUAL = somente estoque físico atual / ritmo real dos últimos 60 dias.
    // Backlog, pedido faturado e qualquer outra entrada futura NÃO entram nesta conta.
    const coberturaAtualDias = vmd60 > 0 ? estoque / vmd60 : null;
    const coberturaAtualData = coberturaAtualDias === null
      ? ''
      : pontoPedidoDateAddDays(today, Math.max(0, Math.floor(coberturaAtualDias)));

    const manual = manualMap.get(colorKey) || manualMap.get(baseKey) || {
      pedidoRufino: 0,
      pedidoControladoria: 0,
    };

    const pedidoRufino = Math.max(0, manual.pedidoRufino || 0);
    const pedidoControladoria = Math.max(0, manual.pedidoControladoria || 0);

    const supplyPostOrder = estoque + incoming60 + pedidoRufino;
    const coberturaPosPedidoDias = vmdPonderada > 0 ? supplyPostOrder / vmdPonderada : null;
    const previsaoEstoque = coberturaPosPedidoDias === null
      ? ''
      : pontoPedidoDateAddDays(today, Math.max(0, Math.floor(coberturaPosPedidoDias)));

    return {
      ...row,
      pedidoFaturado,
      rowKey: `${sheetName}::${row.sourceRow}::${colorKey || baseKey}`,
      category: tabMeta.category,
      state: tabMeta.state,
      stateLabel: tabMeta.stateLabel,
      vendas60,
      vendas45,
      vendas30,
      vendas15,
      estoque,
      pendente,
      backlogTotal: Math.round(backlogTotal * 100) / 100,
      weeks: weekRefs.reduce((acc, week) => {
        acc[week.key] = Math.round((weekQty[week.key] || 0) * 100) / 100;
        return acc;
      }, {} as Record<string, number>),
      vendasMediaDia: vmdPonderada,
      coberturaAtualDias,
      coberturaAtualData,
      previsao15: Math.round(proj15 * 10) / 10,
      previsao30: Math.round(proj30 * 10) / 10,
      previsao45: Math.round(proj45 * 10) / 10,
      previsao60: Math.round(proj60 * 10) / 10,
      incoming60: Math.round(incoming60 * 100) / 100,
      estoqueAlvo4Semanas,
      sugestaoEstoqueDobrado,
      sugestaoFaturarBacklog,
      sugestaoNovoPedido,
      // Mantém compatibilidade com a IA e telas antigas.
      sugestaoPedido: sugestaoNovoPedido,
      pedidoControladoria,
      pedidoRufino,
      sobra: Math.round(sobra * 100) / 100,
      previsaoEstoque,
      coberturaPosPedidoDias,
    };
  });

  const summary = result.reduce(
    (acc, row) => {
      acc.modelos += 1;
      acc.estoque += pontoPedidoNumber(row.estoque);
      acc.pendente += pontoPedidoNumber(row.pendente);
      acc.backlogTotal += pontoPedidoNumber(row.backlogTotal);
      acc.sugestaoFaturarBacklog += pontoPedidoNumber(row.sugestaoFaturarBacklog);
      acc.sugestaoNovosPedidos += pontoPedidoNumber(row.sugestaoNovoPedido);
      acc.pedidoControladoria += pontoPedidoNumber(row.pedidoControladoria);
      acc.pedidoRufino += pontoPedidoNumber(row.pedidoRufino);
      acc.sobra += pontoPedidoNumber(row.sobra);
      acc.vendas60 += pontoPedidoNumber(row.vendas60);
      return acc;
    },
    {
      modelos: 0,
      estoque: 0,
      pendente: 0,
      backlogTotal: 0,
      sugestaoFaturarBacklog: 0,
      sugestaoNovosPedidos: 0,
      pedidoControladoria: 0,
      pedidoRufino: 0,
      sobra: 0,
      vendas60: 0,
    }
  );

  return {
    tabMeta,
    weekRefs,
    rows: result,
    summary,
  };
}

app.get('/api/ponto-pedido/meta', async (req, res) => {
  try {
    const forceRefresh = String(req.query.refresh || '') === '1';
    if (forceRefresh) pontoPedidoStateMetricCache.clear();
    const cache = await pontoPedidoLoadWorkbook(forceRefresh);
    const tabs = pontoPedidoAvailableTabNames(cache.workbook)
      .map(pontoPedidoPlanningTabMeta);

    if (!tabs.length) {
      return res.status(422).json({
        ok: false,
        error: 'A planilha foi lida, mas nenhuma aba de Ponto de Pedido foi encontrada.',
        sheetNames: cache.workbook.SheetNames,
      });
    }

    const today = pontoPedidoBrazilTodayIso();
    const weekRefs = pontoPedidoWeekRefs(today, 5);

    return res.json({
      ok: true,
      sourceUrl: PONTO_PEDIDO_SHEET_URL,
      loadedAt: cache.loadedAt,
      today,
      tabs,
      categories: Array.from(new Set(tabs.map((tab) => tab.category))),
      currentWeek: weekRefs[0]?.label || '',
      weeks: weekRefs.map((week) => ({
        key: week.key,
        label: week.label,
        displayLabel: week.displayLabel,
        startDate: week.startDate,
        endDate: week.endDate,
        year: week.year,
        week: week.week,
      })),
    });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/meta:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao carregar Ponto de Pedido.',
    });
  }
});

app.get('/api/ponto-pedido', async (req, res) => {
  try {
    const requestedSheet = String(req.query.aba || '').trim();
    const forceRefresh = String(req.query.refresh || '') === '1';
    if (forceRefresh) pontoPedidoStateMetricCache.clear();
    const cache = await pontoPedidoLoadWorkbook(forceRefresh);
    const workbook = cache.workbook;

    const planningTabs = pontoPedidoAvailableTabNames(workbook);
    const sheetName = requestedSheet && planningTabs.includes(requestedSheet)
      ? requestedSheet
      : planningTabs[0];

    if (!sheetName) {
      return res.status(404).json({
        ok: false,
        error: 'Nenhuma aba de Ponto de Pedido disponível.',
      });
    }

    const today = pontoPedidoBrazilTodayIso();
    const built = await pontoPedidoBuildSheetData({
      workbook,
      sheetName,
      today,
      forceRefresh,
      includeManual: true,
    });

    return res.json({
      ok: true,
      sourceUrl: PONTO_PEDIDO_SHEET_URL,
      loadedAt: cache.loadedAt,
      today,
      sheetName,
      activeTab: built.tabMeta,
      tabs: planningTabs.map(pontoPedidoPlanningTabMeta),
      currentWeek: built.weekRefs[0]?.label || '',
      weeks: built.weekRefs.map((week) => ({
        key: week.key,
        label: week.label,
        displayLabel: week.displayLabel,
        startDate: week.startDate,
        endDate: week.endDate,
        year: week.year,
        week: week.week,
      })),
      summary: built.summary,
      formula: {
        salesFocus: 'vendas dos últimos 60 dias',
        backlogBilling: 'min(total backlog, max(0, vendas60 - estoque))',
        newOrder: 'max(0, (vendas60 * 2) - (estoque + total backlog + pedido faturado))',
        pending: 'backlog sem semana válida ou com semana anterior à atual',
      },
      rows: built.rows,
    });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao montar o Ponto de Pedido.',
    });
  }
});

app.get('/api/ponto-pedido/auditoria', async (req, res) => {
  try {
    const requestedSheet = String(req.query.aba || '').trim();
    const queryModel = String(req.query.modelo || '').trim();

    if (!requestedSheet || !queryModel) {
      return res.status(400).json({
        ok: false,
        error: 'Informe aba e modelo para auditar o Ponto de Pedido.',
      });
    }

    const cache = await pontoPedidoLoadWorkbook(false);
    const workbook = cache.workbook;
    const planningTabs = pontoPedidoAvailableTabNames(workbook);

    if (!planningTabs.includes(requestedSheet)) {
      return res.status(404).json({
        ok: false,
        error: 'Aba de Ponto de Pedido não encontrada.',
      });
}

    const tabMeta = pontoPedidoPlanningTabMeta(requestedSheet);
    const sheetRows = tabMeta.category === 'ACESSÓRIOS'
      ? pontoPedidoParseAceSheet(workbook, pontoPedidoPhysicalSheet(requestedSheet))
      : pontoPedidoParseApaSheet(workbook, pontoPedidoPhysicalSheet(requestedSheet));

    const queryKey = pontoPedidoProductKey(queryModel);
    const exactRows = sheetRows.filter(
      (row) => pontoPedidoProductKey(row.modeloComCor || row.modelo) === queryKey
    );
    const looseRows = sheetRows.filter((row) => {
      const key = pontoPedidoProductKey(row.modeloComCor || row.modelo);
      return key.includes(queryKey) || queryKey.includes(key);
    });
    const matches = exactRows.length ? exactRows : looseRows;

    if (!matches.length) {
      return res.status(404).json({
        ok: false,
        error: 'Modelo não encontrado na aba selecionada.',
        suggestions: sheetRows
          .map((row) => String(row.modeloComCor || row.modelo || ''))
          .filter((value) => pontoPedidoProductKey(value).includes(queryKey.split(' ')[0] || queryKey))
          .slice(0, 20),
      });
    }

    if (matches.length > 1 && !exactRows.length) {
      return res.status(409).json({
        ok: false,
        error: 'A busca encontrou mais de um modelo. Informe o nome completo.',
        suggestions: matches
          .map((row) => String(row.modeloComCor || row.modelo || ''))
          .slice(0, 20),
      });
    }

    const row: any = matches[0];
    const today = pontoPedidoBrazilTodayIso();
    const { salesMetrics, stockMetrics } = await pontoPedidoLoadStateMetrics(
      today,
      tabMeta.state,
      tabMeta.geoScope,
      false
    );

    const baseCounts = new Map<string, number>();
    const networkVariants = new Map<string, Set<string>>();
    const accessoryCoreCounts = new Map<string, number>();

    sheetRows.forEach((item: any) => {
      const base = pontoPedidoProductKey(item.modelo);
      if (!base) return;
      baseCounts.set(base, (baseCounts.get(base) || 0) + 1);
      const agnostic = pontoPedidoNetworkAgnosticKey(base);
      const variants = networkVariants.get(agnostic) || new Set<string>();
      variants.add(base);
      networkVariants.set(agnostic, variants);

      if (tabMeta.category === 'ACESSÓRIOS') {
        const core = pontoPedidoAccessoryCoreKey(item.modeloComCor || item.modelo);
        if (core) accessoryCoreCounts.set(core, (accessoryCoreCounts.get(core) || 0) + 1);
      }
    });

    const colorKey = pontoPedidoProductKey(row.modeloComCor || row.modelo);
    const baseKey = pontoPedidoProductKey(row.modelo);
    const allowBaseFallback = Boolean(baseKey) && (baseCounts.get(baseKey) || 0) === 1;
    const agnosticKey = pontoPedidoNetworkAgnosticKey(baseKey);
    const allowNetworkFallback = Boolean(agnosticKey) && (networkVariants.get(agnosticKey)?.size || 0) === 1;
    const accessoryCoreKey = tabMeta.category === 'ACESSÓRIOS'
      ? pontoPedidoAccessoryCoreKey(row.modeloComCor || row.modelo)
      : '';

    const options: PontoPedidoMetricMatchOptions = {
      category: tabMeta.category,
      aliases: [row.referencia, row.codigo, row.procv],
      accessorySiblingCount: accessoryCoreKey
        ? (accessoryCoreCounts.get(accessoryCoreKey) || 1)
        : 1,
    };

    const salesMatch = pontoPedidoMetricMatch(
      salesMetrics,
      colorKey,
      baseKey,
      allowBaseFallback,
      allowNetworkFallback,
      options
    );
    const stockMatch = pontoPedidoMetricMatch(
      stockMetrics,
      colorKey,
      baseKey,
      allowBaseFallback,
      allowNetworkFallback,
      options
    );

    const nearby = (metrics: any[], type: 'sales' | 'stock') => {
      const targetTokens = new Set(
        pontoPedidoSignificantTokens(colorKey || baseKey)
      );

      return metrics
        .map((item: any) => {
          const itemKey = pontoPedidoProductKey(item.key);
          const tokens = itemKey.split(' ').filter(Boolean);
          const overlap = tokens.filter((token) => targetTokens.has(token)).length;
          const signature = pontoPedidoModelSignature(itemKey);
          return {
            descricao: item.descricao,
            productCode: item.productCode || '',
            reference: item.reference || '',
            overlap,
            signature,
            vendas60: type === 'sales' ? pontoPedidoNumber(item.vendas60) : undefined,
            estoque: type === 'stock' ? pontoPedidoNumber(item.estoque) : undefined,
          };
        })
        .filter((item: any) => item.overlap > 0)
        .sort((a: any, b: any) => b.overlap - a.overlap)
        .slice(0, 10);
    };

    const openOrders = pontoPedidoLoadOpenOrders(workbook);
    const orders = pontoPedidoOrdersForModel(
      openOrders,
      colorKey,
      baseKey,
      allowBaseFallback,
      tabMeta.state,
      tabMeta.geoScope
    );

    const built = await pontoPedidoBuildSheetData({
      workbook,
      sheetName: requestedSheet,
      today,
      forceRefresh: false,
      includeManual: true,
    });
    const builtRow = built.rows.find(
      (item: any) => pontoPedidoProductKey(item.modeloComCor || item.modelo) === colorKey
    );

    const serializeMatch = (match: any, type: 'sales' | 'stock') => ({
      method: match.method,
      confidence: match.confidence,
      ambiguous: match.ambiguous,
      matchedDescription: String(match.item?.descricao || ''),
      productCode: String(match.item?.productCode || ''),
      reference: String(match.item?.reference || ''),
      value: type === 'sales'
        ? {
            vendas15: pontoPedidoNumber(match.item?.vendas15),
            vendas30: pontoPedidoNumber(match.item?.vendas30),
            vendas45: pontoPedidoNumber(match.item?.vendas45),
            vendas60: pontoPedidoNumber(match.item?.vendas60),
          }
        : { estoque: pontoPedidoNumber(match.item?.estoque) },
      sources: Array.isArray(match.item?.sources) ? match.item.sources : [],
      candidates: match.candidates || [],
      nearby: nearby(type === 'sales' ? salesMetrics : stockMetrics, type),
    });

    return res.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      tab: tabMeta,
      sheetRow: {
        sourceRow: row.sourceRow,
        modelo: row.modelo,
        modeloComCor: row.modeloComCor,
        referencia: row.referencia || '',
        codigo: row.codigo || '',
        procv: row.procv || '',
        status: row.status || '',
      },
      normalized: {
        colorKey,
        baseKey,
        signature: pontoPedidoModelSignature(baseKey || colorKey),
        colorTokens: Array.from(pontoPedidoColorSpecificTokens(colorKey, baseKey)),
        accessorySpecs: Array.from(pontoPedidoAccessorySpecTokens(colorKey)),
        allowBaseFallback,
        allowNetworkFallback,
      },
      calculated: builtRow || null,
      sales: serializeMatch(salesMatch, 'sales'),
      stock: serializeMatch(stockMatch, 'stock'),
      backlog: {
        totalMatchedRows: orders.length,
        quantity: orders.reduce((sum, item) => sum + pontoPedidoNumber(item.quantity), 0),
        rows: orders.slice(0, 100),
      },
    });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/auditoria:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao auditar dados do Ponto de Pedido.',
    });
  }
});

app.get('/api/ponto-pedido/resumo-estados', async (req, res) => {
  try {
    const category = pontoPedidoNormalizeHeader(req.query.categoria || 'APARELHOS');
    const forceRefresh = String(req.query.refresh || '') === '1';
    const cache = await pontoPedidoLoadWorkbook(forceRefresh);
    const workbook = cache.workbook;
    const today = pontoPedidoBrazilTodayIso();

    const tabs = pontoPedidoAvailableTabNames(workbook)
      .map(pontoPedidoPlanningTabMeta)
      .filter((tab) => pontoPedidoNormalizeHeader(tab.category) === category)

    const builtRows = await Promise.all(
      tabs.map(async (tab) => {
        const built = await pontoPedidoBuildSheetData({
          workbook,
          sheetName: tab.id,
          today,
          forceRefresh,
          includeManual: false,
        });

        return {
          ...tab,
          estoque: built.summary.estoque,
          backlogTotal: built.summary.backlogTotal,
          vendas60: built.summary.vendas60,
          sobra: built.summary.sobra,
          sugestaoNovosPedidos: built.summary.sugestaoNovosPedidos,
        };
      })
    );

    return res.json({ ok: true, category, rows: builtRows });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/resumo-estados:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao calcular sobra por estado.',
    });
  }
});

async function pontoPedidoSaveManualValue(params: {
  aba: string;
  modelo: string;
  value: number;
  field: 'pedido_rufino' | 'sugestao_coordenador';
}) {
  let db: any;
  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    if (params.field === 'pedido_rufino') {
      await db.run(`
        INSERT INTO sugestao_compras_manual (
          modelo, regiao_aba, faturado, sugestao_coordenador, pedido_rufino
        ) VALUES (?, ?, 0, 0, ?)
        ON CONFLICT(modelo, regiao_aba)
        DO UPDATE SET pedido_rufino = excluded.pedido_rufino
      `, [params.modelo.toUpperCase(), params.aba, params.value]);
    } else {
      await db.run(`
        INSERT INTO sugestao_compras_manual (
          modelo, regiao_aba, faturado, sugestao_coordenador, pedido_rufino
        ) VALUES (?, ?, 0, ?, 0)
        ON CONFLICT(modelo, regiao_aba)
        DO UPDATE SET sugestao_coordenador = excluded.sugestao_coordenador
      `, [params.modelo.toUpperCase(), params.aba, params.value]);
    }
  } finally {
    if (db) {
      try { await db.close(); } catch {}
    }
  }
}

type PontoPedidoManualSnapshotRow = {
  aba: string;
  modelo: string;
  pedidoRufino: number;
  pedidoControladoria: number;
};

async function pontoPedidoSaveManualSnapshot(
  items: PontoPedidoManualSnapshotRow[],
  restoreControladoria = false
) {
  if (!items.length) return;

  let db: any;
  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    await db.exec('BEGIN IMMEDIATE TRANSACTION');

    for (const item of items) {
      const modelo = String(item.modelo || '').trim().toUpperCase();
      const aba = String(item.aba || '').trim();
      if (!modelo || !aba) continue;

      const pedidoRufino = Math.max(0, pontoPedidoNumber(item.pedidoRufino));
      const pedidoControladoria = Math.max(0, pontoPedidoNumber(item.pedidoControladoria));

      if (restoreControladoria) {
        await db.run(`
          INSERT INTO sugestao_compras_manual (
            modelo, regiao_aba, faturado, sugestao_coordenador, pedido_rufino
          ) VALUES (?, ?, 0, ?, ?)
          ON CONFLICT(modelo, regiao_aba)
          DO UPDATE SET
            sugestao_coordenador = excluded.sugestao_coordenador,
            pedido_rufino = excluded.pedido_rufino
        `, [modelo, aba, pedidoControladoria, pedidoRufino]);
      } else {
        await db.run(`
          INSERT INTO sugestao_compras_manual (
            modelo, regiao_aba, faturado, sugestao_coordenador, pedido_rufino
          ) VALUES (?, ?, 0, 0, ?)
          ON CONFLICT(modelo, regiao_aba)
          DO UPDATE SET pedido_rufino = excluded.pedido_rufino
        `, [modelo, aba, pedidoRufino]);
      }
    }

    await db.exec('COMMIT');
  } catch (error) {
    if (db) {
      try { await db.exec('ROLLBACK'); } catch {}
    }
    throw error;
  } finally {
    if (db) {
      try { await db.close(); } catch {}
    }
  }
}

async function pontoPedidoEnsureReadyOrdersTable(db: any) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS ponto_pedido_prontos (
      id TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      categoria TEXT NOT NULL,
      criado_em TEXT NOT NULL,
      atualizado_em TEXT NOT NULL,
      total_modelos INTEGER NOT NULL DEFAULT 0,
      total_unidades REAL NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL
    )
  `);
}

async function pontoPedidoBuildCategoryNetworkRows(
  categoryRaw: any,
  includeManual = true,
  forceRefresh = false
) {
  const category = pontoPedidoNormalizeHeader(categoryRaw || 'APARELHOS');
  const cache = await pontoPedidoLoadWorkbook(forceRefresh);
  const workbook = cache.workbook;
  const today = pontoPedidoBrazilTodayIso();

  const planningTabs = workbook.SheetNames
    .filter(pontoPedidoIsPlanningSheet)
    .map(pontoPedidoPlanningTabMeta)
    .filter(
      (tab) => pontoPedidoNormalizeHeader(tab.category) === category
    );

  const builtTabs = await Promise.all(
    planningTabs.map(async (tab) => {
      const built = await pontoPedidoBuildSheetData({
        workbook,
        sheetName: tab.id,
        today,
        forceRefresh,
        includeManual,
      });

      return { tab, built };
    })
  );

  const rows = builtTabs.flatMap(({ tab, built }) =>
    built.rows.map((row: any) => ({
      ...row,
      aba: tab.id,
      state: tab.state,
      stateLabel: tab.stateLabel || tab.state,
      category: tab.category,
    }))
  );

  return {
    category,
    cache,
    workbook,
    today,
    planningTabs,
    builtTabs,
    rows,
  };
}

app.post('/api/ponto-pedido/pedido-rufino', async (req, res) => {
  try {
    const aba = String(req.body?.aba || '').trim();
    const modelo = String(req.body?.modeloComCor || req.body?.modelo || '').trim();
    const valor = Math.max(0, pontoPedidoNumber(req.body?.valor));

    if (!aba || !pontoPedidoIsPlanningSheet(aba)) {
      return res.status(400).json({ ok: false, error: 'Aba de Ponto de Pedido inválida.' });
    }
    if (!modelo) {
      return res.status(400).json({ ok: false, error: 'Modelo não informado.' });
    }

    await pontoPedidoSaveManualValue({
      aba,
      modelo,
      value: valor,
      field: 'pedido_rufino',
    });

    return res.json({ ok: true, aba, modelo, pedidoRufino: valor });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/pedido-rufino:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao salvar Pedido Rufino.',
    });
  }
});

app.post('/api/ponto-pedido/pedido-controladoria', async (req, res) => {
  try {
    const aba = String(req.body?.aba || '').trim();
    const modelo = String(req.body?.modeloComCor || req.body?.modelo || '').trim();
    const valor = Math.max(0, pontoPedidoNumber(req.body?.valor));

    if (!aba || !pontoPedidoIsPlanningSheet(aba)) {
      return res.status(400).json({ ok: false, error: 'Aba de Ponto de Pedido inválida.' });
    }
    if (!modelo) {
      return res.status(400).json({ ok: false, error: 'Modelo não informado.' });
    }

    await pontoPedidoSaveManualValue({
      aba,
      modelo,
      value: valor,
      field: 'sugestao_coordenador',
    });

    return res.json({ ok: true, aba, modelo, pedidoControladoria: valor });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/pedido-controladoria:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao salvar sugestão da Controladoria.',
    });
  }
});

    function pontoPedidoStatusBlocksPurchase(status: any): boolean {
  const normalized = pontoPedidoNormalizeHeader(status || '');
  return (
    normalized.includes('NAO HA COMO PEDIR') ||
    normalized.includes('OBSOLETO')
  );
}

type PontoPedidoTransferSuggestion = {
  modelo: string;
  origem: string;
  destino: string;
  quantidade: number;
  sobraOrigemAntes: number;
  necessidadeDestinoAntes: number;
};

function pontoPedidoBuildTransferSuggestions(
  rows: any[]
): PontoPedidoTransferSuggestion[] {
  const groups = new Map<string, any[]>();

  (rows || []).forEach((row) => {
    if (pontoPedidoStatusBlocksPurchase(row?.status)) return;

    const modelo = String(
      row?.modeloComCor ||
      row?.modelo ||
      ''
    ).trim();

    const key = pontoPedidoProductKey(modelo);
    if (!key) return;

    const list = groups.get(key) || [];
    list.push(row);
    groups.set(key, list);
  });

  const transfers: PontoPedidoTransferSuggestion[] = [];

  groups.forEach((groupRows) => {
    const donors = groupRows
      .map((row) => ({
        row,
        available: Math.max(0, Math.floor(pontoPedidoNumber(row?.sobra))),
      }))
      .filter((item) => item.available > 0)
      .sort((a, b) => b.available - a.available);

    const receivers = groupRows
    .map((row) => ({
      row,
      need: Math.max(
          0,
          Math.ceil(
            pontoPedidoNumber(
              row?.sugestaoNovoPedido ?? row?.sugestao
            )
          )
        ),
    }))
      .filter((item) => item.need > 0)
      .sort((a, b) => b.need - a.need);

    donors.forEach((donor) => {
      for (const receiver of receivers) {
        if (donor.available <= 0) break;
        if (receiver.need <= 0) continue;

        const origem = String(
          donor.row?.stateLabel ||
          donor.row?.state ||
          donor.row?.aba ||
          ''
        ).trim();

        const destino = String(
          receiver.row?.stateLabel ||
          receiver.row?.state ||
          receiver.row?.aba ||
          ''
        ).trim();

        if (!origem || !destino || origem === destino) continue;

        const quantidade = Math.min(
          donor.available,
          receiver.need
        );

        if (quantidade <= 0) continue;

        transfers.push({
          modelo: String(
            donor.row?.modeloComCor ||
            donor.row?.modelo ||
            receiver.row?.modeloComCor ||
            receiver.row?.modelo ||
            ''
          ),
          origem,
          destino,
          quantidade,
          sobraOrigemAntes: Math.max(
            0,
            Math.floor(pontoPedidoNumber(donor.row?.sobra))
          ),
          necessidadeDestinoAntes: Math.max(
            0,
            Math.ceil(
              pontoPedidoNumber(
                receiver.row?.sugestaoNovoPedido ??
                receiver.row?.sugestao
              )
            )
          ),
        });

        donor.available -= quantidade;
        receiver.need -= quantidade;
      }
    });
  });

  return transfers
    .sort((a, b) => b.quantidade - a.quantidade)
    .slice(0, 120);
}

app.post('/api/ponto-pedido/auto-planejar', async (req, res) => {
  try {
    const category = pontoPedidoNormalizeHeader(
      req.body?.categoria || 'APARELHOS'
    );

    const network = await pontoPedidoBuildCategoryNetworkRows(
      category,
      false,
      false
    );

    if (!network.planningTabs.length || !network.rows.length) {
      return res.status(404).json({
        ok: false,
        error: 'Nenhuma aba/modelo foi encontrado para montar o ponto de pedido.',
      });
    }

    const transfers = pontoPedidoBuildTransferSuggestions(network.rows);

    const transferInMap = new Map<string, number>();
    transfers.forEach((item) => {
      const key =
        `${pontoPedidoProductKey(item.modelo)}::` +
        `${pontoPedidoNormalizeHeader(item.destino)}`;

      transferInMap.set(
        key,
        (transferInMap.get(key) || 0) + item.quantidade
      );
    });

    const updates: PontoPedidoManualSnapshotRow[] = network.rows.map((row: any) => {
      const blocked = pontoPedidoStatusBlocksPurchase(row?.status);
      const transferKey =
        `${pontoPedidoProductKey(row?.modeloComCor || row?.modelo)}::` +
        `${pontoPedidoNormalizeHeader(row?.stateLabel || row?.state || row?.aba)}`;

      const transferenciaEntrada = transferInMap.get(transferKey) || 0;
      const sugestaoBruta = Math.max(
        0,
        Math.ceil(
          pontoPedidoNumber(
            row?.sugestaoNovoPedido ?? row?.sugestaoPedido ?? row?.sugestao
          )
        )
      );

      // A sugestão automática do Rufino parte da necessidade de novo pedido
      // já calculada com estoque, backlog e pedido faturado.
      // Aqui descontamos somente as transferências disponíveis na rede.
      // O LLM não inventa a quantidade.
      const pedidoRufino = blocked
        ? 0
        : Math.max(
            0,
            Math.ceil(
              sugestaoBruta - transferenciaEntrada
            )
          );

      return {
        aba: String(row?.aba || ''),
        modelo: String(row?.modeloComCor || row?.modelo || ''),
        pedidoRufino,
        pedidoControladoria: pontoPedidoNumber(row?.pedidoControladoria),
      };
    });

    await pontoPedidoSaveManualSnapshot(updates, false);

    const modelosComPedido = updates.filter((item) => item.pedidoRufino > 0).length;
    const totalUnidades = updates.reduce(
      (sum, item) => sum + item.pedidoRufino,
      0
    );

    return res.json({
      ok: true,
      category,
      modelosAtualizados: updates.length,
      modelosComPedido,
      totalUnidades,
      transferencias: transfers,
      statesAnalyzed: Array.from(
        new Set(
          network.planningTabs.map(
            (tab) => tab.stateLabel || tab.state || tab.label
          )
        )
      ),
    });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/auto-planejar:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao preencher automaticamente o ponto de pedido.',
    });
  }
});

app.post('/api/ponto-pedido/finalizar', async (req, res) => {
  let db: any;
  try {
    const category = pontoPedidoNormalizeHeader(
      req.body?.categoria || 'APARELHOS'
    );

    const network = await pontoPedidoBuildCategoryNetworkRows(
      category,
      true,
      false
    );

    if (!network.planningTabs.length || !network.rows.length) {
      return res.status(404).json({
        ok: false,
        error: 'Nenhum dado disponível para finalizar o ponto de pedido.',
      });
    }

    const snapshotRows = network.rows.map((row: any) => ({
      aba: String(row?.aba || ''),
      state: String(row?.state || ''),
      stateLabel: String(row?.stateLabel || row?.state || ''),
      modelo: String(row?.modelo || ''),
      modeloComCor: String(row?.modeloComCor || row?.modelo || ''),
      status: String(row?.status || ''),
      vendas60: pontoPedidoNumber(row?.vendas60),
      estoque: pontoPedidoNumber(row?.estoque),
      backlogTotal: pontoPedidoNumber(row?.backlogTotal),
      pedidoFaturado: pontoPedidoNumber(row?.pedidoFaturado),
      sugestaoFaturarBacklog: pontoPedidoNumber(row?.sugestaoFaturarBacklog),
      sugestaoNovoPedido: pontoPedidoNumber(row?.sugestaoNovoPedido),
      pedidoControladoria: pontoPedidoNumber(row?.pedidoControladoria),
      pedidoRufino: pontoPedidoNumber(row?.pedidoRufino),
      sobra: pontoPedidoNumber(row?.sobra),
    }));

    const finalRows = snapshotRows.filter((row) => row.pedidoRufino > 0);
    const totalUnidades = finalRows.reduce(
      (sum, row) => sum + row.pedidoRufino,
      0
    );

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const displayDate = new Date().toLocaleString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
    });
    const nome = String(req.body?.nome || '').trim() ||
      `Ponto de Pedido ${category} - ${displayDate}`;

    const payload = {
      version: 1,
      categoria: category,
      criadoEm: now,
      tabs: network.planningTabs,
      rows: snapshotRows,
    };

    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    await pontoPedidoEnsureReadyOrdersTable(db);
    await db.run(`
      INSERT INTO ponto_pedido_prontos (
        id, nome, categoria, criado_em, atualizado_em,
        total_modelos, total_unidades, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      id,
      nome,
      category,
      now,
      now,
      finalRows.length,
      totalUnidades,
      JSON.stringify(payload),
    ]);

    return res.json({
      ok: true,
      pedido: {
        id,
        nome,
        categoria: category,
        criadoEm: now,
        totalModelos: finalRows.length,
        totalUnidades,
      },
    });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/finalizar:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao finalizar o ponto de pedido.',
    });
  } finally {
    if (db) {
      try { await db.close(); } catch {}
    }
  }
});

app.get('/api/ponto-pedido/pedidos-prontos', async (req, res) => {
  let db: any;
  try {
    const category = pontoPedidoNormalizeHeader(req.query.categoria || '');
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    await pontoPedidoEnsureReadyOrdersTable(db);

    const rows = category
      ? await db.all(`
          SELECT id, nome, categoria, criado_em, atualizado_em,
                 total_modelos, total_unidades
          FROM ponto_pedido_prontos
          WHERE categoria = ?
          ORDER BY criado_em DESC
        `, [category])
      : await db.all(`
          SELECT id, nome, categoria, criado_em, atualizado_em,
                 total_modelos, total_unidades
          FROM ponto_pedido_prontos
          ORDER BY criado_em DESC
        `);

    return res.json({
      ok: true,
      rows: (rows || []).map((row: any) => ({
        id: String(row.id),
        nome: String(row.nome),
        categoria: String(row.categoria),
        criadoEm: String(row.criado_em),
        atualizadoEm: String(row.atualizado_em),
        totalModelos: pontoPedidoNumber(row.total_modelos),
        totalUnidades: pontoPedidoNumber(row.total_unidades),
      })),
    });
  } catch (error: any) {
    console.error('Erro /api/ponto-pedido/pedidos-prontos:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao listar pedidos prontos.',
    });
  } finally {
    if (db) {
      try { await db.close(); } catch {}
    }
  }
});

app.post('/api/ponto-pedido/pedidos-prontos/:id/restaurar', async (req, res) => {
  let db: any;
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ ok: false, error: 'Pedido não informado.' });
    }

    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    await pontoPedidoEnsureReadyOrdersTable(db);

    const saved = await db.get(`
      SELECT id, nome, categoria, payload_json
      FROM ponto_pedido_prontos
      WHERE id = ?
    `, [id]);

    if (!saved) {
      return res.status(404).json({ ok: false, error: 'Pedido pronto não encontrado.' });
    }

    let payload: any = null;
    try {
      payload = JSON.parse(String(saved.payload_json || '{}'));
    } catch {
      payload = null;
    }

    const snapshotRows = Array.isArray(payload?.rows) ? payload.rows : [];
    const items: PontoPedidoManualSnapshotRow[] = snapshotRows.map((row: any) => ({
      aba: String(row?.aba || ''),
      modelo: String(row?.modeloComCor || row?.modelo || ''),
      pedidoRufino: pontoPedidoNumber(row?.pedidoRufino),
      pedidoControladoria: pontoPedidoNumber(row?.pedidoControladoria),
    }));

    await db.close();
    db = null;

    await pontoPedidoSaveManualSnapshot(items, true);

    return res.json({
      ok: true,
      id,
      nome: String(saved.nome),
      categoria: String(saved.categoria),
      restoredRows: items.length,
      firstTab: String(payload?.tabs?.[0]?.id || ''),
    });
  } catch (error: any) {
    console.error('Erro ao restaurar pedido pronto:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao restaurar pedido pronto.',
    });
  } finally {
    if (db) {
      try { await db.close(); } catch {}
    }
  }
});

app.delete('/api/ponto-pedido/pedidos-prontos/:id', async (req, res) => {
  let db: any;
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      return res.status(400).json({ ok: false, error: 'Pedido não informado.' });
    }

    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    await pontoPedidoEnsureReadyOrdersTable(db);
    const result = await db.run(
      'DELETE FROM ponto_pedido_prontos WHERE id = ?',
      [id]
    );

    if (!result?.changes) {
      return res.status(404).json({ ok: false, error: 'Pedido pronto não encontrado.' });
    }

    return res.json({ ok: true, id });
  } catch (error: any) {
    console.error('Erro ao excluir pedido pronto:', error);
    return res.status(500).json({
      ok: false,
      error: error?.message || 'Falha ao excluir pedido pronto.',
    });
  } finally {
    if (db) {
      try { await db.close(); } catch {}
    }
  }
});

function pontoPedidoBuildVisualAiReport(
  rows: any[],
  transfers: PontoPedidoTransferSuggestion[] = [],
  stateSummary: any[] = [],
  escopo = 'REDE'
) {
  const safeRows = Array.isArray(rows) ? rows : [];

  const transferInMap = new Map<string, number>();
  transfers.forEach((item) => {
    const key =
      `${pontoPedidoProductKey(item.modelo)}::` +
      `${pontoPedidoNormalizeHeader(item.destino)}`;

    transferInMap.set(
      key,
      (transferInMap.get(key) || 0) + pontoPedidoNumber(item.quantidade)
    );
  });

  const decorated = safeRows.map((row) => {
    const blocked = pontoPedidoStatusBlocksPurchase(row?.status);
    const stateLabel = String(
      row?.stateLabel || row?.state || row?.aba || 'SEM ESTADO'
    );
    const model = String(row?.modeloComCor || row?.modelo || '');
    const transferKey =
      `${pontoPedidoProductKey(model)}::` +
      `${pontoPedidoNormalizeHeader(stateLabel)}`;
    const transferenciaEntrada = transferInMap.get(transferKey) || 0;
    const novoPedidoBruto = blocked
      ? 0
      : Math.max(0, Math.ceil(pontoPedidoNumber(row?.sugestaoNovoPedido ?? row?.sugestao)));
    const novoPedidoLiquido = blocked
      ? 0
      : Math.max(0, novoPedidoBruto - transferenciaEntrada);
    const faturarBacklog = blocked
      ? 0
      : Math.max(0, Math.ceil(pontoPedidoNumber(row?.sugestaoFaturarBacklog)));
    const riscoRuptura =
      !blocked &&
      pontoPedidoNumber(row?.vendas60) > 0 &&
      (
        pontoPedidoNumber(row?.estoque) <= 0 ||
        pontoPedidoNumber(row?.saldo60) < 0 ||
        (row?.coberturaDias !== null && pontoPedidoNumber(row?.coberturaDias) < 20)
      );

    let prioridade: 'ALTA' | 'MEDIA' | 'BAIXA' = 'BAIXA';
    if (
      riscoRuptura ||
      novoPedidoLiquido >= 30 ||
      faturarBacklog >= 30
    ) {
      prioridade = 'ALTA';
    } else if (
      novoPedidoLiquido > 0 ||
      faturarBacklog > 0 ||
      pontoPedidoNumber(row?.sobra) > 0
    ) {
      prioridade = 'MEDIA';
    }

    let action = 'MANTER';
    let quantity = 0;

    if (blocked) {
      action = 'BLOQUEADO';
    } else if (novoPedidoLiquido > 0) {
      action = 'NOVO PEDIDO';
      quantity = novoPedidoLiquido;
    } else if (faturarBacklog > 0) {
      action = 'FATURAR BACKLOG';
      quantity = faturarBacklog;
    } else if (riscoRuptura) {
      action = 'REVISAR RUPTURA';
    } else if (pontoPedidoNumber(row?.sobra) > 0) {
      action = 'SOBRA / TRANSFERIR';
      quantity = Math.round(pontoPedidoNumber(row?.sobra));
    }

    const facts = [
      `V60 ${Math.round(pontoPedidoNumber(row?.vendas60))}`,
      `estoque ${Math.round(pontoPedidoNumber(row?.estoque))}`,
      `backlog ${Math.round(pontoPedidoNumber(row?.backlogTotal))}`,
      `faturado ${Math.round(pontoPedidoNumber(row?.pedidoFaturado))}`,
    ];

    if (transferenciaEntrada > 0) {
      facts.push(`transf. entrada ${Math.round(transferenciaEntrada)}`);
    }

    return {
      state: stateLabel,
      model,
      status: String(row?.status || ''),
      action,
      quantity,
      priority: prioridade,
      vendas60: Math.round(pontoPedidoNumber(row?.vendas60)),
      estoque: Math.round(pontoPedidoNumber(row?.estoque)),
      backlog: Math.round(pontoPedidoNumber(row?.backlogTotal)),
      pedidoFaturado: Math.round(pontoPedidoNumber(row?.pedidoFaturado)),
      coberturaDias:
        row?.coberturaDias === null ? null : Math.round(pontoPedidoNumber(row?.coberturaDias)),
      sobra: Math.round(pontoPedidoNumber(row?.sobra)),
      saldo60: Math.round(pontoPedidoNumber(row?.saldo60)),
      faturarBacklog,
      novoPedidoBruto,
      transferenciaEntrada: Math.round(transferenciaEntrada),
      novoPedidoLiquido,
      justificativa: facts.join(' | '),
      blocked,
      riscoRuptura,
    };
  });

  const eligible = decorated.filter((row) => !row.blocked);
  const blocked = decorated.filter((row) => row.blocked);

  const priorityItems = eligible
    .filter(
      (row) =>
        row.novoPedidoLiquido > 0 ||
        row.faturarBacklog > 0 ||
        row.riscoRuptura
    )
    .sort((a, b) => {
      const weight = (value: string) => value === 'ALTA' ? 3 : value === 'MEDIA' ? 2 : 1;
      return (
        weight(b.priority) - weight(a.priority) ||
        b.novoPedidoLiquido - a.novoPedidoLiquido ||
        b.faturarBacklog - a.faturarBacklog
      );
    })
    .slice(0, 30);

  const backlogItems = eligible
    .filter((row) => row.faturarBacklog > 0)
    .sort((a, b) => b.faturarBacklog - a.faturarBacklog)
    .slice(0, 30);

  const newOrderItems = eligible
    .filter((row) => row.novoPedidoLiquido > 0)
    .sort((a, b) => b.novoPedidoLiquido - a.novoPedidoLiquido)
    .slice(0, 40);

  const riskItems = eligible
    .filter((row) => row.riscoRuptura)
    .sort((a, b) => a.saldo60 - b.saldo60)
    .slice(0, 30);

  const surplusItems = eligible
    .filter((row) => row.sobra > 0)
    .sort((a, b) => b.sobra - a.sobra)
    .slice(0, 30);

  const totals = {
    vendas60: decorated.reduce((sum, row) => sum + row.vendas60, 0),
    estoque: decorated.reduce((sum, row) => sum + row.estoque, 0),
    backlog: decorated.reduce((sum, row) => sum + row.backlog, 0),
    pedidoFaturado: decorated.reduce((sum, row) => sum + row.pedidoFaturado, 0),
    faturarBacklog: eligible.reduce((sum, row) => sum + row.faturarBacklog, 0),
    novosPedidos: eligible.reduce((sum, row) => sum + row.novoPedidoLiquido, 0),
    sobra: eligible.reduce((sum, row) => sum + row.sobra, 0),
    transferencias: transfers.length,
    unidadesTransferir: transfers.reduce(
      (sum, item) => sum + pontoPedidoNumber(item.quantidade),
      0
    ),
    riscos: riskItems.length,
    bloqueados: blocked.length,
  };

  return {
    version: 1,
    escopo,
    generatedAt: new Date().toISOString(),
    totals,
    states: stateSummary,
    priorityItems,
    backlogItems,
    newOrderItems,
    riskItems,
    surplusItems,
    blockedItems: blocked.slice(0, 30),
    transfers: transfers.slice(0, 40),
  };
}

function pontoPedidoDeterministicPurchaseAnalysis(
  rows: any[],
  aba: string,
  transfers: PontoPedidoTransferSuggestion[] = [],
  escopo = 'ABA'
): string {
  const safeRows = Array.isArray(rows) ? rows : [];
  const eligibleRows = safeRows.filter(
    (row) => !pontoPedidoStatusBlocksPurchase(row?.status)
  );

  const blockedRows = safeRows.filter(
    (row) => pontoPedidoStatusBlocksPurchase(row?.status)
  );

  const transferIn = new Map<string, number>();
  transfers.forEach((item) => {
    const key =
      `${pontoPedidoProductKey(item.modelo)}::` +
      `${pontoPedidoNormalizeHeader(item.destino)}`;

    transferIn.set(
      key,
      (transferIn.get(key) || 0) + item.quantidade
    );
  });

  const transferInForRow = (row: any) => {
    const modelKey = pontoPedidoProductKey(
      row?.modeloComCor || row?.modelo
    );
    const stateKey = pontoPedidoNormalizeHeader(
      row?.stateLabel || row?.state || row?.aba
    );

    return transferIn.get(`${modelKey}::${stateKey}`) || 0;
  };

  const backlog = eligibleRows
    .filter(
      (row) =>
        pontoPedidoNumber(row?.sugestaoFaturarBacklog) > 0
    )
    .sort(
      (a, b) =>
        pontoPedidoNumber(b?.sugestaoFaturarBacklog) -
        pontoPedidoNumber(a?.sugestaoFaturarBacklog)
    );

  const newOrders = eligibleRows
    .map((row) => {
      const original = Math.max(
        0,
        Math.ceil(
          pontoPedidoNumber(
            row?.sugestaoNovoPedido ?? row?.sugestao
          )
        )
      );

      const transferencia = transferInForRow(row);
      const liquido = Math.max(0, original - transferencia);

      return {
        ...row,
        transferenciaSugerida: transferencia,
        sugestaoLiquidaPosTransferencia: liquido,
      };
    })
    .filter(
      (row) =>
        pontoPedidoNumber(
          row?.sugestaoLiquidaPosTransferencia
        ) > 0
    )
    .sort(
      (a, b) =>
        pontoPedidoNumber(
          b?.sugestaoLiquidaPosTransferencia
        ) -
        pontoPedidoNumber(
          a?.sugestaoLiquidaPosTransferencia
        )
    );

  const surplus = eligibleRows
    .filter((row) => pontoPedidoNumber(row?.sobra) > 0)
    .sort(
      (a, b) =>
        pontoPedidoNumber(b?.sobra) -
        pontoPedidoNumber(a?.sobra)
    );

  const critical = eligibleRows
    .filter(
      (row) =>
        pontoPedidoNumber(row?.vendas60) > 0 &&
        (
          pontoPedidoNumber(row?.estoque) <= 0 ||
          pontoPedidoNumber(row?.saldo60) < 0
        )
    )
    .sort(
      (a, b) =>
        pontoPedidoNumber(a?.saldo60) -
        pontoPedidoNumber(b?.saldo60)
    );

  const stateMap = new Map<string, {
    vendas60: number;
    estoque: number;
    backlog: number;
    sobra: number;
    novos: number;
  }>();

  safeRows.forEach((row) => {
    const estado = String(
      row?.stateLabel ||
      row?.state ||
      row?.aba ||
      'SEM ESTADO'
    );

    const current = stateMap.get(estado) || {
      vendas60: 0,
      estoque: 0,
      backlog: 0,
      sobra: 0,
      novos: 0,
    };

    current.vendas60 += pontoPedidoNumber(row?.vendas60);
    current.estoque += pontoPedidoNumber(row?.estoque);
    current.backlog += pontoPedidoNumber(row?.backlogTotal);
    current.sobra += pontoPedidoNumber(row?.sobra);

    if (!pontoPedidoStatusBlocksPurchase(row?.status)) {
      current.novos += pontoPedidoNumber(
        row?.sugestaoNovoPedido ?? row?.sugestao
      );
    }

    stateMap.set(estado, current);
  });

  const top = (
    items: any[],
    mapper: (row: any) => string,
    limit = 10
  ) =>
    items
      .slice(0, limit)
      .map((row, index) => `${index + 1}. ${mapper(row)}`)
      .join('\n');

  const stateLines = Array.from(stateMap.entries())
    .map(
      ([estado, values]) =>
        `${estado}: V60 ${Math.round(values.vendas60)} | ` +
        `estoque ${Math.round(values.estoque)} | ` +
        `backlog ${Math.round(values.backlog)} | ` +
        `sobra >4 semanas ${Math.round(values.sobra)} | ` +
        `novos pedidos brutos ${Math.round(values.novos)}`
    )
    .join('\n');

  const transferLines = transfers.length
    ? top(
        transfers,
        (item) =>
          `${item.modelo}: ${item.origem} → ${item.destino} | ` +
          `${item.quantidade} un.`,
        15
      )
    : 'Nenhuma transferência objetiva encontrada entre as sobras e necessidades atuais.';

  return [
    `Resumo de compra — ${escopo === 'REDE' ? 'REDE COMPLETA' : aba}`,
    '',
    'Resumo por estado:',
    stateLines || 'Sem estados disponíveis.',
    '',
    `Modelos bloqueados/obsoletos: ${blockedRows.length}. ` +
      'Eles não entram em recomendações de compra, faturamento sugerido ou transferência.',
    '',
    'Transferências sugeridas antes de comprar:',
    transferLines,
    '',
    backlog.length
      ? `Faturamento de backlog prioritário:\n${top(
          backlog,
          (row) =>
            `${row.modeloComCor || row.modelo} — ` +
            `${row.stateLabel || row.state || row.aba}: ` +
            `${pontoPedidoNumber(row.sugestaoFaturarBacklog)} un.`
        )}`
      : 'Sem necessidade relevante de faturamento de backlog entre os itens elegíveis.',
    '',
    newOrders.length
      ? `Novos pedidos após transferências:\n${top(
          newOrders,
          (row) =>
            `${row.modeloComCor || row.modelo} — ` +
            `${row.stateLabel || row.state || row.aba}: ` +
            `${pontoPedidoNumber(row.sugestaoLiquidaPosTransferencia)} un. ` +
            `(bruto ${pontoPedidoNumber(row.sugestaoNovoPedido ?? row.sugestao)}, ` +
            `transferência ${pontoPedidoNumber(row.transferenciaSugerida)}).`
        )}`
      : 'Sem novos pedidos líquidos após considerar transferências.',
    '',
    surplus.length
      ? `Maiores sobras acima de 4 semanas de cobertura:\n${top(
          surplus,
          (row) =>
            `${row.modeloComCor || row.modelo} — ` +
            `${row.stateLabel || row.state || row.aba}: ` +
            `${pontoPedidoNumber(row.sobra)} un. de sobra, ` +
            `estoque ${pontoPedidoNumber(row.estoque)}, ` +
            `V60 ${pontoPedidoNumber(row.vendas60)}.`
        )}`
      : 'Sem sobras relevantes acima de quatro semanas.',
    '',
    critical.length
      ? `Riscos de ruptura:\n${top(
          critical,
          (row) =>
            `${row.modeloComCor || row.modelo} — ` +
            `${row.stateLabel || row.state || row.aba}: ` +
            `estoque ${pontoPedidoNumber(row.estoque)}, ` +
            `V60 ${pontoPedidoNumber(row.vendas60)}, ` +
            `saldo60 ${pontoPedidoNumber(row.saldo60)}.`
        )}`
      : 'Sem ruptura evidente nos itens elegíveis analisados.',
  ].join('\n');
}

app.post('/api/ponto-pedido/analise-ia', async (req, res) => {
  try {
    const aba = String(req.body?.aba || '').trim();
    const pergunta = String(req.body?.pergunta || '').trim();
    const escopo = String(req.body?.escopo || 'REDE')
      .trim()
      .toUpperCase();

    const category = pontoPedidoNormalizeHeader(
      req.body?.categoria || 'APARELHOS'
    );

    const inputRows = Array.isArray(req.body?.rows)
      ? req.body.rows
      : [];

    let analysisRows: any[] = [];
    let statesAnalyzed: string[] = [];

    if (escopo === 'REDE') {
      const cache = await pontoPedidoLoadWorkbook(false);
      const workbook = cache.workbook;
      const today = pontoPedidoBrazilTodayIso();

      const planningTabs = workbook.SheetNames
        .filter(pontoPedidoIsPlanningSheet)
        .map(pontoPedidoPlanningTabMeta)
        .filter(
          (tab) =>
            pontoPedidoNormalizeHeader(tab.category) === category
        );

      if (!planningTabs.length) {
        return res.status(404).json({
          ok: false,
          error:
            'Nenhuma aba da categoria selecionada foi encontrada para a análise da rede.',
        });
      }

      const builtTabs = await Promise.all(
        planningTabs.map(async (tab) => {
          const built = await pontoPedidoBuildSheetData({
            workbook,
            sheetName: tab.id,
            today,
            forceRefresh: false,
            includeManual: true,
          });

          return {
            tab,
            rows: built.rows,
          };
        })
      );

      analysisRows = builtTabs.flatMap(({ tab, rows }) =>
        rows.map((row: any) => ({
          ...row,
          aba: tab.id,
          state: tab.state,
          stateLabel: tab.stateLabel || tab.state,
          category: tab.category,
        }))
      );

      statesAnalyzed = Array.from(
        new Set(
          planningTabs.map(
            (tab) => tab.stateLabel || tab.state || tab.label
          )
        )
      );
    } else {
      if (!aba || !pontoPedidoIsPlanningSheet(aba)) {
        return res.status(400).json({
          ok: false,
          error: 'Aba de Ponto de Pedido inválida.',
        });
      }

      analysisRows = inputRows.map((row: any) => ({
        ...row,
        aba,
      }));

      statesAnalyzed = [
        String(
          req.body?.stateLabel ||
          req.body?.state ||
          aba
        ),
      ];
    }

    if (!analysisRows.length) {
      return res.status(400).json({
        ok: false,
        error: 'Não há dados de compra para analisar.',
      });
    }

    const normalizedRows = analysisRows.map((row: any) => ({
      modelo: String(row?.modelo || row?.modeloComCor || '').slice(0, 140),
      modeloComCor: String(row?.modeloComCor || row?.modelo || '').slice(0, 140),
      aba: String(row?.aba || '').slice(0, 100),
      state: String(row?.state || '').slice(0, 40),
      stateLabel: String(row?.stateLabel || row?.state || '').slice(0, 80),
      status: String(row?.status || '').slice(0, 80),
      pedidoFaturado: pontoPedidoNumber(row?.pedidoFaturado),
      sugestaoEstoqueDobrado: pontoPedidoNumber(row?.sugestaoEstoqueDobrado),
      vendas15: pontoPedidoNumber(row?.vendas15),
      vendas30: pontoPedidoNumber(row?.vendas30),
      vendas45: pontoPedidoNumber(row?.vendas45),
      vendas60: pontoPedidoNumber(row?.vendas60),
      estoque: pontoPedidoNumber(row?.estoque),
      pendente: pontoPedidoNumber(row?.pendente),
      backlogTotal: pontoPedidoNumber(row?.backlogTotal),
      semanas:
        row?.weeks && typeof row.weeks === 'object'
          ? row.weeks
          : row?.semanas && typeof row.semanas === 'object'
            ? row.semanas
            : {},
      vmd: pontoPedidoNumber(
        row?.vendasMediaDia ?? row?.vmd
      ),
      coberturaDias:
        row?.coberturaAtualDias === null ||
        row?.coberturaDias === null
          ? null
          : pontoPedidoNumber(
              row?.coberturaAtualDias ?? row?.coberturaDias
            ),
      saldo15: pontoPedidoNumber(
        row?.previsao15 ?? row?.saldo15
      ),
      saldo30: pontoPedidoNumber(
        row?.previsao30 ?? row?.saldo30
      ),
      saldo45: pontoPedidoNumber(
        row?.previsao45 ?? row?.saldo45
      ),
      saldo60: pontoPedidoNumber(
        row?.previsao60 ?? row?.saldo60
      ),
      sugestaoFaturarBacklog: pontoPedidoNumber(
        row?.sugestaoFaturarBacklog
      ),
      sugestaoNovoPedido: pontoPedidoNumber(
        row?.sugestaoNovoPedido ?? row?.sugestao
      ),
      sugestao: pontoPedidoNumber(
        row?.sugestaoNovoPedido ?? row?.sugestao
      ),
      pedidoControladoria: pontoPedidoNumber(
        row?.pedidoControladoria
      ),
      pedidoRufino: pontoPedidoNumber(row?.pedidoRufino),
      sobra: pontoPedidoNumber(row?.sobra),
      estoqueAlvo4Semanas: pontoPedidoNumber(
        row?.estoqueAlvo4Semanas
      ),
    }));

    const transfers =
      escopo === 'REDE'
        ? pontoPedidoBuildTransferSuggestions(normalizedRows)
        : [];

    const deterministic =
      pontoPedidoDeterministicPurchaseAnalysis(
        normalizedRows,
        aba || 'REDE',
        transfers,
        escopo
      );

    const stateSummary = Array.from(
      normalizedRows.reduce((map, row) => {
        const key = row.stateLabel || row.state || row.aba || 'SEM ESTADO';
        const current = map.get(key) || {
          estado: key,
          vendas60: 0,
          estoque: 0,
          backlog: 0,
          sobra: 0,
          novosPedidos: 0,
          faturarBacklog: 0,
        };

        current.vendas60 += row.vendas60;
        current.estoque += row.estoque;
        current.backlog += row.backlogTotal;
        current.sobra += row.sobra;

        if (!pontoPedidoStatusBlocksPurchase(row.status)) {
          current.novosPedidos += row.sugestaoNovoPedido;
          current.faturarBacklog += row.sugestaoFaturarBacklog;
        }

        map.set(key, current);
        return map;
      }, new Map<string, any>()).values()
    );

    const transferInMap = new Map<string, number>();
    transfers.forEach((item) => {
      const key =
        `${pontoPedidoProductKey(item.modelo)}::` +
        `${pontoPedidoNormalizeHeader(item.destino)}`;
      transferInMap.set(
        key,
        (transferInMap.get(key) || 0) + item.quantidade
      );
    });

    const relevantRows = normalizedRows
      .map((row) => {
        const transferKey =
          `${pontoPedidoProductKey(row.modeloComCor || row.modelo)}::` +
          `${pontoPedidoNormalizeHeader(row.stateLabel || row.state || row.aba)}`;

        const transferenciaEntrada =
          transferInMap.get(transferKey) || 0;

        return {
          ...row,
          bloqueadoParaCompra:
            pontoPedidoStatusBlocksPurchase(row.status),
          transferenciaEntrada,
          novoPedidoLiquidoPosTransferencia:
            pontoPedidoStatusBlocksPurchase(row.status)
              ? 0
              : Math.max(
                  0,
                  row.sugestaoNovoPedido - transferenciaEntrada
                ),
        };
      })
      .filter(
        (row) =>
          row.vendas60 > 0 ||
          row.estoque > 0 ||
          row.backlogTotal > 0 ||
          row.sobra > 0 ||
          row.sugestaoFaturarBacklog > 0 ||
          row.sugestaoNovoPedido > 0 ||
          row.pedidoControladoria > 0 ||
          row.pedidoRufino > 0
      )
      .sort((a: any, b: any) => {
        const score = (row: any) =>
          (row.bloqueadoParaCompra ? -100000 : 0) +
          Math.max(0, row.novoPedidoLiquidoPosTransferencia) * 200 +
          Math.max(0, row.sugestaoFaturarBacklog) * 100 +
          Math.max(0, -row.saldo60) * 30 +
          Math.max(0, row.sobra) * 20 +
          row.vendas60;

        return score(b) - score(a);
      })
      .slice(0, 350);

      const visualReport = pontoPedidoBuildVisualAiReport(
      normalizedRows,
      transfers,
      stateSummary,
      escopo
    );

    const apiKey = String(
      process.env.ANTHROPIC_API_KEY || ''
    ).trim();

    const model = String(
      process.env.CLAUDE_MODEL || ''
    ).trim();

    if (!apiKey || !model) {
    return res.json({
      ok: true,
      answer: deterministic,
      source: 'deterministic',

      report: visualReport,

      context: {
        escopo,
        statesAnalyzed,
        stateSummary,
        transferencias: transfers,
      },
    });
}

    const prompt = `
Você é o planejador sênior de compras e redistribuição de estoque do TeleFluxo.

ESCOPO:
${escopo === 'REDE'
  ? 'REDE COMPLETA. Analise TODOS os estados fornecidos em conjunto.'
  : `ABA ${aba}`}

OBJETIVO:
Montar um ponto de pedido realmente operacional, reduzindo ruptura, excesso e compra desnecessária.
Antes de comprar, procure oportunidades de TRANSFERÊNCIA entre estados.

REGRAS INEGOCIÁVEIS:
1. NUNCA recomende compra, faturamento sugerido ou transferência de produto com status "NÃO HÁ COMO PEDIR".
2. NUNCA recomende compra, faturamento sugerido ou transferência de produto com status "OBSOLETO".
3. Esses itens podem ser citados apenas em uma seção de BLOQUEADOS/OBSOLETOS, sem quantidade recomendada.
4. VENDAS 60 DIAS é a referência principal. V15/V30/V45 servem para tendência.
5. TOTAL EM BACKLOG já contém pendente + semana atual + próximas quatro semanas. Nunca some PENDENTE novamente.
6. PEDIDO FATURADO é compromisso já faturado e deve ser considerado antes de recomendar nova compra quando esse campo existir.
7. SOBRA significa SOMENTE estoque físico acima de quatro semanas de cobertura. NÃO é diferença entre backlog e faturamento de backlog.
8. SUGESTÃO DE NOVO PEDIDO = max(0, (Vendas 60 x 2) - (Estoque + Total em Backlog + Pedido Faturado)).
9. Em ACESSÓRIOS, Pedido Faturado é zero porque as abas ACE não possuem essa coluna.
10. Antes de sugerir NOVO PEDIDO, use as transferências possíveis das SOBRAS do mesmo modelo/cor entre estados.
11. Depois de uma transferência, reduza a necessidade de compra do estado destino pela quantidade transferida.
12. Não desconte PEDIDO FATURADO novamente depois da fórmula do novo pedido: ele já está considerado no cálculo.
13. Não transfira estoque se isso fizer o estado origem ficar abaixo de quatro semanas de cobertura.
14. Modelo sem giro não deve receber compra apenas porque está sem estoque.
15. Lançamentos devem ser analisados com cautela porque podem ter histórico curto.
16. Compare Sistema x Controladoria x Pedido Rufino, mas não trate pedido manual como verdade absoluta.
17. Não invente números. Toda recomendação deve citar V60, estoque, backlog, pedido faturado quando existir, sobra/transferência e necessidade final quando aplicável.

RESUMO POR ESTADO:
${JSON.stringify(stateSummary)}

TRANSFERÊNCIAS PRÉ-CALCULADAS:
${JSON.stringify(transfers)}

DADOS RELEVANTES DA REDE:
${JSON.stringify(relevantRows)}

PERGUNTA DO USUÁRIO:
${pergunta || 'Monte o ponto de pedido completo da rede.'}

FORMATO DA RESPOSTA TEXTUAL:

- Seja executivo e objetivo.
- Não repita todas as linhas das tabelas.
- Comece com um diagnóstico de 3 a 6 linhas.
- Depois liste no máximo 7 decisões-chave em bullets.
- Termine com uma conclusão curta sobre compra, faturamento e transferências.
- Os números detalhados serão exibidos pelo painel visual do sistema.

RELATÓRIO VISUAL PRÉ-CALCULADO PELO SISTEMA:
${JSON.stringify(visualReport)}


RESUMO DETERMINÍSTICO:
${deterministic}
`;

    const response = await fetch(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: 3500,
          temperature: 0.05,
          system:
            'Você é o planejador de compras do TeleFluxo. ' +
            'Priorize redistribuição de estoque antes de novas compras. ' +
            'Nunca recomende itens bloqueados ou obsoletos. ' +
            'Seja quantitativo, conservador e use somente os dados recebidos.',
          messages: [
            {
              role: 'user',
              content: prompt,
            },
          ],
        }),
      }
    );

    const payload: any = await response
      .json()
      .catch(() => null);

    if (!response.ok) {
    console.warn(
      'Ponto de Pedido IA: Claude falhou; usando análise determinística.',
      payload
    );

    return res.json({
      ok: true,
      answer: deterministic,
      source: 'deterministic',

      report: visualReport,

      context: {
        escopo,
        statesAnalyzed,
        stateSummary,
        transferencias: transfers,
      },
    });
  }

    const answer = Array.isArray(payload?.content)
      ? payload.content
          .filter((item: any) => item?.type === 'text')
          .map((item: any) => String(item?.text || ''))
          .join('\n')
          .trim()
      : '';

    return res.json({
      ok: true,
      answer: answer || deterministic,
      source: answer ? 'claude' : 'deterministic',

      report: visualReport,

      context: {
        escopo,
        statesAnalyzed,
        stateSummary,
        transferencias: transfers,
      },
    });
  } catch (error: any) {
    console.error(
      'Erro /api/ponto-pedido/analise-ia:',
      error
    );

    return res.status(500).json({
      ok: false,
      error:
        error?.message ||
        'Falha ao gerar análise de compra.',
    });
  }
});

// ==========================================
// 🚀 MÓDULO ESTOQUE X VENDAS (VERSÃO FINAL: FILTRO NA MEMÓRIA)
// ==========================================

app.get('/api/estoque-vendas', async (req, res) => {
    const { regiao_aba, start, end, category } = req.query;
    
    console.log(`\n🔎 [DEBUG] Iniciando Estoque x Vendas`);
    console.log(`👉 Filtros: Região=${regiao_aba}, Categoria=${category}`);

    // 1. CONFIGURAÇÃO DE FILTROS DE REGIÃO (SQL para Vendas e Keywords para Estoque)
    let filtroVendasSQL = "";
    let keywordsEstoque: string[] = []; 

    switch (regiao_aba) {
        case 'DF_GO':
            // Pega DF e GO (Vendas)
            filtroVendasSQL = "('DISTRITO FEDERAL', 'GOIAS', 'GOIÁS', 'BRASILIA', 'GO', 'DF')";
            // Palavras-chave para identificar lojas no Estoque
            keywordsEstoque = ['BRASILIA', 'TAGUATINGA', 'CONJUNTO', 'PARK', 'JK', 'IGUATEMI', 'BOULEVARD', 'TERRACO', 'PATIO', 'GOIANIA', 'FLAMBOYANT', 'PASSEIO', 'BURITI SHOPPING', 'PORTAL'];
            break;

        case 'MG': // Uberlândia e Uberaba
            filtroVendasSQL = "('MINAS GERAIS', 'MG', 'UBERLANDIA', 'UBERABA')";
            keywordsEstoque = ['UBERLANDIA', 'UBERABA'];
            break;

        case 'RV': // Rio Verde (Separado de GO)
            filtroVendasSQL = "('RIO VERDE')";
            keywordsEstoque = ['RIO VERDE']; 
            break;

        case 'REC': // Recife
            filtroVendasSQL = "('PERNAMBUCO', 'RECIFE', 'PE')";
            keywordsEstoque = ['RECIFE'];
            break;

        case 'JPA': // João Pessoa
            filtroVendasSQL = "('PARAIBA', 'JOAO PESSOA', 'PB')";
            keywordsEstoque = ['JOAO PESSOA', 'MANAIRA'];
            break;

        case 'FOR': // Fortaleza
            filtroVendasSQL = "('CEARA', 'FORTALEZA', 'CE')";
            keywordsEstoque = ['FORTALEZA', 'IGUATEMI FORTALEZA'];
            break;

        default:
            filtroVendasSQL = "('DISTRITO FEDERAL')"; 
            keywordsEstoque = ['BRASILIA'];
    }

    try {
        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        
        // 2. Busca TODAS as Vendas da região (sem filtrar categoria aqui para não perder dados por nome diferente)
        const vendas = await db.all(`
            SELECT 
                UPPER(descricao) as modelo, 
                SUM(quantidade) as qtd_venda,
                SUM(CASE WHEN regiao IN ('GOIAS', 'GOIÁS', 'GO') THEN quantidade ELSE 0 END) as qtd_venda_go
            FROM vendas 
            WHERE regiao IN ${filtroVendasSQL}
            AND data_emissao >= '${start}' AND data_emissao <= '${end}'
            GROUP BY UPPER(descricao)
        `);

        // Busca Inputs Manuais e Pendentes
        const manuais = await db.all(`SELECT * FROM sugestao_compras_manual WHERE regiao_aba = '${regiao_aba}'`);
        const pendentes = await db.all(`SELECT * FROM compras_pendentes`);
        
        await db.close();

        // 3. Busca TODO o Estoque (Puxamos tudo para filtrar no código com segurança)
        const estoqueRaw = await prisma.stock.findMany();
        
        console.log(`📦 Estoque Total Carregado do Banco: ${estoqueRaw.length} itens.`);

        // --- LÓGICA DE FILTRAGEM NA MEMÓRIA (INFALÍVEL) ---
        
        const categoriaAlvo = category && category !== 'TODAS' 
            ? String(category).toUpperCase().trim() 
            : null;

        const modelosPermitidos = new Set<string>(); // Lista VIP de modelos desta categoria
        const estoqueMap = new Map();
        
        estoqueRaw.forEach((item: any) => {
            // A. Normalização para comparação segura
            const itemCategoria = String(item.category || "").toUpperCase().trim();
            const storeName = String(item.storeName || "").toUpperCase();

            // B. FILTRO DE CATEGORIA: Se tiver filtro E for diferente, ignora este item
            if (categoriaAlvo && itemCategoria !== categoriaAlvo) {
                return; 
            }

            // Se chegou aqui, o item pertence à categoria escolhida!
            const mod = String(item.description).toUpperCase().trim();
            
            // Adiciona na Lista VIP (Isso permite mostrar a venda depois, mesmo se o estoque for 0 na loja)
            modelosPermitidos.add(mod);

            // C. FILTRO DE REGIÃO DO ESTOQUE
            // Verifica se a loja pertence à aba atual
            const pertenceRegiao = keywordsEstoque.some(key => storeName.includes(key));
            
            // Exceção: Não deixar Rio Verde entrar na aba DF_GO
            if (regiao_aba === 'DF_GO' && storeName.includes('RIO VERDE')) return;

            if (pertenceRegiao) {
                if (!estoqueMap.has(mod)) estoqueMap.set(mod, { total: 0, go: 0 });
                
                const qtd = Number(item.quantity) || 0;
                const entry = estoqueMap.get(mod);
                entry.total += qtd;

                // Lógica específica para separar GOIÁS dentro da aba DF_GO
                if (regiao_aba === 'DF_GO' && (storeName.includes('GOIANIA') || storeName.includes('BURITI') || storeName.includes('FLAMBOYANT') || storeName.includes('PASSEIO'))) {
                    if (!storeName.includes('RIO VERDE')) entry.go += qtd;
                }
            }
        });

        console.log(`✅ Modelos únicos encontrados na categoria ${category}: ${modelosPermitidos.size}`);

        // 4. MERGE FINAL (CRUZAMENTO DE DADOS)
        const map = new Map();
        
        const initModel = (m: string) => {
            if (!m) return null;
            const key = m.trim().toUpperCase();

            // 🔥 FILTRO FINAL: 
            // Se estamos filtrando por categoria, só criamos a linha se o modelo existir na lista de modelos do estoque.
            // Isso evita mostrar "Capa de Celular" quando filtrei "Smartphone".
            if (categoriaAlvo && !modelosPermitidos.has(key)) {
                return null;
            }

            if (!map.has(key)) map.set(key, { modelo: key, venda: 0, estoque: 0, venda_go: 0, estoque_go: 0, pendente: 0, faturado: 0, sugestao: 0, pedido: 0 });
            return map.get(key);
        }

        // Processa Vendas
        vendas.forEach((v: any) => {
            const item = initModel(v.modelo);
            if (item) {
                item.venda = v.qtd_venda || 0;
                if (regiao_aba === 'DF_GO') item.venda_go = v.qtd_venda_go || 0;
            }
        });

        // Processa Estoque (Do mapa já filtrado acima)
        for (const [modelo, dados] of estoqueMap.entries()) {
            const item = initModel(modelo);
            if (item) {
                item.estoque = dados.total;
                item.estoque_go = dados.go;
            }
        }

        // Processa Manuais
        manuais.forEach((m: any) => {
            const item = initModel(m.modelo);
            if (item) {
                item.faturado = m.faturado;
                item.sugestao = m.sugestao_coordenador;
                item.pedido = m.pedido_rufino;
            }
        });
        
        // Processa Pendentes
        pendentes.forEach((p: any) => {
             const item = initModel(p.modelo);
             if (item) item.pendente = p.quantidade_pendente;
        });

        // Retorna apenas linhas com movimento
        const resultado = Array.from(map.values()).filter(i => i.venda > 0 || i.estoque > 0);
        
        console.log(`🚀 Enviando ${resultado.length} linhas para o Frontend.`);
        res.json(resultado);

    } catch (e: any) {
        console.error("Erro Fatal na API:", e);
        res.status(500).json({ error: e.message, fallback: [] });
    }
});

// Rota para listar Categorias do Estoque (para o filtro)
app.get('/api/categories', async (req, res) => {
    try {
        // Busca categorias distintas usando Prisma
        const categories = await prisma.stock.findMany({
            select: { category: true },
            distinct: ['category'],
            orderBy: { category: 'asc' }
        });
        
        // Retorna apenas a lista de nomes limpa
        const list = categories
            .map(c => String(c.category || "").toUpperCase().trim())
            .filter(c => c !== "");
            
        // Remove duplicatas extras caso existam diferenças deespaço
        const uniqueList = [...new Set(list)];
        
        res.json(uniqueList);
    } catch (e) {
        res.json([]);
    }
});

// ==========================================
// 🛒 ROTA DE SINCRONIZAÇÃO DE COMPRAS (PENDENTES)
// ==========================================
app.post('/api/sync/compras-pendentes', async (req, res) => {
    const dados = req.body;

    // Validação básica
    if (!Array.isArray(dados)) {
        return res.status(400).json({ error: "Formato inválido. Envie uma lista." });
    }

    try {
        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        
        // Inicia Transação (Segurança)
        await db.exec("BEGIN TRANSACTION");
        
        // 1. Limpa a tabela anterior
        await db.exec("DELETE FROM compras_pendentes");

        // 2. Prepara a inserção otimizada
        const stmt = await db.prepare(`
            INSERT INTO compras_pendentes (modelo, quantidade_pendente) 
            VALUES (?, ?)
        `);

        for (const item of dados) {
            const modelo = String(item.modelo || "").toUpperCase().trim();
            const qtd = Number(item.quantidade_pendente) || 0;

            if (modelo && qtd > 0) {
                await stmt.run(modelo, qtd);
            }
        }

        await stmt.finalize();
        await db.exec("COMMIT");
        await db.close();

        console.log(`📦 Compras Pendentes Sincronizadas: ${dados.length} modelos.`);
        res.json({ success: true });

    } catch (e: any) {
        console.error("Erro Sync Compras:", e);
        res.status(500).json({ error: e.message });
    }
});

// ==========================================
// 📦 MÓDULO MALOTE (DISTRIBUIÇÃO INTELIGENTE CD)
// ==========================================
app.get('/api/malote', async (req, res) => {
    try {
        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        
        // 1. Busca Vendas dos últimos 30 dias para cálculo do VMD
        const vendas30d = await db.all(`
            SELECT 
                UPPER(descricao) as modelo, 
                cnpj_empresa,
                SUM(quantidade) as qtd_venda
            FROM vendas 
            WHERE data_emissao >= date('now', '-30 days')
            GROUP BY UPPER(descricao), cnpj_empresa
        `);

        // 2. Busca Estoque Atual via Prisma
        const estoqueRaw = await prisma.stock.findMany();
        
        // 3. Organização dos dados
        const cdName = "CD TAGUATINGA";
        const modelData: any = {};

        // Inicializa estrutura
        estoqueRaw.forEach((item: any) => {
            const mod = String(item.description).toUpperCase().trim();
            if (!modelData[mod]) {
                modelData[mod] = { modelo: mod, estoqueCD: 0, lojas: [], totalNecessidade: 0 };
            }
            
            if (item.storeName.toUpperCase().includes(cdName)) {
                modelData[mod].estoqueCD += Number(item.quantity) || 0;
            } else {
                modelData[mod].lojas.push({
                    loja: item.storeName,
                    estoqueAtual: Number(item.quantity) || 0,
                    venda30d: 0,
                    vmd: 0,
                    necessidade: 0,
                    sugestaoEnvio: 0
                });
            }
        });

        // Cruza com vendas para calcular VMD e Necessidade
        vendas30d.forEach((v: any) => {
            const mod = v.modelo;
            if (modelData[mod]) {
                const loja = modelData[mod].lojas.find((l:any) => getCnpjByName(l.loja) === v.cnpj_empresa);
                if (loja) {
                    loja.venda30d = v.qtd_venda;
                    loja.vmd = v.qtd_venda / 30;
                    // Fórmula: (VMD * 15 dias) - Estoque Atual
                    const nec = Math.ceil((loja.vmd * 15) - loja.estoqueAtual);
                    loja.necessidade = nec > 0 ? nec : 0;
                    modelData[mod].totalNecessidade += loja.necessidade;
                }
            }
        });

        // 4. LÓGICA DE DISTRIBUIÇÃO (PRIORIDADE QUEM VENDE MAIS)
        Object.values(modelData).forEach((item: any) => {
            let saldoCD = item.estoqueCD;
            // Ordena lojas pela venda 30d (descendente)
            item.lojas.sort((a: any, b: any) => b.venda30d - a.venda30d);

            item.lojas.forEach((loja: any) => {
                if (saldoCD > 0 && loja.necessidade > 0) {
                    const enviar = Math.min(saldoCD, loja.necessidade);
                    loja.sugestaoEnvio = enviar;
                    saldoCD -= enviar;
                }
            });

            // Sugestão de Compra para o CD
            // Se o CD zerou OU não supre a necessidade total
            item.sugestaoCompra = Math.max(0, item.totalNecessidade - item.estoqueCD);
        });

        await db.close();
        res.json(Object.values(modelData).filter((m:any) => m.totalNecessidade > 0 || m.estoqueCD > 0));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/anuais/summary', async (req, res) => {
  try {
    const userId = String(req.query.userId || '');
    const yearA = Number(req.query.yearA || 2025);
    const yearB = Number(req.query.yearB || 2026);
    const month = Number(req.query.month || 0);

    const rows = await cachedAnnualStoreCompare(req, {
      userId, yearA, yearB, month
    });

    const byYear: Record<number, { venda_total: number; seguro_total: number; venda_qtd: number; seguro_qtd: number }> = {
      [yearA]: { venda_total: 0, seguro_total: 0, venda_qtd: 0, seguro_qtd: 0 },
      [yearB]: { venda_total: 0, seguro_total: 0, venda_qtd: 0, seguro_qtd: 0 },
    };

      for (const row of rows) {
    const ano = Number(row.ano || 0);

    if (!byYear[ano]) {
      byYear[ano] = {
        venda_total: 0,
        seguro_total: 0,
        venda_qtd: 0,
        seguro_qtd: 0,
      };
    }

  const item = byYear[ano];

  item.venda_total += Number(row.venda_total || 0);
  item.venda_qtd += Number(row.venda_qtd || 0);
  item.seguro_total += Number(row.seguro_total || 0);
  item.seguro_qtd += Number(row.seguro_qtd || 0);
}

    res.json({
      yearA,
      yearB,
      month,
      a: byYear[yearA] || { venda_total: 0, seguro_total: 0, venda_qtd: 0, seguro_qtd: 0 },
      b: byYear[yearB] || { venda_total: 0, seguro_total: 0, venda_qtd: 0, seguro_qtd: 0 },
    });
  } catch (e: any) {
    console.error('Erro /anuais/summary:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/anuais/lojas_compare', async (req, res) => {
  try {
    const userId = String(req.query.userId || '');
    const yearA = Number(req.query.yearA || 2025);
    const yearB = Number(req.query.yearB || 2026);
    const month = Number(req.query.month || 0);

    const rows = await cachedAnnualStoreCompare(req, {
      userId, yearA, yearB, month
    });

    res.json({
      yearA,
      yearB,
      month,
      data: annualLowerRows(rows),
    });
  } catch (e: any) {
    console.error('Erro /anuais/lojas_compare:', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/anuais/vendedores_compare', async (req, res) => {
  let db: any;

  try {
    const userId = String(req.query.userId || '');
    const yearA = Number(req.query.yearA || 2025);
    const yearB = Number(req.query.yearB || 2026);
    const month = Number(req.query.month || 0);
    const store = req.query.store ? annualNorm(req.query.store) : '';

    if (!fs.existsSync(ANUAL_DB_PATH)) {
      return res.json({ yearA, yearB, month, store, data: [] });
    }

    const securityFilter = await getSalesFilter(userId, 'vendas');
    const monthFilter = month >= 1 && month <= 12 ? ` AND mes = ${Number(month)} ` : '';
    const storeFilter = store ? ` AND UPPER(loja) = '${annualSqlText(store)}' ` : '';

    db = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });

    const hasAgg = await annualTableExists(db, 'agg_vendedores_mensal');
    const hasRaw = await annualTableExists(db, 'vendas_anuais_raw');

    let rows: any[] = [];

    if (hasAgg) {
      rows = await db.all(`
        SELECT
          ano, mes, loja, cnpj_empresa, regiao, vendedor,
          vendas_total  AS venda_total,
          vendas_qtd    AS venda_qtd,
          seguros_total AS seguro_total,
          seguros_qtd   AS seguro_qtd
        FROM agg_vendedores_mensal
        WHERE ${securityFilter}
          AND ano IN (${yearA}, ${yearB})
          ${monthFilter}
          ${storeFilter}
        ORDER BY vendedor ASC, loja ASC, ano ASC
      `);
    }

    const hasUsefulAgg = rows.some((row: any) => annualNumber(row.venda_total) !== 0 || annualNumber(row.seguro_total) !== 0);

    if (!hasUsefulAgg && hasRaw) {
      rows = await db.all(`
        SELECT
          ano,
          mes,
          COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA') AS loja,
          COALESCE(cnpj_empresa, '') AS cnpj_empresa,
          COALESCE(NULLIF(regiao, ''), '') AS regiao,
          COALESCE(NULLIF(nome_vendedor, ''), 'VENDEDOR NÃO INFORMADO') AS vendedor,
          SUM(COALESCE(total_real, total_liquido, 0)) AS venda_total,
          SUM(COALESCE(qtd_real, quantidade, 0)) AS venda_qtd,
          SUM(
            CASE
              WHEN UPPER(COALESCE(categoria_real, categoria, descricao, '')) LIKE '%SEGURO%'
                OR UPPER(COALESCE(descricao, '')) LIKE '%SEGURO%'
              THEN COALESCE(total_real, total_liquido, 0)
              ELSE 0
            END
          ) AS seguro_total,
          SUM(
            CASE
              WHEN UPPER(COALESCE(categoria_real, categoria, descricao, '')) LIKE '%SEGURO%'
                OR UPPER(COALESCE(descricao, '')) LIKE '%SEGURO%'
              THEN COALESCE(qtd_real, quantidade, 0)
              ELSE 0
            END
          ) AS seguro_qtd
        FROM vendas_anuais_raw
        WHERE ${securityFilter}
          AND ano IN (${yearA}, ${yearB})
          ${monthFilter}
          ${storeFilter}
        GROUP BY
          ano,
          mes,
          COALESCE(NULLIF(loja, ''), cnpj_empresa, 'LOJA NÃO INFORMADA'),
          COALESCE(cnpj_empresa, ''),
          COALESCE(NULLIF(regiao, ''), ''),
          COALESCE(NULLIF(nome_vendedor, ''), 'VENDEDOR NÃO INFORMADO')
        ORDER BY vendedor ASC, loja ASC, ano ASC
      `);
    }

    return res.json({
      yearA,
      yearB,
      month,
      store,
      data: annualLowerRows(rows).map((row: any) => {
        const loja = annualStoreNameFromRow(row);

        return {
          ...row,
          loja,
          regiao: annualRegionFromStore(loja, row.regiao),
        };
      }),
    });
  } catch (e: any) {
    console.error('Erro /anuais/vendedores_compare:', e);
    res.status(500).json({ error: e.message });
  } finally {
    if (db) await db.close().catch(() => undefined);
  }
});

app.get('/forecast/ano', async (req, res) => {
  try {
    const userId = String(req.query.userId || '');
    const year = Number(req.query.year || new Date().getFullYear());

    const securityFilter = await getSalesFilter(userId, 'vendas');

    if (!fs.existsSync(ANUAL_DB_PATH)) {
      return res.json({
        year,
        month: 0,
        day: 0,
        daysInMonth: 0,
        month_so_far: 0,
        month_forecast: 0,
        month_remaining_forecast: 0,
        ytd: 0,
        year_forecast: 0,
      });
    }

    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const currentDay = now.getDate();
    const daysInMonth = new Date(currentYear, currentMonth, 0).getDate();

    const db = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });

    const tables = await db.all(`
      SELECT name
      FROM sqlite_master
      WHERE type='table' AND name='vendas_anuais_raw'
    `);

    if (!tables || tables.length === 0) {
      await db.close();
      return res.json({
        year,
        month: currentMonth,
        day: currentDay,
        daysInMonth,
        month_so_far: 0,
        month_forecast: 0,
        month_remaining_forecast: 0,
        ytd: 0,
        year_forecast: 0,
      });
    }

    // Se o ano consultado não for o ano atual, não existe "tendência do mês atual"
    // então retornamos o total do ano fechado, sem projeção parcial
    if (year !== currentYear) {
      const fullYearRow = await db.get(`
        SELECT COALESCE(SUM(total_real), 0) AS total
        FROM vendas_anuais_raw
        WHERE ${securityFilter}
          AND ano = ${year}
      `);

      await db.close();

      const totalYear = Number(fullYearRow?.total || 0);

      return res.json({
        year,
        month: currentMonth,
        day: currentDay,
        daysInMonth,
        month_so_far: 0,
        month_forecast: 0,
        month_remaining_forecast: 0,
        ytd: totalYear,
        year_forecast: totalYear,
      });
    }

    // Total do mês atual até o dia de hoje
    const mtdRow = await db.get(`
      SELECT COALESCE(SUM(total_real), 0) AS total
      FROM vendas_anuais_raw
      WHERE ${securityFilter}
        AND ano = ${year}
        AND mes = ${currentMonth}
        AND CAST(substr(data_emissao, 9, 2) AS INTEGER) <= ${currentDay}
    `);

    // Total do mês atual inteiro (se já houver lançamentos futuros dentro do mesmo mês)
    const fullMonthRow = await db.get(`
      SELECT COALESCE(SUM(total_real), 0) AS total
      FROM vendas_anuais_raw
      WHERE ${securityFilter}
        AND ano = ${year}
        AND mes = ${currentMonth}
    `);

    // Total dos meses fechados antes do mês atual
    const closedMonthsRow = await db.get(`
      SELECT COALESCE(SUM(total_real), 0) AS total
      FROM vendas_anuais_raw
      WHERE ${securityFilter}
        AND ano = ${year}
        AND mes < ${currentMonth}
    `);

    // Quantos meses fechados já existem
    const closedMonthsCountRow = await db.get(`
      SELECT COUNT(DISTINCT mes) AS total
      FROM vendas_anuais_raw
      WHERE ${securityFilter}
        AND ano = ${year}
        AND mes < ${currentMonth}
    `);

    await db.close();

    const monthSoFar = Number(mtdRow?.total || 0);
    const monthFullActual = Number(fullMonthRow?.total || 0);
    const closedMonthsTotal = Number(closedMonthsRow?.total || 0);
    const closedMonthsCount = Number(closedMonthsCountRow?.total || 0);

    // Projeção do mês atual:
    // se já existe mês inteiro carregado no banco, usa ele;
    // senão, projeta pelo ritmo diário
    const projectedMonth =
      monthFullActual > monthSoFar
        ? monthFullActual
        : currentDay > 0
          ? (monthSoFar / currentDay) * daysInMonth
          : monthSoFar;

    const monthRemainingForecast = Math.max(0, projectedMonth - monthSoFar);

    // YTD real = meses fechados + realizado do mês atual
    const ytd = closedMonthsTotal + monthSoFar;

    // Projeção anual:
    // meses fechados reais + projeção do mês atual + média dos meses fechados para os meses restantes
    const avgClosedMonth = closedMonthsCount > 0 ? (closedMonthsTotal / closedMonthsCount) : projectedMonth;
    const remainingFutureMonths = 12 - currentMonth;

    const yearForecast =
      closedMonthsTotal +
      projectedMonth +
      (avgClosedMonth * remainingFutureMonths);

    res.json({
      year,
      month: currentMonth,
      day: currentDay,
      daysInMonth,
      month_so_far: monthSoFar,
      month_forecast: projectedMonth,
      month_remaining_forecast: monthRemainingForecast,
      ytd,
      year_forecast: yearForecast,
    });
  } catch (e: any) {
    console.error("Erro /forecast/ano:", e);
    res.status(500).json({ error: e.message });
  }
});

// ==========================================================
// 🚀 INTEGRAÇÃO LINX (PYTHON -> SERVER -> REACT)
// ==========================================================

// Função Mágica Dinâmica: Lê o JSON do Python e cria a tabela automaticamente (Versão TypeScript)
async function handleLinxSync(req: any, res: any, tableName: string) {
    const dados = req.body;
    const reset = req.query.reset === 'true';

    if (!Array.isArray(dados) || dados.length === 0) {
        return res.json({ success: true, gravados: 0 }); 
    }

    try {
        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
        await db.exec("BEGIN TRANSACTION");

        // Se for o primeiro lote de uma atualização, apaga a tabela velha
        if (reset) {
            await db.exec(`DROP TABLE IF EXISTS ${tableName}`);
        }

        // 1. Descobre as colunas lendo o primeiro item do pacote
        const colunas = Object.keys(dados[0]);
        
        // 2. Cria a tabela dinamicamente com essas colunas
        const createTableSql = `CREATE TABLE IF NOT EXISTS ${tableName} (${colunas.map(c => `${c} TEXT`).join(', ')})`;
        await db.exec(createTableSql);

        // 3. Prepara o comando de inserção
        const placeholders = colunas.map(() => '?').join(', ');
        const insertSql = `INSERT INTO ${tableName} (${colunas.join(', ')}) VALUES (${placeholders})`;
        const stmt = await db.prepare(insertSql);
        
        // 4. Salva todos os 100 itens do lote
        for (const item of dados) {
            const valores = colunas.map(c => item[c] !== undefined && item[c] !== null ? String(item[c]) : null);
            await stmt.run(valores);
        }

        await stmt.finalize();
        await db.exec("COMMIT");
        await db.close();

        res.json({ success: true, gravados: dados.length });
    } catch (e: any) { // <-- Correção do tipo de erro (e: any)
        console.error(`❌ Erro Sync Linx (${tableName}):`, e);
        res.status(500).json({ error: e.message });
    }
}

// AS 4 PORTAS DE ENTRADA PARA O PYTHON (POST)
app.post('/api/sync/linx_movimento_resumo', (req: any, res: any) => handleLinxSync(req, res, 'linx_movimento_resumo'));
app.post('/api/sync/linx_movimento_planos', (req: any, res: any) => handleLinxSync(req, res, 'linx_movimento_planos'));
app.post('/api/sync/linx_movimento_cartoes', (req: any, res: any) => handleLinxSync(req, res, 'linx_movimento_cartoes'));
app.post('/api/sync/linx_planos_parcelas', (req: any, res: any) => handleLinxSync(req, res, 'linx_planos_parcelas'));

// A PORTA DE SAÍDA PARA O FRONTEND REACT (GET)
app.get('/api/linx/pagamentos', async (req: any, res: any) => {
    try {
        const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

        const tableCheck = await db.all(`
            SELECT name
            FROM sqlite_master
            WHERE type='table'
              AND name IN ('linx_movimento_planos', 'linx_movimento_resumo', 'linx_movimento_cartoes')
        `);

        if (tableCheck.length < 2) {
            await db.close();
            return res.json([]);
        }

        const query = `
            WITH resumo_unico AS (
                SELECT
                    cnpj_emp,
                    identificador,
                    MAX(data_lancamento) AS data_lancamento
                FROM linx_movimento_resumo
                GROUP BY cnpj_emp, identificador
            ),
            planos_unicos AS (
                SELECT DISTINCT
                    mp.cnpj_emp,
                    mp.identificador,
                    mp.plano,
                    mp.desc_plano,
                    mp.total,
                    mp.qtde_parcelas,
                    mp.forma_pgto,
                    mp.tipo_transacao,
                    mp.ordem_cartao
                FROM linx_movimento_planos mp
            ),
            cartoes_unicos AS (
                SELECT DISTINCT
                    mc.cnpj_emp,
                    mc.identificador,
                    mc.ordem_cartao,
                    mc.credito_debito,
                    mc.descricao_bandeira,
                    mc.valor,
                    mc.nsu_host,
                    mc.nsu_sitef,
                    mc.cod_autorizacao
                FROM linx_movimento_cartoes mc
            )
            SELECT
                p.cnpj_emp,
                p.identificador,
                p.plano,
                p.desc_plano,
                CAST(REPLACE(COALESCE(p.total, '0'), ',', '.') AS REAL) AS valor_pagamento,
                CAST(COALESCE(NULLIF(p.qtde_parcelas, ''), '1') AS INTEGER) AS qtde_parcelas,
                p.forma_pgto,
                p.tipo_transacao,
                CAST(COALESCE(NULLIF(p.ordem_cartao, ''), '0') AS INTEGER) AS ordem_cartao,
                r.data_lancamento,
                c.credito_debito,
                c.descricao_bandeira,
                CAST(REPLACE(COALESCE(c.valor, '0'), ',', '.') AS REAL) AS valor_cartao,
                c.nsu_host,
                c.nsu_sitef,
                c.cod_autorizacao
            FROM planos_unicos p
            LEFT JOIN resumo_unico r
                ON r.cnpj_emp = p.cnpj_emp
               AND r.identificador = p.identificador
            LEFT JOIN cartoes_unicos c
                ON c.cnpj_emp = p.cnpj_emp
               AND c.identificador = p.identificador
               AND COALESCE(c.ordem_cartao, '0') = COALESCE(p.ordem_cartao, '0')
            ORDER BY r.data_lancamento DESC, p.identificador DESC
        `;

        const pagamentos = await db.all(query);
        await db.close();

        res.status(200).json(pagamentos);
    } catch (error: any) {
        console.error("Erro ao buscar pagamentos Linx:", error);
        res.status(500).json({ error: "Erro interno ao buscar pagamentos" });
    }
});

app.post('/api/solicitacoes', uploadSolicitacao.single('referenciaFile'), async (req, res) => {
  try {
    const {
      lojaSolicitante,
      emailOrigem,
      tipoArte,
      tipoArteOutro,
      produtoFoco,
      precoVista,
      precoParcelado,
      quantidadeParcelas,
      validadeOferta,
      destaqueObrigatorio,
      referenciaLink,
      solicitanteNome,
      solicitanteCargo,
      solicitanteSetor,
      solicitanteEmailSistema,
    } = req.body;

    if (!lojaSolicitante || !produtoFoco || !validadeOferta || !emailOrigem) {
      return res.status(400).json({
        error: 'Campos obrigatórios não preenchidos.',
      });
    }

    const tipoArteFinal =
      tipoArte === 'Outro' && tipoArteOutro?.trim()
        ? `Outro - ${tipoArteOutro}`
        : tipoArte;

    const emailResposta = String(emailOrigem || solicitanteEmailSistema || '').trim();

    const html = `
      <div style="font-family: Arial, sans-serif; color: #0f172a;">
        <h2 style="margin-bottom: 16px;">Nova solicitação enviada pelo TeleFluxo</h2>

        <table cellpadding="8" cellspacing="0" border="0" style="border-collapse: collapse; width: 100%; max-width: 760px;">
          <tr>
            <td style="font-weight: bold; width: 220px; border-bottom: 1px solid #e2e8f0;">Loja solicitante</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${lojaSolicitante || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">E-mail de origem</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${emailOrigem || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Tipo de arte</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${tipoArteFinal || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Produto foco</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${produtoFoco || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Preço à vista</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${precoVista || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Preço parcelado</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${precoParcelado || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Parcelamento</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${quantidadeParcelas || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Validade da oferta</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${validadeOferta || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Destaque obrigatório</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${destaqueObrigatorio || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Link de referência</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${referenciaLink || '-'}</td>
          </tr>
        </table>

        <h3 style="margin-top: 28px;">Dados do solicitante</h3>

        <table cellpadding="8" cellspacing="0" border="0" style="border-collapse: collapse; width: 100%; max-width: 760px;">
          <tr>
            <td style="font-weight: bold; width: 220px; border-bottom: 1px solid #e2e8f0;">Nome</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${solicitanteNome || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Cargo</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${solicitanteCargo || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">Setor</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${solicitanteSetor || '-'}</td>
          </tr>
          <tr>
            <td style="font-weight: bold; border-bottom: 1px solid #e2e8f0;">E-mail do sistema</td>
            <td style="border-bottom: 1px solid #e2e8f0;">${solicitanteEmailSistema || '-'}</td>
          </tr>
        </table>

        <p style="margin-top: 20px; font-size: 12px; color: #64748b;">
          Enviado automaticamente pelo módulo Solicitações do TeleFluxo.
        </p>
      </div>
    `;

    const attachments = req.file
      ? [
          {
            filename: req.file.originalname,
            content: req.file.buffer,
            contentType: req.file.mimetype,
          },
        ]
      : [];

    await mailTransporter.sendMail({
      from: `"TeleFluxo Solicitações" <${process.env.GMAIL_USER}>`,
      to: 'marketinggrupotelecel@gmail.com',
      subject: `[TeleFluxo] Nova solicitação - ${lojaSolicitante}`,
      html,
      attachments,
      replyTo: emailResposta || undefined,
    });

    return res.status(200).json({
      ok: true,
      message: 'Solicitação enviada com sucesso.',
    });
  } catch (error: any) {
    console.error('Erro ao enviar solicitação:', error);
    return res.status(500).json({
      error: error?.message || 'Erro interno ao enviar e-mail da solicitação.',
    });
  }
});

// ==========================================
// ROTA: COMPRAS X VENDAS (CONFERÊNCIA IMEI)
// ==========================================
app.get('/api/compras-x-vendas', async (req, res) => {
  try {
    const userId = String(req.query.userId || '');
    const user: any = await prisma.user.findUnique({ where: { id: userId } });

    if (!user || !(user.isAdmin || ['CEO', 'DIRETOR', 'ADM'].includes(user.role))) {
      return res.status(403).json({ error: 'Acesso restrito ao administrador.' });
    }

    if (!fs.existsSync(COMPRAS_DB_PATH)) {
      return res.json({
        summary: {
          totalCompras: 0,
          emEstoque: 0,
          vendidos: 0,
          conciliadoModelo: 0,
          semLocalizacao: 0,
          valorComprado: 0,
        },
        rows: [],
        info: {
          comprasDb: COMPRAS_DB_PATH,
          annualSalesDb: ANUAL_DB_PATH,
          annualSalesRawUsed: false,
          localSalesDb: '',
          dailyDetailUsed: false,
          periodo: {
            startDate: String(req.query.startDate || ''),
            endDate: String(req.query.endDate || ''),
          },
        },
      });
    }

    const today = new Date();
    const defaultStart = `${today.getFullYear()}-01-01`;
    const startDate = String(req.query.startDate || defaultStart);
    const endDate = String(req.query.endDate || today.toISOString().slice(0, 10));

    // --------------------------------------------------
    // COMPRAS
    // --------------------------------------------------
    const comprasDb = await open({ filename: COMPRAS_DB_PATH, driver: sqlite3.Database });

    const comprasRows = await comprasDb.all(`
      SELECT
        data_emissao,
        nota_fiscal,
        nome_fantasia,
        nome_vendedor,
        codigo_produto,
        referencia,
        descricao,
        categoria,
        imei,
        quantidade,
        total_liquido,
        tipo_transacao,
        natureza_operacao,
        cnpj_origem
      FROM compras
      WHERE data_emissao >= ? AND data_emissao <= ?
        AND trim(COALESCE(imei, '')) <> ''
      ORDER BY data_emissao DESC, descricao ASC
    `, [startDate, endDate]);

    await comprasDb.close();

    // --------------------------------------------------
    // ESTOQUE
    // --------------------------------------------------
    const stock = await prisma.stock.findMany({
      where: { serial: { not: '' } }
    });

    const stockBySerial = new Map<string, any>();
    const stockQtyByFamily = new Map<string, number>();

    stock.forEach((item: any) => {
      const serial = normalizeSerial(item.serial);
      if (serial) stockBySerial.set(serial, item);

      const family = normalizeReferenceFamily(item.reference);
      if (family) {
        stockQtyByFamily.set(
          family,
          (stockQtyByFamily.get(family) || 0) + safeNumber(item.quantity, 0)
        );
      }
    });

    // --------------------------------------------------
    // VENDAS — EXATAS POR IMEI + AGREGADAS POR FAMÍLIA
    // --------------------------------------------------
    const soldBySerial = new Map<string, any>();
    const soldQtyByFamily = new Map<string, number>();
    const lastSaleByFamily = new Map<string, any>();

    let annualSalesRawUsed = false;
    let dailyDetailUsed = false;
    let localSalesDbPath = '';

    const addFamilyQty = (family: string, qty: number) => {
      if (!family) return;
      soldQtyByFamily.set(family, (soldQtyByFamily.get(family) || 0) + safeNumber(qty, 0));
    };

    const setLastSaleByFamily = (family: string, row: any) => {
      if (!family) return;
      const prev = lastSaleByFamily.get(family);
      if (!prev || String(prev.data_emissao || '') <= String(row.data_emissao || '')) {
        lastSaleByFamily.set(family, row);
      }
    };

    const setSoldBySerial = (row: any, origem: string) => {
      const imei = normalizeSerial(row.imei);
      if (!imei) return;

      const existing = soldBySerial.get(imei);
      const candidate = {
        ...row,
        imei,
        origem,
      };

      if (!existing || String(existing.data_emissao || '') <= String(candidate.data_emissao || '')) {
        soldBySerial.set(imei, candidate);
      }
    };

    let annualMaxDate = '';

    if (fs.existsSync(ANUAL_DB_PATH)) {
      try {
        const annualDb = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });

        const maxDateRow = await annualDb.get(`
          SELECT MAX(data_emissao) as max_date
          FROM vendas_anuais_raw
          WHERE cancelado = 'N'
        `);

        annualMaxDate = String(maxDateRow?.max_date || '').slice(0, 10);

        // IMEI exato da anual raw
        const soldRowsAnnual = await annualDb.all(`
          SELECT
            data_emissao,
            nota_fiscal,
            referencia,
            descricao,
            imei,
            total_liquido,
            loja,
            quantidade,
            cnpj_empresa
          FROM vendas_anuais_raw
          WHERE trim(COALESCE(imei, '')) <> ''
            AND cancelado = 'N'
            AND data_emissao >= ?
            AND data_emissao <= ?
        `, [startDate, endDate]);

        for (const row of soldRowsAnnual) {
          setSoldBySerial(row, 'ANUAL_RAW');
          const family = normalizeReferenceFamily(row.referencia || row.descricao || '');
          setLastSaleByFamily(family, row);
        }

        // agregado anual por família/modelo (inclui vendas SEM IMEI)
        const annualFamilyAgg = await annualDb.all(`
          SELECT
            referencia,
            descricao,
            SUM(COALESCE(quantidade, 0)) as quantidade,
            MAX(data_emissao) as data_emissao
          FROM vendas_anuais_raw
          WHERE cancelado = 'N'
            AND data_emissao >= ?
            AND data_emissao <= ?
          GROUP BY referencia, descricao
        `, [startDate, endDate]);

        for (const row of annualFamilyAgg) {
          const family = normalizeReferenceFamily(row.referencia || row.descricao || '');
          addFamilyQty(family, safeNumber(row.quantidade, 0));
          setLastSaleByFamily(family, row);
        }

        annualSalesRawUsed = soldRowsAnnual.length > 0 || annualFamilyAgg.length > 0;
        await annualDb.close();
      } catch (error) {
        console.error('Erro ao ler ANUAL_DB_PATH / vendas_anuais_raw:', error);
      }
    }

    // --------------------------------------------------
    // SUPLEMENTO DIÁRIO DETALHADO
    // Só soma o que vier DEPOIS da última data do anual raw
    // --------------------------------------------------
    const globalDb = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const dailyDetailTable = await globalDb.get(`
      SELECT name
      FROM sqlite_master
      WHERE type='table'
        AND name='vendas_detalhadas_imei'
    `);

    const dailySupplementStart =
      annualMaxDate && annualMaxDate < endDate
        ? nextIsoDate(annualMaxDate)
        : (!annualMaxDate ? startDate : '');

    if (dailyDetailTable && dailySupplementStart && dailySupplementStart <= endDate) {
      const dailyDetailRows = await globalDb.all(`
        SELECT
          data_emissao,
          nota_fiscal,
          nome_fantasia as loja,
          cnpj_empresa,
          nome_vendedor,
          codigo_produto,
          referencia,
          descricao,
          categoria,
          imei,
          quantidade,
          total_liquido,
          regiao
        FROM vendas_detalhadas_imei
        WHERE data_emissao >= ?
          AND data_emissao <= ?
      `, [dailySupplementStart, endDate]);

      for (const row of dailyDetailRows) {
        setSoldBySerial(row, 'DIARIO_DETALHE');

        const family = normalizeReferenceFamily(row.referencia || row.descricao || '');
        addFamilyQty(family, safeNumber(row.quantidade, 0));
        setLastSaleByFamily(family, row);
      }

      dailyDetailUsed = dailyDetailRows.length > 0;
    }

    // fallback legado local, se nada anual nem diário existir
    if (!annualSalesRawUsed && !dailyDetailUsed) {
      localSalesDbPath = pickExistingPath(LOCAL_SALES_DB_CANDIDATES);

      if (localSalesDbPath) {
        try {
          const salesDb = await open({ filename: localSalesDbPath, driver: sqlite3.Database });

          const soldRows = await salesDb.all(`
            SELECT
              DATA_EMISSAO as data_emissao,
              NOTA_FISCAL as nota_fiscal,
              REFERENCIA as referencia,
              DESCRICAO as descricao,
              IMEI as imei,
              TOTAL_LIQUIDO as total_liquido,
              NOME_FANTASIA as loja,
              QUANTIDADE as quantidade
            FROM vendas
            WHERE DATA_EMISSAO >= ?
              AND DATA_EMISSAO <= ?
          `, [startDate, endDate]);

          for (const row of soldRows) {
            setSoldBySerial(row, 'LOCAL_FALLBACK');

            const family = normalizeReferenceFamily(row.referencia || row.descricao || '');
            addFamilyQty(family, safeNumber(row.quantidade, 0));
            setLastSaleByFamily(family, row);
          }

          await salesDb.close();
        } catch (error) {
          console.error('Erro ao ler DB local de vendas:', error);
        }
      }
    }

    await globalDb.close();

    // --------------------------------------------------
    // QUOTAS DE CONCILIAÇÃO POR MODELO
    // --------------------------------------------------
    const purchaseQtyByFamily = new Map<string, number>();

    comprasRows.forEach((row: any) => {
      const family = normalizeReferenceFamily(row.referencia || row.descricao || '');
      if (!family) return;
      purchaseQtyByFamily.set(
        family,
        (purchaseQtyByFamily.get(family) || 0) + safeNumber(row.quantidade, 1)
      );
    });

    const modelQuotaRemaining = new Map<string, number>();

    for (const [family, purchasedQty] of purchaseQtyByFamily.entries()) {
      const stockQty = stockQtyByFamily.get(family) || 0;
      const soldQty = soldQtyByFamily.get(family) || 0;

      const quota = Math.max(
        0,
        Math.min(
          Math.max(purchasedQty - stockQty, 0),
          soldQty
        )
      );

      modelQuotaRemaining.set(family, quota);
    }

    // --------------------------------------------------
    // MONTAGEM DAS LINHAS
    // --------------------------------------------------
    const rows = comprasRows.map((row: any) => {
      const imei = normalizeSerial(row.imei);
      const family = normalizeReferenceFamily(row.referencia || row.descricao || '');
      const stockHit = stockBySerial.get(imei);
      const soldHit = soldBySerial.get(imei);

      const rowQty = Math.max(1, safeNumber(row.quantidade, 1));
      let modelHit = false;

      if (!stockHit && !soldHit && family) {
        const remaining = modelQuotaRemaining.get(family) || 0;
        if (remaining >= rowQty) {
          modelHit = true;
          modelQuotaRemaining.set(family, remaining - rowQty);
        }
      }

      let status = 'SEM LOCALIZAÇÃO';
      if (stockHit) status = 'EM ESTOQUE';
      else if (soldHit) status = 'VENDIDO';
      else if (modelHit) status = 'CONCILIADO POR MODELO';

      const familySaleRef = lastSaleByFamily.get(family);

      return {
        dataCompra: row.data_emissao,
        notaFiscalCompra: row.nota_fiscal,
        lojaCompra: row.nome_fantasia,
        vendedorCompra: row.nome_vendedor,
        codigoProduto: row.codigo_produto,
        referencia: family,
        descricao: row.descricao,
        categoria: row.categoria,
        imei,
        quantidadeCompra: rowQty,
        valorCompra: safeNumber(row.total_liquido, 0),
        tipoTransacao: row.tipo_transacao,
        naturezaOperacao: row.natureza_operacao,
        status,
        lojaAtual: stockHit?.storeName || '-',
        quantidadeEstoqueFamilia: stockQtyByFamily.get(family) || 0,
        quantidadeVendidaFamilia: soldQtyByFamily.get(family) || 0,
        dataVenda: soldHit?.data_emissao || (modelHit ? familySaleRef?.data_emissao || '-' : '-'),
        notaFiscalVenda: soldHit?.nota_fiscal || (modelHit ? 'CONCILIADO_POR_MODELO' : '-'),
        lojaVenda: soldHit?.loja || (modelHit ? familySaleRef?.loja || '-' : '-'),
        serialNoEstoque: Boolean(stockHit),
        serialVendido: Boolean(soldHit),
        matchMetodo: stockHit
          ? 'IMEI_ESTOQUE'
          : soldHit
            ? `IMEI_${soldHit?.origem || 'VENDA'}`
            : modelHit
              ? 'MODELO_REFERENCIA'
              : 'NAO_LOCALIZADO',
      };
    });

    const summary = {
      totalCompras: rows.length,
      emEstoque: rows.filter((r: any) => r.status === 'EM ESTOQUE').length,
      vendidos: rows.filter((r: any) => r.status === 'VENDIDO').length,
      conciliadoModelo: rows.filter((r: any) => r.status === 'CONCILIADO POR MODELO').length,
      semLocalizacao: rows.filter((r: any) => r.status === 'SEM LOCALIZAÇÃO').length,
      valorComprado: rows.reduce((sum: number, r: any) => sum + safeNumber(r.valorCompra, 0), 0),
    };

    return res.json({
      summary,
      rows,
      info: {
        comprasDb: COMPRAS_DB_PATH,
        annualSalesDb: ANUAL_DB_PATH,
        annualSalesRawUsed,
        annualMaxDate,
        dailyDetailUsed,
        dailySupplementStart: dailySupplementStart || '',
        localSalesDb: localSalesDbPath || '',
        periodo: { startDate, endDate }
      }
    });
  } catch (error: any) {
    console.error('Erro /api/compras-x-vendas:', error);
    return res.status(500).json({ error: error?.message || 'Erro ao montar Compras x Vendas' });
  }
});

// ==========================================
// ROTA: VENDAS DETALHADAS
// ==========================================

app.post('/api/sync/vendas_detalhadas_imei', async (req, res) => {
  const dados = req.body;
  const reset = req.query.reset === 'true';

  if (!Array.isArray(dados)) {
    return res.status(400).json({ error: 'Formato inválido' });
  }

  try {
    const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });
    await db.exec('BEGIN TRANSACTION');

    if (reset) {
      await db.exec('DROP TABLE IF EXISTS vendas_detalhadas_imei');
    }

    await db.exec(`
      CREATE TABLE IF NOT EXISTS vendas_detalhadas_imei (
        data_emissao TEXT,
        nota_fiscal TEXT,
        nome_fantasia TEXT,
        cnpj_empresa TEXT,
        nome_vendedor TEXT,
        codigo_produto TEXT,
        referencia TEXT,
        descricao TEXT,
        categoria TEXT,
        imei TEXT,
        quantidade REAL,
        total_liquido REAL,
        regiao TEXT
      )
    `);

    const stmt = await db.prepare(`
      INSERT INTO vendas_detalhadas_imei (
        data_emissao,
        nota_fiscal,
        nome_fantasia,
        cnpj_empresa,
        nome_vendedor,
        codigo_produto,
        referencia,
        descricao,
        categoria,
        imei,
        quantidade,
        total_liquido,
        regiao
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const item of dados) {
      await stmt.run(
        item.data_emissao || null,
        item.nota_fiscal || null,
        item.nome_fantasia || null,
        item.cnpj_empresa || null,
        item.nome_vendedor || null,
        item.codigo_produto || null,
        item.referencia || null,
        item.descricao || null,
        item.categoria || null,
        item.imei || null,
        safeNumber(item.quantidade, 0),
        safeNumber(item.total_liquido, 0),
        item.regiao || null
      );
    }

    await stmt.finalize();
    await db.exec('COMMIT');
    await db.close();

    res.json({ success: true, gravados: dados.length });
  } catch (e: any) {
    console.error('Erro Sync Vendas Detalhadas IMEI:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==========================================
// ROTA: VENDAS POR MODELO PARA COMPARATIVO
// ==========================================
app.get('/api/comparativos/vendas-modelos', async (req, res) => {
  const userId = String(req.query.userId || '');
  const startDate = String(req.query.startDate || '');
  const endDate = String(req.query.endDate || '');

  if (!startDate || !endDate) {
    return res.status(400).json({
      success: false,
      error: 'Informe startDate e endDate no formato YYYY-MM-DD.',
    });
  }

  const normalizeDateSql = (col: string) => `
    CASE
      WHEN ${col} LIKE '__/__/____%' THEN
        substr(${col}, 7, 4) || '-' || substr(${col}, 4, 2) || '-' || substr(${col}, 1, 2)
      ELSE
        substr(${col}, 1, 10)
    END
  `;

  const salesMap = new Map<string, any>();

  const addRows = (rows: any[], origem: string) => {
    for (const row of rows) {
      const referencia = String(row.REFERENCIA || row.referencia || '').trim();
      const descricao = String(row.DESCRICAO || row.descricao || '').trim();
      const quantidade = safeNumber(row.QUANTIDADE ?? row.quantidade, 0);

      if (!referencia && !descricao) continue;

      const key = `${referencia.toUpperCase()}||${descricao.toUpperCase()}`;

      const current = salesMap.get(key) || {
        REFERENCIA: referencia,
        FAMILIA: referencia,
        DESCRICAO: descricao,
        QUANTIDADE: 0,
        origem,
      };

      current.QUANTIDADE += quantidade;
      salesMap.set(key, current);
    }
  };

  let globalDb: any;
  let annualDb: any;

  try {
    const securityFilter = await getSalesFilter(userId, 'vendas');

    // 1) Primeiro tenta buscar na base anual RAW, que possui referência/modelo.
    let annualMaxDate = '';

    if (fs.existsSync(ANUAL_DB_PATH)) {
      try {
        annualDb = await open({ filename: ANUAL_DB_PATH, driver: sqlite3.Database });

        const hasAnnualRaw = await annualDb.get(`
          SELECT name
          FROM sqlite_master
          WHERE type = 'table'
            AND name = 'vendas_anuais_raw'
        `);

        if (hasAnnualRaw) {
          const dateExpr = normalizeDateSql('data_emissao');

          const maxDateRow = await annualDb.get(`
            SELECT MAX(${dateExpr}) as max_date
            FROM vendas_anuais_raw
            WHERE COALESCE(cancelado, 'N') = 'N'
              AND ${dateExpr} >= ?
              AND ${dateExpr} <= ?
              AND ${securityFilter}
          `, [startDate, endDate]);

          annualMaxDate = String(maxDateRow?.max_date || '').slice(0, 10);

          const annualRows = await annualDb.all(`
            SELECT
              referencia AS REFERENCIA,
              descricao AS DESCRICAO,
              SUM(
                CASE
                  WHEN COALESCE(qtd_real, 0) <> 0 THEN COALESCE(qtd_real, 0)
                  ELSE COALESCE(quantidade, 0)
                END
              ) AS QUANTIDADE
            FROM vendas_anuais_raw
            WHERE COALESCE(cancelado, 'N') = 'N'
              AND ${dateExpr} >= ?
              AND ${dateExpr} <= ?
              AND ${securityFilter}
            GROUP BY referencia, descricao
          `, [startDate, endDate]);

          addRows(annualRows, 'ANUAL_RAW');
        }

        await annualDb.close();
        annualDb = null;
      } catch (error) {
        console.error('Erro ao buscar vendas no ANUAL RAW:', error);
        if (annualDb) {
          try { await annualDb.close(); } catch {}
          annualDb = null;
        }
      }
    }

    // 2) Depois complementa com venda diária detalhada após a última data anual.
    globalDb = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const hasDetailed = await globalDb.get(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
        AND name = 'vendas_detalhadas_imei'
    `);

    const dailyStart =
      annualMaxDate && annualMaxDate < endDate
        ? nextIsoDate(annualMaxDate)
        : (!annualMaxDate ? startDate : '');

    if (hasDetailed && dailyStart && dailyStart <= endDate) {
      const dateExpr = normalizeDateSql('data_emissao');

      const detailedRows = await globalDb.all(`
        SELECT
          referencia AS REFERENCIA,
          descricao AS DESCRICAO,
          SUM(COALESCE(quantidade, 0)) AS QUANTIDADE
        FROM vendas_detalhadas_imei
        WHERE ${dateExpr} >= ?
          AND ${dateExpr} <= ?
          AND ${securityFilter}
        GROUP BY referencia, descricao
      `, [dailyStart, endDate]);

      addRows(detailedRows, 'DIARIO_DETALHE');
    }

    // 3) Fallback: se nada veio das bases detalhadas, usa a tabela vendas antiga.
    if (salesMap.size === 0) {
      const dateExpr = normalizeDateSql('data_emissao');

      const legacyRows = await globalDb.all(`
        SELECT
          familia AS REFERENCIA,
          descricao AS DESCRICAO,
          SUM(COALESCE(quantidade, 0)) AS QUANTIDADE
        FROM vendas
        WHERE ${dateExpr} >= ?
          AND ${dateExpr} <= ?
          AND ${securityFilter}
        GROUP BY familia, descricao
      `, [startDate, endDate]);

      addRows(legacyRows, 'VENDAS_LEGADO');
    }

    await globalDb.close();

    const sales = Array.from(salesMap.values());

    return res.json({
      success: true,
      total: sales.length,
      sales,
      periodo: { startDate, endDate },
    });
  } catch (error: any) {
    console.error('Erro /api/comparativos/vendas-modelos:', error);

    try {
      if (globalDb) await globalDb.close();
      if (annualDb) await annualDb.close();
    } catch {}

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao buscar vendas por modelo.',
    });
  }
});

// =======================================================
// 🔁 FLUXO DE COMPARATIVO
// =======================================================

const COMPARATIVO_EMAIL_DEFAULT = 'analista.samsungtelecel@gmail.com';

// Lista fixa de destinatários da tabela final.
// Para adicionar mais e-mails depois, basta incluir aqui.
const COMPARATIVO_EMAIL_LIST = [
  'analista.samsungtelecel@gmail.com',
];


type ComparativoStatus = 'EM_ANALISE' | 'RESPONDIDO' | 'DEVOLVIDO';

function safeJsonParse(value: any, fallback: any) {
  try {
    if (!value) return fallback;
    if (typeof value === 'object') return value;
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function sanitizeFileName(value: any) {
  return String(value || 'comparativo')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9-_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 80) || 'comparativo';
}

function toMoneyNumber(value: any) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  return Number(
    String(value)
      .replace(/\./g, '')
      .replace(',', '.')
      .replace(/[^\d.-]/g, '')
  ) || 0;
}

function roundUpToEndingNine(value: any) {
  const base = Math.ceil(toMoneyNumber(value));
  if (base <= 0) return 0;

  let candidate = base;

  while (candidate % 10 !== 9) {
    candidate += 1;
  }

  return candidate;
}

function getFinalPriceFromRow(row: any) {
  if (row?.calculoVersao === 2) {
    return calcularComparativo(row).precoPromocional;
  }
  return toMoneyNumber(
    row.precoFinal ??
    row.preco_final ??
    row.precoPromocional ??
    row['PREÇO PROMOCIONAL'] ??
    row['PRECO PROMOCIONAL'] ??
    row.ofertaAtual ??
    row['OFERTA ATUAL'] ??
    0
  );
}

function normalizeComparativoRowForExcel(row: any) {
  if (row?.calculoVersao === 2) {
    row = calcularComparativo(row);
  }
  const precoFinal = getFinalPriceFromRow(row);
  const preco18x = roundUpToEndingNine(precoFinal * 1.06);

  return {
    'DESCRIÇÃO': row.descricao || row.DESCRICAO || row['DESCRIÇÃO'] || '',
    'REFERÊNCIA': row.referencia || row.REFERENCIA || row['REFERÊNCIA'] || '',
    'PREÇO SAMSUNG': toMoneyNumber(row.precoSamsung ?? row['PREÇO SAMSUNG']),
    'PREÇO TELECEL': toMoneyNumber(row.precoTelecel ?? row['PREÇO TELECEL']),
    'DESC. TELECEL': toMoneyNumber(row.totalDescontoTelecel ?? row['DESC. TELECEL']),
    'DESC. REBATE': toMoneyNumber(row.descontoRebate ?? row['DESC. REBATE']),
    'DESC. TRADE IN': toMoneyNumber(row.descontoTradeIn ?? row['DESC. TRADE IN']),
    'DESC. BOGO': toMoneyNumber(row.descontoBogo ?? row['DESC. BOGO']),
    'DESC. SIP': toMoneyNumber(row.descontoSip ?? row['DESC. SIP']),
    'TOTAL DESCONTO': toMoneyNumber(row.totalDesconto ?? row['TOTAL DESCONTO']),
    'PREÇO FINAL': precoFinal,
    'PREÇO 18X': preco18x,
    'QTD ESTOQUE': toMoneyNumber(row.qtdEstoque ?? row['QTD ESTOQUE']),
    'CUSTO MÉDIO': toMoneyNumber(row.custoMedioEstoque ?? row['CUSTO MÉDIO']),
    'MARGEM ESTOQUE': row.margemEstoque ?? row['MARGEM ESTOQUE'] ?? '',
    'NOVO CUSTO MÉDIO':
      row?.calculoVersao === 2
        ? row.novoCustoMedio
        : toMoneyNumber(
            row.novoCustoMedio ?? row['NOVO CUSTO MÉDIO']
          ),
    'MARGEM PRICE': row.margemPrice ?? row['MARGEM PRICE'] ?? '',
    'QTD VENDIDA': toMoneyNumber(row.qtdVendida ?? row['QTD VENDIDA']),
    'PRICE REBATE': toMoneyNumber(row.priceRebate ?? row['PRICE REBATE']),
    'PRICE TRADE IN': toMoneyNumber(row.priceTradeIn ?? row['PRICE TRADE IN']),
    'PRICE BOGO': toMoneyNumber(row.priceBogo ?? row['PRICE BOGO']),
    'PRICE SIP': toMoneyNumber(row.priceSip ?? row['PRICE SIP']),
    'OFERTA ATUAL': toMoneyNumber(row.ofertaAtual ?? row['OFERTA ATUAL']),
    'STATUS': row.status || row.STATUS || '',
    ...(row?.calculoVersao === 2 ? {
  'CATEGORIA': row.categoria ?? '',
  'PREÇO SAMSUNG (PRICE LIST)': row.precoSamsungPriceList,
  '% TABELA PIX': row.percentualPix,
  'PREÇO REBATE SAMSUNG': row.precoRebateSamsung,
  'DESCONTOS GERAIS': row.descontoGeral,
  'CUSTO TOTAL EM ESTOQUE': row.custoTotalEstoque,
  'MARGEM ESTOQUE (VARIÁVEL)': row.margemEstoqueVariavel,
  'MARGEM CUSTO (PRICE LIST)': row.margemCustoPriceList,
    ...Object.fromEntries(
      targetKeys.map((k, i) => [
        [
          'TARGET REBATE',
          'TARGET DISPONÍVEL REBATE',
          'TARGET TRADE IN',
          'TARGET DISPONÍVEL TRADE IN',
          'TARGET BOGO',
          'TARGET DISPONÍVEL BOGO',
          'TARGET SIP',
          'TARGET DISPONÍVEL SIP'
        ][i],
        row[k] ?? null
      ])
    ),

    'TOTAL TARGET': row.totalTarget,
    'TOTAL PRICE': row.totalPrice,
    'SUGESTÃO SSG': row.sugestaoSsg,
    'ONLINE MAIS BARATO': row.onlineMaisBarato,
    'DIF ONLINE': row.diferencaOnline,
    'TIPO DE PROMOÇÃO SAMSUNG E DATA': row.tipoPromocao,
    'PERÍODO': row.periodo,
    'ORIGEM PRICE LIST': row.origemPriceList,
    'ORIGEM DADOS': row.origemDados
  } : {}),
  };
}

function buildComparativoWorkbookBuffer(row: any, override?: any) {
  const comOfertas = Array.isArray(override?.comOfertas)
    ? override.comOfertas
    : safeJsonParse(row.com_ofertas_json, []);

  const semOfertas = Array.isArray(override?.semOfertas)
    ? override.semOfertas
    : safeJsonParse(row.sem_ofertas_json, []);

  const payload = override?.payload
    ? override.payload
    : safeJsonParse(row.payload_json, {});

  const tabelaFinal = [
    ...comOfertas.map((item: any) => ({
      ...normalizeComparativoRowForExcel(item),
      'TIPO': 'COM OFERTA',
    })),
    ...semOfertas.map((item: any) => ({
      ...normalizeComparativoRowForExcel(item),
      'TIPO': 'SEM OFERTA',
    })),
  ];

  const resumo = [
    { Campo: 'ID', Valor: row.id },
    { Campo: 'Título', Valor: row.titulo },
    { Campo: 'Tipo Comparativo', Valor: row.tipo_comparativo },
    { Campo: 'Status', Valor: row.status },
    { Campo: 'Criado por', Valor: row.criado_por_nome },
    { Campo: 'Criado em', Valor: row.created_at },
    { Campo: 'Enviado em', Valor: row.enviado_em || '' },
    { Campo: 'Respondido em', Valor: row.respondido_em || '' },
    { Campo: 'Devolvido em', Valor: row.devolvido_em || '' },
    { Campo: 'Motivo devolução', Valor: row.motivo_devolucao || '' },
    { Campo: 'Total com ofertas', Valor: comOfertas.length },
    { Campo: 'Total sem ofertas', Valor: semOfertas.length },
    { Campo: 'Payload', Valor: JSON.stringify(payload).slice(0, 25000) },
  ];

  const workbook = XLSX.utils.book_new();

  const wsComOfertas = XLSX.utils.json_to_sheet(
    comOfertas.map((item: any) => normalizeComparativoRowForExcel(item))
  );

  const wsSemOfertas = XLSX.utils.json_to_sheet(
    semOfertas.map((item: any) => normalizeComparativoRowForExcel(item))
  );

  const wsTabelaFinal = XLSX.utils.json_to_sheet(tabelaFinal);
  const wsResumo = XLSX.utils.json_to_sheet(resumo);

  XLSX.utils.book_append_sheet(workbook, wsComOfertas, 'Com Ofertas');
  XLSX.utils.book_append_sheet(workbook, wsSemOfertas, 'Sem Ofertas');
  XLSX.utils.book_append_sheet(workbook, wsTabelaFinal, 'Tabela Final');
  XLSX.utils.book_append_sheet(workbook, wsResumo, 'Resumo');
  for (const ws of [
  wsComOfertas,
  wsSemOfertas,
  wsTabelaFinal
  ]) {
    if (!ws['!ref']) continue;

    const range = XLSX.utils.decode_range(ws['!ref']);

    for (let c = range.s.c; c <= range.e.c; c++) {
      const header = String(
        ws[XLSX.utils.encode_cell({ r: 0, c })]?.v || ''
      );

      if (
        header.includes('MARGEM') ||
        header === '% TABELA PIX'
      ) {
        for (let r = 1; r <= range.e.r; r++) {
          const cell = ws[XLSX.utils.encode_cell({ r, c })];

          if (cell?.t === 'n') {
            cell.z = '0.00%';
          }
        }
      }
    }
  }

  return XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
  });
}

function getComparativoPayloadFromRequest(body: any, row: any) {
  const payloadAtual = safeJsonParse(row.payload_json, {});
  const comOfertasAtual = safeJsonParse(row.com_ofertas_json, []);
  const semOfertasAtual = safeJsonParse(row.sem_ofertas_json, []);

  const payloadBody =
    body?.payload && typeof body.payload === 'object'
      ? body.payload
      : null;

  const comOfertasRaw =
    Array.isArray(body?.comOfertas)
      ? body.comOfertas
      : Array.isArray(payloadBody?.comOfertas)
        ? payloadBody.comOfertas
        : comOfertasAtual;

  const semOfertasRaw =
    Array.isArray(body?.semOfertas)
      ? body.semOfertas
      : Array.isArray(payloadBody?.semOfertas)
        ? payloadBody.semOfertas
        : semOfertasAtual;

  const comOfertas = (
    Array.isArray(comOfertasRaw) ? comOfertasRaw : []
  ).map((r: any) =>
    r?.calculoVersao === 2 ? calcularComparativo(r) : r
  );

  const semOfertas = (
    Array.isArray(semOfertasRaw) ? semOfertasRaw : []
  ).map((r: any) =>
    r?.calculoVersao === 2 ? calcularComparativo(r) : r
  );

  const payload = {
    ...payloadAtual,
    ...(payloadBody || {}),
    comOfertas,
    semOfertas,
  };

  return {
    payload,
    comOfertas,
    semOfertas,
  };
}

function escapeHtml(value: any) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatMoneyBR(value: any) {
  const n = toMoneyNumber(value);
  return n.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function roundMoney(value: any) {
  const n = toMoneyNumber(value);
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function pickRowValue(row: any, keys: string[], fallback: any = '') {
  for (const key of keys) {
    if (row?.[key] !== undefined && row?.[key] !== null && row?.[key] !== '') {
      return row[key];
    }
  }
  return fallback;
}

function normalizeFinalTableRow(row: any) {
  const descricao = String(pickRowValue(row, ['descricao', 'DESCRICAO', 'DESCRIÇÃO', 'produto', 'PRODUTO'], ''));
  const referencia = String(pickRowValue(row, ['referencia', 'REFERENCIA', 'REFERÊNCIA'], ''));

  const precoSamsung = roundMoney(pickRowValue(row, ['precoSamsung', 'PREÇO SAMSUNG', 'PRECO SAMSUNG'], 0));

  const descTelecel = roundMoney(
    pickRowValue(row, [
      'totalDescontoTelecel',
      'descontoTelecel',
      'DESC. TELECEL',
      'TELECEL DESC. MANUAL',
      'TOTAL DESCONTO TELECEL',
    ], 0)
  );

  const descRebate = roundMoney(pickRowValue(row, ['descontoRebate', 'DESC. REBATE', 'REBATE DESC. AUTOMATICO'], 0));
  const descTradeIn = roundMoney(pickRowValue(row, ['descontoTradeIn', 'DESC. TRADE IN', 'TRADE IN DESC. AUTOMATICO'], 0));
  const descBogo = roundMoney(pickRowValue(row, ['descontoBogo', 'DESC. BOGO', 'BOGO / CASH BACK DESC. MANUAL'], 0));
  const descSip = roundMoney(pickRowValue(row, ['descontoSip', 'DESC. SIP', 'SIP DESC. MANUAL'], 0));

  const totalDesconto = roundMoney(descTelecel + descRebate + descTradeIn + descBogo + descSip);
  const v2 =
    row?.calculoVersao === 2
      ? calcularComparativo(row)
      : null;

  const precoFinal = v2
    ? v2.precoPromocional
    : roundMoney(Math.max(precoSamsung - totalDesconto, 0));
  const preco18x = roundUpToEndingNine(precoFinal * 1.06);

  // Base original da tabela de preços usada no comparativo.
  // Na montagem do comparativo, ofertaAtual representa o preço final original da planilha guia.
  const precoFinalOriginal = roundMoney(pickRowValue(row, ['ofertaAtual', 'OFERTA ATUAL', 'PREÇO FINAL ORIGINAL'], 0));

  const changed =
    Boolean(row?.hasOferta) ||
    (precoFinalOriginal > 0 && Math.abs(precoFinal - precoFinalOriginal) > 0.01);

  return {
    descricao,
    referencia,
    precoSamsung,
    descTelecel,
    descRebate,
    descTradeIn,
    descBogo,
    descSip,

    ...(v2 ? {
      calculoVersao: 2,
      percentualPix: v2.percentualPix,
      descontoGeral: toMoneyNumber(row.descontoGeral)
    } : {}),

precoFinal,
    preco18x,
    changed,
    excel: {
      'DESCRIÇÃO': descricao,
      'REFERÊNCIA': referencia,
      'PREÇO SAMSUNG': precoSamsung,
      'TELECEL DESC. MANUAL': descTelecel,
      'REBATE DESC. AUTOMATICO': descRebate,
      'TRADE IN DESC. AUTOMATICO': descTradeIn,
      'BOGO / CASH BACK DESC. MANUAL': descBogo,
      'SIP DESC. MANUAL': descSip,

      ...(v2 ? {
        'DESCONTOS GERAIS': toMoneyNumber(row.descontoGeral),
        '% TABELA PIX': v2.percentualPix
      } : {}),

      'PREÇO FINAL': precoFinal,
      'PREÇO PARCELAMENTO 18x': preco18x,
    },
  };
}

function getFinalTableRowsFromComparativo(row: any, override?: any) {
  const comOfertas = Array.isArray(override?.comOfertas)
    ? override.comOfertas
    : safeJsonParse(row.com_ofertas_json, []);

  const semOfertas = Array.isArray(override?.semOfertas)
    ? override.semOfertas
    : safeJsonParse(row.sem_ofertas_json, []);

  const allRows = [...comOfertas, ...semOfertas]
    .filter((item: any) => item && item.isSelected !== false)
    .map((item: any) => normalizeFinalTableRow(item));

  allRows.sort((a: any, b: any) => String(a.descricao).localeCompare(String(b.descricao), 'pt-BR'));
  return allRows;
}

function buildFinalTableWorkbookBuffer(finalRows: any[], titulo: string) {
  const headers = [
    'DESCRIÇÃO',
    'REFERÊNCIA',
    'PREÇO SAMSUNG',
    'TELECEL DESC. MANUAL',
    'REBATE DESC. AUTOMATICO',
    'TRADE IN DESC. AUTOMATICO',
    'BOGO / CASH BACK DESC. MANUAL',
    'SIP DESC. MANUAL',

    ...(finalRows.some(r => r.calculoVersao === 2)
      ? ['DESCONTOS GERAIS', '% TABELA PIX']
      : []),

    'PREÇO FINAL',
    'PREÇO PARCELAMENTO 18x',
  ];

  const aoa = [
    [`${titulo || 'Tabela Telecel'}`],
    headers,
    ...finalRows.map((row: any) => headers.map((header) => row.excel[header])),
  ];

  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(aoa);

  sheet['!cols'] = headers.map((header, i) => ({
  wch: i === 0
    ? 36
    : i === 1
      ? 16
      : Math.max(18, header.length + 2)
  }));

  // Mescla o título da linha 1.
  sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: headers.length - 1 } }];

  // Tentativa de aplicar estilos no Excel. Dependendo da lib xlsx instalada,
  // o estilo pode ser respeitado ou ignorado. O HTML do e-mail sempre respeita o amarelo.
  const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1:J1');

  for (let c = range.s.c; c <= range.e.c; c += 1) {
    const headerCell = XLSX.utils.encode_cell({ r: 1, c });
    if (sheet[headerCell]) {
      sheet[headerCell].s = {
        font: { bold: true, color: { rgb: 'FFFFFF' } },
        fill: { fgColor: { rgb: '1F4E78' } },
        alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
      };
    }
  }

  finalRows.forEach((row: any, idx: number) => {
    const excelRowIndex = idx + 2;

    for (let c = 0; c < headers.length; c += 1) {
      const cellRef = XLSX.utils.encode_cell({ r: excelRowIndex, c });
      if (!sheet[cellRef]) continue;
      if (headers[c] === '% TABELA PIX') {
          sheet[cellRef].z = '0.00%';
        }

      sheet[cellRef].s = {
        fill: row.changed ? { fgColor: { rgb: 'FFF2CC' } } : undefined,
        alignment: { vertical: 'center', wrapText: true },
      };
    }
  });

  XLSX.utils.book_append_sheet(workbook, sheet, 'TABELA TELECEL');

  return XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
  });
}

function buildFinalTableHtml(finalRows: any[]) {
  const headers = [
    'DESCRIÇÃO',
    'REFERÊNCIA',
    'PREÇO SAMSUNG',
    'TELECEL DESC. MANUAL',
    'REBATE DESC. AUTOMATICO',
    'TRADE IN DESC. AUTOMATICO',
    'BOGO / CASH BACK DESC. MANUAL',
    'SIP DESC. MANUAL',

    ...(finalRows.some(r => r.calculoVersao === 2)
      ? ['DESCONTOS GERAIS', '% TABELA PIX']
      : []),

    'PREÇO FINAL',
    'PREÇO PARCELAMENTO 18x',
  ];

  const moneyHeaders = new Set(headers.slice(2));

  const rowsHtml = finalRows.map((row: any) => {
    const bg = row.changed ? '#fff2cc' : '#ffffff';

    const cells = headers.map((header) => {
      const value = row.excel[header];
      const display =
      header === '% TABELA PIX'
        ? value == null
          ? '—'
          : (Number(value) * 100).toFixed(2) + '%'
        : moneyHeaders.has(header)
          ? formatMoneyBR(value)
          : escapeHtml(value);
      const align = moneyHeaders.has(header) ? 'right' : 'left';

      return `<td style="border:1px solid #d9e2f3;padding:7px 9px;text-align:${align};background:${bg};font-size:12px;">${display}</td>`;
    }).join('');

    return `<tr>${cells}</tr>`;
  }).join('');

  const headersHtml = headers.map((header) => `
    <th style="border:1px solid #d9e2f3;padding:8px 9px;background:#1f4e78;color:#ffffff;font-size:11px;text-align:center;">
      ${escapeHtml(header)}
    </th>
  `).join('');

  return `
    <table style="border-collapse:collapse;width:100%;font-family:Arial,Helvetica,sans-serif;margin-top:16px;">
      <thead><tr>${headersHtml}</tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}

function buildEmailHtml(body: string, finalRows: any[]) {
  const bodyHtml = escapeHtml(body || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n/g, '<br>');

  return `
    <div style="font-family:Arial,Helvetica,sans-serif;color:#1f2937;font-size:14px;line-height:1.5;">
      <div>${bodyHtml}</div>
      ${buildFinalTableHtml(finalRows)}
      <p style="margin-top:18px;font-size:12px;color:#6b7280;">
        Linhas destacadas em amarelo indicam produtos com alteração em relação à tabela original.
      </p>
    </div>
  `;
}


async function ensureComparativosFluxoTable() {
  const db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

  await db.exec(`
    CREATE TABLE IF NOT EXISTS comparativos_fluxo (
      id TEXT PRIMARY KEY,
      titulo TEXT,
      tipo_comparativo TEXT,
      status TEXT DEFAULT 'EM_ANALISE',
      criado_por_id TEXT,
      criado_por_nome TEXT,
      enviado_para TEXT,
      payload_json TEXT,
      com_ofertas_json TEXT,
      sem_ofertas_json TEXT,
      motivo_devolucao TEXT,
      email_enviado_para TEXT,
      created_at TEXT,
      updated_at TEXT,
      enviado_em TEXT,
      respondido_em TEXT,
      devolvido_em TEXT
    )
  `);

  await db.close();
}

// =======================================================
// Excluir comparativo
// Regra:
// - EM_ANALISE: quem criou pode excluir
// - RESPONDIDO/DEVOLVIDO: somente CEO ou MASTER
// =======================================================
app.delete('/api/comparativos/fluxo/:id', async (req, res) => {
  await ensureComparativosFluxoTable();

  const userId = String(req.body?.userId || req.query?.userId || '').trim();
  let db: any;

  try {
    const user = userId
      ? await prisma.user.findUnique({ where: { id: userId } })
      : null;

    if (!user) {
      return res.status(403).json({
        success: false,
        error: 'Usuário inválido para excluir comparativo.',
      });
    }

    const userRole = String((user as any)?.role || '').toUpperCase();
    const isCeoOrMaster = userRole === 'CEO' || userRole === 'MASTER';

    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    if (!row) {
      await db.close();
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    const isCreator = String(row.criado_por_id || '') === userId;
    const canDelete = row.status === 'EM_ANALISE'
      ? (isCreator || isCeoOrMaster)
      : isCeoOrMaster;

    if (!canDelete) {
      await db.close();
      return res.status(403).json({
        success: false,
        error: 'Você não tem permissão para excluir este comparativo.',
      });
    }

    await db.run(`DELETE FROM comparativos_fluxo WHERE id = ?`, [req.params.id]);
    await db.close();

    return res.json({
      success: true,
      message: 'Comparativo excluído com sucesso.',
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao excluir comparativo:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao excluir comparativo.',
    });
  }
});

// =======================================================
// Prévia da tabela final
// =======================================================
app.get('/api/comparativos/fluxo/:id/final-table-preview', async (req, res) => {
  await ensureComparativosFluxoTable();

  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    if (!row) {
      await db.close();
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    if (row.status !== 'RESPONDIDO') {
      await db.close();
      return res.status(400).json({
        success: false,
        error: 'A tabela final só pode ser visualizada depois que o comparativo estiver respondido.',
      });
    }

    const finalRows = getFinalTableRowsFromComparativo(row);

    await db.close();

    return res.json({
      success: true,
      titulo: row.titulo,
      destinatarios: COMPARATIVO_EMAIL_LIST,
      defaultSubject: `Tabela Telecel - ${row.titulo}`,
      defaultBody: `Prezados, boa tarde!\n\nSegue tabela atualizada referente ao comparativo ${row.titulo}.\n\nQualquer dúvida, fico à disposição.`,
      rows: finalRows.map((row: any) => ({
        ...row.excel,
        descricao: row.descricao,
        referencia: row.referencia,
        precoSamsung: row.precoSamsung,
        descTelecel: row.descTelecel,
        descRebate: row.descRebate,
        descTradeIn: row.descTradeIn,
        descBogo: row.descBogo,
        descSip: row.descSip,

        ...(row.calculoVersao === 2 ? {
          calculoVersao: 2,
          percentualPix: row.percentualPix,
          descontoGeral: row.descontoGeral
        } : {}),

        precoFinal: row.precoFinal,
        preco18x: row.preco18x,
        changed: row.changed,
      })),
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao montar prévia da tabela final:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao montar prévia da tabela final.',
    });
  }
});

// =======================================================
// Enviar tabela final: HTML no corpo + Excel anexo
// Também permite downloadOnly=true para baixar sem enviar
// =======================================================
app.post('/api/comparativos/fluxo/:id/send-final-table', async (req, res) => {
  await ensureComparativosFluxoTable();

  const subject = String(req.body?.subject || '').trim();
  const body = String(req.body?.body || '').trim();
  const downloadOnly = req.body?.downloadOnly === true;

  if (!subject) {
    return res.status(400).json({
      success: false,
      error: 'Informe o assunto do e-mail.',
    });
  }

  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    if (!row) {
      await db.close();
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    if (row.status !== 'RESPONDIDO') {
      await db.close();
      return res.status(400).json({
        success: false,
        error: 'A tabela só pode ser enviada depois que o comparativo estiver respondido.',
      });
    }

    const payloadParts = getComparativoPayloadFromRequest(req.body, row);

    const rowForFinal = {
      ...row,
      payload_json: JSON.stringify(payloadParts.payload),
      com_ofertas_json: JSON.stringify(payloadParts.comOfertas),
      sem_ofertas_json: JSON.stringify(payloadParts.semOfertas),
    };

    const finalRows = getFinalTableRowsFromComparativo(rowForFinal, payloadParts);
    const fileName = `Tabela_Telecel_${sanitizeFileName(row.titulo)}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    const buffer = buildFinalTableWorkbookBuffer(finalRows, row.titulo);

    if (!downloadOnly) {
      const html = buildEmailHtml(body, finalRows);

      await mailTransporter.sendMail({
        from: process.env.GMAIL_USER,
        to: COMPARATIVO_EMAIL_LIST.join(','),
        subject,
        text: `${body}\n\nTabela enviada no corpo do e-mail e em anexo.`,
        html,
        attachments: [
          {
            filename: fileName,
            content: buffer,
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          },
        ],
      });
    }

    const now = new Date().toISOString();

    await db.run(
      `
        UPDATE comparativos_fluxo
        SET email_enviado_para = ?,
            payload_json = ?,
            com_ofertas_json = ?,
            sem_ofertas_json = ?,
            updated_at = ?
        WHERE id = ?
      `,
      [
        COMPARATIVO_EMAIL_LIST.join(','),
        JSON.stringify(payloadParts.payload),
        JSON.stringify(payloadParts.comOfertas),
        JSON.stringify(payloadParts.semOfertas),
        now,
        req.params.id,
      ]
    );

    await db.close();

    return res.json({
      success: true,
      message: downloadOnly
        ? 'Excel gerado para download.'
        : 'Tabela enviada por e-mail com HTML no corpo e Excel em anexo.',
      emailTo: COMPARATIVO_EMAIL_LIST,
      fileName,
      fileBase64: buffer.toString('base64'),
      rows: finalRows.map((row: any) => ({
        ...row.excel,
        changed: row.changed,
      })),
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao enviar tabela final:', error);
    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao enviar tabela final.',
    });
  }
});

// =======================================================
// Criar/enviar comparativo para análise
// =======================================================
app.post('/api/comparativos/fluxo', async (req, res) => {
  await ensureComparativosFluxoTable();

  const {
    titulo,
    tipoComparativo,
    criadoPorId,
    criadoPorNome,
    enviadoPara,
    payload,
    comOfertas,
    semOfertas,
  } = req.body || {};

  const now = new Date().toISOString();
  const id = `CMP-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    await db.run(
      `
        INSERT INTO comparativos_fluxo (
          id,
          titulo,
          tipo_comparativo,
          status,
          criado_por_id,
          criado_por_nome,
          enviado_para,
          payload_json,
          com_ofertas_json,
          sem_ofertas_json,
          created_at,
          updated_at,
          enviado_em
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        id,
        String(titulo || `Comparativo ${tipoComparativo || ''}`).trim(),
        String(tipoComparativo || '').trim(),
        'EM_ANALISE',
        String(criadoPorId || '').trim(),
        String(criadoPorNome || '').trim(),
        String(enviadoPara || 'Sr Rufino').trim(),
        JSON.stringify(payload || {}),
        JSON.stringify(
        Array.isArray(comOfertas)
          ? comOfertas.map((r: any) =>
              r?.calculoVersao === 2
                ? calcularComparativo(r)
                : r
            )
          : []
      ),

      JSON.stringify(
        Array.isArray(semOfertas)
          ? semOfertas.map((r: any) =>
              r?.calculoVersao === 2
                ? calcularComparativo(r)
                : r
            )
          : []
      ),
        now,
        now,
        now,
      ]
    );

    const created = await db.get(`SELECT * FROM comparativos_fluxo WHERE id = ?`, [id]);
    await db.close();

    return res.status(201).json({
      success: true,
      message: 'Comparativo enviado para análise.',
      comparativo: {
        ...created,
        payload: safeJsonParse(created.payload_json, {}),
        comOfertas: safeJsonParse(created.com_ofertas_json, []),
        semOfertas: safeJsonParse(created.sem_ofertas_json, []),
      },
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao criar fluxo de comparativo:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao enviar comparativo para análise.',
    });
  }
});

// =======================================================
// Listar comparativos do fluxo
// status opcional: EM_ANALISE, RESPONDIDO, DEVOLVIDO
// =======================================================
app.get('/api/comparativos/fluxo', async (req, res) => {
  await ensureComparativosFluxoTable();

  const status = String(req.query.status || '').trim();
  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const rows = status
      ? await db.all(
          `SELECT * FROM comparativos_fluxo WHERE status = ? ORDER BY created_at DESC`,
          [status]
        )
      : await db.all(
          `SELECT * FROM comparativos_fluxo ORDER BY created_at DESC`
        );

    await db.close();

    return res.json({
      success: true,
      total: rows.length,
      comparativos: rows.map((row: any) => ({
        ...row,
        payload: safeJsonParse(row.payload_json, {}),
        comOfertas: safeJsonParse(row.com_ofertas_json, []),
        semOfertas: safeJsonParse(row.sem_ofertas_json, []),
      })),
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao listar fluxo de comparativo:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao listar comparativos.',
    });
  }
});

// =======================================================
// Buscar comparativo por ID
// =======================================================
app.get('/api/comparativos/fluxo/:id', async (req, res) => {
  await ensureComparativosFluxoTable();

  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    await db.close();

    if (!row) {
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    return res.json({
      success: true,
      comparativo: {
        ...row,
        payload: safeJsonParse(row.payload_json, {}),
        comOfertas: safeJsonParse(row.com_ofertas_json, []),
        semOfertas: safeJsonParse(row.sem_ofertas_json, []),
      },
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao buscar comparativo:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao buscar comparativo.',
    });
  }
});

// =======================================================
// Marcar como respondido
// Somente CEO deve chamar pelo frontend
// =======================================================
// Autoriza aprovação apenas com a sessão já emitida no login por senha.
async function requireComparativoApprover(req: Request, res: Response, next: express.NextFunction) {
  try {
    const token = String(req.header('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    const uid = readMetasToken(token);
    const actor = uid ? await prisma.user.findUnique({ where: { id: uid } }) : null;
    if (!actor || verifyMetasToken(token, actor.password) !== uid ||
        String(actor.status || '').toLowerCase() !== 'active') {
      return res.status(401).json({ success: false, error: 'Sessão inválida. Saia e entre novamente.' });
    }
    const role = String(actor.role || '').trim().toUpperCase();
    if (isSamsungAnalyst(actor) || !(actor.isAdmin || role === 'CEO' || role === 'MASTER')) {
      return res.status(403).json({ success: false, error: 'Perfil sem autorização para analisar/decidir comparativos.' });
    }
    const supplied = String(req.body?.userId || '').trim();
    if (supplied && supplied !== uid) return res.status(403).json({ success: false, error: 'Identidade divergente.' });
    req.body = { ...(req.body || {}), userId: uid };
    next();
  } catch (error) {
    console.warn('[Comparativo] falha na autorização:', error);
    return res.status(500).json({ success: false, error: 'Falha na autorização do comparativo.' });
  }
}

app.put('/api/comparativos/fluxo/:id/respondido', requireComparativoApprover, async (req, res) => {
  await ensureComparativosFluxoTable();

  const now = new Date().toISOString();
  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    if (!row) {
      await db.close();
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    await db.run(
      `
        UPDATE comparativos_fluxo
        SET status = ?,
            updated_at = ?,
            respondido_em = ?,
            motivo_devolucao = NULL
        WHERE id = ?
      `,
      ['RESPONDIDO', now, now, req.params.id]
    );

    const updated = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    await db.close();

    return res.json({
      success: true,
      message: 'Comparativo marcado como respondido.',
      comparativo: {
        ...updated,
        payload: safeJsonParse(updated.payload_json, {}),
        comOfertas: safeJsonParse(updated.com_ofertas_json, []),
        semOfertas: safeJsonParse(updated.sem_ofertas_json, []),
      },
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao marcar como respondido:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao marcar como respondido.',
    });
  }
});

// =======================================================
// Devolver comparativo com motivo
// Somente CEO deve chamar pelo frontend
// =======================================================
app.put('/api/comparativos/fluxo/:id/devolver', requireComparativoApprover, async (req, res) => {
  await ensureComparativosFluxoTable();

  const motivo = String(req.body?.motivo || '').trim();

  if (!motivo) {
    return res.status(400).json({
      success: false,
      error: 'Informe o motivo da devolução.',
    });
  }

  const now = new Date().toISOString();
  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    if (!row) {
      await db.close();
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    await db.run(
      `
        UPDATE comparativos_fluxo
        SET status = ?,
            motivo_devolucao = ?,
            updated_at = ?,
            devolvido_em = ?
        WHERE id = ?
      `,
      ['DEVOLVIDO', motivo, now, now, req.params.id]
    );

    const updated = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    await db.close();

    return res.json({
      success: true,
      message: 'Comparativo devolvido.',
      comparativo: {
        ...updated,
        payload: safeJsonParse(updated.payload_json, {}),
        comOfertas: safeJsonParse(updated.com_ofertas_json, []),
        semOfertas: safeJsonParse(updated.sem_ofertas_json, []),
      },
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao devolver comparativo:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao devolver comparativo.',
    });
  }
});

// =======================================================
// Atualizar status do comparativo e salvar payload editado
// Usado pela tela de análise do Rufino
// =======================================================
app.put('/api/comparativos/fluxo/:id/status', requireComparativoApprover, async (req, res) => {
  await ensureComparativosFluxoTable();

  const status = String(req.body?.status || '').trim().toUpperCase();
  const motivoDevolucao = String(
    req.body?.motivoDevolucao || req.body?.motivo || ''
  ).trim();

  const userId = String(req.body?.userId || '').trim();

  if (!['EM_ANALISE', 'RESPONDIDO', 'DEVOLVIDO'].includes(status)) {
    return res.status(400).json({
      success: false,
      error: 'Status inválido.',
    });
  }

  if (status === 'DEVOLVIDO' && !motivoDevolucao) {
    return res.status(400).json({
      success: false,
      error: 'Informe o motivo da devolução.',
    });
  }

  let db: any;
  const now = new Date().toISOString();

  try {
    const user = userId
      ? await prisma.user.findUnique({ where: { id: userId } })
      : null;

    const userRole = String((user as any)?.role || '').toUpperCase();
    const userIsAdmin =
      (user as any)?.isAdmin === true ||
      Number((user as any)?.isAdmin) === 1;

    const isAllowed =
      !!user &&
      (
        userIsAdmin ||
        userRole === 'CEO' ||
        userRole === 'MASTER'
      );

    if (!isAllowed) {
      return res.status(403).json({
        success: false,
        error: 'Usuário sem permissão para alterar o status do comparativo.',
      });
    }

    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    if (!row) {
      await db.close();
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    const payloadParts = getComparativoPayloadFromRequest(req.body, row);

    const respondidoEm = status === 'RESPONDIDO'
      ? now
      : row.respondido_em || null;

    const devolvidoEm = status === 'DEVOLVIDO'
      ? now
      : row.devolvido_em || null;

    const motivoFinal = status === 'DEVOLVIDO'
      ? motivoDevolucao
      : null;

    await db.run(
      `
        UPDATE comparativos_fluxo
        SET status = ?,
            payload_json = ?,
            com_ofertas_json = ?,
            sem_ofertas_json = ?,
            motivo_devolucao = ?,
            updated_at = ?,
            respondido_em = ?,
            devolvido_em = ?
        WHERE id = ?
      `,
      [
        status,
        JSON.stringify(payloadParts.payload),
        JSON.stringify(payloadParts.comOfertas),
        JSON.stringify(payloadParts.semOfertas),
        motivoFinal,
        now,
        respondidoEm,
        devolvidoEm,
        req.params.id,
      ]
    );

    const updated = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    await db.close();

    return res.json({
      success: true,
      message:
        status === 'RESPONDIDO'
          ? 'Comparativo marcado como respondido.'
          : status === 'DEVOLVIDO'
            ? 'Comparativo devolvido.'
            : 'Comparativo atualizado.',
      comparativo: {
        ...updated,
        payload: safeJsonParse(updated.payload_json, {}),
        comOfertas: safeJsonParse(updated.com_ofertas_json, []),
        semOfertas: safeJsonParse(updated.sem_ofertas_json, []),
      },
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao atualizar status do comparativo:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao atualizar status do comparativo.',
    });
  }
});

// =======================================================
// Enviar tabela final por e-mail e devolver base64 para download
// Usa payload atualizado, se o frontend enviar alterações
// =======================================================
app.post('/api/comparativos/fluxo/:id/send-table', async (req, res) => {
  await ensureComparativosFluxoTable();

  const to = String(req.body?.to || COMPARATIVO_EMAIL_DEFAULT).trim();
  let db: any;

  try {
    db = await open({ filename: GLOBAL_DB_PATH, driver: sqlite3.Database });

    const row = await db.get(
      `SELECT * FROM comparativos_fluxo WHERE id = ?`,
      [req.params.id]
    );

    if (!row) {
      await db.close();
      return res.status(404).json({
        success: false,
        error: 'Comparativo não encontrado.',
      });
    }

    if (row.status !== 'RESPONDIDO') {
      await db.close();
      return res.status(400).json({
        success: false,
        error: 'A tabela só pode ser enviada depois que o comparativo estiver respondido.',
      });
    }

    const payloadParts = getComparativoPayloadFromRequest(req.body, row);

    const rowForWorkbook = {
      ...row,
      payload_json: JSON.stringify(payloadParts.payload),
      com_ofertas_json: JSON.stringify(payloadParts.comOfertas),
      sem_ofertas_json: JSON.stringify(payloadParts.semOfertas),
    };

    const buffer = buildComparativoWorkbookBuffer(rowForWorkbook, payloadParts);
    const fileName = `${sanitizeFileName(row.titulo)}_${new Date().toISOString().slice(0, 10)}.xlsx`;

    await mailTransporter.sendMail({
      from: process.env.GMAIL_USER,
      to,
      subject: `Tabela de comparativo - ${row.titulo}`,
      text: `Segue em anexo a tabela final do comparativo "${row.titulo}".`,
      attachments: [
        {
          filename: fileName,
          content: buffer,
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
      ],
    });

    const now = new Date().toISOString();

    await db.run(
      `
        UPDATE comparativos_fluxo
        SET email_enviado_para = ?,
            payload_json = ?,
            com_ofertas_json = ?,
            sem_ofertas_json = ?,
            updated_at = ?
        WHERE id = ?
      `,
      [
        to,
        JSON.stringify(payloadParts.payload),
        JSON.stringify(payloadParts.comOfertas),
        JSON.stringify(payloadParts.semOfertas),
        now,
        req.params.id,
      ]
    );

    await db.close();

    return res.json({
      success: true,
      message: 'Tabela enviada por e-mail e pronta para download.',
      emailTo: to,
      fileName,
      fileBase64: buffer.toString('base64'),
    });
  } catch (error: any) {
    try { if (db) await db.close(); } catch {}

    console.error('Erro ao enviar tabela do comparativo:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao enviar tabela.',
    });
  }
});

 async function ensureRhCollaboratorExists(params: {
  id: string;
  name: string;
  store: string;
}) {
  const requestedId = String(params.id || '').trim();

  const name = String(params.name || requestedId)
    .replace(/\s+/g, ' ')
    .trim();

  const storeName = String(params.store || 'LOJA NÃO INFORMADA')
    .replace(/\s+/g, ' ')
    .trim();

  if (!requestedId) {
    throw new Error('ID do colaborador não informado.');
  }

  if (!name) {
    throw new Error('Nome do colaborador não informado.');
  }

  if (!storeName) {
    throw new Error('Loja do colaborador não informada.');
  }

  // 1. Primeiro tenta achar pelo ID que veio do frontend
  const existingById = await prisma.rhCollaborator.findUnique({
    where: { id: requestedId },
  });

  if (existingById) {
    return prisma.rhCollaborator.update({
      where: { id: existingById.id },
      data: {
        name,
        storeName,
        active: true,
      },
    });
  }

  // 2. Depois tenta achar pela chave única do Prisma: name + storeName
  const existingByNameStore = await prisma.rhCollaborator.findUnique({
    where: {
      name_storeName: {
        name,
        storeName,
      },
    },
  });

  if (existingByNameStore) {
    return prisma.rhCollaborator.update({
      where: { id: existingByNameStore.id },
      data: {
        name,
        storeName,
        active: true,
      },
    });
  }

  // 3. Se não existir, cria com o ID enviado pelo frontend
  return prisma.rhCollaborator.create({
    data: {
      id: requestedId,
      name,
      storeName,
      active: true,
    },
  });
} 

// ==========================================
// ROTAS DO BACKEND PARA DOCUMENTAÇÃO RH
// ==========================================

const RH_UPLOAD_DIR = process.env.RENDER
  ? '/var/data/uploads/rh'
  : path.join(ROOT_DIR, 'uploads', 'rh');

if (!fs.existsSync(RH_UPLOAD_DIR)) {
  fs.mkdirSync(RH_UPLOAD_DIR, { recursive: true });
}

// ==========================================
// HELPERS RH
// ==========================================

function normalizeRhText(value: any): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\bSSG\b/g, '')
    .replace(/\bSAMSUNG\b/g, '')
    .replace(/\bLOJA\b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function makeRhCollaboratorSlug(storeName: any, collaboratorName: any): string {
  return `${normalizeRhText(storeName)}-${normalizeRhText(collaboratorName)}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function resolveRhPhysicalFile(fileNameOnDisk: string | null | undefined): string | null {
  if (!fileNameOnDisk) return null;

  const candidates = [
    path.join(RH_UPLOAD_DIR, fileNameOnDisk),
    path.join(ROOT_DIR, 'uploads', 'rh', fileNameOnDisk),
    path.join(process.cwd(), 'uploads', 'rh', fileNameOnDisk),
    path.join(__dirname, '..', 'uploads', 'rh', fileNameOnDisk),
  ];

  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function findRhDocumentSafe(params: {
  collaboratorId: string;
  docType: string;
}) {
  const collaboratorId = String(params.collaboratorId || '').trim();
  const docType = String(params.docType || '').trim();

  if (!collaboratorId || !docType) return null;

  const direct = await prisma.rhDocument.findUnique({
    where: {
      collaboratorId_documentType: {
        collaboratorId,
        documentType: docType,
      },
    },
    include: {
      collaborator: true,
    },
  });

  if (direct) return direct;

  const docs = await prisma.rhDocument.findMany({
    where: {
      documentType: docType,
    },
    include: {
      collaborator: true,
    },
  });

  return (
    docs.find((doc) => {
      const slug = makeRhCollaboratorSlug(
        doc.collaborator?.storeName,
        doc.collaborator?.name
      );

      return slug === collaboratorId;
    }) || null
  );
}

// ==========================================
// NOTIFICAR LOJA SOBRE PENDÊNCIAS
// ==========================================

app.post('/api/rh/notificar-pendencias', async (req, res) => {
  const { loja, mensagem } = req.body;

  try {
    if (!loja || !mensagem) {
      return res.status(400).json({
        success: false,
        error: 'Loja e mensagem são obrigatórios.',
      });
    }

    const storeUsers = await prisma.user.findMany({
      where: {
        OR: [
          { operation: String(loja) },
          { department: String(loja) },
          { allowedStores: { contains: String(loja) } },
        ],
      },
    });

    if (storeUsers.length > 0) {
      await prisma.notification.createMany({
        data: storeUsers.map((user) => ({
          userId: user.id,
          text: String(mensagem),
          read: false,
        })),
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Notificação criada com sucesso.',
      totalNotificados: storeUsers.length,
    });
  } catch (error: any) {
    console.error('Erro na rota de notificar loja:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao notificar loja.',
    });
  }
});

// ==========================================
// CONFIGURAÇÃO DE UPLOAD DOS DOCUMENTOS RH
// ==========================================

const rhStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, RH_UPLOAD_DIR);
  },

  filename: (req, file, cb) => {
    const collaboratorId = String(req.params.collaboratorId || 'colaborador')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9.\-_]/g, '_');

    const documentType = String(req.params.documentType || 'documento')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9.\-_]/g, '_');

    const safeOriginalName = file.originalname
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9.\-_]/g, '_');

    cb(null, `${Date.now()}-${collaboratorId}-${documentType}-${safeOriginalName}`);
  },
});

const uploadRhDocument = multer({
  storage: rhStorage,
  limits: {
    fileSize: 8 * 1024 * 1024,
  },
});

// ==========================================
// ENVIAR DOCUMENTO DO COLABORADOR
// ==========================================

app.post(
  '/api/rh/colaboradores/:collaboratorId/documentos/:documentType',
  uploadRhDocument.single('file'),
  async (req: any, res) => {
    try {
      const { collaboratorId, documentType } = req.params;
      const file = req.file;

      if (!collaboratorId || !documentType) {
        return res.status(400).json({
          success: false,
          error: 'Colaborador e tipo de documento são obrigatórios.',
        });
      }

      if (!file) {
        return res.status(400).json({
          success: false,
          error: 'Nenhum arquivo enviado.',
        });
      }

      const rawStoreName = String(req.body.storeName || req.body.loja || '').trim();

      const rawCollaboratorName = String(
        req.body.collaboratorName || req.body.nome || ''
      ).trim();

      const collaborator = await ensureRhCollaboratorExists({
        id: String(collaboratorId),
        name: rawCollaboratorName || String(collaboratorId),
        store: rawStoreName || 'LOJA NÃO INFORMADA',
      });

      const dbCollaboratorId = collaborator.id;
      const fileUrl = `/uploads/rh/${file.filename}`;

      const savedDocument = await prisma.rhDocument.upsert({
        where: {
          collaboratorId_documentType: {
            collaboratorId: dbCollaboratorId,
            documentType: String(documentType),
          },
        },
        update: {
          status: 'ENVIADO',
          fileName: file.originalname,
          originalName: file.originalname,
          filePath: file.filename,
          fileUrl,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          uploadedById: req.body.userId ? String(req.body.userId) : null,
          uploadedByName: req.body.userName ? String(req.body.userName) : null,
          uploadedAt: new Date(),
        },
        create: {
          collaboratorId: dbCollaboratorId,
          documentType: String(documentType),
          status: 'ENVIADO',
          fileName: file.originalname,
          originalName: file.originalname,
          filePath: file.filename,
          fileUrl,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          uploadedById: req.body.userId ? String(req.body.userId) : null,
          uploadedByName: req.body.userName ? String(req.body.userName) : null,
          uploadedAt: new Date(),
        },
      });

      return res.json({
        success: true,
        message: 'Documento enviado com sucesso.',
        collaboratorId: dbCollaboratorId,
        documentId: savedDocument.id,
        documentType: savedDocument.documentType,
        status: savedDocument.status,
        fileName: savedDocument.fileName,
        originalName: savedDocument.originalName,
        filePath: savedDocument.filePath,
        url: savedDocument.fileUrl,
      });
    } catch (error: any) {
      console.error('Erro ao enviar documento RH:', error);

      return res.status(500).json({
        success: false,
        error: error?.message || 'Erro ao enviar documento RH.',
      });
    }
  }
);

// ==========================================
// BAIXAR DOCUMENTO RH
// ==========================================

app.get('/api/rh/baixar-documento', async (req, res) => {
  try {
    const collaboratorId = String(req.query.collaboratorId || '').trim();
    const docType = String(req.query.docType || '').trim();

    if (!collaboratorId || !docType) {
      return res.status(400).json({
        success: false,
        error: 'Colaborador e tipo de documento são obrigatórios.',
      });
    }

    const document = await findRhDocumentSafe({
      collaboratorId,
      docType,
    });

    if (!document) {
      return res.status(404).json({
        success: false,
        error: 'Documento não encontrado no banco.',
      });
    }

    const fullPath = resolveRhPhysicalFile(document.filePath || document.fileName);

    if (!fullPath) {
      return res.status(404).json({
        success: false,
        error: 'Arquivo físico não encontrado na pasta de uploads.',
        filePath: path.join(RH_UPLOAD_DIR, document.filePath || document.fileName || ''),
      });
    }

    return res.download(
      fullPath,
      document.originalName || document.fileName || document.filePath || 'documento-rh'
    );
  } catch (error: any) {
    console.error('Erro ao baixar documento RH:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao baixar documento RH.',
    });
  }
});

// ==========================================
// INVALIDAR / RECUSAR DOCUMENTO RH
// Ao recusar, remove arquivo local e apaga o registro do banco.
// Se já foi removido, retorna sucesso para não travar a tela.
// ==========================================

app.post('/api/rh/invalidar-documento', async (req, res) => {
  const { collaboratorId, docType } = req.body;

  try {
    if (!collaboratorId || !docType) {
      return res.status(400).json({
        success: false,
        error: 'Colaborador e tipo de documento são obrigatórios.',
      });
    }

    const document = await findRhDocumentSafe({
      collaboratorId: String(collaboratorId),
      docType: String(docType),
    });

    // Idempotente: se não existe mais, considera como já removido.
    // Isso evita erro quando o usuário clica duas vezes ou a tela ficou desatualizada.
    if (!document) {
      return res.json({
        success: true,
        alreadyRemoved: true,
        message: 'Documento já estava removido.',
      });
    }

    const fullPath = resolveRhPhysicalFile(
      document.filePath || document.fileName
    );

    if (fullPath && fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
        console.log(`🗑️ Arquivo RH excluído: ${fullPath}`);
      } catch (fileError) {
        console.warn('⚠️ Não consegui excluir arquivo físico RH:', fileError);
      }
    }

    await prisma.rhDocument.delete({
      where: {
        id: document.id,
      },
    });

    return res.json({
      success: true,
      message: 'Documento recusado e excluído com sucesso.',
      deletedDocumentId: document.id,
    });
  } catch (error: any) {
    console.error('Erro ao recusar/excluir documento RH:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao recusar/excluir documento RH.',
    });
  }
});

// ==========================================
// VALIDAR DOCUMENTO E ENVIAR PARA O GOOGLE DRIVE
// ==========================================

app.post('/api/rh/validar-documento', async (req, res) => {
  const { collaboratorId, docType, storeName, collaboratorName } = req.body;

  try {
    if (!collaboratorId || !docType || !storeName || !collaboratorName) {
      return res.status(400).json({
        success: false,
        error: 'Dados obrigatórios ausentes para validar documento.',
        required: ['collaboratorId', 'docType', 'storeName', 'collaboratorName'],
      });
    }

    const document = await findRhDocumentSafe({
      collaboratorId: String(collaboratorId),
      docType: String(docType),
    });

    if (!document) {
      return res.status(404).json({
        success: false,
        error: 'Documento não encontrado no banco para validação.',
      });
    }

    const fullPath = resolveRhPhysicalFile(document.filePath || document.fileName);

    if (!fullPath) {
      return res.status(404).json({
        success: false,
        error: 'Arquivo físico não encontrado no servidor.',
        path: path.join(RH_UPLOAD_DIR, document.filePath || document.fileName || ''),
      });
    }

    const mesAtual = new Intl.DateTimeFormat('pt-BR', {
      month: 'long',
      year: 'numeric',
    })
      .format(new Date())
      .toUpperCase();

    const monthId = await getOrCreateFolder(mesAtual, ROOT_FOLDER_ID);
    const storeId = await getOrCreateFolder(String(storeName), monthId);
    const collabId = await getOrCreateFolder(String(collaboratorName), storeId);

    const driveUpload = await drive.files.create({
      requestBody: {
        name: document.originalName || document.fileName || document.filePath || 'documento-rh',
        parents: [collabId],
      },
      media: {
        mimeType: document.mimeType || 'application/octet-stream',
        body: fs.createReadStream(fullPath),
      },
      fields: 'id, name, webViewLink, webContentLink',
      supportsAllDrives: true,
    });

    await prisma.rhDocument.update({
      where: {
        id: document.id,
      },
      data: {
        status: 'VALIDADO',
      },
    });

    return res.json({
      success: true,
      message: 'Documento validado e enviado para o Google Drive.',
      driveFileId: driveUpload.data.id,
      driveFileName: driveUpload.data.name,
      driveViewLink: driveUpload.data.webViewLink,
      driveDownloadLink: driveUpload.data.webContentLink,
    });
  } catch (error: any) {
    console.error('Erro ao validar e subir para o Drive:', error);

    const message = String(error?.message || '');

    if (message.includes('Service Accounts do not have storage quota')) {
      return res.status(500).json({
        success: false,
        error:
          'A conta de serviço do Google não tem cota de armazenamento. Use uma pasta dentro de um Drive compartilhado ou troque para OAuth com uma conta Google real.',
      });
    }

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao validar e subir para o Drive.',
    });
  }
});

// ==========================================
// EXCLUIR COLABORADOR RH
// ==========================================

app.delete('/api/rh/colaboradores/:collaboratorId', async (req, res) => {
  try {
    const collaboratorId = String(req.params.collaboratorId || '').trim();

    if (!collaboratorId) {
      return res.status(400).json({
        success: false,
        error: 'ID do colaborador não informado.',
      });
    }

    let collaborator = await prisma.rhCollaborator.findUnique({
      where: {
        id: collaboratorId,
      },
      include: {
        documents: true,
      },
    });

    if (!collaborator) {
      const allCollaborators = await prisma.rhCollaborator.findMany({
        include: {
          documents: true,
        },
      });

      collaborator =
        allCollaborators.find((item) => {
          const slug = makeRhCollaboratorSlug(item.storeName, item.name);
          return slug === collaboratorId;
        }) || null;
    }

    if (!collaborator) {
      return res.status(404).json({
        success: false,
        error: 'Colaborador não encontrado.',
      });
    }

    for (const doc of collaborator.documents) {
      const fullPath = resolveRhPhysicalFile(doc.filePath || doc.fileName);

      if (fullPath && fs.existsSync(fullPath)) {
        try {
          fs.unlinkSync(fullPath);
        } catch (fileError) {
          console.warn('Não consegui excluir arquivo físico RH:', fileError);
        }
      }
    }

    await prisma.rhCollaborator.delete({
      where: {
        id: collaborator.id,
      },
    });

    return res.json({
      success: true,
      message: 'Colaborador excluído com sucesso.',
      deletedId: collaborator.id,
    });
  } catch (error: any) {
    console.error('Erro ao excluir colaborador RH:', error);

    return res.status(500).json({
      success: false,
      error: error?.message || 'Erro ao excluir colaborador.',
    });
  }
});

// ROTA CLARK ANALISTA DE PREÇOS ONLINE ///

app.post(
  '/api/online-prices/analyze',
  uploadOnlinePrices.single('xlsx'),
  async (req: any, res) => {
    return analisarPrecosOnlineController(req, res);
  }
);

app.get(
  '/api/online-prices/report/:fileName',
  async (req: any, res) => {
    return baixarRelatorioPrecosOnlineController(req, res);
  }
);


// Define a porta: Usa a do Render (process.env.PORT) ou a 3000 se for local
const PORT = process.env.PORT || 3000;

app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`✅ SERVIDOR RODANDO NA PORTA ${PORT}`);
});

