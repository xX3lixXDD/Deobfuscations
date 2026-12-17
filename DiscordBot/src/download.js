'use strict';

const dns = require('node:dns').promises;
const https = require('node:https');
const net = require('node:net');
const zlib = require('node:zlib');
const path = require('node:path');

const ALLOWED_EXTENSIONS = new Set(['.txt', '.lua', '.luau']);
const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT_MS = 30000;
const TRANSPORT_RETRY_DELAY_MS = 250;
const MAX_ADDRESS_ATTEMPTS = 4;
const ADDRESS_ATTEMPT_TIMEOUT_MS = 8000;
const downloadTimeout = () => Object.assign(new Error('The download timed out. Try attaching the file or pasting its contents, then retry.'), {code: 'GET_TIMEOUT'});

// Transport failures, split by what the user can do about them: a name that will
// not resolve, a host that will not answer, and a request that outlived its
// budget are three different sentences. Before this the raw Node code
// (`ENOTFOUND`) escaped `downloadFromUrl`, matched nothing in `userError`, and
// reached the user as "An internal error occurred. Ref: …: code: ENOTFOUND" —
// which reads like a bug in the bot rather than a network failure.
const DNS_FAILURE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'ENODATA']);
const TIMEOUT_FAILURE_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const NETWORK_FAILURE_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN',
  'EADDRNOTAVAIL', 'EPROTO', 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR',
]);

/** A transport error with a code the handler can speak about. */
function transportFailure(error, stage) {
  const cause = String(error?.code || error?.name || 'unknown').slice(0, 40);
  const code = TIMEOUT_FAILURE_CODES.has(cause) ? 'GET_TIMEOUT'
    : DNS_FAILURE_CODES.has(cause) ? 'GET_DNS' : 'GET_NETWORK';
  return Object.assign(new Error(`${stage} failed`), { code, cause, transport: true });
}

/** Only resolution and connect failures are repeated: they clear on their own. */
function isRetriableTransport(error) {
  const code = String(error?.code || '');
  const cause = String(error?.cause || error?.code || '');
  if (TIMEOUT_FAILURE_CODES.has(code)) return false;
  return code === 'GET_DNS' || code === 'GET_NETWORK'
    || DNS_FAILURE_CODES.has(cause) || NETWORK_FAILURE_CODES.has(cause);
}

function ipv4IsPublic(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2) || (b === 88 && c === 99))) return false;
  if (a === 198 && ((b === 18 || b === 19) || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function expandIpv6(address) {
  let input = address.toLowerCase().split('%')[0];
  if (input.includes('.')) {
    const lastColon = input.lastIndexOf(':');
    const ipv4 = input.slice(lastColon + 1);
    if (net.isIP(ipv4) !== 4) return null;
    const [a, b, c, d] = ipv4.split('.').map(Number);
    input = `${input.slice(0, lastColon)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = input.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (fill < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array(fill).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function isPublicIp(address) {
  const family = net.isIP(address);
  if (family === 4) return ipv4IsPublic(address);
  if (family !== 6 || address.includes('%')) return false;
  const groups = expandIpv6(address);
  if (!groups) return false;
  if (groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0)) {
    const mapped = `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
    return ipv4IsPublic(mapped);
  }
  // Public unicast allocation is 2000::/3. Deny special-use ranges inside it too.
  if (groups[0] < 0x2000 || groups[0] > 0x3fff) return false;
  if (groups[0] === 0x2001 && groups[1] <= 0x01ff) return false;
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return false; // documentation prefix
  if (groups[0] === 0x2002) return false; // 6to4 transition prefix
  return true;
}

function parseSafeUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid URL.'); }
  if (url.protocol !== 'https:') throw new Error('Only HTTPS URLs are allowed.');
  if (url.username || url.password) throw new Error('URLs with credentials are not allowed.');
  if (url.port && url.port !== '443') throw new Error('Only the standard HTTPS port is allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host) && !isPublicIp(host)) throw new Error('Private or local IP addresses are not allowed.');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or internal hosts are not allowed.');
  }
  return url;
}

async function resolvePublicAddresses(url) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw new Error('Private or local IP addresses are not allowed.');
    return [{ address: host, family: net.isIP(host) }];
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((record) => !isPublicIp(record.address))) {
    throw new Error('The URL resolves to a non-public or local address.');
  }
  return records;
}

