// Automatic WhatsApp messages, the same for every client whatever their priority. Sent as approved Wati templates:
//   verified    about 10 minutes after someone verifies on a project page (once per project). Dropped if they
//               request a visit or a call before it goes, because that request gets its own message.
//   site_visit  straight after a site visit request
//   callback    straight after a call back request
//
// Setting wa_auto_mode: off | test | on (dashboard, CRM integration tab). "test" sends only to super admins + the AI test numbers.
// Nothing is queued for people the setting leaves out, so switching to "on" never sends a backlog.
import { json, bad, now, clean, normalisePhone, waNumber, showPhone, sha256, readJson } from './lib.js';
import { PROJECTS } from './projects.js';
import { apiLog } from './apilog.js';

const VERIFIED_DELAY = 300;     // the 10-minute cron picks it up 5 to 15 minutes after verifying
const TOO_LATE = 2 * 3600;      // a "you are verified" message this late would only confuse
const DAILY_LIMIT = 6;          // request messages per client per day
const TAP_WINDOW = 7 * 86400;   // buttons are ours for a week after the message

// Template names must match Wati exactly: unity_number_verified, altezza_visit_request ...
const TEMPLATES = { verified: 'number_verified', site_visit: 'visit_request', callback: 'callback_request' };
export const templateName = (project, kind) => `${project}_${TEMPLATES[kind]}`;

