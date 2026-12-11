import test from 'node:test';
import assert from 'node:assert/strict';
import {createStageProof,stageWorker} from './stage-mcp-proof.mjs';

const worker={entry:'issuer.worker.js',config:{name:'roteiva-mcp-issuer-prod',main:'issuer.worker.js',
  vars:{ENVIRONMENT:'prod',ROTEIVA_MCP_ENABLED:'false'}}};
const secrets=['FIREBASE_API_KEY','ROTEIVA_ACTOR_SIGNER_JSON','ROTEIVA_PROJECTOR_JSON'];
const fixture=(overrides={})=>{
  const code=Buffer.from('export default {};');
  function json(result,extra){return Response.json({success:true,result,...extra});}
  const input={settings:{bindings:[{name:'ENVIRONMENT',type:'plain_text',text:'prod'},
    {name:'ROTEIVA_MCP_ENABLED',type:'plain_text',text:'false'}]},
    subdomain:{enabled:false,previews_enabled:false},schedules:{schedules:[]},
    deployments:{deployments:[{versions:[{percentage:100,version_id:'version-1'}]}]},
    versions:{items:[{id:'version-1'}]},...overrides};
  const env={CLOUDFLARE_ACCOUNT_ID:'123',CLOUDFLARE_API_TOKEN:'mock'};
  const proof=createStageProof({env,read:()=>code,fetcher:async url=>{
    const kind=url.split('/').at(-1);
    if(kind==='scripts')return json([{id:worker.config.name}],input.scriptsInfo);
    if(kind==='domains')return json(input.domains??[]);
    if(kind==='v2'){
      const form=new FormData();
      form.append(worker.config.main,new Blob([input.foreignCode??code]),worker.config.main);
      if(input.extraModule)form.append('extra',new Blob(['danger']),'extra.js');
      return new Response(form);
    }
    if(!(kind in input))throw new Error('Unexpected request');
    return json(input[kind]);
  }});
  return {proof,input};
};
test('same uploaded disabled script can resume and is reverified after scoped secret upload',async()=>{
 const {proof,input}=fixture();
 await stageWorker({worker,proof,secretNames:secrets,deploy:()=>assert.fail('Already uploaded'),
   provision:()=>{input.settings.bindings.push(...secrets.map(name=>({name,type:'secret_text'})));return {status:0};}});
 await assert.rejects(proof.verify(worker,['unrelated'],{secretsComplete:true}));
});
test('known Wrangler metadata failure does not provision unless exact upload is visible',async()=>{
 for(const uploaded of [true,false]){
  const calls=[];
  const proof={exists:async()=>calls.includes('deploy')&&uploaded,verify:async(_w,_s,opts)=>calls.push(opts?.secretsComplete?'sealed':'verify')};
  const op=stageWorker({worker,proof,secretNames:secrets,wait:async()=>{},
   deploy:()=>{calls.push('deploy');return {status:1,stderr:'not found [code: 10007]'};},
   provision:()=>{calls.push('secret');return {status:0};}});
  if(uploaded){await op;assert.deepEqual(calls,['deploy','verify','verify','secret','sealed']);}
  else{await assert.rejects(op);assert.deepEqual(calls,['deploy']);}
 }
});
test('other deploy errors never load credentials or retry the upload',async()=>{
 let attempts=0;
 await assert.rejects(stageWorker({worker,proof:{exists:async()=>false,verify:()=>assert.fail()},secretNames:secrets,
  deploy:()=>{attempts++;return {status:1,stderr:'forbidden [code: 9109]'};},provision:()=>assert.fail()}));
 assert.equal(attempts,1);
});
test('live, wrong, partial, scheduled or drifted Workers cannot receive credentials',async()=>{
 const bad=[
  {domains:[{hostname:'mcp.roteiva.com'}]},
  {scriptsInfo:{result_info:{total_pages:2}}},
  {subdomain:{enabled:true,previews_enabled:false}},
  {subdomain:{enabled:false,previews_enabled:true}},
  {schedules:{schedules:[{cron:'* * * * *'}]}},
  {foreignCode:Buffer.from('export default {changed:true};')},
  {extraModule:true},
  {versions:{items:[{id:'not-active'}]}},
  {deployments:{deployments:[{versions:[{percentage:99,version_id:'version-1'}]}]}},
  {settings:{bindings:[{name:'MY_UNKNOWN_KEY',type:'secret_text'}]}}
 ];
 for(const input of bad){
  const {proof}=fixture(input);
  await assert.rejects(stageWorker({worker,proof,secretNames:secrets,deploy:()=>assert.fail(),provision:()=>assert.fail('Unexpected credentials')}));
 }
});
