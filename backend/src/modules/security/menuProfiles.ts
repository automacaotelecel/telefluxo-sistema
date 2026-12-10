// Presets de cadastro, sem nova coluna, migração ou token.
export const ANALYST_DEPARTMENT='PERFIL_ANALISTA_SAMSUNG';
export const PRESIDENT_DEPARTMENT='PERFIL_PRESIDENCIA';
export function isSamsungAnalyst(user:{department?:unknown}|null|undefined):boolean{
  return String(user?.department??'').trim().toUpperCase()===ANALYST_DEPARTMENT;
}
export function resolveMenuProfile(input:{role?:unknown;department?:unknown;operation?:unknown;isAdmin?:unknown;allowedStores?:unknown}){
  const department=String(input.department??'').trim().toUpperCase();
  if(department===ANALYST_DEPARTMENT)return {role:'ADM',department:ANALYST_DEPARTMENT,operation:'Samsung',isAdmin:false,allowedStores:[]};
  if(department===PRESIDENT_DEPARTMENT)return {role:'CEO',department:PRESIDENT_DEPARTMENT,operation:'Geral',isAdmin:true,allowedStores:[]};
  return {role:input.role,department:input.department,operation:input.operation,isAdmin:input.isAdmin,allowedStores:input.allowedStores};
}
