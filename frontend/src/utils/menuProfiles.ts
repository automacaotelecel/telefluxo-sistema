// Perfis de navegação gravados no departamento existente; sem migração.
export const ANALYST_DEPARTMENT='PERFIL_ANALISTA_SAMSUNG';
export const PRESIDENT_DEPARTMENT='PERFIL_PRESIDENCIA';
export type MenuProfile='DEFAULT'|'ANALYST_SAMSUNG'|'PRESIDENT';
const normal=(v:unknown)=>String(v??'').trim().toUpperCase();
export function getMenuProfile(user:{department?:unknown}|null|undefined):MenuProfile{
  const department=normal(user?.department);
  return department===ANALYST_DEPARTMENT?'ANALYST_SAMSUNG':department===PRESIDENT_DEPARTMENT?'PRESIDENT':'DEFAULT';
}
export const isSamsungAnalyst=(u:{department?:unknown}|null|undefined)=>getMenuProfile(u)==='ANALYST_SAMSUNG';
export const menuProfileLabel=(u:{department?:unknown;role?:unknown}|null|undefined)=>getMenuProfile(u)==='ANALYST_SAMSUNG'?'Analista Samsung':getMenuProfile(u)==='PRESIDENT'?'Presidente':String(u?.role||'');
export function applyMenuProfile<T extends {role:string;department:string;operation:string;isAdmin:boolean;allowedStores:string[]}>(form:T,profile:MenuProfile):T{
  if(profile==='ANALYST_SAMSUNG')return {...form,role:'ADM',department:ANALYST_DEPARTMENT,operation:'Samsung',isAdmin:false,allowedStores:[]};
  if(profile==='PRESIDENT')return {...form,role:'CEO',department:PRESIDENT_DEPARTMENT,operation:'Geral',isAdmin:true,allowedStores:[]};
  // Ao sair explicitamente de um perfil, não herdar privilégio de CEO.
  return getMenuProfile(form)==='DEFAULT'?form:{...form,role:'LOJA',department:'',operation:'Geral',isAdmin:false,allowedStores:[]};
}
const ANALYST_BLOCKED=new Set(['tim','rh','team','painel_metas','manager_dash','completed','detail','all','mine','contract_analyzer','online_prices']);
export function canNavigateMenuProfile(user:{department?:unknown}|null|undefined,view:string):boolean{
  if(!isSamsungAnalyst(user))return true; // Presidência: só ocultação de menus, sem retirar acesso.
  return !ANALYST_BLOCKED.has(view)&&!view.startsWith('all_')&&!view.startsWith('mine_')&&(!view.startsWith('dept_')||view.toUpperCase()==='DEPT_SAMSUNG');
}
