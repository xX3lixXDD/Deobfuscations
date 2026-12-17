'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {MessageFlags} = require('discord.js');
const {buildHelpActionCard} = require('../src/ui');

function nodes(payload) {
  const found=[];
  const walk=node=>{found.push(node);for(const child of node.components||[])walk(child);};
  for(const component of payload.components||[])walk(component);
  return found;
}
function text(payload) { return nodes(payload).filter(node=>node.type===10).map(node=>node.content).join('\n'); }

test('help sections give command-specific guidance and keep section buttons on the same Components V2 card', () => {
  for(const [action,title] of [['start','Start'],['deobfuscation','Deobfuscation'],['dump','Dump'],['tools','Tools']]) {
    const payload=buildHelpActionCard(action,'.');
    assert.ok(payload.flags & MessageFlags.IsComponentsV2);
    assert.equal(payload.flags & MessageFlags.Ephemeral,0);
    assert.match(text(payload),new RegExp(`^## ${title}$`,'m'));
    const row=nodes(payload).find(node=>node.type===1);
    assert.deepEqual(row.components.map(button=>button.label),['Start','Deobfuscation','Dump','Tools']);
    assert.equal(row.components.length,4);
    assert.doesNotMatch(text(payload),/Sponsored by|discord\.gg\/r6siege|Cheapest.*cheats/i);
  }
  const deobfuscation=text(buildHelpActionCard('deobfuscation','.'));
  assert.match(deobfuscation,/Hercules V2 · Primary/);
  assert.match(deobfuscation,/Name Logger/);
  assert.match(deobfuscation,/IronBrew 2/);
  const tools=text(buildHelpActionCard('tools','.'));
  assert.match(tools,/scope-aware semantic Renamer/i);
  for(const command of ['.detect','.rename','.get <url>','.engines']) assert.ok(tools.includes(command));
  const dump=text(buildHelpActionCard('dump','.'));
  assert.match(dump,/Static wrapper-constant inventory/);
  assert.match(dump,/wYnFuscate/);
});
