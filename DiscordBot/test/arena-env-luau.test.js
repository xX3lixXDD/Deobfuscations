'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {dumpEnvironment} = require('../src/dumper');
const {runDump} = require('../src/tools');

// When configured, execute trusted assertions on the official Luau CLI as
// well as luau-web. No uploaded or arbitrary protected input is run here.
async function executeLuau(source) {
  const {LuauState} = await import('luau-web');
  const state = await LuauState.createAsync();
  try { await state.loadstring(source, '=assertions', true)(); } finally { state.destroy(); }
  if (process.env.LUAU_EXECUTABLE) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arena-official-luau-'));
    try {
      const file=path.join(dir,'test.luau'); fs.writeFileSync(file,source);
      const result=spawnSync(process.env.LUAU_EXECUTABLE,[file],{encoding:'utf8',timeout:15000});
      assert.equal(result.status,0,result.stderr || result.stdout);
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  }
}

test('.dump retries the supplied anti-logger sample using the Luau environment', {timeout:20000}, async t => {
  const input=path.resolve(__dirname,'../../Env/examples/anti-logger/input.lua');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dump-antitamper-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const output=path.join(dir,'result.luau');
  const result=await runDump(input,output,{timeoutMs:12000});
  assert.equal(result.recoveredFrom,'luau-logger');
  assert.equal(result.stats.diagnostics.status,'completed');
  assert.equal(result.stats.diagnostics.compat,true);
  assert.equal(result.stats.diagnostics.compatRetry,true);
  const text=fs.readFileSync(output,'utf8');
  assert.match(text,/legacy table iteration failed; retried/);
  assert.match(text,/-- \| -- Runtime:.*for iterator/);
  assert.match(text,/COMPAT: debug.info reports selected simulated functions as native/);
  assert.match(text,/print\("Clean execution!"\)/);
  assert.doesNotMatch(text,/print\("larp > skid"\)/);
});

test('.dump --compat is bounded, optional and keeps normal debug info for target functions', {timeout:20000}, async () => {
  const sample=fs.readFileSync(path.resolve(__dirname,'../../Env/examples/anti-logger/input.lua'),'utf8');
  // The sample is a detector: when it recognises an instrumented environment it
  // calls spam(), which spins forever and lands on the injected loop budget.
  // The environment now reports native metadata for its own facades and keeps
  // its instrumentation names out of the global table, so the same detector
  // reports a clean run. Both outcomes matter: the loop bound is asserted
  // separately, the clean report is the point of this test.
  const detected=await dumpEnvironment(sample,{runtime:'luau',timeoutMs:1200});
  assert.equal(detected.stats.diagnostics.status,'completed');
  assert.match(detected.source,/Clean execution!/);
  assert.doesNotMatch(detected.source,/larp > skid/);
  const bounded=await dumpEnvironment('while true do end',{runtime:'luau',timeoutMs:3000});
  assert.equal(bounded.stats.diagnostics.status,'loop_budget');
  assert.match(bounded.source,/loop budget|output limit|limit reached/);
  assert.ok(bounded.source.length<8*1024*1024);
  const result=await dumpEnvironment(sample,{compat:true,timeoutMs:10000});
  assert.equal(result.stats.diagnostics.compat,true);
  assert.match(result.source,/print\("Clean execution!"\)/);
  const ordinary=await dumpEnvironment('local f=function() end; print(debug.info(f,"s")); print(debug.info(getfenv,"snl"))',{compat:true,timeoutMs:10000});
  assert.match(ordinary.source,/print\("target"\)/);
  assert.match(ordinary.source,/print\("\[C\]", "getfenv", -1\)/);
  // A dynamic chunk has no insertion point, so this remains a wall-clock
  // timeout rather than a bounded partial trace.
  // With injection off there is no in-VM bound at all, so this is a wall-clock
  // timeout; the only honest observable is the guard record itself.
  await assert.rejects(dumpEnvironment('local n=0; while true do n=n+1 end',{compat:true,timeoutMs:1200,loopGuard:false}),{code:'ETIMEDOUT'});
  await assert.rejects(dumpEnvironment('print(1)',{runtime:'legacy',compat:true,timeoutMs:10000}), {code:'DUMPER_OPTION_UNSUPPORTED'});
});

