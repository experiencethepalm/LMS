// The mobile WhatsApp Business number, connected straight to Meta's WhatsApp Cloud API (no Wati, no monthly fee).
// The number stays on the WhatsApp Business app on the phone ("coexistence"); messages the team sends from the
// phone arrive here as smb_message_echoes and make the bot step back in that chat.
//
// Meta app → WhatsApp → Configuration → Webhook:
//   Callback URL  <API>/api/meta/whatsapp      Verify token  shown in the dashboard (Integrations → WhatsApp AI replies)
//   Subscribe to  messages, smb_message_echoes
// Secrets: META_APP_SECRET (checks Meta's signature), META_WA_TOKEN (system user token with whatsapp_business_messaging)
// Settings: wa_meta_mode off|test|on, wa_meta_phone_id (the number's Phone number ID), wa_meta_verify (made on first view)
import { respond, humanReplied } from './whatsapp.js';
import { apiLog } from './apilog.js';
import { json, bad, clean, normalisePhone } from './lib.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
const setting = async (env, k) => (await env.DB.prepare('SELECT value FROM settings WHERE key=?').bind(k).first())?.value || '';

export async function metaWebhook(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'GET') {           // Meta's one-time check when the webhook is saved
    const verify = await setting(env, 'wa_meta_verify');
    if (verify && url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === verify)
      return new Response(url.searchParams.get('hub.challenge') || '', { headers: { 'content-type': 'text/plain' } });
    return bad('Forbidden', 403);
  }
  const raw = await request.text();
  if (!env.META_APP_SECRET || !(await signatureOk(env.META_APP_SECRET, raw, request.headers.get('x-hub-signature-256')))) return bad('Unauthorized', 401);
  let b = {};
  try { b = JSON.parse(raw); } catch {}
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
        const phone = normalisePhone(msg.from);
        if (!phone) continue;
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
      method: 'POST', headers: { authorization: `Bearer ${env.META_WA_TOKEN || ''}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    st = res.status; out = await res.text();
  } catch (e) { out = String(e.message || e); }
  await apiLog(env, { direction: 'out', service: 'Meta (AI reply)', url: `/${phoneId}/messages`, leadId, request: payload, status: st, response: out, ms: Date.now() - t0 });
}
