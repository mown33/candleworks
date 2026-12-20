// Candleworks relay: keeps the Toss Securities API key on the server and passes
// market data (quotes, candles, live trades) to the Candleworks web app.
// It never exposes account or order endpoints.
'use strict';
const http = require('http');
const { WebSocket, WebSocketServer } = require('ws');

const env = process.env;
const CLIENT_ID = env.TOSS_CLIENT_ID;
const CLIENT_SECRET = env.TOSS_CLIENT_SECRET;
const PORT = +(env.PORT || 8787);
const ORIGINS = (env.ALLOWED_ORIGINS || 'https://mown33.github.io').split(',').map(s => s.trim()).filter(Boolean);
const SB_URL = env.SUPABASE_URL || '';
const SB_KEY = env.SUPABASE_KEY || '';
// Supabase user ids or e-mails (comma separated) allowed to use the relay. Empty = any signed-in user.
const USERS = (env.ALLOWED_USERS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const API = env.TOSS_API || 'https://openapi.tossinvest.com';
const WS_URL = env.TOSS_WS || 'wss://openapi-ws.tossinvest.com/ws/v1';
const MAX_TOPICS = 100;

if (!CLIENT_ID || !CLIENT_SECRET) { console.error('TOSS_CLIENT_ID / TOSS_CLIENT_SECRET missing'); process.exit(1); }
if (!SB_URL || !SB_KEY) { console.error('SUPABASE_URL / SUPABASE_KEY missing'); process.exit(1); }

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------- Toss access token (one valid token per client; reissue only when needed) ----------
let tok = null, tokExp = 0, tokWait = null;
async function token(force) {
  if (!force && tok && Date.now() < tokExp - 5 * 60e3) return tok;
  if (tokWait) return tokWait;
  tokWait = (async () => {
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
    const r = await fetch(API + '/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('token ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
    tok = j.access_token; tokExp = Date.now() + (j.expires_in || 86400) * 1000;
    log('token issued, expires in', j.expires_in);
    return tok;
  })().finally(() => { tokWait = null; });
  return tokWait;
}

// ---------- Who may use the relay: a signed-in Candleworks (Supabase) user ----------
const authCache = new Map(); // jwt -> {ok, until}
async function checkUser(jwt) {
  if (!jwt) return false;
  const c = authCache.get(jwt);
  if (c && c.until > Date.now()) return c.ok;
  let ok = false;
  try {
    const r = await fetch(SB_URL + '/auth/v1/user', { headers: { apikey: SB_KEY, authorization: 'Bearer ' + jwt } });
    if (r.ok) { const u = await r.json(); ok = !!u.id && (!USERS.length || USERS.includes(u.id) || USERS.includes(String(u.email || '').toLowerCase())); }
  } catch (e) { log('auth check failed', e.message); }
  authCache.set(jwt, { ok, until: Date.now() + (ok ? 10 : 1) * 60e3 });
  if (authCache.size > 500) authCache.delete(authCache.keys().next().value);
  return ok;
}

// ---------- REST: only these read-only market data paths, only these query params ----------
const ROUTES = {
  '/api/candles': { up: '/api/v1/candles', q: ['symbol', 'interval', 'count', 'before', 'adjusted'], ttl: 0 },
  '/api/prices': { up: '/api/v1/prices', q: ['symbols'], ttl: 0 },
  '/api/trades': { up: '/api/v1/trades', q: ['symbol', 'count'], ttl: 0 },
  '/api/orderbook': { up: '/api/v1/orderbook', q: ['symbol'], ttl: 0 },
  '/api/stocks': { up: '/api/v1/stocks', q: ['symbols'], ttl: 3600e3 },
  '/api/stocks/all': { up: '/api/v1/stocks/all', q: ['market', 'status', 'securityType', 'commonShare'], ttl: 12 * 3600e3 },
  '/api/calendar': { up: '/api/v1/market-calendar/KR', q: ['date'], ttl: 600e3 },
};
const cache = new Map(); // url -> {until, status, body}

async function upstream(path, retry = true) {
  const r = await fetch(API + path, { headers: { authorization: 'Bearer ' + await token() } });
  if (r.status === 401 && retry) { await token(true); return upstream(path, false); }
  if (r.status === 429 && retry) {
    const wait = Math.min(5, +(r.headers.get('retry-after') || 1)) * 1000;
    await new Promise(f => setTimeout(f, wait));
    return upstream(path, false);
  }
  return { status: r.status, body: await r.text() };
}

function cors(req, res) {
  const o = req.headers.origin;
  if (o && ORIGINS.includes(o)) { res.setHeader('access-control-allow-origin', o); res.setHeader('vary', 'origin'); }
  res.setHeader('access-control-allow-headers', 'authorization');
  res.setHeader('access-control-allow-methods', 'GET, OPTIONS');
  res.setHeader('access-control-max-age', '86400');
}
function send(res, status, body) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); }

const server = http.createServer(async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/health') return send(res, 200, { ok: true, ws: !!up && up.readyState === 1, topics: wanted().length });
  const rt = ROUTES[u.pathname];
  if (req.method !== 'GET' || !rt) return send(res, 404, { error: 'not-found' });
  if (req.headers.origin && !ORIGINS.includes(req.headers.origin)) return send(res, 403, { error: 'origin' });
  const jwt = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!await checkUser(jwt)) return send(res, 401, { error: 'login-required' });
  const q = new URLSearchParams();
  for (const k of rt.q) if (u.searchParams.has(k)) q.set(k, u.searchParams.get(k).slice(0, 4000));
  const path = rt.up + (q.toString() ? '?' + q : '');
  const c = rt.ttl && cache.get(path);
  if (c && c.until > Date.now()) return send(res, c.status, c.body);
  try {
    const r = await upstream(path);
    if (rt.ttl && r.status === 200) cache.set(path, { until: Date.now() + rt.ttl, ...r });
    send(res, r.status, r.body);
  } catch (e) { log('rest error', path, e.message); send(res, 502, { error: 'upstream' }); }
});

