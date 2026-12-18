import Parser from 'tree-sitter';
import Luau from 'tree-sitter-luau';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const sha=s=>createHash('sha256').update(s).digest('hex');
const statementTypes=new Set(['variable_declaration','assignment_statement','function_call','update_statement','if_statement','for_statement','while_statement','repeat_statement','do_statement','function_declaration','return_statement','break_statement']);
const marker=/^(?:unresolved_\d+|UNKNOWN_(?:VALUE|CALL|ENV)(?:_\w+)?)$/i;
const pos=n=>({line:n.startPosition.row+1,column:n.startPosition.column,start:n.startIndex,end:n.endIndex});
function isProperty(n) {
  const p=n.parent;
  if(!p)return false;
  const field=p.type==='dot_index_expression'?'field':p.type==='method_index_expression'?'method':p.type==='field'?'name':null;
  return !!field && p.childForFieldName(field)?.id===n.id;
}
function collect(root,source) {
  let nodes=0,statements=0,functions=0,tables=0,loops=0,branches=0,unresolvedCount=0;
  const unresolved=[],ast=[],lineBreaks=[],literals=[];const lineBreakOffsets=new Set();const constantCounts={strings:0,numbers:0,booleans:0,nils:0};let constantTotal=0; const stack=[[root,null,null]];
  while(stack.length){
    const [n,parent,key]=stack.pop(); const id=nodes++;
    if(nodes>100000)return null;
    if(n.type.endsWith('_statement'))statements++;
    if(n.type==='function_declaration'||n.type==='function_definition')functions++;
    const literalType=n.isNamed ? {string:'strings',number:'numbers',true:'booleans',false:'booleans',nil:'nils'}[n.type] : null;
    if(literalType){constantCounts[literalType]++;constantTotal++;if(literals.length<500){const length=n.endIndex-n.startIndex;literals.push({kind:literalType,line:n.startPosition.row+1,column:n.startPosition.column,range:[n.startIndex,n.endIndex],raw:length<=128?source.slice(n.startIndex,n.endIndex):null,rawLength:length});}}
    if(n.type==='table_constructor')tables++;
    if(['while_statement','repeat_statement','for_statement'].includes(n.type))loops++;
    if(n.type==='if_statement')branches++;
    if(n.type==='identifier'&&marker.test(n.text)&&!isProperty(n)){
      unresolvedCount++;if(unresolved.length<1000)unresolved.push({name:n.text,line:n.startPosition.row+1,column:n.startPosition.column});
    }
    if(n.type===';'&&!n.childCount&&source[n.endIndex]!=='\r'&&source[n.endIndex]!=='\n'&&n.endIndex<source.length&&!lineBreakOffsets.has(n.endIndex)) {
      lineBreakOffsets.add(n.endIndex);lineBreaks.push({start:n.endIndex,end:n.endIndex,text:'\n',line:n.endPosition.row+1,column:n.endPosition.column});
    }
    if(n.isNamed&&statementTypes.has(n.type)&&['chunk','block'].includes(n.parent?.type)) {
      let i=n.endIndex;while(source[i]===' '||source[i]==='\t')i++;
      if(i<source.length&&![';', '\r', '\n'].includes(source[i])&&!lineBreakOffsets.has(n.endIndex)) {
        lineBreakOffsets.add(n.endIndex);lineBreaks.push({start:n.endIndex,end:n.endIndex,text:'\n',line:n.endPosition.row+1,column:n.endPosition.column});
      }
    }
    if(ast.length<3000)ast.push({id,parent,key,type:n.type,location:{line:n.startPosition.row+1,column:n.startPosition.column},range:[n.startIndex,n.endIndex],...(n.type==='identifier'?{name:n.text}:{})});
    const children=n.children;
    for(let i=children.length-1;i>=0;i--)stack.push([children[i],id,n.fieldNameForChild(i)]);
  }
  return {nodes,statements,functions,tables,loops,branches,unresolvedCount,unresolved,truncated:unresolvedCount>1000,largestTable:null,tableDetails:[],tablesTruncated:tables>0,ast,lineBreaks,constantAnalysis:{counts:constantCounts,literals,truncated:constantTotal>literals.length,scope:'Lexical literals only; expressions and encoded payloads are not evaluated.'}};
}
// Compare every CST node, field name, and leaf text. Whitespace outside tokens
// is ignored, comments and string contents are not. This is not a semantic proof.
function sameTree(a,b,srcA,srcB) {
  const stack=[[a,b]];
  while(stack.length){
    const [x,y]=stack.pop();
    if(x.type!==y.type||x.childCount!==y.childCount||x.isNamed!==y.isNamed||x.isMissing!==y.isMissing)return false;
    if(!x.childCount){if(srcA.slice(x.startIndex,x.endIndex)!==srcB.slice(y.startIndex,y.endIndex))return false;continue;}
    const ac=x.children,bc=y.children;
    for(let i=0;i<ac.length;i++){if(x.fieldNameForChild(i)!==y.fieldNameForChild(i))return false;stack.push([ac[i],bc[i]]);}
  }
  return true;
}
export function validateLuau(source) {
  const parser=new Parser();parser.setLanguage(Luau);return !parser.parse(source).rootNode.hasError;
}
function formattingShape(root,source) {
  const build=node=>({type:node.type,named:node.isNamed,...(!node.childCount?{text:source.slice(node.startIndex,node.endIndex)}:{children:node.children.flatMap((child,index)=>child.type===';'||child.type==='empty_statement'?[]:[{field:node.fieldNameForChild(index),tree:build(child)}])})});
  return JSON.stringify(build(root));
}
export function formatLuauSource(source) {
  const platform={ 'linux-x64':'linux-x64','linux-arm64':'linux-arm64','darwin-x64':'darwin-x64','darwin-arm64':'darwin-arm64','win32-x64':'win32-x64' }[`${process.platform}-${process.arch}`];
  if(!platform)return {ok:false,code:'FORMATTER_UNAVAILABLE'};
  try {
    const pkg=require.resolve(`@johnnymorganz/stylua-bin-${platform}/package.json`);
    const binary=path.join(path.dirname(pkg),process.platform==='win32'?'stylua.exe':'stylua');
    const result=spawnSync(binary,['--syntax','Luau','--indent-type','Spaces','--indent-width','2','--line-endings','Unix',
      '--call-parentheses','Input','--collapse-simple-statement','Never','-'],
      {input:source,encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024,env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C.UTF-8'}});
    if(result.error||result.status!==0||typeof result.stdout!=='string'||!result.stdout.trim())return {ok:false,code:'FORMAT_FAILED'};
    const code=`${result.stdout.replace(/\r\n?/g,'\n').trimEnd()}\n`;
    const parser=new Parser();parser.setLanguage(Luau);
    const originalTree=parser.parse(source),formattedTree=parser.parse(code);
    if(originalTree.rootNode.hasError)return {ok:false,code:'PARSE_FAILED'};
    if(formattedTree.rootNode.hasError||formattingShape(originalTree.rootNode,source)!==formattingShape(formattedTree.rootNode,code))
      return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
    return {ok:true,code,changed:code!==source};
  } catch {return {ok:false,code:'FORMATTER_UNAVAILABLE'};}
}
// StyLua only parses and checks formatting; it does not run input Lua.
// The CST grammar is Luau-oriented, so Lua 5.4 also requires this strict
// syntax gate. Some valid Lua 5.4 constructs are not accepted by the CST.
function validateLua54(source) {
  const platform={ 'linux-x64':'linux-x64','linux-arm64':'linux-arm64','darwin-x64':'darwin-x64','darwin-arm64':'darwin-arm64','win32-x64':'win32-x64' }[`${process.platform}-${process.arch}`];
  if(!platform)return 'VALIDATOR_UNAVAILABLE';
  try {
    const pkg=require.resolve(`@johnnymorganz/stylua-bin-${platform}/package.json`);
    const binary=path.join(path.dirname(pkg),process.platform==='win32'?'stylua.exe':'stylua');
    const config=fileURLToPath(new URL('../stylua.toml',import.meta.url));
    const result=spawnSync(binary,['--syntax','Lua54','--check','--output-format','Summary','--no-editorconfig','--config-path',config,'-'],
      {input:source,encoding:'utf8',timeout:5000,maxBuffer:16384,env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C.UTF-8'}});
    if(result.error || result.status===null)return 'VALIDATOR_UNAVAILABLE';
    return result.status===0||result.status===1 ? null : 'PARSE_FAILED';
  } catch {return 'VALIDATOR_UNAVAILABLE';}
}
export function cleanLuau(source,dialect='luau',strict=false,options={}) {
  if(dialect==='lua54'){const error=validateLua54(source);if(error)return {ok:false,code:error};}
  const parser=new Parser();parser.setLanguage(Luau);
  const originalTree=parser.parse(source);
  if(originalTree.rootNode.hasError)return {ok:false,code:'PARSE_FAILED'};
  const before=collect(originalTree.rootNode,source);
  if(!before||before.statements>30000)return {ok:false,code:'NODE_LIMIT'};
  let workingSource=source;
  const commentsRemoved=[];
  if(options.stripComments===true) {
    const commentNodes=before.ast.filter(node=>node.type==='comment'&&!/^(?:!|#)/.test(source.slice(node.range[0],node.range[1]).replace(/^--/,'').trim()));
    for(const node of commentNodes.slice().sort((a,b)=>b.range[0]-a.range[0])) {
      const [start,end]=node.range,original=workingSource.slice(start,end);
      const replacement=` ${original.match(/\r\n|\r|\n/g)?.join('')??''}`;
      workingSource=workingSource.slice(0,start)+replacement+workingSource.slice(end);
      commentsRemoved.push({kind:'remove-comment',range:[start,end],line:node.location.line,column:node.location.column});
    }
    workingSource=workingSource.split(/\r\n|\n|\r/).filter(line=>line.trim().length>0).join('\n')+(workingSource.endsWith('\n')?'\n':'');
  }
  const referenceTree=workingSource===source?originalTree:parser.parse(workingSource);
  if(referenceTree.rootNode.hasError)return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
  const reference=collect(referenceTree.rootNode,workingSource);
  const parts=[];let last=0;
  for(const edit of reference.lineBreaks.sort((a,b)=>a.start-b.start)){parts.push(workingSource.slice(last,edit.start),'\n');last=edit.start;}parts.push(workingSource.slice(last));
  let code=parts.join(''),usedFormatter=false;
  if(dialect==='luau'&&options.format!==false) {
    const formatted=formatLuauSource(workingSource);
    if(!formatted.ok)return {ok:false,code:formatted.code};
    code=formatted.code;usedFormatter=formatted.changed;
  }
  if(strict&&code!==source)return {ok:false,code:'UNVERIFIED_TRANSFORMATION'};
  if(dialect==='lua54'&&code!==source){const error=validateLua54(code);if(error)return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};}
  const outputTree=code===workingSource ? referenceTree : parser.parse(code);
  if(outputTree.rootNode.hasError||(code!==workingSource&&(usedFormatter?
    formattingShape(referenceTree.rootNode,workingSource)!==formattingShape(outputTree.rootNode,code):
    !sameTree(referenceTree.rootNode,outputTree.rootNode,workingSource,code))))return {ok:false,code:'OUTPUT_VALIDATION_FAILED'};
  const after=code===source ? before : collect(outputTree.rootNode,code);if(!after)return {ok:false,code:'NODE_LIMIT'};
  const summary=x=>({nodes:x.nodes,statements:x.statements,functions:x.functions,tables:x.tables,loops:x.loops,branches:x.branches,largestTable:x.largestTable,unresolvedCount:x.unresolvedCount,unresolved:x.unresolved,truncated:x.truncated,tableDetails:x.tableDetails,tablesTruncated:x.tablesTruncated});
  const locations=reference.lineBreaks.map(({start,end,line,column})=>({start,end,line,column}));
  const transformations=usedFormatter?[{kind:'format-luau-source',count:1,originalNode:{type:'LuauCST'},transformedNode:{type:'FormattedLuauCST'},
    reason:'Format the parsed Luau source with StyLua while retaining syntax-tree structure.',
    evidence:'The formatted output reparses and its tree-sitter syntax tree matches after excluding semicolon separators.',confidence:'UNVERIFIED',
    potentialRisks:['Formatting and syntax-tree matching do not prove runtime equivalence.']}]:locations.length?[{kind:'insert-structural-linebreaks',count:locations.length,locations,originalNode:{type:'statement-boundary'},transformedNode:{type:'statement-boundary-followed-by-newline'},reason:'Separate statement boundaries without changing tokens or CST structure.',evidence:'Tree-sitter Luau CST and every leaf token compare equal after reparse.',confidence:'UNVERIFIED',potentialRisks:['CST equality does not establish complete Luau semantic equivalence.']}]:[];
  transformations.push(...commentsRemoved.map(item=>({...item,reason:'Remove a parser-identified comment while preserving compiler directives and token order.',confidence:'UNVERIFIED'})));
  const label=dialect==='lua54'?'Lua 5.4':'Luau';
  const cleanupKinds={};for(const item of transformations)cleanupKinds[item.kind]=(cleanupKinds[item.kind]??0)+(item.count??1);
  return {ok:true,code,report:{version:2,dialect,parser:dialect==='lua54'?'stylua-lua54+tree-sitter-luau':'tree-sitter-luau',confidence:before.unresolvedCount?'PARTIAL':'UNVERIFIED',
    deobfuscation:{status:'not-assessed',sourceSyntax:'valid',reason:'The CST cleaner does not infer deobfuscation success or completeness from comments or source spelling.'},
    codeCleanup:{status:code===source?'unchanged':'applied',sourceSyntax:'valid',transformationCount:transformations.length,transformationKinds:cleanupKinds,
      formatting:usedFormatter?'applied':code===source?'unchanged':'not-run'},
    semanticEquivalence:{status:'not-verified',reason:'CST preservation and syntax validation are not behavioral-equivalence proofs.'},
    contentInventory:{nodes:before.nodes,statements:before.statements,functions:before.functions,tables:before.tables,loops:before.loops,branches:before.branches,unresolvedMarkers:before.unresolvedCount},
    confidenceScope:'Legacy confidence concerns unresolved references and equivalence evidence, not whether deobfuscation completed.',
    original:{sha256:sha(source),bytes:Buffer.byteLength(source),...summary(before)},cleaned:{sha256:sha(code),bytes:Buffer.byteLength(code),...summary(after)},
    renamedVariables:[],removedStatements:[],preservedStatements:before.statements,transformations,
    scopeAnalysis:{available:false,scopes:[],symbols:[],symbolCount:null,capturedCount:null,truncated:false,reason:`${label}-specific scope analysis is not implemented.`},
    unresolvedAnalysis:{available:false,sources:before.unresolved,dependencies:[],impacts:[],truncated:before.truncated,scope:`Marker locations only; ${label} bindings and dependencies are unavailable.`},
    controlFlow:{available:false,graphs:[],truncated:false,reason:`${label}-specific CFG is not implemented.`},
    deadCode:{available:false,statements:[],removed:0,truncated:false,scope:`${label}-specific dead code analysis is not implemented.`},
    psuPatterns:{available:false,interpretation:`PSU-specific semantic analysis unavailable for ${label} CST fallback.`},
    dataFlow:{available:false,observations:[],truncated:false,scope:'CST fallback does not perform data-flow analysis.'},
    registerOrigins:{available:false,registers:[],truncated:false,scope:'CST fallback does not perform register binding or provenance analysis.'},
    registerDiagnostics:{available:false,issues:[],truncated:false,scope:'CST fallback does not analyze register values.'},
    constantAnalysis:before.constantAnalysis,ast:{nodes:before.ast,total:before.nodes,truncated:before.nodes>before.ast.length},
    warnings:[`${label} CST formatting only; no deobfuscation, scope, data-flow or equivalence analysis was performed.`,
      usedFormatter?'StyLua formatting reparses with a matching syntax tree after semicolon separators are ignored; this does not prove runtime equivalence.':'Inserted linebreaks preserve the parsed CST and token text; this does not prove runtime equivalence.',
      'Unresolved marker occurrences are lower bounds; no absent values were inferred.']}};
}
