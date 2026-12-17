'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {runEngine} = require('../src/runner');

test('Hercules complete source receives a separate-result Renamer stage and careful note', async () => {
  const source = 'local L0_1 = true\nreturn L0_1\n';
  const result = await runEngine('hercules', {name:'synthetic.lua',buffer:Buffer.from(source)}, {
    runTool: async (key, _input, output) => {
      assert.equal(key,'hercules');
      await fs.writeFile(output,source,{mode:0o600});
      return {outputPath:output,size:Buffer.byteLength(source),renameStage:{status:'applied',renamedNames:1,renamedOccurrences:2}};
    },
  });
  assert.equal(result.outputName,'synthetic.zigzag-hercules.lua');
  assert.equal(result.metadata.renameStage.status,'applied');
  assert.match(result.extraNote,/scope-aware Renamer/);
  assert.match(result.extraNote,/not recovered original names/);
  assert.match(result.buffer.toString(),/local L0_1/,'the adapter output is not altered by the ZigZag wrapper');
});

test('Hercules partial diagnostics stay labelled text and never claim a Renamer pass', async () => {
  const report = 'Hercules partial candidate diagnostics: opcode inventory only\n';
  const result = await runEngine('hercules', {name:'synthetic.luau',buffer:Buffer.from('return true\n')}, {
    runTool: async (key, _input, output) => {
      assert.equal(key,'hercules');
      const reportPath=output+'.partial.txt';
      await fs.writeFile(reportPath,report,{mode:0o600});
      return {outputPath:reportPath,size:Buffer.byteLength(report),partialAnalysis:true,partialKind:'candidate'};
    },
  });
  assert.equal(result.outputName,'synthetic.zigzag-hercules.txt');
  assert.equal(result.metadata.partialAnalysis,true);
  assert.equal(result.metadata.partialKind,'candidate');
  assert.equal(result.metadata.renameStage,null);
  assert.match(result.extraNote,/labelled partial analysis/);
  assert.match(result.extraNote,/Renamer was not applied/);
  assert.doesNotMatch(result.extraNote,/Renamer pass changed/);
  assert.equal(result.buffer.toString(),report);
});
