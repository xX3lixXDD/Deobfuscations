'use strict';

const { Kind } = require('../lua/ast');
const { unparen, bindingOf } = require('./detect');

const FLIP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };

function affine(node, pos, depth = 0) {
  const value = unparen(node);
  if (!value || depth > 32) return null;
  if (value.kind === Kind.Number && Number.isFinite(value.value)) {
    return { coefficient: 0, constant: value.value };
  }
  if (value.kind === Kind.Name) {
    return bindingOf(value) === pos ? { coefficient: 1, constant: 0 } : null;
  }
  if (value.kind !== Kind.Binary || (value.operator !== '+' && value.operator !== '-')) return null;
  const left = affine(value.lhs, pos, depth + 1);
  const right = affine(value.rhs, pos, depth + 1);
  if (!left || !right) return null;
  const sign = value.operator === '+' ? 1 : -1;
  const coefficient = left.coefficient + sign * right.coefficient;
  const constant = left.constant + sign * right.constant;
  if (!Number.isFinite(coefficient) || !Number.isFinite(constant)) return null;
  return { coefficient, constant };
}

function cutOf(condition, pos) {
  const node = unparen(condition);
  if (!node || node.kind !== Kind.Binary || !FLIP[node.operator]) return null;
  const left = affine(node.lhs, pos);
  const right = affine(node.rhs, pos);
  if (!left || !right) return null;

  // Normalize an affine comparison to `pos operator threshold`. This handles
  // dispatchers emitted as either `pos < n` or equivalent forms such as
  // `0 > pos - n`, without evaluating or rewriting the source expression.
  let coefficient = left.coefficient - right.coefficient;
  let constant = left.constant - right.constant;
  let operator = node.operator;
  if (!coefficient || !Number.isFinite(coefficient) || !Number.isFinite(constant)) return null;
  if (coefficient < 0) {
    coefficient = -coefficient;
    constant = -constant;
    operator = FLIP[operator];
  }
  const threshold = -constant / coefficient;
  if (!Number.isFinite(threshold)) return null;

  // Block IDs are integers, while a normalized comparison can have a
  // fractional boundary. Convert to an exact half-open integer interval.
  if (operator === '<') return { lo: null, hi: Math.ceil(threshold) };
  if (operator === '<=') return { lo: null, hi: Math.floor(threshold) + 1 };
  if (operator === '>') return { lo: Math.floor(threshold) + 1, hi: null };
  return { lo: Math.ceil(threshold), hi: null };
}

function extractLeaves(vm) {
  const leaves = [];
  const pos = vm.container.pos;

  const visit = (block, lo, hi) => {
    const statements = block.statements;
    if (statements.length === 1 && statements[0].kind === Kind.If && statements[0].elseBody) {
      const branch = statements[0];
      const clauses = [{ condition: branch.condition, body: branch.body }]
        .concat(branch.elseIfs || []);
      const cuts = clauses.map((clause) => cutOf(clause.condition, pos));
      if (cuts.every(Boolean)) {
        let low = lo;
        let high = hi;
        for (let i = 0; i < clauses.length; i += 1) {
          if (cuts[i].hi !== null) {
            visit(clauses[i].body, low, Math.min(high, cuts[i].hi));
            low = Math.max(low, cuts[i].hi);
          } else {
            visit(clauses[i].body, Math.max(low, cuts[i].lo), high);
            high = Math.min(high, cuts[i].lo);
          }
        }
        visit(branch.elseBody, low, high);
        return;
      }
    }
    leaves.push({ lo, hi, statements, id: null, index: leaves.length });
  };

  visit(vm.container.dispatch.body, -Infinity, Infinity);
  return leaves;
}

function jumpTargets(expression, out = new Set(), depth = 0) {
  const node = unparen(expression);
  if (!node || depth > 64) return out;
  if (node.kind === Kind.Number) {
    out.add(node.value);
    return out;
  }
  if (node.kind === Kind.Binary && node.operator === 'or') {
    jumpTargets(node.lhs, out, depth + 1);
    jumpTargets(node.rhs, out, depth + 1);
    return out;
  }
  if (node.kind === Kind.Binary && node.operator === 'and') {
    jumpTargets(node.rhs, out, depth + 1);
    return out;
  }
  return out;
}

function assignIds(leaves, ids) {
  const byId = new Map();
  const conflicts = [];
  for (const id of ids) {
    const leaf = leaves.find((candidate) => id >= candidate.lo && id < candidate.hi);
    if (!leaf) {
      conflicts.push({ id, reason: 'outside every interval' });
      continue;
    }
    if (leaf.id !== null) {
      conflicts.push({ id, reason: `interval already taken by ${leaf.id}` });
      continue;
    }
    leaf.id = id;
    byId.set(id, leaf);
  }
  const dead = leaves.filter((leaf) => leaf.id === null);
  return { byId, dead, conflicts };
}

module.exports = { extractLeaves, assignIds };
