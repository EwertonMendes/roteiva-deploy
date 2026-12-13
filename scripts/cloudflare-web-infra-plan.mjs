import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const TARGETS=Object.freeze({
 dev:Object.freeze({account:'71d7d72a003796ba12b6bf23d149916c',db:'4fa31040-0cde-45dc-8140-cd784b5463a0',
   worker:'roteiva-api-dev',database:'roteiva-drive-dev',origin:'https://roteiva-api-dev.roteiva-dev.workers.dev'}),
 prod:Object.freeze({account:'836f81609b80e6b75be8e33d80c59dd5',db:'082ca9da-af45-4162-a581-ed2c8c1938cb',
   worker:'roteiva-api-prod',database:'roteiva-drive-prod',origin:'https://api.roteiva.com'}),
});
export const SHA=/^[0-9a-f]{40}$/,HASH=/^[0-9a-f]{64}$/,RUN=/^[1-9][0-9]{0,14}$/;
export const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const MIGRATION=/^\d{4}_[A-Za-z0-9_-]+\.sql$/;
const NAME=/^[a-z][a-z0-9_]{0,62}$/;
const RESERVED=/^(?:sqlite_|d1_|deployment_|_cf_|billing|access_rollout|oauth|connect|mcp|auth|permissions|iam)/;
const TYPES=new Set(['TEXT','INTEGER','REAL','BLOB']);
export const sha256=x=>createHash('sha256').update(x).digest('hex');
export const digest=x=>sha256(JSON.stringify(x));
const sorted=x=>[...x].sort();
const exactKeys=(x,keys)=>{
 assert.ok(x&&typeof x==='object'&&!Array.isArray(x));
 assert.deepEqual(sorted(Object.keys(x)),sorted(keys),'Unexpected reviewed infra fields');
};
export function safeName(name){
 assert.match(name??'',NAME);assert.ok(!RESERVED.test(name),'Reserved Cloudflare application control schema');
 return name;
}
const quote=name=>'"'+safeName(name)+'"';
function unique(x){assert.equal(new Set(x).size,x.length,'Duplicate migration or schema identity');return x;}
const type=t=>{assert.ok(TYPES.has(t),'Unsupported column type');return t;};
const missing=x=>assert.equal(x,undefined,'Approved additive object already exists or current schema changed');
const dataCol=x=>{exactKeys(x,['name','type']);return {name:safeName(x.name),type:type(x.type)};};
export function generatedMigration(op){
 const tbl=quote(op?.table);
 if(op.kind==='add_nullable_column'){
  exactKeys(op,['kind','table','column']);const c=dataCol(op.column);
  return 'ALTER TABLE '+tbl+' ADD COLUMN '+quote(c.name)+' '+c.type+';\n';
 }
 if(op.kind==='create_table'){
  exactKeys(op,['kind','table','columns']);
  assert.ok(Array.isArray(op.columns)&&op.columns.length>0&&op.columns.length<=24);
  const cols=op.columns.map(dataCol);unique(cols.map(c=>c.name));
  return 'CREATE TABLE '+tbl+' ('+cols.map(c=>quote(c.name)+' '+c.type).join(', ')+');\n';
 }
 if(op.kind==='create_nonunique_index'){
  exactKeys(op,['kind','table','name','columns']);
  assert.ok(Array.isArray(op.columns)&&op.columns.length>0&&op.columns.length<=8);
  return 'CREATE INDEX '+quote(op.name)+' ON '+tbl+' ('+unique(op.columns.map(quote)).join(', ')+');\n';
 }
 throw Error('Only known non-destructive D1 operations are supported by this lane');
}
export function sealCloudflareInfraPlan({descriptor,planId,sourceSha,target,controllerSha,sourceCiRun,sourceInventory,readMigration,configSha256}){
 exactKeys(descriptor,['schema','sourceSha','wranglerConfigSha256','targets','migrations']);
 assert.match(planId??'',/^[a-z][a-z0-9-]{2,60}$/);
 assert.equal(descriptor.schema,1);assert.match(sourceSha,SHA);assert.match(controllerSha,SHA);
 assert.equal(descriptor.sourceSha,sourceSha);assert.match(sourceCiRun,RUN);assert.ok(Object.hasOwn(TARGETS,target));
 assert.equal(descriptor.wranglerConfigSha256,configSha256);assert.match(configSha256,HASH);
 exactKeys(descriptor.targets,['dev','prod']);
 for(const e of Object.values(descriptor.targets)){
  exactKeys(e,['workerVersion','existingResourcesDigest']);
  assert.match(e.workerVersion??'',UUID);assert.match(e.existingResourcesDigest??'',HASH);
 }
 assert.ok(Array.isArray(sourceInventory)&&sourceInventory.length>0&&sourceInventory.length<=1000&&sourceInventory.every(n=>MIGRATION.test(n)));
 unique(sourceInventory);
 assert.ok(Array.isArray(descriptor.migrations)&&descriptor.migrations.length>0&&descriptor.migrations.length<=5);
 const seen=new Set();
 const files=descriptor.migrations.map(item=>{
  exactKeys(item,['file','sha256','operation']);assert.match(item.file,MIGRATION);assert.match(item.sha256,HASH);
  assert.ok(sourceInventory.includes(item.file));
  const op=item.operation,sql=generatedMigration(op),id=op.kind==='create_nonunique_index'?'index:'+op.name:
   op.kind==='add_nullable_column'?'column:'+op.table+'.'+op.column.name:'table:'+op.table;
  assert.ok(!seen.has(id));seen.add(id);
  const bytes=readMigration(item.file);
  assert.ok(Buffer.isBuffer(bytes)&&bytes.equals(Buffer.from(sql,'utf8')),'Source SQL is not exact reviewed generated SQL');
  assert.equal(sha256(bytes),item.sha256);
  return {file:item.file,sha256:item.sha256,kind:op.kind};
 }).sort((a,b)=>a.file.localeCompare(b.file));
 const names=unique(files.map(f=>f.file)),before=sorted(sourceInventory.filter(name=>!names.includes(name)));
 assert.ok(before.length>0,'Do not bootstrap or seal an uninitialized D1 database');
 const newestBefore=Math.max(...before.map(n=>Number(n.slice(0,4))));
 assert.ok(names.every(n=>Number(n.slice(0,4))>newestBefore),'Only appended migration sequence is permitted');
 unique(names.map(n=>n.slice(0,4)));
 const creates=new Set(descriptor.migrations.filter(x=>x.operation.kind==='create_table').map(x=>x.operation.table));
 for(const {operation} of descriptor.migrations){
  if(operation.kind!=='create_table')assert.ok(!creates.has(operation.table),'Use a separate reviewed lane for follow-on changes to a new table');
 }
 const body={schema:1,planId,sourceSha,controllerSha,target,sourceCiRun,configSha256,
  previousWorker:descriptor.targets[target].workerVersion,existingResourcesDigest:descriptor.targets[target].existingResourcesDigest,
  beforeLedger:digest(before),afterLedger:digest(sorted(sourceInventory)),migrationSet:digest(files),changes:files.length};
 return {receipt:{...body,planDigest:digest(body)},files,before,after:sorted(sourceInventory),operations:descriptor.migrations};
}
export function verifyCloudflareInfraReceipt(body,expected){
 exactKeys(body,['schema','planId','sourceSha','controllerSha','target','sourceCiRun','configSha256','previousWorker','existingResourcesDigest',
   'beforeLedger','afterLedger','migrationSet','changes','planDigest']);
 assert.equal(body.schema,1);
 for(const k of ['planId','sourceSha','controllerSha','target','sourceCiRun'])assert.equal(body[k],expected[k]);
 for(const k of ['configSha256','existingResourcesDigest','beforeLedger','afterLedger','migrationSet','planDigest'])assert.match(body[k],HASH);
 assert.match(body.previousWorker,UUID);assert.ok(Number.isSafeInteger(body.changes)&&body.changes>0&&body.changes<=5);
 const {planDigest,...stored}=body;
 assert.equal(digest(stored),planDigest);
 return body;
}
const normalizeColumns=cols=>{
 assert.ok(Array.isArray(cols));
 return cols.map(r=>({name:String(r.name),type:String(r.type).toUpperCase(),notnull:Number(r.notnull),pk:Number(r.pk),
   dflt_value:r.dflt_value===null?null:String(r.dflt_value)}));
};
const normalizeIndex=r=>({name:String(r.name),unique:Number(r.unique),origin:String(r.origin),partial:Number(r.partial),columns:[...r.columns]});
const orderIndex=xs=>xs.map(normalizeIndex).sort((a,b)=>a.name.localeCompare(b.name));
const col=c=>({name:c.name,type:c.type,notnull:0,pk:0,dflt_value:null});
export function expectedAfterAdditions(before,operations){
 const out=structuredClone(before);
 const touch=table=>{
  const view=out[table];assert.ok(view?.exists,'Expected pre-existing reviewed table for additive change');
  return view;
 };
 for(const {operation:o} of [...operations].sort((a,b)=>a.file.localeCompare(b.file))){
  generatedMigration(o);
  if(o.kind==='create_table'){
   assert.deepEqual(out[o.table],{exists:false,columns:[],indexes:[]},'Requested new table already exists');
   out[o.table]={exists:true,columns:o.columns.map(col),indexes:[]};
  }else if(o.kind==='add_nullable_column'){
   const view=touch(o.table);
   missing(view.columns.find(c=>c.name===o.column.name));
   view.columns.push(col(o.column));
  }else{
   const view=touch(o.table);
   missing(view.indexes.find(x=>x.name===o.name));
   assert.ok(o.columns.every(name=>view.columns.some(c=>c.name===name)),'Index requires existing columns');
   view.indexes.push({name:o.name,unique:0,origin:'c',partial:0,columns:o.columns});
   view.indexes.sort((a,b)=>a.name.localeCompare(b.name));
  }
 }
 return out;
}
export async function readAffectedD1Schema(readQuery,operations){
 const tables=sorted(new Set(operations.map(({operation})=>safeName(operation.table))));
 const out={};
 for(const table of tables){
  const exists=await readQuery("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?",[table]);
  assert.ok(exists.length<=1&&exists.every(r=>r.name===table));
  if(!exists.length){out[table]={exists:false,columns:[],indexes:[]};continue;}
  const columns=normalizeColumns(await readQuery("SELECT name, type, [notnull], pk, dflt_value FROM pragma_table_info(?) ORDER BY cid",[table]));
  assert.ok(columns.length>0&&columns.length<=500);
  const indexes=await readQuery("SELECT name, [unique], origin, partial FROM pragma_index_list(?)",[table]);
  assert.ok(indexes.length<=100);
  for(const item of indexes){
    assert.match(item.name??'',/^[A-Za-z0-9_]{1,150}$/);
    item.columns=(await readQuery("SELECT name FROM pragma_index_info(?) ORDER BY seqno",[item.name])).map(r=>r.name);
  }
  out[table]={exists:true,columns,indexes:orderIndex(indexes)};
 }
 return out;
}
