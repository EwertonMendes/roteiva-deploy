import assert from 'node:assert/strict';

const REPOS=Object.freeze({controller:'EwertonMendes/roteiva-deploy',source:'EwertonMendes/roteiva-web'});
const REF='/git/ref/heads/master';
const routeCode=path=>path===REF?'ref':path.startsWith('/actions/')?'actions':path.startsWith('/contents/')?'contents':'identity';
class ObservationReadError extends Error{
 constructor(area,route,status){super(area+'-'+route+' '+status);this.name='ObservationReadError';}
}
export function safeObservationError(error,stage){
 return error instanceof ObservationReadError?error.message:'stage '+stage;
}
export function gitRead(area,token,request=fetch){
 assert.ok(Object.hasOwn(REPOS,area)&&token);
 return async path=>{
  const route=routeCode(path);
  let r;
  try{
   r=await request('https://api.github.com/repos/'+REPOS[area]+path,{redirect:'error',cache:'no-store',
    signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','Cache-Control':'no-cache'}});
  }catch{throw new ObservationReadError(area,route,'transport');}
  assert.ok(Number.isInteger(r.status)&&r.status>=100&&r.status<=599);
  if(!r.ok)throw new ObservationReadError(area,route,'HTTP '+r.status);
  try{return await r.json();}catch{throw new ObservationReadError(area,route,'parse');}
 };
}
export async function exactMasterRef(api,expected,area){
 assert.ok(Object.hasOwn(REPOS,area)&&/^[0-9a-f]{40}$/.test(expected));
 const row=await api(REF);
 if(row.ref!=='refs/heads/master'||row.object?.type!=='commit'||row.object?.sha!==expected)
  throw new ObservationReadError(area,'ref','identity-mismatch');
}
