'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {instrumentNameCalls} = require('../../Env/luau-name-logger');
const {parseLuau} = require('../src/luau-syntax');
const {summarizeNames, summarizeCalls, runNameLogger} = require('../src/name-logger');
const {parseCommand, HELP} = require('../src/commands');

const hook = '__arena_name_logger_0123456789abcdef01234567';

test('AST instrumentation names declared, assigned, method and anonymous functions without changing line numbers', () => {
  const source = [
    'local function decode(x) return x end',
    'local invoke = function(fn) return fn() end',
    'function module:run() decode("x") end',
    'local callbacks = { onDone = function() decode("y") end }',
    'return function() return decode("z") end',
  ].join('\n');
  const result = instrumentNameCalls(source, {hookName:hook});
  assert.equal(result.instrumented, 5);
  assert.equal(result.skipped, 0);
  assert.match(result.source, new RegExp(`${hook}\\("decode",1,"input"\\)`));
  assert.match(result.source, new RegExp(`${hook}\\("invoke",2,"input"\\)`));
  assert.match(result.source, new RegExp(`${hook}\\("module:run",3,"input"\\)`));
  assert.match(result.source, new RegExp(`${hook}\\("onDone",4,"input"\\)`));
  assert.match(result.source, new RegExp(`${hook}\\("anonymous@5",5,"input"\\)`));
  assert.equal(parseLuau(result.source).ok, true);
  assert.equal(source.includes(hook), false, 'the caller’s source string was not mutated');
});

test('dynamic-source labels are preserved and parser uncertainty fails closed', () => {
  const dynamic = instrumentNameCalls('return function() return 9 end', {hookName:hook, sourceKind:'dynamic'});
  assert.equal(dynamic.instrumented, 1);
  assert.match(dynamic.source, /,"dynamic"\);/);
  assert.equal(instrumentNameCalls(`local ${hook} = true`, {hookName:hook}).reason, 'hook-name-collision');
  const invalid = instrumentNameCalls('local function = end', {hookName:hook});
  assert.equal(invalid.instrumented, 0);
  assert.equal(invalid.source, 'local function = end');
  assert.equal(invalid.reason, 'unsupported-syntax');
});

test('runtime report summaries aggregate only observed entries and calls', () => {
  const events = [
    {type:'name_call', name:'decode', path:'input', value:'8'},
    {type:'name_call', name:'decode', path:'input', value:'8'},
    {type:'name_call', name:'anonymous@2', path:'dynamic', value:'2'},
    {type:'call', name:'GetService', path:'game:GetService', args:'"Players"'},
    {type:'call', name:'GetService', path:'game:GetService', args:'"Players"'},
    {type:'invoke', name:'print', args:'"ok"'},
  ];
  assert.deepEqual(summarizeNames(events).map(x=>[x.name,x.origin,x.line,x.executions]), [
    ['decode','input',8,2], ['anonymous@2','dynamic',2,1],
  ]);
  assert.equal(summarizeCalls(events).find(x=>x.name==='game:GetService').count, 2);
  assert.equal(summarizeCalls(events).length, 2);
});

test('`.names` is a runtime command and help states the sandbox and partial-evidence limits', () => {
  const parsed = parseCommand('.names');
  assert.equal(parsed.kind, 'tool');
  assert.equal(parsed.tool.key, 'namelogger');
  assert.equal(parsed.tool.outputExtension, '.json');
  assert.match(HELP, /\.names/);
  assert.match(HELP, /isolated Logger Sandbox/);
  assert.match(HELP, /Not original-name recovery/i);
});

test('runNameLogger requests the sandbox runtime path and writes scrubbed structured evidence', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'names-logger-test-'));
  const input = path.join(dir, 'input.luau');
  const output = path.join(dir, 'output.json');
  const root = path.join(dir, 'root');
  await fs.mkdir(path.join(root,'Env'), {recursive:true});
  await fs.mkdir(path.join(root,'PSU'), {recursive:true});
  await fs.writeFile(path.join(root,'Env','luau-runtime.luau'),'');
  await fs.writeFile(path.join(root,'PSU','psu-log-runner.js'),'');
  await fs.writeFile(path.join(root,'PSU','psu-log-summary.cjs'),'');
  await fs.writeFile(input,'local function reveal() return "demo" end\nreveal()\n');
  const oldBwrap = process.env.PSU_LOGGER_BWRAP;
  process.env.PSU_LOGGER_BWRAP = '/bin/true';
  try {
    const result = await runNameLogger(input, output, {runProcess:async(command,args,opts)=>{
      assert.equal(command,'/usr/bin/python3');
      assert.ok(args.includes('--name-logger'), 'runtime name instrumentation was enabled');
      assert.ok(args.includes('--goofy-loop-budget'), 'loop budget is enabled in the same sandbox');
      assert.equal(opts.env.PATH,'/usr/bin:/bin');
      const trace = {schemaVersion:1,kind:'arena-env-trace',partial:true,observationComplete:true,
        diagnostics:{status:'completed',nameLoggerEntries:2},trace:{events:[
          {type:'name_call',name:'reveal',path:'input',value:'1'},
          {type:'name_call',name:'reveal',path:'input',value:'1'},
          {type:'call',name:'GetService',path:'game:GetService',args:'"Players"'},
          {type:'dynamic_capture',name:'loadstring',shape:'string:23',note:'complete capture',text:'-- decoded demo'},
        ]}};
      return {stdout:JSON.stringify({kind:'psu-environment-observation',partial:true,observations:{},trace})};
    }},{toolsRoot:root});
    assert.equal(result.logger,'runtime-names');
    assert.equal(result.nameCount,1);
    assert.equal(result.callCount,1);
    const report = JSON.parse(await fs.readFile(output,'utf8'));
    assert.equal(report.names[0].name,'reveal');
    assert.equal(report.names[0].executions,2);
    assert.equal(report.calls[0].name,'game:GetService');
    assert.equal(report.dynamicCaptures[0].source,'-- decoded demo');
    assert.match(report.disclaimer,/not recovered original identifiers/);
  } finally {
    if(oldBwrap===undefined) delete process.env.PSU_LOGGER_BWRAP; else process.env.PSU_LOGGER_BWRAP=oldBwrap;
    await fs.rm(dir,{recursive:true,force:true});
  }
});
