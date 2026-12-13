import assert from 'node:assert/strict';
import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const simpleScope=['api/migrations','api/package.json','api/package-lock.json','api/scripts','shared/environments.ts','scripts/smoke-environment.mjs'];
const allowedSource=/^[a-f0-9]{40}$/;
function regularTree(directory){
  const entry=lstatSync(directory);
  if(entry.isDirectory()){for(const item of readdirSync(directory))regularTree(join(directory,item));return;}
  assert.ok(entry.isFile()&&entry.nlink===1,'Only regular single-link source entries may be staged');
}
export const cloudflareCompileCommand=target=>{
  assert.ok(target==='dev'||target==='prod');
  return ['npm','run',target==='prod'?'build:prod':'build','--prefix','api'];
};
// Invoke only in the reviewed offline source container, before provider credentials are introduced.
// A standalone use is benchmark material only until matched against authenticated partition receipts.
export async function stageCloudflareScope({sourceRoot,output,destinationParent,target,sourceSha}){
  assert.ok(target==='dev'||target==='prod');assert.match(sourceSha,allowedSource);
  assert.equal(process.cwd(),sourceRoot,'Staging tools must run from exact offline source root');
  assert.equal(realpathSync(sourceRoot),sourceRoot);
  const parent=realpathSync(destinationParent);
  assert.equal(dirname(output),parent);assert.equal(output,join(parent,'cloudflare'));
  assert.ok(!parent.startsWith(sourceRoot+sep)&&parent!==sourceRoot,'Keep partial package outside the candidate source checkout');
  for(const name of ['GH_TOKEN','GITHUB_TOKEN','SOURCE_READ_TOKEN','CLOUDFLARE_API_TOKEN','FIREBASE_TOKEN',
    'GOOGLE_APPLICATION_CREDENTIALS','ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL'])
      assert.ok(!process.env[name],'Provider/CI authority may not reach offline scoped compilation');
  const cfg=JSON.parse(readFileSync(join(sourceRoot,'api/wrangler.jsonc'),'utf8'));
  const config=cfg.env[target];
  assert.equal(config.vars.ENVIRONMENT,target);assert.equal(config.vars.FIREBASE_PROJECT_ID,'roteiva-web-'+target);
  assert.equal(config.name,'roteiva-api-'+target);assert.equal(config.d1_databases.length,1);
  assert.equal(config.d1_databases[0].binding,'DB');assert.equal(config.d1_databases[0].database_name,'roteiva-drive-'+target);
  const compiled=join(sourceRoot,'api',target==='prod'?'dist-prod':'dist');
  assert.ok(lstatSync(compiled).isDirectory());
  const bundles=readdirSync(compiled).filter(name=>name.endsWith('.js'));
  assert.ok(bundles.length===1&&/^[a-zA-Z0-9_.-]+\.js$/.test(bundles[0]),'Expected one prepared Worker bundle');
  mkdirSync(output,{mode:0o700});
  const copy=(name,to=name)=>{
    const src=resolve(sourceRoot,name);
    assert.ok(src.startsWith(sourceRoot+sep));
    regularTree(src);
    const dst=join(output,to);
    mkdirSync(dirname(dst),{recursive:true,mode:0o700});
    cpSync(src,dst,{recursive:true,errorOnExist:true,force:false});
  };
  copy(join(compiled,bundles[0]),'api/worker.js');
  for(const path of simpleScope)copy(path);
  if(target==='prod'){
    const stage=join(output,'mcp'),release=join(sourceRoot,'scripts','release');
    mkdirSync(stage,{mode:0o700});
    const {addStagedMcpToPackage}=await import(pathToFileURL(join(release,'stage-mcp-prod.mjs')));
    const {activationPlan}=await import(pathToFileURL(join(release,'mcp-activation-plan.mjs')));
    addStagedMcpToPackage(stage);
    const issuerCfg=join(stage,'issuer.wrangler.jsonc'),serverCfg=join(stage,'server.wrangler.jsonc');
    const json=p=>JSON.parse(readFileSync(p,'utf8'));
    const frontend={environment:'prod',projectId:'roteiva-web-prod',apiOrigin:'https://api.roteiva.com',mcpEnabled:true};
    const enabled=activationPlan({target,frontend,api:cfg.env.prod,issuer:json(issuerCfg),server:json(serverCfg)});
    cfg.env.prod=enabled.api;
    writeFileSync(issuerCfg,JSON.stringify(enabled.issuer,null,2)+'\n');
    writeFileSync(serverCfg,JSON.stringify(enabled.server,null,2)+'\n');
  }
  writeFileSync(join(output,'api','wrangler.jsonc'),JSON.stringify({...cfg,main:'worker.js'},null,2)+'\n',
    {flag:'wx',mode:0o600});
  return output;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [target,sourceSha,destinationParent]=process.argv.slice(2);
 assert.equal(process.argv.length,5);
 stageCloudflareScope({sourceRoot:process.cwd(),output:join(destinationParent,'cloudflare'),destinationParent,target,sourceSha}).catch(()=>{
  console.error('Offline Cloudflare scoped staging stopped. No provider action.');process.exitCode=1;
 });
}
