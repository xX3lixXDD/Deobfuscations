export function assess(renamed,unresolvedCount) {
  const transformations=renamed.map(({from,to,locations,reason})=>({
    kind:'rename-local',originalNode:{type:'Identifier',name:from},transformedNode:{type:'Identifier',name:to},locations,
    reason:reason||'Descriptive label derived from explicit source usage, not the original name.',
    evidence:'One lexical binding and supported explicit source-role hints; the chosen identifier does not collide with existing spellings.',
    confidence:'UNVERIFIED',potentialRisks:['Debug/local-name introspection can observe renaming.','Source parsing and binding analysis are not a semantic equivalence proof.']
  }));
  return {confidence:unresolvedCount?'PARTIAL':'UNVERIFIED',transformations};
}
