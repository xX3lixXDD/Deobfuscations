import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {clean} from '../src/cleaner.js';
import {parse} from '../src/parser.js';
import {walk} from '../src/ast.js';

function astShape(source) {
  const parsed=parse(source,'lua51');assert.equal(parsed.ok,true,parsed.code);
  const shape={instanceConstructions:0,eventConnectCalls:0,functionNodes:0,multipleReturnStatements:0};
  const property=node=>node?.type==='MemberExpression'?node.identifier?.name:
    node?.type==='IndexExpression'&&node.index?.type==='StringLiteral'?node.index.raw?.slice(1,-1):null;
  walk(parsed.ast,node=>{
    if(node.type==='FunctionDeclaration')shape.functionNodes++;
    if(node.type==='ReturnStatement'&&node.arguments.length>1)shape.multipleReturnStatements++;
    if(node.type!=='CallExpression')return;
    if(property(node.base)==='Connect')shape.eventConnectCalls++;
    if(property(node.base)==='new'&&node.base?.base?.type==='Identifier'&&node.base.base.name==='Instance')shape.instanceConstructions++;
  });
  return shape;
}

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const primary=path.join(root,'Hercules/deobfuscator/primary');
const sample=path.join(primary,'test_samples/sample_calculator_maximum.lua');
const v1GuiSample=path.join(root,'DiscordBot/test/fixtures/hercules-0348a2b633398b80.lua');

test('checked-in external Hercules sample pair has valid comment-free output and keeps loader operations',()=>{
  const sampleDir=path.join(root,'Hercules/Sample');
  const encrypted=readFileSync(path.join(sampleDir,'b42c025d1c3ba395.encrypted.lua'),'utf8');
  const output=readFileSync(path.join(sampleDir,'b42c025d1c3ba395.deobfuscated.lua'),'utf8');
  assert.ok(encrypted.length>100000);
  const parsed=parse(output,'lua51');assert.equal(parsed.ok,true,parsed.code);
  assert.equal(parsed.ast.comments.length,0);
  assert.ok(output.includes('game:HttpGet'));
  assert.ok(output.includes('loadstring(httpResponse)'));
  assert.ok(output.includes('compiledChunk()'));
});

test('six external Hercules tier samples remain raw parser-valid outputs, two per tier',()=>{
  const cases=[
    ['Maximum','e81803348385f1e2',135316,1279],['Maximum','e358b1be4b7667a9',135636,655],
    ['Medium','b42c025d1c3ba395',137163,612],['Medium','4eb5c7efb6f3ce5b',137439,704],
    ['Minimum','487a91c7a0a3b7ed',133116,658],['Minimum','91ea454d7439af66',134480,650],
  ];
  for(const [tier,name,inputBytes,outputBytes] of cases) {
    const dir=path.join(root,'Hercules/Sample',tier);
    const input=readFileSync(path.join(dir,`${name}.encrypted.lua`));
    const output=readFileSync(path.join(dir,`${name}.deobfuscated.raw.lua`),'utf8');
    assert.equal(input.length,inputBytes,`${tier}/${name} input must stay byte-for-byte`);
    assert.equal(Buffer.byteLength(output),outputBytes,`${tier}/${name} raw output must stay unmodified`);
    const parsed=parse(output,'lua51');assert.equal(parsed.ok,true,`${tier}/${name}: ${parsed.code}`);
    assert.ok(parsed.ast.comments.length>0,`${tier}/${name} must retain the raw adapter comments`);
  }
});

