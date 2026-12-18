'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {runLuraph, preserved, breakStatements} = require('../src/luraph');
const {parseCommand} = require('../src/commands');
const header = '-- This file was protected using Luraph Obfuscator v14.7 [https://lura.ph/]\n';
const fixture = header + 'local x=[=[LPH!abcde]=];local url="https://example.org/x";return function() return x,loadstring(game:HttpGet(url))() end\n';

test('Luraph commands support both .lph and the .lurp alias', () => {
  assert.equal(parseCommand('.lph').tool.key, 'luraph');
  assert.equal(parseCommand('.lurp').tool.key, 'luraph');
  assert.equal(parseCommand('.lurp https://example.org/sample.lua').remainder, 'https://example.org/sample.lua');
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
test('14.7 returns isolated partial candidate and falls back if the backend fails', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lph-backend-'));
  try {
    const input=path.join(dir,'in'); await fs.writeFile(input,header+'-- LPH'+ 'x'.repeat(1100)+'\nreturn 1');
    const candidate=Buffer.from('return function() error("devirt: unresolved") end');
    const result=await runLuraph(input,path.join(dir,'out'),{tryArchive147:async()=>({bytes:candidate,partial:true})});
    assert.equal(result.luraphMode,'partial_candidate');
    assert.deepEqual(await fs.readFile(result.outputPath),candidate);
    const fallback=await runLuraph(input,path.join(dir,'fallback'),{tryArchive147:async()=>{throw Error('unavailable')}});
    assert.notEqual(fallback.luraphMode,'partial_candidate');
    await fs.writeFile(input,(header+'-- LPH'+ 'x'.repeat(1100)+'\nreturn 1').replace('v14.7','v14.3'));
    let called = false;
    const older = await runLuraph(input,path.join(dir,'older'),{tryArchive143:async()=>{called=true;return {bytes:candidate,partial:true}}});
    assert.equal(called,true); assert.equal(older.luraphMode,'partial_candidate'); assert.equal(older.luraphVersion,'14.3');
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
