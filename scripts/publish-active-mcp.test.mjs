import test from 'node:test';
import assert from 'node:assert/strict';
import {smoke} from './publish-active-mcp.mjs';

const origin='https://mcp.roteiva.com';
function fixture({publicSchema=true,authenticated=true}={}){
 const calls=[];
 const fetcher=async (url,options)=>{
  assert.ok(url.startsWith(origin+'/'));assert.equal(options.redirect,'error');
  if(url.endsWith('/health'))return Response.json({status:'ok'});
  if(url.includes('/.well-known/'))return Response.json({resource:origin+'/mcp',authorization_servers:[origin]});
  const {method,params}=JSON.parse(options.body);
  calls.push(method);
  if(method==='tools/list')return Response.json({result:{tools:[{name:'list_projects',securitySchemes:[{type:publicSchema?'oauth2':'noauth',scopes:['projects:read']}]}]}});
  assert.deepEqual(params,{name:'list_projects',arguments:{}});
  return authenticated?Response.json({error:'authentication_required'},{status:401,headers:{'WWW-Authenticate':'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp"'}}):Response.json({result:[]});
 };
 return {calls,fetcher};
}
test('allows catalogue discovery, proves OAuth metadata, and rejects live data calls without OAuth',async()=>{
 const {fetcher,calls}=fixture();
 await smoke(fetcher);
 assert.deepEqual(calls,['tools/list','tools/call']);
});
test('fails closed when catalog advertises anonymous tools or an anonymous call returns data',async()=>{
 await assert.rejects(smoke(fixture({publicSchema:false}).fetcher),/Every discovered/);
 await assert.rejects(smoke(fixture({authenticated:false}).fetcher),/reject tool execution/);
});
