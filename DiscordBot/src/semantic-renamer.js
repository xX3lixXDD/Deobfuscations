'use strict';

const luaparse = require('luaparse');
const { renameLuauRegisters } = require('./luau-semantic-renamer');
const { isByteXorFunction } = require('./f77-byte-xor');
// Several Roblox obfuscators emit plain v1/v2/... locals.
// They are generated names too, so run them through the same semantic inference
// instead of preserving the register spelling in the final source.
const TEMP_NAME = /^(?:L\d+_\d+|v\d+|_[pvkti]\d+(?:_\d+)?)$/;
const REGISTER_TEMP_NAME = /^(?:v\d+|_[pvkti]\d+(?:_\d+)?)$/;
const PARAMETER_TEMP_NAME = /^(?:v\d+|_p\d+(?:_\d+)?)$/;
const DECOMPILER_LOCAL_NAME = /^(?:callback\d*|variable\d*|tbl\d*)$/;
const DECOMPILER_PARAMETER_NAME = /^argument\d*$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while']);
const SERVICES = new Set(['Players', 'Workspace', 'Lighting', 'ReplicatedFirst', 'ReplicatedStorage', 'ServerScriptService', 'ServerStorage', 'StarterGui', 'StarterPack', 'StarterPlayer', 'Teams', 'SoundService', 'TextService', 'TweenService', 'UserInputService', 'ContextActionService', 'RunService', 'HttpService', 'MarketplaceService', 'CollectionService', 'TeleportService', 'GuiService', 'CoreGui', 'CorePackages', 'Players', 'InsertService', 'PathfindingService', 'PhysicsService', 'PolicyService', 'ProximityPromptService', 'StarterPlayer', 'Stats', 'TestService', 'VirtualInputManager', 'VirtualUser', 'Workspace']);
const INSTANCE_CLASSES = new Set(['Folder', 'Model', 'Part', 'MeshPart', 'WedgePart', 'Attachment', 'Humanoid', 'Animator', 'ScreenGui', 'BillboardGui', 'SurfaceGui', 'Frame', 'ScrollingFrame', 'TextLabel', 'TextButton', 'TextBox', 'ImageLabel', 'ImageButton', 'LocalScript', 'Script', 'ModuleScript', 'RemoteEvent', 'RemoteFunction', 'BindableEvent', 'BindableFunction', 'UICorner', 'UIStroke', 'UIListLayout', 'UIGridLayout', 'BodyVelocity', 'BodyGyro', 'Highlight', 'Tool']);
const SEMANTIC_MEMBERS = new Set(['LocalPlayer', 'PlayerGui', 'Backpack', 'Character', 'Humanoid', 'HumanoidRootPart', 'CurrentCamera', 'UserId', 'Name', 'Parent', 'Value', 'Text', 'Enabled', 'Visible', 'Position', 'Size', 'Player', 'Team', 'TeamColor', 'Health', 'MaxHealth', 'WalkSpeed', 'JumpPower', 'CFrame', 'PrimaryPart', 'Mouse', 'CharacterAdded', 'CharacterRemoving', 'Chatted', 'OnClientEvent', 'OnServerEvent', 'GetChildren', 'GetDescendants', 'FindFirstChild', 'WaitForChild', 'GetService', 'HttpGet', 'InvokeServer', 'FireServer', 'FireClient', 'FireAllClients']);
const FUNCTION_PARAMETER_NAMES = Object.freeze({
  Clamp: ['Value', 'Minimum', 'Maximum'],
  DeepCopyImplementation: ['Source'],
  GetRoot: ['Character'],
  GetDistance: ['Origin', 'Target'],
  CreateTween: ['Instance', 'Duration', 'Properties'],
  TrackConnection: ['Connection'],
  CreateInstance: ['ClassName', 'Properties', 'Parent'],
  GetCharacter: ['Player'],
  GetPlayerData: ['Player'],
  GetPlayersInRange: ['MaximumDistance'],
  SortByDistance: ['Players'],
  FormatNumber: ['Number'],
  CalculatePercentage: ['Current', 'Maximum'],
  CreateNotification: ['Message', 'Duration'],
  SetupPlayerTracking: ['Player'],
});

function makeScope(parent = null) {
  return { parent, bindings: new Map(), ownerFunction: parent?.ownerFunction || null };
}

function resolve(scope, name) {
  for (let current = scope; current; current = current.parent) {
    if (current.bindings.has(name)) return current.bindings.get(name);
  }
  return null;
}

function createBinding(name, node, kind, renameable, orderedBindings, metadata = {}) {
  const binding = { name, node, kind, renameable, references: [node], writes: [], properties: new Set(), semanticName: null, ...metadata };
  orderedBindings.push(binding);
  return binding;
}

function stringIdentifier(node) {
  if (!node || node.type !== 'StringLiteral' || typeof node.raw !== 'string') return null;
  const match = node.raw.match(/^['"]([A-Za-z_][A-Za-z0-9_]*)['"]$/);
  return match ? match[1] : null;
}

function memberName(node) {
  return node?.type === 'MemberExpression' && node.identifier?.type === 'Identifier' ? node.identifier.name : null;
}

function callMethod(node) {
  if (node?.type !== 'CallExpression' || node.base?.type !== 'MemberExpression') return null;
  return memberName(node.base);
}

function callArgumentString(node) {
  if (node?.type !== 'CallExpression') return null;
  for (const argument of node.arguments || []) {
    const name = stringIdentifier(argument);
    if (name) return name;
  }
  return null;
}

function rootIdentifier(node) {
  let current = node;
  while (current?.type === 'MemberExpression') current = current.base;
  return current?.type === 'Identifier' ? current : null;
}

function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walkAst(child, visit);
    return;
  }
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (['range', 'loc', 'comments', 'tokens'].includes(key)) continue;
    walkAst(value, visit);
  }
}

