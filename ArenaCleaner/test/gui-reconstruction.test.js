import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clean} from '../src/cleaner.js';
import {parse} from '../src/parser.js';

function run(source) {
  const result=clean(source);
  assert.equal(result.ok,true,result.code);
  assert.equal(parse(result.code,'lua51').ok,true,'transformed source remains AST-parseable');
  return result;
}

test('GUI Name and ClassName evidence refines a local role without altering property data',()=>{
  const source='local v1=Instance.new("TextButton")\nv1.Name="PlayBtn"\nreturn v1';
  const result=run(source);
  assert.match(result.code,/local playButton=Instance\.new\("TextButton"\)/);
  assert.match(result.code,/playButton\.Name="PlayBtn"/);
  assert.match(result.report.renamedVariables.find(item=>item.from==='v1')?.reason,/one unique literal Name assignment; descriptive only/);
  assert.equal(result.report.guiReconstruction.instances[0].explicitName,'PlayBtn');
});

test('conflicting GUI Name assignments reject the Name hint and retain only class-level naming',()=>{
  const result=run('local v1=Instance.new("TextLabel")\nv1.Name="First"\nv1.Name="Second"\nreturn v1');
  assert.match(result.code,/local label=Instance\.new/);
  assert.doesNotMatch(result.code,/local firstLabel=/);
  assert.ok(result.report.guiReconstruction.rejected.some(item=>item.kind==='instance-name'));
  assert.equal(result.report.guiReconstruction.instances[0].explicitName,null);
});

test('GUI hierarchy reports constructor and Parent links without moving or deleting assignments',()=>{
  const source='local v1=Instance.new("ScreenGui")\nlocal v2=Instance.new("Frame",v1)\nlocal v3=Instance.new("TextButton")\nv3.Parent=v2\nreturn v1,v2,v3';
  const result=run(source);
  const [screen,frame,button]=result.report.guiReconstruction.instances;
  assert.deepEqual([screen.hierarchyDepth,frame.hierarchyDepth,button.hierarchyDepth],[0,1,2]);
  assert.equal(frame.parentClass,'ScreenGui');
  assert.equal(button.parentClass,'Frame');
  assert.match(result.code,/local frame=Instance\.new\("Frame",screenGui\)/);
  assert.match(result.code,/button\.Parent=frame/);
});

test('dynamic Parent expressions remain intact and do not become hierarchy facts',()=>{
  const source='local v1=Instance.new("Frame",resolveParent())\nreturn v1';
  const result=run(source);
  assert.match(result.code,/Instance\.new\("Frame",resolveParent\(\)\)/);
  assert.equal((result.code.match(/resolveParent\(\)/g)||[]).length,1);
  assert.equal(result.report.guiReconstruction.summary.hierarchyLinks,0);
  assert.ok(result.report.guiReconstruction.rejected.some(item=>item.kind==='gui-parent'));
});

test('a later Instance.new assignment does not erase earlier value flow',()=>{
  const result=run('local v1=resolveValue()\nv1=Instance.new("Frame")\nreturn v1');
  assert.match(result.code,/local v1=resolveValue\(\)/);
  assert.match(result.code,/v1=Instance\.new\("Frame"\)/);
  assert.equal(result.report.guiReconstruction.instances[0].roleName,null);
  assert.ok(result.report.guiReconstruction.rejected.some(item=>item.kind==='instance-role'));
});

test('a unique Connect callback can use an event-derived role and reports captures',()=>{
  const source='local v1=Instance.new("TextButton")\nlocal v2=function() return v1.Name end\nv1.Activated:Connect(v2)';
  const result=run(source);
  assert.match(result.code,/local onActivated=function\(\) return button\.Name end/);
  assert.match(result.code,/button\.Activated:Connect\(onActivated\)/);
  const connection=result.report.guiReconstruction.eventConnections[0];
  assert.equal(connection.event,'Activated');
  assert.equal(connection.callbackRole,'onActivated');
  assert.equal(connection.capturedVariables,1);
  assert.match(result.report.renamedVariables.find(item=>item.from==='v2').reason,/sole explicit Activated Connect use/);
});

test('reused event callback values are not renamed by event context',()=>{
  const result=run('local v1=Instance.new("TextButton")\nlocal v2=function() return v1 end\nprint(v2)\nv1.Activated:Connect(v2)');
  assert.match(result.code,/local v2=function/);
  assert.match(result.code,/print\(v2\)/);
  assert.match(result.code,/Activated:Connect\(v2\)/);
  assert.ok(result.report.guiReconstruction.rejected.some(item=>item.kind==='event-callback-role'));
});

test('effectful constructor arguments and closure captures are preserved while bound references stay together',()=>{
  const source='local v1=Instance.new("Frame",makeParent())\nlocal getParent=function() return v1.Parent end\nreturn getParent';
  const result=run(source);
  assert.match(result.code,/Instance\.new\("Frame",makeParent\(\)\)/);
  assert.equal((result.code.match(/makeParent\(\)/g)||[]).length,1);
  assert.match(result.code,/local getParent=function\(\) return frame\.Parent end/);
  assert.equal(result.report.guiReconstruction.instances[0].captured,true);
});

test('multiple returns and effectful initializer calls are not folded, reordered, or discarded',()=>{
  const source='local v1,v2=producePair()\nlocal v3=sideEffect()\nreturn v1,v2,v3';
  const result=run(source);
  assert.equal(result.code,source);
  assert.equal((result.code.match(/producePair\(\)/g)||[]).length,1);
  assert.equal((result.code.match(/sideEffect\(\)/g)||[]).length,1);
  assert.equal(result.report.removedVariables.length,0);
  assert.equal(result.report.quality.counts.astErrors,0);
});

