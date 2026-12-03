import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const SOURCE='EwertonMendes/roteiva-web', ID=1422595328, OWNER=33728924;
const WORKFLOW='.github/workflows/fast-dev-package.yml';
const REVIEWED_WORKFLOW_BLOB='f22bd3d142d6016f375b5b9637a786961757f810';
const shaPattern=/^[a-f0-9]{40}$/;
const scopes=[['firestore.rules','blob'],['firestore.indexes.json','blob'],['firebase.json','blob']];
const apiScopes=[['migrations','tree'],['scripts','tree'],['wrangler.jsonc','blob'],['package.json','blob'],['package-lock.json','blob']];

function exactTreeEntry(tree,path,type){
 const entries=tree.tree?.filter(e=>e.path===path);
 assert.ok(!tree.truncated&&entries?.length===1&&entries[0].type===type&&
  entries[0].mode===(type==='tree'?'040000':'100644')&&shaPattern.test(entries[0].sha),
  'Fast DEV source paths must be regular, complete Git entries');
 return entries[0].sha;
}
async function restrictedFingerprints(api,sha){
 const commit=await api('/git/commits/'+sha);
 assert.ok(commit.sha===sha&&shaPattern.test(commit.tree?.sha||''),'Unverifiable Git commit');
 const tree=await api('/git/trees/'+commit.tree.sha);
 const names=scopes.map(([path,type])=>exactTreeEntry(tree,path,type));
 const [apiTree,sharedTree]=await Promise.all(['api','shared'].map(path=>api('/git/trees/'+exactTreeEntry(tree,path,'tree'))));
 return {identity:[...names,...apiScopes.map(([path,type])=>exactTreeEntry(apiTree,path,type)),exactTreeEntry(sharedTree,'environments.ts','blob')],
  rules:names[0],indexes:names[1],migrations:exactTreeEntry(apiTree,'migrations','tree')};
}

export function verifyFastSchemaContents({paths,read,expected}){
 const postExtraction=paths.filter(path=>path==='firestore.rules'||path==='firestore.indexes.json'||path.startsWith('api/migrations/')).sort();
 assert.deepEqual(postExtraction,Object.keys(expected).sort(),'Fast artifact schema file list differs from reviewed source');
 for(const path of postExtraction){
  const bytes=read(path);
  const blob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  assert.equal(blob,expected[path],'Fast artifact schema file differs from reviewed source: '+path);
 }
}