function isFunctionExpression(node) {
  return node?.type === 'FunctionExpression' || node?.type === 'FunctionDeclaration';
}

function collectAllIdentifierNames(ast) {
  const names = new Set();
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'Identifier') { names.add(node.name); return; }
    if (node.type === 'MemberExpression') {
      visit(node.base);
      if (node.indexer === '[') visit(node.identifier);
      return;
    }
    if (node.type === 'TableKeyString') { visit(node.value); return; }
    for (const [key, value] of Object.entries(node)) {
      if (['range', 'loc', 'comments', 'tokens'].includes(key)) continue;
      visit(value);
    }
  }
  visit(ast);
  return names;
}

function renameRegistersSemantically(source, options = {}) {
  const includeDecompilerNames = options.includeDecompilerNames === true;
  const f77 = options.f77 === true;
  const prometheus25 = options.prometheus25 === true;
  const luauDecompilerName = name => options.luauDecompilerNames === true && /^local_\d+$/.test(name);
  const f77Local = name => f77 && /^(?:L\d+(?:_\d+)?|L_\d+(?:_\d+)?|(?:Variable|Register)\d+)$/.test(name);
  // The 25ms VM printer uses short alphabetic registers (u1, t2, v17) and pN
  // parameters. Restrict these extra patterns to this explicitly selected
  // mode; ordinary identifiers in other Lua sources remain untouched.
  const prometheus25Local = name => prometheus25 && /^[ut]\d+$/.test(name);
  const prometheus25Parameter = name => prometheus25 && /^p\d+$/.test(name);
  const ironbrewLocal = name => options.ironbrewNames === true && /^L(?:_\d+|\d+)(?:_\d+)?$/.test(name);
  const isGeneratedLocal = (name) => TEMP_NAME.test(name) || luauDecompilerName(name) || f77Local(name) || ironbrewLocal(name)
    || prometheus25Local(name) || (includeDecompilerNames && DECOMPILER_LOCAL_NAME.test(name));
  const isGeneratedParameter = (name) => PARAMETER_TEMP_NAME.test(name) || luauDecompilerName(name) || prometheus25Parameter(name)
    || (f77 && (/^(?:A\d+_\d+|Argument\d*)$/.test(name) || f77Local(name)))
    || (options.ironbrewNames === true && (/^A\d+_\d+$/.test(name) || ironbrewLocal(name)))
    || (includeDecompilerNames && DECOMPILER_PARAMETER_NAME.test(name));
  let ast;
  let luaVersion = f77 ? '5.2' : '5.1';
  try { ast = luaparse.parse(source, { luaVersion, ranges: true }); }
  catch {
    if (f77) return source;
    ast = require('./lua52-goto').parseLua52Goto(source, {ranges:true});
    if (!ast) return renameLuauRegisters(source, options);
    luaVersion = '5.2';
  }

  const rootScope = makeScope();
  const orderedBindings = [];
  const referenceBindings = new WeakMap();

  function addLocal(scope, identifier, kind = 'local', renameable = false, metadata = {}) {
    const binding = createBinding(identifier.name, identifier, kind, renameable, orderedBindings, { ownerFunction: scope.ownerFunction, ...metadata });
    referenceBindings.set(identifier, binding);
    scope.bindings.set(identifier.name, binding);
    return binding;
  }

  function bindParameter(scope, parameter, functionNode, parameterIndex) {
    if (parameter?.type === 'Identifier') addLocal(scope, parameter, 'parameter', isGeneratedParameter(parameter.name), {
      functionNode,
      parameterIndex,
    });
  }

  function analyzeFunction(node, parentScope) {
    const scope = makeScope(parentScope);
    scope.ownerFunction = node;
    // Lua methods bind an implicit self, which shadows any outer local self.
    if (node.identifier?.type === 'MemberExpression' && node.identifier.indexer === ':') {
      scope.bindings.set('self', null);
    }
    for (const [parameterIndex, parameter] of (node.parameters || []).entries()) bindParameter(scope, parameter, node, parameterIndex);
    analyzeBlock(node.body || [], scope);
  }

  function visitTarget(node, scope) {
    if (!node) return null;
    if (node.type === 'Identifier') {
      const binding = resolve(scope, node.name);
      if (binding) {
        binding.references.push(node);
        referenceBindings.set(node, binding);
      }
      return binding;
    }
    if (node.type === 'MemberExpression') {
      visitExpression(node.base, scope);
      if (node.indexer === '[') visitExpression(node.identifier, scope);
      return null;
    }
    visitExpression(node, scope);
    return null;
  }

  function visitExpression(node, scope) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((item) => visitExpression(item, scope)); return; }
    if (node.type === 'Identifier') {
      const binding = resolve(scope, node.name);
      if (binding) {
        binding.references.push(node);
        referenceBindings.set(node, binding);
      }
      return;
    }
    if (node.type === 'MemberExpression') {
      const root = rootIdentifier(node.base);
      const binding = root ? resolve(scope, root.name) : null;
      const prop = memberName(node);
      if (binding && prop) binding.properties.add(prop);
      visitExpression(node.base, scope);
      if (node.indexer === '[') visitExpression(node.identifier, scope);
      return;
    }
    if (node.type === 'TableKeyString') {
      visitExpression(node.value, scope);
      return;
    }
    if (node.type === 'FunctionDeclaration') {
      analyzeFunction(node, scope);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (['range', 'loc', 'comments', 'tokens', 'identifier', 'parameters'].includes(key)) continue;
      visitExpression(value, scope);
    }
  }

  function addWrite(binding, expression, resultIndex = 0) {
    if (binding) binding.writes.push({ expression, resultIndex });
  }

  function visitAssignment(statement, scope) {
    const targets = statement.variables.map((target) => visitTarget(target, scope));
    visitExpression(statement.init, scope);
    const multiResult = statement.init.length === 1 && statement.init[0]?.type === 'CallExpression' && targets.length > 1;
    for (let index = 0; index < targets.length; index++) {
      const expression = multiResult ? statement.init[0] : statement.init[index] || null;
      const resultIndex = multiResult ? index : 0;
      addWrite(targets[index], expression, resultIndex);
    }
  }

  function analyzeNestedBlock(statements, parentScope) {
    analyzeBlock(statements || [], makeScope(parentScope));
  }

  function analyzeBlock(statements, scope) {
    for (const statement of statements) {
      switch (statement.type) {
        case 'LocalStatement': {
          visitExpression(statement.init, scope);
          const bindings = statement.variables.map((identifier) => identifier.type === 'Identifier'
            ? addLocal(scope, identifier, 'local', isGeneratedLocal(identifier.name)) : null);
          const multiResult = statement.init.length === 1 && statement.init[0]?.type === 'CallExpression' && bindings.length > 1;
          if (statement.init.length) {
            for (let index = 0; index < bindings.length; index++) {
              const expression = multiResult ? statement.init[0] : statement.init[index] || null;
              addWrite(bindings[index], expression, multiResult ? index : 0);
            }
          }
          break;
        }
        case 'LocalFunctionStatement': {
          const binding = addLocal(scope, statement.identifier, 'local-function', false);
          addWrite(binding, { type: 'FunctionExpression' });
          analyzeFunction(statement, scope);
          break;
        }
        case 'AssignmentStatement': visitAssignment(statement, scope); break;
        case 'FunctionDeclaration': {
          if (statement.isLocal && statement.identifier?.type === 'Identifier') {
            // The local is visible inside its own body (including recursion).
            const binding = addLocal(scope, statement.identifier, 'local-function', isGeneratedLocal(statement.identifier.name));
            addWrite(binding, f77 ? statement : { type: 'FunctionExpression' });
          } else if (statement.identifier?.type === 'Identifier') {
            const binding = visitTarget(statement.identifier, scope);
            addWrite(binding, f77 ? statement : { type: 'FunctionExpression' });
          } else if (statement.identifier) visitTarget(statement.identifier, scope);
          analyzeFunction(statement, scope);
          break;
        }
        case 'IfStatement':
          for (const clause of statement.clauses) {
            if (clause.condition) visitExpression(clause.condition, scope);
            analyzeNestedBlock(clause.body, scope);
          }
          break;
        case 'WhileStatement':
          visitExpression(statement.condition, scope);
          analyzeNestedBlock(statement.body, scope);
          break;
        case 'RepeatStatement': {
          const loopScope = makeScope(scope);
          analyzeBlock(statement.body, loopScope);
          visitExpression(statement.condition, loopScope);
          break;
        }
        case 'ForNumericStatement': {
          visitExpression([statement.start, statement.end, statement.step], scope);
          const loopScope = makeScope(scope);
          if (statement.variable?.type === 'Identifier') addLocal(loopScope, statement.variable, 'loop', (REGISTER_TEMP_NAME.test(statement.variable.name) || luauDecompilerName(statement.variable.name))
            || f77Local(statement.variable.name) || ironbrewLocal(statement.variable.name) || (includeDecompilerNames && DECOMPILER_LOCAL_NAME.test(statement.variable.name)),
          f77 ? { semanticName: 'Index' } : {});
          analyzeBlock(statement.body, loopScope);
          break;
        }
        case 'ForGenericStatement': {
          visitExpression(statement.iterators, scope);
          const loopScope = makeScope(scope);
          for (const variable of statement.variables || []) if (variable.type === 'Identifier') addLocal(loopScope, variable, 'loop', (REGISTER_TEMP_NAME.test(variable.name) || luauDecompilerName(variable.name))
            || f77Local(variable.name) || ironbrewLocal(variable.name) || (includeDecompilerNames && DECOMPILER_LOCAL_NAME.test(variable.name)),
          f77 ? { semanticName: 'Item' } : {});
          analyzeBlock(statement.body, loopScope);
          break;
        }
        case 'DoStatement': analyzeNestedBlock(statement.body, scope); break;
        // Labels live in a separate namespace; they are not local references.
        case 'GotoStatement': case 'LabelStatement': break;
        case 'ReturnStatement': visitExpression(statement.arguments, scope); break;
        case 'CallStatement': visitExpression(statement.expression, scope); break;
        default: visitExpression(statement, scope); break;
      }
    }
  }

  analyzeBlock(ast.body, rootScope);

  if (f77) {
    // Describe observed roles, not claimed original names. Work with resolved
    // bindings rather than spellings so shadowing and captures stay separate.
    const roles = new Map(), reads = new Map(), writes = new Map(), returned = new Set();
    const record = (map, table, entry) => {
      if (!table) return;
      if (!map.has(table)) map.set(table, []);
      map.get(table).push(entry);
    };
    const offer = (binding, role) => {
      if (!binding || (!binding.renameable && !/^Data\d*$/.test(binding.name))) return;
      if (!roles.has(binding)) roles.set(binding, new Set());
      roles.get(binding).add(role);
    };
    const bindingOf = node => node?.type === 'Identifier' ? referenceBindings.get(node) : null;
    walkAst(ast, node => {
      if (node.type === 'UnaryExpression' && node.operator === '#') {
        const arg = bindingOf(node.argument);
        if (arg?.kind === 'parameter') offer(arg, 'sequence');
      }
      if (node.type === 'BinaryExpression' && node.operator === '%') {
        const arg = bindingOf(node.right);
        if (arg?.kind === 'parameter') offer(arg, 'modulus');
      }
      if (node.type === 'ReturnStatement') {
        for (const arg of node.arguments) {
          const binding = bindingOf(arg); if (binding) returned.add(binding);
        }
      }
      if (node.type !== 'AssignmentStatement' || node.variables.length !== 1 || node.init.length !== 1) return;
      const target = node.variables[0], value = node.init[0];
      if (target.type === 'Identifier' && value.type === 'IndexExpression') {
        record(reads, bindingOf(value.base), { key: bindingOf(value.index), value: bindingOf(target) });
      }
      if (target.type === 'IndexExpression' && value.type === 'Identifier') {
        record(writes, bindingOf(target.base), { key: bindingOf(target.index), value: bindingOf(value) });
      }
    });
    for (const binding of orderedBindings) {
      if (!binding.renameable && !/^Data\d*$/.test(binding.name)) continue;
      // Three-address pattern: loopIndex - 1; result % modulus; result + 1.
      const expressions = binding.writes.map(write => write.expression);
      if (expressions.length === 2 && expressions[0]?.type === 'Identifier' && expressions[0].name === 'string'
        && !referenceBindings.get(expressions[0]) && expressions[1]?.type === 'MemberExpression'
        && bindingOf(expressions[1].base) === binding && ['sub', 'char'].includes(memberName(expressions[1]))) {
        offer(binding, memberName(expressions[1]) === 'sub' ? 'substringAccessor' : 'characterAccessor');
      }
      if (expressions.length === 3) {
        const [a, b, c] = expressions;
        if (a?.type === 'BinaryExpression' && a.operator === '-' && a.right?.type === 'NumericLiteral' && a.right.value === 1
          && bindingOf(a.left)?.kind === 'loop' && b?.type === 'BinaryExpression' && b.operator === '%'
          && bindingOf(b.left) === binding && c?.type === 'BinaryExpression' && c.operator === '+'
          && bindingOf(c.left) === binding && c.right?.type === 'NumericLiteral' && c.right.value === 1) offer(binding, 'wrappedIndex');
      }
      // An arithmetic value derived from a loop index is a computed value;
      // this is a role inferred from bindings, not a recovered source name.
      if (expressions.length === 1 && expressions[0]?.type === 'BinaryExpression'
        && ['+', '-', '*', '/', '%', '^'].includes(expressions[0].operator)
        && [expressions[0].left, expressions[0].right].some(side => bindingOf(side)?.kind === 'loop'))
        offer(binding, 'computedValue');
      // Track one local arithmetic alias as well as direct self-updates. Every
      // later write must be additive; unrelated register reuse prevents naming.
      if (binding.kind === 'local' && expressions.length >= 2
        && expressions[0]?.type === 'NumericLiteral' && expressions[0].value === 0
        && expressions.slice(1).every(expr => expr?.type === 'BinaryExpression' && expr.operator === '+'
          && [expr.left, expr.right].some(side => {
            const input = bindingOf(side);
            if (input === binding) return true;
            const alias = input?.writes.length === 1 && input.ownerFunction === binding.ownerFunction
              ? input.writes[0].expression : null;
            return alias?.type === 'BinaryExpression' && alias.operator === '+'
              && [alias.left, alias.right].some(part => bindingOf(part) === binding);
          }))) offer(binding, 'accumulator');
      // A concatenation fed by its own old value (possibly through one local
      // alias) is a string-building accumulator, even when the register has
      // multiple writes. Do not infer that the text is decrypted plaintext.
      if (expressions.some(x => x?.type === 'StringLiteral' && (x.raw === '""' || x.raw === "''"))
        && expressions.every(x => x?.type === 'StringLiteral' || (x?.type === 'BinaryExpression' && x.operator === '..'))
        && expressions.some(x => x?.type === 'BinaryExpression' && x.operator === '..' && [x.left, x.right].some(side => {
          const input = bindingOf(side);
          return input === binding || (input?.writes.length === 1 && bindingOf(input.writes[0].expression) === binding);
        }))) offer(binding, 'textAccumulator');
      if (expressions.length !== 1 || expressions[0]?.type !== 'TableConstructorExpression' || expressions[0].fields.length) continue;
      const tableReads = reads.get(binding) || [], tableWrites = writes.get(binding) || [];
      const pairs = new Map();
      for (const write of tableWrites) {
        if (!write.key || !write.value) continue;
        if (!pairs.has(write.key)) pairs.set(write.key, new Set());
        pairs.get(write.key).add(write.value);
      }
      for (const read of tableReads) {
        if (!read.key || !read.value || !returned.has(read.value) || !pairs.has(read.key)) continue;
        offer(binding, binding.ownerFunction ? 'callCache' : 'cache');
        if (read.value.writes.length === 1) offer(read.value, 'cachedValue');
      }
      if (tableWrites.some(a => a.key && a.value && a.key !== a.value && pairs.get(a.value)?.has(a.key))) offer(binding, 'bidirectionalLookup');
    }
    for (const [binding, candidates] of roles) if (candidates.size === 1) binding.semanticName = [...candidates][0];
  }

  if (includeDecompilerNames) {
    // rbx.lol's printer emits generated names like callback12/tbl3. Public
    // return-table keys are reliable semantic evidence and do not alter keys.
    walkAst(ast, (node) => {
      if (node.type !== 'TableKeyString' || node.key?.type !== 'Identifier' || node.value?.type !== 'Identifier') return;
      const binding = referenceBindings.get(node.value);
      if (binding && DECOMPILER_LOCAL_NAME.test(binding.name) && IDENTIFIER.test(node.key.name)) {
        binding.semanticName ||= node.key.name;
      }
    });

    // Restore a readable name for a forward-declared local that a closure
    // captures and calls recursively (the rbx.lol DeepCopy pattern).
    for (const alias of orderedBindings) {
      if (!DECOMPILER_LOCAL_NAME.test(alias.name)) continue;
      const assignedBindings = [...new Set(alias.writes
        .map(({ expression }) => expression?.type === 'Identifier' ? referenceBindings.get(expression) : null)
        .filter((binding) => binding && binding !== alias))];
      if (assignedBindings.length !== 1) continue;
      const assignedFunction = assignedBindings[0];
      if (!assignedFunction) continue;
      const functionWrites = assignedFunction.writes.filter(({ expression }) => isFunctionExpression(expression));
      if (functionWrites.length !== 1) continue;
      const functionWrite = functionWrites[0];
      let hasPairs = false;
      let callsType = false;
      let checksTableType = false;
      let recursivelyCallsAlias = false;
      walkAst(functionWrite.expression.body, (node) => {
        if (node.type === 'StringLiteral' && stringIdentifier(node) === 'table') checksTableType = true;
        if (node.type === 'CallExpression' && node.base?.type === 'Identifier') {
          if (node.base.name === 'pairs') hasPairs = true;
          if (node.base.name === 'type') callsType = true;
          // Text equality is not enough: a nested local may shadow this alias.
          if (referenceBindings.get(node.base) === alias) recursivelyCallsAlias = true;
        }
      });
      const hasTableTypeCheck = callsType && checksTableType;
      if (hasPairs && hasTableTypeCheck && recursivelyCallsAlias) {
        alias.semanticName ||= 'DeepCopy';
        assignedFunction.semanticName ||= 'DeepCopyImplementation';
      }
    }
  }

  const wholeProgramCalls = new Set();
  const wholeProgramMembers = new Set();
  if (includeDecompilerNames) {
    walkAst(ast, (node) => {
      if (node.type === 'MemberExpression') {
        const member = memberName(node);
        if (member) wholeProgramMembers.add(member);
      }
      if (node.type !== 'CallExpression') return;
      if (node.base?.type === 'Identifier') {
        wholeProgramCalls.add(node.base.name);
        const binding = referenceBindings.get(node.base);
        if (binding?.semanticName) wholeProgramCalls.add(binding.semanticName);
      }
      const method = callMethod(node);
      const root = rootIdentifier(node.base);
      if (method && root) wholeProgramCalls.add(`${root.name}.${method}`);
    });
  }

  function inferFunctionSemanticName(fn) {
    const calls = new Set();
    const callMethods = new Set();
    const members = new Set();
    const strings = new Set();
    const tableKeys = new Set();
    let hasStringReference = false, hasConcat = false, hasNumericFor = false;
    walkAst(fn?.body, (node) => {
      if (node.type === 'Identifier' && node.name === 'string') hasStringReference = true;
      if (node.type === 'BinaryExpression' && node.operator === '..') hasConcat = true;
      if (node.type === 'ForNumericStatement') hasNumericFor = true;
      if (node.type === 'StringLiteral') {
        const literal = stringIdentifier(node);
        if (literal) strings.add(literal);
      }
      if (node.type === 'TableKeyString' && node.key?.type === 'Identifier') tableKeys.add(node.key.name);
      if (node.type === 'MemberExpression') {
        const member = memberName(node);
        if (member) members.add(member);
      }
      if (node.type !== 'CallExpression') return;
      if (node.base?.type === 'Identifier') {
        calls.add(node.base.name);
        const binding = referenceBindings.get(node.base);
        if (binding?.semanticName) calls.add(binding.semanticName);
      }
      const method = callMethod(node);
      const root = rootIdentifier(node.base);
      if (method) {
        callMethods.add(method);
        if (root) calls.add(`${root.name}.${method}`);
      }
    });

    if (f77) {
      // This exact arithmetic implementation is proven XOR for byte inputs;
      // do not make that claim for a merely similar fallback or external bit.
      if (isByteXorFunction(fn)) return 'xorForBytes';
      // A broad role, not a claim that a function performs XOR or is pure.
      if (hasStringReference && members.has('sub') && members.has('char') && hasConcat && hasNumericFor) return 'StringTransform';
      // Recognize a bit-by-bit arithmetic combiner without claiming it is
      // necessarily XOR. Only operations in this function (not nested closures)
      // count as evidence, and both modulo operands must be its parameters.
      if (fn.parameters?.length === 2) {
        const params = new Set(fn.parameters.map(p => referenceBindings.get(p)).filter(Boolean));
        const moduloParams = new Set();
        let hasWhile = false, hasDifferent = false, hasAdd = false, hasDouble = false;
        const pending = [...fn.body];
        while (pending.length) {
          const node = pending.pop();
          if (!node || typeof node !== 'object') continue;
          if (Array.isArray(node)) { for (const child of node) pending.push(child); continue; }
          if (node.type === 'FunctionDeclaration') continue;
          if (node.type === 'WhileStatement') hasWhile = true;
          if (node.type === 'BinaryExpression') {
            if (node.operator === '~=') hasDifferent = true;
            if (node.operator === '+') hasAdd = true;
            if (node.operator === '*' && node.right?.type === 'NumericLiteral' && node.right.value === 2) hasDouble = true;
            if (node.operator === '%' && node.right?.type === 'NumericLiteral' && node.right.value === 2) {
              const binding = referenceBindings.get(node.left);
              if (params.has(binding)) moduloParams.add(binding);
            }
          }
          for (const [key, value] of Object.entries(node)) if (key !== 'range' && value && typeof value === 'object') pending.push(value);
        }
        if (params.size === 2 && moduloParams.size === 2 && hasWhile && hasDifferent && hasAdd && hasDouble) return 'bitwiseCombiner';
      }
      return null;
    }
    if (calls.has('math.clamp') || (calls.has('math.max') && calls.has('math.min'))) return 'Clamp';
    if (callMethods.has('GenerateGUID')) return 'GenerateId';
    if (calls.has('Instance.new')) return 'CreateInstance';
    if (callMethods.has('Create') && callMethods.has('Play') && calls.has('TweenInfo.new')) return 'CreateTween';
    if (calls.has('string.format')) return 'FormatNumber';
    if (calls.has('Color3.fromHSV')) return 'GetRandomColor';
    if (members.has('Magnitude')) return 'GetDistance';
    if (strings.has('HumanoidRootPart') && members.has('FindFirstChild')) return 'GetRoot';
    if (calls.has('table.sort') && members.has('Distance')) return 'SortByDistance';
    if (members.has('CharacterAdded') && members.has('CharacterRemoving') && members.has('Connect')) return 'SetupPlayerTracking';
    if (members.has('Disconnect') && calls.has('table.clear')) return 'Shutdown';
    if (tableKeys.has('Objects') && tableKeys.has('Players') && members.has('Settings')
      && members.has('SessionId') && members.has('StartedAt') && calls.has('GenerateId')) return 'InitializeCache';
    if (['Humanoid', 'Root', 'Position', 'Health'].every((key) => tableKeys.has(key))) return 'GetPlayerData';
    if (['Uptime', 'PlayerCount', 'PlaceId'].every((key) => tableKeys.has(key))) return 'GetSessionInformation';
    if (strings.has('ScreenGui') && strings.has('TextLabel')) return 'CreateNotification';
    if (calls.has('table.insert') && members.has('Connected')) return 'TrackConnection';
    if (calls.has('table.insert') && wholeProgramMembers.has('Connected')
      && wholeProgramMembers.has('Disconnect') && wholeProgramCalls.has('table.clear')) return 'TrackConnection';
    if (callMethods.has('GetPlayers') && members.has('Distance')) return 'GetPlayersInRange';
    if (callMethods.has('GetPlayers') && members.has('UserId')) return 'UpdatePlayerCache';
    if (members.has('Character') && (members.has('CharacterAdded') || callMethods.has('WaitForChild'))) return 'GetCharacter';
    return null;
  }

  const functionSemanticNames = new WeakMap();
  if (includeDecompilerNames || f77) {
    for (const binding of orderedBindings) {
      const functions = binding.writes.filter(({ expression }) => isFunctionExpression(expression));
      if (f77 && functions.length !== 1) continue;
      for (const { expression } of functions) {
        let name = binding.semanticName || inferFunctionSemanticName(expression);
        // A proven arithmetic fallback does not prove the alternate global
        // bit/bit32 implementation selected at runtime has XOR semantics.
        if (f77 && binding.writes.length !== 1 && name === 'xorForBytes') name = 'bitwiseCombiner';
        if (f77 && binding.writes.length !== 1) {
          // The common fallback slot is initialized as candidate or itself and
          // later assigned the local arithmetic function. Other reuse is unknown.
          const isBitCandidate = node => {
            const candidate = node?.type === 'Identifier' ? referenceBindings.get(node) : null;
            if (!candidate || candidate === binding || !candidate.writes.length) return false;
            return candidate.writes.every(({ expression: value }) => value?.type === 'NilLiteral'
              || (value?.type === 'Identifier' && ['bit', 'bit32'].includes(value.name) && !referenceBindings.get(value))
              || (value?.type === 'MemberExpression' && memberName(value) === 'bxor'
                && referenceBindings.get(value.base) === candidate));
          };
          if (name !== 'bitwiseCombiner' || binding.writes.some(write => {
            const value = write.expression;
            if (value === expression) return false;
            return !(value?.type === 'LogicalExpression' && value.operator === 'or'
              && ((referenceBindings.get(value.right) === binding && isBitCandidate(value.left))
                || (referenceBindings.get(value.left) === binding && isBitCandidate(value.right))));
          })) continue;
        }
        if (name) {
          binding.semanticName ||= name;
          functionSemanticNames.set(expression, name);
        }
      }
    }
  }

  if (f77) {
    const verifiedByteXor = new WeakMap();
    const isVerifiedByteXor = fn => {
      if (!verifiedByteXor.has(fn)) verifiedByteXor.set(fn, isByteXorFunction(fn));
      return verifiedByteXor.get(fn);
    };
    for (const binding of orderedBindings) {
      if (!binding.renameable || binding.semanticName || !['bitwiseCombiner', 'xorForBytes'].includes(functionSemanticNames.get(binding.ownerFunction))) continue;
      const expressions = binding.writes.map(write => write.expression);
      const params = binding.ownerFunction.parameters.map(param => referenceBindings.get(param));
      const modulo = expressions.length && expressions.every(expr => expr?.type === 'BinaryExpression' && expr.operator === '%'
        && expr.right?.type === 'NumericLiteral' && expr.right.value === 2
        && referenceBindings.get(expr.left) === referenceBindings.get(expressions[0].left));
      if (modulo) {
        const index = params.indexOf(referenceBindings.get(expressions[0].left));
        if (index === 0 || index === 1) binding.semanticName = index === 0 ? 'leftRemainder' : 'rightRemainder';
      }
    }
    for (const binding of orderedBindings) {
      if (!binding.renameable || (binding.semanticName && !['computedValue', 'accumulator'].includes(binding.semanticName))
        || !['bitwiseCombiner', 'xorForBytes'].includes(functionSemanticNames.get(binding.ownerFunction))) continue;
      const expressions = binding.writes.map(write => write.expression);
      const self = node => node?.type === 'Identifier' && referenceBindings.get(node) === binding;
      if (expressions.length >= 2 && expressions[0]?.type === 'NumericLiteral' && expressions[0].value === 1
        && expressions.slice(1).every(expr => expr?.type === 'BinaryExpression' && expr.operator === '*'
          && self(expr.left) && expr.right?.type === 'NumericLiteral' && expr.right.value === 2)) binding.semanticName = 'bitWeight';
      else if (expressions.length >= 2 && expressions[0]?.type === 'NumericLiteral' && expressions[0].value === 0
        && expressions.slice(1).every(expr => expr?.type === 'BinaryExpression' && expr.operator === '+' && self(expr.left))) binding.semanticName = 'bitResult';
      else {
        // The F77 temporary-flow pass may have combined the two consecutive
        // writes into (operand - remainder) / 2. Preserve the same evidence
        // used for the uncombined form rather than losing a useful role name.
        const twoWrites = expressions.length === 2 && expressions[0]?.type === 'BinaryExpression' && expressions[0].operator === '-'
          && expressions[1]?.type === 'BinaryExpression' && expressions[1].operator === '/' && self(expressions[1].left)
          && expressions[1].right?.type === 'NumericLiteral' && expressions[1].right.value === 2;
        const combined = binding.kind !== 'parameter' && expressions.length === 1 && expressions[0]?.type === 'BinaryExpression' && expressions[0].operator === '/'
          && expressions[0].right?.type === 'NumericLiteral' && expressions[0].right.value === 2
          && expressions[0].left?.type === 'BinaryExpression' && expressions[0].left.operator === '-';
        if (!twoWrites && !combined) continue;
        const subtraction = combined ? expressions[0].left : expressions[0];
        const operand = referenceBindings.get(subtraction.left);
        const remainder = referenceBindings.get(subtraction.right);
        const params = binding.ownerFunction.parameters.map(param => referenceBindings.get(param));
        if (operand === params[0] && (remainder?.semanticName === 'leftRemainder' || isVerifiedByteXor(binding.ownerFunction))) binding.semanticName = 'leftReduction';
        else if (operand === params[1] && (remainder?.semanticName === 'rightRemainder' || isVerifiedByteXor(binding.ownerFunction))) binding.semanticName = 'rightReduction';
      }
    }
  }

  function inferSemanticName(binding, active = new Set()) {
    if (binding.semanticName) return binding.semanticName;
    if (active.has(binding)) return null;
    active.add(binding);
    const properties = binding.properties;
    if (binding.kind === 'parameter') {
      if (f77 && ['bitwiseCombiner', 'xorForBytes'].includes(functionSemanticNames.get(binding.functionNode))) {
        return ['leftOperand', 'rightOperand'][binding.parameterIndex] || 'Argument';
      }
      if (includeDecompilerNames && DECOMPILER_PARAMETER_NAME.test(binding.name)) {
        const functionName = functionSemanticNames.get(binding.functionNode);
        const name = FUNCTION_PARAMETER_NAMES[functionName]?.[binding.parameterIndex];
        if (name) return name;
      }
      if (properties.has('Value') || properties.has('Multi') || properties.has('Mode')) return 'Option';
      if (properties.has('AddRightGroupbox') || properties.has('AddLeftGroupbox')) return 'Groupbox';
      return 'Argument';
    }
    if (properties.has('Finished') && properties.has('Closed') && properties.has('New')) return 'lib';
    if (binding.writes.length !== 1) return null;
    const { expression, resultIndex } = binding.writes[0];
    if (!expression) return null;
    if (isFunctionExpression(expression)) return (includeDecompilerNames && inferFunctionSemanticName(expression)) || (f77 ? 'FunctionValue' : 'Callback');
    // Only infer a type when the binding has exactly one write; reused VM
    // registers can hold unrelated values at different points in the program.
    if (f77 && expression.type === 'StringLiteral') return 'Text';
    if (f77 && expression.type === 'NumericLiteral') return 'Number';
    if (f77 && expression.type === 'BooleanLiteral') return 'Flag';
    if (expression.type === 'Identifier') {
      const sourceBinding = referenceBindings.get(expression);
      if (sourceBinding && sourceBinding !== binding) {
        const inferred = inferSemanticName(sourceBinding, active);
        if (f77 && inferred === 'textAccumulator') return 'textSnapshot';
        if (inferred) return inferred;
      }
      const globals = { game: 'Game', workspace: 'Workspace', script: 'Script', UserName: 'UserName', PlayerData: 'PlayerData', Players: 'Players', HttpService: 'HttpService' };
      return globals[expression.name] || null;
    }
    if (expression.type === 'MemberExpression') {
      const property = memberName(expression);
      if (property && SEMANTIC_MEMBERS.has(property)) {
        if (property === 'FindFirstChild' || property === 'WaitForChild') return null;
        return property;
      }
      return null;
    }
    if (expression.type === 'TableConstructorExpression') {
      const keys = new Set((expression.fields || []).map((field) => field.type === 'TableKeyString' ? field.key.name : null));
      return keys.has('UserId') && (keys.has('Character') || keys.has('Name')) ? 'PlayerData' : 'Data';
    }
    if (expression.type === 'UnaryExpression' && expression.operator === 'not') return 'Success';
    if (['BinaryExpression', 'LogicalExpression'].includes(expression.type) && ['and', 'or'].includes(expression.operator)) {
      for (const side of [expression.left, expression.right]) {
        const property = memberName(side);
        if (property && SEMANTIC_MEMBERS.has(property)) return property;
      }
    }
    if (expression.type === 'BinaryExpression' && ['==', '~=', '<', '<=', '>', '>=', 'and', 'or'].includes(expression.operator)) return 'Success';
    if (expression.type !== 'CallExpression') return null;

    const method = callMethod(expression);
    const literal = callArgumentString(expression);
    if (method === 'GetService' && literal && SERVICES.has(literal)) return literal;
    if (method === 'new' && expression.base.base?.type === 'Identifier' && expression.base.base.name === 'Instance'
      && literal && INSTANCE_CLASSES.has(literal)) return literal;
    if (['FindFirstChild', 'WaitForChild'].includes(method) && literal && SEMANTIC_MEMBERS.has(literal)) return literal;
    if (method === 'GetChildren') return 'Children';
    if (method === 'GetDescendants') return 'Descendants';
    if (method === 'GetPlayerFromCharacter') return 'Player';
    if (method === 'HttpGet') return 'Response';
    if (method === 'GetService') return null;
    if (expression.base.type === 'Identifier' && expression.base.name === 'pcall') return resultIndex === 0 ? 'Success' : (resultIndex === 1 ? 'Result' : `Result${resultIndex}`);
    if (expression.base.type === 'Identifier' && expression.base.name === 'loadstring') return 'LoadedFunction';
    if (expression.base.type === 'Identifier' && expression.base.name === 'require') return 'Module';
    return 'Result';
  }

  const usedNames = collectAllIdentifierNames(ast);
  const edits = [];
  const renameMap = [];
  const callSiteCounts = new Map();
  walkAst(ast, (node) => {
    if (node.type !== 'CallExpression' || node.base?.type !== 'Identifier') return;
    const binding = referenceBindings.get(node.base);
    if (binding) callSiteCounts.set(binding, (callSiteCounts.get(binding) || 0) + 1);
  });
  const publishRenameMap = (entries) => {
    if (typeof options.onRename !== 'function') return;
    try { options.onRename(entries); } catch { /* diagnostics must not affect transformed source */ }
  };
  let variableIndex = 1;
  function uniqueName(proposed) {
    let base = IDENTIFIER.test(proposed) && !RESERVED.has(proposed) ? proposed : `Variable${variableIndex++}`;
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate) || RESERVED.has(candidate)) candidate = `${base}${suffix++}`;
    usedNames.add(candidate);
    return candidate;
  }

  for (const binding of orderedBindings) {
    if (!binding.renameable && !(f77 && binding.semanticName && /^Data\d*$/.test(binding.name))) continue;
    const inferred = inferSemanticName(binding);
    let fallback = null;
    if (!inferred) {
      const fallbackPrefix = prometheus25 ? 'Temporary' : f77 ? 'Register' : 'Variable';
      do { fallback = `${fallbackPrefix}${variableIndex++}`; } while ((f77 || prometheus25) && usedNames.has(fallback));
    }
    const chosen = uniqueName(inferred || fallback);
    renameMap.push({
      from: binding.name,
      to: chosen,
      bindingKind: binding.kind,
      nameSource: inferred ? 'semantic-hint' : 'temporary-placeholder',
      occurrenceCount: binding.references.length,
      localCallSites: callSiteCounts.get(binding) || 0,
    });
    for (const reference of binding.references) {
      edits.push({ start: reference.range[0], end: reference.range[1], replacement: chosen });
    }
  }

  if (!edits.length) {
    publishRenameMap(renameMap);
    return source;
  }
  let result = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) result = `${result.slice(0, edit.start)}${edit.replacement}${result.slice(edit.end)}`;
  try {
    luaparse.parse(result, { luaVersion, scope: luaVersion === '5.2' });
    publishRenameMap(renameMap);
    return result;
  } catch {
    publishRenameMap([]);
    return source;
  }
}

module.exports = { renameRegistersSemantically };
