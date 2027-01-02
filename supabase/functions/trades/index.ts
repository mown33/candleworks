// Candleworks "trades" function: your OKX trade history for the "내 매매 기록" page.
// - Only the signed-in owner (ALLOWED_EMAIL) can call it. Deploy with "Verify JWT with legacy secret" OFF: it checks the login itself (/auth/v1/user).
// - OKX keys live only in this function's secrets: OKX_API_KEY, OKX_SECRET_KEY, OKX_PASSPHRASE (a READ-ONLY key).
// - Closed positions are saved in public.okx_trades (RLS: own rows) with the caller's own login, so history
//   older than what OKX returns (about 3 months) is kept. No orders, no transfers: only GET requests to OKX.
const ORIGINS = ['https://mown33.github.io'];
const OKX = Deno.env.get('OKX_BASE_FOR_TEST') ?? 'https://www.okx.com';
const SB_URL = Deno.env.get('SUPABASE_URL') ?? '';
const DAY = 86400e3;

function cors(origin: string | null): Record<string, string> {
  const h: Record<string, string> = { 'access-control-allow-headers': 'authorization, apikey, x-client-info, content-type', 'access-control-allow-methods': 'GET, OPTIONS', 'vary': 'origin' };
  if (origin && (ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) h['access-control-allow-origin'] = origin;
  return h;
}
const num = (x: unknown) => { const n = parseFloat(String(x ?? '')); return Number.isFinite(n) ? n : 0; };
const r2 = (x: number) => Math.round(x * 1e6) / 1e6;

// signed GET to OKX (read-only endpoints only)
async function okx(path: string, key: { k: string; s: string; p: string }) {
  const ts = new Date().toISOString();
  const mac = await crypto.subtle.importKey('raw', new TextEncoder().encode(key.s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', mac, new TextEncoder().encode(ts + 'GET' + path)))));
  const r = await fetch(OKX + path, { headers: { 'OK-ACCESS-KEY': key.k, 'OK-ACCESS-SIGN': sig, 'OK-ACCESS-TIMESTAMP': ts, 'OK-ACCESS-PASSPHRASE': key.p, accept: 'application/json' } });
  const j = await r.json().catch(() => null);
  if (!r.ok || j?.code !== '0') throw new Error('okx ' + (j?.code ?? r.status) + ' ' + (j?.msg ?? ''));
  return j.data as Record<string, string>[];
}
async function pub(path: string) { const r = await fetch(OKX + path); const j = await r.json(); return (j?.data ?? []) as Record<string, string>[]; }

// database calls made with the caller's own login (RLS keeps them to their own rows)
async function db(path: string, auth: string, apikey: string, init: RequestInit = {}) {
  const r = await fetch(SB_URL + '/rest/v1/' + path, { ...init, headers: { apikey, authorization: auth, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error('db ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

const ctCache = new Map<string, number>();
async function ctVal(inst: string) {
  if (ctCache.has(inst)) return ctCache.get(inst)!;
  let v = inst.startsWith('BTC-') ? 0.01 : inst.startsWith('ETH-') ? 0.1 : 1;
  try { const d = await pub('/api/v5/public/instruments?instType=SWAP&instId=' + encodeURIComponent(inst)); if (d[0]?.ctVal) v = num(d[0].ctVal); } catch (_) { /* keep default */ }
  ctCache.set(inst, v); return v;
}

// one closed position (OKX reuses posId, so posId + cTime is the key)
async function row(uid: string, p: Record<string, string>) {
  const cv = await ctVal(p.instId), ct = num(p.closeTotalPos || p.openMaxPos);
  return { user_id: uid, pos_id: p.posId, c_time: +p.cTime, u_time: +p.uTime, inst_id: p.instId, direction: p.direction || p.posSide, lever: num(p.lever), open_px: num(p.openAvgPx), close_px: num(p.closeAvgPx), contracts: ct, qty: r2(ct * cv), realized_pnl: num(p.realizedPnl), pnl: num(p.pnl), fee: num(p.fee), funding_fee: num(p.fundingFee), liq_penalty: num(p.liqPenalty), type: p.type, raw: p };
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10); // KST 09:00 boundary == UTC midnight

Deno.serve(async (req) => {
  const h = { ...cors(req.headers.get('origin')), 'content-type': 'application/json', 'cache-control': 'no-store' };
  const out = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: h });
  if (req.method === 'OPTIONS') return new Response(null, { headers: h });
  if (req.method !== 'GET') return out(405, { error: 'method' });
  const auth = req.headers.get('authorization') ?? '', apikey = req.headers.get('apikey') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  // who is calling: must be the signed-in owner
  const ur = await fetch(SB_URL + '/auth/v1/user', { headers: { apikey, authorization: auth } });
  if (!ur.ok) return out(401, { error: 'login' });
  const user = await ur.json();
  const allowed = (Deno.env.get('ALLOWED_EMAIL') ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.length || !allowed.includes(String(user.email ?? '').toLowerCase())) return out(403, { error: 'forbidden' });
  const key = { k: Deno.env.get('OKX_API_KEY') ?? '', s: Deno.env.get('OKX_SECRET_KEY') ?? '', p: Deno.env.get('OKX_PASSPHRASE') ?? '' };
  if (!key.k || !key.s || !key.p) return out(503, { error: 'no-key' });
  try {
    const uid = user.id as string;
    // 1) new closed positions since the newest one we saved (OKX pages go back in time with "after" = uTime)
    const last = await db(`okx_trades?select=u_time&user_id=eq.${uid}&order=u_time.desc&limit=1`, auth, apikey);
    const since = last?.[0]?.u_time ?? 0;
    const fresh: Record<string, unknown>[] = [];
    let after = '';
    for (let page = 0; page < 30; page++) {
      const d = await okx('/api/v5/account/positions-history?instType=SWAP&limit=100' + (after ? '&after=' + after : ''), key);
      for (const p of d) if (+p.uTime >= since) fresh.push(await row(uid, p));
      if (d.length < 100 || +d[d.length - 1].uTime < since) break;
      after = d[d.length - 1].uTime;
    }
    if (fresh.length) await db('okx_trades?on_conflict=user_id,pos_id,c_time', auth, apikey, { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(fresh) });
    // 2) open positions for unrealized PnL
    const open = await okx('/api/v5/account/positions?instType=SWAP', key);
    const list = await Promise.all(open.filter((p) => num(p.pos) !== 0).map(async (p) => { const ct = Math.abs(num(p.pos)); return { inst: p.instId, coin: p.instId.split('-')[0], side: p.posSide === 'long' || p.posSide === 'short' ? p.posSide : num(p.pos) > 0 ? 'long' : 'short', contracts: ct, qty: r2(ct * await ctVal(p.instId)), avgPx: num(p.avgPx), markPx: num(p.markPx), upl: num(p.upl), uplRatio: num(p.uplRatio), lev: num(p.lever) }; }));
    // 3) everything saved, turned into the page's shape
    const rows = await db(`okx_trades?select=pos_id,c_time,u_time,inst_id,direction,lever,open_px,close_px,contracts,qty,realized_pnl,pnl,fee,funding_fee,liq_penalty&user_id=eq.${uid}&order=u_time.desc&limit=10000`, auth, apikey) as Record<string, number & string>[];
    const trades = rows.map((t) => ({ id: t.pos_id + '-' + t.c_time, inst: t.inst_id, coin: String(t.inst_id).split('-')[0], side: t.direction === 'short' ? 'short' : 'long', open: +t.c_time, close: +t.u_time, day: dayOf(+t.u_time), lev: +t.lever, openPx: +t.open_px, closePx: +t.close_px, contracts: +t.contracts, qty: +t.qty, pnl: +t.realized_pnl, gross: +t.pnl, fee: +t.fee, funding: +t.funding_fee, liq: +t.liq_penalty, win: +t.realized_pnl > 0 }));
    const by = new Map<string, { day: string; pnl: number; wins: number; losses: number; long: number; short: number }>();
    for (const t of trades) { const d = by.get(t.day) ?? { day: t.day, pnl: 0, wins: 0, losses: 0, long: 0, short: 0 }; d.pnl += t.pnl; t.win ? d.wins++ : d.losses++; t.side === 'short' ? d.short++ : d.long++; by.set(t.day, d); }
    let cum = 0, w = 0, n = 0;
    const days = [...by.values()].sort((a, b) => a.day < b.day ? -1 : 1).map((d) => { cum += d.pnl; w += d.wins; n += d.wins + d.losses; return { ...d, pnl: r2(d.pnl), cum: r2(cum), winRate: n ? r2(w / n) : 0 }; });
    const now = Date.now(), today = dayOf(now), ym = today.slice(0, 7);
    return out(200, {
      asOf: now,
      today: { day: today, pnl: r2(days.find((d) => d.day === today)?.pnl ?? 0) },
      month: { ym, pnl: r2(days.filter((d) => d.day.startsWith(ym)).reduce((s, d) => s + d.pnl, 0)) },
      unrealized: { total: r2(list.reduce((s, p) => s + p.upl, 0)), list },
      days, trades,
    });
  } catch (e) {
    const m = String((e as Error).message);
    return out(502, { error: m.startsWith('okx') ? 'okx' : 'db', message: m.replace(/[A-Za-z0-9+/=]{40,}/g, '…') });
  }
});
