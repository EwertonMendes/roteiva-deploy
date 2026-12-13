import assert from 'node:assert/strict';
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const files=['dist','firestore.rules','firestore.indexes.json','shared/environments.ts','scripts/smoke-environment.mjs',
  'scripts/verify-domain-app.mjs','scripts/wait-for-hosting-release.mjs','scripts/verify-hosting-cache.mjs',
  'scripts/verify-institutional-hosting.mjs','scripts/check-access-worker.mjs'];
const json=p=>JSON.parse(readFileSync(p,'utf8'));
function regularTree(p){
  const st=lstatSync(p);
  if(st.isDirectory()){for(const x of readdirSync(p))regularTree(join(p,x));return;}
  assert.ok(st.isFile()&&st.nlink===1,'Only regular single-link source entries may be staged');
}
export function stageFirebaseScope({sourceRoot,output,destinationParent,target,sourceSha}){
  assert.ok(target==='dev'||target==='prod');assert.match(sourceSha,/^[a-f0-9]{40}$/);
  assert.equal(process.cwd(),sourceRoot);assert.equal(realpathSync(sourceRoot),sourceRoot);
  const parent=realpathSync(destinationParent);
  assert.equal(dirname(output),parent);assert.equal(output,join(parent,'firebase'));
  assert.ok(!parent.startsWith(sourceRoot+sep)&&parent!==sourceRoot);
  for(const name of ['GH_TOKEN','GITHUB_TOKEN','SOURCE_READ_TOKEN','CLOUDFLARE_API_TOKEN','FIREBASE_TOKEN',
    'GOOGLE_APPLICATION_CREDENTIALS','ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL'])
    assert.ok(!process.env[name],'Provider/CI authority may not reach offline scoped compilation');
  const config=target==='prod'?'firebase.prod.json':'firebase.json';
  const fb=json(join(sourceRoot,config)),identity=json(join(sourceRoot,'dist','roteiva-build.json'));
  assert.ok(identity.environment===target&&identity.projectId==='roteiva-web-'+target&&identity.sha===sourceSha);
  assert.equal(fb.hosting.site,identity.projectId);assert.equal(fb.hosting.public,'dist');
  assert.deepEqual(fb.firestore,{rules:'firestore.rules',indexes:'firestore.indexes.json'});
  const storybook=readdirSync(join(sourceRoot,'dist')).filter(x=>x.toLowerCase()==='storybook');
  if(target==='prod'){
    assert.equal(identity.mcpEnabled,true);
    assert.equal(identity.apiOrigin,'https://api.roteiva.com');
    assert.equal(storybook.length,0);
    const institution=json(join(sourceRoot,'firebase.site.prod.json'));
    assert.equal(institution.hosting.site,'roteiva-site-prod');assert.equal(institution.hosting.public,'dist-site');
  }else{
    assert.deepEqual(storybook,['storybook']);
    const story=json(join(sourceRoot,'dist','storybook','roteiva-storybook.json'));
    assert.ok(story.environment==='dev'&&story.sha===sourceSha&&Number.isSafeInteger(story.stories)&&story.stories>0);
  }
  mkdirSync(output,{mode:0o700});
  const copy=(name,to=name)=>{
    const from=resolve(sourceRoot,name),dst=join(output,to);
    assert.ok(from.startsWith(sourceRoot+sep));
    regularTree(from);mkdirSync(dirname(dst),{recursive:true,mode:0o700});
    cpSync(from,dst,{recursive:true,force:false,errorOnExist:true});
  };
  copy(config,'firebase.json');
  for(const name of files)copy(name);
  if(target==='prod')for(const name of ['dist-site','firebase.site.prod.json'])copy(name);
  return output;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [target,sourceSha,destinationParent]=process.argv.slice(2);
 try{
  assert.equal(process.argv.length,5);
  stageFirebaseScope({sourceRoot:process.cwd(),output:join(destinationParent,'firebase'),destinationParent,target,sourceSha});
 }catch{console.error('Offline Firebase scoped staging stopped. No provider action.');process.exitCode=1;}
}
