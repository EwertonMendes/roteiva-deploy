import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {verifyBackofficeRelease} from './verify-backoffice-release.mjs';
const root='https://api.github.com/repos/EwertonMendes/roteiva-backoffice';
const cfRoot='https://api.cloudflare.com/client/v4/accounts/71d7d72a003796ba12b6bf23d149916c/workers/scripts/roteiva-backoffice-dev';
export async function selectCandidate(api,verify=verifyBackofficeRelease){
 const master=await api('/branches/master'),sha=master.commit?.sha;
 if(!/^[a-f0-9]{40}$/.test(sha??''))throw Error('Invalid master SHA');
 const runs=await api('/actions/workflows/434837842/runs?branch=master&event=push&head_sha='+sha+'&per_page=10');
 const run=runs.workflow_runs?.find(x=>x.head_sha===sha&&x.head_branch==='master'&&x.event==='push');
 if(!run||run.status!=='completed'||run.conclusion!=='success')return null;
 const {artifacts}=await api('/actions/runs/'+run.id+'/artifacts?per_page=100');
 const matches=artifacts?.filter(a=>a.name==='roteiva-backoffice-dev-'+sha)??[];
 if(matches.length===0||matches.length===1&&matches[0].expired===true)return null;
 return verify({api,sha,target:'dev',runId:run.id,prNumber:''});
}
export async function needsPublication(api,candidate,sourceApi){
 const {deployments}=await api('/deployments'),versions=deployments[0]?.versions??[];
 if(versions.length!==1||versions[0].percentage!==100)throw Error('Unexpected DEV active deployment; manual review required');
 const version=await api('/versions/'+versions[0].version_id);
 if(version.id!==versions[0].version_id)throw Error('DEV active version mismatch');
 const direct=candidate.transport==='direct';
 const expected=direct?{BACKOFFICE_SOURCE_SHA:candidate.sha,BACKOFFICE_BUILD_RUN_ID:String(candidate.runId)}:{BACKOFFICE_SOURCE_SHA:candidate.sha,BACKOFFICE_ARTIFACT_ID:String(candidate.artifactId),BACKOFFICE_ARTIFACT_DIGEST:candidate.zipDigest};
 const matches=Object.entries(expected).every(([name,text])=>version.resources.bindings.some(b=>b.name===name&&b.type==='plain_text'&&b.text===text));
 if(!matches || direct && !version.resources.bindings.some(b=>b.name==='BACKOFFICE_BUILD_DIGEST'&&b.type==='plain_text'&&/^sha256:[a-f0-9]{64}$/.test(b.text))){
  if(!sourceApi)return true;
  const liveSha=version.resources.bindings.find(b=>b.name==='BACKOFFICE_SOURCE_SHA'&&b.type==='plain_text')?.text;
  if(!/^[a-f0-9]{40}$/.test(liveSha??''))throw Error('Cannot verify current Backoffice DEV source');
  if(liveSha===candidate.sha)return true; // Same commit may need a fresh verified artifact.
  const prs=await sourceApi('/commits/'+liveSha+'/pulls?per_page=100');
  if(!Array.isArray(prs)||prs.length>=100)throw Error('Cannot verify Backoffice DEV homologation ownership');
  const held=prs.some(pr=>pr.state==='open'&&pr.base?.ref==='master'&&pr.head?.sha===liveSha&&pr.base?.repo?.id===1476869792&&pr.head?.repo?.id===1476869792);
  if(!held)return true;
  const candidateExposure=await api('/subdomain');
  if(candidateExposure.enabled!==true||candidateExposure.previews_enabled!==false)throw Error('Active PR DEV is not safely exposed; manual review required');
  return false;
 }
 const sub=await api('/subdomain');
 if(sub.enabled!==true||sub.previews_enabled!==false)throw Error('Matching DEV artifact is not safely exposed; manual review required');
 return false;
}
async function main(){
 const gh=process.env.BACKOFFICE_SOURCE_READ_TOKEN,cf=process.env.CLOUDFLARE_API_TOKEN,output=process.env.GITHUB_OUTPUT;
 if(!output)throw Error('Missing workflow output');
 const req=(base,token)=>async path=>{if(!token)throw Error('Missing protected credential');const r=await fetch(base+path,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Selection failed: HTTP '+r.status);return r.json()};
 if(process.argv[2]==='--live'){
  const {RELEASE_SHA:sha,RELEASE_ARTIFACT_ID:artifactId,RELEASE_ZIP_DIGEST:zipDigest,DIRECT_RUN_ID:runId}=process.env;
  if(!/^[a-f0-9]{40}$/.test(sha??'')||!/^[1-9][0-9]*$/.test((runId??artifactId)??'')||!runId&&!/^sha256:[a-f0-9]{64}$/.test(zipDigest??''))throw Error('Invalid selection receipt');
  const call=req(cfRoot,cf);
  const required=await needsPublication(async p=>{const d=await call(p);if(d.success!==true)throw Error('Cloudflare selection failed');return d.result},runId?{transport:'direct',sha,runId}:{sha,artifactId,zipDigest},req(root,gh));
  appendFileSync(output,'ready='+required+'\n');console.log(required?'New verified DEV artifact':'DEV already serves this artifact or is holding an open reviewed PR; no publication');return;
 }
 const c=await selectCandidate(req(root,gh));
 if(!c){appendFileSync(output,'ready=false\n');console.log('Current master has no available successful CI artifact; leave DEV unchanged');return}
 appendFileSync(output,'ready=true\nsha='+c.sha+'\nrun_id='+c.runId+'\nartifact_id='+c.artifactId+'\nzip_digest='+c.zipDigest+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1});