// ---------- WebSocket: one upstream connection shared by all app windows ----------
// App -> relay messages:  {"op":"auth","token":"<supabase jwt>"}
//                         {"op":"set","topics":["trade:kr:005930","trade:us:SPY", ...]}  (full replace)
// Relay -> app messages:  Toss frames as-is ({"type":"message","topic":...,"data":...}),
//                         {"type":"status","up":true|false}, {"type":"subscriptions",...}, {"type":"error",...}
const TOPIC_RE = /^(trade|orderbook):(kr|us):[A-Za-z0-9.\-]{1,20}$/;
const clients = new Set();
let up = null, upBackoff = 1000, declTimer = null, lastDecl = '', pingTimer = null;

function wanted() {
  const s = new Set();
  for (const c of clients) if (c.ok) for (const t of c.topics) s.add(t);
  return [...s].slice(0, MAX_TOPICS);
}
function declaration(topics) {
  const g = {};
  for (const t of topics) { const i = t.lastIndexOf(':'); (g[t.slice(0, i)] ||= []).push(t.slice(i + 1)); }
  return JSON.stringify(Object.entries(g).map(([type, codes]) => ({ type, codes })));
}
function declare() {
  if (declTimer) return;
  declTimer = setTimeout(() => {
    declTimer = null;
    const topics = wanted();
    if (!topics.length) { if (up) { up.close(); } return; }
    if (!up) return connectUp();
    if (up.readyState !== 1) return;
    const d = declaration(topics);
    if (d !== lastDecl) { lastDecl = d; up.send(d); }
  }, 250); // keeps us under 5 declarations per second
}
function broadcastStatus() {
  const m = JSON.stringify({ type: 'status', up: !!up && up.readyState === 1 });
  for (const c of clients) if (c.ok && c.ws.readyState === 1) c.ws.send(m);
}
async function connectUp(forceToken) {
  if (up) return;
  let t;
  try { t = await token(forceToken); } catch (e) { log('ws token error', e.message); return retryUp(); }
  if (up || !wanted().length) return;
  const ws = new WebSocket(WS_URL, { headers: { authorization: 'Bearer ' + t } });
  up = ws; lastDecl = '';
  ws.on('open', () => {
    log('upstream open'); upBackoff = 1000; broadcastStatus();
    pingTimer = setInterval(() => ws.readyState === 1 && ws.send('PING'), 50e3);
    declare();
  });
  ws.on('message', (buf) => {
    const s = buf.toString();
    let m; try { m = JSON.parse(s); } catch { return; }
    if (m.type === 'pong') return;
    if (m.type === 'message' && m.topic) {
      for (const c of clients) if (c.ok && c.topics.has(m.topic) && c.ws.readyState === 1) c.ws.send(s);
      return;
    }
    if (m.type === 'error') {
      log('upstream error', s.slice(0, 300));
      if (m.error && m.error.code === 'auth-revoked') tokExp = 0;
      if (m.error && m.error.code === 'rate-limit-exceeded') { lastDecl = ''; setTimeout(declare, 1100); }
    }
    for (const c of clients) if (c.ok && c.ws.readyState === 1) c.ws.send(s);
  });
  ws.on('unexpected-response', (req, res) => { log('upstream handshake', res.statusCode); if (res.statusCode === 401) tokExp = 0; });
  ws.on('error', (e) => log('upstream ws error', e.message));
  ws.on('close', (code) => {
    log('upstream closed', code);
    clearInterval(pingTimer);
    if (up === ws) up = null;
    broadcastStatus();
    if (wanted().length) retryUp();
  });
}
function retryUp() {
  const d = upBackoff * (0.75 + Math.random() * 0.5);
  upBackoff = Math.min(upBackoff * 2, 60e3);
  setTimeout(() => { if (!up && wanted().length) connectUp(tokExp === 0); }, d);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', (ws, req) => {
  const o = req.headers.origin;
  if (o && !ORIGINS.includes(o)) return ws.close(1008, 'origin');
  const c = { ws, ok: false, topics: new Set(), alive: true };
  clients.add(c);
  const authTimeout = setTimeout(() => { if (!c.ok) ws.close(1008, 'auth'); }, 10e3);
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', async (buf) => {
    c.alive = true;
    let m; try { m = JSON.parse(buf.toString()); } catch { return; }
    if (m.op === 'auth') {
      c.ok = await checkUser(String(m.token || ''));
      if (!c.ok) return ws.close(1008, 'auth');
      clearTimeout(authTimeout);
      ws.send(JSON.stringify({ type: 'status', up: !!up && up.readyState === 1 }));
      declare();
    } else if (m.op === 'set' && c.ok && Array.isArray(m.topics)) {
      c.topics = new Set(m.topics.filter(t => typeof t === 'string' && TOPIC_RE.test(t)).slice(0, MAX_TOPICS));
      declare();
    } else if (m.op === 'ping') {
      ws.send('{"type":"pong"}');
    }
  });
  ws.on('close', () => { clearTimeout(authTimeout); clients.delete(c); declare(); });
  ws.on('error', () => {});
});
// drop app connections that went away silently (phones sleeping, etc.)
setInterval(() => {
  for (const c of clients) {
    if (!c.alive) { c.ws.terminate(); continue; }
    c.alive = false; try { c.ws.ping(); } catch {}
  }
}, 30e3);

server.listen(PORT, '127.0.0.1', () => log('relay listening on 127.0.0.1:' + PORT, 'origins', ORIGINS.join(' ')));
