import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const partitions = { development:'roteiva-web-dev', production:'roteiva-web-prod' };
const requiredForDirect = [
  'firebasehosting.sites.get',
  'firebasehosting.sites.update',
  'datastore.indexes.list',
  'datastore.indexes.create',
  'firebaserules.releases.get',
  'firebaserules.releases.create',
  'firebaserules.releases.update',
  'firebaserules.rulesets.get',
  'firebaserules.rulesets.create'
];
const boundary = [...requiredForDirect, 'datastore.indexes.delete', 'datastore.indexes.update'];

export async function verifyDirectFirebaseIdentity({ target, projectId, accessToken, request = fetch }) {
  assert.ok(Object.hasOwn(partitions,target) && partitions[target]===projectId && accessToken,
    'Unexpected Firebase target, project or credential');
  const grant = async project => {
    const response=await request('https://cloudresourcemanager.googleapis.com/v1/projects/'+project+':testIamPermissions',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
      body:JSON.stringify({permissions:boundary}),
    });
    assert.ok(response.ok,'Firebase permissions check failed (HTTP '+response.status+')');
    const granted=(await response.json()).permissions??[];
    assert.ok(Array.isArray(granted) && granted.every(permission=>boundary.includes(permission)), 'Unexpected Firebase permission response');
    return new Set(granted);
  };
  const other=Object.values(partitions).find(value=>value!==projectId);
  const [current,foreign]=await Promise.all([grant(projectId),grant(other)]);
  assert.equal(foreign.size,0,'Firebase identity has read or write permissions for the other release environment');
  const missing=requiredForDirect.filter(permission=>!current.has(permission));
  assert.ok(!missing.length,'Missing Firebase direct release permissions: '+missing.join(', '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {TARGET:target,FIREBASE_PROJECT_ID:projectId,ACCESS_TOKEN:accessToken}=process.env;
  verifyDirectFirebaseIdentity({target,projectId,accessToken}).then(()=>{
    console.log('Verified existing Firebase direct-release permissions and isolation.');
  }).catch(error=>{console.error(error.message);process.exitCode=1;});
}
