'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('./normalize-macros');
const prefix = '--[[\n\ndiscord.gg/25ms\n\n--]]\n';

test('reconstructs nested comparisons and lazy operators', () => {
  const input = prefix + 'return _25msIF(_25msOR(_25msLE(a,b),function()return(_25msEQ(c,d))end))';
  const result = normalize(input);
  assert.equal(result.count, 4);
  assert.match(result.output, /\(a\)<\(b\)/);
  assert.match(result.output, /\)or\(/);
  assert.match(result.output, /\(c\)==\(d\)/);
  assert.doesNotMatch(result.output, /_25ms(?:IF|OR|LE|EQ)/);
});

test('keeps strings and comments unchanged', () => {
  const input = prefix + 'local s="_25msEQ(1,2)" -- _25msIF(x)\nreturn _25msNOT(false)';
  const out = normalize(input).output;
  assert.match(out, /"_25msEQ\(1,2\)" -- _25msIF\(x\)/);
  assert.match(out, /not\(false\)/);
});

test('rejects missing banner, shadowed macros and unfamiliar lazy forms', () => {
  assert.throws(() => normalize('return _25msIF(true)'), /banner/);
  assert.throws(() => normalize(prefix + 'local _25msEQ = function(a,b) return false end; _25msEQ = function(a,b) return true end; return _25msEQ(1,2)'), /binding/);
  assert.throws(() => normalize(prefix + 'return _25msOR(a, f)'), /Unsupported/);
  assert.throws(() => normalize(prefix + 'return _25msEQ(1)'), /Unsupported/);
});

test('inlines any anonymous lazy thunk but still refuses identifier operands', () => {
  // A minified emitter writes multi-statement thunks; the laziness contract
  // survives by calling the literal function inline instead of dropping it.
  const input = prefix + 'return _25msAND(a, function() local x = b + 1 return x end)';
  const result = normalize(input);
  assert.equal(result.count, 1);
  assert.match(result.output, /\(\(a\)and\(\(function\(\) local x = b \+ 1 return x end\)\(\)\)\)/);
  assert.doesNotMatch(result.output, /_25msAND/);
  // an identifier operand still cannot be inlined safely
  assert.throws(() => normalize(prefix + 'return _25msAND(a, f)'), /Unsupported/);
});

test('rejects ordinary input rather than producing a fake recovery', () => {
  assert.throws(() => normalize(prefix + 'print("hello")'), /No supported/);
});

test('accepts the helper definition the emitter itself writes', () => {
  // The archive's CLI writes this preamble before the program. Rejecting it made
  // the tool unusable on real output, so one anonymous helper per macro name is
  // accepted as part of the format. Nothing else about the call is relaxed.
  const input = prefix + 'local _25msEQ=function(a,b)\n    print(a,b)\n    return a==b\nend\nreturn _25msEQ(1,2)';
  const result = normalize(input);
  assert.equal(result.count, 1);
  assert.match(result.output, /\(\(1\)==\(2\)\)/);
  assert.doesNotMatch(result.output, /_25msEQ\(/);
  // The helper itself is left exactly as written: it is not rewritten into a
  // comparison, and it is not silently dropped from the output.
  assert.match(result.output, /local _25msEQ=function\(a,b\)/);
});

test('helper definitions do not weaken the shadowing guards', () => {
  const body = 'local _25msEQ=function(a,b) return a==b end\n';
  const refused = [
    // the same macro defined twice
    'local _25msEQ=function(a,b) return 1 end\n',
    // a definition plus a later reassignment
    '_25msEQ=function(a,b) return 1 end\n',
    // a definition plus a nested shadow
    'do local _25msEQ=function(a,b) return 1 end end\n',
    // a macro referenced as a value rather than called
    'local f=_25msEQ\n',
    // a multi-variable declaration
    'local _25msEQ,_25msLE=function(a,b) return a==b end,function(a,b) return a<b end\n',
  ];
  for (const extra of refused) {
    assert.throws(() => normalize(prefix + body + extra + 'return _25msEQ(1,2)'), /binding|Duplicate/,
      'expected refusal for: ' + extra.trim());
  }
});

test('reconstructs the emitter\'s own helper-prefixed output', () => {
  // Shape taken from the archive's generated program: the CLI writes the helper
  // preamble, then the program compares through it many times. This reproduces
  // the preamble and bracket of that shape without redistributing the archive.
  const helper = 'local _25msEQ=function(a,b)\n    print(a,b)\n    return a==b\nend\n';
  const body = 'local t={1,2}\n'
    + 'if _25msEQ(t[1],"string")then t[1]=0 end\n'
    + 'if _25msEQ(t[2],2)then t[2]=1 end\n'
    + 'return t[1],t[2]\n';
  const result = normalize(prefix + helper + body);
  assert.equal(result.count, 2);
  assert.match(result.output, /local _25msEQ=function\(a,b\)/);
  assert.doesNotMatch(result.output, /_25msEQ\(/);
});

test('rewrites the ELSEIF and INDEX identity helpers', () => {
  const body = 'local t={}\n'
    + 'if _25msEQ(1,1)then t[1]=1 elseif _25msELSEIF(_25msEQ(1,2))then t[1]=2 end\n'
    + 'return _25msINDEX(t)[1]\n';
  const result = normalize(prefix + body);
  assert.doesNotMatch(result.output, /_25ms(EQ|ELSEIF|INDEX)\(/);
  assert.match(result.output, /elseif .*==.*then/);
  assert.match(result.output, /return .*t.*\[1\]/);
  assert.equal(result.count, 4, 'expected every helper call to be rewritten');
});

test('accepts Lua 5.3-only input such as a labeled break statement', () => {
  // luaparse's 5.1 grammar rejects `break;` (the semicolon form), which is
  // exactly what the emitter's --pretty renders contain; the reader must
  // fall back to 5.3 instead of refusing the file.
  const body = 'for i=1,3 do\n  if i==2 then break; end\nend\n'
    + 'return _25msEQ(1,1)\n';
  const result = normalize(prefix + body);
  assert.match(result.output, /break/);
  assert.doesNotMatch(result.output, /_25msEQ\(/);
});