test('the environment does not advertise itself to an anti-dumper detector', {timeout:20000}, async () => {
  // Env/examples/obscura-guard-probe reads what such a guard reads: the keys of
  // getgenv(), the source debug.info reports for builtins, and the type of
  // executor functions. None of those may name this environment.
  const probe=fs.readFileSync(path.resolve(__dirname,'../../Env/examples/obscura-guard-probe/input.luau'),'utf8');
  const result=await dumpEnvironment(probe,{runtime:'luau',timeoutMs:10000});
  assert.equal(result.stats.diagnostics.status,'completed');
  assert.match(result.source,/suspicious keys: none/);
  for (const name of ['print','getgenv','HttpGet']) {
    assert.match(result.source,new RegExp(`${name}=\\[C\\]`),`${name} must look native`);
  }
  assert.doesNotMatch(result.source,/ArenaEnvProxy|arena-env/);
});

test('explicit legacy does not retry and a failed Luau retry retains the legacy trace', {timeout:12000}, async () => {
  const source='print("before"); for _,v in {1} do while true do end end';
  const legacy=await dumpEnvironment(source,{runtime:'legacy',timeoutMs:3000});
  assert.equal(legacy.recoveredFrom,'logger');
  assert.match(legacy.source,/for iterator/);
  assert.equal(legacy.stats.loopGuard.instrumented,true);
  // The implicit path retries the Luau-iteration incompatibility, but a
  // bounded loop no longer lets the retry reach the timeout; the legacy
  // evidence is still carried over as inert comments.
  const retry=await dumpEnvironment(source,{timeoutMs:2500});
  assert.equal(retry.recoveredFrom,'luau-logger');
  assert.match(retry.source,/previous legacy trace/);
  assert.match(retry.source,/for iterator/);
  assert.equal(retry.stats.diagnostics.compatRetry,true);
});

test('a bounded trace reports observationComplete false and why it stopped', {timeout:12000}, async () => {
  const r=await dumpEnvironment('local n=0; while true do n=n+1 end',{runtime:'luau',trace:true,timeoutMs:1500});
  const doc=JSON.parse(r.source);
  assert.equal(doc.partial,true);
  assert.equal(doc.observationComplete,false);
  assert.equal(doc.cutoffReason,'loop-budget');
  assert.equal(doc.trace.complete,false);
  assert.equal(doc.diagnostics.status,'loop_budget');
  assert.ok(doc.trace.counts.loopGuardCalls>0);
});

test('compatibility is applied to synthetic callback workers and structured trace', {timeout:12000}, async () => {
  const result=await dumpEnvironment('local b=Instance.new("TextButton"); b.Activated:Connect(function() print(debug.info(getfenv,"s")) end)',
                                    {compat:true,exploreEvents:true,trace:true,timeoutMs:10000});
  const doc=JSON.parse(result.source);
  assert.equal(doc.diagnostics.compat,true);
  assert.equal(doc.scenarios.length,1);
  assert.match(doc.scenarios[0].trace,/print\("\[C\]"\)/);
});

test('Luau-only syntax automatically executes on a genuine Luau VM', async () => {
  const source='local x: number = 3; x += 4; local s = `value={x}`; print(s, x, nil); return x, false, nil';
  const r=await dumpEnvironment(source,{timeoutMs:10000});
  assert.equal(r.recoveredFrom,'luau-logger'); assert.equal(r.runtime,'luau-web');
  assert.match(r.source,/print\("value=7", 7, nil\)/); assert.match(r.source,/return 7, false, nil/);
  await executeLuau(`local a={}\nlocal function print(...) a[#a+1]=table.pack(...) end\nlocal function f()\n${r.source}\nend\nlocal b=table.pack(f()); assert(a[1].n==3 and a[1][1]=='value=7' and a[1][3]==nil); assert(b.n==3 and b[1]==7 and b[2]==false and b[3]==nil)`);
});

