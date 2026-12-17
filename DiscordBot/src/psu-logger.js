'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {runProcess}=require('./process-runner');
const fail=code=>Object.assign(new Error(code),{code});

// The only runtime interface is source on stdin and JSON on stdout. bubblewrap
// is mandatory: no host network, no host home/app/secrets, private PID/IPC/UTS,
// read-only runtime assets and fresh tmpfs. It shares the host kernel; deploy
// with additional VM/container and resource isolation for hostile inputs.
async function runPsuLogger(input,output,options={},locations={}) {
  if(path.resolve(input)===path.resolve(output))throw fail('PSU_LOGGER_FAILED');
  await fs.rm(output,{force:true});
  const limit=Math.min(options.maxInputBytes||4*1024*1024,4*1024*1024);
  const stat=await fs.lstat(input);
  if(!stat.isFile())throw fail('INVALID_SOURCE');
  if(!stat.size||stat.size>limit)throw fail('INPUT_LIMIT');
  const data=await fs.readFile(input);
  if(!data.length||data.length>limit)throw fail('INPUT_LIMIT');
  if(data.includes(0))throw fail('INVALID_SOURCE');
  try {new TextDecoder('utf-8',{fatal:true}).decode(data);} catch {throw fail('INVALID_UTF8');}
  const root=locations.toolsRoot||path.resolve(__dirname,'../..');
  const envRoot=path.join(root,'Env');
  const runner=path.join(root,'PSU','psu-log-runner.js');
  const summary=path.join(root,'PSU','psu-log-summary.cjs');
  let luau;
  try {luau=path.dirname(require.resolve('luau-web/package.json'));} catch {throw fail('DUMPER_UNAVAILABLE');}
  const bwrap=process.env.PSU_LOGGER_BWRAP||'/usr/bin/bwrap';
  const runtime=['luau-dumper.js','luau-child.js','luau-worker.js','luau-runtime.luau','callback-sources.js','profiles.js','profiles.json','executor-profile.js','error-diagnosis.js','luau-name-logger.js'];
  const args=['--unshare-all','--unshare-user','--disable-userns','--die-with-parent','--new-session','--cap-drop','ALL',
    '--clearenv','--setenv','PATH','/usr/local/bin','--setenv','HOME','/tmp','--setenv','LANG','C.UTF-8',
    '--ro-bind','/usr/lib','/usr/lib','--ro-bind','/lib64','/lib64','--symlink','usr/lib','/lib',
    '--dir','/usr/local/bin','--ro-bind',process.execPath,'/usr/local/bin/node',
    '--dev','/dev','--proc','/proc','--tmpfs','/tmp','--dir','/app/Env','--dir','/app/node_modules',
    '--ro-bind',luau,'/app/node_modules/luau-web','--ro-bind',runner,'/app/runner.js',
    '--ro-bind',summary,'/app/psu-log-summary.cjs'];
  for(const file of runtime)args.push('--ro-bind',path.join(envRoot,file),'/app/Env/'+file);
  // The parser and loop guard run inside the same OS sandbox as the input.
  // They are optional: if a deployment is missing an asset the runner reports
  // instrumentation unavailable and still has the existing wall-clock limit.
  if(options.instrumentLoops===true) {
    try {
      const modules=['tree-sitter','tree-sitter-luau','node-gyp-build','luaparse']
        .map(name=>({name,dir:path.dirname(require.resolve(name+'/package.json'))}));
      await fs.access(path.join(envRoot,'loop-guard.js'));
      args.push('--ro-bind',path.join(envRoot,'loop-guard.js'),'/app/Env/loop-guard.js');
      for(const mod of modules)args.push('--ro-bind',mod.dir,'/app/node_modules/'+mod.name);
    } catch { /* guard reports unavailable; never fall back outside the sandbox */ }
  }
  args.push('--chdir','/app','--','/usr/local/bin/node','--max-old-space-size=192','--wasm-max-mem-pages=4096','/app/runner.js');
  if(options.exploreEvents===true)args.push('--explore');
  if(options.instrumentLoops===true)args.push('--goofy-loop-budget');
  if(options.nameLogger===true)args.push('--name-logger');
  let processResult;
  try {
    await fs.access(bwrap);
    processResult=await (options.runProcess||runProcess)('/usr/bin/python3',[path.join(__dirname,'psu-limits.py'),bwrap,...args],{input:data,timeoutMs:Math.min(options.timeoutMs||45000,45000),
      maxOutputBytes:Math.min(options.maxOutputBytes||8*1024*1024,8*1024*1024),env:{PATH:'/usr/bin:/bin',LANG:'C.UTF-8'}});
  } catch(e) {
    if(['ETIMEDOUT','OUTPUT_LIMIT'].includes(e.code))throw e;
    if(e.code==='ENGINE_EXIT') {
      const stage=String(e.stderr||'').trim();
      if(stage==='SYNTAX_INVALID')throw fail('PSU_LOGGER_SYNTAX');
      if(stage==='ETIMEDOUT')throw fail('ETIMEDOUT');
      if(stage==='PSU_LOGGER_FAILED')throw fail('PSU_LOGGER_FAILED');
    }
    throw fail('PSU_LOGGER_UNAVAILABLE');
  }
  let report;
  try {
    report=JSON.parse(processResult.stdout);
    if(report.kind!=='psu-environment-observation'||report.partial!==true||report.trace?.kind!=='arena-env-trace'||!Array.isArray(report.trace?.trace?.events))throw Error('bad report');
  } catch {throw fail('PSU_LOGGER_FAILED');}
  const bytes=Buffer.byteLength(processResult.stdout);
  if(!bytes||bytes>(options.maxOutputBytes||8*1024*1024))throw fail('OUTPUT_LIMIT');
  await fs.writeFile(output,processResult.stdout,{encoding:'utf8',mode:0o600,flag:'wx'});
  const omissions=report.observations?.limits?.omittedEvents;
  const summaryLimit=!!omissions&&Object.values(omissions).some(value=>Number.isSafeInteger(value)&&value>0);
  return {size:bytes,stats:report.trace.stats,logger:'psu',syntax:'json',summaryLimit};
}
module.exports={runPsuLogger};
