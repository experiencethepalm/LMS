// OTP delivery. Pick a provider with the OTP_PROVIDER variable:
//   "wati"     — your existing Wati account (approved AUTHENTICATION template, copy-code button)
//   "whatsapp" — Meta WhatsApp Cloud API directly, using an approved AUTHENTICATION template
//   "msg91"    — MSG91 SMS OTP API (DLT-registered template)
//   "dev"      — no message is sent; the code is returned to the page (testing only)

import { waNumber } from './lib.js';

export async function sendOtp(env, phone, code) {
  const provider = (env.OTP_PROVIDER || 'dev').toLowerCase();

  if (provider === 'wati') {
    // Wati API v3 (Developers → API keys & docs). Key needs the messagetemplatev3:write scope (or full access).
    const base = String(env.WATI_API_ENDPOINT || 'https://live-mt-server.wati.io').replace(/\/api\/ext\/v3.*$/, '').replace(/\/+$/, '');
    const token = String(env.WATI_ACCESS_TOKEN || '').replace(/^Bearer\s+/i, '');
    const res = await fetch(`${base}/api/ext/v3/messageTemplates/send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        template_name: env.WATI_TEMPLATE_NAME || 'unity_otp',
        broadcast_name: `unity_otp_${new Date().toISOString().slice(0, 10)}`,
        recipients: [
          {
            phone_number: waNumber(phone),
            // Name of the template's code variable in Wati; change WATI_OTP_PARAM in wrangler.toml if Wati uses another
            custom_params: [{ name: env.WATI_OTP_PARAM || '1', value: code }],
          },
        ],
      }),
    });
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch {}
    const recipientErrors = (data.recipients || []).flatMap((r) => r.errors || []);
    if (!res.ok || data.success === false || recipientErrors.length) {
      throw new Error(`Wati send failed: ${res.status} ${(data.error || recipientErrors.join('; ') || text).slice(0, 300)}`);
    }
    return { channel: 'whatsapp' };
  }

  if (provider === 'whatsapp') {
    const url = `https://graph.facebook.com/v21.0/${env.WA_PHONE_NUMBER_ID}/messages`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WA_ACCESS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: waNumber(phone),
        type: 'template',
        template: {
          name: env.WA_TEMPLATE_NAME || 'unity_otp',
          language: { code: env.WA_TEMPLATE_LANG || 'en' },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: code }] },
            // Authentication templates carry a "copy code" button that also needs the code
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
          ],
        },
      }),
    });
    if (!res.ok) throw new Error(`WhatsApp send failed: ${res.status} ${await res.text()}`);
    return { channel: 'whatsapp' };
  }

  if (provider === 'msg91') {
    const qs = new URLSearchParams({ template_id: env.MSG91_TEMPLATE_ID, mobile: waNumber(phone), otp: code });
    const res = await fetch(`https://control.msg91.com/api/v5/otp?${qs}`, {
      method: 'POST',
      headers: { authkey: env.MSG91_AUTH_KEY, 'content-type': 'application/json' },
    });
    if (!res.ok) throw new Error(`MSG91 send failed: ${res.status} ${await res.text()}`);
    return { channel: 'sms' };
  }

  return { channel: 'dev', devCode: code };
}
