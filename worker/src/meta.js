// The mobile WhatsApp Business number, connected straight to Meta's WhatsApp Cloud API (no Wati, no monthly fee).
// The number stays on the WhatsApp Business app on the phone ("coexistence"); messages the team sends from the
// phone arrive here as smb_message_echoes and make the bot step back in that chat.
//
// Meta app → WhatsApp → Configuration → Webhook:
//   Callback URL  <API>/api/meta/whatsapp      Verify token  shown in the dashboard (Integrations → WhatsApp AI replies)
//   Subscribe to  messages, smb_message_echoes
// Keys: the app secret (checks Meta's signature) and the access token come from GitHub secrets META_APP_SECRET / META_WA_TOKEN,
// or from the dashboard: the app secret is pasted there, and the token is saved by "Connect mobile number" (Embedded Signup).
// Settings: wa_meta_mode off|test|on, wa_meta_phone_id, wa_meta_waba_id, wa_meta_verify, wa_meta_app_id, wa_meta_config_id,
//           wa_meta_app_secret, wa_meta_token, wa_meta_number (the only number "Connect" accepts), wa_meta_display ("<phone id>|<number>")
import { respond, humanReplied } from './whatsapp.js';
import { apiLog } from './apilog.js';
import { json, bad, clean, normalisePhone, isForeign } from './lib.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
const setting = async (env, k) => (await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(k).first())?.value || '';
const putSetting = (env, k, v, by) => env.DB.prepare('INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by').bind(k, v, Math.floor(Date.now() / 1000), by).run();
export const appSecret = async (env) => env.META_APP_SECRET || (await setting(env, 'wa_meta_app_secret'));
export const metaToken = async (env) => env.META_WA_TOKEN || (await setting(env, 'wa_meta_token'));

export async function metaWebhook(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'GET') {           // Meta's one-time check when the webhook is saved
    const verify = await setting(env, 'wa_meta_verify');
    if (verify && url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === verify)
      return new Response(url.searchParams.get('hub.challenge') || '', { headers: { 'content-type': 'text/plain' } });
    return bad('Forbidden', 403);
  }
  const raw = await request.text();
  const secret = await appSecret(env);
  const sigOk = !!secret && (await signatureOk(secret, raw, request.headers.get('x-hub-signature-256')));
  let b = {};
  try { b = JSON.parse(raw); } catch {}
  // Log inbound webhooks (message text cut short) so delivery problems show in the debug console
  const kinds = (b.entry || []).flatMap((e) => (e.changes || []).map((c) => `${c.field}:${c.value?.metadata?.phone_number_id || ''}:${(c.value?.messages || []).length}m/${(c.value?.statuses || []).length}s`));
  ctx.waitUntil(apiLog(env, { direction: 'in', service: 'Meta → us (webhook)', url: '/api/meta/whatsapp', request: kinds.join(' ') || raw.slice(0, 300), status: sigOk ? 200 : 401, response: sigOk ? '' : (secret ? 'bad signature (check app secret)' : 'no app secret saved') }));
  if (!sigOk) return bad('Unauthorized', 401);
  ctx.waitUntil(handle(env, b).catch((e) => console.error('meta inbound', e)));
  return json({ ok: true });
}