test('Hercules V2 calculator sample gets AST cleanup without executing its payload', {timeout:30000},()=>{
  const script=[
    'import sys',
    'from pathlib import Path',
    'sys.path.insert(0, sys.argv[1])',
    'from deobfhercules import deobfuscate',
    'result = deobfuscate(Path(sys.argv[2]).read_text(encoding="utf-8"))',
    'if not result.success or result.mode != "decompiled": raise SystemExit("Hercules sample did not statically decompile")',
    'sys.stdout.write(result.output)',
  ].join('\n');
  const child=spawnSync(process.env.PYTHON||'python3',['-B','-s','-E','-c',script,primary,sample],{
    cwd:root,encoding:'utf8',timeout:20000,maxBuffer:2*1024*1024,
  });
  assert.equal(child.status,0,child.stderr||child.error?.message);
  const before=child.stdout;
  assert.match(before,/local v1 = 2/);
  assert.match(before,/proto 0 elided/);
  const result=clean(before,{stripDecompilerComments:true});
  assert.equal(result.ok,true,result.code);
  assert.doesNotMatch(result.code,/proto 0 elided|Candidate quality scores:|Recovery method:/);
  assert.doesNotMatch(result.code,/local v1 = 2|local v2 = 3/);
  assert.match(result.code,/local addValues = function/);
  assert.match(result.code,/local multiplyValues = function/);
  assert.match(result.code,/local addValues2 = function/);
  assert.match(result.code,/return \(a1 \+ a2\)/);
  assert.equal(result.report.renamedVariables.some(item=>item.from==='a1'||item.from==='a2'),false,
    'unknown decompiler parameters are not given invented source names');
  assert.ok(result.report.transformations.some(item=>item.kind==='remove-unused-local-registers'));
  assert.ok(result.report.transformations.some(item=>item.kind==='remove-decompiler-comment'));
});

test('Hercules V1.6.2 GUI is compatibility-only; a version-verified V2 GUI fixture remains unavailable', {timeout:30000},t=>{
  const original=readFileSync(v1GuiSample,'utf8');
  assert.match(original,/Obfuscated by Hercules v1\.6\.2/i);
  const script=[
    'import sys',
    'from pathlib import Path',
    'sys.path.insert(0, sys.argv[1])',
    'from deobfhercules import deobfuscate',
    'result = deobfuscate(Path(sys.argv[2]).read_text(encoding="utf-8"))',
    'if not result.success or result.mode != "decompiled": raise SystemExit("V1 GUI fixture did not statically decompile")',
    'sys.stdout.write(result.output)',
  ].join('\n');
  const child=spawnSync(process.env.PYTHON||'python3',['-B','-s','-E','-c',script,primary,v1GuiSample],{
    cwd:root,encoding:'utf8',timeout:20000,maxBuffer:2*1024*1024,
  });
  assert.equal(child.status,0,child.stderr||child.error?.message);
  const before=child.stdout;
  assert.match(before,/v1 fallback/i,'the output path is explicitly recorded; this is not a V2 result');
  assert.match(before,/ScreenGui/);
  assert.match(before,/TextButton/);
  assert.match(before,/MouseButton1Click/);
  assert.match(before,/:Connect\(function\(\)/);
  const result=clean(before,{stripDecompilerComments:true});
  assert.equal(result.ok,true,result.code);
  assert.equal(result.report.quality.v2GuiFixture.status,'UNAVAILABLE');
  assert.ok(result.report.guiReconstruction.summary.instanceCandidates>=7);
  assert.ok(result.report.guiReconstruction.summary.eventConnections>=3);
  assert.ok(result.report.guiReconstruction.summary.hierarchyLinks>=6);
  assert.match(result.code,/local checkKeyButton = Instance\.new\("TextButton"\)/);
  assert.match(result.code,/checkKeyButton\.MouseButton1Click:Connect\(function\(\)/);
  assert.match(result.code,/local keyBox = Instance\.new\("TextBox"\)/);
  const beforeShape=astShape(before),afterShape=astShape(result.code);
  assert.deepEqual(afterShape,beforeShape,'AST operation shape is unchanged; this is structural validation, not behavioral proof');
  t.diagnostic(JSON.stringify({fixture:'Hercules V1.6.2 compatibility only',v2GuiFixture:result.report.quality.v2GuiFixture.status,
    counts:result.report.quality.counts,gui:result.report.quality.gui}));
});
