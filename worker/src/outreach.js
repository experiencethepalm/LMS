// Team outreach: add clients by hand or in bulk, and send them the project brief on WhatsApp (via Wati).
import { pushLead } from './crm.js';
import { apiLog } from './apilog.js';
import { PROJECTS, DEFAULT_PROJECT, touchProject } from './projects.js';
import { json, bad, now, clean, readJson, normalisePhone, waNumber, newShareId } from './lib.js';

const WA_KEYS = ['wa_brief_template', 'wa_brief_name_param', 'wa_brief_link_param'];

async function staffName(env, code) {
  return (await env.DB.prepare('SELECT name FROM salespeople WHERE code=?').bind(code).first())?.name || code;
}

async function pickAssignee(env, me, value) {
  if (me.role !== 'super_admin') return me.code;               // sales add clients for themselves
  const v = clean(value, 16);
  if (!v) return null;
  const u = await env.DB.prepare("SELECT code FROM salespeople WHERE code=? AND active=1 AND COALESCE(role,'sales') IN ('sales','super_admin')").bind(v).first();
  return u?.code || null;
}

// One or many clients. Name and WhatsApp number are required; email, notes and source are optional.
// Numbers already in the list are skipped (never overwritten).
export async function addLeads(request, env, me, log, ctx) {
  const b = await readJson(request);
  const rows = (Array.isArray(b.leads) ? b.leads : [b]).slice(0, 500);
  if (!rows.length) return bad('Nothing to add.');
  const assigned = await pickAssignee(env, me, b.assigned_to);
  // Optional: the client came through a channel partner (credited to them, and tagged to them in the CRM)
  const cps = {};
  const partnerOf = async (v) => {
    const c = clean(v, 16).toUpperCase(); if (!c) return null;
    if (!(c in cps)) cps[c] = (await env.DB.prepare("SELECT code FROM salespeople WHERE code=? AND role='channel_partner' AND active=1").bind(c).first())?.code || null;
    return cps[c];
  };
  const by = await staffName(env, me.code);
  const t = now();
  const created = [], existing = [], invalid = [], seen = new Set();
  for (const [i, r] of rows.entries()) {
    const name = clean(r.name, 80), phone = normalisePhone(r.phone);
    if (!name || !phone) { invalid.push({ row: i + 1, name: name || '', phone: clean(r.phone, 20), reason: !name ? 'Name missing' : 'Not a valid mobile number (foreign numbers need + and the country code)' }); continue; }
    if (seen.has(phone)) { invalid.push({ row: i + 1, name, phone, reason: 'Same number twice in this list' }); continue; }
    seen.add(phone);
    const ex = await env.DB.prepare('SELECT id, name FROM leads WHERE phone=?').bind(phone).first();
    if (ex) { existing.push({ row: i + 1, id: ex.id, name: ex.name, phone }); continue; }
    const cp = await partnerOf(r.partner || b.partner);
    if ((r.partner || b.partner) && !cp) { invalid.push({ row: i + 1, name, phone, reason: 'Channel partner not found' }); continue; }
    const res = await env.DB.prepare(
      'INSERT INTO leads (phone, name, email, source, notes, assigned_to, first_ref, last_ref, share_id, invite_id, added_by, created_at, last_seen, sessions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0)'
    ).bind(phone, name, clean(r.email, 120) || null, clean(r.source, 80) || 'Manual', clean(r.notes, 1000) || null,
      assigned, cp || assigned, cp || assigned, newShareId(), newShareId(), me.code, t, t).run();
    const id = res.meta.last_row_id;
    await touchProject(env, id, PROJECTS[b.project] ? b.project : DEFAULT_PROJECT, cp || assigned, t);
    await env.DB.prepare('INSERT INTO events (lead_id, type, target, value, ts) VALUES (?,?,?,?,?)').bind(id, 'staff_added', by, 0, t).run();
    created.push({ id, name, phone });
  }
  if (created.length) await log(env, me, 'add_lead', 'lead', created.length === 1 ? created[0].id : null, created.length === 1 ? 'Added a client' : `Imported ${created.length} clients`);
  // When automatic CRM sending is on, new team-added clients go to the CRM too (in the background)
  if (created.length && ctx?.waitUntil) ctx.waitUntil((async () => { for (const c of created) await pushLead(env, c.id).catch(() => {}); })());
  return json({ ok: true, created, existing, invalid });
}

