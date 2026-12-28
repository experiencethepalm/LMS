// Site visit feedback asked inside the WhatsApp chat (Wati number), one question at a time with answers to tap.
// Starts when a client taps (or types) "Unity feedback" or "ALTEZZA feedback" on a campaign message; "Share feedback" means Unity.
// Same answers table as the web form.
//
// Setting wa_fb_mode: off | test | on (dashboard, Visit feedback tab). "test" answers super admins + the AI test numbers.
// It is separate from the AI replies setting, so the questions can be on for everyone while the AI is not.
// WhatsApp lists allow one choice, so "liked" and "concerns" hold one answer here and several on the web form.
import { now, clean, normalisePhone, showPhone, sha256 } from './lib.js';
import { PROJECTS, DEFAULT_PROJECT } from './projects.js';
import { addRequest } from './feedback.js';

const SESSION_TTL = 24 * 3600;   // WhatsApp lets us write freely for 24h after the client's last message
const START = /^(?:share )?(?:my )?(?:(unity|altezza) )?feedback$/;

// Titles: at most 24 characters in a list, 20 on a button. No title repeats, so a late tap can't answer another question.
const STEPS = [
  { id: 'rating', kind: 'list', button: 'Choose a rating', body: (s) => `Thank you for visiting ${s.projectName}. We have six short questions.\n\nHow was your visit overall?`,
    options: [['5', '5 Excellent'], ['4', '4 Very good'], ['3', '3 Good'], ['2', '2 Fair'], ['1', '1 Poor']] },
  { id: 'liked', kind: 'list', button: 'Choose one', body: () => 'What did you like most?',
    options: [['location', 'The location'], ['layout', 'The home layout'], ['balconies', 'The balconies'], ['amenities', 'The amenities'], ['design', 'The building design'], ['team', "The team's guidance"]] },
  { id: 'concerns', kind: 'list', button: 'Choose one', body: () => 'What is most on your mind now?',
    options: [['price', 'Price or payment plan'], ['size', 'Size or layout'], ['location', 'Location'], ['possession', 'Possession date'], ['comparing', 'Comparing other projects'], ['family', 'Discussing with family'], ['nothing', 'Nothing, all clear']] },
  { id: 'next', kind: 'buttons', body: () => 'What would you like next?',
    options: [['call', 'A call from the team'], ['visit', 'Another visit'], ['none', 'Nothing for now']] },
  { id: 'comment', kind: 'buttons', body: () => 'Is there anything else you would like to tell us? Type it here, or tap Skip.',
    options: [['skip', 'Skip']] },
  { id: 'consent', kind: 'buttons', body: (s) => `Would you like updates about ${s.projectName} on WhatsApp? You can reply STOP at any time.`,
    options: [['yes', 'Yes, send updates'], ['no', 'No, thank you']] },
];
const REVISABLE = ['rating', 'liked', 'concerns'];   // tapping an earlier list again changes that answer
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// ALTEZZA is ready to move into, so the possession date is not offered there
const stepFor = (id, project) => {
  const step = STEPS.find((x) => x.id === id);
  return step && project === 'altezza' ? { ...step, options: step.options.filter(([v]) => v !== 'possession') } : step;
};
const byTitle = (step, text) => step.options.find(([, title]) => norm(title) === norm(text))?.[0];
const byNumber = (step, text) => {
  const n = /^\s*(\d)\s*\.?\s*$/.exec(text)?.[1];
  if (!n) return undefined;
  return step.id === 'rating' ? step.options.find(([v]) => v === n)?.[0] : step.options[Number(n) - 1]?.[0];
};
// The same question as plain text, for when a tappable message can't be sent
export const asText = (step, body) => `${body}\n\n${step.options.map(([, title], i) => (step.id === 'rating' ? title : `${i + 1}. ${title}`)).join('\n')}${step.id === 'comment' ? '' : '\n\nReply with a number.'}`;

export async function feedbackMode(env) {
  const v = (await env.DB.prepare("SELECT value FROM settings WHERE key='wa_fb_mode'").first())?.value;
  return ['off', 'test', 'on'].includes(v) ? v : 'test';
}

// Our own questions come back through Wati's "message sent" webhook: true while that echo is due
export async function justAsked(env, phone) {
  return !!(await env.DB.prepare('SELECT 1 FROM wa_feedback WHERE phone=? AND updated_at>?').bind(phone, now() - 30).first());
}

