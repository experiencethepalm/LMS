// Buttons on the automatic WhatsApp messages, answered in the chat itself because nobody watches the Wati inbox.
//   Book a visit / Change day or time   client picks a day, then a time; the site visit request is updated
//   Change the time                     client picks a time; the call back request is updated
//   Request a call                      goes on the request list
//   Chat here instead                   Ask The Palm answers. Where AI replies are not on, the question goes on the request list.
// Typed answers are kept on the request, so the team sees them in the dashboard and calls.
import { now, clean, showPhone, sha256 } from './lib.js';
import { PROJECTS } from './projects.js';

const DAY = 86400;
const TAP_WINDOW = 7 * DAY;     // buttons are ours for a week after the message
const TYPED_WINDOW = DAY;       // a typed answer belongs to our question for a day

// Request list names (same as the website form) and the button titles, at most 20 characters
const SLOTS = [['Morning (10–1)', 'Morning, 10 to 1 pm'], ['Afternoon (1–4)', 'Afternoon, 1 to 4 pm'], ['Evening (4–7)', 'Evening, 4 to 7 pm']];
const TAPS = {
  'book a visit': { kind: 'site_visit', step: 'day', note: 'Tapped "Book a visit" on WhatsApp' },
  'change day or time': { kind: 'site_visit', step: 'day', note: 'Wants another day or time' },
  'change the time': { kind: 'callback', step: 'slot', note: 'Wants another time' },
  'request a call': { kind: 'callback', step: 'done', note: 'Tapped "Request a call" on WhatsApp' },
  'chat here instead': { kind: 'callback', step: 'chat', note: 'Prefers to chat on WhatsApp' },
};
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Words that make a typed message an answer to "which day / what time?"
const TIME_WORDS = /\b(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?s?\b|\b(today|tomorrow|tonight|morning|afternoon|evening|noon|weekends?|weekdays?|next week|anytime|any time|o'?clock)\b|\b(jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\s*\d|\d\s*(st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b\d{1,2}([:.]\d{2})?\s*(am|pm|baje|vage)\b|\b\d{1,2}[/-]\d{1,2}\b/i;

// The next seven days in India, starting tomorrow: [['2027-01-01', 'Friday, 1 January'], ...]
export function nextDays(t = now()) {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date((t + 19800 + (i + 1) * DAY) * 1000);
    return [d.toISOString().slice(0, 10), new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(d)];
  });
}
const dayName = (date) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
const DAY_TITLE = /^(mon|tues|wednes|thurs|fri|satur|sun)day \d{1,2} [a-z]+$/;
const byText = (options, text) => options.find(([, title]) => norm(title) === norm(text))?.[0];
const byNumber = (options, text) => { const n = /^\s*(\d)\s*\.?\s*$/.exec(text)?.[1]; return n && options[Number(n) - 1]?.[0]; };

const askDay = (ch, s) => ch.ask({ kind: 'list', button: 'Choose a day', section: 'Days', options: nextDays() }, 'Which day would suit you for the visit?', s.lead_id);
const askSlot = (ch, s) => ch.ask({ kind: 'buttons', options: SLOTS }, s.kind === 'site_visit' ? `What time on ${dayName(s.date)}?` : 'What time should we call you?', s.lead_id);

// ch = { canAnswer, send(text, leadId), ask(step, body, leadId), openChat(project), alert(text) }    m = { phone, id, type, text, ts }
// Both return true when the message was ours, so nothing else should answer it.
export async function pickerTap(env, ch, m) {
  if (!['button', 'interactive'].includes(m.type)) return false;
  const t = now();
  const tap = TAPS[norm(m.text)];
  if (tap) {
    const last = await env.DB.prepare(
      "SELECT a.project, a.lead_id FROM wa_auto a JOIN leads l ON l.id=a.lead_id WHERE l.phone=? AND a.status='sent' AND a.sent_at>? ORDER BY a.sent_at DESC, a.id DESC LIMIT 1"
    ).bind(m.phone, t - TAP_WINDOW).first();
    if (!last) return false;
    if (!(await firstTime(env, m, t))) return true;
    const step = tap.step === 'chat' && !ch.canAnswer ? 'question' : tap.step;
    const s = { phone: m.phone, lead_id: last.lead_id, project: last.project, kind: tap.kind, step, date: null };
    await save(env, s, t);
    await putRequest(env, s, { note: tap.note }, t);
    if (step === 'day') await askDay(ch, s);
    else if (step === 'slot') await askSlot(ch, s);
    else if (step === 'done') await ch.send('Thank you. Our team will call you on this number.', s.lead_id);
    else if (step === 'question') await ch.send('Of course. Please type your question here. Our team will read it and call you with the answer.', s.lead_id);
    else {
      await ch.openChat(s.project);
      await ch.send(`Of course. Please type your question about ${PROJECTS[s.project]?.name || 'the project'} here, and I will answer it now.`, s.lead_id);
    }
    await tell(env, ch, s, tap.note);
    return true;
  }

  // A tap on one of our days or times. Tapping an older list again changes the answer.
  const slot = byText(SLOTS, m.text), isDay = DAY_TITLE.test(norm(m.text));
  if (!slot && !isDay) return false;
  const s = await load(env, m.phone, t - TAP_WINDOW);
  if (!s || (isDay && s.kind !== 'site_visit')) return false;
  if (!(await firstTime(env, m, t))) return true;
  return isDay ? pickDay(env, ch, s, byText(nextDays(t), m.text), t) : pickSlot(env, ch, s, slot, t);
}

