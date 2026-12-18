'use strict';
// One source per request, found wherever the user actually put it: a bare URL, a
// URL buried in `loadstring(game:HttpGet("…"))()`, a fenced code block, an inline
// code span, or plain Lua pasted after the command. Junk around a URL is reported
// as ignored instead of being a hard error.
const MAX_CODE = 4 * 1024 * 1024;

const URL_PATTERN = /https:\/\/[^\s"'<>`]+/gi;
const URL_TAIL_CHARS = new Set([')', '(', ']', '[', '}', '{', ',', '.', ';', ':', '!', '?', '`', "'", '"', '\\']);

function stripUrlTail(value) {
  let url = String(value || '');
  while (url.length && URL_TAIL_CHARS.has(url[url.length - 1])) url = url.slice(0, -1);
  return url;
}

function urlsIn(text) {
  // Discord markdown links can contain the same URL twice: once as visible text
  // and again as the href (`[https://…](https://…)`). Count the destination once
  // so it is treated as one source, while distinct links remain ambiguous.
  const normalized = String(text || '').replace(/\[([^\]]*)\]\((https:\/\/[^)\s]+)\)/gi, '$2');
  return (normalized.match(URL_PATTERN) || []).map(stripUrlTail).filter(url => {
    try { return Boolean(new URL(url).hostname.includes('.')); } catch { return false; }
  });
}

function firstUrl(text) {
  return urlsIn(text)[0] || null;
}

function fencedCode(text) {
  const value = String(text || '');
  const fence = /```([A-Za-z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/.exec(value);
  if (fence) return {language: fence[1] || null, code: fence[2].replace(/\s+$/, '')};
  const single = /```([A-Za-z0-9_+-]*)[ \t]+([\s\S]*?)```/.exec(value);
  if (single) return {language: single[1] || null, code: single[2].trim()};
  const inline = /`([^`\n]{1,20000})`/.exec(value);
  if (inline) return {language: null, code: inline[1].trim()};
  return null;
}

function looksLikeLua(text) {
  const value = String(text || '');
  if (!value.trim()) return false;
  if (/```/.test(value)) return true;
  if (/\b(?:local|function|return|until|elseif)\b/.test(value)) return true;
  if (/\b(?:print|loadstring|require|game|Instance|script)\s*[:(.]/.test(value)) return true;
  if (/^\s*[A-Za-z_]\w*\s*=/.test(value)) return true;
  if (/[;{}]|\bend\b/.test(value)) return true;
  const withoutUrl = value.replace(URL_PATTERN, '').trim();
  return withoutUrl.length > 0 && /[()=]/.test(withoutUrl) && !/^[^\s]+\s+[^\s]+$/.test(withoutUrl);
}

// Source kinds carry their own evidence so the caller can say what was used.
function sourceFromText(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  const urls = urlsIn(value);
  const code = fencedCode(value);
  if (code && code.code) {
    const inner = urlsIn(code.code);
    if (inner.length > 1) return {kind: 'url-many', urls: inner, from: 'code-block', count: inner.length};
    if (inner.length === 1) {
      return {kind: 'url', url: inner[0], from: 'code-block', known: code.language, ignored: 'code around the link was ignored'};
    }
    return {kind: 'code', code: code.code, from: 'code-block', known: code.language, ignored: null};
  }
  if (urls.length === 1 && value === urls[0]) return {kind: 'url', url: urls[0], from: 'url', ignored: null};
  if (urls.length > 1) return {kind: 'url-many', urls, from: 'url', count: urls.length};
  if (urls.length === 1) {
    const extra = value.replace(urls[0], '').trim();
    return {kind: 'url', url: urls[0], from: 'url', ignored: extra ? 'surrounding text was ignored' : null};
  }
  if (looksLikeLua(value)) return {kind: 'code', code: value, from: 'text', ignored: null};
  return null;
}

function codeFromMessage(text) {
  const value = String(text || '');
  const code = fencedCode(value);
  if (code && code.code) return code.code;
  return null;
}

module.exports = {MAX_CODE, URL_PATTERN, firstUrl, urlsIn, stripUrlTail, fencedCode, looksLikeLua, sourceFromText, codeFromMessage};
