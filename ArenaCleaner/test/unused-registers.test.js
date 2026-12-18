import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clean} from '../src/cleaner.js';

test('prunes unreferenced generated locals in callback without changing operations or unknown values',()=>{
 const source='function f(walkSpeed)\n local unresolved_7\n local L1_2, L2_2, L3_2\n L1_2=object\n L1_2:WaitForChild(unresolved_7)\n L1_2.WalkSpeed=walkSpeed\nend';
 const r=clean(source);assert.equal(r.ok,true);assert.match(r.code,/local L1_2\n/);assert.doesNotMatch(r.code,/L2_2|L3_2/);
 assert.match(r.code,/:WaitForChild\(unresolved_7\)/);assert.deepEqual(r.report.removedVariables,['L2_2','L3_2']);
 assert.ok(r.report.transformations.some(x=>x.kind==='remove-unused-local-registers'&&x.count===2));
});
test('preserves declarations with comments, initializers, captures, writes, unknowns or no kept names',()=>{
 const cases=[
  'function f() local L0_2, -- keep comment\n L1_2 print(L0_2) end',
  'function f() local L0_2,L1_2=effect(),nil print(L0_2) end',
  'function f() local L0_2,L1_2 local function g() return L1_2 end return L0_2,g end',
  'function f() local L0_2,L1_2 L1_2=sideEffect() return L0_2 end',
  'function f() local L0_2,unresolved_1 print(L0_2) end',
 ];
 for(const source of cases){const r=clean(source);assert.equal(r.ok,true);assert.deepEqual(r.report.removedVariables,[],source);assert.equal(r.code,source);}
});
test('tracks shadowed local bindings independently',()=>{
 const source='function f() local L0_2,L1_2 print(L0_2) do local L1_2 print(L1_2) end end';
 const r=clean(source);assert.equal(r.ok,true);assert.equal(r.code,'function f() local L0_2 print(L0_2) do local L1_2 print(L1_2) end end');
});
test('strict rejects pruning and invalid edits are never applied',()=>{
 const source='function f() local L0_2,L1_2 print(L0_2) end';assert.equal(clean(source,{strict:true}).code,'UNVERIFIED_TRANSFORMATION');
});

test('removes unused generated declarations in the chunk while retaining referenced locals',()=>{
 const r=clean('local v1,v2,v3 print(v1) return v3');assert.equal(r.ok,true);assert.equal(r.code,'local v1, v3 print(v1) return v3');assert.deepEqual(r.report.removedVariables,['v2']);
});

test('removes unused generated locals only for inert declarations and primitive-literal initializers',()=>{
 const source='local reg_15\nlocal var_1=2\nlocal v2="unused"\nlocal v3=sideEffect()\nlocal v4,v5=4,sideEffect()\nreturn 7';
 const r=clean(source);assert.equal(r.ok,true);
 assert.doesNotMatch(r.code,/reg_15|var_1|v2/);
 assert.match(r.code,/local v3=sideEffect\(\)/);
 assert.match(r.code,/local v4,v5=4,sideEffect\(\)/);
 assert.deepEqual(r.report.removedVariables,['reg_15','var_1','v2']);
});

test('removes a whole uninitialized multi-register declaration when every binding is unused',()=>{
 const r=clean('function f() local L0_2,L1_2 return end');assert.equal(r.ok,true);assert.equal(r.code,'function f()   end');assert.equal(r.report.removedStatements.some(item=>item.kind==='unused-local-declaration'),true);
});