function requestOnce(url, records, maxBytes, options = {}) {
  return new Promise((resolve, reject) => {
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    let req;
    let totalTimer;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimer);
      if (error) reject(error);
      else resolve(value);
    };
    const lookup = (lookupHost, options, callback) => {
      if (lookupHost.toLowerCase() !== hostname) return callback(new Error('DNS lookup mismatch'));
      if (options?.all) return callback(null, records);
      return callback(null, records[0].address, records[0].family);
    };
    req = https.request(url, {
      method: 'GET',
      // A caller that makes several requests for one action (the Obscura
      // handshake) passes one agent so they share a connection: a gate that
      // binds a nonce to the client it was issued to reads a second socket as a
      // different client. Everything else keeps a fresh connection per request.
      agent: options.agent || false,
      ...(options.tls || {}),
      lookup,
      servername: net.isIP(hostname) ? undefined : hostname,
      headers: options.headers
        ? options.headers
        : options.roblox
          ? { 'user-agent': 'Roblox/WinInet', accept: '*/*', 'accept-encoding': 'identity' }
          : { 'user-agent': 'DeobfuscationsDiscordBot/1.0', accept: 'text/plain, application/octet-stream, */*;q=0.1' },
    }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = res.headers.location;
        // Stream shapes differ between Node versions and test doubles, so abort
        // defensively: a redirected or rejected response must never keep the
        // socket open, and a missing destroy() must not throw.
        if (typeof res.destroy === 'function') res.destroy();
        else if (typeof res.resume === 'function') res.resume();
        if (!location) return finish(new Error('The URL returned an invalid redirect.'));
        return finish(null, { redirect: location });
      }
      if (!options.roblox && (status < 200 || status >= 300)) {
        if (typeof res.destroy === 'function') res.destroy();
        else if (typeof res.resume === 'function') res.resume();
        return finish(new Error(`Failed to download URL (HTTP ${status}).`));
      }
      const contentType = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!options.roblox && contentType && !(contentType.startsWith('text/') && contentType !== 'text/html' || ['application/octet-stream', 'application/x-lua', 'application/lua'].includes(contentType))) {
        if (typeof res.destroy === 'function') res.destroy();
        else if (typeof res.resume === 'function') res.resume();
        return finish(new Error('The URL did not return supported text. Send a direct raw URL.'));
      }
      const declared = Number(res.headers['content-length'] || 0);
      if (declared > maxBytes) {
        if (typeof res.destroy === 'function') res.destroy();
        else if (typeof res.resume === 'function') res.resume();
        return finish(Object.assign(new Error('The file exceeds the size limit.'), { code: 'GET_TOO_LARGE' }));
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy(Object.assign(new Error('The file exceeds the size limit.'), { code: 'GET_TOO_LARGE' }));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => finish(null, { buffer: Buffer.concat(chunks), headers: res.headers, status }));
      res.on('error', (error) => finish(error));
      res.on('aborted', () => finish(new Error('response aborted')));
    });
    const timeoutError = downloadTimeout;
    const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;
    req.setTimeout(timeoutMs, () => req.destroy(timeoutError()));
    totalTimer = setTimeout(() => req.destroy(timeoutError()), timeoutMs);
    req.on('error', (error) => finish(error));
    req.end();
  });
}

function filenameFromHeadersOrUrl(url, headers) {
  const disposition = String(headers['content-disposition'] || '');
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition);
  let name;
  try {
    name = star ? decodeURIComponent(star[1].trim()) : plain ? plain[1].trim() : path.basename(decodeURIComponent(url.pathname));
  } catch {
    name = path.basename(url.pathname);
  }
  if (!name || name === '/' || name === '.') name = 'input.lua';
  name = path.basename(name).replace(/[\u0000-\u001f]/g, '').slice(0, 120) || 'input.lua';
  if (!path.extname(name)) name += '.lua';
  return name;
}

function validateFilename(name, options = {}) {
  const safe = path.basename(String(name || 'input.lua')).replace(/[\u0000-\u001f]/g, '').slice(0, 120) || 'input.lua';
  if (!ALLOWED_EXTENSIONS.has(path.extname(safe).toLowerCase()) && !(options.allowBytecode && path.extname(safe).toLowerCase() === '.luac') && !(options.allowLuauBytecode && ['.bin', '.luauc'].includes(path.extname(safe).toLowerCase()))) {
    throw new Error(options.allowLuauBytecode ? 'Supported extensions: .txt, .lua, .luau, .luac, .luauc, and .bin.' : options.allowBytecode ? 'Supported extensions: .txt, .lua, .luau, and .luac.' : 'Supported extensions: .txt, .lua, and .luau.');
  }
  return safe;
}

