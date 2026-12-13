import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { checkDevControllerContext, verifyDevSourceAdmission } from './verify-dev-source-admission.mjs';

const CONTROLLER='EwertonMendes/roteiva-deploy';
const SOURCE='EwertonMendes/roteiva-web';
const STEPS='reviewed-master-dev';
const sha=/^[a-f0-9]{40}$/;
const id=/^[1-9][0-9]{0,14}$/;
const confirm='VERIFY ROTEIVA WEB PROD SOURCE ONLY';

// Source CI policy is deliberately the same checks-only owner/master policy
// as DEV, not a DEV environment receipt. This produces no release authority.
export async function verifyProdSourceAdmission({env,controllerApi,sourceApi}) {
  checkDevControllerContext(env);
  assert.equal(env.GITHUB_ACTOR,'EwertonMendes');
  assert.equal(env.GITHUB_RUN_ATTEMPT,'1');
  assert.equal(env.GITHUB_WORKFLOW_REF,CONTROLLER+'/.github/workflows/web-prod-source-admission.yml@refs/heads/master');
  assert.equal(env.GITHUB_WORKFLOW_SHA,env.GITHUB_SHA);
  assert.equal(env.EXPECTED_CONTROLLER_SHA,env.GITHUB_SHA);
  assert.equal(env.CONFIRMATION,confirm);
  assert.match(env.SOURCE_SHA??'',sha);
  assert.match(env.SOURCE_CI_RUN_ID??'',id);
  assert.match(env.SOURCE_CI_ATTEMPT??'',id);
  assert.match(env.GITHUB_RUN_ID??'',id);
  assert.ok(!env.CLOUDFLARE_API_TOKEN&&!env.GOOGLE_APPLICATION_CREDENTIALS&&!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
    'This admission must not receive provider credentials');

  const current=async()=>assert.equal((await controllerApi('/git/ref/heads/master')).object?.sha,env.GITHUB_SHA,
    'Controller master moved since this exact admission');
  await current();
  const source=await verifyDevSourceAdmission({
    sourceApi,mode:STEPS,sourceSha:env.SOURCE_SHA,expectedMaster:env.SOURCE_SHA,runId:env.SOURCE_CI_RUN_ID,
  });
  assert.equal(source.attempt,Number(env.SOURCE_CI_ATTEMPT),'Owner checked a different source CI attempt');
  assert.equal(source.gitRef,'refs/heads/master');
  await current();
  assert.equal((await sourceApi('/git/ref/heads/master')).object?.sha,source.sourceSha,'Source master changed');
  const proof={schema:1,disposition:'verification-only-no-provider-authority',target:'prod',
    controllerSha:env.GITHUB_SHA,controllerRunId:env.GITHUB_RUN_ID,
    sourceSha:source.sourceSha,sourceGitRef:source.gitRef,sourceCiRunId:source.runId,
    sourceCiAttempt:source.attempt,sourceCiJob:source.sourceJob};
  return Object.freeze({...proof,digest:createHash('sha256').update(JSON.stringify(proof)).digest('hex')});
}

function api(repo,token) {
  assert.ok(typeof token==='string'&&token.length>0,'Missing authorized GitHub read credential');
  return async(path)=>{
    const response=await fetch('https://api.github.com/repos/'+repo+path,{
      method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(18000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},
    });
    assert.ok(response.ok,'GitHub protected source admission read failed: HTTP '+response.status);
    return response.json();
  };
}
if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const env=process.env;
  verifyProdSourceAdmission({env,controllerApi:api(CONTROLLER,env.GH_TOKEN),sourceApi:api(SOURCE,env.SOURCE_READ_TOKEN)})
    .then(proof=>console.log('ROTEIVA_WEB_PROD_SOURCE_ADMISSION_V1 '+JSON.stringify(proof)))
    .catch(()=>{console.error('Production source admission did not establish exact owner/master checks. No provider changes attempted.');process.exitCode=1;});
}