test('closures, upvalues, variadics, pcall, coroutine yields and multiple returns match a direct Luau reference', async () => {
  const source=`local n: number = 0
local function increment(...) n += 1; return n, ... end
local ok,a,b,c = pcall(increment, false, nil)
local co = coroutine.create(function(...) local z = increment(...); coroutine.yield(z, nil, false); return n end)
local s,v,w,z = coroutine.resume(co, 3, nil)
local done,last = coroutine.resume(co)
print(ok,a,b,c,s,v,w,z,done,last,n)
return increment(false,nil)`;
  const r=await dumpEnvironment(source,{runtime:'luau',timeoutMs:10000});
  const harness=`local calls={}\nlocal function print(...) calls[#calls+1]=table.pack(...) end
local function reference()\n${source}\nend
local function dumped()\n${r.source}\nend
local a=table.pack(reference());local first=calls[1];local b=table.pack(dumped());local second=calls[2]
assert(first.n==second.n and a.n==b.n)
for i=1,first.n do assert(first[i]==second[i], 'print '..i) end
for i=1,a.n do assert(a[i]==b[i], 'return '..i) end`;
  await executeLuau(harness);
});

test('Luau table graphs keep cycles, aliases and table keys without invoking metatables', async () => {
  const source=`local hits: number=0
local k,child={}, {value=false}
local t=setmetatable({key=k,a=child,b=child}, {__index=function() hits+=1 end})
t.self=t;t[k]=t
print(t); print(hits)`;
  const r=await dumpEnvironment(source,{runtime:'luau',timeoutMs:10000});
  assert.match(r.source,/metatable not captured/);
  await executeLuau(`local calls={}\nlocal function print(...) calls[#calls+1]=table.pack(...) end\n${r.source}\nlocal t=calls[1][1];assert(t.self==t and t.a==t.b and t.a.value==false and t[t.key]==t and calls[2][1]==0)`);
});

test('mock Roblox values are labelled, services retain identity and callbacks are not fired', async () => {
  const source=`local players=game:GetService('Players')
local same=players==game:GetService('Players')
local p=Instance.new('Part'); p.Name='Box'; p.Parent=nil
local v=Vector3.new(1,2,3)
players.PlayerAdded:Connect(function() print('not fired') end)
print(same,players.Name,p.Name,p.Parent,typeof(p),typeof(v),v.X,v.Y,v.Z)`;
  const r=await dumpEnvironment(source,{runtime:'luau',timeoutMs:10000});
  assert.match(r.source,/Roblox values and proxy returns are simulated/);
  assert.match(r.source,/simulated instance/); assert.match(r.source,/simulated return/);
  assert.match(r.source,/function body not captured/); assert.doesNotMatch(r.source,/print\("not fired"\)/);
  assert.match(r.source,/print\(true, "Players", "Box", nil, "Instance", "Vector3", 1, 2, 3\)/);
  const {LuauState}=await import('luau-web');const state=await LuauState.createAsync();
  try{state.loadstring(r.source,'=mock-output',true);}finally{state.destroy();}
});

test('simulated task execution preserves arguments and labels scheduling', async () => {
  const r=await dumpEnvironment('task.spawn(function(...) print(select("#",...),...) end,false,nil,3,nil)',{runtime:'luau',timeoutMs:10000});
  assert.match(r.source,/simulated task\.spawn runs immediately/);
  await executeLuau(`local calls={}\nlocal function print(...) calls[#calls+1]=table.pack(...) end\n${r.source}\nlocal t=calls[1];assert(t.n==5 and t[1]==4 and t[2]==false and t[3]==nil and t[4]==3 and t[5]==nil)`);
});