// ch = { testNumbers, send(text, leadId), ask(step, body, leadId), alert(text) }    m = { phone, id, name, ts, type, text }
// Returns true when the message belonged to the feedback chat, so nothing else should answer it.
export async function feedbackChat(env, ch, m) {
  const started = START.exec(norm(m.text));
  // The bare word "feedback" is not enough to start the questions
  const starts = !!started && norm(m.text) !== 'feedback' && norm(m.text) !== 'my feedback';
  const t = now();
  let s = await env.DB.prepare('SELECT * FROM wa_feedback WHERE phone=? AND updated_at>?').bind(m.phone, t - SESSION_TTL).first();
  if (!starts && !s) return false;
  if (!m.text || !['text', 'button', 'interactive'].includes(m.type)) return false;

  const mode = await feedbackMode(env);
  if (mode === 'off') return false;
  if (mode === 'test') {
    const allowed = `${env.SUPER_ADMIN_PHONES || ''},${ch.testNumbers}`.split(',').map((x) => normalisePhone(x)).filter(Boolean);
    if (!allowed.includes(m.phone)) return false;
  }

  const tapped = m.type !== 'text';
  if (!starts && s.step === 'done') return tapped && STEPS.some((x) => byTitle(x, m.text) !== undefined);   // late tap on an old question

  // Wati can deliver a webhook more than once
  const mid = `fb:${m.id || await sha256(`${m.phone}:${m.text}:${m.ts || ''}`)}`.slice(0, 200);
  if (!(await env.DB.prepare('INSERT OR IGNORE INTO wa_seen (message_id, ts) VALUES (?,?)').bind(mid, t).run()).meta?.changes) return true;

  if (starts) {
    const lead = await env.DB.prepare('SELECT id, name FROM leads WHERE phone=?').bind(m.phone).first();
    // Starting again part-way keeps the same answers row. A double tap within 10 seconds is ignored.
    const keep = s && s.step !== 'done' && s.project === (started[1] || DEFAULT_PROJECT) ? s.feedback_id : null;
    const r = await env.DB.prepare(
      `INSERT INTO wa_feedback (phone, project, lead_id, name, feedback_id, step, answers, misses, updated_at) VALUES (?,?,?,?,?,'rating','{}',0,?)
       ON CONFLICT(phone) DO UPDATE SET project=excluded.project, lead_id=excluded.lead_id, name=excluded.name, feedback_id=excluded.feedback_id, step='rating', answers='{}', misses=0, updated_at=excluded.updated_at
       WHERE wa_feedback.updated_at < excluded.updated_at - 10 OR wa_feedback.step != 'rating' OR wa_feedback.project != excluded.project`
    ).bind(m.phone, started[1] || DEFAULT_PROJECT, lead?.id || null, lead?.name || m.name || 'WhatsApp visitor', keep, t).run();
    if (!r.meta?.changes) return true;
    s = await load(env, m.phone);
    await ask(ch, s, STEPS[0]);
    return true;
  }

  s = await load(env, m.phone);
  const step = stepFor(s.step, s.project);
  if (!step) return false;

  if (!tapped && /^(stop|cancel|exit|unsubscribe)$/.test(norm(m.text))) {
    await move(env, s, 'done');
    await ch.send('We have stopped the questions. Thank you for your time.', s.lead_id);
    return true;
  }

  let value = byTitle(step, m.text) ?? byNumber(step, m.text);
  if (value === undefined && tapped) {
    const earlier = STEPS.find((x) => byTitle(x, m.text) !== undefined);
    if (earlier && REVISABLE.includes(earlier.id) && s.answers[earlier.id] !== undefined) {
      s.answers[earlier.id] = byTitle(earlier, m.text);
      await env.DB.prepare('UPDATE wa_feedback SET answers=? WHERE phone=?').bind(JSON.stringify(s.answers), s.phone).run();
      await saveAnswers(env, s);
    }
    return true;
  }
  if (step.id === 'comment' && value !== 'skip') { addNote(s, m.text); value = 'typed'; }

  if (value === undefined) {
    // Something other than an answer. Keep it for the team, ask once more, then hand over.
    addNote(s, m.text);
    if (s.misses < 1) {
      await env.DB.prepare('UPDATE wa_feedback SET answers=?, misses=misses+1, updated_at=? WHERE phone=?').bind(JSON.stringify(s.answers), t, s.phone).run();
      await saveAnswers(env, s);
      await ask(ch, s, step, 'Please choose one of the answers, or reply STOP to finish here.\n\n');
      return true;
    }
    if (!(await move(env, s, 'done'))) return true;
    await saveAnswers(env, s);
    if (s.lead_id) await addRequest(env, s.lead_id, 'callback', clean(`WhatsApp message during feedback: ${s.answers.notes.join(' / ')}`, 300), t);
    await ch.send('Thank you. We have passed your message to our team.', s.lead_id);
    await ch.alert(`💬 Message during WhatsApp feedback from ${s.name} (${showPhone(s.phone)}): ${clean(s.answers.notes.join(' / '), 300)}`);
    return true;
  }

  s.answers[step.id] = value;
  const following = stepFor(STEPS[STEPS.findIndex((x) => x.id === step.id) + 1]?.id, s.project);
  if (!(await move(env, s, following?.id || 'done'))) return true;   // a second tap got here first
  await saveAnswers(env, s);
  if (step.id === 'next' && s.lead_id) {
    if (value === 'call') await addRequest(env, s.lead_id, 'callback', 'From site visit feedback', t);
    if (value === 'visit') await addRequest(env, s.lead_id, 'site_visit', 'From site visit feedback', t);
  }
  if (following) { await ask(ch, s, following); return true; }

  const next = s.answers.next;
  await ch.send(`Thank you${s.lead_id ? `, ${s.name.split(' ')[0]}` : ''}. We have your feedback.${next === 'call' ? ' Our team will call you.' : next === 'visit' ? ' Our team will contact you to plan your next visit.' : ''}`, s.lead_id);
  await ch.alert(`📝 Site visit feedback on WhatsApp, ${s.projectName}: ${s.answers.rating}/5 from ${s.name} (${showPhone(s.phone)})${next === 'call' ? ' · wants a call' : next === 'visit' ? ' · wants to visit again' : ''}`);
  return true;
}