test('explicit HttpGet and global loadstring roles clarify nested callback locals without rewriting calls',()=>{
  const result=run('local var_1=game:HttpGet(url)\nlocal var_2=loadstring(var_1)\nreturn var_2');
  assert.match(result.code,/local httpResponse=game:HttpGet\(url\)/);
  assert.match(result.code,/local compiledChunk=loadstring\(httpResponse\)/);
  assert.match(result.code,/return compiledChunk/);
  const shadowed=run('local loadstring=compiler\nlocal var_1=loadstring(payload)\nreturn var_1');
  assert.match(shadowed.code,/local loadstring=compiler/);
  assert.match(shadowed.code,/local var_1=loadstring\(payload\)/);
});

test('Quality Report records V2 GUI fixture unavailability and never labels validation as proof',()=>{
  const result=run('local v1=Instance.new("ScreenGui")\nreturn v1');
  const quality=result.report.quality;
  assert.equal(quality.v2GuiFixture.status,'UNAVAILABLE');
  assert.match(quality.v2GuiFixture.compatibility,/V1\.6\.2 GUI.*compatibility-only/);
  assert.equal(quality.counts.astErrors,0);
  assert.equal(quality.counts.safeTransformations,0);
  assert.ok(quality.counts.validatedUnverifiedTransformations>0);
  assert.match(quality.interpretation,/do not establish behavioral equivalence/);
});

test('parse failures include AST error and reconstruction status in Quality Report',()=>{
  const result=clean('local =');
  assert.equal(result.ok,false);
  assert.equal(result.code,'PARSE_FAILED');
  assert.equal(result.quality.counts.astErrors,1);
  assert.equal(result.quality.counts.syntheticVariablesRemaining,null);
  assert.equal(result.quality.v2GuiFixture.status,'UNAVAILABLE');
});

test('CST-only successful dialects still identify unavailable semantic metrics',()=>{
  const result=clean('return 1',{dialect:'lua54'});
  assert.equal(result.ok,true,result.code);
  assert.equal(result.report.quality.v2GuiFixture.status,'UNAVAILABLE');
  assert.equal(result.report.quality.counts.syntheticVariablesRemaining,null);
  assert.equal(result.report.quality.gui.analysisAvailable,false);
});

test('orphaned generated globals are reported and preserved, never silently pruned',()=>{
  const source='reg_15 = sideEffect()\nreturn 1';
  const result=run(source);
  assert.equal(result.code,source);
  assert.equal(result.report.quality.counts.orphanedGeneratedGlobals,1);
  assert.equal(result.report.quality.counts.syntheticVariablesRemaining,1);
  assert.equal(result.report.quality.counts.reconstructionFailures,0,'an unresolved global register is an artifact, not proof that deobfuscation failed');
  assert.deepEqual(result.report.quality.decompilationArtifacts.orphanedGeneratedGlobals,
    [{name:'reg_15',reads:0,writes:1}]);
});

test('syntax failure is determined from source content, never a Hercules warning header',()=>{
  const body='{}["Title"] = "Broken field"\nnil:OnChanged(function() end)';
  const marked=clean(`-- PARTIAL, UNVERIFIED CODE CANDIDATE\n${body}`,{dialect:'luau'});
  const unmarked=clean(body,{dialect:'luau'});
  for(const result of [marked,unmarked]) {
    assert.equal(result.ok,false);assert.equal(result.code,'PARSE_FAILED');
    assert.equal(result.quality.deobfuscation.status,'not-assessed');
    assert.equal(result.quality.deobfuscation.sourceSyntax,'invalid');
    assert.equal(result.quality.codeCleanup.status,'not-applied');
  }
  assert.deepEqual(marked.quality.deobfuscation,unmarked.quality.deobfuscation);
});

test('a stale partial warning does not override a syntax-valid source AST',()=>{
  const body='local function onClick() return 1 end\nreturn onClick()';
  for(const source of [body,`-- PARTIAL, UNVERIFIED CODE CANDIDATE\n${body}`]) {
    const result=clean(source,{dialect:'lua51'});assert.equal(result.ok,true,result.code);
    assert.equal(result.report.quality.deobfuscation.status,'not-assessed');
    assert.equal(result.report.quality.deobfuscation.sourceSyntax,'valid');
    assert.equal(result.report.quality.codeCleanup.status,'unchanged');
    assert.equal(result.report.quality.semanticEquivalence.status,'not-verified');
  }
});

test('known Hercules capture annotations are stripped only on explicit request and custom Hercules stamp',()=>{
  const source='-- deobfuscated by Arena Deobfuscations (Hercules)\n-- captures: v1, v5\n-- Keep source note\nreturn 1';
  const untouched=run(source);
  assert.match(untouched.code,/captures: v1, v5/);
  assert.equal(untouched.report.quality.counts.staleCaptureAnnotations,1);
  const cleaned=clean(source,{stripDecompilerComments:true});
  assert.equal(cleaned.ok,true,cleaned.code);
  assert.doesNotMatch(cleaned.code,/captures: v1, v5/);
  assert.match(cleaned.code,/Keep source note/);
  assert.equal(cleaned.report.quality.counts.staleCaptureAnnotations,0);
  assert.ok(cleaned.report.transformations.some(item=>item.kind==='remove-decompiler-comment'));
});
