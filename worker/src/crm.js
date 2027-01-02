import { PROJECTS, touchProject } from './projects.js';
import { apiLog, maskKey } from './apilog.js';
import { projectFrom, queueIntro } from './auto-messages.js';
// CRM integration: the CRM pushes leads in, gets back a personal project-page link,
// and can look up that link again later. Leads keep the CRM's own lead ID (crm_id). No engagement data goes back to the CRM.
import { json, bad, now, sha256, clean, readJson, normalisePhone, showPhone, splitPhone, newShareId } from './lib.js';


function apiKeyFrom(request) {
  const h = request.headers.get('authorization') || '';
  if (/^bearer\s+/i.test(h)) return h.replace(/^bearer\s+/i, '').trim();
  return (request.headers.get('x-api-key') || '').trim();
}

export async function checkKey(request, env) {
  const key = apiKeyFrom(request);
  if (!key.startsWith('plms_')) return null;
  const row = await env.DB.prepare('SELECT * FROM api_keys WHERE key_hash=? AND active=1').bind(await sha256(key)).first();
  if (!row) return null;
  await env.DB.prepare('UPDATE api_keys SET last_used=? WHERE id=?').bind(now(), row.id).run();
  return row;
}

const inviteLink = (env, lead) => `${env.SITE_URL || ''}?i=${lead.invite_id}`;

async function salesFrom(env, value) {
  const v = clean(value, 60);
  if (!v) return null;
  const phone = normalisePhone(v);
  const row = phone
    ? await env.DB.prepare("SELECT code FROM salespeople WHERE phone=? AND role IN ('sales','super_admin') AND active=1").bind(phone).first()
    : await env.DB.prepare("SELECT code FROM salespeople WHERE (code=? OR lower(name)=lower(?)) AND role IN ('sales','super_admin') AND active=1").bind(v, v).first();
  return row?.code || null;
}

// What the CRM gets back: only the mapping and the personal link — no engagement data
const reply = (env, l) => ({ crm_id: l.crm_id, lead_id: l.id, link: inviteLink(env, l) });

export async function crmRoute(request, env, url, p, m) {
  const key = await checkKey(request, env);
  if (!key) return bad('Invalid or missing API key. Send it as "Authorization: Bearer plms_…".', 401);

  if (p === '/api/crm/leads' && m === 'POST') return upsertLead(request, env, key);
  const one = p.match(/^\/api\/crm\/leads\/([^/]+)$/);
  if (one && m === 'GET') return getLead(env, decodeURIComponent(one[1]));
  if (p === '/api/crm/channel-partners' && m === 'POST') return upsertPartner(request, env, key);
  const cp = p.match(/^\/api\/crm\/channel-partners\/([^/]+)$/);
  if (cp && m === 'GET') return getPartner(env, decodeURIComponent(cp[1]));
  return bad('Not found', 404);
}

// ---------- Channel partners created in the CRM ----------
const pick = (b, ...keys) => { for (const k of keys) if (b[k] !== undefined && b[k] !== null && String(b[k]).trim() !== '') return b[k]; return ''; };
const partnerOut = (env, u, result) => ({
  ok: true, result, cp_id: u.crm_cp_id, cp_code: u.crm_cp_code, partner_code: u.code, name: u.name,
  contact_no: u.phone ? showPhone(u.phone) : null, active: !!u.active, share_link: u.share_id ? `${env.SITE_URL || ''}?r=${u.share_id}` : null,
});

