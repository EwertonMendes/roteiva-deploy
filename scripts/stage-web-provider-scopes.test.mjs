import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const sha='1'.repeat(40);
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'roteiva-scope-fixture-')),src=join(root,'source'),out=join(root,'scope');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(src);mkdirSync(out);
 const common=['shared/environments.ts','scripts/smoke-environment.mjs'];
 const write=(path,v='fixture')=>{
  const p=join(src,path);mkdirSync(dirname(p),{recursive:true});
  writeFileSync(p,typeof v==='string'?v:JSON.stringify(v));
 };
 for(const file of common)write(file);
 const run=(scope,env={})=>spawnSync(process.execPath,[fileURLToPath(new URL('./stage-web-'+scope+'-scoped.mjs',import.meta.url)),
  'dev',sha,out],{cwd:src,env,encoding:'utf8',stdio:['ignore','pipe','pipe']});
 return {src,out,write,run};
}
test('Cloudflare DEV stager executes without frontend, Firebase credentials or Firebase bytes',t=>{
 const f=fixture(t);
 f.write('api/wrangler.jsonc',{env:{dev:{name:'roteiva-api-dev',vars:{ENVIRONMENT:'dev',FIREBASE_PROJECT_ID:'roteiva-web-dev'},
  d1_databases:[{binding:'DB',database_name:'roteiva-drive-dev'}]}}});
 for(const p of ['api/package.json','api/package-lock.json','api/scripts/guard.mjs','api/migrations/0001_init.sql','api/dist/index.js'])f.write(p);
 assert.notEqual(f.run('cloudflare',{CLOUDFLARE_API_TOKEN:'test-only'}).status,0);
 assert.equal(f.run('cloudflare').status,0);
 assert.deepEqual(readdirSync(join(f.out,'cloudflare')).sort(),['api','scripts','shared']);
});
test('Firebase DEV stager executes without Worker, demands correct environment and includes its Storybook',t=>{
 const f=fixture(t);
 f.write('firebase.json',{hosting:{site:'roteiva-web-dev',public:'dist'},firestore:{rules:'firestore.rules',indexes:'firestore.indexes.json'}});
 f.write('dist/roteiva-build.json',{environment:'dev',projectId:'roteiva-web-dev',sha});
 for(const p of ['firestore.rules','firestore.indexes.json','dist/index.html','scripts/verify-domain-app.mjs',
  'scripts/wait-for-hosting-release.mjs','scripts/verify-hosting-cache.mjs','scripts/verify-institutional-hosting.mjs','scripts/check-access-worker.mjs'])f.write(p);
 assert.notEqual(f.run('firebase').status,0);
 f.write('dist/storybook/roteiva-storybook.json',{environment:'dev',sha,stories:2});
 assert.notEqual(f.run('firebase',{ACTIONS_ID_TOKEN_REQUEST_TOKEN:'test-only'}).status,0);
 assert.equal(f.run('firebase').status,0);
 assert.deepEqual(readdirSync(join(f.out,'firebase')).sort(),['dist','firebase.json','firestore.indexes.json','firestore.rules','scripts','shared']);
});