test('structured trace JSON preserves typed observations, sequence, virtual time and disclaimer', async () => {
  const r = await dumpEnvironment(`local p=game:GetService('Players'); p.Name='synthetic'; print(p.Name); return false`, {runtime:'luau', trace:true, timeoutMs:10000});
  const doc = JSON.parse(r.source);
  assert.equal(doc.kind, 'arena-env-trace');
  assert.equal(doc.partial, true);
  assert.match(doc.disclaimer, /not original source/);
  assert.equal(doc.trace.complete, true);
  // A finished run says so explicitly; `partial` still means "not the original
  // program", so both flags are needed and neither replaces the other.
  assert.equal(doc.observationComplete, true);
  assert.equal(doc.cutoffReason, '');
  assert.equal(doc.trace.profile, 'default');
  assert.ok(doc.coverage.call >= 1 && doc.coverage.set >= 1 && doc.coverage.invoke >= 1);
  assert.equal(Object.values(doc.coverage).reduce((sum,n)=>sum+n,0),doc.trace.events.length);
  assert.ok(doc.trace.events.some(e => e.type === 'call' && e.path === 'game:GetService'));
  assert.ok(doc.trace.events.some(e => e.type === 'set' && e.path.endsWith('.Name')));
  assert.ok(doc.trace.events.some(e => e.type === 'invoke' && e.name === 'print'));
  assert.ok(doc.trace.events.every((e, i) => e.sequence === i + 1 && typeof e.time === 'number'));
});

test('named profiles deterministically control synthetic player lists', async () => {
  const source = `local p=game:GetService('Players'); local list=p:GetPlayers(); print(#list,list[1].Name,list[2].Name,list[2].UserId,p.LocalPlayer.Name)`;
  const r = await dumpEnvironment(source, {runtime:'luau', profile:'multiplayer', timeoutMs:10000});
  assert.match(r.source,/print\(3, "LocalPlayer", "ArenaPlayer2", 1002, "LocalPlayer"\)/);
  await assert.rejects(dumpEnvironment(source,{runtime:'luau',profile:'unknown'}),e=>e.code==='DUMPER_OPTION_INVALID');
});

test('empty profile has no synthetic player and future tasks are explicitly left queued', async () => {
  const r = await dumpEnvironment(`local p=game:GetService('Players'); print(#p:GetPlayers(),p.LocalPlayer); task.delay(5,function() print('must not run') end)`, {runtime:'luau',profile:'empty',scheduler:'deterministic',timeoutMs:10000});
  assert.match(r.source,/print\(0, nil\)/);
  assert.match(r.source,/remain queued beyond simulated time; not executed/);
  assert.doesNotMatch(r.source,/print\("must not run"\)/);
});

test('invalid wait numbers cannot corrupt deterministic trace JSON', async () => {
  const r = await dumpEnvironment('task.wait(0/0); print(tick(),os.clock())',{runtime:'luau',scheduler:'deterministic',trace:true,timeoutMs:10000});
  const doc = JSON.parse(r.source);
  assert.equal(doc.trace.complete,true);
  assert.ok(doc.trace.events.every(event => Number.isFinite(event.time)));
});

test('deterministic scheduler advances virtual time and runs queued tasks in due order', async () => {
  const source = `print('epoch',os.time(),os.date('!%Y-%m-%d'))
task.delay(0.1,function() print('delay',tick(),os.clock()) end)
task.defer(function() print('defer',tick(),os.clock()) end)
task.wait(0.05); print('first',tick(),os.clock())
task.wait(0.05); print('second',tick(),os.clock())`;
  const r = await dumpEnvironment(source,{runtime:'luau',scheduler:'deterministic',timeoutMs:10000});
  assert.match(r.source,/deterministic task\.delay queued/);
  assert.match(r.source,/print\("epoch", 1700000000, "2023-11-14"\)/);
  assert.match(r.source,/print\("defer", 1700000000\.05, 0\.050000000000000003\)/);
  assert.match(r.source,/print\("first", 1700000000\.05, 0\.050000000000000003\)/);
  assert.match(r.source,/print\("delay", 1700000000\.0999999, 0\.10000000000000001\)/);
  assert.match(r.source,/print\("second", 1700000000\.0999999, 0\.10000000000000001\)/);
});

test('real Luau parse errors and runtime exceptions are explicit', async () => {
  await assert.rejects(dumpEnvironment('local n: number = = 1',{timeoutMs:10000}),e=>e.code==='SYNTAX_INVALID');
  const r=await dumpEnvironment('local n: number=1; print(n); error("bad\\nline")',{timeoutMs:10000});
  assert.match(r.source,/Runtime error: .*bad line/);
  await executeLuau(`local calls={}\nlocal function print(...) calls[#calls+1]=table.pack(...) end\n${r.source}\nassert(calls[1][1]==1)`);
});

