import {walk} from './ast.js';

const IDENTIFIER=/^[A-Za-z_][A-Za-z0-9_]*$/;
const CLASS_ROLES={
  TextLabel:'label',ImageLabel:'imageLabel',TextButton:'button',ImageButton:'imageButton',
  TextBox:'textBox',ScreenGui:'screenGui',ScrollingFrame:'scrollingFrame',Frame:'frame',
};
const CLASS_SUFFIX={TextLabel:'Label',ImageLabel:'Label',TextButton:'Button',ImageButton:'Button',
  TextBox:'Box',ScreenGui:'Gui',ScrollingFrame:'Frame'};
const simpleString=node=>node?.type==='StringLiteral'&&typeof node.raw==='string'
  ? /^(["'])([A-Za-z][A-Za-z0-9_]*)\1$/.exec(node.raw)?.[2]??null : null;
function propertyName(node) {
  if(node?.type==='MemberExpression'&&node.indexer==='.')return node.identifier?.name??null;
  if(node?.type==='IndexExpression')return simpleString(node.index);
  return null;
}
function instanceClass(node) {
  const base=node?.type==='CallExpression'&&node.base;
  if(base?.type!=='MemberExpression'||base.indexer!=='.'||base.identifier?.name!=='new'||
     base.base?.type!=='Identifier'||base.base.name!=='Instance'||base.base.isLocal!==false)return null;
  return simpleString(node.arguments?.[0]);
}
function toRoleName(name,className) {
  if(!name||!IDENTIFIER.test(name))return null;
  let value=name.replace(/Btn$/,'Button');
  const suffix=CLASS_SUFFIX[className];
  if(suffix&&!value.toLowerCase().endsWith(suffix.toLowerCase()))value+=suffix;
  return value[0].toLowerCase()+value.slice(1);
}
function functionExpression(node) {return node?.type==='FunctionDeclaration';}
function capturedIn(fn,bindings) {
  const captured=new Set();
  walk(fn,node=>{
    if(node.type!=='Identifier')return;
    const symbol=bindings.nodeSymbol.get(node);
    if(symbol?.captured)captured.add(symbol.id);
  });
  return captured.size;
}

// Build explicit, binding-aware Roblox instance, hierarchy, and event facts.
// This module never evaluates code or edits the AST. Ambiguous facts are
// reported as rejected candidates rather than guessed into source names.
export function analyzeGui(ast,bindings) {
  const states=new Map(),definitions=new Map(),definitionCounts=new Map(),rejected=[],eventConnections=[];
  const stateFor=symbol=>{
    if(!symbol)return null;
    if(!states.has(symbol.id))states.set(symbol.id,{symbolId:symbol.id,classDefinitions:[],definitions:[],nameWrites:[],parentWrites:[]});
    return states.get(symbol.id);
  };
  const recordDefinition=(identifier,value,kind)=>{
    const symbol=identifier?.type==='Identifier'?bindings.nodeSymbol.get(identifier):null;
    if(!symbol)return;
    definitionCounts.set(symbol.id,(definitionCounts.get(symbol.id)??0)+1);
    const item={value,kind,location:{line:identifier.loc?.start?.line??0,column:identifier.loc?.start?.column??0}};
    if(functionExpression(value)) {
      if(!definitions.has(symbol.id))definitions.set(symbol.id,[]);
      definitions.get(symbol.id).push(item);
    }
    const className=instanceClass(value);
    let state=states.get(symbol.id);
    if(!state&&className)state=stateFor(symbol);
    if(state)state.definitions.push(item);
    if(className&&state) {
      state.classDefinitions.push({className,value,kind});
      const constructorParent=value.arguments?.[1];
      if(constructorParent)state.parentWrites.push(constructorParent);
    }
  };
  walk(ast,node=>{
    if(node.type==='LocalStatement'){
      for(let i=0;i<node.variables.length;i++)if(node.init[i])recordDefinition(node.variables[i],node.init[i],'initializer');
    } else if(node.type==='FunctionDeclaration'&&node.isLocal&&node.identifier?.type==='Identifier') {
      recordDefinition(node.identifier,node,'local-function');
    } else if(node.type==='AssignmentStatement') {
      for(let i=0;i<node.variables.length;i++) {
        const target=node.variables[i],value=node.init.length===node.variables.length?node.init[i]:null;
        if(target?.type==='Identifier'&&target.isLocal===true)recordDefinition(target,value,'assignment');
        const key=propertyName(target),base=target?.base;
        if(!['Name','Parent'].includes(key)||base?.type!=='Identifier')continue;
        const symbol=bindings.nodeSymbol.get(base),state=symbol&&states.get(symbol.id);
        if(!state)continue;
        if(key==='Name')state.nameWrites.push(value);
        else state.parentWrites.push(value);
      }
    }
  });

  const instances=[],roleHints=new Map(),symbolToInstance=new Map();
  for(const [id,state] of states) {
    if(!state.classDefinitions.length)continue;
    const symbol=bindings.symbols[id];
    const classes=new Set(state.classDefinitions.map(item=>item.className));
    const definitionCount=definitionCounts.get(id)??state.definitions.length;
    const exactlyOneDefinition=definitionCount===1&&state.classDefinitions.length===1&&classes.size===1;
    const className=classes.size===1?[...classes][0]:null;
    const names=state.nameWrites.map(simpleString);
    const uniqueName=state.nameWrites.length===1&&names[0]!==null;
    const fallback=className?(CLASS_ROLES[className]||className[0]?.toLowerCase()+className.slice(1)):null;
    const roleName=exactlyOneDefinition&&className?(uniqueName?toRoleName(names[0],className):fallback):null;
    if(!exactlyOneDefinition)rejected.push({kind:'instance-role',symbolId:id,name:symbol?.name??null,
      reason:'Instance constructor value is not the sole explicit definition of this binding.'});
    else if(state.nameWrites.length>1||state.nameWrites.length===1&&!uniqueName)rejected.push({kind:'instance-name',symbolId:id,name:symbol?.name??null,
      reason:'Name property is assigned more than once or is not one plain identifier-like string literal; using class evidence only.'});
    const record={symbolId:id,sourceName:symbol?.name??null,className,
      explicitName:uniqueName?names[0]:null,roleName:roleName&&IDENTIFIER.test(roleName)?roleName:null,
      constructorCount:state.classDefinitions.length,definitionCount,
      parentSymbolId:null,parentName:null,parentClass:null,hierarchyDepth:null,
      captured:Boolean(symbol?.captured)};
    instances.push(record);symbolToInstance.set(id,record);
    if(record.roleName)roleHints.set(id,{name:record.roleName,
      reason:uniqueName?'derived from one Instance.new ClassName and one unique literal Name assignment; descriptive only, not original-name recovery':'derived from one explicit Instance.new ClassName; no unique Name literal was available; descriptive only, not original-name recovery'});
  }

  for(const record of instances) {
    const state=states.get(record.symbolId);
    const parentSymbols=state.parentWrites.map(parent=>parent?.type==='Identifier'?bindings.nodeSymbol.get(parent):null);
    const parentIds=new Set(parentSymbols.filter(Boolean).map(symbol=>symbol.id));
    if(!state.parentWrites.length)continue;
    if(parentIds.size!==1||parentSymbols.some(symbol=>!symbol)) {
      rejected.push({kind:'gui-parent',symbolId:record.symbolId,name:record.sourceName,
        reason:'Parent targets are dynamic, external, or conflicting; no hierarchy edge is inferred.'});
      continue;
    }
    const parentSymbol=parentSymbols[0],parentInstance=symbolToInstance.get(parentSymbol.id);
    if(!parentInstance) {
      rejected.push({kind:'gui-parent',symbolId:record.symbolId,name:record.sourceName,
        reason:'Parent identifier is not a locally reconstructed Instance; hierarchy depth is left unknown.'});
      continue;
    }
    record.parentSymbolId=parentSymbol.id;record.parentName=parentInstance.explicitName;
    record.parentClass=parentInstance.className;
  }
  for(const record of instances) {
    let depth=0,current=record,seen=new Set([record.symbolId]);
    while(current.parentSymbolId!==null&&!seen.has(current.parentSymbolId)) {
      seen.add(current.parentSymbolId);depth++;
      current=symbolToInstance.get(current.parentSymbolId);
      if(!current)break;
    }
    record.hierarchyDepth=depth;
    if(current?.parentSymbolId!==null&&current&&seen.has(current.parentSymbolId))rejected.push({kind:'gui-parent',symbolId:record.symbolId,
      name:record.sourceName,reason:'Parent links contain a cycle; no hierarchy depth is inferred.'});
  }

  const callbackUses=new Map();
  walk(ast,node=>{
    if(node.type!=='CallExpression'||node.base?.type!=='MemberExpression'||node.base.indexer!==':'||node.base.identifier?.name!=='Connect')return;
    const signal=node.base.base,event=propertyName(signal),receiver=signal?.base;
    const receiverSymbol=receiver?.type==='Identifier'?bindings.nodeSymbol.get(receiver):null;
    const callback=node.arguments?.[0]??null;
    let callbackKind='unknown',callbackSymbol=null,capturedVariables=0;
    if(functionExpression(callback)) {callbackKind='inline';capturedVariables=capturedIn(callback,bindings);}
    else if(callback?.type==='Identifier') {
      callbackKind='identifier';callbackSymbol=bindings.nodeSymbol.get(callback)??null;
      if(callbackSymbol) {
        const defs=definitions.get(callbackSymbol.id)??[];
        if(defs.length===1&&functionExpression(defs[0].value))capturedVariables=capturedIn(defs[0].value,bindings);
        if(!callbackUses.has(callbackSymbol.id))callbackUses.set(callbackSymbol.id,[]);
        callbackUses.get(callbackSymbol.id).push({event,callback,call:node});
      }
    }
    const connection={event:event&&IDENTIFIER.test(event)?event:null,receiverSymbolId:receiverSymbol?.id??null,
      receiverName:receiverSymbol?.name??null,callbackKind,callbackSymbolId:callbackSymbol?.id??null,
      callbackName:callbackSymbol?.name??null,capturedVariables,argumentCount:node.arguments?.length??0,
      location:{line:node.loc?.start?.line??0,column:node.loc?.start?.column??0}};
    eventConnections.push(connection);
    if(!connection.event)rejected.push({kind:'event-connection',symbolId:callbackSymbol?.id??null,
      name:callbackSymbol?.name??null,reason:'Connect receiver has no explicit identifier-like event name.'});
    if(!callback)rejected.push({kind:'event-callback',symbolId:null,name:null,reason:'Connect has no explicit callback argument.'});
  });

  const callbackHints=new Map();
  for(const [id,uses] of callbackUses) {
    const symbol=bindings.symbols[id],defs=definitions.get(id)??[];
    const eventNames=new Set(uses.map(use=>use.event).filter(name=>name&&IDENTIFIER.test(name)));
    const valid=uses.length===1&&eventNames.size===1&&defs.length===1&&(definitionCounts.get(id)??0)===1&&functionExpression(defs[0].value)&&
      symbol&&!symbol.captured&&symbol.references.filter(ref=>ref.role==='read').length===1&&
      symbol.references.every(ref=>ref.role!=='write');
    if(!valid) {
      rejected.push({kind:'event-callback-role',symbolId:id,name:symbol?.name??null,
        reason:'Callback binding is reused, reassigned, captured, multiply-read, or not initialized once with a function expression.'});
      continue;
    }
    const event=[...eventNames][0],name=`on${event[0].toUpperCase()}${event.slice(1)}`;
    if(!IDENTIFIER.test(name))continue;
    callbackHints.set(id,{name,reason:`derived from the sole explicit ${event} Connect use and a single function initializer`});
    for(const connection of eventConnections)if(connection.callbackSymbolId===id)connection.callbackRole=name;
  }

  const recognizedCallbacks=eventConnections.filter(item=>item.callbackKind==='inline'||item.callbackKind==='identifier').length;
  const reconstructionFailures=instances.filter(item=>!item.roleName).length+
    eventConnections.filter(item=>!item.event||item.callbackKind==='unknown').length;
  const summary={instanceCandidates:instances.length,namedInstances:instances.filter(item=>item.explicitName).length,
    hierarchyLinks:instances.filter(item=>item.parentSymbolId!==null).length,
    eventConnections:eventConnections.length,recognizedCallbacks,rejectedCandidates:rejected.length,
    reconstructionFailures};
  const maxRecords=1000;
  return {instances:instances.slice(0,maxRecords),eventConnections:eventConnections.slice(0,maxRecords),
    roleHints,callbackHints,rejected:rejected.slice(0,maxRecords),summary,
    recordsTruncated:instances.length>maxRecords||eventConnections.length>maxRecords||rejected.length>maxRecords};
}
