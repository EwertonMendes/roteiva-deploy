import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,lstatSync,writeFileSync,rmSync,appendFileSync} from 'node:fs';
import {join,relative} from 'node:path';
import {pathToFileURL} from 'node:url';
const SOURCE='EwertonMendes/roteiva-backoffice',SOURCE_ID=1476869792,OWNER_ID=33728924,WORKFLOW_ID=434837842,WORKFLOW_PATH='.github/workflows/ci.yml';
const REVIEWED_WORKFLOW_BLOBS=new Set(['5dda32b267736497db563112d1943e173f6a0958']);
const hash=data=>createHash('sha256').update(data).digest('hex');
const requireThat=(condition,message)=>{if(!condition)throw Error(message)};
export async function verifyBackofficeRelease({api,sha,target,runId,prNumber}){
 requireThat(/^[a-f0-9]{40}$/.test(sha??'')&&['dev','prod'].includes(target)&&/^[1-9][0-9]*$/.test(String(runId)),'Invalid release selector');
 requireThat(!prNumber||target==='dev'&&/^[1-9][0-9]*$/.test(String(prNumber)),'PR releases are DEV-only');
 const source=await api('');
 requireThat(source.id===SOURCE_ID&&source.full_name===SOURCE&&source.private===true&&source.owner?.id===OWNER_ID&&source.default_branch==='master','Unexpected private source');
 async function verifyRef(){
   if(prNumber){
     const pr=await api('/pulls/'+prNumber);
     requireThat(pr.state==='open'&&pr.base?.ref==='master'&&pr.head?.repo?.id===SOURCE_ID&&pr.base?.repo?.id===SOURCE_ID&&pr.head?.sha===sha,'PR ref mismatch');
     return pr.head.ref;
   }
   const master=await api('/branches/master');
   requireThat(master.commit?.sha===sha,'Not current master');
   const prs=await api('/commits/'+sha+'/pulls?per_page=30');
   const related=prs.find(p=>p.merge_commit_sha===sha&&p.base?.ref==='master'&&p.head?.repo?.id===SOURCE_ID&&p.base?.repo?.id===SOURCE_ID);
   requireThat(related,'No approved merged same-repo PR');
   const pr=await api('/pulls/'+related.number);
   requireThat(pr.merged===true&&pr.merged_by?.id===OWNER_ID&&pr.merge_commit_sha===sha,'Merge policy mismatch');
   return 'master';
 }
 const branch=await verifyRef();
 const workflow=await api('/actions/workflows/'+WORKFLOW_ID);
 requireThat(workflow.id===WORKFLOW_ID&&workflow.path===WORKFLOW_PATH&&workflow.state==='active','Unexpected workflow');
 const blob=await api('/contents/'+WORKFLOW_PATH+'?ref='+sha);
 requireThat(REVIEWED_WORKFLOW_BLOBS.has(blob.sha),'CI workflow needs independent controller review');
 const run=await api('/actions/runs/'+runId);
 requireThat(run.id===Number(runId)&&run.workflow_id===WORKFLOW_ID&&run.head_sha===sha&&run.head_branch===branch&&run.event===(prNumber?'pull_request':'push')&&run.repository?.id===SOURCE_ID&&run.head_repository?.id===SOURCE_ID&&run.status==='completed'&&run.conclusion==='success','Release run provenance or conclusion mismatch');
 const jobs=await api('/actions/runs/'+runId+'/jobs?filter=latest&per_page=100');
 const matches=jobs.jobs?.filter(j=>j.name==='validate')??[];
 requireThat(matches.length===1&&matches[0].status==='completed'&&matches[0].conclusion==='success','Required validation job not successful');
 const artifacts=await api('/actions/runs/'+runId+'/artifacts?per_page=100');
 const name='roteiva-backoffice-'+target+'-'+sha,found=artifacts.artifacts?.filter(a=>a.name===name)??[];
 requireThat(found.length===1&&found[0].expired===false&&Number.isSafeInteger(found[0].id)&&/^sha256:[a-f0-9]{64}$/.test(found[0].digest)&&found[0].size_in_bytes>0&&found[0].size_in_bytes<=50_000_000,'Missing valid immutable artifact');
 await verifyRef();
 return {sha,target,artifactId:found[0].id,zipDigest:found[0].digest,runId:Number(runId)};
}
const allowed=/^(?:worker\.js|package\.json|package-lock\.json|wrangler\.jsonc|dist\/[a-zA-Z0-9_./-]+)$/;
export function verifyManifest(manifest,observed,receipt){
 requireThat(manifest.source===SOURCE&&manifest.sourceRepositoryId===SOURCE_ID&&manifest.sourceSha===receipt.sha&&manifest.target===receipt.target,'Manifest identity mismatch');
 requireThat(Array.isArray(manifest.files)&&manifest.files.length===observed.length&&observed.length>=5&&observed.length<500,'Manifest count mismatch');
 const map=new Map(manifest.files.map(f=>[f.path,f]));
 requireThat(map.size===observed.length,'Duplicate manifest path');
 for(const file of observed){
   const entry=map.get(file.path);
   requireThat(allowed.test(file.path)&&!file.path.split('/').includes('..')&&file.size<=10_000_000&&entry?.size===file.size&&entry?.sha256===file.sha256,'Unexpected file or digest mismatch');
 }
 for(const path of ['worker.js','package.json','package-lock.json','wrangler.jsonc','dist/index.html'])requireThat(map.has(path),'Required file missing');
 const controls=observed.filter(x=>['package.json','package-lock.json','wrangler.jsonc'].includes(x.path)).sort((a,b)=>a.path.localeCompare(b.path));
 return hash(JSON.stringify(controls.map(x=>[x.path,x.sha256])));
}
function command(cmd,args){return execFileSync(cmd,args,{encoding:'utf8',maxBuffer:2_000_000,stdio:['ignore','pipe','pipe']})}
export function verifyArchive(zipBytes,receipt,tmp){
 requireThat(zipBytes.length<=50_000_000&&'sha256:'+hash(zipBytes)===receipt.zipDigest,'Zip digest mismatch');
 const dir=mkdtempSync(join(tmp,'backoffice-release-'));
 try{
   const zip=join(dir,'artifact.zip');writeFileSync(zip,zipBytes,{mode:0o600});
   const expected='backoffice-'+receipt.target+'.tar.gz';
   requireThat(command('unzip',['-Z1',zip]).trim()===expected,'Unexpected ZIP member');
   command('unzip',['-qq',zip,'-d',dir]);
   const archive=join(dir,expected);
   const types=command('tar',['-tvzf',archive]).split('\n').filter(Boolean);
   requireThat(types.length<600&&types.every(x=>['-','d'].includes(x[0])),'Invalid archive entry type');
   const names=command('tar',['-tzf',archive]).split('\n').filter(Boolean);
   requireThat(names.length===types.length&&new Set(names).size===names.length,'Duplicate archive entry');
   for(const name of names)requireThat(!name.startsWith('/')&&!name.includes('\\')&&!name.split('/').includes('..')&&!/[\u0000-\u001f]/.test(name),'Unsafe tar member');
   const payload=join(dir,'payload');mkdirSync(payload);
   command('tar',['-xzf',archive,'--no-same-owner','--no-same-permissions','-C',payload]);
   const manifest=JSON.parse(readFileSync(join(payload,'manifest.json'),'utf8'));
   function walk(path){return readdirSync(path,{withFileTypes:true}).flatMap(item=>{
      const file=join(path,item.name),st=lstatSync(file);
      requireThat(st.isDirectory()||st.isFile(),'Unexpected extracted entry');
      if(st.isDirectory())return walk(file);
      if(file===join(payload,'manifest.json'))return [];
      requireThat(st.size<=10_000_000,'File too large');
      return [{path:relative(payload,file),size:st.size,sha256:hash(readFileSync(file))}];
   })}
   return verifyManifest(manifest,walk(payload),receipt);
 }finally{rmSync(dir,{recursive:true,force:true})}
}
async function main(){
 const token=process.env.BACKOFFICE_SOURCE_READ_TOKEN;
 assert.ok(token,'Protected source read credential unavailable');
 const headers={Accept:'application/vnd.github+json',Authorization:'Bearer '+token};
 const root='https://api.github.com/repos/'+SOURCE;
 const api=async path=>{const r=await fetch(root+path,{headers,redirect:'error',signal:AbortSignal.timeout(20_000)});if(!r.ok)throw Error('Source verification failed: HTTP '+r.status);return r.json()};
 const receipt=await verifyBackofficeRelease({api,sha:process.env.RELEASE_SHA,target:process.env.RELEASE_TARGET,runId:process.env.RELEASE_RUN_ID,prNumber:process.env.PR_NUMBER});
 const r=await fetch(root+'/actions/artifacts/'+receipt.artifactId+'/zip',{headers,redirect:'follow',signal:AbortSignal.timeout(90_000)});
 if(!r.ok)throw Error('Artifact download failed');
 const bytes=Buffer.from(await r.arrayBuffer());
 const controlFingerprint=verifyArchive(bytes,receipt,process.env.RUNNER_TEMP);
 const result={...receipt,controlFingerprint};
 console.log(JSON.stringify(result));
 if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,'Backoffice verified artifact: `'+receipt.sha+'` / '+receipt.target+'\n\nControl fingerprint: `'+controlFingerprint+'`\n\nVerification only; no deploy authorized.\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1});
