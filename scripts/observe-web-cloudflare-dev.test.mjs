import test from 'node:test';
import assert from 'node:assert/strict';
import { devReadClient, observeExactDevWorker } from './observe-web-cloudflare-dev.mjs';
const base='/client/v4/accounts/71d7d72a003796ba12b6bf23d149916c/workers/scripts/roteiva-api-dev';
const published={sourceSha:'f4d1ba0882de987ff38a9bd79253f34e54638c5b',
 coreSha256:'cc01fe6434aabb643f9c1f5bb0210070d81f972a548c6d42a7a0a48005d97cab',
 version:'cc1b310d-3a2c-47a8-a82d-1190ad0e7ea7'};
const ok=()=>({
 deployments:[{versions:[{percentage:100,version_id:published.version}]}],
 version:{id:published.version,annotations:{'workers/message':'roteiva-web-dev '+published.sourceSha+' '+published.coreSha256},
  resources:{bindings:[
    {name:'DB',type:'d1',id:'4fa31040-0cde-45dc-8140-cd784b5463a0'},
    {name:'ENVIRONMENT',type:'plain_text',text:'dev'},{name:'FIREBASE_PROJECT_ID',type:'plain_text',text:'roteiva-web-dev'},
  ]}},
});
test('read-only client accepts only pinned DEV version and deployment paths, no redirects',async()=>{
 let hits=0;
 const read=devReadClient('test-value-not-a-credential',async(url,args)=>{
   hits++;assert.equal(url.origin,'https://api.cloudflare.com');assert.equal(args.method,'GET');assert.equal(args.redirect,'error');
   return {ok:true,json:async()=>({success:true,result:{}})};
 });
 await read(base+'/deployments');
 await read(base+'/versions/'+published.version);
 for(const path of ['https://api.cloudflare.com'+base+'/deployments',base.replace('dev','prod')+'/deployments',
    base+'/deployments?anything',base+'/versions/'+published.version+'/rollback',base+'/secrets'])
   await assert.rejects(()=>read(path),/Only exact DEV Workers/);
 assert.equal(hits,2);
});
test('observer checks exact active Worker twice, annotation and d1, and public health',async()=>{
 const mock=ok(); let checks=0;
 const read=async p=>p.endsWith('/deployments')?(checks++,{deployments:mock.deployments}):mock.version;
 assert.deepEqual(await observeExactDevWorker({read,published,health:async()=>({status:'ok',environment:'dev'})}),published);
 assert.equal(checks,2);
 for(const edit of [
   mock=>mock.deployments[0].versions[0].percentage=50,
   mock=>delete mock.version.annotations['workers/message'],
   mock=>mock.version.resources.bindings[0].id='wrong',
 ]){
   const f=ok();edit(f);
   await assert.rejects(()=>observeExactDevWorker({published,health:async()=>({status:'ok',environment:'dev'}),
      read:async p=>p.endsWith('/deployments')?{deployments:f.deployments}:f.version}));
 }
 const changing=ok(); let pass=0;
 await assert.rejects(()=>observeExactDevWorker({published,health:async()=>({status:'ok',environment:'dev'}),
   read:async p=>p.endsWith('/deployments')?{deployments:++pass===1?changing.deployments:[]} :changing.version}),
 /no longer serves/);
});
