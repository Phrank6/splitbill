#!/usr/bin/env node
/* SplitBill online server — zero dependencies (Node 18+).
 *   node server/server.js            -> http://0.0.0.0:8787
 *   PORT=3000 DATA_DIR=./data node server/server.js
 * Serves the web app and a small JSON API so friends can scan a QR code and pick what they had.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = +process.env.PORT || 8787;
const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'sessions.json');
const TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_BODY = 400 * 1024;
const MAX_SESSIONS = 5000;

fs.mkdirSync(DATA_DIR, { recursive: true });
let sessions = {};
try { sessions = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) { sessions = {}; }
let saveT = null;
function persist() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const now = Date.now();
    for (const k of Object.keys(sessions)) if (now - sessions[k].updatedAt > TTL_MS) delete sessions[k];
    const tmp = DATA_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(sessions), (err) => { if (!err) fs.rename(tmp, DATA_FILE, () => {}); });
  }, 300);
}

const subscribers = {}; // code -> Set(res)
function broadcast(code) {
  const set = subscribers[code]; if (!set) return;
  const data = 'data: ' + JSON.stringify(publicView(sessions[code])) + '\n\n';
  for (const res of set) { try { res.write(data); } catch (e) { set.delete(res); } }
}

const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() { let c; do { c = ''; const b = crypto.randomBytes(6); for (let i = 0; i < 6; i++) c += ALPH[b[i] % ALPH.length]; } while (sessions[c]); return c; }
const token = () => crypto.randomBytes(16).toString('hex');

// ---------- validation ----------
const str = (v, max) => String(v == null ? '' : v).slice(0, max);
const int = (v, min, max) => { const n = Math.round(Number(v)); return isFinite(n) ? Math.min(max, Math.max(min, n)) : 0; };
function cleanBill(b) {
  b = b || {};
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 200).map((it) => ({ id: str(it.id, 24) || token().slice(0, 8), name: str(it.name, 100), price: int(it.price, -10000000, 100000000), qty: int(it.qty, 1, 99) || 1, detail: str(it.detail, 240) }));
  return {
    title: str(b.title, 80),
    payerName: str(b.payerName, 40),
    payInfo: str(b.payInfo, 200),
    currency: str(b.currency, 6) || '¥',
    mode: b.mode === 'even' ? 'even' : 'items',
    headcount: int(b.headcount, 1, 100) || 2,
    baseTotal: b.baseTotal == null || b.baseTotal === '' ? null : int(b.baseTotal, 0, 1000000000),
    tip: int(b.tip, 0, 100000000),
    items,
    thumb: typeof b.thumb === 'string' && b.thumb.startsWith('data:image/') && b.thumb.length < 300000 ? b.thumb : null,
  };
}
function publicView(s) {
  const claims = {};
  for (const [pid, c] of Object.entries(s.claims)) claims[pid] = { name: c.name, itemIds: c.itemIds, done: c.done, isHost: !!c.isHost, updatedAt: c.updatedAt };
  return { code: s.code, bill: s.bill, claims, locked: s.locked, rev: s.rev, createdAt: s.createdAt, updatedAt: s.updatedAt };
}
function bump(s) { s.rev++; s.updatedAt = Date.now(); persist(); broadcast(s.code); }

// ---------- http helpers ----------
function send(res, code, obj, headers) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers || {}));
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
// tiny per-IP rate limit for writes
const hits = new Map();
function limited(req) {
  const ip = req.socket.remoteAddress || '?'; const now = Date.now();
  const h = hits.get(ip) || { n: 0, t: now }; if (now - h.t > 60000) { h.n = 0; h.t = now; }
  h.n++; hits.set(ip, h); return h.n > 240;
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,X-Host-Key' };

async function api(req, res, parts) {
  // parts: ['api','s', code?, sub?]
  const code = (parts[2] || '').toUpperCase();
  const s = code ? sessions[code] : null;
  try {
    if (req.method === 'POST' && parts.length === 2) {
      if (limited(req)) return send(res, 429, { error: '太频繁了，稍后再试' }, CORS);
      if (Object.keys(sessions).length >= MAX_SESSIONS) return send(res, 503, { error: '服务器已满' }, CORS);
      const b = await readBody(req);
      const sess = { code: newCode(), hostKey: token(), bill: cleanBill(b.bill), claims: {}, secrets: {}, locked: false, rev: 1, createdAt: Date.now(), updatedAt: Date.now() };
      sessions[sess.code] = sess; persist();
      return send(res, 201, { code: sess.code, hostKey: sess.hostKey, session: publicView(sess) }, CORS);
    }
    if (!s) return send(res, 404, { error: '找不到这个账单，可能已过期' }, CORS);
    if (req.method === 'GET' && parts.length === 3) return send(res, 200, publicView(s), CORS);
    if (req.method === 'GET' && parts[3] === 'stream') {
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }, CORS));
      res.write('retry: 3000\n\ndata: ' + JSON.stringify(publicView(s)) + '\n\n');
      (subscribers[code] = subscribers[code] || new Set()).add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25000);
      req.on('close', () => { clearInterval(ping); subscribers[code] && subscribers[code].delete(res); });
      return;
    }
    if (req.method === 'PUT' && parts.length === 3) {
      if (req.headers['x-host-key'] !== s.hostKey) return send(res, 403, { error: '只有发起人可以修改账单' }, CORS);
      const b = await readBody(req);
      if (b.bill) {
        s.bill = cleanBill(Object.assign({}, s.bill, b.bill));
        const ids = new Set(s.bill.items.map((i) => i.id));
        for (const c of Object.values(s.claims)) c.itemIds = c.itemIds.filter((id) => ids.has(id));
      }
      if (typeof b.locked === 'boolean') s.locked = b.locked;
      if (b.removeClaim && s.claims[b.removeClaim]) { delete s.claims[b.removeClaim]; delete s.secrets[b.removeClaim]; }
      bump(s); return send(res, 200, publicView(s), CORS);
    }
    if (req.method === 'POST' && parts[3] === 'claim') {
      if (limited(req)) return send(res, 429, { error: '太频繁了，稍后再试' }, CORS);
      const b = await readBody(req);
      const pid = str(b.pid, 40), secret = str(b.secret, 80);
      if (!pid || !secret) return send(res, 400, { error: '缺少身份信息' }, CORS);
      const isHost = req.headers['x-host-key'] === s.hostKey;
      if (s.locked && !isHost) return send(res, 409, { error: '发起人已经锁定账单，不能再修改' }, CORS);
      if (s.secrets[pid] && s.secrets[pid] !== secret) return send(res, 403, { error: '身份不匹配' }, CORS);
      const name = str(b.name, 40).trim();
      if (!name) return send(res, 400, { error: '请填写名字' }, CORS);
      const dupe = Object.entries(s.claims).find(([k, c]) => k !== pid && c.name.trim().toLowerCase() === name.toLowerCase());
      if (dupe) return send(res, 409, { error: '“' + name + '”已经被别人用了，换个名字或加个后缀' }, CORS);
      if (!s.claims[pid] && Object.keys(s.claims).length >= Math.max(s.bill.headcount, 1) && !isHost) return send(res, 409, { error: '人数已满（' + s.bill.headcount + ' 人）。请让付款人把人数调大' }, CORS);
      const ids = new Set(s.bill.items.map((i) => i.id));
      s.secrets[pid] = secret;
      s.claims[pid] = { name, itemIds: (Array.isArray(b.itemIds) ? b.itemIds : []).map((x) => str(x, 24)).filter((x) => ids.has(x)).slice(0, 200), done: !!b.done, isHost: isHost || (s.claims[pid] && s.claims[pid].isHost) || false, updatedAt: Date.now() };
      bump(s); return send(res, 200, publicView(s), CORS);
    }
    return send(res, 405, { error: 'method not allowed' }, CORS);
  } catch (e) {
    return send(res, 400, { error: e.message }, CORS);
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, pathname) {
  // the app is a single file; /j/CODE (join links) also gets the app
  let file = pathname === '/' || pathname.startsWith('/j/') ? 'index.html' : pathname.slice(1);
  file = path.normalize(file).replace(/^(\.\.[\/\\])+/, '');
  const full = path.join(ROOT, 'web', file);
  if (!full.startsWith(path.join(ROOT, 'web'))) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (url.pathname === '/api/health') return send(res, 200, { ok: true, sessions: Object.keys(sessions).length }, CORS);
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] === 'api' && parts[1] === 's') return api(req, res, parts);
  if (req.method === 'GET') return serveStatic(req, res, url.pathname);
  res.writeHead(405); res.end();
});
server.listen(PORT, '0.0.0.0', () => {
  const nets = require('os').networkInterfaces();
  const ips = Object.values(nets).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address);
  console.log('SplitBill server running:');
  console.log('  本机:   http://localhost:' + PORT);
  ips.forEach((ip) => console.log('  局域网: http://' + ip + ':' + PORT + '   ← 同一个 WiFi 的手机用这个'));
});
