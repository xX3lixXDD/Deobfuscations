import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clean} from '../src/cleaner.js';

test('renames explicit service and captured references with complete edit locations',()=>{
  const source='local v1=game:GetService("Players") -- keep v1\nlocal function f() return v1.LocalPlayer, "v1" end\nreturn f';
  const r=clean(source); assert.equal(r.ok,true);
  assert.equal(r.code,'local players=game:GetService("Players") -- keep v1\nlocal function f() return players.LocalPlayer, "v1" end\nreturn f');
  assert.equal(r.report.renamedVariables.length,1);
  assert.equal(r.report.renamedVariables[0].locations.length,2);
  assert.deepEqual(r.report.removedStatements,[]);
  for(const location of r.report.renamedVariables[0].locations) assert.equal(source.slice(location.start,location.end),'v1');
  assert.equal(r.report.confidence,'UNVERIFIED');
});
test('separate proven shadowed bindings while retaining reused variables',()=>{
  const source='local v1=game:GetService("Players")\ndo local v1=game:GetService("Teams") print(v1) end\nreturn v1';
  const r=clean(source);assert.equal(r.ok,true);assert.match(r.code,/local players=game/);assert.match(r.code,/local teams=game/);assert.match(r.code,/return players/);assert.equal(r.report.renamedVariables.length,2);
  const r2=clean('local v1=game:GetService("Players")\nv1=game:GetService("Teams")\nreturn v1');assert.equal(r2.report.renamedVariables.length,0);
});
test('name collisions, globals, table keys, strings, comments and unresolved placeholders stay intact',()=>{
  const source='local players=1\nlocal v1=game:GetService("Players")\nlocal data={v1=v1, ["v1"]=unresolved_1}\nprint(data.v1, v1) -- v1\nreturn UNKNOWN_CALL, players';
  const r=clean(source); assert.equal(r.ok,true);
  assert.match(r.code,/local players2=game/); assert.match(r.code,/\{v1=players2, \["v1"\]=unresolved_1\}/);assert.match(r.code,/data\.v1, players2\) -- v1/);
  assert.equal(r.report.confidence,'PARTIAL'); assert.equal(r.report.original.unresolvedCount,2);
});
test('generated parameters are named from a sole explicit assignment, preserving varargs and returns',()=>{
  const source='local function f(A0_2, ...) obj.WalkSpeed=A0_2 return ... end\nreturn f';
  const r=clean(source);assert.equal(r.ok,true);assert.equal(r.code,'local function f(walkSpeed, ...) obj.WalkSpeed=walkSpeed return ... end\nreturn f');
});
test('large repeated tables and guards remain unchanged',()=>{
  const source=`local v1,v2\nlocal data={${Array.from({length:201},(_,i)=>`[${i+1}]=v${i%2+1}`).join(',')}}\nif UNKNOWN_ENV then error("guard") end\nreturn data`;
  const r=clean(source);assert.equal(r.ok,true);assert.equal(r.code,source);assert.equal(r.report.original.largestTable,201);assert.equal(r.report.original.tableDetails[0].period,2);assert.equal(r.report.original.unresolvedCount,1);
});
test('no change from direct property lookup to GetService and no invented missing constants',()=>{
  const source='local v1=game.Players\nlocal v2=v1.LocalPlayer\nlocal unresolved_9\nreturn v2.Character:WaitForChild(unresolved_9)';
  const r=clean(source);assert.equal(r.ok,true);assert.match(r.code,/game\.Players/);assert.doesNotMatch(r.code,/GetService|"Humanoid"/);assert.match(r.code,/WaitForChild\(unresolved_9\)/);
});
test('unsupported syntax, unknown dialect, size and parse errors fail closed',()=>{
  assert.equal(clean('local x: number = 1',{dialect:'luau'}).ok,true);
  assert.equal(clean('::x:: goto x',{dialect:'luau'}).ok,false);
  assert.equal(clean('local x <const> = 1',{dialect:'lua54'}).ok,true);
  assert.equal(clean('if )').code,'PARSE_FAILED');
  assert.equal(clean('x'.repeat(1048577)).code,'INPUT_LIMIT');
  assert.equal(clean('return 1',{dialect:'lua53'}).ok,true);
});
test('untrusted source is parsed as data and stays present',()=>{
  const source='os.execute("touch /tmp/arena-cleaner-should-not-exist")\nloadstring("bad")()';
  const r=clean(source);assert.equal(r.ok,true);assert.equal(r.code,source);
});
test('multi-return assignments, closures, function calls and guards are not deleted or reordered',()=>{
  const source='local function f(...)\n local v1,v2 = ...\n if UNKNOWN_ENV then error("guard") end\n local function g() return v1,v2 end\n return g(), ...\nend\nreturn f';
  const r=clean(source); assert.equal(r.ok,true); assert.equal(r.code,source);assert.equal(r.report.original.functions,2);assert.equal(r.report.removedStatements.length,0);
});
test('does not infer table repetition for expressions with side effects or nonsequential keys',()=>{
  const r=clean('local a={f(),f(),f(),f()}\nlocal b={[1]=x,[3]=x}\nreturn a,b');
  assert.equal(r.ok,true); assert.equal(r.report.original.tableDetails[0].period,null);assert.equal(r.report.original.tableDetails[1].sequential,false);
});
test('labels adjacent decompiler register lookup chains while preserving unresolved child and every operation',()=>{
 const source=`local function f(walkSpeed)
  local unresolved_7
  local L1_2, L2_2, L3_2
  L1_2 = game
  L1_2 = L1_2.Players
  L1_2 = L1_2.LocalPlayer
  L1_2 = L1_2.Character
  L1_2 = L1_2:WaitForChild(unresolved_7)
  L1_2.WalkSpeed = walkSpeed
  return
end`;
 const r=clean(source);assert.equal(r.ok,true);assert.match(r.code,/local walkSpeedTarget\n/);assert.doesNotMatch(r.code,/L2_2|L3_2/);
 assert.match(r.code,/walkSpeedTarget = game\.Players\.LocalPlayer\.Character:WaitForChild\(unresolved_7\)/);
 assert.match(r.code,/walkSpeedTarget.WalkSpeed = walkSpeed/);assert.doesNotMatch(r.code,/"Humanoid"|GetService/);
 assert.equal(r.report.renamedVariables.length,1);assert.equal(r.report.confidence,'PARTIAL');
});
test('does not label a register lookup chain when it has unrelated writes',()=>{
 const source='local v1\nv1=game\nv1=v1.Players\nv1=other\nreturn v1';
 const r=clean(source);assert.equal(r.ok,true);assert.equal(r.report.renamedVariables.length,0);assert.equal(r.code,'local v1\nv1=game.Players\nv1=other\nreturn v1');
});
test('renames separate shadowed lookup chains with collision-free labels',()=>{
 const source='local players=1\ndo local v1\nv1=game\nv1=v1.Players\nprint(v1) end\ndo local v1\nv1=game\nv1=v1.Players\nprint(v1) end';
 const r=clean(source);assert.equal(r.ok,true);assert.match(r.code,/local players2/);assert.match(r.code,/local players3/);assert.equal(r.report.renamedVariables.length,2);
});
test('labels a table and a CreateWindow result from explicit syntax without changing entries or calls',()=>{
 const source='local v3={ [1]=x, [2]=x, [3]=x }\nlocal v6=library.CreateWindow(library, options)\nreturn v3,v6';
 const r=clean(source);assert.equal(r.ok,true);assert.match(r.code,/local values=\{ \[1\]=x, \[2\]=x, \[3\]=x \}/);assert.match(r.code,/local window=library.CreateWindow\(library, options\)/);
});
test('labels a reused window register without removing its earlier uses or changing arguments',()=>{
 const source='local v6,v7\nv6=v2\nfor v7=1,v6 do print(v7) end\nv6=v5.CreateWindow(v7, unresolved_1)\nv6.AddSlider(v6, {})';
 const r=clean(source);assert.equal(r.ok,true);assert.match(r.code,/windowRegister=v2/);assert.match(r.code,/for v7=1,windowRegister/);assert.match(r.code,/windowRegister=v5.CreateWindow\(v7, unresolved_1\)/);assert.match(r.code,/windowRegister.AddSlider\(windowRegister, \{\}\)/);assert.equal(r.report.confidence,'PARTIAL');
});
test('does not label a reused window register if another value is written later or a closure captures it',()=>{
 for(const source of ['local v6\nv6=other\nv6=lib.CreateWindow(x)\nv6=other\nreturn v6','local v6\nv6=other\nv6=lib.CreateWindow(x)\nlocal function f() return v6 end\nreturn f']) {
  const r=clean(source);assert.equal(r.ok,true);assert.equal(r.code,source);
 }
});
test('labels reused option and callback registers without merging or deleting definitions',()=>{
 const source='local v14,v15\nv14={text="WalkSpeed",min=1,max=1000}\nfunction v15(x) object.WalkSpeed=x end\nv14.callback=v15\nadd(v14)\nv14={text="JumpPower",min=1,max=1000}\nfunction v15(x) object.JumpPower=x end\nv14.callback=v15\nadd(v14)';
 const r=clean(source);assert.equal(r.ok,true);
 assert.match(r.code,/optionsRegister=\{text="WalkSpeed"/);assert.match(r.code,/optionsRegister=\{text="JumpPower"/);
 assert.equal((r.code.match(/function callbackRegister\(/g)??[]).length,2);assert.equal((r.code.match(/add\(optionsRegister\)/g)??[]).length,2);
});
test('does not call mixed-purpose function and table registers callbacks or options',()=>{
 const source='local v14,v15\nv14={text="WalkSpeed"}\nv14=other\nfunction v15() return end\nv15=other\nreturn v14,v15';
 const r=clean(source);assert.equal(r.ok,true);
 assert.equal(r.code,source.replace('function v15() return end','function v15()  end'));
});

test('normalizes Roblox bracket access through AST and renames generated registers after normalization',()=>{
 const source='local reg_15=Instance["new"]("Frame")\nlocal reg_16=game["Players"]\nreturn reg_15,reg_16';
 const r=clean(source);assert.equal(r.ok,true);
 assert.equal(r.code,'local frame=Instance.new("Frame")\nlocal players=game:GetService("Players")\nreturn frame,players');
 assert.deepEqual(r.report.renamedVariables.map(item=>[item.from,item.to]),[['reg_15','frame'],['reg_16','players']]);
 assert.deepEqual(r.report.transformations.filter(item=>['dot-property-access','roblox-service-lookup'].includes(item.kind)).map(item=>item.kind),['dot-property-access','roblox-service-lookup']);
});

test('derives Instance local roles only from explicit class and unique literal Name evidence',()=>{
 const source=[
  'local r1=Instance.new("ScreenGui")',
  'local r2=Instance.new("Frame"); r2.Name="MainFrame"',
  'local r3=Instance.new("TextLabel"); r3["Name"]="Title"',
  'local r4=Instance.new("TextBox"); r4.Name="KeyBox"',
  'local r5=Instance.new("TextButton"); r5.Name="CheckKeyBtn"',
  'local r6=Instance.new("TextButton"); r6.Name="CloseButton"',
  'return r1,r2,r3,r4,r5,r6',
 ].join('\n');
 const r=clean(source);assert.equal(r.ok,true);
 for(const name of ['screenGui','mainFrame','titleLabel','keyBox','checkKeyButton','closeButton'])assert.match(r.code,new RegExp(`\\b${name}\\b`));
 assert.deepEqual(r.report.renamedVariables.map(item=>item.to),['screenGui','mainFrame','titleLabel','keyBox','checkKeyButton','closeButton']);
 assert.match(r.code,/titleLabel\.Name="Title"/,'identifier-like property writes use equivalent dot indexing');
 assert.match(r.report.renamedVariables.find(item=>item.to==='titleLabel').reason,/not original-name recovery/);
});

test('ambiguous Name values fall back to class roles and captured references rename together',()=>{
 const source='local reg_1=Instance.new("TextLabel")\nreg_1.Name="First"\nreg_1.Name="Second"\nlocal reg_2=Instance.new("Frame")\nlocal f=function() return reg_2.Name end\nreturn reg_1,f';
 const r=clean(source);assert.equal(r.ok,true);
 assert.match(r.code,/local label=Instance.new/);
 assert.match(r.code,/local frame=Instance.new/);
 assert.match(r.code,/return frame\.Name/);
 assert.match(r.code,/label\.Name="First"/);
});

test('normalizes nested Roblox access inside-out with a bounded AST/reparse loop',()=>{
 const source='local v1=game["Players"]["LocalPlayer"]["Character"]\nreturn v1';
 const r=clean(source);assert.equal(r.ok,true);
 assert.match(r.code,/game:GetService\("Players"\)\.LocalPlayer\.Character/);
 assert.doesNotMatch(r.code,/\["(?:Players|LocalPlayer|Character)"\]/);
 assert.equal(r.report.transformations.filter(item=>item.kind==='roblox-service-lookup').length,1);
 assert.equal(r.report.transformations.filter(item=>item.kind==='dot-property-access').length,2);
});

test('strips parsed comments without touching comment-like string literals or token boundaries',()=>{
  const source='-- header\nlocal text = "-- still data" -- trailing\nreturn text';
  const result=clean(source,{dialect:'lua51',stripComments:true});
  assert.equal(result.ok,true,result.code);
  assert.doesNotMatch(result.code,/header|trailing/);
  assert.match(result.code,/"-- still data"/);
  assert.match(result.code,/return text/);
  assert.ok(result.report.transformations.filter(item=>item.kind==='remove-comment').length===2);
});

test('comment cleanup preserves parsed compiler directives while removing ordinary comments',()=>{
  const source='--!strict\n-- ordinary note\nlocal value: number = 1\nreturn value';
  const result=clean(source,{dialect:'luau',stripComments:true});
  assert.equal(result.ok,true,result.code);
  assert.match(result.code,/--!strict/);
  assert.doesNotMatch(result.code,/ordinary note/);
  assert.match(result.code,/return value/);
});

test('strips only recognized Hercules and Renamer diagnostics when explicitly requested',()=>{
 const source='-- Decompiled by deobfhercules (Hercules VM path, v2 primary)\n-- Keep this source comment\nlocal reg_1=Instance.new("Frame") -- proto 0 elided (antitamper/string-decoder)\n-- Automatic Renamer: synthetic identifiers normalized (1 names)\nreturn reg_1';
 const untouched=clean(source);assert.equal(untouched.ok,true);assert.match(untouched.code,/Decompiled by deobfhercules/);assert.match(untouched.code,/Keep this source comment/);
 const r=clean(source,{stripDecompilerComments:true});assert.equal(r.ok,true);
 assert.doesNotMatch(r.code,/Decompiled by deobfhercules|proto 0 elided|Automatic Renamer/);
 assert.match(r.code,/Keep this source comment/);assert.match(r.code,/return frame/);
 assert.equal(r.report.transformations.filter(item=>item.kind==='remove-decompiler-comment').length,3);
 const authored='-- Top-level: a source-authored note\nreturn 1';
 assert.equal(clean(authored,{stripDecompilerComments:true}).code,authored,
  'Hercules diagnostic prefixes are not stripped without the Hercules VM header');
});

test('does not reinterpret a shadowed game binding as the Roblox global service API',()=>{
 const source='local game=proxy\nreturn game["Players"]';
 const r=clean(source);assert.equal(r.ok,true);
 assert.equal(r.code,'local game=proxy\nreturn game.Players');
 assert.doesNotMatch(r.code,/GetService/);
});

test('rewrites identifier-like string-index writes to dot properties but not service lookups',()=>{
 const source='game["Players"] = replacement\nreturn game["Players"]';
 const r=clean(source);assert.equal(r.ok,true);
 assert.equal(r.code,'game.Players = replacement\nreturn game:GetService("Players")');
});

test('simplifies only exact Roblox datatype constructor identities and explains rejections',()=>{
 const source='return UDim2.new(0, 5, 0, 7), UDim2.new(0, width, 0, 7), UDim2.new(0, 0.5, 0), UDim2.new(0.5, 0, 0.25, 0), Vector2.new(1, 0), Vector2.new(1, 1), Color3.fromRGB(255, 0, 0), Color3.fromRGB(255, 255, 255), Color3.fromRGB(20, 20)';
 const r=clean(source);assert.equal(r.ok,true);
 assert.match(r.code,/UDim2\.fromOffset\(5, 7\)/);
 assert.match(r.code,/UDim2\.fromOffset\(width, 7\)/);assert.match(r.code,/UDim2\.fromScale\(0\.5, 0\.25\)/);
 assert.match(r.code,/Vector2\.xAxis/);assert.match(r.code,/Vector2\.one/);assert.match(r.code,/Color3\.new\(1, 0, 0\)/);assert.match(r.code,/Color3\.new\(1, 1, 1\)/);
 assert.match(r.code,/Color3\.fromRGB\(20, 20\)/);
 assert.match(r.code,/UDim2\.new\(0, 0\.5, 0\)/);
 assert.ok(r.report.rejectedAstTransformations.some(item=>item.constructor==='UDim2'&&item.reason==='wrong-arity:4-expected-3-found'));
 const rejectedOnly=clean('return UDim2.new(1, 2, 3)');assert.equal(rejectedOnly.ok,true);
 assert.equal(rejectedOnly.report.rejectedAstTransformations.length,1,'rejections are reported even if no edit is made');
 assert.equal(rejectedOnly.report.rejectedAstTransformations[0].occurrences,1);
 const shadowed=clean('local UDim2=fake\nreturn UDim2.new(0, 2, 0, 3)');assert.equal(shadowed.ok,true);
 assert.match(shadowed.code,/UDim2\.new\(0, 2, 0, 3\)/);
});

test('removes only terminal zero-value returns from function paths',()=>{
 const r=clean('local f=function() if condition then return end; return end; return f');assert.equal(r.ok,true);
 assert.doesNotMatch(r.code,/return\s+end/);
 assert.equal(r.report.removedStatements.filter(item=>item.kind==='terminal-bare-return').length,2);
 const guarded=clean('local f=function() if condition then return end; sideEffect(); return end; return f');
 assert.equal(guarded.ok,true);assert.match(guarded.code,/if condition then return end/);
});

test('keeps dynamic and non-identifier string keys unchanged',()=>{
 const source='local key="Name"\nlocal a=obj[key]\nlocal b=obj["Display Name"]\nreturn a,b';
 const r=clean(source);assert.equal(r.ok,true);assert.equal(r.code,source);
});
