import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyFastDevPackage,verifyFastSchemaContents} from './verify-fast-dev-package.mjs';

const sha='a'.repeat(40), master='b'.repeat(40), runSha='c'.repeat(40), source=1422595328;
const workflowId=451123456, packageRunId=45199999999, prNumber=83, owner=33728924;
const workflowPath='.github/workflows/fast-dev-package.yml';
const root='d'.repeat(40), apiTree='e'.repeat(40), sharedTree='f'.repeat(40);
const p={api:undefined,requestedSha:sha,packageRunId,target:'dev',prNumber};
function fixture(change){
 const mk=(path,type)=>({path,type,mode:type==='tree'?'040000':'100644',sha:type==='tree'?path==='api'?apiTree:path==='shared'?sharedTree:'3'.repeat(40):'2'.repeat(40)});
 const map={
  '':{id:source,full_name:'EwertonMendes/roteiva-web',owner:{id:owner},default_branch:'master',private:true},
  ['/pulls/'+prNumber]:{number:prNumber,state:'open',base:{ref:'master',repo:{id:source}},head:{ref:'fix/quick',sha,repo:{id:source}}},
  '/actions/workflows/fast-dev-package.yml':{state:'active',path:workflowPath,id:workflowId},
  ['/actions/runs/'+packageRunId]:{id:packageRunId,workflow_id:workflowId,event:'workflow_dispatch',
    head_branch:'master',head_sha:runSha,status:'completed',conclusion:'success',repository:{id:source},head_repository:{id:source},
    actor:{id:owner},triggering_actor:{id:owner}},
  '/branches/master':{commit:{sha:master}},
  ['/contents/'+workflowPath+'?ref='+runSha]:{sha:'ad125dea3a9d8a1f41fb75f56edf2d2213b6d855'},
  ['/actions/runs/'+packageRunId+'/jobs?filter=latest&per_page=100']:{jobs:[{name:'Source-only fast DEV test package',status:'completed',conclusion:'success'}]},
  ['/actions/runs/'+packageRunId+'/artifacts?per_page=100']:{artifacts:[{id:1599999,name:'roteiva-fast-dev-'+sha,expired:false,digest:'sha256:'+'1'.repeat(64),
    size_in_bytes:2000,workflow_run:{id:packageRunId,head_sha:runSha,head_branch:'master'}}]},
  ['/git/commits/'+sha]:{sha,tree:{sha:root}},
  ['/git/commits/'+master]:{sha:master,tree:{sha:root}},
  ['/git/trees/'+root]:{tree:[
   ...['firestore.rules','firestore.indexes.json','firebase.json'].map(path=>mk(path,'blob')),mk('api','tree'),mk('shared','tree'),
  ]},
  ['/git/trees/'+apiTree]:{tree:[...['migrations','scripts'].map(path=>mk(path,'tree')),...['wrangler.jsonc','package.json','package-lock.json'].map(path=>mk(path,'blob'))]},
  ['/git/trees/'+'3'.repeat(40)]:{tree:[mk('0001_setup.sql','blob')]},
  ['/git/trees/'+sharedTree]:{tree:[mk('environments.ts','blob')]},
 };
 change?.(map);
 return async path=>{
  assert.ok(path in map,'Unexpected route '+path);
  const value=map[path];
  return typeof value==='function'?value():structuredClone(value);
 };
}
test('fast DEV validates immutable owner/master-built artifact for exact open PR without reading release CI',async()=>{
 const v=await verifyFastDevPackage({...p,api:fixture()});
 assert.deepEqual(v,{sha,target:'dev',packageRunId,artifactId:1599999,zipDigest:'sha256:'+'1'.repeat(64),schemaFiles:{'firestore.rules':'2'.repeat(40),'firestore.indexes.json':'2'.repeat(40),'api/migrations/0001_setup.sql':'2'.repeat(40)}});
});
for(const [title,change,expected] of [
 ['different source id',m=>m[''].id=9,/private source/],
 ['public mirror',m=>m[''].private=false,/private source/],
 ['closed PR',m=>m['/pulls/'+prNumber].state='closed',/same-repository PR/],
 ['fork PR',m=>m['/pulls/'+prNumber].head.repo.id=99,/same-repository PR/],
 ['wrong SHA',m=>m['/pulls/'+prNumber].head.sha=master,/same-repository PR/],
 ['wrong PR base',m=>m['/pulls/'+prNumber].base.ref='feature',/same-repository PR/],
 ['other workflow',m=>m['/actions/runs/'+packageRunId].workflow_id=428402383,/owner-run master/],
 ['branch-controlled workflow dispatch',m=>m['/actions/runs/'+packageRunId].head_branch='fix/quick',/owner-run master/],
 ['untrusted dispatch actor',m=>m['/actions/runs/'+packageRunId].actor.id=42,/owner-run master/],
 ['untrusted re-run actor',m=>m['/actions/runs/'+packageRunId].triggering_actor.id=42,/owner-run master/],
 ['unreviewed workflow',m=>m['/contents/'+workflowPath+'?ref='+runSha].sha=master,/independent review/],
 ['wrong artifact lane',m=>m['/actions/runs/'+packageRunId+'/artifacts?per_page=100'].artifacts[0].name='roteiva-release-prod-'+sha,/expired or mismatched/],
 ['wrong artifact digest',m=>m['/actions/runs/'+packageRunId+'/artifacts?per_page=100'].artifacts[0].digest='sha1:abc',/expired or mismatched/],
 ['expired artifact',m=>m['/actions/runs/'+packageRunId+'/artifacts?per_page=100'].artifacts[0].expired=true,/expired or mismatched/],
 ['wrong artifact dispatch SHA',m=>m['/actions/runs/'+packageRunId+'/artifacts?per_page=100'].artifacts[0].workflow_run.head_sha=sha,/expired or mismatched/],
 ['changed Firestore rules',m=>{
  const alternate='4'.repeat(40);
  m['/git/commits/'+sha].tree.sha=alternate;
  m['/git/trees/'+alternate]=structuredClone(m['/git/trees/'+root]);
  m['/git/trees/'+alternate].tree.find(x=>x.path==='firestore.rules').sha='5'.repeat(40);
 },/use regular DEV/],
 ['changed migrations',m=>{
  const alternate='4'.repeat(40), alternateApi='5'.repeat(40);
  m['/git/commits/'+sha].tree.sha=alternate;
  m['/git/trees/'+alternate]=structuredClone(m['/git/trees/'+root]);
  m['/git/trees/'+alternate].tree.find(x=>x.path==='api').sha=alternateApi;
  m['/git/trees/'+alternateApi]=structuredClone(m['/git/trees/'+apiTree]);
  m['/git/trees/'+alternateApi].tree.find(x=>x.path==='migrations').sha='6'.repeat(40);
 },/use regular DEV/],
 ['truncated tree',m=>m['/git/trees/'+root].truncated=true,/complete Git entries/],
 ['PR moved during check',m=>{
  const url='/pulls/'+prNumber, current=m[url];
  let calls=0;m[url]=()=>++calls===1?current:{...current,head:{...current.head,sha:master}};
 },/same-repository PR/],
]){
 test('rejects '+title,()=>assert.rejects(verifyFastDevPackage({...p,api:fixture(change)}),expected));
}
test('rejects PROD before any source checks',()=>assert.rejects(verifyFastDevPackage({...p,target:'prod',api:()=>assert.fail('must not read source')}),/cannot target PROD/));

test('fast artifact must preserve the exact schema files and bytes after extraction',()=>{
 const body=Buffer.from('reviewed migration');
 const path='api/migrations/0001_setup.sql';
 const hash=createHash('sha1').update('blob '+body.length+'\0').update(body).digest('hex');
 const base={paths:[path],read:()=>body,expected:{[path]:hash}};
 verifyFastSchemaContents(base);
 assert.throws(()=>verifyFastSchemaContents({...base,paths:[]}),/file list differs/);
 assert.throws(()=>verifyFastSchemaContents({...base,paths:[path,'api/migrations/9999_unauthorized.sql']}),/file list differs/);
 assert.throws(()=>verifyFastSchemaContents({...base,read:()=>Buffer.from('changed bytes')}),/file differs/);
});
