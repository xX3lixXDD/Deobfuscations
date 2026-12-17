'use strict';
// Executed only inside the OS sandbox. stdin is source, stdout is bounded JSON.
const {dumpLuau}=require('/app/Env/luau-dumper.js');
const {summarize}=require('/app/psu-log-summary.cjs');
let parts=[], size=0;
process.stdin.on('data',chunk=>{
  size+=chunk.length;
  if(size>4*1024*1024)process.exit(2);
  parts.push(chunk);
});
process.stdin.on('end',async()=>{
  try {
    const source=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts));
    const result=await dumpLuau(source,{trace:true,psuTrace:true,exploreEvents:process.argv.includes('--explore'),
      nameLogger:process.argv.includes('--name-logger'),
      loopBudget:process.argv.includes('--goofy-loop-budget')?10000000:undefined,timeoutMs:40000});
    const trace=JSON.parse(result.source);
    const output={schemaVersion:1,kind:'psu-environment-observation',partial:true,
      disclaimer:'Only observed behavior in a simulated environment; not original source, not exhaustive, and not replay-safe. Ordinary global lookups are only recorded when missing; only calls to the exposed rawget wrapper on the simulated environment are logged; local variable values are not captured. Optional Names Logger records bounded inferred function-entry labels only.',
      observations:summarize(trace.trace.events),trace};
    process.stdout.write(JSON.stringify(output));
  } catch(e) {
    // Never expose target text or arbitrary exception messages via stderr.
    const code=['SYNTAX_INVALID','ETIMEDOUT','DUMPER_INPUT_LIMIT'].includes(e?.code)?e.code:'PSU_LOGGER_FAILED';
    process.stderr.write(code);process.exitCode=1;
  }
});
