import {test} from 'node:test';
import assert from 'node:assert/strict';
import {downloadImmutableArtifact} from './download-immutable-artifact.mjs';

const url='https://api.github.com/repos/example/private/actions/artifacts/456/zip';
function setup(replies){
 const calls=[],delays=[];
 let bodiesCancelled=0;
 const request=async(path,options)=>{
  calls.push([path,options]);
  const reply=replies.shift();
  if(reply instanceof Error)throw reply;
  if(reply===200)return new Response('immutable zip');
  return new Response(new ReadableStream({cancel(){bodiesCancelled++;}}),{status:reply});
 };
 const sleep=async(ms,_,options)=>{delays.push([ms,options.signal]);};
 const run=()=>downloadImmutableArtifact({url,token:'fake',request,sleep});
 return {run,calls,delays,bodiesCancelled:()=>bodiesCancelled};
}

test('recovers transient failures by reading the exact same artifact within one deadline',async()=>{
 const f=setup([503,502,200]);
 assert.deepEqual(await f.run(),Buffer.from('immutable zip'));
 assert.deepEqual(f.calls.map(([path])=>path),[url,url,url]);
 assert.deepEqual(f.delays.map(([ms])=>ms),[500,1500]);
 const [,options]=f.calls[0];
 for(const [,retryOptions] of f.calls)assert.equal(retryOptions,options);
 for(const [,signal] of f.delays)assert.equal(signal,options.signal);
 assert.equal(f.bodiesCancelled(),2);
});

test('stops after three attempts and discards every transient error body',async()=>{
 const f=setup([502,503,504,200]);
 await assert.rejects(f.run(),/HTTP 504/);
 assert.equal(f.calls.length,3);
 assert.equal(f.delays.length,2);
 assert.equal(f.bodiesCancelled(),3);
});

test('authorization errors, missing artifacts and other HTTP errors are not retried',async()=>{
 for(const status of [400,401,403,404,410,429,500]){
  const f=setup([status,200]);
  await assert.rejects(f.run(),new RegExp('HTTP '+status));
  assert.equal(f.calls.length,1);
  assert.equal(f.delays.length,0);
 }
});

test('failure or deadline while fetching does not bypass verification or retry',async()=>{
 const failure=new DOMException('Download deadline exceeded','TimeoutError');
 const f=setup([failure,200]);
 await assert.rejects(f.run(),error=>error===failure);
 assert.equal(f.calls.length,1);
 assert.equal(f.delays.length,0);
});

test('does not retry a partial successful response with a body read failure',async()=>{
 let calls=0;
 const response=new Response(new ReadableStream({start(controller){controller.error(Error('Body interrupted'));}}));
 await assert.rejects(downloadImmutableArtifact({
  url,token:'fake',request:async()=>{calls++;return response;},
  sleep:()=>assert.fail('Unexpected retry'),
 }),/Body interrupted/);
 assert.equal(calls,1);
});