const SLOTS = { Morning: 'Morning, 10 am to 1 pm', Afternoon: 'Afternoon, 1 pm to 4 pm', Evening: 'Evening, 4 pm to 7 pm' };
export const slotText = (slot) => SLOTS[String(slot || '').split(' ')[0]] || clean(slot, 40) || 'Any time';
export function dateText(date) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? new Date(`${date}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime())) return 'To be decided';
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
}
export function firstName(name) {
  const w = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (/^(dr|mr|mrs|ms|shri|smt)\.?$/i.test(w[0] || '') && w[1]) return `${w[0]} ${w[1]}`;
  return w[0] || 'there';
}

async function settings(env) {
  const rows = (await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('wa_auto_mode','wa_ai_test_numbers')").all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { mode: ['off', 'test', 'on'].includes(m.wa_auto_mode) ? m.wa_auto_mode : 'test', testNumbers: m.wa_ai_test_numbers || '' };
}
function allowed(env, s, phone) {
  if (s.mode !== 'test') return s.mode === 'on';
  return `${env.SUPER_ADMIN_PHONES || ''},${s.testNumbers}`.split(',').map((x) => normalisePhone(x)).filter(Boolean).includes(phone);
}

// ---------- Queue ----------
export async function queueVerified(env, leadId, project) {
  const lead = await env.DB.prepare('SELECT id, name, phone FROM leads WHERE id=?').bind(leadId).first();
  if (!lead || !allowed(env, await settings(env), lead.phone)) return;
  const t = now();
  await env.DB.prepare(
    `INSERT INTO wa_auto (lead_id, project, kind, params, status, due_at, created_at)
     SELECT ?1,?2,'verified',?3,'pending',?4,?5 WHERE NOT EXISTS (SELECT 1 FROM wa_auto WHERE lead_id=?1 AND project=?2 AND kind='verified' AND status!='failed')`
  ).bind(leadId, project, JSON.stringify({ name: firstName(lead.name) }), t + VERIFIED_DELAY, t).run();
}

export async function sendRequestMessage(env, lead, project, kind, date, slot) {
  if (!allowed(env, await settings(env), lead.phone)) return;
  const t = now();
  const params = JSON.stringify({ name: firstName(lead.name), ...(kind === 'site_visit' ? { date: dateText(date) } : {}), time: slotText(slot) });
  await env.DB.prepare("UPDATE wa_auto SET status='skipped', error='They made a request first' WHERE lead_id=? AND project=? AND kind='verified' AND status='pending'").bind(lead.id, project).run();
  // A double tap on "Send request" gets one message, and nobody can trigger more than a few a day
  const r = await env.DB.prepare(
    `INSERT INTO wa_auto (lead_id, project, kind, params, status, due_at, created_at)
     SELECT ?1,?2,?3,?4,'sending',?5,?5 WHERE NOT EXISTS (SELECT 1 FROM wa_auto WHERE lead_id=?1 AND project=?2 AND kind=?3 AND params=?4 AND created_at>?5-600)
       AND (SELECT COUNT(*) FROM wa_auto WHERE lead_id=?1 AND kind!='verified' AND created_at>?5-86400) < ${DAILY_LIMIT}`
  ).bind(lead.id, project, kind, params, t).run();
  if (r.meta?.changes) await send(env, { id: r.meta.last_row_id, lead_id: lead.id, project, kind, params, phone: lead.phone });
}

// Cron: the "number verified" messages that are due
export async function sendDue(env) {
  const t = now();
  await env.DB.prepare("UPDATE wa_auto SET status='skipped', error='Too late to send' WHERE status='pending' AND due_at<?").bind(t - TOO_LATE).run();
  const rows = (await env.DB.prepare("SELECT a.*, l.phone FROM wa_auto a JOIN leads l ON l.id=a.lead_id WHERE a.status='pending' AND a.due_at<=? ORDER BY a.due_at LIMIT 25").bind(t).all()).results;
  if (!rows.length) return;
  const s = await settings(env);
  for (const row of rows) {
    const ok = allowed(env, s, row.phone);
    // Claim it first, so two runs can never send the same message
    const c = await env.DB.prepare("UPDATE wa_auto SET status=?, error=? WHERE id=? AND status='pending'").bind(ok ? 'sending' : 'skipped', ok ? null : 'Switched off', row.id).run();
    if (ok && c.meta?.changes) await send(env, row);
  }
}

// One try only: after a time-out Wati may still have sent it, and a repeat is worse than a miss
async function send(env, row) {
  const template = templateName(row.project, row.kind);
  const payload = {
    template_name: template, broadcast_name: `${template}_${new Date().toISOString().slice(0, 10)}`,
    recipients: [{ phone_number: waNumber(row.phone), custom_params: Object.entries(JSON.parse(row.params)).map(([name, value]) => ({ name, value })) }],
  };
  let error = null;
  if ((env.OTP_PROVIDER || 'dev').toLowerCase() !== 'dev') {   // local testing sends nothing
    const base = String(env.WATI_API_ENDPOINT || 'https://live-mt-server.wati.io').replace(/\/api\/ext\/v3.*$/, '').replace(/\/+$/, '');
    const token = String(env.WATI_ACCESS_TOKEN || '').replace(/^Bearer\s+/i, '');
    const t0 = Date.now();
    let st = null, text = '';
    try {
      const res = await fetch(`${base}/api/ext/v3/messageTemplates/send`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
      });
      st = res.status; text = await res.text();
      let d = {}; try { d = JSON.parse(text); } catch {}
      const errs = (d.recipients || []).flatMap((r) => r.errors || []).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)));
      if (!res.ok || d.success === false || d.result === false || errs.length) error = clean(errs.join('; ') || d.error || d.message || d.info || `HTTP ${st}`, 200);
    } catch (e) { text = String(e.message || e); error = clean(`Could not reach Wati: ${text}`, 200); }
    await apiLog(env, { direction: 'out', service: 'Wati (automatic message)', url: '/api/ext/v3/messageTemplates/send', leadId: row.lead_id, request: payload, status: st, response: text, ms: Date.now() - t0 });
  }
  await env.DB.prepare('UPDATE wa_auto SET status=?, error=?, sent_at=? WHERE id=?').bind(error ? 'failed' : 'sent', error, error ? null : now(), row.id).run();
  if (!error) await env.DB.prepare('INSERT INTO events (lead_id, type, target, value, ts, project) VALUES (?,?,?,?,?,?)').bind(row.lead_id, 'wa_auto', row.kind, 0, now(), row.project).run();
}

// ---------- Buttons on these messages ----------
const TAPS = {
  'book a visit': { kind: 'site_visit', note: 'Tapped "Book a visit" on WhatsApp', reply: 'Thank you. Our team will message you here to fix a day and time for your visit.' },
  'request a call': { kind: 'callback', note: 'Tapped "Request a call" on WhatsApp', reply: 'Thank you. Our team will call you on this number.' },
  'change day or time': { kind: 'site_visit', note: 'Wants another day or time', reply: 'Of course. Please tell us the day and time that suit you, and our team will confirm.' },
  'change the time': { kind: 'callback', note: 'Wants another time', reply: 'Of course. Please tell us a better time, and our team will call you then.' },
  'chat here instead': { kind: 'callback', note: 'Prefers to chat on WhatsApp', reply: 'Of course. Please type your question here, and our team will reply.' },
};

// Puts a tap on the team's request list and answers it. ch = { send(text, leadId), alert(text) }, m = { phone, id, type, text, ts }
// Returns true when the tap was on one of these messages.
export async function autoTap(env, ch, m) {
  if (!['button', 'interactive'].includes(m.type)) return false;
  const tap = TAPS[String(m.text || '').toLowerCase().replace(/\s+/g, ' ').trim()];
  if (!tap) return false;
  const t = now();
  const last = await env.DB.prepare(
    "SELECT a.project, a.lead_id, l.name FROM wa_auto a JOIN leads l ON l.id=a.lead_id WHERE l.phone=? AND a.status='sent' AND a.sent_at>? ORDER BY a.sent_at DESC, a.id DESC LIMIT 1"
  ).bind(m.phone, t - TAP_WINDOW).first();
  if (!last) return false;
  const mid = `auto:${m.id || await sha256(`${m.phone}:${m.text}:${m.ts || ''}`)}`.slice(0, 200);
  if (!(await env.DB.prepare('INSERT OR IGNORE INTO wa_seen (message_id, ts) VALUES (?,?)').bind(mid, t).run()).meta?.changes) return true;

  const note = `${tap.note} (${PROJECTS[last.project]?.name || last.project})`;
  const open = await env.DB.prepare('SELECT id, message FROM requests WHERE lead_id=? AND kind=? AND handled=0 ORDER BY id DESC LIMIT 1').bind(last.lead_id, tap.kind).first();
  if (!open) await env.DB.prepare('INSERT INTO requests (lead_id, kind, message, created_at) VALUES (?,?,?,?)').bind(last.lead_id, tap.kind, note, t).run();
  else if (!String(open.message || '').includes(note)) await env.DB.prepare('UPDATE requests SET message=? WHERE id=?').bind([open.message, note].filter(Boolean).join(' · ').slice(0, 600), open.id).run();
  await env.DB.prepare('UPDATE leads SET last_seen=? WHERE id=?').bind(t, last.lead_id).run();
  await ch.send(tap.reply, last.lead_id);
  await ch.alert(`💬 ${last.name} (${showPhone(m.phone)}): ${note}`);
  return true;
}

// ---------- Settings (super admins) ----------
export async function autoSettings(env) {
  const rows = (await env.DB.prepare(
    `SELECT project, kind, SUM(status='sent') sent, SUM(status='failed') failed,
       (SELECT error FROM wa_auto b WHERE b.project=a.project AND b.kind=a.kind AND b.status IN ('sent','failed') ORDER BY b.id DESC LIMIT 1) last_error
     FROM wa_auto a GROUP BY project, kind`).all()).results;
  const messages = Object.keys(PROJECTS).flatMap((project) => Object.keys(TEMPLATES).map((kind) => {
    const r = rows.find((x) => x.project === project && x.kind === kind);
    return { project, kind, template: templateName(project, kind), sent: r?.sent || 0, failed: r?.failed || 0, lastError: r?.last_error || null };
  }));
  return json({ ok: true, mode: (await settings(env)).mode, messages });
}

export async function saveAutoSettings(request, env, me) {
  const { mode } = await readJson(request);
  if (!['off', 'test', 'on'].includes(mode)) return bad('Please choose off, test or on.');
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('wa_auto_mode',?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by").bind(mode, now(), me.code).run();
  return autoSettings(env);
}