async function waSettingsRaw(env) {
  const rows = (await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${WA_KEYS.map(() => '?').join(',')})`).bind(...WA_KEYS).all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { template: m.wa_brief_template || '', nameParam: m.wa_brief_name_param || 'name', linkParam: m.wa_brief_link_param || 'link' };
}

export async function waSettings(env) {
  const stats = await env.DB.prepare('SELECT COUNT(*) n FROM leads WHERE wa_sent_at IS NOT NULL').first();
  return json({ ok: true, wa: { ...(await waSettingsRaw(env)), sent: stats.n } });
}

export async function saveWaSettings(request, env, me) {
  const b = await readJson(request);
  const t = now();
  const put = (k, v) => env.DB.prepare('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by').bind(k, v, t, me.code).run();
  if (typeof b.template === 'string') await put('wa_brief_template', clean(b.template, 120).replace(/\s+/g, '_'));
  if (typeof b.nameParam === 'string') await put('wa_brief_name_param', clean(b.nameParam, 40) || 'name');
  if (typeof b.linkParam === 'string') await put('wa_brief_link_param', clean(b.linkParam, 40) || 'link');
  return waSettings(env);
}

// Sends the approved Wati template with the client's first name and their personal page link.
export async function sendBrief(env, me, leadId) {
  const s = await waSettingsRaw(env);
  if (!s.template) return { ok: false, skipped: 'WhatsApp message not set up yet' };
  const l = await env.DB.prepare('SELECT id, name, phone, invite_id FROM leads WHERE id=?').bind(leadId).first();
  if (!l) return { ok: false, skipped: 'Client not found' };
  let invite = l.invite_id;
  if (!invite) { invite = newShareId(); await env.DB.prepare('UPDATE leads SET invite_id=? WHERE id=?').bind(invite, l.id).run(); }
  const link = `${env.SITE_URL || 'https://unity.thepalm.in/'}?i=${invite}`;
  const first = String(l.name || '').trim().split(/\s+/)[0] || 'there';

  if ((env.OTP_PROVIDER || 'dev').toLowerCase() === 'dev') {
    // local testing: nothing is sent
  } else {
    const base = String(env.WATI_API_ENDPOINT || 'https://live-mt-server.wati.io').replace(/\/api\/ext\/v3.*$/, '').replace(/\/+$/, '');
    const token = String(env.WATI_ACCESS_TOKEN || '').replace(/^Bearer\s+/i, '');
    let text = '', st = null; const t0 = Date.now();
    const payload = { template_name: s.template, broadcast_name: `unity_brief_${new Date().toISOString().slice(0, 10)}`, recipients: [{ phone_number: waNumber(l.phone), custom_params: [{ name: s.nameParam, value: first }, { name: s.linkParam, value: link }] }] };
    const record = () => apiLog(env, { direction: 'out', service: 'Wati (project brief)', url: '/api/ext/v3/messageTemplates/send', leadId: l.id, request: payload, status: st, response: text, ms: Date.now() - t0 });
    try {
      const res = await fetch(`${base}/api/ext/v3/messageTemplates/send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      text = await res.text(); st = res.status; await record();
      let d = {}; try { d = JSON.parse(text); } catch {}
      const errs = (d.recipients || []).flatMap((r) => r.errors || []);
      if (!res.ok || d.success === false || d.result === false || errs.length) {
        return { ok: false, status: 'failed', message: clean(`Wati: ${d.error || d.info || d.message || errs.join('; ') || `HTTP ${res.status}`}`, 200) };
      }
    } catch (e) { text = String(e.message || e); await record(); return { ok: false, status: 'failed', message: clean(`Could not reach Wati: ${e.message || e}`, 200) }; }
  }
  const t = now();
  const by = await staffName(env, me.code);
  await env.DB.prepare('UPDATE leads SET wa_sent_at=? WHERE id=?').bind(t, l.id).run();
  await env.DB.prepare('INSERT INTO events (lead_id, type, target, value, ts) VALUES (?,?,?,?,?)').bind(l.id, 'wa_brief', by, 0, t).run();
  return { ok: true, status: 'sent' };
}
