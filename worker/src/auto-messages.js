// Automatic WhatsApp messages, the same for every client whatever their priority. Sent as approved Wati templates:
//   verified    about 10 minutes after someone verifies on a project page (once per project). Dropped if they
//               request a visit or a call before it goes, because that request gets its own message.
//   site_visit  straight after a site visit request
//   callback    straight after a call back request
//   intro       first message to a lead the CRM sends us from a property portal (99acres, Housing ...), once per lead.
//               Has its own setting, wa_intro_mode, because it is promotional and those people never verified here.
//
// Setting wa_auto_mode: off | test | on (dashboard, CRM integration tab). "test" sends only to super admins + the AI test numbers.
// Taps on their buttons are handled in auto-picker.js.
// Nothing is queued for people the setting leaves out, so switching to "on" never sends a backlog.
import { json, bad, now, clean, normalisePhone, waNumber, readJson } from './lib.js';
import { PROJECTS } from './projects.js';
import { apiLog } from './apilog.js';

const VERIFIED_DELAY = 300;     // the 10-minute cron picks it up 5 to 15 minutes after verifying
const TOO_LATE = 2 * 3600;      // a "you are verified" message this late would only confuse
const DAILY_LIMIT = 6;          // request messages per client per day

// Template names must match Wati exactly: unity_number_verified, altezza_visit_request ...
const TEMPLATES = { verified: 'number_verified', site_visit: 'visit_request', callback: 'callback_request', intro: 'introduction' };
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

