'use strict';

const luaparse = require('luaparse');

// Remove only paired goto/label markers that are the final control-flow
// statements of sibling branches. No executable statements are moved or
// deleted. This is a conservative repair for VM output whose jumps merely
// join at a branch tail, not a general goto structurer.
function removeTerminalBranchGotos(input) {
  const unchanged = { source: input, changed: 0 };
  if (Buffer.byteLength(input, 'utf8') > 1024 * 1024) return unchanged;
  let source = input;
  let changed = 0;
  try {
    for (let pass = 0; pass < 64; pass += 1) {
      // Initialize luaparse's lexer without consuming the source. The same
      // parser is used below for structure and final scope validation.
      luaparse.parse(source, { luaVersion: '5.3', ranges: true, wait: true });
      const tokens = [];
      for (;;) {
        const token = luaparse.lex();
        if (token.type === luaparse.tokenTypes.EOF) break;
        tokens.push(token);
      }
      const markers = [];
      for (let i = 0; i < tokens.length; i += 1) {
        const a = tokens[i], b = tokens[i + 1], c = tokens[i + 2];
        let marker = null;
        if (a.value === 'goto' && b?.type === luaparse.tokenTypes.Identifier) {
          marker = { kind: 'goto', name: b.value, start: a.range[0], end: b.range[1] };
          i += 1;
        } else if (a.value === '::' && b?.type === luaparse.tokenTypes.Identifier && c?.value === '::') {
          marker = { kind: 'label', name: b.value, start: a.range[0], end: c.range[1] };
          i += 2;
        }
        if (!marker) continue;
        if (/[\r\n]/.test(source.slice(marker.start, marker.end))) return unchanged;
        markers.push(marker);
      }
      if (!markers.some((marker) => marker.kind === 'goto')) return { source, changed };
      if (source.length * markers.length > 32 * 1024 * 1024) return unchanged;

      // Replace markers with empty do/end statements while preserving offsets.
      // The original spelling is removed only after a conservative AST proof.
      if (markers.some((marker) => marker.end - marker.start < 6)) return unchanged;
      let masked = source;
      for (const marker of [...markers].reverse()) {
        masked = masked.slice(0, marker.start) + 'do end'
          + ' '.repeat(marker.end - marker.start - 6) + masked.slice(marker.end);
      }
      const ast = luaparse.parse(masked, { luaVersion: '5.3', ranges: true });
      const markerStarts = new Map(markers.map((marker) => [marker.start, marker]));
      const scopes = [];
      const makeBlock = (body, parent, ownerIndex, scope) => ({ body, parent, ownerIndex, scope, markers: new Map() });
      const visitBlock = (block) => {
        for (let index = 0; index < block.body.length; index += 1) {
          const node = block.body[index];
          const marker = markerStarts.get(node.range?.[0]);
          if (marker && node.type === 'DoStatement' && node.body.length === 0) {
            marker.block = block;
            marker.index = index;
            block.markers.set(index, marker);
          } else visitNode(node, block, index);
        }
      };
      const childBlock = (body, parent, ownerIndex, scope) => {
        const child = makeBlock(body || [], parent, ownerIndex, scope);
        visitBlock(child);
      };
      const visitNode = (node, parent, ownerIndex) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const item of node) visitNode(item, parent, ownerIndex);
          return;
        }
        if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') {
          const scope = {};
          scopes.push(scope);
          childBlock(node.body || [], null, null, scope);
          return;
        }
        if (node.type === 'IfStatement') {
          for (const clause of node.clauses || []) childBlock(clause.body, parent, ownerIndex, parent.scope);
          for (const [key, value] of Object.entries(node)) {
            if (key !== 'clauses' && key !== 'range') visitNode(value, parent, ownerIndex);
          }
          return;
        }
        if (['DoStatement', 'WhileStatement', 'RepeatStatement', 'ForNumericStatement', 'ForGenericStatement'].includes(node.type)) {
          for (const [key, value] of Object.entries(node)) {
            if (key !== 'body' && key !== 'range') visitNode(value, parent, ownerIndex);
          }
          childBlock(node.body, parent, ownerIndex, parent.scope);
          return;
        }
        for (const [key, value] of Object.entries(node)) {
          if (key !== 'range') visitNode(value, parent, ownerIndex);
        }
      };
      const rootScope = {};
      scopes.push(rootScope);
      const root = makeBlock(ast.body, null, null, rootScope);
      visitBlock(root);

      const ancestors = (block) => {
        const list = [];
        for (let at = block; at; at = at.parent) list.push(at);
        return list;
      };
      const commonBlock = (left, right) => {
        const rightSet = new Set(ancestors(right));
        return ancestors(left).find((block) => rightSet.has(block)) || null;
      };
      const firstChild = (block, ancestor) => {
        let at = block;
        while (at?.parent && at.parent !== ancestor) at = at.parent;
        return at?.parent === ancestor ? at : null;
      };
      const onlyMarkersAfter = (block, index) => {
        for (let i = index + 1; i < block.body.length; i += 1) {
          if (!block.markers.has(i)) return false;
        }
        return true;
      };
      const reachesTail = (marker, ancestor) => {
        if (!onlyMarkersAfter(marker.block, marker.index)) return false;
        for (let at = marker.block; at && at !== ancestor; at = at.parent) {
          if (!at.parent || !onlyMarkersAfter(at.parent, at.ownerIndex)) return false;
        }
        return true;
      };

      let pair = null;
      for (const scope of scopes) {
        const scoped = markers.filter((marker) => marker.block?.scope === scope);
        const labels = scoped.filter((marker) => marker.kind === 'label');
        const jumps = scoped.filter((marker) => marker.kind === 'goto');
        for (const label of labels) {
          const matching = jumps.filter((jump) => jump.name === label.name);
          if (matching.length !== 1 || labels.filter((item) => item.name === label.name).length !== 1) continue;
          const jump = matching[0];
          const common = commonBlock(jump.block, label.block);
          if (!common || !reachesTail(jump, common) || !reachesTail(label, common)) continue;
          if (jump.block !== common && label.block !== common) {
            const from = firstChild(jump.block, common);
            const to = firstChild(label.block, common);
            if (!from || !to || from.ownerIndex !== to.ownerIndex) continue;
          }
          pair = [jump, label];
          break;
        }
        if (pair) break;
      }
      if (!pair) return changed ? { source, changed } : unchanged;
      for (const marker of pair.sort((a, b) => b.start - a.start)) {
        source = source.slice(0, marker.start) + source.slice(marker.end);
      }
      changed += 1;
    }
  } catch {
    return changed ? { source, changed } : unchanged;
  }
  return changed ? { source, changed } : unchanged;
}

module.exports = { removeTerminalBranchGotos };
