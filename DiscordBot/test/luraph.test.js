'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {runLuraph, preserved, breakStatements} = require('../src/luraph');
const {runLarpcorrupt147} = require('../src/luraph-larpcorrupt');
const {parseCommand} = require('../src/commands');
const {tryArchive148} = require('../src/luraph-archive');
const header = '-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\n';
const fixture = header + 'local x=[=[LPH!abcde]=];local url="https://example.org/x";return function() return x,loadstring(game:HttpGet(url))() end\n';

test('Luraph command is registered', () => assert.equal(parseCommand('.lph').tool.key, 'luraph'));
test('.lurp panel command accepts a URL source', () => {
  const parsed = parseCommand('.lurp https://example.org/sample.lua');
  assert.equal(parsed.tool.key, 'luraph');
  assert.equal(parsed.remainder, 'https://example.org/sample.lua');
});
test('v14.8 archive stages the complete engine and requires the sandbox result marker', async t => {
  if (process.platform !== 'linux') return t.skip('Linux sandbox worker is required');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-v148-archive-'));
  try {
    const calls=[];
    const runProcess=async (executable,args,options)=>{
      calls.push({executable,args,options});
      if (executable==='/usr/bin/python3.11') {
        assert.equal(args[2],'14.8'); assert.ok(!args.includes('--unconfined'));
        for (const file of ['engine/deob.py','engine/obfuscators/luraph_v14_8/driver.py','engine/bin/luau','engine/bin/luau-ast'])
          assert.ok(await fs.stat(path.join(options.cwd,file)));
        await fs.writeFile(path.join(options.cwd,'result.luau'),'-- 4 statements recorded\nprint("sample")\n');
        return {stderr:'LURAPH_SANDBOX_READY\nLURAPH_RESULT_KIND=trace\n[*] run status: script error: Script:3: No key provided or invalid\n'};
      }
      assert.equal(executable,'/usr/bin/prlimit');
      assert.ok(options.input.includes('return { mode = "behavior_trace", report = {'));
      assert.ok(options.input.includes('-- 4 statements recorded'));
      return {stdout:'OK\n'};
    };
    const result=await tryArchive148('-- v14.8 sample',dir,{archiveSandboxed:true,archiveRunProcess:runProcess});
    assert.equal(result.partial,true); assert.equal(result.trace,true); assert.equal(result.runtimeIssue,'missing_or_invalid_key');
    assert.match(result.bytes.toString(),/Behavior trace.*NOT recovered source/);
    assert.equal(calls.length,2);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('selected Luraph v14.8 routes only through the isolated engine and stays explicitly partial', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-v148-test-'));
  try {
    const input=path.join(dir,'in.lua'), output=path.join(dir,'out.lua');
    await fs.writeFile(input,'-- This file was protected using Luraph Obfuscator v14.8 [https://lura.ph/]\nreturn true');
    let called=false;
    const result=await runLuraph(input,output,{luraphVersion:'14.8',tryArchive148:async(source,work,options)=>{
      called=true; assert.ok(source.includes('v14.8')); assert.equal(options.archiveSandboxed,true);
      return {bytes:Buffer.from('-- Behavior trace from a simulated run; NOT recovered source.\nreturn true'),trace:true,partial:true};
    }});
    assert.equal(called,true); assert.equal(result.luraphVersion,'14.8');
    assert.equal(result.luraphSandboxed,true); assert.equal(result.luraphMode,'behavior_trace');
    assert.equal(result.completeness,'not-established');
    assert.match(await fs.readFile(output,'utf8'),/NOT recovered source/);
    await assert.rejects(runLuraph(input,path.join(dir,'failed.lua'),{luraphVersion:'14.8',tryArchive148:async()=>null}));
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('selected Luraph v15.0 is routed to the existing sandbox runner', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-v15-test-'));
  try {
    const input = path.join(dir, 'in'), output = path.join(dir, 'out');
    await fs.writeFile(input, '-- This file was protected using Luraph Obfuscator v15.0\nreturn true');
    let called = false;
    const result = await runLuraph(input, output, {luraphVersion:'15.0', runLuraphV15:async bytes => {
      called = true; assert.ok(bytes.toString().startsWith('-- This file'));
      return {bytes:Buffer.from('partial candidate'), mode:'partial_candidate', version:'15.0', sandboxed:true, completeness:'partial'};
    }});
    assert.equal(called, true);
    assert.equal(result.luraphVersion, '15.0');
    assert.equal(result.luraphSandboxed, true);
    assert.equal(await fs.readFile(output, 'utf8'), 'partial candidate');
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
});
test('formatting checks preserve URLs and LPH blocks', () => {
  assert.equal(preserved(fixture, fixture.replace(';local url', ';\nlocal url')), true);
  assert.equal(preserved(fixture, fixture.replace('example.org', 'other.org')), false);
  assert.equal(preserved(fixture, fixture.replace('LPH!abcde', 'LPH!ABCDE')), false);
});
test('formatter produces only verified formatted wrapper, retaining links and payload', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-test-'));
  try {
    const input = path.join(dir,'in'), output = path.join(dir,'out'); await fs.writeFile(input, fixture);
    const result = await runLuraph(input, output);
    assert.equal(result.luraphMode, 'formatted_wrapper');
    const text = await fs.readFile(output, 'utf8');
    assert.ok(text.includes('LPH!abcde')); assert.ok(text.includes('https://example.org/x'));
    assert.match(text, /loadstring\(game:HttpGet\(url\)\)\(\)/);
    assert.match(text, /local url =/); assert.doesNotMatch(text, /^PK/);
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
});
test('failed or unsafe formatter and syntax checker leave input unchanged', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-test-'));
  try {
    const input = path.join(dir,'in'); await fs.writeFile(input, fixture);
    for (const [i, options] of [
      {runProcess:async()=>{throw Error('fail');}},
      {runProcess:async()=>({stdout: fixture.replace('example.org','evil.org')})},
      {runProcess:async()=>({stdout: fixture.replace('LPH!abcde','LPH!xxxxx')})},
    ].entries()) {
      const output=path.join(dir,'out'+i), result=await runLuraph(input,output,options);
      assert.equal(result.luraphMode,'unchanged'); assert.equal(await fs.readFile(output,'utf8'),fixture);
    }
    await assert.rejects(runLuraph(input, input));
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
});
test('larpcorrupt v14.7 adapter stages the engine and invokes only the fail-closed sandbox', async t => {
  if (process.platform !== 'linux') return t.skip('Linux sandbox is required');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-alt-runner-'));
  try {
    const calls=[];
    let nextOutput='return true\n';
    const runProcess=async (executable,args,options)=>{
      calls.push({executable,args,options});
      if (executable === '/usr/bin/python3.11') {
        assert.equal(args[2], '14.7-larpcorrupt');
        assert.ok(!args.includes('--unconfined'));
        assert.ok(!args.includes('--bounded-lift'));
        assert.match(await fs.readFile(path.join(__dirname,'../src/luraph-sandbox.py'),'utf8'),/--trace-fallback/);
        await fs.writeFile(path.join(options.cwd,'result.luau'),nextOutput);
        return {stderr:'LURAPH_ALT_SANDBOX_READY\n'};
      }
      assert.equal(executable,'/usr/bin/prlimit');
      return {stdout:'OK\n'};
    };
    const result=await runLarpcorrupt147(Buffer.from(header+'return true'),{tmpDir:dir,runProcess});
    assert.equal(result.sandboxed,true);
    assert.equal(result.version,'14.7');
    assert.match(result.bytes.toString(),/completeness and behavior are unverified/);
    nextOutput='-- 2 statements recorded\nprint("ok")\n';
    const trace=await runLarpcorrupt147(Buffer.from(header+'return true'),{tmpDir:dir,runProcess});
    assert.equal(trace.mode,'behavior_trace');
    assert.equal(trace.completeness,'trace-only');
    assert.match(trace.bytes.toString(),/NOT recovered source/);
    assert.equal(calls.length,4);
    nextOutput='-- 0 statements recorded\n-- run status: finished\n';
    await assert.rejects(runLarpcorrupt147(Buffer.from(header+'return true'),{tmpDir:dir,runProcess}), error=>error.code==='LURAPH_ALT_NO_OUTPUT');
    assert.equal(calls.length,6);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('14.7 is routed to the sandboxed larpcorrupt runner and labelled unverified', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-alt-backend-'));
  try {
    const input=path.join(dir,'in'); await fs.writeFile(input,header+'-- LPH'+ 'x'.repeat(1100)+'\nreturn 1');
    const candidate=Buffer.from('return function() error("devirt: unresolved") end');
    let called = false;
    const result=await runLuraph(input,path.join(dir,'out'),{luraphVersion:'14.7',tryArchive147:async()=>null,runLarpcorrupt147:async bytes=>{
      called=true; assert.ok(bytes.toString().startsWith(header));
      return {bytes:candidate,mode:'partial_candidate',sandboxed:true,completeness:'partial'};
    }});
    assert.equal(called,true);
    assert.equal(result.luraphMode,'partial_candidate');
    assert.equal(result.luraphSandboxed,true);
    assert.equal(result.completeness,'partial');
    assert.deepEqual(await fs.readFile(result.outputPath),candidate);
    await assert.rejects(runLuraph(input,path.join(dir,'failed'),{luraphVersion:'14.7',tryArchive147:async()=>null,runLarpcorrupt147:async()=>{throw Error('sandbox unavailable')}}));
    await fs.writeFile(input,(header+'-- LPH'+ 'x'.repeat(1100)+'\nreturn 1').replace('v14.7','v14.3'));
    let called143 = false;
    const older = await runLuraph(input,path.join(dir,'older'),{tryArchive143:async()=>{called143=true;return {bytes:candidate,partial:true}}});
    assert.equal(called143,true); assert.equal(older.luraphMode,'partial_candidate'); assert.equal(older.luraphVersion,'14.3');
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('14.3 uses the same safe fallback and never claims source recovery', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lph143-'));
  try {
    const input=path.join(dir,'in'), output=path.join(dir,'out');
    const source=fixture.replace('v14.7', 'v14.3');
    await fs.writeFile(input, source);
    const result=await runLuraph(input, output, {paths:{styluaExecutable:'/not/installed'}});
    assert.equal(result.luraphVersion, '14.3');
    assert.equal(result.luraphMode, 'formatted_wrapper');
    assert.equal(result.inspectionOnly, true);
    assert.equal(await fs.readFile(output, 'utf8'), breakStatements(source));
    const unknown=path.join(dir,'unknown'), unknownOut=path.join(dir,'unknown-out');
    await fs.writeFile(unknown,source.replace('v14.3','v14.30'));
    const rejected=await runLuraph(unknown,unknownOut);
    assert.equal(rejected.luraphVersion,null);
    assert.equal(rejected.luraphMode,'unchanged');
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('unknown source remains unchanged and binary input is rejected', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lph-test-'));
  try {
    const input=path.join(dir,'in'), output=path.join(dir,'out');
    await fs.writeFile(input,'print("hello")'); const result=await runLuraph(input,output);
    assert.equal(result.luraphMode,'unchanged'); assert.equal(await fs.readFile(output,'utf8'),'print("hello")');
    await fs.writeFile(input,Buffer.from([0xff,0,1])); await assert.rejects(runLuraph(input,path.join(dir,'binary')));
  } finally { await fs.rm(dir, {recursive:true, force:true}); }
});

test('safe layout adds only newlines outside literals and comments', () => {
  const source = '-- line; ignored\nlocal a="x;y";local b=[=[long;literal]=];-- comment;\nreturn a,b';
  const result = breakStatements(source);
  assert.equal(result, '-- line; ignored\nlocal a="x;y";\nlocal b=[=[long;literal]=];\n-- comment;\nreturn a,b');
  assert.equal(breakStatements('local x=`hello;{value}`;return x'), null);
  assert.equal(breakStatements('local x=[=[bad;'), null);
  assert.equal(breakStatements('local a="unterminated;'), null);
  assert.equal(breakStatements('--[==[comment;]==]\nlocal a=1;return a'), '--[==[comment;]==]\nlocal a=1;\nreturn a');
  assert.equal(breakStatements('local a="escaped\\\";inside";return a'), 'local a="escaped\\\";inside";\nreturn a');
});

test('layout fallback rejects invalid syntax instead of producing a candidate', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-invalid-'));
  try {
    const input=path.join(dir,'in'),output=path.join(dir,'out'), invalid=header+'local x=;return x';
    await fs.writeFile(input,invalid);
    const result=await runLuraph(input,output,{paths:{styluaExecutable:'/not/installed'}});
    assert.equal(result.luraphMode,'unchanged');
    assert.equal(await fs.readFile(output,'utf8'),invalid);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
test('when StyLua is absent, syntax-checked whitespace-only layout is delivered', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-test-'));
  try {
    const input=path.join(dir,'in'),output=path.join(dir,'out'); await fs.writeFile(input,fixture);
    const result=await runLuraph(input,output,{paths:{styluaExecutable:'/not/installed'}});
    assert.equal(result.luraphMode,'formatted_wrapper');
    assert.equal(await fs.readFile(output,'utf8'),breakStatements(fixture));
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('large protected input can use syntax-checked layout without the expensive formatter', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-large-'));
  try {
    const input=path.join(dir,'in'),output=path.join(dir,'out');
    const source=header+'--[=['+'x'.repeat(525000)+']=]\nlocal url="https://example.org/lib";return url';
    await fs.writeFile(input,source);
    const result=await runLuraph(input,output,{timeoutMs:5000});
    assert.equal(result.luraphMode,'formatted_wrapper');
    assert.equal(await fs.readFile(output,'utf8'),breakStatements(source));
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
