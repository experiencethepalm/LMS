// WhatsApp AI replies through Wati.
// Wati "Message Received" webhook -> this route -> the same project assistant as the website (chat.js) -> reply via Wati.
// One knowledge base for both channels: knowledge*.md + the "AI knowledge" team updates in the dashboard.
//
// Set up from the dashboard (Integrations → WhatsApp AI replies), stored in the settings table:
//   wa_ai_mode           off | test | on   — "test" only answers super admins' numbers + the test numbers
//   wa_ai_test_numbers   comma-separated 10-digit numbers allowed in test mode
//   wa_ai_handoff_email  optional: Wati operator email that hand-offs are assigned to
//   wa_ai_key            random key in the webhook URL (made on first view): <API>/api/wati/inbound?key=...
import { askAssistant } from './chat.js';
import { PROJECTS, touchProject } from './projects.js';
import { apiLog } from './apilog.js';
import { feedbackChat, justAsked, asText } from './feedback-chat.js';
import { stopWord } from './auto-messages.js';
import { pickerTap, pickerText, justPicked, putRequest } from './auto-picker.js';
import { json, bad, now, clean, normalisePhone, isForeign, waNumber, newShareId, sha256, readJson } from './lib.js';

const PAUSE_AFTER_HUMAN = 24 * 3600;   // bot stays quiet in a chat for 24h after a team member writes or a hand-off
const DAILY_LIMIT = 40;

const ASK_PROJECT = 'Hello! This is Ask The Palm, The Palm Group\'s assistant. Which home are you asking about?\n\n1. The Palm Unity, Kudasan (3 & 4 BHK, under construction)\n2. The Palm ALTEZZA, Sargasan (3 BHK & 4 BHK Sky Villas, ready to move)\n\nJust reply 1 or 2.';

export async function watiInbound(request, env, ctx) {
  const url = new URL(request.url);
  const key = await getSetting(env, 'wa_ai_key');
  if (!key || url.searchParams.get('key') !== key) return bad('Unauthorized', 401);
  let b = {};
  try { b = await request.json(); } catch {}
  // Answer Wati at once; the AI work runs in the background so Wati never times out and retries
  ctx.waitUntil(handle(env, b).catch((e) => console.error('wati inbound', e)));
  return json({ ok: true });
}

async function handle(env, b) {
  const cfg = await aiSettingsRaw(env);
  const phone = normalisePhone(`+${String(b.waId || '').replace(/\D/g, '')}`);   // waId always carries the country code
  if (!phone) return;

  // A message sent from our side that the bot did not write = a team member stepped in → pause the bot
  // (Template sends such as the OTP and the project brief are ignored: they're automatic, not a person.)
  const ev = String(b.eventType || '');
  if (/template/i.test(ev)) return;
  if (b.owner === true || /sessionMessageSent/i.test(ev)) {
    if (cfg.mode === 'off' || isForeign(phone) || (await justAsked(env, phone)) || (await justPicked(env, phone))) return;
    return humanReplied(env, phone, clean(b.text, 4000));
  }

  const m = {
    phone, id: String(b.whatsappMessageId || b.id || ''), name: clean(b.senderName, 80), ts: b.timestamp,
    type: String(b.type || 'text').toLowerCase(),
    text: clean(b.buttonReply?.text || b.listReply?.title || b.interactiveButtonReply?.title || b.text, 600),
  };
  // Taps are logged so the debug console shows exactly what Wati sends
  if (m.type !== 'text' && ['button', 'interactive'].includes(m.type)) await apiLog(env, { direction: 'in', service: 'Wati → us (tap)', url: '/api/wati/inbound', request: b, status: 200, response: '' });
  // Buttons on the automatic messages (verified, visit request, call back request)
  const canAnswer = !!env.ANTHROPIC_API_KEY && !isForeign(phone) && aiAllowed(env, cfg, phone);
  const picker = {
    canAnswer,
    // Remembered so our own echo is not taken for a team member
    send: async (text, leadId) => { await saveThread(env, phone, { last_bot_text: text, last_bot_at: now() }); await reply(env, phone, text, leadId); },
    ask: (step, body, leadId) => askChoice(env, phone, step, body, leadId, 'Wati (day and time question)'),
    openChat: (project) => saveThread(env, phone, { project, paused_until: null }),
    alert: (text) => alert(env, text),
  };
  if (await pickerTap(env, picker, m)) return;
  // Site visit feedback questions come before typed answers and have their own on/off setting
  if (await feedbackChat(env, {
    testNumbers: cfg.testNumbers,
    send: (text, leadId) => reply(env, phone, text, leadId),
    ask: (step, body, leadId) => askChoice(env, phone, step, body, leadId, 'Wati (feedback question)'),
    alert: (text) => alert(env, text),
  }, m)) return;
  if (m.type === 'text' && (await stopWord(env, phone, m.text, picker.send))) return;
  if (await pickerText(env, picker, m)) return;
  if (cfg.mode === 'off' || isForeign(phone)) return;   // AI replies: non-Indian numbers are left to the team

  const ch = {
    name: 'WhatsApp', key: phone, mode: cfg.mode, testNumbers: cfg.testNumbers,
    send: (text, leadId) => reply(env, phone, text, leadId),
    attended: !!cfg.handoffEmail,   // nobody reads the Wati inbox unless hand-offs are assigned to someone
    assign: cfg.handoffEmail ? (leadId) => assign(env, phone, cfg.handoffEmail, leadId) : null,
  };
  await respond(env, ch, m);
}

