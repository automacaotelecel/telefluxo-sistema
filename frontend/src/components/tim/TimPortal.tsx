/** Entrada TIM independente: não lê, grava ou remove sessões da Samsung. */
import { lazy, Suspense, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { LockKeyhole, LogIn, ShieldCheck } from 'lucide-react';
const TimWorkspace = lazy(() => import('./TimWorkspace'));
import { API } from './timApi';
import './timAccess.css';

type Identity = {id:string;name:string;email:string;role:string;operation:'TIM';isAdmin:boolean;allowedStores:string[];authSource:'TIM_LOCAL';active:boolean};
export const TIM_TOKEN_KEY='tim_portal_token';
const errorMessage=(error:unknown)=>error instanceof Error?error.message:String(error);
async function authRequest<T>(route:string,token:string,body?:unknown):Promise<T>{
  const res=await fetch(`${API}/api/tim/accounts/${route}`,{
    method:body===undefined?'GET':'POST',
    headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},
    body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',
  });
  const data=await res.json().catch(()=>null);
  if(!res.ok)throw new Error(data?.error||`Falha TIM (${res.status})`);
  return data as T;
}

export default function TimPortal(){
  const [user,setUser]=useState<Identity|null>(null);
  const [ready,setReady]=useState(false);
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  const [error,setError]=useState('');
  const [sending,setSending]=useState(false);
  const logout=()=>{sessionStorage.removeItem(TIM_TOKEN_KEY);setUser(null);setPassword('');setError('');};
  useEffect(()=>{
    let active=true;
    const token=sessionStorage.getItem(TIM_TOKEN_KEY)||'';
    if(!token){setReady(true);return;}
    authRequest<{user:Identity}>('me',token)
      .then(r=>{if(active)setUser(r.user);})
      .catch(()=>{sessionStorage.removeItem(TIM_TOKEN_KEY);})
      .finally(()=>{if(active)setReady(true);});
    return()=>{active=false;};
  },[]);
  const login=async(event:FormEvent)=>{
    event.preventDefault();if(sending)return;
    setSending(true);setError('');
    try{
      const result=await authRequest<{token:string;user:Identity}>('login','',{email:email.trim(),password});
      sessionStorage.setItem(TIM_TOKEN_KEY,result.token);
      setUser(result.user);setPassword('');
    }catch(e){setError(errorMessage(e));}finally{setSending(false);}
  };
  if(!ready)return <div className="tim-portal-loading">Validando sessão TIM...</div>;
  if(user)return <Suspense fallback={<div className="tim-portal-loading">Abrindo operação TIM...</div>}><TimWorkspace user={user} onBack={logout} onLogout={logout}/></Suspense>;
  return <div className="tim-portal-page">
    <div className="tim-portal-login">
      <div className="tim-portal-badge"><ShieldCheck size={26}/></div>
      <div className="tim-portal-brand">TELE<span>FLUXO</span></div>
      <div className="tim-portal-kicker">OPERAÇÃO TIM · ACESSO EXCLUSIVO</div>
      <h1>Entrar na TIM</h1>
      <p>Acesso independente dos cadastros e permissões Samsung.</p>
      <form onSubmit={login}>
        <label>Email corporativo <input type="email" autoComplete="username" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="coordenador@empresa.com.br"/></label>
        <label>Senha <input type="password" autoComplete="current-password" required value={password} onChange={e=>setPassword(e.target.value)} placeholder="Sua senha de acesso"/></label>
        {error&&<div className="tim-portal-error" role="alert">{error}</div>}
        <button type="submit" disabled={sending}><LogIn size={17}/>{sending?'Autenticando...':'Entrar no TeleFluxo TIM'}</button>
      </form>
      <div className="tim-portal-note"><LockKeyhole size={14}/> Sessão TIM independente · Acesso por filial controlado no servidor</div>
      <a href="/">Voltar ao portal principal</a>
    </div>
  </div>;
}
