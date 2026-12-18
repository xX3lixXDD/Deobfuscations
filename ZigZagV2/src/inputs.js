'use strict';

const path = require('node:path');
const config = require('./config');
const { sourceFromText, urlsIn } = require(path.join(config.discordBotSrc, 'input-source'));
const { downloadFromUrl, fetchRobloxUrl, validateFilename } = require(path.join(config.discordBotSrc, 'download'));

function isObscuraScriptEndpoint(value){
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&url.hostname.toLowerCase()==='api.obscuravm.com'&&/^\/scripts\/\d{6,25}\/?$/.test(url.pathname);
  }catch{return false;}
}

class InputError extends Error {
  constructor(message, code = 'INPUT_INVALID') {
    super(message);
    this.name = 'InputError';
    this.code = code;
  }
}

function attachmentsOf(message) {
  const attachments = message?.attachments;
  if (Array.isArray(attachments)) return attachments;
  if (typeof attachments?.values === 'function') return [...attachments.values()];
  return [];
}

function validateTextBuffer(value, maxBytes) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || '');
  if (!buffer.length) throw new InputError('The source file is empty.');
  if (buffer.length > maxBytes) throw new InputError('The source exceeds the configured size limit.', 'INPUT_LIMIT');
  if (buffer.includes(0)) throw new InputError('The file contains binary data; only UTF-8 Lua/Luau text is accepted.');
  try { new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw new InputError('The file is not valid UTF-8 text.'); }
  return buffer;
}

function downloadError(error) {
  const messages = {
    GET_UNSAFE_URL: 'Only public HTTPS URLs are allowed. Local, private, and credential-bearing URLs are rejected.',
    GET_REDIRECTS: 'The URL redirected too many times.',
    GET_TIMEOUT: 'The URL request timed out.',
    GET_TOO_LARGE: 'The remote file exceeds the configured size limit.',
    GET_EMPTY: 'The remote file is empty.',
    GET_NOT_TEXT: 'The URL did not return a Lua/Luau text file.',
    GET_HTML: 'The URL returned a web page, not a Lua/Luau file.',
    GET_ENCODING: 'The remote response uses an unsupported encoding.',
    GET_DNS: 'The URL host could not be resolved.',
    GET_NETWORK: 'The URL host could not be reached.',
    GET_FAILED: 'The remote file could not be downloaded.',
    ETIMEDOUT: 'The URL request timed out.'
  };
  return messages[error?.code] || 'The URL could not be fetched. Check that it is a public HTTPS link to a .lua, .luau, or .txt file.';
}

async function fetchText(url, maxBytes, options = {}) {
  const specialObscura=isObscuraScriptEndpoint(url);
  let result;
  try {
    if(specialObscura){
      const fetchScriptHost=options.fetchScriptHost||require(path.join(config.discordBotSrc,'script-host')).fetchScriptHost;
      try{
        result=await fetchScriptHost(url,maxBytes,{headers:options.scriptHostHeaders,robloxId:options.scriptHostRobloxId});
      }catch(error){
        // Match Arena Bot's request ladder first. When it sees only the known
        // blocker banner, preserve Arena's raw-response behavior as a fallback.
        if(!['GET_DECOY','GET_NO_SCRIPT','GET_BLOCKED','GET_REFUSED'].includes(error?.code))throw error;
        const fetchRaw=options.fetchRobloxUrl||fetchRobloxUrl;
        result=await fetchRaw(url,maxBytes,{timeoutMs:options.timeoutMs||30000});
      }

    }else{
      const fetcher=options.downloadFromUrl||downloadFromUrl;
      result=await fetcher(url,maxBytes,{timeoutMs:options.timeoutMs||30000});
    }
  } catch (error) {
    throw new InputError(downloadError(error), error?.code || 'FETCH_FAILED');
  }
  const buffer = validateTextBuffer(result?.buffer, maxBytes);
  let name;
  const endpointName=specialObscura
    ? `obscura-${new URL(url).pathname.match(/\d{6,25}/)?.[0]||'response'}.lua`
    : 'fetched.lua';
  try { name = validateFilename(result?.name || endpointName); }
  catch { name = endpointName; }
  return { buffer, name, source: 'url', sourceUrl: String(url), ...(Number.isInteger(result?.status)?{status:result.status}:{}) };
}

async function obtainSource(message, rawText, maxBytes = config.maxInputBytes, options = {}) {
  let attachments = attachmentsOf(message);
  let text = String(rawText || '').trim();

  if (!attachments.length && !text) {
    const snapshots = typeof message?.messageSnapshots?.values === 'function'
      ? [...message.messageSnapshots.values()] : [];
    if (snapshots.length === 1) {
      attachments = attachmentsOf(snapshots[0]);
      text = String(snapshots[0]?.content || '').trim();
    }
  }

  if (!attachments.length && !text && message?.reference?.messageId) {
    if (typeof message.fetchReference !== 'function') throw new InputError('The referenced message could not be read.');
    let referenced;
    try { referenced = await message.fetchReference(); }
    catch { throw new InputError('The referenced message could not be read.'); }
    attachments = attachmentsOf(referenced);
    text = String(referenced?.content || '').trim();
  }

  if (attachments.length > 1) throw new InputError('Attach one file per request.');
  if (attachments.length === 1) {
    if (text) throw new InputError('Use one attachment, one URL, or pasted Lua code—not more than one source.');
    const attachment = attachments[0];
    let name;
    try { name = validateFilename(attachment?.name || 'input.lua'); }
    catch { throw new InputError('Supported upload types are .lua, .luau, and .txt.'); }
    if (Number(attachment?.size) > maxBytes) throw new InputError('The uploaded file exceeds the configured size limit.', 'INPUT_LIMIT');
    if (!attachment?.url) throw new InputError('The uploaded file URL is unavailable.');
    const fetched = await fetchText(attachment.url, maxBytes, options);
    return { ...fetched, name, source: 'attachment' };
  }

  if (!text) throw new InputError('Attach a .lua/.luau/.txt file, paste Lua code, or provide one HTTPS URL.');
  const source = sourceFromText(text);
  if (!source) throw new InputError('No Lua/Luau code or HTTPS URL was found.');
  if (source.kind === 'url-many') throw new InputError(`Provide one HTTPS URL per request; found ${source.count}.`);
  if (source.kind === 'url') return fetchText(source.url, maxBytes, options);
  if (source.kind !== 'code') throw new InputError('The source could not be read.');

  const buffer = validateTextBuffer(Buffer.from(source.code, 'utf8'), maxBytes);
  return { buffer, name: 'pasted-source.lua', source: 'pasted' };
}

async function obtainFetch(message, rawText, maxBytes = config.maxInputBytes, options = {}) {
  if (attachmentsOf(message).length) throw new InputError('Use `.get <HTTPS URL>` or `.fetch <HTTPS URL>` without an attachment.');
  const text = String(rawText || '').trim();
  const urls = urlsIn(text);
  if (urls.length !== 1) throw new InputError('Provide exactly one public HTTPS URL: `.get <url>` or `.fetch <url>`.');
  return fetchText(urls[0], maxBytes, options);
}

module.exports = { InputError, attachmentsOf, downloadError, fetchText, obtainFetch, obtainSource, validateTextBuffer };