// Someone on the team wrote in the chat (Wati inbox or the phone app): the bot stays quiet there for a while
export async function humanReplied(env, key, txt) {
  const th = await thread(env, key);
  if (!txt || (th?.last_bot_text && txt === th.last_bot_text)) return;
  await saveThread(env, key, { paused_until: now() + PAUSE_AFTER_HUMAN });
}

const aiAllowed = (env, s, phone) => s.mode === 'on' || (s.mode === 'test' && `${env.SUPER_ADMIN_PHONES || ''},${s.testNumbers}`.split(',').map((x) => normalisePhone(x)).filter(Boolean).includes(phone));

// Shared by every WhatsApp number: ch = { name, key (thread id), mode, testNumbers, send(text, leadId), assign(leadId)|null, attended }
//                                     attended false: nobody reads that inbox, so hand-offs promise a call and the AI keeps answering
//                                     m  = { phone, id, name, ts, type, text }
export async function respond(env, ch, m) {
  const { phone } = m;
  const t = now();
  if (!aiAllowed(env, ch, phone)) return;
  const attended = ch.attended !== false;
  const text = m.text;
  if (!text || !['text', 'button', 'interactive'].includes(m.type)) return;   // photos, voice notes etc. go to the team

  // De-duplicate webhook retries
  const mid = m.id || await sha256(`${phone}:${text}:${m.ts || ''}`);
  const fresh = await env.DB.prepare('INSERT OR IGNORE INTO wa_seen (message_id, ts) VALUES (?,?)').bind(mid.slice(0, 200), t).run();
  if (!fresh.meta?.changes) return;

  const th = (await thread(env, ch.key)) || {};
  if (th.paused_until && th.paused_until > t) return;   // a person is handling this chat

  const lead = await findOrCreateLead(env, phone, m.name, t);

  // Which project? Remember it per chat; ask once if we can't tell
  let project = th.project || guessProject(text);
  if (!project) {
    if (th.asked_project_at && /^\s*[12]\s*\.?\s*$/.test(text)) project = text.trim().startsWith('1') ? 'unity' : 'altezza';
    else if (!th.asked_project_at) {
      await saveThread(env, ch.key, { asked_project_at: t, last_bot_text: ASK_PROJECT, last_bot_at: t });
      await ch.send(ASK_PROJECT, lead.id);
      return;
    } else project = 'unity';
  }
  if (project !== th.project) {
    await saveThread(env, ch.key, { project });
    await touchProject(env, lead.id, project, null, t).catch(() => {});
  }
  // "1"/"2" only picked the project: answer with a short welcome instead of sending "1" to the assistant
  const question = /^\s*[12]\s*\.?\s*$/.test(text) ? `Hi, I'm interested in ${PROJECTS[project].name}. Please tell me about it briefly.` : text;

  const today = await env.DB.prepare("SELECT COUNT(*) n FROM chats WHERE lead_id=? AND role='user' AND ts>?").bind(lead.id, t - 86400).first();
  if (today.n >= DAILY_LIMIT) return;

  const past = await env.DB.prepare("SELECT role, content FROM chats WHERE lead_id=? AND COALESCE(project,'unity')=? ORDER BY ts DESC, id DESC LIMIT 10").bind(lead.id, project).all();
  const history = past.results.reverse().map((r) => ({ role: r.role, content: r.content }));
  history.push({ role: 'user', content: question });
  while (history.length && history[0].role !== 'user') history.shift();
  // Merge back-to-back turns of the same role (e.g. website + WhatsApp messages) so the API accepts them
  const msgs = [];
  for (const h of history) { const last = msgs[msgs.length - 1]; if (last && last.role === h.role) last.content += `\n${h.content}`; else msgs.push({ ...h }); }

  let answer, gap = false, handoff = false;
  if (!env.ANTHROPIC_API_KEY) return;
  try {
    ({ reply: answer, gap, handoff } = await askAssistant(env, msgs, project, 'whatsapp', attended));
  } catch (e) {
    console.error(e);
    answer = attended ? 'Thank you for your message. A member of our team will reply to you here shortly.' : 'Thank you for your message. A member of our team will call you on this number.';
    handoff = true;
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO chats (lead_id, role, content, ts, project, channel) VALUES (?,?,?,?,?,'whatsapp')").bind(lead.id, 'user', text, t, project),
    env.DB.prepare("INSERT INTO chats (lead_id, role, content, ts, project, channel) VALUES (?,?,?,?,?,'whatsapp')").bind(lead.id, 'assistant', answer, t, project),
    env.DB.prepare('UPDATE leads SET last_seen=? WHERE id=?').bind(t, lead.id),
  ]);
  if (gap) await env.DB.prepare('INSERT INTO ai_gaps (lead_id, question, reply, created_at, project) VALUES (?,?,?,?,?)').bind(lead.id, text, answer, t, project).run().catch(() => {});

  await saveThread(env, ch.key, { last_bot_text: clean(answer, 4000), last_bot_at: now() });
  await ch.send(answer, lead.id);

  if (handoff) {
    if (attended) {
      await saveThread(env, ch.key, { paused_until: t + PAUSE_AFTER_HUMAN });
      await env.DB.prepare('INSERT INTO requests (lead_id, kind, message, created_at) VALUES (?,?,?,?)')
        .bind(lead.id, 'callback', clean(`${ch.name} (${PROJECTS[project].name}): ${text}`, 300), t).run().catch(() => {});
    } else await putRequest(env, { lead_id: lead.id, project, kind: 'callback' }, { note: `Asked on WhatsApp: ${clean(text, 300)}` }, t).catch(() => {});
    if (ch.assign) await ch.assign(lead.id);
    await alert(env, `💬 ${ch.name} hand-off — ${lead.name} (${phone}) · ${PROJECTS[project].name}: ${clean(text, 160)}`);
  }
}

