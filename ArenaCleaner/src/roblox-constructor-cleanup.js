import {walk} from './ast.js';

const SUPPORTED=new Set(['UDim2','Vector2','Color3']);
const propertyName=node=>node?.type==='MemberExpression'&&node.indexer==='.'?node.identifier?.name:
  node?.type==='IndexExpression'&&node.index?.type==='StringLiteral'?/^(["'])([A-Za-z_][A-Za-z0-9_]*)\1$/.exec(node.index.raw)?.[2]:null;
const literalNumber=node=>node?.type==='NumericLiteral'&&Number.isFinite(node.value)?node.value:null;
const isGlobalClass=node=>node?.type==='Identifier'&&node.isLocal===false&&SUPPORTED.has(node.name);
const excerpt=(source,node)=>source.slice(node.range[0],node.range[1]);

function candidateRewrite(node,source) {
  const cls=node.base?.base?.name,method=propertyName(node.base),args=node.arguments;
  if(!SUPPORTED.has(cls)||!isGlobalClass(node.base?.base)||!['new','fromRGB'].includes(method))return null;
  const expected=cls==='Color3'&&method==='fromRGB'?3:cls==='Color3'?3:cls==='UDim2'?4:2;
  if(args.length!==expected)return {reject:`wrong-arity:${expected}-expected-${args.length}-found`};
  const callSource=excerpt(source,node);
  if(callSource.includes('--'))return {reject:'comment-inside-call-preserved'};
  if(cls==='UDim2'&&method==='new') {
    const n=args.map(literalNumber);
    if(n[0]===0&&n[2]===0)return {replacement:`UDim2.fromOffset(${excerpt(source,args[1])}, ${excerpt(source,args[3])})`,kind:'udim2-new-to-fromOffset'};
    if(n[1]===0&&n[3]===0)return {replacement:`UDim2.fromScale(${excerpt(source,args[0])}, ${excerpt(source,args[2])})`,kind:'udim2-new-to-fromScale'};
    return {reject:'not-exact-zero-layout'};
  }
  if(cls==='Vector2'&&method==='new') {
    const x=literalNumber(args[0]),y=literalNumber(args[1]);
    const constant=x===0&&y===0?'zero':x===1&&y===1?'one':x===1&&y===0?'xAxis':x===0&&y===1?'yAxis':null;
    return constant?{replacement:`Vector2.${constant}`,kind:'vector2-new-to-constant'}:{reject:'not-exact-vector2-constant'};
  }
  if(cls==='Color3'&&method==='fromRGB') {
    const channels=args.map(literalNumber);
    if(channels.every(value=>value===0||value===255))
      return {replacement:`Color3.new(${channels.map(value=>value===0?'0':'1').join(', ')})`,kind:'color3-fromRGB-to-exact-units'};
    return {reject:'not-exact-0-or-255-channels'};
  }
  return {reject:'no-proven-equivalent-form'};
}

/**
 * Simplify only exact Roblox constructor identities. Dynamic expressions are
 * retained in place and every non-rewrite is reported with a concrete reason.
 */
export function simplifyRobloxConstructors(ast,source) {
  const edits=[],transformations=[],rejected=[];
  walk(ast,node=>{
    if(node.type!=='CallExpression'||node.base?.type!=='MemberExpression'||node.base.indexer!=='.')return;
    const cls=node.base.base?.name,method=propertyName(node.base);
    if(!SUPPORTED.has(cls)||!isGlobalClass(node.base.base)||!['new','fromRGB'].includes(method))return;
    const result=candidateRewrite(node,source);
    if(result?.replacement) {
      edits.push({start:node.range[0],end:node.range[1],text:result.replacement});
      transformations.push({kind:result.kind,location:{start:node.range[0],end:node.range[1],line:node.loc.start.line,column:node.loc.start.column},
        original:excerpt(source,node),replacement:result.replacement,
        reason:'Use an exact Roblox constructor alias with the same literal shape and preserved evaluation order.',
        evidence:'The constructor is an unshadowed Roblox global; discarded UDim components are literal zeros, Vector2 components are exact axis/constant pairs, or RGB channels are exact 0/255 literals.',
        confidence:'UNVERIFIED',potentialRisks:['Runtime equivalence assumes the standard Roblox datatype constructors and properties have not been replaced.']});
    } else rejected.push({kind:'roblox-constructor',constructor:cls,method,location:{line:node.loc?.start?.line??0,column:node.loc?.start?.column??0},
      expression:excerpt(source,node).slice(0,160),reason:result?.reject??'no-proven-equivalent-form'});
  });
  return {edits,transformations,rejected};
}
