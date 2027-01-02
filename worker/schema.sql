-- The Palm Unity lead platform — Cloudflare D1 schema
-- Apply with: npx wrangler d1 execute palm-leads --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS salespeople (
  code        TEXT PRIMARY KEY,          -- used in share links: ?ref=CODE
  name        TEXT NOT NULL,
  phone       TEXT,
  pin_hash    TEXT,                      -- dashboard login PIN (hashed)
  share_id    TEXT,                      -- opaque id used in share links: ?r=share_id
  role        TEXT DEFAULT 'sales',      -- super_admin | sales | channel_partner
  company     TEXT,                      -- channel partner's firm
  created_by  TEXT,                      -- user code who added this user
  last_login  INTEGER,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  phone       TEXT NOT NULL UNIQUE,      -- Indian mobile as 10 digits; other countries as +<code><number>
  name        TEXT NOT NULL,
  profession  TEXT,
  first_ref   TEXT,                      -- salesperson credited at first verification
  last_ref    TEXT,                      -- salesperson link used most recently
  source      TEXT,                      -- utm_source / campaign, if present
  created_at  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  sessions    INTEGER NOT NULL DEFAULT 1,
  referred_by INTEGER,                   -- lead id of the buyer whose link they opened
  assigned_to TEXT,                      -- sales team member responsible for follow-up
  internal    INTEGER DEFAULT 0,         -- 1 = team/test entry, -1 = kept as client, 0 = auto (team numbers hidden)
  share_id    TEXT,                      -- this buyer's own share id (?r=...) for forwarding to family
  status      TEXT NOT NULL DEFAULT 'new',   -- new | contacted | visit_booked | visited | negotiating | booked | lost
  notes       TEXT,
  email       TEXT,
  crm_id      TEXT,                      -- the lead's ID in the CRM (kept in sync both ways)
  invite_id   TEXT,                      -- personal link id (?i=...) given to the CRM
  verified_at INTEGER,                   -- when they verified on WhatsApp (NULL = pushed from CRM, not verified yet)
  gclid       TEXT                       -- Google Ads click ID when they arrived from an ad (for offline conversion import)
);

CREATE TABLE IF NOT EXISTS otps (
  phone       TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  ip          TEXT,
  pending     TEXT,                      -- JSON: name, profession, ref, source
  purpose     TEXT DEFAULT 'buyer'       -- buyer | staff
);
CREATE INDEX IF NOT EXISTS idx_otps_phone ON otps(phone, created_at);
CREATE INDEX IF NOT EXISTS idx_otps_ip ON otps(ip, created_at);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id     INTEGER NOT NULL,
  type        TEXT NOT NULL,             -- dwell | floorplan_open | brochure_open | gallery_open | walkthrough_play | cta | session_start
  target      TEXT,                      -- section id, plan id, cta name
  value       REAL,                      -- seconds for dwell
  ts          INTEGER NOT NULL,
  project     TEXT                       -- unity | altezza (NULL = before projects were tracked → unity)
);
CREATE INDEX IF NOT EXISTS idx_events_lead ON events(lead_id, ts);

CREATE TABLE IF NOT EXISTS chats (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id     INTEGER NOT NULL,
  role        TEXT NOT NULL,             -- user | assistant
  content     TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  project     TEXT
);
CREATE INDEX IF NOT EXISTS idx_chats_lead ON chats(lead_id, ts);