const addNote = (s, text) => { s.answers.notes = [...(s.answers.notes || []), clean(text, 600)]; };
const ask = (ch, s, step, prefix = '') => ch.ask(step, prefix + step.body(s), s.lead_id);

async function load(env, phone) {
  const s = await env.DB.prepare('SELECT * FROM wa_feedback WHERE phone=?').bind(phone).first();
  return { ...s, answers: JSON.parse(s.answers || '{}'), projectName: PROJECTS[s.project]?.name || PROJECTS[DEFAULT_PROJECT].name };
}

// Moves on only if the chat is still on the step we read, so two quick taps can't both advance it
async function move(env, s, to) {
  const r = await env.DB.prepare('UPDATE wa_feedback SET step=?, answers=?, misses=0, updated_at=? WHERE phone=? AND step=?').bind(to, JSON.stringify(s.answers), now(), s.phone, s.step).run();
  return !!r.meta?.changes;
}

// Saved after every answer from the rating on, so an unfinished chat still counts
async function saveAnswers(env, s) {
  const a = s.answers;
  if (!a.rating) return;
  const one = (v) => JSON.stringify(v ? [v] : []);
  const vals = [Number(a.rating), one(a.liked), one(a.concerns), a.next || null, clean((a.notes || []).join(' / '), 1000) || null, a.consent === 'yes' ? 1 : 0];
  if (s.feedback_id) {
    await env.DB.prepare('UPDATE visit_feedback SET rating=?, liked=?, concerns=?, next_step=?, comment=?, wa_consent=? WHERE id=?').bind(...vals, s.feedback_id).run();
    return;
  }
  const r = await env.DB.prepare("INSERT INTO visit_feedback (rating, liked, concerns, next_step, comment, wa_consent, project, lead_id, via, name, phone, created_at) VALUES (?,?,?,?,?,?,?,?,'whatsapp',?,?,?)")
    .bind(...vals, s.project, s.lead_id, s.name, s.phone, now()).run();
  s.feedback_id = r.meta.last_row_id;
  await env.DB.prepare('UPDATE wa_feedback SET feedback_id=? WHERE phone=?').bind(s.feedback_id, s.phone).run();
}