async function upsertPartner(request, env, key) {
  const b = await readJson(request);
  const cpId = clean(pick(b, 'cp_id', 'id', 'channel_partner_id'), 40);
  const name = clean(pick(b, 'name', 'cp_name', 'channel_partner_name'), 80);
  const rawPhone = pick(b, 'contact_no', 'channel_partner_contact_no', 'phone', 'mobile');
  const phone = normalisePhone(rawPhone);
  if (!cpId) return bad('cp_id is required (the channel partner ID in your CRM, e.g. C234095).');
  if (!name) return bad('name is required.');
  if (rawPhone && !phone) return bad('contact_no must be a valid mobile number, e.g. +91 9664847418 (foreign numbers need + and the country code).');
  const f = {
    code: clean(pick(b, 'cp_code', 'code'), 40) || null,
    email: clean(pick(b, 'email', 'email_address'), 120) || null,
    company: clean(pick(b, 'company_name', 'company', 'firm'), 120).replace(/^-+$/, '') || null,
    companyId: clean(pick(b, 'company_id'), 40) || null,
  };
  const active = b.active === undefined || b.active === null || b.active === '' ? null : (/^(0|false|no|inactive)$/i.test(String(b.active)) ? 0 : 1);

  const byCrm = await env.DB.prepare('SELECT * FROM salespeople WHERE crm_cp_id=?').bind(cpId).first();
  const byPhone = phone ? await env.DB.prepare('SELECT * FROM salespeople WHERE phone=?').bind(phone).first() : null;
  let code, result;
  if (byCrm) {
    // phone moves only if it isn't someone else's
    const newPhone = phone && (!byPhone || byPhone.code === byCrm.code) ? phone : byCrm.phone;
    await env.DB.prepare('UPDATE salespeople SET name=?, phone=?, email=COALESCE(?,email), company=COALESCE(?,company), crm_cp_code=COALESCE(?,crm_cp_code), crm_company_id=COALESCE(?,crm_company_id), active=COALESCE(?,active) WHERE code=?')
      .bind(name, newPhone, f.email, f.company, f.code, f.companyId, active, byCrm.code).run();
    code = byCrm.code; result = 'updated';
  } else if (byPhone) {
    if ((byPhone.role || 'sales') !== 'channel_partner') return json({ ok: false, error: 'phone_belongs_to_team', message: 'This number belongs to a team member, not a channel partner.' }, 409);
    if (byPhone.crm_cp_id && byPhone.crm_cp_id !== cpId) return json({ ok: false, error: 'phone_already_mapped', message: 'This number already belongs to another CRM channel partner.', mapped_cp_id: byPhone.crm_cp_id }, 409);
    await env.DB.prepare('UPDATE salespeople SET crm_cp_id=?, crm_cp_code=COALESCE(?,crm_cp_code), crm_company_id=COALESCE(?,crm_company_id), email=COALESCE(email,?), company=COALESCE(company,?), active=COALESCE(?,active) WHERE code=?')
      .bind(cpId, f.code, f.companyId, f.email, f.company, active, byPhone.code).run();
    code = byPhone.code; result = 'linked';
  } else {
    for (let i = 0; i < 5; i++) {
      code = 'CP' + newShareId().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
      if (!(await env.DB.prepare('SELECT 1 FROM salespeople WHERE code=?').bind(code).first())) break;
    }
    await env.DB.prepare("INSERT INTO salespeople (code, name, phone, role, company, active, share_id, created_by, created_at, email, crm_cp_id, crm_cp_code, crm_company_id) VALUES (?,?,?,'channel_partner',?,?,?,?,?,?,?,?,?)")
      .bind(code, name, phone, f.company, active ?? 1, newShareId(), `crm:${key.name}`.slice(0, 40), now(), f.email, cpId, f.code, f.companyId).run();
    result = 'created';
  }
  const u = await env.DB.prepare('SELECT * FROM salespeople WHERE code=?').bind(code).first();
  return json(partnerOut(env, u, result), result === 'created' ? 201 : 200);
}

async function getPartner(env, cpId) {
  const u = await env.DB.prepare('SELECT * FROM salespeople WHERE crm_cp_id=?').bind(cpId).first();
  if (!u) return json({ ok: false, error: 'not_registered', message: 'No channel partner with this cp_id yet.' }, 404);
  return json(partnerOut(env, u, 'found'));
}

