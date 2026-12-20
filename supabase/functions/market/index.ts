// Candleworks "market" function: fetches delayed stock and index charts from Yahoo Finance
// for the Candleworks web page (browsers can't call Yahoo directly).
// Read-only, no keys, no user data. Deploy with "Verify JWT" turned OFF.
const ORIGINS = ['https://mown33.github.io'];
const Y = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const UA = 'Mozilla/5.0 (compatible; Candleworks/1.0)';
const SYM_RE = /^[A-Za-z0-9.^=\-]{1,24}$/;
const IV = new Set(['1m', '2m', '5m', '15m', '30m', '60m', '90m', '1h', '1d', '5d', '1wk', '1mo', '3mo']);
const RANGE = new Set(['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y', '5y', '10y', 'ytd', 'max', '60d', '730d', '7d']);
const cache = new Map<string, { until: number; body: string; status: number }>();

function cors(origin: string | null): Record<string, string> {
  const h: Record<string, string> = { 'access-control-allow-headers': 'authorization, apikey, x-client-info, content-type', 'access-control-allow-methods': 'GET, OPTIONS', 'vary': 'origin' };
  if (origin && (ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) h['access-control-allow-origin'] = origin;
  return h;
}

async function yahoo(path: string, ttl: number): Promise<{ status: number; body: string }> {
  const c = cache.get(path);
  if (c && c.until > Date.now()) return c;
  let last = { status: 502, body: '{"error":"upstream"}' };
  for (const base of Y) {
    try {
      const r = await fetch(base + path, { headers: { 'user-agent': UA, accept: 'application/json' } });
      last = { status: r.status, body: await r.text() };
      if (r.status < 500 && r.status !== 429) break;
    } catch (_) { /* try the other host */ }
  }
  if (last.status === 200 && ttl) {
    cache.set(path, { ...last, until: Date.now() + ttl });
    if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  }
  return last;
}

// compact chart: {s, cur, tz, prev, t:[sec], o:[], h:[], l:[], c:[], v:[]} with empty bars removed
function compact(raw: string, sym: string) {
  const j = JSON.parse(raw);
  const r = j?.chart?.result?.[0];
  if (!r) return null;
  const q = r.indicators?.quote?.[0] || {};
  const out = { s: sym, cur: r.meta?.currency, ex: r.meta?.exchangeName, name: r.meta?.shortName || r.meta?.longName, tz: r.meta?.gmtoffset, prev: r.meta?.chartPreviousClose ?? r.meta?.previousClose, price: r.meta?.regularMarketPrice, dh: r.meta?.regularMarketDayHigh, dl: r.meta?.regularMarketDayLow, dv: r.meta?.regularMarketVolume, t: [] as number[], o: [] as number[], h: [] as number[], l: [] as number[], c: [] as number[], v: [] as number[] };
  (r.timestamp || []).forEach((t: number, i: number) => {
    if (q.close?.[i] == null || q.open?.[i] == null) return;
    out.t.push(t); out.o.push(q.open[i]); out.h.push(q.high[i]); out.l.push(q.low[i]); out.c.push(q.close[i]); out.v.push(q.volume?.[i] || 0);
  });
  return out;
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  const h = cors(origin);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  const send = (status: number, body: unknown, maxAge = 0) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { ...h, 'content-type': 'application/json; charset=utf-8', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' } });
  if (req.method !== 'GET') return send(405, { error: 'method' });
  const u = new URL(req.url);
  const f = u.searchParams.get('f');
  try {
    if (f === 'chart') {
      const syms = (u.searchParams.get('s') || '').split(',').filter((s) => SYM_RE.test(s)).slice(0, 2);
      const iv = u.searchParams.get('interval') || '1d';
      if (!syms.length || !IV.has(iv)) return send(400, { error: 'bad-request' });
      const p1 = u.searchParams.get('period1'), p2 = u.searchParams.get('period2'), range = u.searchParams.get('range');
      let q = `interval=${iv}&includePrePost=false&events=div%2Csplits`;
      if (p1 && p2 && /^\d{1,11}$/.test(p1) && /^\d{1,11}$/.test(p2)) q += `&period1=${p1}&period2=${p2}`;
      else q += `&range=${range && RANGE.has(range) ? range : '1mo'}`;
      const ttl = /m$/.test(iv) ? 30e3 : 300e3;
      // a Korean code without suffix: try KOSPI (.KS) and then KOSDAQ (.KQ)
      for (const s of syms) {
        const r = await yahoo(`/v8/finance/chart/${encodeURIComponent(s)}?${q}`, ttl);
        if (r.status === 200) { const c = compact(r.body, s); if (c) return send(200, c, /m$/.test(iv) ? 30 : 300); }
      }
      return send(404, { error: 'not-found' });
    }
    if (f === 'quote') {
      const syms = (u.searchParams.get('s') || '').split(',').filter((s) => SYM_RE.test(s)).slice(0, 20);
      if (!syms.length) return send(400, { error: 'bad-request' });
      const r = await yahoo(`/v8/finance/spark?symbols=${syms.map(encodeURIComponent).join(',')}&range=1d&interval=1d`, 30e3);
      if (r.status !== 200) return send(r.status, { error: 'upstream' });
      const j = JSON.parse(r.body), out: Record<string, unknown> = {};
      for (const [s, x] of Object.entries<any>(j)) out[s] = { price: x?.fulldayPrice ?? x?.close?.at?.(-1), prev: x?.chartPreviousClose ?? x?.previousClose, chg: x?.fulldayChangePercent, t: x?.timestamp?.at?.(-1) };
      return send(200, out, 30);
    }
    if (f === 'search') {
      const q = (u.searchParams.get('q') || '').slice(0, 40);
      if (!q.trim()) return send(400, { error: 'bad-request' });
      const r = await yahoo(`/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=20&newsCount=0&listsCount=0`, 3600e3);
      if (r.status !== 200) return send(r.status, { error: 'upstream' });
      const j = JSON.parse(r.body);
      const out = (j.quotes || []).filter((x: any) => x.symbol && ['EQUITY', 'ETF', 'INDEX', 'MUTUALFUND'].includes(x.quoteType) && !/-USD$/.test(x.symbol))
        .map((x: any) => ({ s: x.symbol, n: x.shortname || x.longname || x.symbol, ex: x.exchange, ty: x.quoteType }));
      return send(200, out, 3600);
    }
    return send(404, { error: 'not-found' });
  } catch (e) {
    return send(502, { error: 'upstream', message: String((e as Error).message || e).slice(0, 200) });
  }
});