function guessProject(text) {
  const s = text.toLowerCase();
  const a = /altezza|alteza|sargasan|sky\s*villa|ready\s*(to\s*move|possession)/.test(s);
  const u = /unity|kudasan|zeal|nova|bliss|pure|penthouse/.test(s);
  return a && !u ? 'altezza' : u && !a ? 'unity' : null;
}

async function findOrCreateLead(env, phone, name, t) {
  const ex = await env.DB.prepare('SELECT id, name FROM leads WHERE phone=?').bind(phone).first();
  if (ex) return ex;
  // Messaging from the number proves it is theirs, so they count as a verified client (and go to the CRM like website sign-ups)
  const r = await env.DB.prepare(
    "INSERT INTO leads (phone, name, source, share_id, invite_id, verified_at, created_at, last_seen, sessions) VALUES (?,?,'WhatsApp',?,?,?,?,?,0)"
  ).bind(phone, name || 'WhatsApp enquiry', newShareId(), newShareId(), t, t, t).run();
  const id = r.meta.last_row_id;
  await env.DB.prepare('INSERT INTO events (lead_id, type, target, value, ts) VALUES (?,?,?,?,?)').bind(id, 'whatsapp_first', '', 0, t).run().catch(() => {});
  return { id, name: name || 'WhatsApp enquiry' };
}

