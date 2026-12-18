'use strict';

const LUA54_SUBJECT = /\((local|global|field|method|upvalue) '([^']+)'\)/;
const LUAU_INDEX_NAME = /attempt to index nil with '([^']+)'/;
const ARITHMETIC_TYPES = /attempt to perform arithmetic(?: \([a-z]+\))? on ([a-z]+) and ([a-z]+)/;
const CONCAT_TYPE = /attempt to concatenate ([a-z]+) with ([a-z]+)/;

const NOT_MODELLED_GLOBALS = new Set([
  'TweenInfo', 'collectgarbage', 'getrenv', 'getsenv', 'getreg', 'getgc',
  'getloadedmodules', 'hookfunction', 'getnamecallmethod', 'setreadonly',
  'syn', 'KRNL_LOADED', 'islclosure', 'checkcaller',
]);

const NOT_MODELLED_MEMBERS = new Set([
  'cancel', 'synchronize', 'desynchronize',
  'Base64Encode', 'Base64Decode', 'CompressBuffer', 'DecompressBuffer',
  'ComputeStringHash', 'ComputeBufferHash', 'GetDecompressedBufferSize',
]);

function inferBackend(message, code) {
  if (LUA54_SUBJECT.test(message)) return 'lua54';
  if (/^\[string "/.test(message)) return 'lua54';
  if (/\btarget:\d+:/.test(message)) return 'luau';
  if (/attempt to index nil with/.test(message)) return 'luau';
  if (code === 'SYNTAX_INVALID') return 'luau';
  return 'unknown';
}

function subjectOf(message) {
  const named = LUA54_SUBJECT.exec(message);
  if (named) return { kind: named[1], name: named[2] };
  const indexed = LUAU_INDEX_NAME.exec(message);
  if (indexed) return { kind: 'unknown', name: indexed[1] };
  return { kind: 'unknown', name: null };
}

function nilCall(subject, backend) {
  if (subject.kind === 'local' || subject.kind === 'upvalue') {
    return {
      cause: 'unassigned-local',
      inferred: false,
      explanation: `The chunk declared ${subject.kind} '${subject.name}' and called it before assigning a function. `
        + 'Locals never come from the simulated environment, so a missing Roblox API cannot explain this one: '
        + 'look at the statement that should have assigned it, a dropped or merged line, or a rename that split a declaration from its assignment.',
    };
  }
  if (subject.kind === 'global') {
    if (NOT_MODELLED_GLOBALS.has(subject.name)) {
      return {
        cause: 'not-modelled',
        inferred: true,
        explanation: `'${subject.name}' is not modelled by this environment, so it is nil here and may exist in the client the file was written for.`,
      };
    }
    return {
      cause: 'missing-global',
      inferred: false,
      explanation: `No global named '${subject.name}' exists in the chunk or in the simulated environment.`,
    };
  }
  if (subject.kind === 'field' || subject.kind === 'method') {
    if (NOT_MODELLED_MEMBERS.has(subject.name)) {
      return {
        cause: 'not-modelled-member',
        inferred: true,
        explanation: `'${subject.name}' is not modelled by this environment; the nil is the mock, not the file.`,
      };
    }
    return {
      cause: 'missing-member',
      inferred: false,
      explanation: `The value read as '${subject.name}' was nil: either the member does not exist or it was never set.`,
    };
  }
  return {
    cause: 'unattributed',
    inferred: true,
    explanation: backend === 'luau'
      ? 'Luau does not name the value in this message, so only the line locates it. Compare that line with the trace: a name that never received a value is the usual reading.'
      : 'The message does not name the value that was nil.',
  };
}

function typeMismatch(kind, left, right) {
  const table = left === 'table' || right === 'table';
  return {
    cause: table ? 'type-mismatch-with-table' : 'type-mismatch',
    inferred: true,
    explanation: table
      ? `One operand is a table. If that value came from the simulated environment it is a fidelity gap, not a script bug: PlaceId, JobId, Gravity and Enum values are proxies in this build. The trace shows which value was used.`
      : `Both operands have the wrong types for ${kind}.`,
  };
}

function reportedLocation(message) {
  const patterns = [
    /(?:^|\n)target:(\d+)(?::(\d+))?:/,
    /\[string [^\]]*\]:(\d+)(?::(\d+))?:/,
    /(?:^|\n)[^\n:]+:(\d+):(\d+):/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(message);
    if (match) return { line: Number(match[1]), ...(match[2] ? { column: Number(match[2]), columnBasis: 'runtime-reported' } : {}) };
  }
  return null;
}

function diagnoseRuntimeError(input = {}) {
  const rawMessage = String(input.message || '');
  const message = rawMessage.replace(/[\r\n]+/g, ' ').trim();
  const backend = input.runtime === 'luau' || input.runtime === 'lua54'
    ? input.runtime
    : inferBackend(message, input.code);
  const location = reportedLocation(rawMessage);
  const sourceLines = typeof input.source === 'string' ? input.source.split(/\r?\n/) : [];
  const sourceLine = location?.line ? sourceLines[location.line - 1] : undefined;
  const base = {
    backend, original: message, basis: 'message-shape',
    ...(location ? { location: { ...location, lineBasis: 'runtime-reported', sourceMapping: 'best-effort' } } : {}),
    ...(typeof sourceLine === 'string' ? { sourceLine: sourceLine.slice(0, 300) } : {}),
  };

  if (!message) {
    if (input.code === 'ETIMEDOUT' || /timed? ?out/i.test(String(input.code || ''))) {
      return { ...base, kind: 'timeout', subject: { kind: 'unknown', name: null }, cause: 'wall-clock', inferred: false, explanation: 'The run was stopped by the wall clock, so no error was reported by the script.' };
    }
    return { ...base, kind: 'none', subject: { kind: 'unknown', name: null }, cause: null, inferred: false, explanation: 'The run reported no error.' };
  }

  if (input.code === 'SYNTAX_INVALID' || /\b(expected|unexpected symbol|malformed number)\b/.test(message) || /near '<eof>'/.test(message)) {
    return { ...base, kind: 'syntax', subject: subjectOf(message), cause: 'does-not-compile', inferred: false, explanation: 'The chunk did not compile. Nothing was executed, so no behavior is missing; the file is not valid for this language level (Luau for the Luau backend, Lua 5.4 for the legacy one).' };
  }
  if (/timed out|ETIMEDOUT/i.test(message)) {
    return { ...base, kind: 'timeout', subject: subjectOf(message), cause: 'wall-clock', inferred: false, explanation: 'The run was stopped by the wall clock while the script was still working.' };
  }
  if (/simulated loop budget exhausted/.test(message)) {
    return { ...base, kind: 'budget', subject: subjectOf(message), cause: 'loop-budget', inferred: false, explanation: 'The simulated loop budget stopped the run; this is the environment bounding the run, not a script failure.' };
  }
  if (/^Arena Env:/.test(message)) {
    return { ...base, kind: 'environment', subject: subjectOf(message), cause: 'environment-limit', inferred: false, explanation: 'The environment itself refused the operation.' };
  }

  const subject = subjectOf(message);
  if (/attempt to call a nil value/.test(message)) {
    return { ...base, kind: 'nil-call', subject, ...nilCall(subject, backend) };
  }
  if (/attempt to index (?:a )?nil/.test(message)) {
    if (subject.name === 'new' || subject.name === 'fromRGB' || subject.name === 'Angles') {
      return {
        ...base,
        kind: 'index-nil',
        subject,
        cause: 'not-modelled-constructor',
        inferred: true,
        explanation: `A constructor was indexed on nil, so the class it belongs to does not exist in this environment (TweenInfo is one such class). The nil is the mock, not the file.`,
      };
    }
    return {
      ...base,
      kind: 'index-nil',
      subject,
      cause: subject.kind === 'local' ? 'nil-local' : 'nil-value',
      inferred: true,
      explanation: subject.name
        ? `The value read as '${subject.name}' was nil at that point, so the field before it never received what the file assumes.`
        : 'A value that was nil was indexed; the line that should have set it is the one to read.',
    };
  }
  const arithmetic = ARITHMETIC_TYPES.exec(message);
  if (arithmetic) return { ...base, kind: 'arithmetic', subject, ...typeMismatch('arithmetic', arithmetic[1], arithmetic[2]) };
  const concat = CONCAT_TYPE.exec(message);
  if (concat) return { ...base, kind: 'concatenate', subject, ...typeMismatch('concatenation', concat[1], concat[2]) };
  if (/attempt to compare/.test(message)) {
    return { ...base, kind: 'compare', subject, cause: 'type-mismatch', inferred: true, explanation: 'Two values of different types were compared.' };
  }
  if (/attempt to (?:set|assign)/.test(message)) {
    return { ...base, kind: 'assignment', subject, cause: 'invalid-target', inferred: false, explanation: 'The assignment target does not exist.' };
  }
  return {
    ...base,
    kind: 'reported-error',
    subject,
    cause: 'raised-by-script',
    inferred: false,
    explanation: 'The script raised this error itself; the text is the script\'s own message.',
  };
}

module.exports = { diagnoseRuntimeError, NOT_MODELLED_GLOBALS, NOT_MODELLED_MEMBERS };