export async function verifyFastDevPackage({api,requestedSha,packageRunId,target,prNumber}){
 assert.equal(target,'dev','Fast package cannot target PROD');
 assert.match(requestedSha||'',shaPattern);
 assert.match(String(prNumber||''),/^[1-9][0-9]{0,8}$/,'Open PR required');
 assert.match(String(packageRunId||''),/^[1-9][0-9]{5,14}$/,'Fast package run ID is required');
 const repo=await api('');
 assert.ok(repo.id===ID&&repo.full_name===SOURCE&&repo.owner?.id===OWNER&&repo.default_branch==='master'&&repo.private===true,'Unexpected private source repository');
 const pull=async()=>{
  const pr=await api('/pulls/'+prNumber);
  assert.ok(pr.number===Number(prNumber)&&pr.state==='open'&&pr.base?.ref==='master'&&pr.base?.repo?.id===ID&&
   pr.head?.repo?.id===ID&&pr.head?.sha===requestedSha&&pr.head?.ref&&pr.head.ref!=='master','Open same-repository PR no longer authorizes the exact SHA');
  return pr;
 };
 const [pr,workflow,run,master]=await Promise.all([
  pull(),api('/actions/workflows/fast-dev-package.yml'),api('/actions/runs/'+packageRunId),api('/branches/master'),
 ]);
 assert.ok(Number.isSafeInteger(workflow.id)&&workflow.path===WORKFLOW&&workflow.state==='active','Fast test packaging workflow is unavailable');
 assert.ok(run.id===Number(packageRunId)&&run.workflow_id===workflow.id&&run.event==='workflow_dispatch'&&run.head_branch==='master'&&
  shaPattern.test(run.head_sha||'')&&run.status==='completed'&&run.conclusion==='success'&&run.repository?.id===ID&&run.head_repository?.id===ID&&
  run.actor?.id===OWNER&&run.triggering_actor?.id===OWNER,'Fast package must come from an owner-run master dispatch');
 assert.match(master.commit?.sha||'',shaPattern);
 const [revision,jobs,artifacts,headControls,baseControls]=await Promise.all([
  api('/contents/'+WORKFLOW+'?ref='+run.head_sha),
  api('/actions/runs/'+packageRunId+'/jobs?filter=latest&per_page=100'),
  api('/actions/runs/'+packageRunId+'/artifacts?per_page=100'),
  restrictedFingerprints(api,requestedSha),restrictedFingerprints(api,master.commit.sha),
 ]);
 assert.equal(revision.sha,REVIEWED_WORKFLOW_BLOB,'Fast packaging workflow requires independent review in the controller');
 assert.deepEqual(headControls.identity,baseControls.identity,'Schema, rules or deploy controls changed; use regular DEV release');
 const migrations=await api('/git/trees/'+headControls.migrations);
 assert.ok(!migrations.truncated&&migrations.tree?.length>0&&migrations.tree.length<=1000,'Migration tree verification failed');
 const schemaFiles=Object.fromEntries([
  ['firestore.rules',headControls.rules],['firestore.indexes.json',headControls.indexes],
  ...migrations.tree.map(e=>{
   assert.match(e.path,/^\d{4}_[a-z0-9_]+\.sql$/,'Unexpected migration path');
   return ['api/migrations/'+e.path,exactTreeEntry(migrations,e.path,'blob')];
  }),
 ]);
 const matching=jobs.jobs?.filter(j=>j.name==='Source-only fast DEV test package');
 assert.ok(matching?.length===1&&matching[0].status==='completed'&&matching[0].conclusion==='success','Required fast packaging job did not succeed');
 const name='roteiva-fast-dev-'+requestedSha;
 const found=artifacts.artifacts?.filter(a=>a.name===name);
 const artifact=found?.[0];
 assert.ok(found?.length===1&&Number.isSafeInteger(artifact.id)&&artifact.expired===false&&artifact.workflow_run?.id===run.id&&
  artifact.workflow_run?.head_sha===run.head_sha&&artifact.workflow_run?.head_branch==='master'&&
  /^sha256:[a-f0-9]{64}$/.test(artifact.digest||'')&&artifact.size_in_bytes>1000&&artifact.size_in_bytes<=200_000_000,
  'Fast artifact is missing, expired or mismatched');
 const [latest,latestMaster]=await Promise.all([pull(),api('/branches/master')]);
 assert.ok(pr.head.ref===latest.head.ref&&latestMaster.commit?.sha===master.commit.sha,'PR or master changed during fast authorization');
 return {sha:requestedSha,target:'dev',packageRunId:run.id,artifactId:artifact.id,zipDigest:artifact.digest,schemaFiles};
}
async function main(){
 const token=process.env.SOURCE_READ_TOKEN;
 if(!token)throw Error('SOURCE_READ_TOKEN missing');
 const api=async path=>{
  const response=await fetch('https://api.github.com/repos/'+SOURCE+path,{
   headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token},
   redirect:'error',signal:AbortSignal.timeout(20_000)});
  if(!response.ok)throw Error('Fast source metadata request failed (HTTP '+response.status+')');
  return response.json();
 };
 const info=await verifyFastDevPackage({api,requestedSha:process.env.RELEASE_SHA,packageRunId:process.env.PACKAGE_RUN_ID,
  target:process.env.RELEASE_TARGET,prNumber:process.env.PR_NUMBER});
 if(process.env.GITHUB_OUTPUT)appendFileSync(process.env.GITHUB_OUTPUT,'sha='+info.sha+'\npackage_run='+info.packageRunId+'\n');
 console.log('Authorized fast DEV test candidate '+info.sha+'; package #'+info.packageRunId);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