// Thread key: the 10-digit number for the Wati number, 'm' + number for the mobile number (Meta)
const thread = (env, key) => env.DB.prepare('SELECT * FROM wa_threads WHERE phone=?').bind(key).first();

async function saveThread(env, phone, f) {
  const cols = Object.keys(f);
  await env.DB.prepare(
    `INSERT INTO wa_threads (phone, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})
     ON CONFLICT(phone) DO UPDATE SET ${cols.map((c) => `${c}=excluded.${c}`).join(',')}`
  ).bind(phone, ...cols.map((c) => f[c])).run();
}

function wati(env) {
  return {
    base: String(env.WATI_API_ENDPOINT || 'https://live-mt-server.wati.io').replace(/\/api\/ext\/v3.*$/, '').replace(/\/+$/, ''),
    token: String(env.WATI_ACCESS_TOKEN || '').replace(/^Bearer\s+/i, ''),
  };
}

// A question with answers to tap. If Wati refuses it, the same question goes as text with numbered answers.
async function askChoice(env, phone, step, body, leadId, service) {
  const { base, token } = wati(env);
  const titles = step.options.map(([, title]) => title);
  const payload = { target: waNumber(phone), type: step.kind, ...(step.kind === 'list'
    ? { list_message: { body, button_text: step.button, sections: [{ title: step.section || 'Answers', rows: titles.map((title) => ({ title })) }] } }
    : { button_message: { body, buttons: titles.map((text) => ({ text })) } }) };
  const t0 = Date.now();
  let st = 0, out = '', ok = false;
  try {
    const res = await fetch(`${base}/api/ext/v3/conversations/messages/interactive`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    st = res.status; out = await res.text();
    let d = {}; try { d = JSON.parse(out); } catch {}
    ok = res.ok && d.success !== false && d.result !== false && d.ok !== false;
  } catch (e) { out = String(e.message || e); }
  await apiLog(env, { direction: 'out', service, url: '/api/ext/v3/conversations/messages/interactive', leadId, request: payload, status: st, response: out, ms: Date.now() - t0 });
  if (!ok) await reply(env, phone, asText(step, body), leadId);
}

async function reply(env, phone, text, leadId) {
  const { base, token } = wati(env);
  const payload = { target: waNumber(phone), text };
  const t0 = Date.now();
  let st = 0, out = '';
  try {
    const res = await fetch(`${base}/api/ext/v3/conversations/messages/text`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    st = res.status; out = await res.text();
  } catch (e) { out = String(e.message || e); }
  await apiLog(env, { direction: 'out', service: 'Wati (AI reply)', url: '/api/ext/v3/conversations/messages/text', leadId, request: payload, status: st, response: out, ms: Date.now() - t0 });
}

async function assign(env, phone, email, leadId) {
  const { base, token } = wati(env);
  const t0 = Date.now();
  let st = 0, out = '';
  try {
    const res = await fetch(`${base}/api/ext/v3/conversations/91${phone}/operator`, {
      method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ assignee_email: email }),
    });
    st = res.status; out = await res.text();
  } catch (e) { out = String(e.message || e); }
  await apiLog(env, { direction: 'out', service: 'Wati (hand-off)', method: 'PUT', url: `/api/ext/v3/conversations/91${phone}/operator`, leadId, request: { assignee_email: email }, status: st, response: out, ms: Date.now() - t0 });
}

async function alert(env, text) {
  if (!env.ALERT_WEBHOOK_URL) return;
  try { await fetch(env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text }) }); } catch {}
}

// ---------- Settings (super admins, Integrations tab) ----------
const getSetting = async (env, k) => (await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(k).first())?.value || '';
const putSetting = (env, k, v, by) => env.DB.prepare('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by').bind(k, v, now(), by).run();

