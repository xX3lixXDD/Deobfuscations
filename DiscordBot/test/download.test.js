'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isPublicIp, parseSafeUrl, validateFilename } = require('../src/download');

test('rejects local, private, link-local, documentation, and multicast IPs', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.2', '169.254.169.254', '100.64.0.1', '198.51.100.2', '203.0.113.9', '224.0.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', 'ff02::1', '2001:db8::1']) {
    assert.equal(isPublicIp(ip), false, `${ip} should not be considered public`);
  }
});

test('accepts public IPv4 and globally routable IPv6 addresses', () => {
  assert.equal(isPublicIp('1.1.1.1'), true);
  assert.equal(isPublicIp('8.8.8.8'), true);
  assert.equal(isPublicIp('2606:4700:4700::1111'), true);
});

test('only allows HTTPS with the standard port and no embedded credentials', () => {
  assert.equal(parseSafeUrl('https://example.org/a.lua').hostname, 'example.org');
  for (const url of ['http://example.org/a.lua', 'https://127.0.0.1/a.lua', 'https://user:pass@example.org/a.lua', 'https://example.org:8443/a.lua', 'https://localhost/a.lua']) {
    assert.throws(() => parseSafeUrl(url));
  }
});

test('accepts only Lua and text file extensions', () => {
  assert.equal(validateFilename('Script.LUA'), 'Script.LUA');
  assert.equal(validateFilename('payload.luau'), 'payload.luau');
  assert.equal(validateFilename('dump.txt'), 'dump.txt');
  for (const name of ['script.exe', 'image.png', 'archive.zip']) assert.throws(() => validateFilename(name), /Supported extensions/);
});

test('download input DNS resolution has a bounded deadline', async () => {
  const dns = require('node:dns').promises;
  const original = dns.lookup;
  dns.lookup = () => new Promise(() => {});
  try {
    const {downloadFromUrl} = require('../src/download');
    await assert.rejects(downloadFromUrl('https://stalled.example/test.lua',1024,{timeoutMs:40}),/download timed out/i);
  } finally { dns.lookup=original; }
});

test('compressed bodies decode for gzip and deflate and are refused otherwise', () => {
  const zlib = require('node:zlib');
  const { decompressBody } = require('../src/download');
  const text = 'local a = 1\nreturn a\n';
  assert.equal(decompressBody(zlib.gzipSync(text), 'gzip').toString('utf8'), text);
  assert.equal(decompressBody(zlib.gzipSync(text), 'x-gzip').toString('utf8'), text);
  assert.equal(decompressBody(zlib.deflateSync(text), 'Deflate').toString('utf8'), text);
  // Brotli is never requested and never guessed at.
  assert.throws(() => decompressBody(zlib.brotliCompressSync(text), 'br'), (error) => error.code === 'GET_ENCODING');
  assert.throws(() => decompressBody(zlib.gzipSync(text), ''), (error) => error.code === 'GET_ENCODING');
});

// Reported as "An internal error occurred. Ref: f760b1 · code: ENOTFOUND": the
// raw resolver code escaped the download, matched nothing, and reached the user
// as a bot fault. It is a network failure and has to say so.
test('a host name that will not resolve is reported as a network failure, not an internal error', async () => {
  const dns = require('node:dns').promises;
  const original = dns.lookup;
  let lookups = 0;
  dns.lookup = () => {
    lookups += 1;
    return Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND cdn.discordapp.com'), { code: 'ENOTFOUND' }));
  };
  try {
    const { downloadFromUrl } = require('../src/download');
    // One retry: a resolver that says NXDOMAIN once is usually a hiccup.
    await assert.rejects(downloadFromUrl('https://cdn.example/test.lua', 1024), (error) => {
      assert.equal(error.code, 'GET_DNS');
      assert.equal(error.cause, 'ENOTFOUND');
      assert.ok(!('ENOTFOUND' === error.code), 'the raw code must not be the code');
      return true;
    });
    assert.equal(lookups, 2);
  } finally { dns.lookup = original; }
});

test('only resolution and connection failures are retried', () => {
  const { isRetriableTransport, transportFailure } = require('../src/download');
  assert.equal(isRetriableTransport(transportFailure(Object.assign(new Error('x'), { code: 'ENOTFOUND' }), 'dns')), true);
  assert.equal(isRetriableTransport(transportFailure(Object.assign(new Error('x'), { code: 'ECONNRESET' }), 'conn')), true);
  assert.equal(isRetriableTransport(transportFailure(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), 'conn')), false);
  // A refusal the host itself wrote is not repeated.
  assert.equal(isRetriableTransport(Object.assign(new Error('HTTP 403'), { code: 'GET_REFUSED' })), false);
});

test('download falls back from a stalled public IPv6 address to validated IPv4 within one deadline', async () => {
  const dns = require('node:dns').promises;
  const https = require('node:https');
  const {EventEmitter} = require('node:events');
  const originalLookup=dns.lookup, originalRequest=https.request;
  const attempts=[];
  dns.lookup=async()=>[{address:'2606:4700:4700::1111',family:6},{address:'1.1.1.1',family:4}];
  https.request=(url,options,callback)=>{
    const req=new EventEmitter();
    req.setTimeout=()=>{};
    req.destroy=(error)=>req.emit('error',error);
    req.end=()=>options.lookup('example.org',{all:true},(error,records)=>{
      assert.ifError(error); attempts.push(records[0].address);
      if (records[0].family===4) process.nextTick(()=>{
        const res=new EventEmitter();res.statusCode=200;res.headers={'content-type':'text/plain'};
        callback(res);res.emit('data',Buffer.from('print(1)'));res.emit('end');
      });
    });
    return req;
  };
  try {
    const {downloadFromUrl}=require('../src/download');
    const result=await downloadFromUrl('https://example.org/test.lua',1024,{timeoutMs:200});
    assert.equal(result.buffer.toString(),'print(1)');
    assert.deepEqual(attempts,['2606:4700:4700::1111','1.1.1.1']);
  } finally {dns.lookup=originalLookup;https.request=originalRequest;}
});

test('download rejects a mixed public and private DNS answer before connecting', async () => {
  const dns=require('node:dns').promises, https=require('node:https');
  const lookup=dns.lookup, request=https.request;
  dns.lookup=async()=>[{address:'1.1.1.1',family:4},{address:'127.0.0.1',family:4}];
  https.request=()=>assert.fail('must not connect');
  try {await assert.rejects(require('../src/download').downloadFromUrl('https://example.org/test.lua',1024),/non-public/);}
  finally {dns.lookup=lookup;https.request=request;}
});

test('an HTTP error is not retried or misreported as a network failure', async () => {
  const dns=require('node:dns').promises, https=require('node:https'), {EventEmitter}=require('node:events');
  const lookup=dns.lookup, request=https.request; let attempts=0;
  dns.lookup=async()=>[{address:'1.1.1.1',family:4},{address:'8.8.8.8',family:4}];
  https.request=(url,options,callback)=>{
    attempts++;const req=new EventEmitter();req.setTimeout=()=>{};req.destroy=e=>req.emit('error',e);
    req.end=()=>process.nextTick(()=>{const res=new EventEmitter();res.statusCode=403;res.headers={};res.destroy=()=>{};callback(res);});
    return req;
  };
  try {
    await assert.rejects(require('../src/download').downloadFromUrl('https://example.org/test.lua',1024),/HTTP 403/);
    assert.equal(attempts,1);
  } finally {dns.lookup=lookup;https.request=request;}
});
