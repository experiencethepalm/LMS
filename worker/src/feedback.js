// Site visit feedback: a short form (site/feedback.html), opened from a personal link (?i=invite_id) or shared by hand.
import { json, bad, now, clean, normalisePhone, showPhone, readJson } from './lib.js';
import { PROJECTS, projectOf } from './projects.js';

const LIKED = ['location', 'layout', 'balconies', 'amenities', 'design', 'team'];
const CONCERNS = ['price', 'size', 'location', 'possession', 'comparing', 'family', 'nothing'];
const NEXT = ['call', 'visit', 'none'];
const PER_IP_HOUR = 40;   // visitors on the site office Wi-Fi share one address

async function leadByInvite(env, value) {
  const id = clean(value, 16);
  if (!/^[a-z0-9]{6}$/.test(id)) return null;
  return env.DB.prepare('SELECT id, name, phone FROM leads WHERE invite_id=?').bind(id).first();
}

// Greets the visitor by first name. Never returns the number or the full name.
export async function feedbackOpen(request, env) {
  const b = await readJson(request);
  const lead = await leadByInvite(env, b.invite);
  return json(lead ? { ok: true, firstName: String(lead.name || '').split(' ')[0] } : { ok: false });
}

const pick = (list, allowed) => [...new Set(Array.isArray(list) ? list : [])].filter((x) => allowed.includes(x));

export async function feedbackSubmit(request, env, ctx, alert) {
  const b = await readJson(request);
  const rating = Number(b.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return bad('Please choose how your visit was.');

  const invited = await leadByInvite(env, b.invite);
  let lead = invited, name = invited?.name, phone = invited?.phone;
  if (!invited) {
    name = clean(b.name, 80);
    phone = normalisePhone(b.phone, true);
    if (name.length < 2) return bad('Please enter your name.');
    if (!phone) return bad('Please check your mobile number. Add the country code if it is not Indian.');
    lead = await env.DB.prepare('SELECT id, name, phone FROM leads WHERE phone=?').bind(phone).first();
  }

  const t = now();
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  const recent = await env.DB.prepare('SELECT COUNT(*) n FROM visit_feedback WHERE ip=? AND created_at>?').bind(ip, t - 3600).first();
  if (recent.n >= PER_IP_HOUR) return bad('Too many responses from this network. Please try again later.', 429);

  const project = projectOf(request);
  const next = NEXT.includes(b.next) ? b.next : null;
  await env.DB.prepare('INSERT INTO visit_feedback (project, lead_id, via, name, phone, rating, liked, concerns, next_step, comment, wa_consent, ip, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(project, lead?.id || null, invited ? 'link' : 'typed', name, phone, rating, JSON.stringify(pick(b.liked, LIKED)), JSON.stringify(pick(b.concerns, CONCERNS)), next, clean(b.comment, 1000) || null, b.waConsent === true ? 1 : 0, ip, t).run();

  // A call or second visit joins the team's usual list, unless the same request is already waiting there
  if (lead && (next === 'call' || next === 'visit')) {
    const kind = next === 'visit' ? 'site_visit' : 'callback';
    await addRequest(env, lead.id, kind, 'From site visit feedback', t);
  }
  const wants = next === 'call' ? ' · wants a call' : next === 'visit' ? ' · wants to visit again' : '';
  ctx.waitUntil(alert(env, `📝 Site visit feedback, ${PROJECTS[project].name}: ${rating}/5 from ${name} (${showPhone(phone)})${wants}`));
  return json({ ok: true });
}

export async function addRequest(env, leadId, kind, message, t) {
  const open = await env.DB.prepare('SELECT 1 FROM requests WHERE lead_id=? AND kind=? AND handled=0').bind(leadId, kind).first();
  if (!open) await env.DB.prepare('INSERT INTO requests (lead_id, kind, message, created_at) VALUES (?,?,?,?)').bind(leadId, kind, message, t).run();
}

export async function listFeedback(env, chatMode) {
  const rows = (await env.DB.prepare(
    `SELECT f.id, f.project, f.lead_id, f.via, f.name, f.phone, f.rating, f.liked, f.concerns, f.next_step, f.comment, f.wa_consent, f.created_at, a.name AS assigned_name
     FROM visit_feedback f LEFT JOIN leads l ON l.id=f.lead_id LEFT JOIN salespeople a ON a.code=l.assigned_to
     ORDER BY f.created_at DESC, f.id DESC LIMIT 1000`).all()).results;
  return json({ feedback: rows.map(parse), chatMode });
}

export async function feedbackFor(env, leadId) {
  return (await env.DB.prepare('SELECT id, project, via, rating, liked, concerns, next_step, comment, wa_consent, created_at FROM visit_feedback WHERE lead_id=? ORDER BY created_at DESC, id DESC').bind(leadId).all()).results.map(parse);
}

const parse = (r) => ({ ...r, liked: JSON.parse(r.liked || '[]'), concerns: JSON.parse(r.concerns || '[]') });
