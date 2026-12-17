'use strict';

// Runtime entry instrumentation for the isolated Luau Names Logger. This does
// not decrypt by itself: it adds a bounded callback at function bodies in the
// source that reaches the interpreter, including source passed to loadstring.
// Unsupported or ambiguous syntax is left byte-for-byte unchanged.
const path = require('node:path');
const SEARCH = [__dirname, process.cwd(), path.resolve(__dirname, '../DiscordBot'), '/app'];
const MAX_FUNCTIONS = 5000;
const MAX_NODES = 250000;

function inferName(node, source, index) {
  if (node.type === 'function_declaration') {
    const declaration = node.childForFieldName('name');
    if (declaration) return declaration.text.slice(0, 120);
  }
  let current = node;
  while (current?.parent && current.parent.type !== 'source_file') {
    const parent = current.parent;
    if (parent.type === 'expression_list' && parent.parent?.type === 'assignment_statement') {
      const assignment = parent.parent;
      const right = assignment.namedChildren.find(child => child.type === 'expression_list');
      const left = assignment.namedChildren.find(child => child.type === 'variable_list');
      const target = left?.namedChildren[index];
      if (right === parent && target) return target.text.slice(0, 120);
    }
    if (parent.type === 'field') {
      const key = parent.namedChildren[0];
      if (key && key !== node && key.type === 'identifier') return key.text.slice(0, 120);
    }
    current = parent;
  }
  return `anonymous@${node.startPosition.row + 1}`;
}

function instrumentNameCalls(source, { hookName, sourceKind = 'input', maxFunctions = MAX_FUNCTIONS } = {}) {
  const unchanged = (reason, functions = 0) => ({source, instrumented:0, functions, skipped:Math.max(0, functions), reason});
  if (typeof source !== 'string' || !source.length) return unchanged('empty');
  if (typeof hookName !== 'string' || !/^__arena_name_logger_[a-f0-9]{24}$/.test(hookName)) return unchanged('invalid-hook-name');
  const escaped = hookName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(^|[^A-Za-z0-9_])${escaped}($|[^A-Za-z0-9_])`).test(source)) return unchanged('hook-name-collision');
  let tree;
  try {
    const Parser = require(require.resolve('tree-sitter', {paths:SEARCH}));
    const Luau = require(require.resolve('tree-sitter-luau', {paths:SEARCH}));
    const parser = new Parser(); parser.setLanguage(Luau);
    tree = parser.parse(source);
    if (tree.rootNode.hasError) return unchanged('unsupported-syntax');
    const funcs = [];
    const stack = [tree.rootNode];
    let visited = 0;
    while (stack.length) {
      const node = stack.pop();
      if (++visited > MAX_NODES) return unchanged('node-limit');
      if (node.type === 'function_definition' || node.type === 'function_declaration') {
        funcs.push(node);
        if (funcs.length > maxFunctions) return unchanged('function-limit', funcs.length);
      }
      for (let i = node.namedChildCount - 1; i >= 0; i--) stack.push(node.namedChild(i));
    }
    if (!funcs.length) return {source, instrumented:0, functions:0, skipped:0, reason:'no-functions'};
    const edits = [];
    for (const fn of funcs) {
      const body = fn.childForFieldName('body') || fn.namedChildren.find(child => child.type === 'block');
      if (!body) continue;
      let name = inferName(fn, source, 0);
      // For multiple functions on one assignment, use the corresponding lvalue.
      if (fn.type === 'function_definition' && fn.parent?.type === 'expression_list' && fn.parent.parent?.type === 'assignment_statement') {
        const rhs = fn.parent;
        const assignment = rhs.parent;
        const left = assignment.namedChildren.find(child => child.type === 'variable_list');
        const rhsFunctions = rhs.namedChildren.filter(child => child.type === 'function_definition');
        const index = Math.max(0, rhsFunctions.indexOf(fn));
        if (left?.namedChildren[index]) name = left.namedChildren[index].text.slice(0, 120);
      }
      if (fn.type === 'function_definition' && fn.parent?.type === 'field') {
        const fieldName = fn.parent.namedChildren[0];
        if (fieldName?.type === 'identifier') name = fieldName.text.slice(0, 120);
      }
      const line = fn.startPosition.row + 1;
      const label = JSON.stringify(name);
      const kind = JSON.stringify(sourceKind);
      edits.push({at:body.startIndex, text:`${hookName}(${label},${line},${kind}); `});
    }
    if (!edits.length) return unchanged('no-function-bodies', funcs.length);
    edits.sort((a,b) => b.at - a.at);
    let output = source;
    for (const edit of edits) output = output.slice(0, edit.at) + edit.text + output.slice(edit.at);
    return {source:output, instrumented:edits.length, functions:funcs.length, skipped:funcs.length-edits.length, reason:null};
  } catch {
    return unchanged('parser-unavailable');
  } finally {
    if (typeof tree?.delete === 'function') tree.delete();
  }
}

module.exports = {instrumentNameCalls, MAX_FUNCTIONS};
