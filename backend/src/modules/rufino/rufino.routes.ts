import { Router } from 'express';
import { readMetasToken, verifyMetasToken } from '../metas/metas.session';
import { normalize } from '../tim/tim.core';
import { consultar, dataValida, type LerMotorola } from './diario';
import historico from './historico2025.json';
import servicos from './servicosHistorico.json';

type Dependencias = {
  pasta: string;
  hoje: () => string;
  usuario: (
    id: string,
  ) => Promise<{ password: string; department: string | null; status: string | null } | null>;
  motorola: LerMotorola;
};
type Linha = (string | boolean | number)[];
function referencia(rows: Linha[]) {
  const bruto = Array<number>(12).fill(0),
    liquido = Array<number>(12).fill(0),
    lojas: string[] = [];
  for (const row of rows) {
    if (row.length !== 14 || typeof row[0] !== 'string' || typeof row[1] !== 'boolean')
      throw Error('Loja inválida');
    if (row[1]) lojas.push(row[0]);
    for (let m = 0; m < 12; m++) {
      const cents = row[m + 2];
      if (typeof cents !== 'number' || !Number.isSafeInteger(cents)) throw Error('Histórico inválido');
      bruto[m] = bruto[m]! + cents;
      if (row[1]) liquido[m] = liquido[m]! + cents;
    }
  }
  return { bruto, liquido, lojas };
}
// O histórico é lido uma vez na inicialização. O navegador recebe apenas os agregados.
const base = { tim: referencia(historico.tim), moto: referencia(historico.moto), servicos };

export function criarComparativoRufino(deps: Dependencias) {
  const router = Router();
  router.use(async (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const token = String(req.header('authorization') || '')
        .replace(/^Bearer\s+/i, '')
        .trim();
      const id = readMetasToken(token);
      const user = id ? await deps.usuario(id) : null;
      if (
        !id ||
        !user ||
        verifyMetasToken(token, user.password) !== id ||
        normalize(user.status) !== 'ACTIVE'
      ) {
        res.status(401).json({ error: 'Sessão indisponível.' });
        return;
      }
      const fixo = String(process.env.FINANCE_RUFINO_USER_ID || '').trim();
      if (normalize(user.department) !== 'PERFIL_PRESIDENCIA' || (fixo && fixo !== id)) {
        res.status(403).json({ error: 'Acesso restrito à Presidência.' });
        return;
      }
      res.locals.rufino = id;
      next();
    } catch {
      res.status(503).json({ error: 'Não foi possível validar a sessão.' });
    }
  });
  router.get('/referencia', (_req, res) => {
    res.json(base);
  });
  router.get('/periodo', async (req, res) => {
    const de = String(req.query.de || ''),
      ate = String(req.query.ate || ''),
      hoje = deps.hoje();
    if (
      !dataValida(de) ||
      !dataValida(ate) ||
      de < '2026-01-01' ||
      de > ate ||
      ate > hoje ||
      de.slice(0, 4) !== ate.slice(0, 4)
    ) {
      res.status(400).json({ error: 'Escolha duas datas do mesmo ano, de 2026 até hoje.' });
      return;
    }
    try {
      res.json(await consultar(deps.pasta, deps.motorola, { de, ate }, hoje, res.locals.rufino));
    } catch {
      res.status(503).json({ error: 'Falha ao consultar o período.' });
    }
  });
  return router;
}