async function upsertLead(request, env, key) {
  const b = await readJson(request);
  const crmId = clean(b.crm_id ?? b.lead_id ?? b.id, 80);
  const name = clean(b.name, 80);
  const phone = normalisePhone(b.phone ?? b.mobile);
  if (!crmId) return bad('crm_id is required.');
  if (!name) return bad('name is required.');
  if (!phone) return bad('phone must be a valid 10-digit Indian mobile number, or a foreign number with + and the country code.');
  const email = clean(b.email, 120) || null;
  const source = clean(b.source, 80) || 'CRM';
  const notes = clean(b.notes, 1000) || null;
  const assigned = await salesFrom(env, b.assigned_to);
  const project = projectFrom(pick(b, 'project', 'project_name'));   // unity | altezza | null
  const t = now();

  const byCrm = await env.DB.prepare('SELECT * FROM leads WHERE crm_id=?').bind(crmId).first();
  const byPhone = await env.DB.prepare('SELECT * FROM leads WHERE phone=?').bind(phone).first();
  let lead, result;

  if (byCrm) {
    // Same CRM lead sent again: refresh contact details (phone only if it isn't someone else's)
    const newPhone = !byPhone || byPhone.id === byCrm.id ? phone : byCrm.phone;
    await env.DB.prepare('UPDATE leads SET name=?, phone=?, email=COALESCE(?,email), assigned_to=COALESCE(assigned_to,?), invite_id=COALESCE(invite_id,?) WHERE id=?')
      .bind(name, newPhone, email, assigned, newShareId(), byCrm.id).run();
    lead = await env.DB.prepare('SELECT * FROM leads WHERE id=?').bind(byCrm.id).first();
    result = { result: 'updated' };
  } else if (byPhone) {
    if (byPhone.crm_id && byPhone.crm_id !== crmId) {
      // The number is already mapped to a different CRM lead — don't break that mapping
      return json({ ok: false, error: 'phone_already_mapped', message: 'This phone number already belongs to another CRM lead.', mapped_crm_id: byPhone.crm_id }, 409);
    }
    await env.DB.prepare('UPDATE leads SET crm_id=?, email=COALESCE(email,?), assigned_to=COALESCE(assigned_to,?), invite_id=COALESCE(invite_id,?) WHERE id=?')
      .bind(crmId, email, assigned, newShareId(), byPhone.id).run();
    lead = await env.DB.prepare('SELECT * FROM leads WHERE id=?').bind(byPhone.id).first();
    result = { result: 'linked' };
  } else {
    const r = await env.DB.prepare(
      'INSERT INTO leads (phone, name, email, crm_id, source, notes, assigned_to, first_ref, last_ref, share_id, invite_id, created_at, last_seen, sessions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0)'
    ).bind(phone, name, email, crmId, source, notes, assigned, assigned, assigned, newShareId(), newShareId(), t, t).run();
    lead = await env.DB.prepare('SELECT * FROM leads WHERE id=?').bind(r.meta.last_row_id).first();
    result = { result: 'created' };
    await env.DB.prepare('INSERT INTO events (lead_id, type, target, value, ts) VALUES (?,?,?,?,?)').bind(lead.id, 'crm_created', key.name, 0, t).run();
  }
  if (project) await touchProject(env, lead.id, project, null, t);
  // New portal leads get one introduction. A lead sent again within a day counts, in case the project came with the second call.
  if (result.result === 'created' || (result.result === 'updated' && lead.created_at > t - 86400)) {
    await queueIntro(env, lead, b.source, project).catch((e) => console.error('intro', e));
  }
  return json({ ok: true, ...result, ...reply(env, lead) }, result.result === 'created' ? 201 : 200);
}

// Look up the link for a CRM lead that is already registered here
async function getLead(env, crmId) {
  const l = await env.DB.prepare('SELECT id, crm_id, invite_id FROM leads WHERE crm_id=?').bind(crmId).first();
  if (!l) return json({ ok: false, error: 'not_registered', message: 'No lead with this crm_id.' }, 404);
  return json({ ok: true, ...reply(env, l) });
}

