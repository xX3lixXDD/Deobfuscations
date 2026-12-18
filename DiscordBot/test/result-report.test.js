'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {detectionText,assessment,buildResultReport}=require('../src/result-report');
const {buildResultContainer}=require('../src/components');
const {t}=require('../src/i18n');
test('detection is tentative and unknown/conflicts/unavailability are explicit',()=>{
 assert.match(detectionText({status:'identified',candidates:[{family:'MoonVeil',confidence:'low'}]}),/Possible MoonVeil \(low confidence\); heuristic only/);
 assert.match(detectionText({status:'conflict',candidates:[{family:'A',confidence:'low'},{family:'B',confidence:'medium'}]}),/Conflicting evidence.*no single family/);
 assert.match(detectionText({status:'unknown'}),/Unknown/);
 assert.match(detectionText(null),/Unavailable/);
 assert.match(detectionText({status:'not-applicable'}),/bytecode/);
 assert.doesNotMatch(detectionText({status:'identified',candidates:[{family:'**evil**\n@everyone',confidence:'x'}]}),/\n/);
});
test('result labels do not equate success or syntax validity with a complete recovery',()=>{
 const base={result:{},toolResult:{}};
 assert.match(assessment({...base,toolKey:'psu'}),/completeness is unknown/);
 assert.match(assessment({...base,result:{partialAnalysis:true},toolKey:'exfuscator'}),/Partial/);
 assert.match(assessment({...base,result:{inspectionOnly:true}}),/Inspection/);
 assert.match(assessment({...base,toolKey:'dump'}),/Runtime-derived/);
 assert.match(assessment({...base,autoLuac:'retained'}),/retained/);
 assert.match(assessment({...base,toolKey:'format'}),/not attempted/);
 assert.match(assessment({...base,toolKey:'decomplier',toolResult:{mode:'input-unprocessed'}}),/retained/);
});
test('result card is clean: no verbose report, with note and attachment only',()=>{
 const result={success:true,engine:'hercules',originalFilename:'x.lua',durationMs:10,note:'Important original warning.',partialAnalysis:true};
 result.report=buildResultReport({detection:{status:'unknown'},toolLabel:'Hercules',toolKey:'hercules',result});
 const card=buildResultContainer(result,'en',t,['out.lua'])[0].toJSON();const content=JSON.stringify(card);
 for (const text of ['hercules','Constants only','Important original warning','attachment://out.lua']) assert.ok(content.includes(text),text);
 assert.ok(!content.includes('Result report'),'verbose report is not public Embed content');
 assert.ok(!/\bSc(?:o|c)pe\b/i.test(content),'scope diagnostics are not public Embed content');
});
test('long engine warnings do not create a report block or drop the warning',()=>{
 const result={success:true,engine:'Hercules',originalFilename:'x.lua',durationMs:1,note:'ENGINE WARNING '+ 'x'.repeat(5000)};
 result.report=buildResultReport({detection:{status:'unknown'},toolKey:'hercules',result});
 const card=buildResultContainer(result,'en',t,['x.lua'])[0].toJSON();
 const displays=card.components.filter(c=>c.type===10);
 // A warning longer than one display is split, never dropped; no report block
 // is inserted before it.
 const text=displays.map(c=>c.content).join('\n');
 assert.doesNotMatch(text,/Result report/);assert.match(text,/ENGINE WARNING/);
 assert.ok((text.match(/x/g)||[]).length>=5000,'the long warning is split, not truncated');
 assert.ok(displays.every(c=>c.content.length<=3900));
});
test('size report describes exact bytes and does not present reduction as success',()=>{
 const {buildResultReport}=require('../src/result-report');
 const report=buildResultReport({detection:{status:'unknown'},toolKey:'format',result:{},inputBytes:100,outputBytes:25});
 assert.match(report,/100 bytes input → 25 bytes primary attachment \(-75\.0% change\)/);assert.match(report,/Size does not indicate recovery success/);
 const increased=buildResultReport({detection:{status:'unknown'},toolKey:'format',result:{},inputBytes:20,outputBytes:30});assert.match(increased,/50\.0% change/);
});
test('dump report states the anti-tamper guard was called, not merely found',()=>{
 const {buildResultReport}=require('../src/result-report');
 const observed=buildResultReport({detection:{status:'unknown'},toolLabel:'Arena Env',toolKey:'dump',result:{},
   toolResult:{antiTamper:{found:true,name:'U1',completed:true,observed:3}}});
 assert.match(observed,/Anti-tamper:\*\* U1 guard was called in the sandbox and returned \(3 observations\)/);
 const incomplete=buildResultReport({detection:{status:'unknown'},toolLabel:'Arena Env',toolKey:'dump',result:{},
   toolResult:{antiTamper:{found:true,name:'U1',completed:false,observed:2}}});
 // Extraction without a completed call must not be presented as an observation.
 assert.match(incomplete,/could not complete the call/);
 assert.doesNotMatch(incomplete,/was called in the sandbox and returned/);
 // Other engines must not gain an anti-tamper line they did not produce.
 const other=buildResultReport({detection:{status:'unknown'},toolLabel:'Hercules',toolKey:'hercules',result:{},
   toolResult:{antiTamper:{found:true,name:'U1',completed:true,observed:1}}});
 assert.doesNotMatch(other,/Anti-tamper/);
});
test('recovered global names are listed for dump only, and never as a partial guess',()=>{
 const {buildResultReport}=require('../src/result-report');
 const base={detection:{status:'unknown'},toolLabel:'Arena Env',toolKey:'dump',result:{}};
 const withNames=buildResultReport({...base,toolResult:{globalLookups:{key:166,count:3,names:['Vector3','Random','Magnitude']}}});
 assert.match(withNames,/Global names:\*\* 3 recovered from the payload's byte arrays \(Vector3, Random, Magnitude\)/);
 // A count with no names still reports the count rather than inventing entries.
 const countOnly=buildResultReport({...base,toolResult:{globalLookups:{count:2}}});
 assert.match(countOnly,/Global names:\*\* 2 recovered/);
 assert.doesNotMatch(countOnly,/\(/);
 // Zero means nothing was recovered and must not appear at all.
 assert.doesNotMatch(buildResultReport({...base,toolResult:{globalLookups:{count:0,names:[]}}}),/Global names/);
 // Other engines did not produce this and must not claim it.
 assert.doesNotMatch(buildResultReport({detection:{status:'unknown'},toolLabel:'Hercules',toolKey:'hercules',result:{},
   toolResult:{globalLookups:{count:3,names:['a']}}}),/Global names/);
});