const MODES = ['off', 'test', 'on'];
async function settings(env) {
  const rows = (await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('wa_auto_mode','wa_intro_mode','wa_ai_test_numbers')").all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const mode = (v) => (MODES.includes(v) ? v : 'test');
  return { mode: mode(m.wa_auto_mode), introMode: mode(m.wa_intro_mode), testNumbers: m.wa_ai_test_numbers || '' };
}
function allowed(env, s, phone, kind) {
  const mode = kind === 'intro' ? s.introMode : s.mode;
  if (mode !== 'test') return mode === 'on';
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

// ---------- Introduction to portal leads ----------
const PORTALS = /99acres|housing|magicbricks|nobroker|squareyards|proptiger|commonfloor|makaan/;
const isPortal = (source) => PORTALS.test(String(source || '').toLowerCase().replace(/[^a-z0-9]/g, ''));

// "Unity", "The Palm ALTEZZA" ... -> project key. Null when it is missing or unclear: we never guess which project to introduce.
export function projectFrom(value) {
  const v = String(value || '').toLowerCase();
  const hits = Object.keys(PROJECTS).filter((k) => v.includes(k));
  return hits.length === 1 ? hits[0] : null;
}

// 9 am to 9 pm in India; a lead that arrives at night hears from us at 9 the next morning
export function introTime(t) {
  const ist = t + 19800, day = ist - (ist % 86400), h = (ist % 86400) / 3600;
  if (h >= 9 && h < 21) return t;
  return day + (h < 9 ? 0 : 86400) + 9 * 3600 - 19800;
}

// Called for each new CRM lead. Leads we do not message are noted too, so the dashboard shows what the CRM is sending.
export async function queueIntro(env, lead, source, project) {
  if (!isPortal(source) || lead.verified_at || lead.internal) return;
  const s = await settings(env);
  if (s.introMode === 'off') return;
  const t = now();
  const skip = !project ? 'The CRM did not say which project' : allowed(env, s, lead.phone, 'intro') ? null : 'Test numbers only';
  await env.DB.prepare(
    `INSERT INTO wa_auto (lead_id, project, kind, params, status, error, due_at, created_at)
     SELECT ?1,?2,'intro',?3,?4,?5,?6,?7 WHERE NOT EXISTS (SELECT 1 FROM wa_auto WHERE lead_id=?1 AND kind='intro' AND (status NOT IN ('failed','skipped') OR error=?5))`
  ).bind(lead.id, project || '', JSON.stringify({ name: firstName(lead.name) }), skip ? 'skipped' : 'pending', skip, introTime(t), t).run();
}

// "Reply STOP to opt out" on the introduction. Returns true when the message was STOP or START.
export async function stopWord(env, phone, text, reply) {
  const w = String(text || '').trim().toLowerCase().replace(/[^a-z ]/g, '');
  const stop = /^(stop|unsubscribe|opt out)$/.test(w);
  if (!stop && !(w === 'start' && (await hasStopped(env, phone)))) return false;
  if (stop) await env.DB.prepare('INSERT OR IGNORE INTO wa_stop (phone, created_at) VALUES (?,?)').bind(phone, now()).run();
  else await env.DB.prepare('DELETE FROM wa_stop WHERE phone=?').bind(phone).run();
  await reply(stop
    ? 'You will not get any more promotional messages from The Palm Group on WhatsApp. To get them again, reply START.'
    : 'You will get updates from The Palm Group on WhatsApp again. Reply STOP at any time to opt out.');
  return true;
}
const hasStopped = (env, phone) => env.DB.prepare('SELECT 1 FROM wa_stop WHERE phone=?').bind(phone).first();

// "Send me a test" in the dashboard: goes only to the signed-in super admin's own number
export async function testIntro(request, env, me) {
  const { project } = await readJson(request);
  const phone = normalisePhone(me.phone);
  if (!PROJECTS[project]) return bad('Please choose a project.');
  if (!phone) return bad('Your dashboard login has no mobile number to send to.');
  const t = now();
  const n = await env.DB.prepare("SELECT COUNT(*) n FROM wa_auto WHERE lead_id=0 AND created_at>?").bind(t - 86400).first();
  if (n.n >= 10) return bad('10 tests were sent in the last 24 hours. Please try again tomorrow.');
  const params = JSON.stringify({ name: firstName(me.name) });
  const r = await env.DB.prepare("INSERT INTO wa_auto (lead_id, project, kind, params, status, due_at, created_at) VALUES (0,?,'intro',?,'sending',?,?)").bind(project, params, t, t).run();
  const error = await send(env, { id: r.meta.last_row_id, lead_id: 0, project, kind: 'intro', params, phone });
  return error ? bad(`WATI did not send it: ${error}`, 502) : json({ ok: true });
}

// Cron: the "number verified" and introduction messages that are due
export async function sendDue(env) {
  const t = now();
  await env.DB.prepare("UPDATE wa_auto SET status='skipped', error='Too late to send' WHERE status='pending' AND due_at<?").bind(t - TOO_LATE).run();
  const rows = (await env.DB.prepare("SELECT a.*, l.phone, l.verified_at FROM wa_auto a JOIN leads l ON l.id=a.lead_id WHERE a.status='pending' AND a.due_at<=? ORDER BY a.due_at LIMIT 25").bind(t).all()).results;
  if (!rows.length) return;
  const s = await settings(env);
  for (const row of rows) {
    let why = allowed(env, s, row.phone, row.kind) ? null : 'Switched off';
    if (!why && row.kind === 'intro') why = row.verified_at ? 'Already on the project page' : (await hasStopped(env, row.phone)) ? 'Replied STOP' : null;
    // Claim it first, so two runs can never send the same message
    const c = await env.DB.prepare("UPDATE wa_auto SET status=?, error=? WHERE id=? AND status='pending'").bind(why ? 'skipped' : 'sending', why, row.id).run();
    if (!why && c.meta?.changes) await send(env, row);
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
  if (error) return error;
  await env.DB.batch([
    ...(row.lead_id ? [env.DB.prepare('INSERT INTO events (lead_id, type, target, value, ts, project) VALUES (?,?,?,?,?,?)').bind(row.lead_id, 'wa_auto', row.kind, 0, now(), row.project)] : []),
    // If they type a reply, Ask The Palm already knows which project it is about
    env.DB.prepare('INSERT INTO wa_threads (phone, project) VALUES (?,?) ON CONFLICT(phone) DO UPDATE SET project=excluded.project').bind(row.phone, row.project),
  ]);
  return null;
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
  const s = await settings(env);
  const portal = await env.DB.prepare(
    `SELECT COUNT(DISTINCT lead_id) leads, COUNT(DISTINCT lead_id) - COUNT(DISTINCT CASE WHEN project!='' THEN lead_id END) no_project
     FROM wa_auto WHERE kind='intro' AND lead_id>0 AND created_at>?`).bind(now() - 30 * 86400).first();
  return json({ ok: true, mode: s.mode, introMode: s.introMode, portal: { leads: portal.leads, noProject: portal.no_project }, messages });
}

export async function saveAutoSettings(request, env, me) {
  const b = await readJson(request);
  const key = b.introMode !== undefined ? 'wa_intro_mode' : 'wa_auto_mode', mode = b.introMode ?? b.mode;
  if (!MODES.includes(mode)) return bad('Please choose off, test or on.');
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by").bind(key, mode, now(), me.code).run();
  return autoSettings(env);
}