CREATE TABLE IF NOT EXISTS requests (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id         INTEGER NOT NULL,
  kind            TEXT NOT NULL,         -- site_visit | callback
  preferred_date  TEXT,
  slot            TEXT,
  message         TEXT,
  created_at      INTEGER NOT NULL,
  handled         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_requests_lead ON requests(lead_id);

-- Every open of a shared link (before or after verification), for referral reach
CREATE TABLE IF NOT EXISTS link_opens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ref           TEXT NOT NULL,           -- share id used
  sales_code    TEXT,                    -- salesperson credited
  by_lead       INTEGER,                 -- buyer who shared it (null = salesperson's own link)
  device        TEXT,                    -- random per-browser id
  ip            TEXT,
  ts            INTEGER NOT NULL,
  verified_lead INTEGER                  -- filled in once that device verifies
);
CREATE INDEX IF NOT EXISTS idx_opens_by ON link_opens(by_lead, ts);
CREATE INDEX IF NOT EXISTS idx_opens_device ON link_opens(device);

-- Follow-ups planned by the sales team (for a client or a channel partner)
CREATE TABLE IF NOT EXISTS followups (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id       INTEGER,
  partner_code  TEXT,
  assigned_to   TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'call',   -- call | whatsapp | meeting | site_visit | other
  due_at        INTEGER NOT NULL,
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'open',   -- open | done | cancelled
  outcome       TEXT,
  done_at       INTEGER,
  done_by       TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fu_assignee ON followups(assigned_to, status, due_at);
CREATE INDEX IF NOT EXISTS idx_fu_lead ON followups(lead_id);
CREATE INDEX IF NOT EXISTS idx_fu_partner ON followups(partner_code);

-- What staff did in the dashboard (super admin view)
CREATE TABLE IF NOT EXISTS staff_activity (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_code    TEXT NOT NULL,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    TEXT,
  detail       TEXT,
  ts           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_staff_user ON staff_activity(user_code, ts);
CREATE INDEX IF NOT EXISTS idx_staff_target ON staff_activity(target_type, target_id);

CREATE TABLE IF NOT EXISTS api_keys (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  key_hash    TEXT NOT NULL UNIQUE,
  prefix      TEXT,
  created_by  TEXT,
  created_at  INTEGER NOT NULL,
  last_used   INTEGER,
  active      INTEGER NOT NULL DEFAULT 1
);

-- Key/value settings managed from the dashboard (e.g. outbound CRM connection). Secrets live here, never in the repo.
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT,
  updated_at  INTEGER,
  updated_by  TEXT
);

-- Questions the AI assistant couldn't answer from its knowledge (shown to super admins)
CREATE TABLE IF NOT EXISTS ai_gaps (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id     INTEGER,
  question    TEXT NOT NULL,
  reply       TEXT,
  created_at  INTEGER NOT NULL,
  status      TEXT DEFAULT 'open',      -- open | resolved | dismissed
  resolved_at INTEGER,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_gaps_status ON ai_gaps(status, created_at);

-- "Team updates" added to the assistant's knowledge from the dashboard (latest row is live)
CREATE TABLE IF NOT EXISTS knowledge_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  content     TEXT NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  created_by  TEXT
);

-- Debug console: calls to/from Reecosys and Wati (latest ~3000 kept)
CREATE TABLE IF NOT EXISTS api_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  direction TEXT NOT NULL,
  service TEXT NOT NULL,
  method TEXT,
  url TEXT,
  request TEXT,
  status INTEGER,
  response TEXT,
  ms INTEGER,
  lead_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_log_lead ON api_log(lead_id);

-- Which projects each client is interested in (one client can follow several projects)
CREATE TABLE IF NOT EXISTS lead_projects (
  lead_id INTEGER NOT NULL,
  project TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  first_ref TEXT,
  PRIMARY KEY (lead_id, project)
);
CREATE INDEX IF NOT EXISTS idx_lead_projects_project ON lead_projects(project);

-- Inventory per project: homes, status (available | hold | sold | resale | lease) and prices. Edited by super admins in the dashboard.
CREATE TABLE IF NOT EXISTS inv_units (
  project     TEXT NOT NULL,
  unit        TEXT NOT NULL,
  floor       TEXT,
  wing        TEXT,
  type        TEXT,
  facing      TEXT,
  sort        INTEGER DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'available',
  price_lakh  REAL,
  rent_month  REAL,
  hold_for    TEXT,
  hold_until  INTEGER,
  note        TEXT,
  updated_at  INTEGER,
  updated_by  TEXT,
  PRIMARY KEY (project, unit)
);
-- Other charges per home type (JSON list of {label, lakh})
CREATE TABLE IF NOT EXISTS inv_charges (
  project     TEXT NOT NULL,
  type        TEXT NOT NULL,
  charges     TEXT,
  updated_at  INTEGER,
  updated_by  TEXT,
  PRIMARY KEY (project, type)
);
CREATE TABLE IF NOT EXISTS inv_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL,
  unit        TEXT,
  field       TEXT,
  old_value   TEXT,
  new_value   TEXT,
  ts          INTEGER NOT NULL,
  by_code     TEXT
);
CREATE INDEX IF NOT EXISTS idx_inv_log ON inv_log(project, unit, id);

-- WhatsApp AI replies (Wati): one row per WhatsApp chat
CREATE TABLE IF NOT EXISTS wa_threads (
  phone            TEXT PRIMARY KEY,     -- 10-digit mobile
  project          TEXT,                 -- unity | altezza, once known
  asked_project_at INTEGER,              -- when the bot asked "which project?"
  paused_until     INTEGER,              -- bot stays quiet until then (a team member is handling the chat)
  last_bot_text    TEXT,                 -- last thing the bot sent (to recognise its own "sent" echo)
  last_bot_at      INTEGER
);
-- Wati message ids already handled (Wati can deliver a webhook more than once)
CREATE TABLE IF NOT EXISTS wa_seen (
  message_id TEXT PRIMARY KEY,
  ts         INTEGER NOT NULL
);

-- Answers to the site visit feedback form (feedback.html). lead_id is empty when the number isn't in the client list.
CREATE TABLE IF NOT EXISTS visit_feedback (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project     TEXT NOT NULL,
  lead_id     INTEGER,
  via         TEXT NOT NULL,             -- link = personal link, typed = typed their own number, whatsapp = answered in the chat
  name        TEXT NOT NULL,
  phone       TEXT NOT NULL,
  rating      INTEGER NOT NULL,          -- 1 to 5
  liked       TEXT,                      -- JSON list of option ids
  concerns    TEXT,                      -- JSON list of option ids
  next_step   TEXT,                      -- call | visit | none
  comment     TEXT,
  wa_consent  INTEGER NOT NULL DEFAULT 0, -- 1 = ticked "send me updates on WhatsApp"
  ip          TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_lead ON visit_feedback(lead_id);
CREATE INDEX IF NOT EXISTS idx_feedback_ip ON visit_feedback(ip, created_at);

-- Feedback questions in progress on WhatsApp: one row per number (answers are copied to visit_feedback as they come in)
CREATE TABLE IF NOT EXISTS wa_feedback (
  phone       TEXT PRIMARY KEY,
  project     TEXT NOT NULL,
  lead_id     INTEGER,
  name        TEXT,
  feedback_id INTEGER,                   -- visit_feedback row, once they have given a rating
  step        TEXT NOT NULL,             -- question we are waiting on, or done
  answers     TEXT NOT NULL DEFAULT '{}',
  misses      INTEGER NOT NULL DEFAULT 0, -- replies in a row that were not an answer
  updated_at  INTEGER NOT NULL
);

-- Automatic WhatsApp messages: one row per message, sent once (worker/src/auto-messages.js)
CREATE TABLE IF NOT EXISTS wa_auto (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id     INTEGER NOT NULL,
  project     TEXT NOT NULL,
  kind        TEXT NOT NULL,             -- verified | site_visit | callback | intro (lead_id 0 = a test from the dashboard)
  params      TEXT NOT NULL,             -- JSON: template variables
  status      TEXT NOT NULL,             -- pending | sending | sent | failed | skipped
  error       TEXT,
  due_at      INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  sent_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wa_auto_lead ON wa_auto(lead_id, created_at);
CREATE INDEX IF NOT EXISTS idx_wa_auto_due ON wa_auto(status, due_at);

-- Numbers that replied STOP to a promotional WhatsApp message
CREATE TABLE IF NOT EXISTS wa_stop (
  phone      TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Day and time a client is choosing after tapping a button on an automatic message (worker/src/auto-picker.js)
CREATE TABLE IF NOT EXISTS wa_pick (
  phone      TEXT PRIMARY KEY,
  lead_id    INTEGER NOT NULL,
  project    TEXT NOT NULL,
  kind       TEXT NOT NULL,              -- site_visit | callback
  step       TEXT NOT NULL,              -- day | slot | question | chat | done
  date       TEXT,                       -- chosen day (YYYY-MM-DD)
  updated_at INTEGER NOT NULL
);
