import {walk} from './ast.js';
import {analyzeGui} from './gui-analysis.js';
export const GENERATED_IDENTIFIER=/^(?:v\d+|r\d+|reg_\d+|tmp_\d+|temp_\d+|local_\d+|[LAB]\d+_\d+|var_\d+|fn_main_P\d+(?:_P\d+)*)$/i;
const generated=GENERATED_IDENTIFIER;
const reserved=new Set(['and','break','do','else','elseif','end','false','for','function','if','in','local','nil','not','or','repeat','return','then','true','until','while','goto']);
const lower=s=>s[0].toLowerCase()+s.slice(1);
const plainString=n=>n?.type==='StringLiteral' ? /^['"]([A-Za-z][A-Za-z0-9_]*)['"]$/.exec(n.raw)?.[1] : null;
function inferFunctionRole(node) {
  if(node?.type!=='FunctionDeclaration'||!Array.isArray(node.body)||node.body.length<1)return null;
  const tail=node.body.at(-1);
  if(tail?.type!=='ReturnStatement'||tail.arguments.length!==1)return null;
  if(node.body.slice(0,-1).some(statement=>statement.type!=='LocalStatement'))return null;
  const value=tail.arguments[0];
  if(value?.type!=='BinaryExpression')return null;
  return ({'+':'addValues','-':'subtractValues','*':'multiplyValues','/':'divideValues','%':'remainderValues','^':'powerValues','..':'concatenateValues'})[value.operator]||null;
}
function infer(node) {
  if(node?.type==='FunctionDeclaration')return inferFunctionRole(node);
  if(node?.type==='MemberExpression'&&node.indexer==='.'&&['Players','LocalPlayer','Character','Humanoid','HumanoidRootPart'].includes(node.identifier.name)) return lower(node.identifier.name);
  if(node?.type==='TableConstructorExpression') {
    if(!node.fields.length)return null;
    const keys=node.fields.filter(field=>field.type==='TableKeyString').map(field=>field.key.name);
    return keys.some(key=>['text','flag','min','max','callback'].includes(key))?'options':'values';
  }
  if(node?.type!=='CallExpression') return null;
  const base=node.base,arg=plainString(node.arguments[0]);
  if(base?.type==='MemberExpression'&&base.indexer===':'&&base.identifier?.name==='HttpGet')return 'httpResponse';
  if(base?.type==='MemberExpression'&&base.indexer===':'&&arg&&['GetService','WaitForChild','FindFirstChild','FindFirstChildOfClass'].includes(base.identifier.name)) return lower(arg);
  if(base?.type==='MemberExpression'&&base.indexer==='.'&&base.base?.type==='Identifier'&&base.base.name==='Instance'&&base.base.isLocal===false&&base.identifier.name==='new'&&arg) return lower(arg);
  if(base?.type==='Identifier'&&base.name==='require'&&base.isLocal===false) return 'module';
  if(base?.type==='Identifier'&&base.name==='loadstring'&&base.isLocal===false) return 'compiledChunk';
  if(base?.type==='MemberExpression'&&base.identifier?.name==='CreateWindow') return 'window';
  return null;
}
export function rename(scopes,bindings,ast) {
  const edits=[],renamed=[],nextSuffix=new Map(),guiEvidence=analyzeGui(ast,bindings);
  for(const [name,symbol] of scopes.symbols) {
    if(!generated.test(name)||symbol.declarations.length!==1) continue;
    const binding=bindings.nodeSymbol.get(symbol.declarations[0].node);
    if(!binding||symbol.occurrences.some(n=>bindings.nodeSymbol.get(n)!==binding)) continue;
    const instanceEvidence=guiEvidence.roleHints.get(binding?.id),callbackEvidence=guiEvidence.callbackHints.get(binding?.id);
    let hint=instanceEvidence?.name||callbackEvidence?.name||(symbol.writes.length===1 ? infer(symbol.writes[0]) : null);
    const decl=symbol.declarations[0];
    if(!hint&&decl.parent.type==='FunctionDeclaration'&&decl.key==='parameters'&&symbol.writes.length===0&&symbol.uses.length===1) {
      const {parent,key}=symbol.uses[0], target=parent?.variables?.[0];
      if(parent?.type==='AssignmentStatement'&&key==='init'&&parent.variables.length===1&&parent.init.length===1&&target?.type==='MemberExpression'&&target.indexer==='.') hint=lower(target.identifier.name);
    }
    if(!hint||reserved.has(hint)||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(hint)) continue;
    let fresh=hint,n=nextSuffix.get(hint)??2; while(scopes.used.has(fresh)) fresh=hint+n++;
    nextSuffix.set(hint,n);
    scopes.used.add(fresh);
    const locations=[];
    for(const node of symbol.occurrences) { const [start,end]=node.range; edits.push({start,end,text:fresh}); locations.push({start,end,line:node.loc.start.line,column:node.loc.start.column}); }
    renamed.push({from:name,to:fresh,reason:instanceEvidence?.reason||callbackEvidence?.reason||'inferred from explicit source usage; not original-name recovery',locations});
  }
  // Recover individually bound, shadowed locals when each has exactly one
  // explicit initializer/write. Never conflate same-spelling bindings. Fresh
  // names are globally collision-free, and every reference is checked against
  // both the lexical binder and luaparse's local flag before making edits.
  const facts=new Map(), propertyWrites=new Map();
  const addWrite=(node,value)=>{const sym=bindings.nodeSymbol.get(node);if(!sym)return; if(!facts.has(sym.id))facts.set(sym.id,[]);facts.get(sym.id).push(value);};
  walk(ast,node=>{
    if(node.type==='LocalStatement'||node.type==='AssignmentStatement') {
      if(node.type==='AssignmentStatement') for(const target of node.variables) {
        if(target.type!=='MemberExpression'||target.indexer!=='.'||target.base.type!=='Identifier')continue;
        const binding=bindings.nodeSymbol.get(target.base);if(!binding)continue;
        if(!propertyWrites.has(binding.id))propertyWrites.set(binding.id,new Set());
        propertyWrites.get(binding.id).add(target.identifier.name);
      }
      node.variables.forEach((v,i)=>{
        if(v.type!=='Identifier'||(node.type==='LocalStatement'&&!node.init.length))return;
        addWrite(v,node.variables.length===node.init.length ? node.init[i] : null);
      });
    }
    if(node.type==='FunctionDeclaration'&&node.identifier?.type==='Identifier') addWrite(node.identifier,node);
  });
  for(const binding of bindings.symbols) {
    const name=binding.name, aggregate=scopes.symbols.get(name), values=facts.get(binding.id)??[];
    if(!generated.test(name)||!aggregate||aggregate.declarations.length<2||values.length!==1) continue;
    const instanceEvidence=guiEvidence.roleHints.get(binding.id),callbackEvidence=guiEvidence.callbackHints.get(binding.id);
    const hint=instanceEvidence?.name||callbackEvidence?.name||infer(values[0]);if(!hint||reserved.has(hint)||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(hint))continue;
    const nodes=[binding.node,...binding.references.map(r=>r.node)];
    if(nodes.some(n=>n?.type!=='Identifier'||n.isLocal!==true||bindings.nodeSymbol.get(n)!==binding))continue;
    let fresh=hint,n=nextSuffix.get(hint)??2;while(scopes.used.has(fresh))fresh=hint+n++;
    nextSuffix.set(hint,n);scopes.used.add(fresh);
    const locations=[];
    for(const node of nodes){const [start,end]=node.range;edits.push({start,end,text:fresh});locations.push({start,end,line:node.loc.start.line,column:node.loc.start.column});}
    renamed.push({from:name,to:fresh,symbolId:binding.id,reason:instanceEvidence?.reason||callbackEvidence?.reason||'inferred from explicit source usage in this lexical binding; not original-name recovery',locations});
  }
  // Label repeated role registers without splitting their lifetimes. The
  // window register can contain earlier values; options and callback registers
  // must have only explicit option-table or function writes respectively.
  const completed=new Set(edits.map(e=>`${e.start}:${e.end}`));
  for(const binding of bindings.symbols) {
    if(!generated.test(binding.name)||binding.kind!=='local'||binding.captured||!binding.references.some(reference=>reference.role==='read'))continue;
    const values=facts.get(binding.id)??[];
    if(values.length<2)continue;
    let hint=null,reason=null;
    if(infer(values.at(-1))==='window'&&values.filter(value=>infer(value)==='window').length===1) {
      hint='windowRegister';reason='reused register with a final explicit CreateWindow result; earlier values are retained';
    } else if(values.every(value=>infer(value)==='options')) {
      hint='optionsRegister';reason='register repeatedly assigned tables with explicit option keys';
    } else if(values.every(value=>value?.type==='FunctionDeclaration')) {
      hint='callbackRegister';reason='register repeatedly assigned explicit function declarations';
    }
    if(!hint)continue;
    const nodes=[binding.node,...binding.references.map(r=>r.node)];
    if(nodes.some(node=>node?.type!=='Identifier'||node.isLocal!==true||bindings.nodeSymbol.get(node)!==binding||completed.has(`${node.range[0]}:${node.range[1]}`)))continue;
    let fresh=hint,n=2;while(scopes.used.has(fresh))fresh=`${hint}${n++}`;
    scopes.used.add(fresh);const locations=[];
    for(const node of nodes){const [start,end]=node.range;edits.push({start,end,text:fresh});completed.add(`${start}:${end}`);locations.push({start,end,line:node.loc.start.line,column:node.loc.start.column});}
    renamed.push({from:binding.name,to:fresh,symbolId:binding.id,reason,locations});
  }
  // A common decompiler register holds a succession of property lookups:
  // r=game; r=r.Players; r=r.LocalPlayer; r=r.Character; ...
  // Give the *existing binding* one reading label only when all its writes
  // form a single adjacent chain. We do not inline or remove any operation,
  // nor infer an absent argument such as a WaitForChild name. The register
  // still contains all its intermediate values; labels describe its last role.
  const already=new Set(edits.map(e=>`${e.start}:${e.end}`));
  walk(ast,block=>{
    if(!Array.isArray(block.body))return;
    for(let i=0;i<block.body.length;i++) {
      const first=block.body[i];
      if(first.type!=='AssignmentStatement'||first.variables.length!==1||first.init.length!==1)continue;
      const variable=first.variables[0],root=first.init[0];
      const binding=bindings.nodeSymbol.get(variable);
      if(variable.type!=='Identifier'||!generated.test(variable.name)||!binding||binding.kind!=='local'||
         root.type!=='Identifier'||root.name!=='game'||root.isLocal!==false)continue;
      const writes=[variable]; let end=i, hint=null, unknownChild=false;
      for(let j=i+1;j<block.body.length;j++) {
        const statement=block.body[j];
        if(statement.type!=='AssignmentStatement'||statement.variables.length!==1||statement.init.length!==1)break;
        const target=statement.variables[0],value=statement.init[0];
        if(target.type!=='Identifier'||bindings.nodeSymbol.get(target)!==binding)break;
        if(value.type==='MemberExpression'&&value.indexer==='.'&&value.base.type==='Identifier'&&bindings.nodeSymbol.get(value.base)===binding) {
          hint={Players:'players',LocalPlayer:'localPlayer',Character:'character',Humanoid:'humanoid',HumanoidRootPart:'humanoidRootPart'}[value.identifier.name]??null;
          unknownChild=false;
        } else if(value.type==='CallExpression'&&value.base?.type==='MemberExpression'&&value.base.indexer===':'&&
          value.base.base.type==='Identifier'&&bindings.nodeSymbol.get(value.base.base)===binding&&
          ['WaitForChild','FindFirstChild','FindFirstChildOfClass'].includes(value.base.identifier.name)) {
          const explicit=plainString(value.arguments[0]);hint=explicit?lower(explicit):null;unknownChild=!explicit;
        } else break;
        writes.push(target);end=j;
      }
      if(writes.length<2||binding.references.filter(r=>r.role==='write').length!==writes.length||!binding.references.some(reference=>reference.role==='read'))continue;
      if(unknownChild) {
        // Only a specific explicit property write describes the unresolved
        // target; this does not determine what child name was requested.
        const fields=propertyWrites.get(binding.id)??new Set();
        if(fields.size===1)hint=lower([...fields][0])+'Target';
        else hint='child';
      }
      const nodes=[binding.node,...binding.references.map(r=>r.node)];
      if(!hint||reserved.has(hint)||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(hint)||
         nodes.some(n=>n?.type!=='Identifier'||n.isLocal!==true||bindings.nodeSymbol.get(n)!==binding||already.has(`${n.range[0]}:${n.range[1]}`)))continue;
      let fresh=hint,n=nextSuffix.get(hint)??2;while(scopes.used.has(fresh))fresh=hint+n++;
      nextSuffix.set(hint,n);scopes.used.add(fresh);const locations=[];
      for(const node of nodes){const [start,end]=node.range;edits.push({start,end,text:fresh});already.add(`${start}:${end}`);locations.push({start,end,line:node.loc.start.line,column:node.loc.start.column});}
      renamed.push({from:binding.name,to:fresh,symbolId:binding.id,reason:'label for final explicit role of a reused lookup register; intermediate values remain',locations});
      i=end;
    }
  });
  return {edits,renamed};
}
export function applyEdits(source,edits) {
  const parts=[];let last=0;
  for(const edit of [...edits].sort((a,b)=>a.start-b.start)) {
    if(edit.start<last||edit.end<edit.start||edit.end>source.length) throw new Error('overlapping edit');
    parts.push(source.slice(last,edit.start),edit.text);last=edit.end;
  }
  parts.push(source.slice(last));return parts.join('');
}
