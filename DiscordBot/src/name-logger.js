'use strict';

// Runtime Luau Names Logger. The only execution path is the existing PSU Logger
// with bubblewrap required; this adapter reshapes its partial simulated trace.
const fs = require('node:fs/promises');
const path = require('node:path');
const {runPsuLogger} = require('./psu-logger');
const {scrubCredentials} = require('./credential-scrub');
const {rejectSensitiveOutput} = require('./sensitive-output');

function summarizeNames(events) {
  const found = new Map();
  for (const event of events) {
    if (event?.type !== 'name_call' || typeof event.name !== 'string') continue;
    const origin = event.path === 'dynamic' ? 'dynamic' : 'input';
    const line = /^\d+$/.test(String(event.value || '')) ? Number(event.value) : null;
    const key = `${origin}\0${line ?? '?'}\0${event.name}`;
    const item = found.get(key);
    if (item) item.executions++;
    else if (found.size < 5000) found.set(key, {name:event.name, origin, line, executions:1,
      confidence:'inferred label; runtime entry observed'});
  }
  return [...found.values()];
}

function summarizeCalls(events) {
  const found = new Map();
  for (const event of events) {
    if (!event || !['call','invoke','executor_call'].includes(event.type)) continue;
    const name = String(event.path || event.name || 'unknown').slice(0, 160);
    const key = `${event.type}\0${name}`;
    const current = found.get(key);
    if (current) current.count++;
    else if (found.size < 5000) found.set(key, {kind:event.type, name, count:1,
      example:String(event.args || '').slice(0, 500)});
  }
  return [...found.values()];
}

async function runNameLogger(input, output, options = {}, locations = {}) {
  if (path.resolve(input) === path.resolve(output)) throw Object.assign(new Error('Input and output must differ.'), {code:'NAME_LOGGER_FAILED'});
  const work = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'names-logger-'));
  try {
    const raw = path.join(work, 'trace.json');
    const result = await runPsuLogger(input, raw, {
      ...options,
      nameLogger:true,
      instrumentLoops:true,
      exploreEvents:false,
      timeoutMs:Math.min(options.timeoutMs || 45000, 45000),
    }, locations);
    const parsed = JSON.parse(await fs.readFile(raw, 'utf8'));
    if (parsed.kind !== 'psu-environment-observation' || parsed.partial !== true ||
        !Array.isArray(parsed.trace?.trace?.events)) throw Object.assign(new Error('Invalid logger trace.'), {code:'NAME_LOGGER_FAILED'});
    const events = parsed.trace.trace.events;
    const dynamicEvents = events.filter(event => event?.type === 'dynamic_capture');
    const report = {
      schemaVersion:1,
      kind:'arena-runtime-luau-names-observation',
      partial:true,
      runtime:'luau-web in bubblewrap sandbox; simulated Roblox surface',
      disclaimer:'Runtime function entries and calls observed only on executed paths. Names are inferred labels, not recovered original identifiers. Captured dynamic source is not proof of complete decryption or source recovery; remote loads are not fetched.',
      status:parsed.trace.diagnostics?.status || 'unknown',
      observationComplete:parsed.trace.observationComplete === true,
      diagnostics:parsed.trace.diagnostics || {},
      names:summarizeNames(events),
      calls:summarizeCalls(events),
      dynamicCaptures:dynamicEvents.slice(0, 256).map(event => ({
        name:event.name, size:event.shape || null, note:event.note || '', source:event.text || '',
      })),
      limits:{dynamicCapturesOmitted:Math.max(0,dynamicEvents.length-256),
        nameLoggerLimited:parsed.trace.diagnostics?.nameLoggerLimited === true,
        traceEventCount:events.length},
      trace:parsed.trace.trace,
    };
    let text = scrubCredentials(JSON.stringify(report, null, 2));
    rejectSensitiveOutput(text, process.env);
    const maxBytes = Math.min(options.maxOutputBytes || 8*1024*1024, 8*1024*1024);
    if (Buffer.byteLength(text) > maxBytes) throw Object.assign(new Error('Output limit.'), {code:'OUTPUT_LIMIT'});
    await fs.writeFile(output, text, {encoding:'utf8', mode:0o600, flag:'wx'});
    return {outputPath:output, size:Buffer.byteLength(text), provider:'local', logger:'runtime-names', syntax:'json',
      partialAnalysis:true, partialKind:'name-logger-observation', observationStatus:report.status,
      nameCount:report.names.length, callCount:report.calls.length, dynamicCaptureCount:dynamicEvents.length,
      runtimeEntries:report.diagnostics.nameLoggerEntries || 0, stats:result.stats};
  } catch (error) {
    if (['PSU_LOGGER_UNAVAILABLE','PSU_LOGGER_SYNTAX','ETIMEDOUT','OUTPUT_LIMIT','DUMPER_SENSITIVE_OUTPUT'].includes(error?.code)) throw error;
    throw Object.assign(new Error('Runtime Names Logger failed without a usable report.'), {code:'NAME_LOGGER_FAILED'});
  } finally {
    await fs.rm(work, {recursive:true, force:true}).catch(() => {});
  }
}

module.exports = {runNameLogger, summarizeNames, summarizeCalls};
