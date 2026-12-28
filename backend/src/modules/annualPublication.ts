// Importação anual Samsung. A interface só lê as tabelas publicadas.
import { Router } from 'express';
import { open } from 'sqlite';
import sqlite3 from 'sqlite3';
import { createHash, timingSafeEqual } from 'crypto';
const fields = {
  vendas_anuais:
    'data_emissao ano mes loja cnpj_empresa nome_vendedor descricao familia regiao quantidade total_liquido',
  seguros_anuais: 'data_emissao ano mes loja cnpj_empresa nome_vendedor descricao regiao qtd premio nf',
  vendas_anuais_raw:
    'nota_fiscal cancelado tipo_transacao natureza_operacao data_emissao nome_vendedor codigo_produto referencia descricao categoria imei quantidade total_liquido qtd_real total_real categoria_real loja regiao ano mes cnpj_empresa',
};
type Table = keyof typeof fields;
const tables = Object.keys(fields) as Table[];
class Invalid extends Error {}
function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Invalid(msg);
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function annualPublication(filename: string, invalidate: () => void) {
  const router = Router();
  router.post('/', async (req, res) => {
    const expected = Buffer.from((process.env.ANNUAL_SYNC_TOKEN || '').trim());
    const key = Buffer.from((req.header('x-annual-sync-token') || '').trim());
    if (!expected.length || key.length !== expected.length || !timingSafeEqual(key, expected))
      return res.status(403).json({ error: 'Credencial anual inválida.' });
    const { action, id, totals, table, offset, lines, digest } = req.body || {};
    res.setHeader('Cache-Control', 'no-store');
    if (action === 'check') return res.json({ ok: true, protocol: 4 });
    let db: Awaited<ReturnType<typeof open>> | undefined;
    try {
      check(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id), 'Carga inválida.');
      db = await open({ filename, driver: sqlite3.Database });
      await db.exec('PRAGMA busy_timeout=30000; BEGIN IMMEDIATE;');
      await db.exec(`CREATE TABLE IF NOT EXISTS annual_jobs(id TEXT PRIMARY KEY, totals TEXT, progress TEXT, state TEXT);
    CREATE TABLE IF NOT EXISTS annual_receipts(dataset TEXT, start INTEGER, digest TEXT, PRIMARY KEY(dataset,start))`);
      let job = await db.get('SELECT * FROM annual_jobs WHERE id=?', id);
      if (!job && action === 'start') {
        check(
          tables.every((t) => Number.isSafeInteger(totals?.[t]) && totals[t] > 0),
          'Carga vazia ou incompleta.',
        );
        await db.exec(
          "UPDATE annual_jobs SET state='superseded' WHERE state='open'; DELETE FROM annual_receipts",
        );
        for (const t of tables) {
          const cols = fields[t].split(' ').join(',');
          await db.exec(
            `DROP TABLE IF EXISTS stage_${t}; CREATE TABLE stage_${t} AS SELECT ${cols} FROM ${t} WHERE 0`,
          );
        }
        const initial = Object.fromEntries(tables.map((t) => [t, 0]));
        await db.run(
          "INSERT INTO annual_jobs VALUES(?,?,?,'open')",
          id,
          JSON.stringify(totals),
          JSON.stringify(initial),
        );
        job = await db.get('SELECT * FROM annual_jobs WHERE id=?', id);
      }
      check(job && job.state !== 'superseded', 'Carga inexistente ou substituída por outra.');
      const counts = JSON.parse(job.totals),
        progress = JSON.parse(job.progress);
      check(['start', 'batch', 'finish', 'status'].includes(action), 'Ação inválida.');
      if (action === 'start')
        check(
          tables.every((t) => totals?.[t] === counts[t]),
          'Manifesto divergente.',
        );
      if (action === 'batch') {
        const t = table as Table;
        check(
          tables.includes(t) &&
            Number.isSafeInteger(offset) &&
            offset >= 0 &&
            typeof lines === 'string' &&
            lines.length <= 5000000 &&
            hash(lines) === digest,
          'Lote inválido.',
        );
        const prior = await db.get(
          'SELECT digest FROM annual_receipts WHERE dataset=? AND start=?',
          t,
          offset,
        );
        check(job.state === 'open', 'Carga já encerrada. Consulte o progresso.');
        if (prior) check(prior.digest === digest, 'Conteúdo diferente para um lote já aceito.');
        else {
          const rows = JSON.parse(lines);
          const cols = fields[t].split(' ');
          check(
            Array.isArray(rows) &&
              rows.length > 0 &&
              rows.length <= 500 &&
              progress[t] === offset &&
              offset + rows.length <= counts[t],
            'Lote fora de ordem ou incompleto.',
          );
          for (const row of rows) {
            check(
              row &&
                cols.every((k) => Object.prototype.hasOwnProperty.call(row, k)) &&
                /^20\d\d-\d\d-\d\d$/.test(row.data_emissao) &&
                row.ano === Number(row.data_emissao.slice(0, 4)) &&
                row.mes === Number(row.data_emissao.slice(5, 7)) &&
                row.mes >= 1 &&
                row.mes <= 12,
              'Registro anual com data ou colunas inválidas.',
            );
            check(
              Number.isFinite(t === 'seguros_anuais' ? row.premio : row.total_liquido) &&
                Number.isFinite(t === 'seguros_anuais' ? row.qtd : row.quantidade),
              'Valor ou quantidade inválida.',
            );
          }
          const expressions = cols.map((k) => "json_extract(value,'$." + k + "')").join(',');
          const result = await db.run(
            `INSERT INTO stage_${t} SELECT ${expressions} FROM json_each(?)`,
            lines,
          );
          check(result.changes === rows.length, 'Falha na contagem do lote.');
          await db.run('INSERT INTO annual_receipts VALUES(?,?,?)', t, offset, digest);
          progress[t] += rows.length;
          await db.run('UPDATE annual_jobs SET progress=? WHERE id=?', JSON.stringify(progress), id);
        }
      }
      if (action === 'finish' && job.state === 'open') {
        for (const t of tables) {
          check(
            progress[t] === counts[t] && (await db.get(`SELECT COUNT(*) n FROM stage_${t}`)).n === counts[t],
            'Carga ainda incompleta.',
          );
          const missing = await db.get(
            `SELECT ano,mes FROM ${t} WHERE ano>=2000 AND mes BETWEEN 1 AND 12 EXCEPT SELECT ano,mes FROM stage_${t} LIMIT 1`,
          );
          check(!missing, 'A nova base não cobre todos os meses anteriores de ' + t + '. Confira o Excel.');
        }
        for (const t of tables) {
          const cols = fields[t].split(' ').join(',');
          await db.exec(
            `DELETE FROM ${t}; INSERT INTO ${t} (${cols}) SELECT ${cols} FROM stage_${t} ORDER BY rowid; DROP TABLE stage_${t}`,
          );
          check(
            (await db.get(`SELECT COUNT(*) n FROM ${t}`)).n === counts[t],
            'Contagem de publicação divergente.',
          );
        }
        // Recria os dois resumos no mesmo commit, sem reutilizar os totais antigos.
        for (const seller of [false, true]) {
          const target = seller ? 'agg_vendedores_mensal' : 'agg_lojas_mensal';
          const field = seller ? ',vendedor' : '';
          await db.exec(`DELETE FROM ${target};
       WITH base AS (
        SELECT ano,mes,loja,cnpj_empresa,regiao,nome_vendedor AS vendedor,total_liquido venda,quantidade unidades,0 premio,0 qtd FROM vendas_anuais
        UNION ALL SELECT ano,mes,loja,cnpj_empresa,regiao,nome_vendedor,0,0,premio,qtd FROM seguros_anuais
       ) INSERT INTO ${target}(ano,mes,loja,cnpj_empresa,regiao${field},vendas_total,vendas_qtd,seguros_total,seguros_qtd)
       SELECT ano,mes,loja,MAX(cnpj_empresa),MAX(regiao)${field},SUM(venda),SUM(unidades),SUM(premio),SUM(qtd)
       FROM base GROUP BY ano,mes,loja${field}`);
        }
        await db.run("UPDATE annual_jobs SET state='superseded' WHERE state='published'");
        await db.run("UPDATE annual_jobs SET state='published' WHERE id=?", id);
        job.state = 'published';
      }
      await db.exec('COMMIT');
      if (action === 'finish') invalidate();
      return res.json({ ok: true, id, progress, state: job.state, protocol: 4 });
    } catch (e) {
      await db?.exec('ROLLBACK').catch(() => {});
      if (e instanceof Invalid) return res.status(409).json({ error: e.message });
      console.error('[publicação anual]', e);
      return res.status(500).json({ error: 'Falha ao gravar a carga anual.' });
    } finally {
      await db?.close().catch(() => {});
    }
  });
  return router;
}