async function aiSettingsRaw(env) {
  const rows = (await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('wa_ai_mode','wa_ai_test_numbers','wa_ai_handoff_email')").all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { mode: ['off', 'test', 'on'].includes(m.wa_ai_mode) ? m.wa_ai_mode : 'off', testNumbers: m.wa_ai_test_numbers || '', handoffEmail: m.wa_ai_handoff_email || '' };
}

export async function aiSettings(request, env) {
  let key = await getSetting(env, 'wa_ai_key');
  if (!key) { key = [...crypto.getRandomValues(new Uint8Array(18))].map((x) => x.toString(16).padStart(2, '0')).join(''); await putSetting(env, 'wa_ai_key', key, 'system'); }
  const t = now();
  const stats = await env.DB.prepare("SELECT COUNT(*) n, COUNT(DISTINCT lead_id) people FROM chats WHERE channel='whatsapp' AND role='user' AND ts>?").bind(t - 7 * 86400).first();
  const paused = await env.DB.prepare('SELECT COUNT(*) n FROM wa_threads WHERE paused_until>?').bind(t).first();
  const webhook = `${new URL(request.url).origin}/api/wati/inbound?key=${key}`;
  let verify = await getSetting(env, 'wa_meta_verify');
  if (!verify) { verify = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join(''); await putSetting(env, 'wa_meta_verify', verify, 'system'); }
  const meta = {
    mode: (await getSetting(env, 'wa_meta_mode')) || 'off', phoneId: await getSetting(env, 'wa_meta_phone_id'),
    webhook: `${new URL(request.url).origin}/api/meta/whatsapp`, verify,
    appId: await getSetting(env, 'wa_meta_app_id'), configId: await getSetting(env, 'wa_meta_config_id'), wabaId: await getSetting(env, 'wa_meta_waba_id'),
    secretSet: !!(env.META_APP_SECRET || (await getSetting(env, 'wa_meta_app_secret'))),
    connected: !!(env.META_WA_TOKEN || (await getSetting(env, 'wa_meta_token'))),
  };
  const [dispId, disp] = ((await getSetting(env, 'wa_meta_display')) || '').split('|');
  meta.number = disp && dispId === meta.phoneId ? disp : '';   // empty while only Meta's test number is saved
  meta.ready = meta.secretSet && meta.connected;
  return json({ ok: true, ai: { ...(await aiSettingsRaw(env)), webhook, meta, superPhones: env.SUPER_ADMIN_PHONES || '', week: stats, paused: paused.n } });
}

export async function saveAiSettings(request, env, me) {
  const b = await readJson(request);
  if (['off', 'test', 'on'].includes(b.mode)) await putSetting(env, 'wa_ai_mode', b.mode, me.code);
  if (typeof b.testNumbers === 'string') {
    const list = b.testNumbers.split(/[\s,]+/).map((x) => normalisePhone(x)).filter(Boolean);
    await putSetting(env, 'wa_ai_test_numbers', [...new Set(list)].join(','), me.code);
  }
  if (typeof b.handoffEmail === 'string') {
    const e = clean(b.handoffEmail, 120);
    if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return bad('Please enter a valid email for the Wati team member, or leave it blank.');
    await putSetting(env, 'wa_ai_handoff_email', e, me.code);
  }
  if (['off', 'test', 'on'].includes(b.metaMode)) await putSetting(env, 'wa_meta_mode', b.metaMode, me.code);
  if (typeof b.metaAppId === 'string') await putSetting(env, 'wa_meta_app_id', b.metaAppId.replace(/\D/g, '').slice(0, 30), me.code);
  if (typeof b.metaConfigId === 'string') await putSetting(env, 'wa_meta_config_id', b.metaConfigId.replace(/\D/g, '').slice(0, 30), me.code);
  if (typeof b.metaAppSecret === 'string' && b.metaAppSecret.trim()) await putSetting(env, 'wa_meta_app_secret', b.metaAppSecret.trim().slice(0, 100), me.code);
  if (typeof b.metaPhoneId === 'string') await putSetting(env, 'wa_meta_phone_id', b.metaPhoneId.replace(/\D/g, '').slice(0, 30), me.code);
  if (b.resume === true) await env.DB.prepare('UPDATE wa_threads SET paused_until=NULL').run();
  return aiSettings(request, env);
}
