import {walk} from './ast.js';
import {simplifyRobloxConstructors} from './roblox-constructor-cleanup.js';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ROBLOX_SERVICES = new Set([
  'AdService', 'AnalyticsService', 'AssetService', 'BadgeService', 'Chat',
  'CollectionService', 'ContentProvider', 'ContextActionService', 'DataStoreService',
  'Debris', 'GamePassService', 'GroupService', 'GuiService', 'HttpService',
  'InsertService', 'LocalizationService', 'LogService', 'Lighting', 'LocalizationService',
  'MarketplaceService', 'MaterialService', 'MemoryStoreService', 'MessagingService',
  'PathfindingService', 'PhysicsService', 'Players', 'PolicyService', 'ProximityPromptService',
  'ReplicatedFirst', 'ReplicatedStorage', 'RunService', 'ServerScriptService', 'ServerStorage',
  'SoundService', 'StarterGui', 'StarterPack', 'StarterPlayer', 'Teams',
  'TestService', 'TextChatService', 'TextService', 'TweenService', 'UserInputService',
  'VoiceChatService', 'Workspace'
]);

function stringName(node) {
  if (node?.type !== 'StringLiteral' || typeof node.raw !== 'string') return null;
  const match = /^(["'])([A-Za-z_][A-Za-z0-9_]*)\1$/.exec(node.raw);
  return match ? {name: match[2], raw: node.raw} : null;
}

function collectWriteTargets(ast) {
  const targets = new WeakSet();
  walk(ast, node => {
    if (node.type !== 'AssignmentStatement') return;
    for (const variable of node.variables) mark(variable);
  });
  function mark(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Identifier' || node.type === 'MemberExpression' || node.type === 'IndexExpression') {
      targets.add(node);
      if (node.type !== 'Identifier') mark(node.base);
      if (node.type === 'IndexExpression') mark(node.index);
    }
  }
  return targets;
}

function baseSource(source, node) {
  return source.slice(node.range[0], node.range[1]);
}
function isBareReturn(node) {return node?.type==='ReturnStatement'&&(node.arguments?.length??node.values?.length??0)===0;}
function collectTerminalReturns(ast,edits,transformations,source) {
  walk(ast,node=>{
    if(node.type!=='FunctionDeclaration'||!Array.isArray(node.body)||!node.body.length)return;
    const remove=statement=>{
      if(!isBareReturn(statement))return;
      const [start,end]=statement.range;edits.push({start,end,text:''});
      transformations.push({kind:'remove-terminal-bare-return',location:{start,end,line:statement.loc.start.line,column:statement.loc.start.column},
        original:baseSource(source,statement),replacement:'',
        reason:'A bare return is the final operation on this function path; falling off the function returns the same zero values.',
        evidence:'Function body is at its end, or its final one-armed if has no following statements; the return has no values.',
        confidence:'UNVERIFIED',potentialRisks:['Debug hooks or source-line observation can detect the removed statement.']});
    };
    const final=node.body[node.body.length-1];
    if(isBareReturn(final)){remove(final);return;}
    if(final?.type==='IfStatement'&&final.clauses?.length===1&&!final.elsebody?.length) {
      const body=final.clauses[0]?.body;
      if(Array.isArray(body)&&isBareReturn(body.at(-1)))remove(body.at(-1));
    }
  });
}

/**
 * Produce source edits only for syntax-preserving, AST-proven display cleanups.
 * No values are evaluated and no arbitrary strings are rewritten.
 */
const INTERNAL_COMMENT_PREFIXES=[
  'Decompiled by deobfhercules','Recovery method:','Outer BytecodeEncoder raw:',
  'Embedded VM-runtime source:','Inner VM bytecode raw:','VM top-level:',
  'Top-level:','Raw bytecode:','Candidate quality scores:',
  'Automatic Renamer: synthetic identifiers normalized','captures:'
];
function isHerculesInternalComment(comment) {
  const value=String(comment?.value||'').trim();
  return INTERNAL_COMMENT_PREFIXES.some(prefix=>value.startsWith(prefix))||/^proto\s+\d+\s+elided\b/i.test(value);
}
export function cleanupAst(ast, source, options={}) {
  const edits = [];
  const transformations = [];
  collectTerminalReturns(ast,edits,transformations,source);
  const comments=ast.comments||[];
  const hasHerculesHeader=comments.some(comment=>/^(?:Decompiled by deobfhercules|deobfuscated by Arena Deobfuscations \(Hercules\))/i.test(String(comment?.value||'').trim()));
  for(const comment of comments) {
    const allComments=options.stripComments===true;
    const compilerDirective=/^(?:!|#)/.test(String(comment?.value||'').trim());
    const knownDecompilerComment=options.stripDecompilerComments===true&&hasHerculesHeader&&isHerculesInternalComment(comment);
    if((!allComments&&!knownDecompilerComment)||(allComments&&compilerDirective))continue;
    const [start,end]=comment.range;
    // Keep line breaks and blank the rest so adjacent tokens cannot merge and
    // source locations stay stable. Parser comment nodes are authoritative.
    const original=source.slice(start,end);
    const replacement=` ${original.match(/\r\n|\r|\n/g)?.join('')??''}`;
    edits.push({start,end,text:replacement});
    transformations.push({kind:allComments?'remove-comment':'remove-decompiler-comment',location:{start,end,line:comment.loc.start.line,column:comment.loc.start.column},
      original:comment.raw??original,replacement:'',reason:allComments?'Remove a parsed comment node only; preserve line boundaries and token separation.':'Remove an exact known Hercules/Renamer diagnostic comment; source-authored comments are not matched.',
      evidence:allComments?'Comment was identified by the language parser, not a text pattern.':'Matched a stable decompiler diagnostic prefix in the parsed comment node.',confidence:'UNVERIFIED',potentialRisks:['Comments may contain documentation/tooling hints; comments have no Lua runtime effect.']});
  }
  const writes = collectWriteTargets(ast);
  walk(ast, (node, parent, key) => {
    if (node.type !== 'IndexExpression') return;
    const keyInfo = stringName(node.index);
    if (!keyInfo || !node.base?.range) return;

    // game["Players"] is a Roblox service lookup. Restrict GetService to
    // read positions; when the expression is an assignment target, retain the
    // same property key and use ordinary dot syntax instead.
    if (!writes.has(node) && node.base.type === 'Identifier' && node.base.name === 'game' && node.base.isLocal === false && ROBLOX_SERVICES.has(keyInfo.name)) {
      const replacement = `${baseSource(source, node.base)}:GetService(${keyInfo.raw})`;
      edits.push({start: node.range[0], end: node.range[1], text: replacement});
      transformations.push({
        kind: 'roblox-service-lookup',
        location: {start: node.range[0], end: node.range[1], line: node.loc.start.line, column: node.loc.start.column},
        original: baseSource(source, node),
        replacement,
        reason: 'Rewrite a read-only bracket lookup of a known Roblox service to the explicit GetService form.',
        confidence: 'UNVERIFIED',
        potentialRisks: ['A custom __index metamethod or unusual game proxy could observe a different access path.']
      });
      return;
    }

    // For all other identifier-like string keys, dot access is the same key
    // lookup while removing decompiler punctuation. Keep quoted keys with
    // escapes, spaces, or punctuation unchanged.
    // Leave the outer node for a later bounded pass when its base is another
    // index expression; replacing both whole ranges would overlap edits.
    if (node.base.type === 'IndexExpression' || !IDENTIFIER.test(keyInfo.name)) return;
    const replacement = `${baseSource(source, node.base)}.${keyInfo.name}`;
    edits.push({start: node.range[0], end: node.range[1], text: replacement});
    transformations.push({
      kind: 'dot-property-access',
      location: {start: node.range[0], end: node.range[1], line: node.loc.start.line, column: node.loc.start.column},
      original: baseSource(source, node),
      replacement,
      reason: 'Convert an identifier-like string index to property syntax without changing the key or arguments.',
      confidence: 'UNVERIFIED',
      potentialRisks: ['A custom __index metamethod could distinguish syntax-level access paths.']
    });
  });
  const constructors=simplifyRobloxConstructors(ast,source);
  edits.push(...constructors.edits);
  transformations.push(...constructors.transformations);
  return {edits,transformations,rejected:constructors.rejected};
}