test('the Luau worker is terminated for non-yielding targets', {timeout: 12000}, async () => {
  const start=Date.now();
  // A dynamic chunk has no insertion point, so the wall-clock timeout is the
  // only bound; instrumentable loops are covered by the loop-budget tests.
  await assert.rejects(dumpEnvironment('loadstring("while true do end")()',{timeoutMs:1000}),e=>e.code==='ETIMEDOUT');
  assert.ok(Date.now()-start<8000);
  const next=await dumpEnvironment('local x:number=9; print(x)',{timeoutMs:10000});
  assert.match(next.source,/print\(9\)/);
});

test('Luau workers isolate host APIs and sequential runs', async () => {
  const a=await dumpEnvironment('print(io,package,require,loadstring); sharedMarker=42',{runtime:'luau',timeoutMs:10000});
  assert.match(a.source,/print\(nil, nil, nil, function\(\.\.\.\) --\[\[ function body not captured \]\] end\)/);
  const b=await dumpEnvironment('print(sharedMarker)',{runtime:'luau',timeoutMs:10000}); assert.match(b.source,/print\(nil\)/);
});

test('large Luau traces retain distinct events and bounded table output', async () => {
  const r=await dumpEnvironment('local t={} for i=1,200 do t[i]=i end; for i=1,1000 do print(i) end; print(t)',{runtime:'luau',timeoutMs:10000});
  assert.equal((r.source.match(/print\(/g)||[]).length,1001); assert.match(r.source,/table entries truncated/);
  const {LuauState}=await import('luau-web');const state=await LuauState.createAsync();
  try{state.loadstring(r.source,'=large',true);}finally{state.destroy();}
});

test('bot runDump, standalone CLI and old logger path stay compatible', async (t) => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arena-env-modern-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const input=path.join(dir,'input.luau'), output=path.join(dir,'out.luau');
  fs.writeFileSync(input,'local x: number=2; x+=3; print(x)');
  const result=await runDump(input,output,{timeoutMs:10000}); assert.equal(result.recoveredFrom,'luau-logger');
  assert.match(fs.readFileSync(output,'utf8'),/print\(5\)/);
  const cli=spawnSync(process.execPath,[path.join(__dirname,'../../Env/run.js'),input],{encoding:'utf8',timeout:15000});
  assert.equal(cli.status,0,cli.stderr); assert.match(cli.stdout,/print\(5\)/);
  const env=path.join(__dirname,'../../Env');
  assert.equal(fs.readFileSync(path.join(env,'Kolenv.lua'),'utf8'),fs.readFileSync(path.join(env,'ArenaEnv.lua'),'utf8'));
});

test('shared table identity and nil arity survive within a call and return list', async () => {
  const r=await dumpEnvironment('local t: {[string]: any}={}; t.self=t; print(t,nil,t);return t,nil,t,nil',{timeoutMs:10000});
  await executeLuau(`local calls={}\nlocal function print(...) calls[#calls+1]=table.pack(...) end\nlocal function f()\n${r.source}\nend\nlocal ret=table.pack(f());local p=calls[1];assert(p.n==3 and p[1]==p[3] and p[1].self==p[1]);assert(ret.n==4 and ret[1]==ret[3] and ret[1].self==ret[1] and ret[4]==nil)`);
});

test('bot command supports explicit Luau and legacy runtimes without consuming input', () => {
  const {parseCommand}=require('../src/commands');
  const modern=parseCommand('.dump --luau https://example.org/a.luau');
  assert.equal(modern.runtime,'luau');assert.equal(modern.remainder,'https://example.org/a.luau');
  const legacy=parseCommand('.dump --legacy');assert.equal(legacy.runtime,'legacy');assert.equal(legacy.remainder,'');
  assert.equal(parseCommand('.dump https://example.org/a.lua').runtime,undefined);
  const trace=parseCommand('.dump --trace --profile multiplayer --scheduler deterministic https://example.org/a.luau');
  assert.equal(trace.runtime,'luau');assert.equal(trace.trace,true);assert.equal(trace.profile,'multiplayer');assert.equal(trace.scheduler,'deterministic');
  assert.equal(trace.remainder,'https://example.org/a.luau');
  assert.equal(parseCommand('.dump --profile=empty https://example.org/a.luau').profile,'empty');
  assert.equal(parseCommand('.dump --legacy --trace').kind,'invalid');
  assert.equal(parseCommand('.dump --trace=yes').kind,'invalid');
  assert.equal(parseCommand('.dump --profile').kind,'invalid');
});

