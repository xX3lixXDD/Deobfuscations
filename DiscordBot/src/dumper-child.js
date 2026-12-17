'use strict';
// Isolate the legacy Lua/WASM logger (and its runtime-load recovery) from the
// bot process. The parent enforces the deadline and terminates this process.
const PROGRESS_STAGES = new Set([
  'Starting sandbox',
  'Hooking environment',
  'Executing script',
  'Capturing dumped output',
]);

process.once('message', async data => {
  if (!data || typeof data.source !== 'string' || !data.options) return process.exit(2);
  try {
    const { dumpEnvironmentInProcess } = require('./dumper');
    const options = {
      ...data.options,
      onStage: stage => {
        if (!PROGRESS_STAGES.has(stage) || !process.connected) return;
        try { process.send({ progress: true, stage }); } catch { /* the parent may be shutting down */ }
      },
    };
    const result = await dumpEnvironmentInProcess(data.source, options);
    const encoded = JSON.stringify({ok: true, result});
    if (Buffer.byteLength(encoded) > 10 * 1024 * 1024) {
      process.send({ok: false, code: 'OUTPUT_LIMIT', message: 'Dumper output exceeded its limit.'}, () => process.exit(0));
    } else {
      process.send({ok: true, result}, () => process.exit(0));
    }
  } catch (error) {
    const code = /^[A-Z_]{2,40}$/.test(error.code || '') ? error.code : 'DUMPER_LUAU_FAILED';
    const message = String(error.message || 'Dumper failed.').slice(0, 600);
    if (process.connected) process.send({ok: false, code, message}, () => process.exit(0));
    else process.exit(1);
  }
});
process.on('disconnect', () => process.exit(1));
