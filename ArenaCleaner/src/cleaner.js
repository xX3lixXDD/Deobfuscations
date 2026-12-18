import {createHash} from 'node:crypto';
import {parse} from './parser.js';
import {analyze} from './analysis.js';
import {analyzeScopes} from './scope-analyzer.js';
import {rename,applyEdits,GENERATED_IDENTIFIER} from './variable-renamer.js';
import {analyzeGui} from './gui-analysis.js';
import {analyzeBindings} from './binding-analyzer.js';
import {analyzeUnresolved} from './unresolved-analyzer.js';
import {analyzeControlFlow} from './control-flow.js';
import {analyzePsu} from './psu-analyzer.js';
import {astView} from './ast-view.js';
import {assess} from './equivalence.js';
import {attachTableUsage} from './table-analyzer.js';
import {walk} from './ast.js';
import {analyzeDeadCode} from './dead-code-analysis.js';
import {verifyRenames} from './roundtrip.js';
import {cleanLuau,validateLuau,formatLuauSource} from './luau-engine.js';
import {analyzeConstants} from './constant-analysis.js';
import {analyzeDataFlow} from './data-flow.js';
import {compactInitialNilTables} from './nil-table-cleanup.js';
import {foldAdjacentRegisterFields} from './register-cleanup.js';
import {pruneUnusedRegisters} from './unused-registers.js';
import {registerProvenance} from './register-provenance.js';
import {eliminateEmptyTable} from './empty-table-cleanup.js';
import {recoverMethodCalls} from './method-recovery.js';
import {cleanupAst} from './ast-cleanup.js';
import {initialRegisterDiagnostics} from './initial-register-diagnostics.js';
const sha=s=>createHash('sha256').update(s).digest('hex');
const V2_GUI_FIXTURE_STATUS={status:'UNAVAILABLE',classification:'No version-verified Hercules V2 GUI fixture is bundled.',
  compatibility:'The available Hercules V1.6.2 GUI source is exercised separately as compatibility-only; it is not evidence of V2 GUI support.'};