test('Luau runtime keeps binary strings and non-finite numbers', async () => {
  const r=await dumpEnvironment('local n: number = 0; print(string.char(0,1,9,10,13,31,34,49,92,127),1.2345678901234567,-0.0,math.huge,-math.huge,0/0)',{timeoutMs:10000});
  await executeLuau(`local calls={}\nlocal function print(...) calls[#calls+1]=table.pack(...) end\n${r.source}\nlocal a=calls[1]; assert(a.n==6 and a[1]==string.char(0,1,9,10,13,31,34,49,92,127));assert(a[2]==1.2345678901234567 and 1/a[3]==-math.huge and a[4]==math.huge and a[5]==-math.huge and a[6]~=a[6])`);
});

test('Luau backend resolves modules in a container-like tools layout', async (t) => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arena-layout-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const tools=path.join(dir,'app','tools','Env');fs.mkdirSync(tools,{recursive:true});
  for(const file of ['luau-dumper.js','luau-child.js','luau-worker.js','luau-runtime.luau','callback-sources.js','profiles.js','profiles.json','executor-profile.js','error-diagnosis.js','luau-name-logger.js']) fs.copyFileSync(path.join(__dirname,'../../Env',file),path.join(tools,file));
  fs.symlinkSync(path.join(__dirname,'../node_modules'),path.join(dir,'app','node_modules'),'dir');
  const proc=spawnSync(process.execPath,['-e',`require(${JSON.stringify(path.join(tools,'luau-dumper.js'))}).dumpLuau('local n:number=4;print(n)',{timeoutMs:10000}).then(r=>console.log(r.source),e=>{console.error(e);process.exitCode=1})`],{cwd:path.join(dir,'app'),encoding:'utf8',timeout:15000});
  assert.equal(proc.status,0,proc.stderr);assert.match(proc.stdout,/print\(4\)/);
});

test('compat protects native-like facades from setfenv while retaining target function environments',async()=>{
 const r=await dumpEnvironment(`local info=debug.info
local ok1=pcall(setfenv,info,{})
local ok2=pcall(setfenv,type,{})
local ok3=pcall(setfenv,setfenv,{})
local ok4=pcall(setfenv,getfenv,{})
local f=function() return sample end
local e={sample=123} local returned=setfenv(f,e)
local g=function() local new={answer=77} setfenv(1,new) return answer end
print('facades',ok1,ok2,ok3,ok4,type(5),debug.info(type,'s'),debug.info(info,'s'))
print('target env',returned==f,f(),g())`,{runtime:'luau',compat:true,timeoutMs:12000});
 assert.equal(r.stats.diagnostics.status,'completed');
 assert.match(r.source,/print\("facades", false, false, false, false, "number", "\[C\]", "\[C\]"\)/);
 assert.match(r.source,/print\("target env", true, 123, 77\)/);
});