async function signatureOk(secret, body, header) {
  if (!header || !header.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  const hex = [...sig].map((x) => x.toString(16).padStart(2, '0')).join('');
  const got = header.slice(7);
  if (got.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

async function handle(env, b) {
  const mode = (await setting(env, 'wa_meta_mode')) || 'off';
  if (mode === 'off') return;
  const phoneId = await setting(env, 'wa_meta_phone_id');
  const testNumbers = await setting(env, 'wa_ai_test_numbers');
  for (const entry of b.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      if (phoneId && v.metadata?.phone_number_id && v.metadata.phone_number_id !== phoneId) continue;   // another number on this app
      const pid = phoneId || v.metadata?.phone_number_id;
      if (change.field === 'smb_message_echoes') {
        // The team replied from the WhatsApp Business app on the phone
        for (const e of v.message_echoes || []) {
          const to = normalisePhone(e.to);
          if (to) await humanReplied(env, `m${to}`, clean(e.text?.body, 4000));
        }
        continue;
      }
      if (change.field !== 'messages') continue;
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
      for (const msg of v.messages || []) {
        const phone = normalisePhone(`+${String(msg.from || '').replace(/\D/g, '')}`);
        if (!phone || isForeign(phone)) continue;   // non-Indian numbers: leave to the team
        await respond(env, {
          name: 'WhatsApp (mobile)', key: `m${phone}`, mode, testNumbers,
          send: (text, leadId) => send(env, pid, phone, text, leadId),
          assign: null,
        }, {
          phone, id: `meta:${msg.id || ''}`, name: clean(names[msg.from], 80), ts: msg.timestamp,
          type: msg.type === 'interactive' || msg.type === 'button' ? msg.type : String(msg.type || ''),
          text: clean(msg.text?.body || msg.button?.text || msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title, 600),
        });
      }
    }
  }
}

async function send(env, phoneId, phone, text, leadId) {
  const payload = { messaging_product: 'whatsapp', recipient_type: 'individual', to: `91${phone}`, type: 'text', text: { preview_url: true, body: text } };
  const t0 = Date.now();
  let st = 0, out = '';
  try {
    const res = await fetch(`${GRAPH}/${phoneId}/messages`, {
      method: 'POST', headers: { authorization: `Bearer ${await metaToken(env)}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    st = res.status; out = await res.text();
  } catch (e) { out = String(e.message || e); }
  await apiLog(env, { direction: 'out', service: 'Meta (AI reply)', url: `/${phoneId}/messages`, leadId, request: payload, status: st, response: out, ms: Date.now() - t0 });
}

// ---------- "Connect mobile number" (Embedded Signup with the WhatsApp Business app, i.e. coexistence) ----------
// The dashboard runs Meta's sign-up popup and sends us the one-time code plus the WhatsApp account / number ids.
async function graph(env, leadless, method, path, body, token) {
  const t0 = Date.now();
  let st = 0, out = '', data = {};
  try {
    const res = await fetch(`${GRAPH}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    st = res.status; out = await res.text();
    try { data = JSON.parse(out); } catch {}
  } catch (e) { out = String(e.message || e); }
  const shown = path.replace(/client_secret=[^&]+/, 'client_secret=••••').replace(/code=[^&]+/, 'code=••••').replace(/input_token=[^&]+/, 'input_token=••••');
  await apiLog(env, { direction: 'out', service: 'Meta (setup)', method, url: shown, request: body || '', status: st, response: /access_token/.test(out) ? '{"access_token":"••••"}' : out, ms: Date.now() - t0 });
  return { ok: st >= 200 && st < 300, status: st, data };
}

export async function metaConnect(request, env, me) {
  let b = {};
  try { b = await request.json(); } catch {}
  const code = String(b.code || '');
  let wabaId = String(b.wabaId || '').replace(/\D/g, ''), phoneId = String(b.phoneId || '').replace(/\D/g, '');
  const appId = await setting(env, 'wa_meta_app_id'), secret = await appSecret(env);
  if (!code) return bad('Meta did not send a sign-up code. Please try again.');
  if (!appId || !secret) return bad('Save the App ID and App secret first.');

  // What Meta's window told the dashboard, kept for the debug console
  await apiLog(env, { direction: 'in', service: 'Meta (setup)', url: 'sign-up window', request: { events: Array.isArray(b.events) ? b.events.slice(0, 20) : [], wabaId, phoneId }, status: 200, response: '' });
  // Meta accepts the code only with the exact address the sign-up window was opened with (error 100 / 36008 otherwise)
  const redirect = clean(b.redirectUri, 200);
  const ex = await graph(env, 0, 'GET', `/oauth/access_token?client_id=${encodeURIComponent(appId)}&client_secret=${encodeURIComponent(secret)}&redirect_uri=${encodeURIComponent(redirect)}&code=${encodeURIComponent(code)}`);
  const token = ex.data.access_token;
  if (!token) return bad(`Meta refused the sign-up code: ${ex.data.error?.message || `HTTP ${ex.status}`}`);

  // Every WhatsApp account this sign-up gave us, then the right number in them. Meta's own +1 555 test numbers never count.
  const dbg = await graph(env, 0, 'GET', `/debug_token?input_token=${encodeURIComponent(token)}`, null, `${appId}|${secret}`);
  const granted = (dbg.data.data?.granular_scopes || []).filter((x) => /^whatsapp_business_/.test(x.scope)).flatMap((x) => x.target_ids || []).map(String);
  const want = (await setting(env, 'wa_meta_number')).replace(/\D/g, '').slice(-10);
  const found = [];
  for (const w of [...new Set([wabaId, ...granted])].filter(Boolean).slice(0, 10)) {
    const r = await graph(env, 0, 'GET', `/${w}/phone_numbers?fields=id,display_phone_number,verified_name,platform_type,is_on_biz_app`, null, token);
    for (const n of r.data.data || []) found.push({ waba: w, id: String(n.id), shown: String(n.display_phone_number || ''), digits: String(n.display_phone_number || '').replace(/\D/g, '') });
  }
  const real = found.filter((n) => !/^1555/.test(n.digits));
  const pick = want ? real.find((n) => n.digits.endsWith(want)) : real.find((n) => n.id === phoneId) || real[0];
  if (!pick) return bad(`Facebook signed in, but ${want ? `the number ${want}` : 'a mobile number'} was not added. ${found.length ? `It only gave us ${found.map((n) => n.shown).join(', ')}.` : 'It gave us no WhatsApp number.'} Nothing was changed.`);
  wabaId = pick.waba; phoneId = pick.id;

  const sub = await graph(env, 0, 'POST', `/${wabaId}/subscribed_apps`, null, token);
  // Bring over contacts, then chat history (Meta accepts the history request only for a short time after sign-up)
  const contacts = await graph(env, 0, 'POST', `/${phoneId}/smb_app_data`, { messaging_product: 'whatsapp', sync_type: 'smb_app_state_sync' }, token);
  const history = await graph(env, 0, 'POST', `/${phoneId}/smb_app_data`, { messaging_product: 'whatsapp', sync_type: 'history' }, token);

  await putSetting(env, 'wa_meta_token', token, me.code);
  await putSetting(env, 'wa_meta_waba_id', wabaId, me.code);
  await putSetting(env, 'wa_meta_phone_id', phoneId, me.code);
  await putSetting(env, 'wa_meta_display', `${phoneId}|${pick.shown}`, me.code);
  return json({ ok: true, wabaId, phoneId, number: pick.shown, subscribed: sub.ok, synced: { contacts: contacts.ok, history: history.ok } });
}
