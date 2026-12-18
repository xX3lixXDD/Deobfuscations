'use strict';
const path = require('node:path');
const {Worker} = require('node:worker_threads');
// Process only decoded Lua as inert data in a time/heap-limited worker. This
// is not a sandbox. An unavailable/unsupported cleaner leaves PSU unchanged.
function cleanPsuSource(source, toolsRoot, timeoutMs, mode) {
  return new Promise(resolve=>{
    let worker,timer,done=false;
    function finish(result) {if(done)return;done=true;clearTimeout(timer);if(worker) void worker.terminate();resolve(result);}
    try {
      worker=new Worker(path.join(toolsRoot,'ArenaCleaner','src','worker.js'),{
        workerData:{source,options:{dialect:'lua51'},summaryOnly:true,mode},execArgv:[],
        resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:32,stackSizeMb:4}
      });
      timer=setTimeout(()=>finish({ok:false,code:'TIME_LIMIT'}),Math.max(1,Math.min(timeoutMs,15000)));
      worker.once('message',finish);
      worker.once('error',()=>finish({ok:false,code:'PROCESSING_FAILED'}));
      worker.once('exit',()=>finish({ok:false,code:'PROCESSING_FAILED'}));
    } catch {finish({ok:false,code:'PROCESSING_FAILED'});}
  });
}
function cleanPsuLua52(source, toolsRoot, timeoutMs) { return cleanPsuSource(source,toolsRoot,timeoutMs,'psu-lua52'); }
function readablePsuLua52(source, toolsRoot, timeoutMs) { return cleanPsuSource(source,toolsRoot,timeoutMs,'psu-readable52'); }

// Generic source cleaner for already-decoded Lua/Luau. It returns the
// validated transformed source, never a report file or a second attachment.
function cleanLuaSource(source, toolsRoot, timeoutMs, dialect = 'lua51', options = {}) {
  return new Promise(resolve => {
    let worker, timer, done = false;
    function finish(result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (worker) void worker.terminate();
      resolve(result);
    }
    try {
      worker = new Worker(path.join(toolsRoot, 'ArenaCleaner', 'src', 'worker.js'), {
        workerData: { source, options: { dialect, strict: false, ...options }, summaryOnly: false },
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      });
      timer = setTimeout(() => finish({ ok: false, code: 'TIME_LIMIT' }), Math.max(1, Math.min(timeoutMs, 15000)));
      worker.once('message', finish);
      worker.once('error', () => finish({ ok: false, code: 'PROCESSING_FAILED' }));
      worker.once('exit', code => { if (code !== 0) finish({ ok: false, code: 'PROCESSING_FAILED' }); });
    } catch { finish({ ok: false, code: 'PROCESSING_FAILED' }); }
  });
}

module.exports={cleanPsuSource,cleanPsuLua52,readablePsuLua52,cleanLuaSource};