// Public: someone opened their personal link (?i=…). Returns only the first name, to greet them and prefill the form.
export async function inviteOpen(request, env) {
  const b = await readJson(request);
  const id = clean(b.invite, 16);
  if (!/^[a-z0-9]{6}$/.test(id)) return json({ ok: false });
  const l = await env.DB.prepare('SELECT id, name, verified_at FROM leads WHERE invite_id=?').bind(id).first();
  if (!l) return json({ ok: false });
  const t = now();
  const recent = await env.DB.prepare("SELECT 1 FROM events WHERE lead_id=? AND type='invite_open' AND ts>?").bind(l.id, t - 1800).first();
  if (!recent) await env.DB.prepare('INSERT INTO events (lead_id, type, target, value, ts) VALUES (?,?,?,?,?)').bind(l.id, 'invite_open', '', 0, t).run();
  return json({ ok: true, firstName: String(l.name || '').split(' ')[0] });
}

// ---------- API keys (super admin) ----------
export async function listKeys(env) {
  const keys = (await env.DB.prepare('SELECT k.id, k.name, k.prefix, k.created_at, k.last_used, k.active, s.name AS created_by_name FROM api_keys k LEFT JOIN salespeople s ON s.code=k.created_by ORDER BY k.created_at DESC').all()).results;
  const linked = (await env.DB.prepare('SELECT COUNT(*) n FROM leads WHERE crm_id IS NOT NULL').first()).n;
  return json({ keys, linked, endpoint: '/api/crm/leads' });
}

export async function createKey(request, env, me) {
  const b = await readJson(request);
  const name = clean(b.name, 60) || 'CRM';
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = 'plms_' + [...bytes].map((x) => x.toString(16).padStart(2, '0')).join('');
  await env.DB.prepare('INSERT INTO api_keys (name, key_hash, prefix, created_by, created_at, active) VALUES (?,?,?,?,?,1)')
    .bind(name, await sha256(key), key.slice(0, 10), me.code, now()).run();
  return json({ ok: true, key, name });
}

export async function revokeKey(env, id) {
  await env.DB.prepare('UPDATE api_keys SET active=0 WHERE id=?').bind(id).run();
  return json({ ok: true });
}


// ---------- Outbound: send verified website leads into the Reecosys CRM ----------
const PUSH_URL = 'https://www.reecosys.com/api/Services/LeadNew';
const PUSH_KEYS = ['push_api_key', 'push_project', 'push_sub_source', 'push_auto', 'push_cp_field', 'push_cp_value'];

