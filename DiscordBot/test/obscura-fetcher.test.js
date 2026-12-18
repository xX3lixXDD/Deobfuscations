'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {fetchLoader}=require('../src/obscura-fetcher');

test('Fetcher launcher creates private config and validates the payload artifact',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'obscura-fetch-test-'));
  await fs.chmod(dir,0o700);t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let captured;
  const payload=Buffer.from('return true\\n');
  const result=await fetchLoader('https://api.obscuravm.com/scripts/123456',{dir,scriptKey:'test-key',maxBytes:1024,
    env:{PATH:'/usr/bin',OBSCURA_JOB_ID:'job',OBSCURA_FAILURE_SUFFIX:'failure',OBSCURA_UID:'42'},
    run:async(command,args,options)=>{
      captured={command,args,options};
      const output=args[args.indexOf('--output')+1];
      await fs.mkdir(output,{recursive:true});
      await fs.writeFile(path.join(output,'payload.lua'),payload);
      await fs.writeFile(path.join(output,'manifest.json'),JSON.stringify({payload:'payload.lua',files:{'payload.lua':{bytes:payload.length}},transport:{page_count:2}}));
      return {stdout:'fetch complete',stderr:'',code:0};
    }});
  assert.deepEqual(result.buffer,payload);
  assert.equal(result.manifest.transport.page_count,2);
  assert.ok(captured.args.includes('--script-key'));
  assert.ok(captured.args.includes('test-key'));
  assert.equal(captured.options.env.PYTHONPATH,'');
  const configPath=path.join(dir,'obscura-runtime.json');
  const config=JSON.parse(await fs.readFile(configPath,'utf8'));
  assert.equal(config.profile.uid,'42');
  assert.equal(config.page_context.job,'job');
  assert.equal((await fs.stat(configPath)).mode&0o077,0);
});

test('Fetcher launcher uses payload-only mode unless authenticated page context is configured',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'obscura-fetch-offline-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let argsSeen;
  const payload=Buffer.from('return true');
  await fetchLoader('https://api.obscuravm.com/scripts/123456',{dir,maxBytes:1024,env:{},run:async(_cmd,args)=>{
    argsSeen=args;const output=args[args.indexOf('--output')+1];await fs.mkdir(output,{recursive:true});
    await fs.writeFile(path.join(output,'payload.lua'),payload);await fs.writeFile(path.join(output,'manifest.json'),JSON.stringify({payload:'payload.lua',files:{'payload.lua':{bytes:payload.length}}}));
    return {stdout:'',stderr:'',code:0};
  }});
  assert.ok(argsSeen.includes('--payload-only'));
});