// Resolve, then request, under the caller's single deadline. A name that did not
// resolve and a connection that was reset are each retried once: on a container
// host those clear by themselves, and the user should not have to press the
// button twice for a network hiccup.
async function requestWithRetry(url, deadline, maxBytes, options) {
  let addresses;
  for (let attempt = 0; ; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw downloadTimeout();
    let timer;
    try {
      addresses = await Promise.race([resolvePublicAddresses(url), new Promise((_, reject) => {
        timer = setTimeout(() => reject(downloadTimeout()), remaining);
      })]);
      break;
    } catch (error) {
      // Policy rejection and deadline errors are not retriable DNS failures.
      if (error?.code === 'GET_TIMEOUT' || !error?.code) throw error;
      const canRetry = attempt === 0 && isRetriableTransport(error)
        && deadline - Date.now() > TRANSPORT_RETRY_DELAY_MS + 500;
      if (!canRetry) throw transportFailure(error, 'The host name could not be resolved');
      await new Promise(resolve => setTimeout(resolve, TRANSPORT_RETRY_DELAY_MS));
    } finally { clearTimeout(timer); }
  }
  // Try only addresses validated in the same DNS lookup. A host may advertise
  // IPv6 that the deployment cannot actually route; don't spend the full
  // download budget on that one address. Redirects repeat all validation.
  const otherFamily = addresses.find(address => address.family !== addresses[0].family);
  const ordered = otherFamily ? [addresses[0], otherFamily, ...addresses.filter(a => a !== addresses[0] && a !== otherFamily)] : addresses;
  const candidates = ordered.slice(0, MAX_ADDRESS_ATTEMPTS);
  // Give a single-address host one retry for immediate connection failures,
  // while allowing a slow successful transfer the full remaining deadline.
  const singleAddress = candidates.length === 1;
  if (singleAddress) candidates.push(candidates[0]);
  for (let i = 0; i < candidates.length; i += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw downloadTimeout();
    const last = i === candidates.length - 1;
    const timeoutMs = last || singleAddress ? remaining : Math.max(1, Math.min(ADDRESS_ATTEMPT_TIMEOUT_MS, Math.floor(remaining / (candidates.length - i))));
    try {
      return await requestOnce(url, [candidates[i]], maxBytes, { timeoutMs });
    } catch (error) {
      // HTTP responses, size checks and content validation are not transport
      // failures and must not be retried or converted to misleading errors.
      const timedOut = error?.code === 'GET_TIMEOUT' || TIMEOUT_FAILURE_CODES.has(error?.code);
      const retriable = timedOut || isRetriableTransport(error);
      if (!retriable) {
        if (error?.code && (DNS_FAILURE_CODES.has(error.code) || NETWORK_FAILURE_CODES.has(error.code))) throw transportFailure(error, 'The connection');
        throw error;
      }
      if (last || deadline - Date.now() <= 0) {
        if (timedOut) throw downloadTimeout();
        throw transportFailure(error, 'The connection');
      }
    }
  }
  throw downloadTimeout();
}

async function downloadFromUrl(value, maxBytes, options = {}) {
  let url = parseSafeUrl(value);
  // One overall deadline, including DNS and redirects, so a hostile endpoint
  // cannot hold a bot input-resolution slot indefinitely.
  const timeoutMs = Math.max(1, Math.min(Number(options.timeoutMs) || REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS));
  const deadline = Date.now() + timeoutMs;
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    const result = await requestWithRetry(url, deadline, maxBytes, options);
    if (result.redirect) {
      if (redirectCount === MAX_REDIRECTS) throw Object.assign(new Error('The URL exceeded the redirect limit.'), { code: 'GET_REDIRECTS' });
      url = parseSafeUrl(new URL(result.redirect, url).href);
      continue;
    }
    if (!result.buffer.length) throw Object.assign(new Error('The downloaded file is empty.'), { code: 'GET_EMPTY' });
    if (!options.allowBytecode && result.buffer.includes(0)) throw Object.assign(new Error('The URL does not appear to contain Lua text.'), { code: 'GET_NOT_TEXT' });
    const name = validateFilename(filenameFromHeadersOrUrl(url, result.headers), options);
    return { buffer: result.buffer, name };
  }
  throw Object.assign(new Error('Failed to download URL.'), { code: 'GET_FAILED' });
}

// Only definite HTML indicators are treated as HTML. A Lua string or comment
// mentioning HTML should not be rejected. Encoded bodies cannot be sniffed.
function responseIsHtml(buffer, contentType, encoded) {
  if (['text/html', 'application/xhtml+xml'].includes(contentType)) return true;
  if (encoded) return false;
  const prefix = buffer.subarray(0, 2048).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  return /^(?:<!doctype\s+html\b|<html(?:\s|>)|<head(?:\s|>)|<body(?:\s|>))/i.test(prefix);
}