async function getPush(env) {
  const rows = (await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${PUSH_KEYS.map(() => '?').join(',')})`).bind(...PUSH_KEYS).all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { key: m.push_api_key || '', project: m.push_project || '', subSource: m.push_sub_source || 'Unity Website', enabled: m.push_auto !== '0',   // automatic by default
    cpField: m.push_cp_field ?? 'channel_partner_contact_no', cpValue: m.push_cp_value || 'phone' };
}

export async function pushSettings(env) {
  const s = await getPush(env);
  const stats = (await env.DB.prepare("SELECT crm_push_status st, COUNT(*) n FROM leads WHERE crm_push_status IS NOT NULL GROUP BY crm_push_status").all()).results;
  return json({ ok: true, push: { keySet: !!s.key, keyHint: s.key ? s.key.slice(-4) : '', project: s.project, subSource: s.subSource, enabled: s.enabled, cpField: s.cpField, cpValue: s.cpValue,
    cpLinked: (await env.DB.prepare("SELECT COUNT(*) n FROM salespeople WHERE role='channel_partner' AND crm_cp_id IS NOT NULL").first()).n, stats: Object.fromEntries(stats.map((r) => [r.st, r.n])) } });
}

export async function savePushSettings(request, env, me) {
  const b = await readJson(request);
  const t = now();
  const put = (k, v) => env.DB.prepare('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by').bind(k, v, t, me.code).run();
  if (typeof b.apiKey === 'string' && b.apiKey.trim()) await put('push_api_key', clean(b.apiKey, 200));
  if (typeof b.project === 'string') await put('push_project', clean(b.project, 120));
  if (typeof b.subSource === 'string') await put('push_sub_source', clean(b.subSource, 80) || 'Unity Website');
  if (typeof b.enabled === 'boolean') await put('push_auto', b.enabled ? '1' : '0');
  if (typeof b.cpField === 'string') await put('push_cp_field', clean(b.cpField, 60));
  if (['phone', 'id', 'code', 'company'].includes(b.cpValue)) await put('push_cp_value', b.cpValue);
  return pushSettings(env);
}

// Sends one lead. Skips leads that came from the CRM, team/test entries and leads already sent (unless force).
export async function pushLead(env, leadId, force = false, again = false) {
  const s = await getPush(env);
  if (!s.key || !s.project) return { ok: false, skipped: 'Connection not set up yet' };
  if (!s.enabled && !force) return { ok: false, skipped: 'Sending is switched off' };
  const l = await env.DB.prepare(`SELECT l.*, sp.name AS src_name, sp.role AS src_role, sp.company AS src_company, sp.crm_cp_id AS src_cp_id, sp.crm_cp_code AS src_cp_code, sp.crm_company_id AS src_cp_company, sp.phone AS src_cp_phone, rb.name AS ref_name, ab.name AS added_name,
      (COALESCE(l.internal,0)=1 OR (COALESCE(l.internal,0)=0 AND l.phone IN (SELECT phone FROM salespeople WHERE COALESCE(phone,'')!=''))) AS is_internal
    FROM leads l LEFT JOIN salespeople sp ON sp.code = l.first_ref LEFT JOIN leads rb ON rb.id = l.referred_by LEFT JOIN salespeople ab ON ab.code = l.added_by WHERE l.id=?`).bind(leadId).first();
  if (!l) return { ok: false, skipped: 'Client not found' };
  if (l.crm_id && !again) return { ok: true, skipped: `Already in the CRM (Lead ID ${l.crm_id})`, crmId: l.crm_id };
  if (l.is_internal) return { ok: false, skipped: 'Team / test entry' };
  if (!l.verified_at && !l.added_by) return { ok: false, skipped: 'Not verified yet' };
  if (l.crm_push_status === 'sent' && !force) return { ok: true, skipped: 'Already sent' };

  // Which project's page the client first came through decides the CRM project
  const lp = await env.DB.prepare('SELECT project FROM lead_projects WHERE lead_id=? ORDER BY first_at LIMIT 1').bind(leadId).first().catch(() => null);
  const proj = lp?.project || 'unity';
  const per = proj === 'unity' ? null : (await env.DB.prepare("SELECT key, value FROM settings WHERE key IN (?, ?)").bind(`push_project_${proj}`, `push_sub_source_${proj}`).all()).results.reduce((m, r) => ((m[r.key] = r.value), m), {});
  const projectName = proj === 'unity' ? s.project : per[`push_project_${proj}`] || PROJECTS[proj]?.crmName || s.project;
  const subSource = proj === 'unity' ? s.subSource : per[`push_sub_source_${proj}`] || `${PROJECTS[proj]?.crmName || proj} Website`;
  const host = (PROJECTS[proj]?.site || 'https://unity.thepalm.in/').replace(/^https:\/\/|\/$/g, '');
  const [srcName, srcCampaign] = String(l.source || '').split('/');
  const via = l.src_role === 'channel_partner' ? `Channel partner: ${l.src_name}${l.src_company ? ` (${l.src_company})` : ''}`
    : l.ref_name ? `Shared by client: ${l.ref_name}`
    : l.gclid ? 'Google Ads'
    : l.src_name ? `Team link: ${l.src_name}`
    : l.source ? `Source: ${l.source}` : 'Direct visit';
  const tel = splitPhone(l.phone);
  const body = new URLSearchParams({
    full_name: l.name,
    email_address: l.email || '',
    contact_no: tel.national,
    country_code: tel.code,
    project_name: projectName,
    sub_source: subSource,
    remarks: [l.verified_at ? `Verified on WhatsApp at ${host}` : `Added by ${l.added_name || 'the team'} in the Unity dashboard`, l.verified_at || !l.added_by || l.src_role === 'channel_partner' ? via : '', l.notes && l.added_by ? `Notes: ${String(l.notes).slice(0, 300)}` : '', l.profession ? `Profession: ${l.profession}` : ''].filter(Boolean).join(' · '),
    utm_source: l.gclid ? 'Google Ads' : l.src_role === 'channel_partner' ? l.src_name : srcName || host,
    utm_campaign: srcCampaign || '',
    utm_gclid: l.gclid || '',
  });
  // Tag the lead to the same channel partner in Reecosys
  const cpVal = l.src_role === 'channel_partner' ? ({ phone: l.src_cp_phone ? splitPhone(l.src_cp_phone).national : '', id: l.src_cp_id, code: l.src_cp_code, company: l.src_cp_company }[s.cpValue] || '') : '';
  if (s.cpField && cpVal) {
    body.set(s.cpField, cpVal);
    // Reecosys wants the CP number as 10 digits plus a separate country code
    if (s.cpValue === 'phone') body.set(s.cpField.replace(/contact_no$/, 'country_code') === s.cpField ? `${s.cpField}_country_code` : s.cpField.replace(/contact_no$/, 'country_code'), splitPhone(l.src_cp_phone).code);
  }
  let status = 'failed', msg = '', crmId = '';
  const t0 = Date.now(); let httpStatus = null, text = '';
  try {
    const r = await fetch(env.CRM_PUSH_URL_TEST || PUSH_URL, { method: 'POST', headers: { Authorization: `api_key ${s.key}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(12000) });
    httpStatus = r.status;
    text = (await r.text()).trim();
    let d = {}; try { d = JSON.parse(text); } catch { d = { message: text.slice(0, 200) }; }
    msg = clean(d.message || `HTTP ${r.status}`, 200);
    if (Number(d.success) === 1) { status = 'sent'; crmId = findLeadId(d); }
  } catch (e) { msg = clean(`Could not reach the CRM: ${e.message || e}`, 200); text = msg; }
  await apiLog(env, { direction: 'out', service: 'Reecosys (lead push)', url: PUSH_URL, leadId,
    request: { auth: `api_key ${maskKey(s.key)}`, ...Object.fromEntries(body) }, status: httpStatus, response: text, ms: Date.now() - t0 });
  await env.DB.prepare('UPDATE leads SET crm_push_status=?, crm_push_at=?, crm_push_msg=? WHERE id=?').bind(status, now(), msg, leadId).run();
  if (crmId) {
    // keep the CRM's Lead ID on our lead, unless another lead already holds it
    const other = await env.DB.prepare('SELECT id FROM leads WHERE crm_id=? AND id!=?').bind(crmId, leadId).first();
    if (other) { msg = clean(`${msg} · CRM Lead ID ${crmId} already belongs to client #${other.id}`, 200); crmId = ''; await env.DB.prepare('UPDATE leads SET crm_push_msg=? WHERE id=?').bind(msg, leadId).run(); }
    else await env.DB.prepare('UPDATE leads SET crm_id=? WHERE id=?').bind(crmId, leadId).run();
  }
  return { ok: status === 'sent', status, message: msg, crmId };
}

