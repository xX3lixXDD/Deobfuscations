import {walk} from './ast.js';
const generated=/^(?:v\d+|r\d+|reg_\d+|tmp_\d+|temp_\d+|local_\d+|[LAB]\d+_\d+|var_\d+)$/i;
// Remove unreferenced generated locals from declarations when doing so cannot
// discard effects: uninitialized locals and declarations initialized only by
// primitive literals are inert. Never erase unknown markers, effectful or
// multi-result initializers, comments, parameters, writes or captures. Debug
// tools can still observe a removed local, so callers retain an audit record.
const primitiveLiteral=node=>['StringLiteral','NumericLiteral','BooleanLiteral','NilLiteral'].includes(node?.type);
export function pruneUnusedRegisters(ast,bindings,source,extraLocalStarts=new Set()) {
  const changes=[];
  walk(ast,(node,parent,key)=>{
    if(node.type!=='LocalStatement')return;
    const hasInitializers=node.init.length>0;
    if(hasInitializers&&(node.init.length!==node.variables.length||!node.init.every(primitiveLiteral)))return;
    const removable=node.variables.filter(variable=>{
      const binding=bindings.nodeSymbol.get(variable);
      return variable.isLocal===true&&binding?.kind==='local'&&!binding.captured&&binding.references.length===0&&
        (generated.test(variable.name)||extraLocalStarts.has(variable.range[0]));
    });
    if(hasInitializers&&removable.length!==node.variables.length)return;
    if(!removable.length)return;
    const removeStatement=removable.length===node.variables.length;
    if(removeStatement&&!Array.isArray(parent?.[key]))return;
    const [start,end]=node.range;
    if((ast.comments??[]).some(comment=>comment.range[0]<end&&comment.range[1]>start))return;
    const removed=new Set(removable);
    const kept=node.variables.filter(variable=>!removed.has(variable));
    let editEnd=end;
    if(removeStatement){let p=end;while(source[p]===' '||source[p]==='\t')p++;if(source[p]===';')editEnd=p+1;}
    const text=removeStatement?'':source.slice(start,node.variables[0].range[0])+kept.map(variable=>source.slice(...variable.range)).join(', ');
    changes.push({node,kept,parent,key,removeStatement,names:removable.map(variable=>variable.name),edit:{start,end:editEnd,text},location:{start,end,line:node.loc.start.line,column:node.loc.start.column}});
  });
  for(const change of [...changes].reverse()) {
    if(change.removeStatement){const body=change.parent[change.key];const index=body.indexOf(change.node);if(index<0)throw new Error('INVALID_AST');body.splice(index,1);}
    else change.node.variables=change.kept;
  }
  return changes;
}