/**
 * Decode a compressed body. Only gzip and deflate are accepted: brotli is not
 * requested by any profile here, so a `br` response means the server ignored
 * the request and the bytes cannot be trusted as text.
 */
function decompressBody(buffer, encoding) {
  const kind = String(encoding || '').trim().toLowerCase();
  if (kind === 'gzip' || kind === 'x-gzip') return zlib.gunzipSync(buffer);
  if (kind === 'deflate') return zlib.inflateSync(buffer);
  throw Object.assign(new Error('unsupported content encoding'), { code: 'GET_ENCODING' });
}

async function fetchRobloxUrl(value, maxBytes, options = {}) {
  // No credentials, cookies, Lua execution or follow-up requests from the
  // returned content. Resolve and pin public DNS on every redirect.
  // Callers that make several requests for one user action (the script-host
  // ladder) shorten the per-request budget so the total stays bounded.
  const budgetMs = Number.isFinite(options.timeoutMs)
    ? Math.max(1000, Math.min(REQUEST_TIMEOUT_MS, Math.trunc(options.timeoutMs)))
    : REQUEST_TIMEOUT_MS;
  const deadline = Date.now() + budgetMs;
  let url;
  try { url = parseSafeUrl(value); }
  catch { throw Object.assign(new Error('unsafe URL'), { code: 'GET_UNSAFE_URL' }); }
  for (let count = 0; count <= MAX_REDIRECTS; count += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Object.assign(new Error('request timeout'), { code: 'GET_TIMEOUT' });
    let timer;
    let addresses;
    try {
      addresses = await Promise.race([
        resolvePublicAddresses(url),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('DNS timeout'), { code: 'GET_TIMEOUT' })), remaining); }),
      ]);
    } catch (error) {
      if (error.code === 'GET_TIMEOUT') throw error;
      throw Object.assign(new Error('DNS resolution rejected or failed'), { code: 'GET_UNSAFE_URL' });
    } finally { clearTimeout(timer); }
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw Object.assign(new Error('request timeout'), { code: 'GET_TIMEOUT' });
    let result;
    try {
      result = await requestOnce(url, addresses, maxBytes, {
        roblox: true, timeoutMs, ...(options.headers ? { headers: options.headers } : {}),
      });
    }
    catch (error) {
      if (['GET_TOO_LARGE', 'GET_TIMEOUT'].includes(error.code)) throw error;
      // The transport's own reason (ECONNRESET, ENOTFOUND, a TLS refusal) is the
      // only thing that separates a blocked client from a broken one.
      throw Object.assign(new Error('request failed'), {
        code: 'GET_FAILED',
        cause: String(error?.code || error?.message || 'unknown').slice(0, 60),
      });
    }
    if (result.redirect) {
      if (count === MAX_REDIRECTS) throw Object.assign(new Error('too many redirects'), { code: 'GET_REDIRECTS' });
      try { url = parseSafeUrl(new URL(result.redirect, url).href); }
      catch { throw Object.assign(new Error('unsafe redirect'), { code: 'GET_UNSAFE_URL' }); }
      continue;
    }
    const contentType = String(result.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    let encoded = !['', 'identity'].includes(String(result.headers['content-encoding'] || '').trim().toLowerCase());
    let buffer = result.buffer;
    // A host that compresses despite `identity` would otherwise hand back
    // unreadable bytes. Only the opt-in path decodes, so the default behaviour
    // of reporting `encoded` stays exactly as it was.
    if (encoded && options.decompress === true) {
      try { buffer = decompressBody(buffer, result.headers['content-encoding']); encoded = false; }
      catch { throw Object.assign(new Error('Undecodable response body'), { code: 'GET_ENCODING' }); }
    }
    if (responseIsHtml(buffer, contentType, encoded)) {
      // The final URL is carried out so a caller can tell a real page from a
      // redirect to a blocker without reading the body.
      throw Object.assign(new Error('HTML response'), { code: 'GET_HTML', httpStatus: result.status, finalUrl: url.href });
    }
    return { buffer, status: result.status, encoded, headers: result.headers, finalUrl: url.href };
  }
  throw Object.assign(new Error('too many redirects'), { code: 'GET_REDIRECTS' });
}

/**
 * A connection pool sized for one caller: the requests of a single handshake
 * reuse one socket, in order, and the pool is destroyed when the fetch ends.
 */
function createHttpAgent(options = {}) {
  return new https.Agent({ keepAlive: true, maxSockets: 1, ...options });
}

module.exports = {
  ALLOWED_EXTENSIONS, createHttpAgent, decompressBody, downloadFromUrl, fetchRobloxUrl, isPublicIp, isRetriableTransport,
  parseSafeUrl, transportFailure, validateFilename,
};
