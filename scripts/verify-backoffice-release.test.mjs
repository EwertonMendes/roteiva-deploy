import {test} from 'node:test';import assert from 'node:assert/strict';import {verifyBackofficeRelease,verifyManifest,readBoundedZip} from './verify-backoffice-release.mjs';
const sha='a'.repeat(40),sourceId=1476869792,workflowId=434837842;
const files=['worker.js','package.json','package-lock.json','wrangler.jsonc','dist/index.html'].map(path=>({path,size:1,sha256:'b'.repeat(64)}));
const manifest={source:'EwertonMendes/roteiva-backoffice',sourceRepositoryId:sourceId,sourceSha:sha,target:'dev',files};
test('manifest target, file list and hashes must match',()=>{assert.match(verifyManifest(manifest,files,{sha,target:'dev'}),/^[a-f0-9]{64}$/);assert.throws(()=>verifyManifest(manifest,files,{sha,target:'prod'}));assert.throws(()=>verifyManifest(manifest,[...files.slice(0,-1),{...files.at(-1),sha256:'c'.repeat(64)}],{sha,target:'dev'}))});
test('artifact download is bounded before transfer and while reading a body',async()=>{
 assert.equal((await readBoundedZip(new Response('private archive'))).toString(),'private archive');
 await assert.rejects(readBoundedZip(new Response('x',{headers:{'content-length':'50000001'}})),/size limit/);
 const oversized=new ReadableStream({start(controller){const chunk=new Uint8Array(10_000_000);for(let i=0;i<6;i++)controller.enqueue(chunk);controller.close()}});
 await assert.rejects(readBoundedZip(new Response(oversized)),/size limit/);
});
test('PR artifact is DEV only, checked against private source and exact head',async()=>{
 const pr={state:'open',head:{ref:'feature',sha,repo:{id:sourceId}},base:{ref:'master',repo:{id:sourceId}}};
 const api=async path=>({
 '':{id:sourceId,full_name:'EwertonMendes/roteiva-backoffice',private:true,owner:{id:33728924},default_branch:'master'},
 '/pulls/1':pr,
 ['/actions/workflows/'+workflowId]:{id:workflowId,path:'.github/workflows/ci.yml',state:'active'},
 ['/contents/.github/workflows/ci.yml?ref='+sha]:{sha:'5dda32b267736497db563112d1943e173f6a0958'},
 '/actions/runs/123':{id:123,workflow_id:workflowId,head_sha:sha,head_branch:'feature',event:'pull_request',repository:{id:sourceId},head_repository:{id:sourceId},status:'completed',conclusion:'success'},
 '/actions/runs/123/jobs?filter=latest&per_page=100':{jobs:[{name:'validate',status:'completed',conclusion:'success'}]},
 '/actions/runs/123/artifacts?per_page=100':{artifacts:[{id:9,name:'roteiva-backoffice-dev-'+sha,expired:false,digest:'sha256:'+'f'.repeat(64),size_in_bytes:100}]}
 })[path];
 const args={api,sha,target:'dev',runId:'123',prNumber:'1'};
 assert.equal((await verifyBackofficeRelease(args)).artifactId,9);
 const withBlob=sha=>async path=>path.startsWith('/contents/.github/workflows/ci.yml?')?{sha}:api(path);
 assert.equal((await verifyBackofficeRelease({...args,api:withBlob('92fa9d7bc24591dbf7ab3864c11363dc97df37a9')})).artifactId,9);
 await assert.rejects(verifyBackofficeRelease({...args,api:withBlob('0'.repeat(40))}),/independent controller review/);
 await assert.rejects(verifyBackofficeRelease({...args,target:'prod'}));
 await assert.rejects(verifyBackofficeRelease({...args,sha:'b'.repeat(40)}));
 await assert.rejects(verifyBackofficeRelease({...args,api:async path=>path===''?{...(await api(path)),private:false}:api(path)}));
});
