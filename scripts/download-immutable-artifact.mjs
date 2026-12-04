import {setTimeout as delay} from 'node:timers/promises';

const RETRY_STATUS=new Set([502,503,504]);
const RETRY_DELAYS_MS=[500,1500];

export async function downloadImmutableArtifact({url,token,request=fetch,sleep=delay}){
 const signal=AbortSignal.timeout(90_000);
 const options={
  headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token},
  redirect:'follow',signal,
 };
 for(let attempt=0; ;attempt++){
  signal.throwIfAborted();
  const response=await request(url,options);
  if(response.ok)return Buffer.from(await response.arrayBuffer());
  // A retry always restarts the same read-only artifact request (including redirects).
  // Discard the error response without waiting on its body.
  if(response.body)void response.body.cancel().catch(()=>{});
  if(!RETRY_STATUS.has(response.status)||attempt===RETRY_DELAYS_MS.length){
   throw Error('Verified private artifact download failed (HTTP '+response.status+')');
  }
  await sleep(RETRY_DELAYS_MS[attempt],undefined,{signal});
 }
}