export async function pickerText(env, ch, m) {
  if (m.type !== 'text' || !m.text) return false;
  const t = now();
  const s = await load(env, m.phone, t - TYPED_WINDOW);
  if (!s || !['day', 'slot', 'question'].includes(s.step) || /^(stop|unsubscribe)$/.test(norm(m.text))) return false;
  // The list goes out as numbered text when Wati can't send it
  const picked = s.step === 'day' ? byNumber(nextDays(t), m.text) || byText(nextDays(t), m.text) : s.step === 'slot' ? byNumber(SLOTS, m.text) || byText(SLOTS, m.text) : null;
  // Anything that isn't about a day or time is a normal question: leave it to Ask The Palm where it is on
  if (!picked && s.step !== 'question' && ch.canAnswer && !TIME_WORDS.test(m.text)) return false;
  if (!(await firstTime(env, m, t))) return true;
  if (picked) return s.step === 'day' ? pickDay(env, ch, s, picked, t) : pickSlot(env, ch, s, picked, t);

  await putRequest(env, s, { note: `Wrote on WhatsApp: ${clean(m.text, 300)}` }, t);
  // Stay on "question" so a second line is kept too, but thank them only once
  const again = s.step === 'question' && s.date === 'thanked';
  await save(env, { ...s, step: s.step === 'question' ? 'question' : 'done', date: s.step === 'question' ? 'thanked' : s.date }, t);
  if (!again) await ch.send(s.step === 'question' ? 'Thank you. We have passed this to our team, and they will call you on this number.' : `Thank you. We have noted this, and our team will call you to confirm the time.`, s.lead_id);
  await tell(env, ch, s, `wrote: ${clean(m.text, 200)}`);
  return true;
}

// Our own questions come back through Wati's "message sent" webhook: true while that echo is due
export async function justPicked(env, phone) {
  return !!(await env.DB.prepare('SELECT 1 FROM wa_pick WHERE phone=? AND updated_at>?').bind(phone, now() - 30).first());
}

async function pickDay(env, ch, s, date, t) {
  const next = { ...s, step: date ? 'slot' : 'day', date: date || null };
  await save(env, next, t);
  if (date) await askSlot(ch, next); else await askDay(ch, next);   // that day has passed: offer the current ones
  return true;
}

async function pickSlot(env, ch, s, slot, t) {
  if (s.kind === 'site_visit' && (!s.date || !nextDays(t).some(([d]) => d === s.date))) {
    await save(env, { ...s, step: 'day', date: null }, t);
    await askDay(ch, s);
    return true;
  }
  await save(env, { ...s, step: 'done' }, t);
  await putRequest(env, s, { date: s.date, slot, note: 'Chosen on WhatsApp' }, t);
  const time = SLOTS.find(([v]) => v === slot)[1];
  await ch.send(s.kind === 'site_visit'
    ? `Thank you. We have your visit request for ${dayName(s.date)}, ${time.toLowerCase()}. Our team will call you to confirm.`
    : `Thank you. Our team will call you on this number in the ${time.toLowerCase()}.`, s.lead_id);
  await tell(env, ch, s, `chose ${s.date ? `${dayName(s.date)}, ` : ''}${time}`);
  return true;
}

// One open request per kind: what the client chose or wrote is added to it
export async function putRequest(env, s, { date, slot, note }, t) {
  const line = `${note} (${PROJECTS[s.project]?.name || s.project})`;
  const open = await env.DB.prepare('SELECT id, message FROM requests WHERE lead_id=? AND kind=? AND handled=0 ORDER BY id DESC LIMIT 1').bind(s.lead_id, s.kind).first();
  if (!open) {
    await env.DB.prepare('INSERT INTO requests (lead_id, kind, preferred_date, slot, message, created_at) VALUES (?,?,?,?,?,?)').bind(s.lead_id, s.kind, date || null, slot || null, line, t).run();
  } else {
    const was = String(open.message || '');
    const message = was.includes(line) ? was : [was, line].filter(Boolean).join(' · ').slice(0, 1500);
    await env.DB.prepare('UPDATE requests SET message=?, preferred_date=COALESCE(?,preferred_date), slot=COALESCE(?,slot) WHERE id=?').bind(message, date || null, slot || null, open.id).run();
  }
  await env.DB.prepare('UPDATE leads SET last_seen=? WHERE id=?').bind(t, s.lead_id).run();
}

const tell = async (env, ch, s, what) => {
  const lead = await env.DB.prepare('SELECT name FROM leads WHERE id=?').bind(s.lead_id).first();
  await ch.alert(`💬 ${lead?.name || 'Client'} (${showPhone(s.phone)}), ${PROJECTS[s.project]?.name || s.project}, ${s.kind === 'site_visit' ? 'site visit' : 'call back'}: ${what}`);
};
const load = (env, phone, since) => env.DB.prepare('SELECT * FROM wa_pick WHERE phone=? AND updated_at>?').bind(phone, since).first();
const save = (env, s, t) => env.DB.prepare(
  `INSERT INTO wa_pick (phone, lead_id, project, kind, step, date, updated_at) VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(phone) DO UPDATE SET lead_id=excluded.lead_id, project=excluded.project, kind=excluded.kind, step=excluded.step, date=excluded.date, updated_at=excluded.updated_at`
).bind(s.phone, s.lead_id, s.project, s.kind, s.step, s.date || null, t).run();

// Wati can deliver a webhook more than once
async function firstTime(env, m, t) {
  const mid = `auto:${m.id || await sha256(`${m.phone}:${m.text}:${m.ts || ''}`)}`.slice(0, 200);
  return !!(await env.DB.prepare('INSERT OR IGNORE INTO wa_seen (message_id, ts) VALUES (?,?)').bind(mid, t).run()).meta?.changes;
}
