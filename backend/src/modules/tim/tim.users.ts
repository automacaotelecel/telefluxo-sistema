/** Contas e sessões TIM isoladas: nenhuma consulta ou alteração na tabela User (Samsung). */
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import type { Scope } from './tim.core';
import { storeKey } from './tim.core';

const deriveKey=(password:string,salt:string)=>new Promise<Buffer>((resolve,reject)=>{
  crypto.scrypt(password,salt,64,{N:16384,r:8,p:1,maxmem:64*1024*1024},(error,key)=>{
    if(error)reject(error);else resolve(key);
  });
});
const now = () => new Date().toISOString();
const roleManager = 'GERENTE_TIM';
const roleCoordinator = 'COORDENADOR_TIM';
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const tokenFrom = (req:Request) => String(req.header('authorization') || '').replace(/^Bearer\s+/i, '').trim();
const equal = (a:string,b:string) => {
  const x=Buffer.from(a),y=Buffer.from(b);
  return x.length===y.length && crypto.timingSafeEqual(x,y);
};

export const TIM_USERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS tim_users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('GERENTE_TIM','COORDENADOR_TIM')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  manager_id TEXT,
  auth_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tim_user_stores (
  user_id TEXT NOT NULL,
  store TEXT NOT NULL,
  PRIMARY KEY (user_id, store),
  FOREIGN KEY (user_id) REFERENCES tim_users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS tim_store_accounts (
 user_id TEXT PRIMARY KEY REFERENCES tim_users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_tim_users_manager ON tim_users(manager_id);
`;

type TimUser = {id:string;name:string;email:string;password_hash:string;role:string;active:number;manager_id:string|null;auth_version:number;created_at:string;updated_at:string};
type Db = {get<T=any>(sql:string,...params:any[]):Promise<T|undefined>;all<T=any[]>(sql:string,...params:any[]):Promise<T>;run(sql:string,...params:any[]):Promise<any>;exec(sql:string):Promise<void>};
export type TimIdentity = {id:string;name:string;email:string;role:string;operation:'TIM';isAdmin:boolean;allowedStores:string[];authSource:'TIM_LOCAL';active:boolean};
type Authenticated = {identity:TimIdentity;scope:Scope;version:number};
const emailRegex=/^[^\s@]{1,100}@[^\s@]{1,150}\.[^\s@]{2,}$/;
const normalizeEmail=(v:unknown)=>String(v||'').trim().toLowerCase();
const strongPassword=(v:unknown)=>typeof v==='string' && v.length>=12 && v.length<=128 && Buffer.byteLength(v,'utf8')<=256;
const usableName=(v:unknown)=>typeof v==='string'&&v.trim().length>=3&&v.trim().length<=120;
const secret=()=>String(process.env.TIM_AUTH_SECRET||'');
const signingKey=()=>secret().length>=32 ? secret() : null;
const passwordHash=async(p:string)=>{
  const salt=crypto.randomBytes(16).toString('hex');
  const key=await deriveKey(p,salt);
  return `scrypt$${salt}$${key.toString('hex')}`;
};
const passwordMatches=async(p:string,stored:string)=>{
  const [method,salt='',digest='']=stored.split('$');
  if(method!=='scrypt'||!/^[a-f0-9]{32}$/.test(salt||'')||!/^[a-f0-9]{128}$/.test(digest||''))return false;
  const value=await deriveKey(p,salt);
  return crypto.timingSafeEqual(value,Buffer.from(digest,'hex'));
};
const sign=(id:string,version:number)=>{
  const key=signingKey();if(!key)throw new Error('TIM_AUTH_SECRET não configurado (mínimo 32 caracteres).');
  const payload=Buffer.from(JSON.stringify({uid:id,ver:version,exp:Math.floor(Date.now()/1000)+8*3600,typ:'tim'})).toString('base64url');
  const head=`tim1.${payload}`;
  return `${head}.${crypto.createHmac('sha256',key).update(head).digest('base64url')}`;
};
const verifySignature=(token:string):{uid:string;ver:number}|null=>{
  const key=signingKey();if(!key||token.length>4096)return null;
  const parts=token.split('.');if(parts.length!==3||parts[0]!=='tim1'||!parts[1]||!parts[2])return null;
  const head=`${parts[0]}.${parts[1]}`;
  const mac=crypto.createHmac('sha256',key).update(head).digest('base64url');
  if(!equal(mac,parts[2]))return null;
  try {
    const obj=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));
    if(obj.typ!=='tim'||typeof obj.uid!=='string'||obj.uid.length>100||!Number.isSafeInteger(obj.ver)||!Number.isSafeInteger(obj.exp)||obj.exp<=Math.floor(Date.now()/1000))return null;
    return {uid:obj.uid,ver:obj.ver};
  }catch{return null;}
};
const publicIdentity=async(db:Db,u:TimUser):Promise<TimIdentity>=>{
  const rows=await db.all<{store:string}[]>('SELECT store FROM tim_user_stores WHERE user_id=? ORDER BY store',u.id);
  const storeAccount=u.role===roleCoordinator && await db.get('SELECT 1 FROM tim_store_accounts WHERE user_id=?',u.id);
  return {id:u.id,name:u.name,email:u.email,role:storeAccount?'LOJA_TIM':u.role,operation:'TIM',isAdmin:u.role===roleManager,allowedStores:rows.map(r=>r.store),authSource:'TIM_LOCAL',active:u.active===1};
};
const publicUser=async(db:Db,u:TimUser)=>({...await publicIdentity(db,u),managerId:u.manager_id,createdAt:u.created_at,updatedAt:u.updated_at});
const tryIdentity=async(db:Db,token:string):Promise<Authenticated|null>=>{
  const value=verifySignature(token);if(!value)return null;
  const u=await db.get<TimUser>('SELECT * FROM tim_users WHERE id=?',value.uid);
  if(!u||u.active!==1||u.auth_version!==value.ver)return null;
  const identity=await publicIdentity(db,u);
  const scope:Scope=u.role===roleManager?{network:true,stores:[]}:{network:false,stores:identity.allowedStores};
  if(identity.role==='LOJA_TIM'&&scope.stores.length!==1)return null;
  return {identity,scope,version:u.auth_version};
};
const failures=new Map<string,{count:number;until:number}>();
const blocked=(key:string)=>{const record=failures.get(key);if(!record)return false;if(record.until<Date.now()){failures.delete(key);return false;}return record.count>=8;};
const failed=(key:string)=>{const record=failures.get(key);failures.set(key,{count:(record&&record.until>Date.now()?record.count:0)+1,until:Date.now()+15*60*1000});if(failures.size>5000){for(const [k,r] of failures){if(r.until<Date.now())failures.delete(k);}if(failures.size>5000)failures.clear();}};

export function timUsersModule(connect:()=>Promise<Db>){
  const router=Router();
  // Inicialização única do primeiro gerente: exige token do sincronizador, e só enquanto não existir nenhuma conta.
  router.post('/bootstrap',async(req,res)=>{
    const syncKey=String(process.env.TIM_SYNC_TOKEN||'');
    if(syncKey.length<32||!equal(syncKey,tokenFrom(req)))return res.status(401).json({error:'Autorização de implantação inválida.'});
    if(!usableName(req.body?.name)||!emailRegex.test(normalizeEmail(req.body?.email))||!strongPassword(req.body?.password))return res.status(400).json({error:'Informe nome, email válido e senha de 12 a 128 caracteres.'});
    let db:Db|undefined,transaction=false;
    try{
      db=await connect();await db.exec('BEGIN IMMEDIATE');transaction=true;
      const existing=await db.get<{n:number}>('SELECT COUNT(*) AS n FROM tim_users');
      if(existing?.n){await db.exec('ROLLBACK');transaction=false;return res.status(409).json({error:'Gerente TIM já cadastrado. Utilize o login próprio da TIM.'});}
      const id=crypto.randomUUID(),date=now();const hash=await passwordHash(req.body.password);
      await db.run('INSERT INTO tim_users(id,name,email,password_hash,role,active,manager_id,auth_version,created_at,updated_at) VALUES(?,?,?,?,?,1,NULL,1,?,?)',id,req.body.name.trim(),normalizeEmail(req.body.email),hash,roleManager,date,date);
      await db.exec('COMMIT');transaction=false;
      return res.status(201).json({ok:true,message:'Gerente principal TIM criado.',id});
    }catch(e){console.error('[TIM users] bootstrap',errorText(e));return res.status(500).json({error:'Falha ao cadastrar gerente TIM.'});}
    finally{if(transaction&&db)await db.exec('ROLLBACK').catch(()=>{});if(db)await (db as any).close().catch(()=>{});}
  });

  router.post('/login',async(req,res)=>{
    if(!signingKey())return res.status(503).json({error:'TIM_AUTH_SECRET não configurado no Render.'});
    const email=normalizeEmail(req.body?.email),password=req.body?.password;
    const ip=String(req.ip||'unknown');const globalKey=`ip:${ip}`,accountKey=`acct:${ip}:${email}`;
    if(blocked(globalKey)||blocked(accountKey))return res.status(429).json({error:'Muitas tentativas de login. Tente novamente mais tarde.'});
    if(!emailRegex.test(email)||typeof password!=='string'||password.length>256){failed(globalKey);return res.status(401).json({error:'Email ou senha inválidos.'});}
    let db:Db|undefined;
    try{
      db=await connect();const u=await db.get<TimUser>('SELECT * FROM tim_users WHERE email=?',email);
      if(!u||u.active!==1||!(await passwordMatches(password,u.password_hash))){failed(accountKey);failed(globalKey);return res.status(401).json({error:'Email ou senha inválidos.'});}
      failures.delete(accountKey);failures.delete(globalKey);
      return res.json({token:sign(u.id,u.auth_version),user:await publicIdentity(db,u)});
    }catch(e){console.error('[TIM users] login',errorText(e));return res.status(500).json({error:'Falha no login TIM.'});}
    finally{if(db)await (db as any).close().catch(()=>{});}
  });

  async function auth(req:Request,res:Response,next:NextFunction){
    let db:Db|undefined;
    try{db=await connect();const resolved=await tryIdentity(db,tokenFrom(req));if(!resolved)return res.status(401).json({error:'Sessão TIM inválida. Faça login novamente.'});res.locals.timUser=resolved;res.setHeader('Cache-Control','no-store');next();}
    catch(e){console.error('[TIM users] auth',errorText(e));return res.status(500).json({error:'Falha na autenticação TIM.'});}
    finally{if(db)await (db as any).close().catch(()=>{});}
  }
  router.use(auth);
  router.get('/me',(req,res)=>res.json({user:(res.locals.timUser as Authenticated).identity}));
  router.post('/change-password',async(req,res)=>{
    const user=(res.locals.timUser as Authenticated).identity;
    if(typeof req.body?.currentPassword!=='string'||!strongPassword(req.body?.newPassword))return res.status(400).json({error:'Senha nova deve ter entre 12 e 128 caracteres.'});
    let db:Db|undefined;
    try{db=await connect();const record=await db.get<TimUser>('SELECT * FROM tim_users WHERE id=?',user.id);
      if(!record||!(await passwordMatches(req.body.currentPassword,record.password_hash)))return res.status(403).json({error:'Senha atual incorreta.'});
      await db.run('UPDATE tim_users SET password_hash=?,auth_version=auth_version+1,updated_at=? WHERE id=?',await passwordHash(req.body.newPassword),now(),user.id);
      return res.json({ok:true,message:'Senha atualizada. Faça login novamente.'});
    }catch(e){console.error('[TIM users] password',errorText(e));return res.status(500).json({error:'Erro ao alterar senha.'});}
    finally{if(db)await (db as any).close().catch(()=>{});}
  });
  router.use((req,res,next)=>{if((res.locals.timUser as Authenticated).identity.role!==roleManager)return res.status(403).json({error:'Apenas o gerente TIM administra os coordenadores.'});next();});
  router.get('/stores',async(_req,res)=>{
    let db:Db|undefined;try{db=await connect();const rows=await db.all<{store:string}[]>(`SELECT DISTINCT store FROM (
    SELECT store FROM tim_sales UNION SELECT store FROM tim_services UNION SELECT store FROM tim_stock UNION SELECT store FROM tim_annual_summary
    ) WHERE store LIKE 'TIM %' ORDER BY store`);return res.json({stores:rows.map(r=>r.store)});}
    catch(e){console.error('[TIM users] stores',errorText(e));return res.status(500).json({error:'Falha ao listar lojas TIM.'});}
    finally{if(db)await (db as any).close().catch(()=>{});}
  });
  router.get('/users',async(_req,res)=>{
    let db:Db|undefined;try{db=await connect();const rows=await db.all<TimUser[]>('SELECT * FROM tim_users ORDER BY CASE role WHEN ? THEN 0 ELSE 1 END, name',roleManager);return res.json({users:await Promise.all(rows.map(u=>publicUser(db!,u)))});}
    catch(e){console.error('[TIM users] list',errorText(e));return res.status(500).json({error:'Falha ao listar usuários TIM.'});}
    finally{if(db)await (db as any).close().catch(()=>{});}
  });
  const storesAllowed=async(db:Db,input:unknown)=>{
    if(!Array.isArray(input)||input.length<1||input.length>100||!input.every(s=>typeof s==='string'))throw new Error('Selecione ao menos uma filial TIM.');
    const stores=[...new Set((input as string[]).map(s=>storeKey(s)))];
    const known=await db.all<{store:string}[]>(`SELECT DISTINCT store FROM (
      SELECT store FROM tim_sales UNION SELECT store FROM tim_services UNION SELECT store FROM tim_stock UNION SELECT store FROM tim_annual_summary
    ) WHERE store LIKE 'TIM %'`);
    const allowed=new Set(known.map(r=>r.store));
    if(stores.some(s=>!allowed.has(s)))throw new Error('Uma ou mais filiais não existem na base TIM.');
    return stores;
  };
  const validateProfile=(role:unknown,stores:string[])=>{
    if(role!==roleCoordinator&&role!=='LOJA_TIM')throw new Error('Perfil de filial inválido.');
    if(role==='LOJA_TIM'&&stores.length!==1)throw new Error('O acesso de loja exige exatamente uma filial.');
  };
  router.post('/users',async(req,res)=>{
    if(!usableName(req.body?.name)||!emailRegex.test(normalizeEmail(req.body?.email))||!strongPassword(req.body?.password))return res.status(400).json({error:'Nome, email válido e senha de 12 a 128 caracteres são obrigatórios.'});
    const manager=(res.locals.timUser as Authenticated).identity;
    let db:Db|undefined,transaction=false;
    try{
      db=await connect();const stores=await storesAllowed(db,req.body?.stores),hash=await passwordHash(req.body.password),date=now(),id=crypto.randomUUID();
      await db.exec('BEGIN IMMEDIATE');transaction=true;
      const role=req.body.role??roleCoordinator;
      validateProfile(role,stores);
      await db.run('INSERT INTO tim_users(id,name,email,password_hash,role,active,manager_id,auth_version,created_at,updated_at) VALUES(?,?,?,?,?,1,?,1,?,?)',id,req.body.name.trim(),normalizeEmail(req.body.email),hash,roleCoordinator,manager.id,date,date);
      if(role==='LOJA_TIM')await db.run('INSERT INTO tim_store_accounts(user_id) VALUES(?)',id);
      for(const s of stores)await db.run('INSERT INTO tim_user_stores(user_id,store) VALUES(?,?)',id,s);
      await db.exec('COMMIT');transaction=false;return res.status(201).json({ok:true,id});
    }catch(e){if(/UNIQUE constraint/i.test(errorText(e)))return res.status(409).json({error:'Já existe um usuário TIM com esse email.'});if(/filial|filiais/i.test(errorText(e)))return res.status(400).json({error:errorText(e)});console.error('[TIM users] create',errorText(e));return res.status(500).json({error:'Falha ao cadastrar coordenador.'});}
    finally{if(transaction&&db)await db.exec('ROLLBACK').catch(()=>{});if(db)await (db as any).close().catch(()=>{});}
  });
  router.put('/users/:id',async(req,res)=>{
    if(!usableName(req.body?.name)||!emailRegex.test(normalizeEmail(req.body?.email))||(req.body?.password&&!strongPassword(req.body.password)))return res.status(400).json({error:'Nome, email ou nova senha inválidos.'});
    let db:Db|undefined,transaction=false;
    try{
      db=await connect();const old=await db.get<TimUser>('SELECT * FROM tim_users WHERE id=?',req.params.id);
      if(!old||old.role!==roleCoordinator)return res.status(404).json({error:'Coordenador TIM não encontrado.'});
      const stores=await storesAllowed(db,req.body?.stores),hash=req.body?.password?await passwordHash(req.body.password):null;
      await db.exec('BEGIN IMMEDIATE');transaction=true;
      const role=(await publicIdentity(db,old)).role;
      if(req.body.role!=null&&req.body.role!==role)throw new Error('Perfil de filial fixo. Cadastre uma nova conta para trocar o perfil.');
      validateProfile(role,stores);
      await db.run(`UPDATE tim_users SET name=?,email=?,password_hash=COALESCE(?,password_hash),auth_version=auth_version+1,updated_at=? WHERE id=?`,req.body.name.trim(),normalizeEmail(req.body.email),hash,now(),old.id);
      await db.run('DELETE FROM tim_user_stores WHERE user_id=?',old.id);
      for(const s of stores)await db.run('INSERT INTO tim_user_stores(user_id,store) VALUES(?,?)',old.id,s);
      await db.exec('COMMIT');transaction=false;return res.json({ok:true});
    }catch(e){if(/UNIQUE constraint/i.test(errorText(e)))return res.status(409).json({error:'Email já cadastrado na TIM.'});if(/filial|filiais/i.test(errorText(e)))return res.status(400).json({error:errorText(e)});console.error('[TIM users] update',errorText(e));return res.status(500).json({error:'Falha ao atualizar coordenador.'});}
    finally{if(transaction&&db)await db.exec('ROLLBACK').catch(()=>{});if(db)await (db as any).close().catch(()=>{});}
  });
  router.patch('/users/:id/status',async(req,res)=>{
    if(typeof req.body?.active!=='boolean')return res.status(400).json({error:'Informe active=true ou false.'});
    let db:Db|undefined;
    try{db=await connect();const result=await db.run(`UPDATE tim_users SET active=?,auth_version=auth_version+1,updated_at=? WHERE id=? AND role=?`,req.body.active?1:0,now(),req.params.id,roleCoordinator);
      if(!result?.changes)return res.status(404).json({error:'Coordenador TIM não encontrado.'});return res.json({ok:true});}
    catch(e){console.error('[TIM users] status',errorText(e));return res.status(500).json({error:'Falha ao alterar status.'});}
    finally{if(db)await (db as any).close().catch(()=>{});}
  });
  return {router, verifyTimUser:async(token:string)=>{
    let db:Db|undefined;
    try{db=await connect();return await tryIdentity(db,token);}finally{if(db)await (db as any).close().catch(()=>{});}
  }};
}