function generatedArtifactFacts(ast,bindings) {
  if(!ast||!bindings)return null;
  const globals=new Map();
  for(const reference of bindings.references) {
    if(reference.symbol!==null||!GENERATED_IDENTIFIER.test(reference.name))continue;
    const item=globals.get(reference.name)??{name:reference.name,reads:0,writes:0};
    if(reference.role==='write')item.writes++;else item.reads++;
    globals.set(reference.name,item);
  }
  const captureAnnotations=(ast.comments??[]).filter(comment=>/^captures\s*:/i.test(String(comment?.value||'').trim())).length;
  const ordered=[...globals.values()].sort((a,b)=>a.name.localeCompare(b.name));
  return {orphanedGeneratedGlobals:ordered.slice(0,1000),orphanedGeneratedGlobalsCount:ordered.length,
    globalRecordsTruncated:ordered.length>1000,captureAnnotations};
}
function sourceContentFacts(ast,bindings,gui) {
  if(!ast)return null;
  const facts={astNodes:0,topLevelStatements:ast.body?.length??0,functionNodes:0,returnStatements:0,
    indexExpressions:0,calls:0,localBindings:bindings?.symbols.length??null,
    syntheticLocalBindings:bindings?bindings.symbols.filter(symbol=>GENERATED_IDENTIFIER.test(symbol.name)).length:null,
    orphanedGeneratedGlobals:generatedArtifactFacts(ast,bindings)?.orphanedGeneratedGlobalsCount??null,
    guiInstances:gui?.summary?.instanceCandidates??null,guiEvents:gui?.summary?.eventConnections??null};
  walk(ast,node=>{facts.astNodes++;if(node.type==='FunctionDeclaration')facts.functionNodes++;
    if(node.type==='ReturnStatement')facts.returnStatements++;if(node.type==='IndexExpression')facts.indexExpressions++;
    if(node.type==='CallExpression')facts.calls++;});
  return facts;
}
function transformKindCounts(transformations) {
  const counts={};for(const item of transformations)counts[item?.kind??'unknown']=(counts[item?.kind??'unknown']??0)+(item?.count??1);
  return counts;
}
function createQualityReport({ast=null,bindings=null,gui=null,transformations=[],astErrors=0,reconstructionFailures=null,failedAt=null,
  sourceSyntaxStatus=null,codeCleanupStatus=null,sourceBytes=null,outputBytes=null}={}) {
  const transformed=Array.isArray(transformations)?transformations:[];
  const safe=transformed.filter(item=>item?.confidence==='SAFE').length;
  const artifacts=generatedArtifactFacts(ast,bindings);
  const localSynthetic=bindings?bindings.symbols.filter(symbol=>GENERATED_IDENTIFIER.test(symbol.name)).length:null;
  const orphanedGlobalCount=artifacts?.orphanedGeneratedGlobalsCount??null;
  const captureAnnotationCount=artifacts?.captureAnnotations??null;
  const cleanupStatus=codeCleanupStatus??(failedAt?'not-applied':transformed.length?'applied':'unchanged');
  const syntaxStatus=sourceSyntaxStatus??(ast?'valid':'not-evaluated');
  const kinds=transformKindCounts(transformed);
  const content=sourceContentFacts(ast,bindings,gui);
  const totalReconstructionFailures=reconstructionFailures;
  return {
    version:2,
    deobfuscation:{status:'not-assessed',sourceSyntax:syntaxStatus,
      reason:'ArenaCleaner receives source text and does not infer deobfuscation success, completeness, or provenance from comments or identifiers.'},
    codeCleanup:{status:cleanupStatus,sourceSyntax:syntaxStatus,sourceBytes,outputBytes,
      transformationCount:transformed.reduce((sum,item)=>sum+(item?.count??1),0),transformationKinds:kinds},
    semanticEquivalence:{status:'not-verified',reason:'Syntax and AST transformations do not prove equivalence to the obfuscated program.'},
    contentInventory:content,
    confidenceScope:'Legacy confidence describes unresolved static references/equivalence evidence only; it is not a deobfuscation-status field.',
    counts:{
      syntheticVariablesRemaining:localSynthetic===null?null:localSynthetic+(orphanedGlobalCount??0),
      localSyntheticBindingsRemaining:localSynthetic,
      orphanedGeneratedGlobals:orphanedGlobalCount,
      staleCaptureAnnotations:captureAnnotationCount,
      safeTransformations:safe,
      validatedUnverifiedTransformations:transformed.filter(item=>item?.confidence!=='SAFE').length,
      rejectedTransformations:gui?.summary?.rejectedCandidates??null,
      astErrors,
      reconstructionFailures:totalReconstructionFailures,
    },
    decompilationArtifacts:artifacts?{orphanedGeneratedGlobals:artifacts.orphanedGeneratedGlobals,captureAnnotations:artifacts.captureAnnotations,
      globalRecordsTruncated:artifacts.globalRecordsTruncated}:null,
    gui:{analysisAvailable:Boolean(gui),...(gui?.summary??{instanceCandidates:null,namedInstances:null,hierarchyLinks:null,eventConnections:null,recognizedCallbacks:null,rejectedCandidates:null})},
    v2GuiFixture:V2_GUI_FIXTURE_STATUS,
    failedAt,
    interpretation:'Deobfuscation is not inferred by ArenaCleaner. Source syntax and AST inventory are based on parsed code, never comment banners. Code cleanup is reported separately; global generated registers and capture annotations are reported, not deleted. Passing tests do not establish behavioral equivalence or Hercules V2 GUI support.',
  };
}
function failureQuality(source,dialect,code) {
  let parsed=null,bindings=null,gui=null;
  try {parsed=parse(source,dialect);if(parsed.ok){bindings=analyzeBindings(parsed.ast);gui=analyzeGui(parsed.ast,bindings);}} catch {}
  return createQualityReport({ast:parsed?.ast??null,bindings,gui,
    astErrors:code==='PARSE_FAILED'||code==='OUTPUT_VALIDATION_FAILED'?1:0,
    reconstructionFailures:['OUTPUT_VALIDATION_FAILED','PROCESSING_FAILED','UNSUPPORTED_AST'].includes(code)?1:0,
    failedAt:code,sourceSyntaxStatus:parsed?.ok?'valid':parsed?.code==='PARSE_FAILED'?'invalid':'not-evaluated',
    codeCleanupStatus:'not-applied',sourceBytes:typeof source==='string'?Buffer.byteLength(source):null});
}
export function clean(source,options={}) {
  let result;
  try {result=cleanInternal(source,options);}
  catch {result={ok:false,code:'PROCESSING_FAILED'};}
  if(result&&!result.ok&&!result.quality)result.quality=failureQuality(source,options?.dialect??'lua51',result.code);
  if(result?.ok&&!result.report?.quality) {
    result.report??={};
    result.report.quality=createQualityReport({transformations:result.report.transformations??[],failedAt:null});
  }
  return result;
}
function cleanInternal(source,options={}) {
  if(!options||typeof options!=='object'||Array.isArray(options)) return {ok:false,code:'INVALID_OPTIONS'};
  if(options.strict!==undefined&&typeof options.strict!=='boolean') return {ok:false,code:'INVALID_OPTIONS'};
  if(options.format!==undefined&&typeof options.format!=='boolean') return {ok:false,code:'INVALID_OPTIONS'};
  const dialect=options.dialect??'lua51';
  const inputSource=source;
  if(dialect==='lua54') {
    if(typeof source!=='string')return {ok:false,code:'INVALID_INPUT'};
    if(Buffer.byteLength(source)>1024*1024)return {ok:false,code:'INPUT_LIMIT'};
    return cleanLuau(source,'lua54',options.strict===true,options);
  }
  let parsed=parse(source,dialect);
  if(!parsed.ok) return dialect==='luau' && ['PARSE_FAILED','UNSUPPORTED_SYNTAX'].includes(parsed.code) ? cleanLuau(source,'luau',options.strict===true,options) : parsed;
  if(dialect==='luau' && !validateLuau(source)) return {ok:false,code:'PARSE_FAILED'};
  const astCleanups=[];
  const astCleanupRejections=[];
  const astCleanupRejectionIndex=new Map();
  // Apply nested property normalizations from the inside out. Each bounded
  // round reparses the candidate before the next AST edit is considered.
  for(let round=0;round<8;round++) {
    const cleanup=cleanupAst(parsed.ast,source,options);
    const rejectionBatch=new Map();
    for(const rejection of cleanup.rejected??[]) {
      const key=JSON.stringify([rejection.kind,rejection.constructor,rejection.method,rejection.expression,rejection.reason]);
      const item=rejectionBatch.get(key)??{rejection,count:0};item.count++;rejectionBatch.set(key,item);
    }
    for(const [key,{rejection,count}] of rejectionBatch) {
      const existingIndex=astCleanupRejectionIndex.get(key);
      if(existingIndex===undefined) {
        astCleanupRejectionIndex.set(key,astCleanupRejections.length);
        astCleanupRejections.push({...rejection,occurrences:count});
      } else astCleanupRejections[existingIndex].occurrences=Math.max(astCleanupRejections[existingIndex].occurrences,count);
    }
    if(!cleanup.edits.length)break;
    if(options.strict===true)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
    const candidate=applyEdits(source,cleanup.edits);
    const next=parse(candidate,dialect);
    if(!next.ok||(dialect==='luau'&&!validateLuau(candidate)))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    astCleanups.push(...cleanup.transformations);source=candidate;parsed=next;
  }
  const before=analyze(parsed.ast);
  if(before.nodes>100000||before.statements>30000) return {ok:false,code:'NODE_LIMIT'};
  let bindings;
  try { bindings=analyzeBindings(parsed.ast); } catch { return {ok:false,code:'UNSUPPORTED_AST'}; }
  const unresolved=analyzeUnresolved(parsed.ast,bindings);
  const controlFlow=analyzeControlFlow(parsed.ast);
  const deadCode=analyzeDeadCode(controlFlow);
  attachTableUsage(parsed.ast,before.tableDetails,bindings,walk);
  const psuPatterns=analyzePsu(parsed.ast,bindings,before.tableDetails);
  const ast=astView(parsed.ast);
  const constantAnalysis=analyzeConstants(parsed.ast);
  const dataFlow=analyzeDataFlow(parsed.ast,bindings);
  const registerOrigins=registerProvenance(parsed.ast,bindings,source);
  const registerDiagnostics=initialRegisterDiagnostics(parsed.ast,bindings);
  const scopeAnalysis={scopes:bindings.scopes.slice(0,2000),symbolCount:bindings.symbols.length,capturedCount:bindings.symbols.filter(s=>s.captured).length,
    symbols:bindings.symbols.slice(0,2000).map(s=>({id:s.id,name:s.name,kind:s.kind,scope:s.scope,ownerFunction:s.ownerFunction,declaration:s.declaration,captured:s.captured,reads:s.references.filter(r=>r.role==='read').length,writes:s.references.filter(r=>r.role==='write').length})),
    truncated:bindings.symbols.length>2000||bindings.scopes.length>2000};
  const compacted=compactInitialNilTables(parsed.ast,bindings);
  const {edits:identifierEdits,renamed}=rename(analyzeScopes(parsed.ast),bindings,parsed.ast);
  const insideRemoved=edit=>compacted.some(({edit:table})=>edit.start>=table.start&&edit.end<=table.end);
  const edits=[...identifierEdits.filter(edit=>!insideRemoved(edit)),...compacted.map(item=>item.edit)];
  // Locations in the rename report correspond only to edits that were applied.
  for(const item of renamed)item.locations=item.locations.filter(location=>!insideRemoved(location));
  let code=applyEdits(source,edits);
  if(options.strict===true&&code!==source)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
  let check=code===source ? parsed : parse(code,dialect);
  if(!check.ok||(dialect==='luau'&&code!==source&&!validateLuau(code))||(code!==source&&!verifyRenames(parsed.ast,check.ast,identifierEdits,new Set(compacted.map(item=>item.node.range[0]))))) return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
  // Reconstruct adjacent SELF sequences before generic folds can obscure them.
  const methods=recoverMethodCalls(check.ast,analyzeBindings(check.ast),code);
  if(methods.length) {
    if(options.strict===true)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
    const candidate=applyEdits(code,methods.map(item=>item.edit));
    const next=parse(candidate,dialect);
    if(!next.ok||(dialect==='luau'&&!validateLuau(candidate))||!verifyRenames(check.ast,next.ast,[]))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    code=candidate;check=next;
  }
  // Reparse and validate each bounded register-fold round. The next round can
  // simplify a newly adjacent lookup/call, without crossing intervening code.
  const folds=[]; let foldRounds=0;
  for(let round=0;round<4;round++) {
    const current=foldAdjacentRegisterFields(check.ast,analyzeBindings(check.ast),code);
    if(!current.length)break;
    if(options.strict===true)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
    const coordinateSpace=round===0?(methods.length?'after-method-recovery':'after-first-pass'):`after-fold-${round}`;
    for(const item of current)item.coordinateSpace=coordinateSpace;
    const candidate=applyEdits(code,current.map(item=>item.edit));
    const next=parse(candidate,dialect);
    if(!next.ok||(dialect==='luau'&&!validateLuau(candidate))||!verifyRenames(check.ast,next.ast,[]))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    folds.push(...current);foldRounds++;code=candidate;check=next;
  }
  // Folded expressions can reveal explicit names such as GetService("Players").
  // Re-run the same scope-checked naming pass, validating this second phase.
  const lateNames=(methods.length||folds.length)?rename(analyzeScopes(check.ast),analyzeBindings(check.ast),check.ast):{edits:[],renamed:[]};
  if(lateNames.edits.length) {
    if(options.strict===true)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
    const candidate=applyEdits(code,lateNames.edits);
    const next=parse(candidate,dialect);
    if(!next.ok||(dialect==='luau'&&!validateLuau(candidate))||!verifyRenames(check.ast,next.ast,lateNames.edits))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    for(const item of lateNames.renamed) {item.phase='after-folds';for(const loc of item.locations)loc.coordinateSpace=`after-fold-${foldRounds}`;}
    renamed.push(...lateNames.renamed);code=candidate;check=next;
  }
  // Remove a fresh empty table only if all its reads are proven inert and
  // replaceable without discarding index side effects or changing escape.
  const emptyTables=[], eliminatedDeclarations=[];
  // Rebind after every edit. This permits independent safe tables without
  // making claims about aliases, shadowed locals, or mutations in later code.
  for(let round=0;round<16;round++) {
    const current=eliminateEmptyTable(check.ast,analyzeBindings(check.ast),code);
    if(!current.length)break;
    if(options.strict===true)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
    const item=current[0],edits=item.edits;
    item.coordinateSpace=round?`after-empty-table-${round}`:lateNames.edits.length?'after-late-renames':`after-fold-${foldRounds}`;
    if(!item.declarationRemoved)eliminatedDeclarations.push(item.declarationStart);
    // Subsequent removals can shift earlier declaration offsets. Retain their
    // positions in the reparsed source; never identify bindings by name alone.
    for(let i=0;i<eliminatedDeclarations.length;i++) {
      const pos=eliminatedDeclarations[i];
      eliminatedDeclarations[i]=pos+edits.filter(e=>e.end<=pos).reduce((delta,e)=>delta+e.text.length-(e.end-e.start),0);
    }
    const candidate=applyEdits(code,edits);
    const next=parse(candidate,dialect);
    if(!next.ok||(dialect==='luau'&&!validateLuau(candidate))||!verifyRenames(check.ast,next.ast,[]))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    emptyTables.push(item);code=candidate;check=next;
  }
  // Remove unreferenced local names, including the eliminated table binding.
  const pruned=pruneUnusedRegisters(check.ast,analyzeBindings(check.ast),code,new Set(eliminatedDeclarations));
  if(pruned.length) {
    if(options.strict===true)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
    const candidate=applyEdits(code,pruned.map(item=>item.edit));
    const next=parse(candidate,dialect);
    if(!next.ok||(dialect==='luau'&&!validateLuau(candidate))||!verifyRenames(check.ast,next.ast,[]))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    code=candidate;check=next;
  }
  let formattedOutput=null;
  if(dialect==='luau'&&options.format!==false) {
    if(options.strict===true&&code!==source)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
    const formatted=formatLuauSource(code);
    if(!formatted.ok)return {ok:false,code:formatted.code};
    if(formatted.changed) {
      const next=parse(formatted.code,dialect);
      if(!next.ok||!validateLuau(formatted.code))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
      code=formatted.code;check=next;formattedOutput={kind:'format-luau-source',changed:true,
        reason:'Format validated Luau with StyLua and preserve the parsed CST apart from semicolon separators.',
        evidence:'The formatted output reparses and its tree-sitter syntax tree matches the input after excluding semicolon tokens.',
        confidence:'UNVERIFIED',potentialRisks:['Formatting and syntax-tree matching do not prove runtime equivalence.']};
    }
  }
  if(options.stripComments===true) {
    const compact=code.split(/\r\n|\n|\r/).filter(line=>line.trim().length>0).join('\n');
    const candidate=compact+(code.endsWith('\n')?'\n':'');
    const next=parse(candidate,dialect);
    if(!next.ok||(dialect==='luau'&&!validateLuau(candidate))||next.ast.comments?.length)return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    if(candidate!==code)astCleanups.push({kind:'compact-comment-whitespace',reason:'Remove blank lines left by deleting parsed comments; preserve every nonblank line and statement order.',
      evidence:'Candidate reparses in the selected dialect and contains no parsed comments.',confidence:'UNVERIFIED',potentialRisks:['Source line numbers change; no Lua runtime tokens are changed.']});
    code=candidate;check=next;
  }
  const after=code===source ? before : analyze(check.ast);
  const warnings=[
    'Static reading aid only; source was not executed. Exact original names and missing values cannot be recovered by renaming.',
    'No dead code, guards, return values, calls or unresolved identifiers are removed.',
    ...(registerDiagnostics.issues.length?['A numeric for-loop bound is nil in this reconstruction if reached; original values were not recovered.']:[]),
    ...(compacted.length||emptyTables.length?['Nil-only or empty tables were simplified based on the supplied reconstruction, not the unknown original program.']:[]),
    'Bindings without supported explicit role hints are not renamed; a reused register may contain intermediate values and debug/introspection can observe renamed locals.',
    'No control-flow equivalence proof was performed; debug hooks or allocation-sensitive behavior can observe changes.'
  ];
  if(dialect==='luau') warnings.push('Scope-aware transforms only support a Lua-compatible subset; other Luau syntax uses format-only CST analysis.');
  if(before.unresolvedCount) warnings.push('Unresolved identifiers remain in the output; this is not a complete reconstruction.');
  for(let i=renamed.length-1;i>=0;i--)if(pruned.some(p=>p.names.includes(renamed[i].to)))renamed.splice(i,1);
  const finalBindings=analyzeBindings(check.ast),guiReconstruction=analyzeGui(check.ast,finalBindings);
  const reconstructionFailures=guiReconstruction.summary.reconstructionFailures;
  const {confidence,transformations}=assess(renamed.filter(item=>item.phase!=='after-folds'),before.unresolvedCount);
  if(formattedOutput)transformations.push(formattedOutput);
  for(const item of compacted) transformations.push({kind:'compact-initial-nil-table',count:item.fieldCount,
    locations:[{start:item.node.range[0],end:item.node.range[1],line:item.node.loc.start.line,column:item.node.loc.start.column}],
    originalNode:{type:'TableConstructorExpression',fieldCount:item.fieldCount},transformedNode:{type:'TableConstructorExpression',fieldCount:0},
    reason:'All keyed fields read uninitialized locals or explicit nil in the inert initial chunk prefix.',
    evidence:'Locals have no prior assignments in the supplied source; keys are positive integer literals; comments and unresolved markers are excluded.',
    dependencies:item.dependencies,dependenciesTruncated:item.dependenciesTruncated,confidence:'UNVERIFIED',
    potentialRisks:['An incomplete earlier decompilation may have omitted original values.','Debug hooks or allocation-sensitive behavior may observe the change.']});
  for(const item of methods) transformations.push({kind:'recover-method-call',count:1,
    locations:[{...item.location,coordinateSpace:'after-first-pass'}],originalNode:{type:'RegisterSelfSequence'},transformedNode:{type:'MethodCall',method:item.method},
    reason:'Reconstruct the explicit receiver and method without guessing or dropping arguments.',
    evidence:'Adjacent SELF instructions, isolated uncaptured receiver alias, no conflicting arguments or comments.',confidence:'UNVERIFIED',
    potentialRisks:['Debug hooks or local-variable inspection may observe removed intermediate assignments.']});
  for(const item of folds) transformations.push({kind:item.kind,count:1,
    locations:[{...item.location,coordinateSpace:item.coordinateSpace}],originalNode:{type:'AssignmentStatement',name:item.name},transformedNode:{type:'AssignmentStatement'},
    reason:'Combine consecutive register setup and field lookup or invocation without changing the lookup, call or arguments.',
    evidence:'Same lexical binding, adjacent assignments, unchanged expression order, no register captures, interfering arguments or comments.',confidence:'UNVERIFIED',
    potentialRisks:['Debug hooks or local-name introspection may observe the missing intermediate assignment.']});
  transformations.push(...assess(renamed.filter(item=>item.phase==='after-folds'),before.unresolvedCount).transformations);
  for(const item of emptyTables) transformations.push({kind:'eliminate-empty-table',count:1+item.reads,
    locations:[{...item.location,coordinateSpace:item.coordinateSpace}],originalNode:{type:'TableConstructorExpression',name:item.name},transformedNode:{type:'EliminatedEmptyTable'},
    reason:'Remove an empty non-escaping table and replace its proven inert length and index reads.',
    evidence:'A single unconditional top-level initialization or declaration; no capture, mutation, escaping, goto or side-effecting index.',confidence:'UNVERIFIED',
    potentialRisks:['The supplied reconstruction may have omitted the original table values.','Allocation limits and debug hooks can observe the change.']});
  for(const item of pruned) transformations.push({kind:'remove-unused-local-registers',count:item.names.length,
    locations:[{...item.location,coordinateSpace:emptyTables.length?'after-empty-table':lateNames.edits.length?'after-late-renames':`after-fold-${foldRounds}`}],originalNode:{type:'LocalStatement',names:item.names},transformedNode:{type:item.removeStatement?'RemovedStatement':'LocalStatement'},
    reason:'Remove uninitialized generated local names, or eliminated table bindings, with no lexical reads, writes, or captures.',
    evidence:'Each binding has no references and is a generated local or an eliminated empty table; declaration comments are preserved.',confidence:'UNVERIFIED',
    potentialRisks:['Debug hooks or local-name introspection can observe the removed locals.']});
  transformations.push(...astCleanups);
  return {ok:true,code,report:{version:1,dialect,confidence,original:{sha256:sha(inputSource),bytes:Buffer.byteLength(inputSource),...before},cleaned:{sha256:sha(code),bytes:Buffer.byteLength(code),...after},renamedVariables:renamed,removedStatements:[...methods.flatMap(item=>['receiver-setup','receiver-alias','method-lookup'].map(kind=>({kind,...item.location,coordinateSpace:'after-first-pass'}))),...folds.map(item=>({kind:'adjacent-register-setup',name:item.name,...item.location,coordinateSpace:item.coordinateSpace})),...emptyTables.map(item=>({kind:'empty-table-initialization',name:item.name,...item.location,coordinateSpace:item.coordinateSpace})),...pruned.filter(item=>item.removeStatement).map(item=>({kind:'unused-local-declaration',name:item.names[0],...item.location,coordinateSpace:emptyTables.length?'after-empty-table':lateNames.edits.length?'after-late-renames':`after-fold-${foldRounds}`})),...astCleanups.filter(item=>item.kind==='remove-terminal-bare-return').map(item=>({kind:'terminal-bare-return',...item.location,coordinateSpace:'AST cleanup'}))],removedVariables:pruned.flatMap(item=>item.names),foldRounds,preservedStatements:before.statements-3*methods.length-folds.length-emptyTables.length-pruned.filter(item=>item.removeStatement).length-astCleanups.filter(item=>item.kind==='remove-terminal-bare-return').length,transformations,rejectedAstTransformations:astCleanupRejections,scopeAnalysis,unresolvedAnalysis:unresolved,controlFlow,deadCode,psuPatterns,constantAnalysis,dataFlow,guiReconstruction:{instances:guiReconstruction.instances,eventConnections:guiReconstruction.eventConnections,rejected:guiReconstruction.rejected,summary:guiReconstruction.summary,recordsTruncated:guiReconstruction.recordsTruncated},quality:createQualityReport({ast:check.ast,bindings:finalBindings,gui:guiReconstruction,transformations,astErrors:0,reconstructionFailures,
    sourceSyntaxStatus:'valid',codeCleanupStatus:code===inputSource?'unchanged':'applied',sourceBytes:Buffer.byteLength(inputSource),outputBytes:Buffer.byteLength(code)}),registerOrigins,registerDiagnostics,ast,warnings}};
}
