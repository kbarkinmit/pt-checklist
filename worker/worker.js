// PT reminder server: stores push subscriptions, the phone's time zone and today's status,
// and every hour sends a reminder at 8am, noon and 8pm (phone's local time) if today isn't done.
const TZ = 'America/New_York';
const HOURS = [8, 12, 20];
const END = '2027-01-31';
const PUB = 'BMaQ28YPYCdtV2u8VOlDEHu282PKn_ln5GlSy2teiLcMgmi-MXW7otDogCYg-AU5bGBtJdx4lM2WaK9WlIrjVlw';
const SUBJECT = 'https://kbarkinmit.github.io/pt-checklist/';
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;
const CORS = {
  'Access-Control-Allow-Origin': 'https://kbarkinmit.github.io',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', ...CORS } });

function local(now = new Date(), tz = TZ) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
}

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = async s => b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).slice(0, 24);

async function vapid(endpoint, env) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const enc = o => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const body = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({
    aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT,
  });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body));
  return `vapid t=${body}.${b64u(sig)}, k=${PUB}`;
}

async function remind(env, force = false) {
  const { date, hour } = local(new Date(), (await env.PT.get('tz')) || TZ);
  if (!force && (!HOURS.includes(hour) || date > END)) return 'not a reminder hour';
  if (!force && (await env.PT.get('done:' + date)) === '1') return 'already done';
  const list = await env.PT.list({ prefix: 'sub:' });
  let sent = 0;
  for (const k of list.keys) {
    const sub = JSON.parse(await env.PT.get(k.name));
    const r = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { Authorization: await vapid(sub.endpoint, env), TTL: '3600', Urgency: 'high', 'Content-Length': '0' },
    });
    if (r.status === 404 || r.status === 410) await env.PT.delete(k.name);
    else if (r.ok) sent++;
  }
  return `sent ${sent}`;
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const path = new URL(req.url).pathname;
    if (req.method !== 'POST') return json({ ok: true, now: local(new Date(), (await env.PT.get('tz')) || TZ) });
    let b;
    try { b = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
    if (typeof b.tz === 'string' && b.tz.length < 64) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: b.tz }); await env.PT.put('tz', b.tz); } catch {}
    }

    if (path === '/subscribe') {
      let host;
      try { host = new URL(b.endpoint).hostname; } catch { return json({ error: 'bad endpoint' }, 400); }
      if (!PUSH_HOSTS.test(host)) return json({ error: 'unknown push service' }, 400);
      await env.PT.put('sub:' + await sha(b.endpoint), JSON.stringify({ endpoint: b.endpoint }));
      return json({ ok: true });
    }
    if (path === '/status') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return json({ error: 'bad date' }, 400);
      if (b.complete) await env.PT.put('done:' + b.date, '1', { expirationTtl: 3 * 86400 });
      else await env.PT.delete('done:' + b.date);
      return json({ ok: true });
    }
    if (path === '/test') return json({ result: await remind(env, true) });
    return json({ error: 'not found' }, 404);
  },
  async scheduled(_e, env, ctx) {
    ctx.waitUntil(remind(env));
  },
};
