import {readMetasToken,verifyMetasToken} from '../metas/metas.session';
/**
 * Motorola — faturamento 100% manual na base PRINCIPAL do TeleFluxo.
 *
 * Montagem:
 *   app.use('/api/motorola', createMotorolaRoutes({ prisma }));
 *
 * Armazena só um valor por DIA, MÊS e ANO. Sem SQLite separado,
 * sem tabela de auditoria, sem integração externa e sem migrar/resetar bancos.
 * Os valores são manuais; nenhuma configuração de editor nem token adicional é exigido.
 * O menu administrativo do TeleFluxo determina quem acessa a tela de edição.
 */
import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';

type Params = { prisma:PrismaClient };
type PeriodType = 'daily'|'monthly'|'annual';
type ManualRow = {
  period_type:string; period_key:string; amount_cents:bigint|number;
  as_of:string; updated_at:string;
};
const brazilToday=()=>{
  const parts=new Intl.DateTimeFormat('en-US',{
    timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',
  }).formatToParts(new Date());
  const p=(key:string)=>parts.find(v=>v.type===key)?.value||'';
  return `${p('year')}-${p('month')}-${p('day')}`;
};
const isDate=(day:string):boolean=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
  const value=new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(value.getTime())&&value.toISOString().slice(0,10)===day;
};
const dayCount=(a:string,b:string)=>Math.round(
  (Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/86400000,
)+1;
const cents=(raw:unknown):number|null=>{
  if(typeof raw!=='number'||!Number.isFinite(raw)||raw<0||raw>100_000_000_000)return null;
  const result=Math.round(raw*100);
  return Number.isSafeInteger(result)&&Math.abs(result/100-raw)<0.00001?result:null;
};
const value=(raw:bigint|number|null|undefined)=>raw==null?null:Number(raw)/100;
const MAX_DAYS=366;
const createSql=`CREATE TABLE IF NOT EXISTS motorola_manual_revenue(
  period_type TEXT NOT NULL CHECK(period_type IN ('daily','monthly','annual')),
  period_key TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents>=0),
  as_of TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(period_type,period_key)
)`;

export function createMotorolaRoutes({prisma}:Params){
  const router=Router();
  let initial:Promise<void>|null=null;
  const ensure=()=>{
    if(!initial)initial=prisma.$executeRawUnsafe(createSql).then(()=>undefined)
      .catch(e=>{initial=null;throw e;});
    return initial;
  };
  const getRow=async(type:PeriodType,key:string)=>{
    const rows=await prisma.$queryRawUnsafe<ManualRow[]>(
      `SELECT period_type,period_key,amount_cents,as_of,updated_at
       FROM motorola_manual_revenue WHERE period_type=? AND period_key=? LIMIT 1`,
      type,key,
    );
    return rows[0]||null;
  };
  // Compatibilidade com versões anteriores da interface.
  // Não exige MOTOROLA_EDITOR_USER_ID, token ou autorização extra.
  router.get('/access',(_req,res)=>res.json({
    canRead:true,
    canEdit:true,
    editorConfigured:true,
  }));
  // Retorna o último valor manual de cada competência. Não soma snapshots.
  // Duas séries de fechamentos em uma consulta, sem somar os snapshots diários.
  router.get('/months',async(req,res)=>{
    const year=String(req.query.year||'');
    if(!/^20\d{2}$/.test(year))return res.status(400).json({error:'Ano inválido.'});
    try{
      await ensure();
      const rows=await prisma.$queryRawUnsafe<ManualRow[]>(
        "SELECT * FROM motorola_manual_revenue WHERE period_type='monthly' AND period_key BETWEEN ? AND ? ORDER BY period_key",
        (Number(year)-1)+'-01',year+'-12');
      res.setHeader('Cache-Control','no-store');
      return res.json({rows:rows.map(r=>({month:r.period_key,amount:value(r.amount_cents),asOf:r.as_of}))});
    }catch{return res.status(500).json({error:'Falha ao consultar fechamentos.'});}
  });
  router.post('/months',async(req,res)=>{
    try{
      const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
      const id=readMetasToken(token);
      const user=id?await prisma.user.findUnique({where:{id}}):null;
      if(!user||verifyMetasToken(token,user.password)!==id||user.email.trim().toLowerCase()!=='admin@telefluxo.com'||
        !['','ACTIVE','ATIVO','ATIVA'].includes(String(user.status||'').trim().toUpperCase()))
        return res.status(403).json({error:'Entre com o perfil administrador da Motorola.'});
      const today=brazilToday(), year=String(req.body?.year||''), rows=req.body?.rows;
      if(!/^20[2-9]\d$/.test(year)||!Array.isArray(rows)||!rows.length||rows.length>12)
        return res.status(400).json({error:'Informe os meses do ano selecionado.'});
      const changes=new Map<string,{amount:number;day:string}>();
      for(const row of rows){
        const month=String(row?.month||''),amount=cents(row?.amount);
        if(amount===null||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month.slice(0,4)!==year||month>today.slice(0,7)||changes.has(month))
          return res.status(400).json({error:'Confira os meses e os valores preenchidos.'});
        const end=new Date(Date.UTC(+year,Number(month.slice(-2)),0)).toISOString().slice(0,10);
        changes.set(month,{amount,day:end>today?today:end});
      }
      await ensure();
      const stamp=new Date().toISOString();
      await prisma.$transaction(async tx=>{
        for(const [month,{amount,day}] of changes)
          await tx.$executeRawUnsafe(`INSERT INTO motorola_manual_revenue(period_type,period_key,amount_cents,as_of,updated_at)
            VALUES('monthly',?,?,?,?) ON CONFLICT(period_type,period_key) DO UPDATE SET
            amount_cents=excluded.amount_cents,as_of=excluded.as_of,updated_at=excluded.updated_at`,month,amount,day,stamp);
      });
      return res.json({saved:changes.size});
    }catch{return res.status(500).json({error:'Não foi possível salvar os fechamentos.'});}
  });
  router.get('/values',async(req,res)=>{
    const day=String(req.query.day||brazilToday());
    if(!isDate(day)||day>'2099-12-31')return res.status(400).json({error:'Data inválida.'});
    try{
      await ensure();
      const [daily,monthly,annual]=await Promise.all([
        getRow('daily',day),getRow('monthly',day.slice(0,7)),getRow('annual',day.slice(0,4)),
      ]);
      res.setHeader('Cache-Control','no-store');
      return res.json({
        day,month:day.slice(0,7),year:day.slice(0,4),
        dailyRevenue:value(daily?.amount_cents),
        monthlyRevenue:value(monthly?.amount_cents),
        annualRevenue:value(annual?.amount_cents),
        dailyAsOf:daily?.as_of||null,monthlyAsOf:monthly?.as_of||null,annualAsOf:annual?.as_of||null,
        updatedAt:annual?.updated_at||monthly?.updated_at||daily?.updated_at||null,
      });
    }catch(e){console.error('[Motorola] values',e);
      return res.status(500).json({error:'Falha ao consultar valores Motorola.'});}
  });
  // Lista lançamentos DIÁRIOS do mês, não é histórico de alterações.
  router.get('/records',async(req,res)=>{
    const month=String(req.query.month||brazilToday().slice(0,7));
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      return res.status(400).json({error:'Mês inválido.'});
    try{
      await ensure();
      const rows=await prisma.$queryRawUnsafe<ManualRow[]>(
        `SELECT period_type,period_key,amount_cents,as_of,updated_at
         FROM motorola_manual_revenue
         WHERE period_type='daily' AND substr(period_key,1,7)=?
         ORDER BY period_key DESC LIMIT 31`,month,
      );
      res.setHeader('Cache-Control','no-store');
      return res.json({month,rows:rows.map(row=>({
        day:row.period_key,dailyRevenue:value(row.amount_cents),updatedAt:row.updated_at,
      }))});
    }catch(e){console.error('[Motorola] records',e);
      return res.status(500).json({error:'Falha ao consultar lançamentos do mês.'});}
  });
  // Retorna o indicador apropriado ao intervalo, somente se ele é aplicável.
  router.get('/summary',async(req,res)=>{
    const from=String(req.query.startDate||''),to=String(req.query.endDate||'');
    if(!isDate(from)||!isDate(to)||from>to||dayCount(from,to)>MAX_DAYS)
      return res.status(400).json({error:'Período inválido (máximo de 366 dias).'});
    try{
      await ensure();
      const isSingle=from===to;
      const isMonth=from.slice(0,7)===to.slice(0,7)&&from.endsWith('-01');
      const isYear=from.endsWith('-01-01')&&
        (to.endsWith('-12-31')||to.slice(0,4)===from.slice(0,4)&&to===brazilToday());
      let source:ManualRow|null=null;
      let method:'daily'|'monthly'|'annual'|'unavailable'='unavailable';
      if(isSingle){source=await getRow('daily',from);method=source?'daily':'unavailable';}
      else if(isMonth){source=await getRow('monthly',from.slice(0,7));method=source?'monthly':'unavailable';}
      else if(isYear){source=await getRow('annual',from.slice(0,4));method=source?'annual':'unavailable';}
      // A faixa não corresponde a um snapshot? Soma diários SOMENTE se
      // TODOS os dias do intervalo foram cadastrados, evitando dados fictícios.
      let computed:number|null=null,recorded=0,asOf:string|null=source?.as_of||null,updatedAt:string|null=source?.updated_at||null;
      if(method==='unavailable'&&!isSingle){
        const rows=await prisma.$queryRawUnsafe<ManualRow[]>(
          `SELECT period_type,period_key,amount_cents,as_of,updated_at
           FROM motorola_manual_revenue
           WHERE period_type='daily' AND period_key BETWEEN ? AND ? ORDER BY period_key`,
          from,to,
        );
        recorded=rows.length;
        if(recorded===dayCount(from,to)){
          computed=rows.reduce((a,r)=>a+Number(r.amount_cents),0)/100;
          method='daily';asOf=to;updatedAt=rows[rows.length-1]?.updated_at||null;
        }
      }
      // Não mostrar um acumulado registrado DEPOIS do período consultado.
      // Mesmo que a tabela contenha um valor, ele não é válido para dias anteriores.
      if(source&&source.as_of>to){
        source=null;method='unavailable';asOf=null;updatedAt=null;
      }
      const referenceOk=Boolean(source)&&(source!.as_of===to||isSingle);
      const complete=method==='daily'?computed!==null||Boolean(source):referenceOk;
      const amount=source?value(source.amount_cents):computed;
      return res.json({
        operation:'MOTOROLA',startDate:from,endDate:to,
        revenue:amount,method,complete,asOf,
        expectedDays:dayCount(from,to),recordedDays:recorded,updatedAt,
        stores:[],
        warnings:!complete?[amount===null?
          'Motorola: sem lançamento manual completo para o período.':
          `Motorola: último acumulado manual até ${asOf}; atualizado parcialmente.`]:[],
      });
    }catch(e){console.error('[Motorola] summary',e);
      return res.status(500).json({error:'Falha ao consultar resumo Motorola.'});}
  });
  router.post('/records',async(req,res)=>{
    const day=String(req.body?.day||'');
    const today=brazilToday();
    if(!isDate(day)||day<'2020-01-01'||day>today)
      return res.status(400).json({error:'Selecione uma data de referência válida, até hoje.'});
    const payload:Array<[PeriodType,string,number]>=[];
    for(const [key,type,periodKey] of [
      ['dailyRevenue','daily',day],
      ['monthlyRevenue','monthly',day.slice(0,7)],
      ['annualRevenue','annual',day.slice(0,4)],
    ] as const){
      const raw=req.body?.[key];
      if(raw==null)continue;
      const money=cents(raw);
      if(money===null)return res.status(400).json({error:`Valor inválido para ${key}. Informe reais com até duas casas decimais.`});
      payload.push([type,periodKey,money]);
    }
    if(!payload.length)return res.status(400).json({error:'Preencha ao menos um dos três faturamentos.'});
    try{
      await ensure();
      const now=new Date().toISOString();
      // A gravação dos campos preenchidos é atômica. Os demais não mudam.
      await prisma.$transaction(async tx=>{
        for(const [type,periodKey,amount] of payload){
          await tx.$executeRawUnsafe(
            `INSERT INTO motorola_manual_revenue(period_type,period_key,amount_cents,as_of,updated_at)
             VALUES(?,?,?,?,?)
             ON CONFLICT(period_type,period_key) DO UPDATE SET
             amount_cents=excluded.amount_cents,as_of=excluded.as_of,updated_at=excluded.updated_at`,
            type,periodKey,amount,day,now,
          );
        }
      });
      res.setHeader('Cache-Control','no-store');
      return res.json({ok:true,day,saved:payload.map(x=>x[0]),updatedAt:now});
    }catch(e){
      console.error('[Motorola] manual upsert',e);
      return res.status(500).json({error:'Falha ao salvar Motorola. Nenhum valor anterior foi substituído.'});
    }
  });
  return router;
}