test('legacy spawn and wait use the bounded simulated scheduler',async()=>{
 const r=await dumpEnvironment(`spawn(function() print('legacy callback') end)
local elapsed, now=wait(0.25)
print('legacy timing',elapsed,now,tick())
print('invalid spawn',pcall(spawn,1))`,{runtime:'luau',scheduler:'deterministic',timeoutMs:10000});
 assert.equal(r.stats.diagnostics.status,'completed');
 assert.match(r.source,/print\("legacy callback"\)/);
 assert.match(r.source,/print\("legacy timing", 0\.25, 1700000000\.25, 1700000000\.25\)/);
 assert.match(r.source,/print\("invalid spawn", false/);
 assert.match(r.source,/legacy wait uses simulated task timing/);
});

test('tamper loops terminate in both dump runtimes and later jobs remain usable', {timeout:15000}, async()=>{
 // The default path is a bounded partial trace, and a dynamic chunk still hits
 // the wall clock; both must leave later jobs usable.
 for (const runtime of ['legacy','luau']) {
   const bounded=await dumpEnvironment('print("Larp skid"); local n=0; while true do n=n+1 end',{runtime,timeoutMs:1200});
   assert.equal(bounded.stats.loopGuard.instrumented,true);
   if (runtime === 'luau') assert.equal(bounded.stats.diagnostics.status,'loop_budget');
   assert.match(bounded.source,/Larp skid/);
   assert.match(bounded.source,/budget exhausted/);
   const result=await dumpEnvironment('print("after timeout")',{runtime,timeoutMs:4000});
   assert.match(result.source,/after timeout/);
 }
 await assert.rejects(dumpEnvironment('loadstring("while true do end")()',{runtime:'luau',timeoutMs:900}),{code:'ETIMEDOUT'});
});

test('tamper-controlled errors are recorded as untrusted trace data', async()=>{
 for (const runtime of ['legacy','luau']) {
   const result=await dumpEnvironment('error("Larp skid\\n@everyone")',{runtime,timeoutMs:5000});
   assert.match(result.source,/Larp skid/);
 }
});

test('newproxy exists in both runtimes and both agree that it is userdata', async () => {
  // A protected sample allocated its VM state with newproxy and stopped with
  // "attempt to call a nil value" on the Luau runtime, where the builtin was
  // removed. The value stays a simulated userdata, not a real one, but type()
  // and typeof() must not disagree between runtimes: a target branching on
  // `type(x) == "userdata"` would otherwise take different paths.
  const program = [
    'local u = newproxy(true)',
    'local v = newproxy(false)',
    'print("T", type(u), typeof(u), type(v), typeof(v))',
    'print("GM", tostring(getmetatable(v)))',
    'getmetatable(u).__index = function() return 7 end',
    'print("IDX", u.anything)',
  ].join('\n');
  for (const runtime of ['luau', 'legacy']) {
    const result = await dumpEnvironment(program, { runtime, timeoutMs: 8000 });
    assert.doesNotMatch(result.source, /attempt to call a nil value/, runtime);
    assert.match(result.source, /"T", "userdata", "userdata", "userdata", "userdata"/, runtime);
    // newproxy(false) must not acquire a metatable it never had.
    assert.match(result.source, /"GM", "nil"/, runtime);
    assert.match(result.source, /"IDX", 7/, runtime);
  }
});

test('Random and BrickColor exist, because a payload reaches them by decoded name', async () => {
  // The sample decodes the names Vector3, BrickColor, Color3, Random and then
  // indexes the state it built from them; without these two the state table was
  // missing entries and the dispatch loop died on a nil call.
  const program = [
    'print("T", type(Random), type(Random.new), type(BrickColor), type(BrickColor.new))',
    'local r = Random.new(42)',
    'local a, b = r:NextInteger(1, 10), r:NextInteger(1, 10)',
    'print("RANGE", a >= 1 and a <= 10, b >= 1 and b <= 10)',
    'print("SEEDED", Random.new(7):NextInteger(1, 100) == Random.new(7):NextInteger(1, 100))',
    'print("NUMBER", type(r:NextNumber(0, 1)))',
    'local bc = BrickColor.new("Really red")',
    'print("BC", bc.Name, bc.Number, type(bc.Color))',
    'print("PALETTE", type(BrickColor.palette(2).Name))',
    // An unknown colour must not raise: payloads name colours outside any list.
    'print("UNKNOWN", type(BrickColor.new("no such colour").Name))',
  ].join('\n');
  const result = await dumpEnvironment(program, { runtime: 'luau', timeoutMs: 10000 });
  assert.match(result.source, /"T", "table", "function", "table", "function"/);
  assert.match(result.source, /"RANGE", true, true/);
  // Determinism is what makes a trace comparable across runs.
  assert.match(result.source, /"SEEDED", true/);
  assert.match(result.source, /"NUMBER", "number"/);
  assert.match(result.source, /"BC", "Really red", 21, "table"/);
  assert.match(result.source, /"PALETTE", "string"/);
  assert.match(result.source, /"UNKNOWN", "string"/);
  assert.doesNotMatch(result.source, /attempt to call a nil value/);
});
