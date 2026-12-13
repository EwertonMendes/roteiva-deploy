import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

const GH='https://api.github.com/repos/';
const approved={controller:'EwertonMendes/roteiva-deploy',source:'EwertonMendes/roteiva-web'};
const transientStatus=new Set([408,502,503,504]);
const transientCode=new Set(['ECONNRESET','ECONNREFUSED','EPIPE','EAI_AGAIN','ETIMEDOUT',
 'UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT']);
const pauses=[250,750];

export class ScopedProofReadError extends Error {
 constructor(scope,kind,result){
  super('Protected GitHub '+scope+' '+kind+' read failed ('+result+').');
  this.name='ScopedProofReadError';
 }
}
function routeType(path){
 if(path==='')return 'identity';
 if(path==='/git/ref/heads/master')return 'master-ref';
 if(path.startsWith('/actions/variables/'))return 'public-config';
 if(path.startsWith('/actions/workflows/'))return 'workflow';
 if(path.startsWith('/contents/'))return 'workflow-blob';
 if(path.startsWith('/actions/runs/')){
  if(path.includes('/jobs?'))return 'jobs';
  if(path.includes('/artifacts?'))return 'artifacts';
  return 'run';
 }
 if(path.startsWith('/commits/'))return 'commit-review';
 if(path.startsWith('/pulls/'))return 'pull-review';
 throw Error('Unexpected protected read route');
}
const retryable=e=>e?.name==='TimeoutError'||transientCode.has(e?.cause?.code??e?.code);

// Fixed GitHub GET only. No retries for auth, missing evidence, redirects, rate
// limits, non-JSON bodies or failed provenance assertions in the caller.
export function createFreshProdProofReader({scope,token,request=fetch,sleep=wait}){
 assert.ok(Object.hasOwn(approved,scope));
 assert.ok(typeof token==='string'&&token.length>0&&!/\s/.test(token));
 return async path=>{
  assert.match(path,/^(?:\/[a-zA-Z0-9._?=&/-]+)?$/);
  assert.ok(!path.split(/[/?]/).includes('..'));
  const kind=routeType(path);
  for(let i=0;i<=pauses.length;i++){
   let r;
   try{
    r=await request(GH+approved[scope]+path,{method:'GET',redirect:'error',cache:'no-store',
     signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',
      'Cache-Control':'no-cache',Connection:'close','X-GitHub-Api-Version':'2022-11-28'}});
   }catch(error){
    if(i<pauses.length&&retryable(error)){await sleep(pauses[i]);continue;}
    throw new ScopedProofReadError(scope,kind,retryable(error)?'transient transport exhausted':'transport rejected');
   }
   if(!r.ok){
    const status=r.status;
    await r.body?.cancel().catch(()=>{});
    if(i<pauses.length&&transientStatus.has(status)){await sleep(pauses[i]);continue;}
    const result=Number.isInteger(status)&&status>=100&&status<=599?'HTTP '+status:'invalid HTTP status';
    throw new ScopedProofReadError(scope,kind,result);
   }
   try { return await r.json(); }
   catch(error){
    if(i<pauses.length&&retryable(error)){await sleep(pauses[i]);continue;}
    throw new ScopedProofReadError(scope,kind,retryable(error)?'transient response exhausted':'invalid response');
   }
  }
  throw new ScopedProofReadError(scope,kind,'retry limit');
 };
}
