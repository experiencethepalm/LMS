// Debug console: every call to / from outside systems (Reecosys, Wati), kept for super admins.
import { now } from './lib.js';

const mask = (v) => (typeof v === 'string' && v.length > 8 ? `${v.slice(0, 4)}…${v.slice(-4)}` : '••••');
const cut = (v, n = 4000) => { const s = typeof v === 'string' ? v : JSON.stringify(v ?? ''); return s.length > n ? `${s.slice(0, n)}…` : s; };

export async function apiLog(env, r) {
  try {
    await env.DB.prepare('INSERT INTO api_log (ts, direction, service, method, url, request, status, response, ms, lead_id) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .bind(now(), r.direction, r.service, r.method || 'POST', cut(r.url, 300), cut(r.request), r.status ?? null, cut(r.response), r.ms ?? null, r.leadId ?? null).run();
    if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM api_log WHERE id < (SELECT MAX(id) - 3000 FROM api_log)').run();
  } catch (e) { console.error('api_log', e); }
}
export const maskKey = mask;

// Wraps the inbound CRM API so each call (body + our reply) is recorded
export async function loggedInbound(request, handler) {
  const t0 = Date.now();
  let body = '';
  try { body = await request.clone().text(); } catch {}
  const res = await handler();
  let out = '';
  try { out = await res.clone().text(); } catch {}
  const auth = request.headers.get('authorization') || '';
  return { res, entry: { direction: 'in', service: 'Reecosys → us', method: request.method, url: new URL(request.url).pathname + new URL(request.url).search, request: { auth: auth ? `${auth.split(' ')[0]} ${mask(auth.split(' ').pop())}` : '(none)', body: body.slice(0, 3000) }, status: res.status, response: out, ms: Date.now() - t0 } };
}

export async function listLog(env, url) {
  const svc = url.searchParams.get('service') || '';
  const q = (url.searchParams.get('q') || '').trim();
  const before = Number(url.searchParams.get('before')) || 0;
  const where = [], args = [];
  if (svc) { where.push('service = ?'); args.push(svc); }
  if (q) { where.push('(request LIKE ? OR response LIKE ? OR CAST(lead_id AS TEXT) = ?)'); args.push(`%${q}%`, `%${q}%`, q); }
  if (before) { where.push('id < ?'); args.push(before); }
  const rows = (await env.DB.prepare(`SELECT a.*, l.name AS lead_name FROM api_log a LEFT JOIN leads l ON l.id = a.lead_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 50`).bind(...args).all()).results;
  return new Response(JSON.stringify({ ok: true, rows }), { headers: { 'content-type': 'application/json' } });
}
