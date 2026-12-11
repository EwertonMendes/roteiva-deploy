import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const workers=[
  {display:'issuer',name:'roteiva-mcp-issuer-prod'},
  {display:'server',name:'roteiva-mcp-prod'}
];

export function stagedMcpWorkers({releasePath,readFile=path=>readFileSync(path,'utf8')}) {
  const directory=join(releasePath,'mcp');
  return workers.map(w=>{
    const configPath=join(directory,w.display+'.wrangler.jsonc');
    const main=w.display+'.worker.js';
    const config=JSON.parse(readFile(configPath));
    assert.equal(config.name,w.name);
    assert.equal(config.main,main);
    assert.equal(config.workers_dev,false);
    assert.equal(config.preview_urls,false);
    assert.equal(config.vars?.ENVIRONMENT,'prod');
    assert.equal(config.vars?.ROTEIVA_MCP_ENABLED,'false');
    for(const key of ['routes','route','triggers','env','assets']) assert.ok(!(key in config),'Unexpected staged MCP exposure');
    return {configPath,entry:join(directory,main),config};
  });
}