// Reecosys returns the new lead's ID in the response; accept the usual spellings wherever it sits.
function findLeadId(d, depth = 0) {
  if (!d || typeof d !== 'object' || depth > 4) return '';
  for (const [k, v] of Object.entries(d)) {
    if (/^lead_?id$/i.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v).trim()) return clean(String(v), 80);
  }
  for (const v of Object.values(d)) { const f = findLeadId(v, depth + 1); if (f) return f; }
  return '';
}

// Safety net (runs every 10 minutes): any recent client that should be in the CRM but hasn't been sent yet.
// Failed sends are not retried automatically — fix the cause, then use "Push to CRM".
export async function pushPending(env) {
  const s = await getPush(env);
  if (!s.enabled || !s.key || !s.project) return;
  const rows = (await env.DB.prepare(
    `SELECT l.id FROM leads l WHERE l.crm_id IS NULL AND l.crm_push_status IS NULL AND (l.verified_at IS NOT NULL OR l.added_by IS NOT NULL)
       AND l.created_at > ? AND NOT (COALESCE(l.internal,0)=1 OR (COALESCE(l.internal,0)=0 AND l.phone IN (SELECT phone FROM salespeople WHERE COALESCE(phone,'')!='')))
       ORDER BY l.created_at LIMIT 25`).bind(now() - 3 * 86400).all()).results;
  for (const r of rows) await pushLead(env, r.id).catch(() => {});
}
