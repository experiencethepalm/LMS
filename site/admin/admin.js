/* The Palm Unity — team dashboard (super admin & sales team) */
(() => {
  const C = window.UNITY_CONFIG;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATUSES = { new: 'New', contacted: 'Contacted', visit_booked: 'Visit booked', visited: 'Visited', negotiating: 'Negotiating', booked: 'Booked ✓', lost: 'Lost' };
  const ROLES = { super_admin: 'Super admin', sales: 'Sales team', channel_partner: 'Channel partner' };
  const KINDS = { call: 'Call', whatsapp: 'WhatsApp', meeting: 'Meeting', site_visit: 'Site visit', other: 'Other' };
  const SECTION_NAMES = { story: 'Story', overview: 'Overview', highlights: 'Highlights', gallery: 'Gallery', floorplans: 'Floor plans', payment: 'Payment plan', amenities: 'Amenities', specifications: 'Specs', location: 'Location', visit: 'Visit' };
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} }, del: (k) => { try { localStorage.removeItem(k); } catch {} } };

  // The dashboard lives at admin.thepalm.in. Old addresses forward there and carry the sign-in across,
  // so nobody has to log in again.
  if (C.ADMIN_URL && location.origin !== new URL(C.ADMIN_URL).origin) {
    const t = store.get('unity_staff');
    location.replace(C.ADMIN_URL.replace(/\/?$/, '/') + (t ? `#handoff=${encodeURIComponent(t)}` : ''));
    return;
  }
  // Facebook's sign-up window comes back here: pass the one-time code to the dashboard tab that opened it, then close
  const back = new URLSearchParams(location.search);
  if (/^wa-/.test(back.get('state') || '')) {
    history.replaceState(null, '', location.pathname);
    new BroadcastChannel('wa_connect').postMessage({ state: back.get('state'), code: back.get('code') || '', error: back.get('error_description') || back.get('error_message') || back.get('error') || '' });
    setTimeout(() => window.close(), 300);
    document.body.textContent = 'You can close this window and go back to the dashboard.';
    return;
  }
  const hand = location.hash.match(/handoff=([^&]+)/);
  if (hand) { store.set('unity_staff', decodeURIComponent(hand[1])); history.replaceState(null, '', location.pathname + location.search); }
  let token = store.get('unity_staff');
  let me = null, siteUrl = '', team = [], leadsCache = [], tab = 'followups';

  const ago = (t) => { if (!t) return '—'; const s = Date.now() / 1000 - t; if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; return `${Math.round(s / 86400)} d ago`; };
  const when = (t) => (t ? new Date(t * 1000).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
  const day = (t) => new Date(t * 1000).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const time = (t) => new Date(t * 1000).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  const localNow = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
  const toast = (m) => { const d = document.createElement('div'); d.className = 'toast'; d.textContent = m; document.body.appendChild(d); setTimeout(() => d.remove(), 2200); };
  const isSuper = () => me && me.role === 'super_admin';
  // datetime-local helpers (local time)
  const toLocalInput = (t) => { const d = new Date(t * 1000); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
  const fromLocalInput = (v) => (v ? Math.floor(new Date(v).getTime() / 1000) : 0);
  const tomorrow11 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(11, 0, 0, 0); return Math.floor(d / 1000); };

  // Thin progress bar at the top while anything is loading
  let busyN = 0, busyT = null;
  const busy = (d) => {
    busyN = Math.max(0, busyN + d);
    const bar = document.getElementById('topProgress'); if (!bar) return;
    clearTimeout(busyT);
    if (busyN) busyT = setTimeout(() => bar.classList.add('on'), 120); else bar.classList.remove('on');
  };
  async function api(path, opts = {}) {
    busy(1);
    let res;
    try { res = await fetch(C.API_BASE + path, { ...opts, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(opts.headers || {}) } }); }
    finally { busy(-1); }
    if (res.status === 401 && token) { logout(); throw new Error('Session expired'); }
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'Something went wrong');
    return d;
  }

  // Indian mobiles are stored as 10 digits, other countries as + and the full number
  const telNo = (p) => (String(p || '').startsWith('+') ? p : `+91${p}`);
  const waNo = (p) => telNo(p).slice(1);
  const showNo = (p) => (!p ? '' : String(p).startsWith('+') ? p : `+91 ${p}`);

  // ---------- Login: phone + WhatsApp OTP ----------
  let loginPhone = '';
  $('#phoneForm').onsubmit = async (e) => {
    e.preventDefault();
    const err = $('#phoneError'); err.textContent = '';
    loginPhone = e.target.elements.phone.value.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').replace(/^0/, '');
    if (!/^[6-9]\d{9}$/.test(loginPhone)) return (err.textContent = 'Enter a valid 10-digit mobile number.');
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      const r = await api('/api/admin/otp/start', { method: 'POST', body: JSON.stringify({ phone: loginPhone }) });
      $('#phoneForm').classList.add('hidden'); $('#codeForm').classList.remove('hidden');
      $('#codeSent').textContent = `Hi ${r.name || ''} — enter the code sent on WhatsApp to +91 ${loginPhone}.`;
      if (r.devCode) { $('#devNote').textContent = `Test mode — code ${r.devCode}`; $('#devNote').classList.remove('hidden'); }
      $('#codeForm').elements.code.focus();
    } catch (ex) { err.textContent = ex.message; }
    btn.disabled = false;
  };
  $('#codeForm').onsubmit = async (e) => {
    e.preventDefault();
    const err = $('#codeError'); err.textContent = '';
    try {
      const r = await api('/api/admin/otp/verify', { method: 'POST', body: JSON.stringify({ phone: loginPhone, code: e.target.elements.code.value }) });
      token = r.token; store.set('unity_staff', token); start();
    } catch (ex) { err.textContent = ex.message; }
  };
  $('#codeForm').elements.code.addEventListener('input', (e) => { if (e.target.value.replace(/\D/g, '').length === 6) $('#codeForm').requestSubmit(); });
  $('#changePhone').onclick = (e) => { e.preventDefault(); $('#codeForm').classList.add('hidden'); $('#phoneForm').classList.remove('hidden'); };
  function logout() { store.del('unity_staff'); token = null; location.reload(); }

  // ---------- Recording mode: hides phone numbers, names, secrets and IDs for screen recordings ----------
  const REC_KEY = 'palm_rec_mode';
  const PHONE_RE = /(\+?91[\s-]?)?(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)|\+[1-9][\d\s-]{6,16}\d/g;
  let recObs = null;
  function recOn() { try { return localStorage.getItem(REC_KEY) === '1'; } catch { return false; } }
  function maskText(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const hits = [];
    while (w.nextNode()) { const n = w.currentNode; if (n.parentElement && /SCRIPT|STYLE/.test(n.parentElement.tagName)) continue; PHONE_RE.lastIndex = 0; if (PHONE_RE.test(n.nodeValue)) hits.push(n); }
    hits.forEach((n) => { n.nodeValue = n.nodeValue.replace(PHONE_RE, (m) => (/^\+?91/.test(m) ? '+91 ' : m.startsWith('+') ? '+' : '') + '••••• •••' + m.replace(/\D/g, '').slice(-2)); });
  }
  function applyRec() {
    const on = recOn();
    document.body.classList.toggle('rec', on);
    let badge = $('#recBadge');
    if (on && !badge) { badge = document.createElement('div'); badge.id = 'recBadge'; badge.textContent = 'Private info hidden'; document.body.appendChild(badge); }
    if (!on && badge) badge.remove();
    if (on && !recObs) { maskText(document.body); recObs = new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType === 1) maskText(n); else if (n.nodeType === 3 && n.parentElement) maskText(n.parentElement); }))); recObs.observe(document.body, { childList: true, subtree: true }); }
  }
  function setRec(on) { try { localStorage.setItem(REC_KEY, on ? '1' : '0'); } catch {} if (on) applyRec(); else location.reload(); }

  async function start() {
    try {
      const r = await api('/api/admin/me');
      me = r.user; siteUrl = r.siteUrl || location.origin + '/';
    } catch { return; }
    $('#loginView').classList.add('hidden'); $('#appView').classList.remove('hidden');
    $('#who').innerHTML = `<span class="who-full">${esc(me.name)} · <span class="role ${me.role}">${ROLES[me.role]}</span> · <a href="#" class="lnk" id="recLink">${recOn() ? 'Show private info' : 'Hide private info'}</a> · <a href="#" class="lnk" data-logout>Sign out</a></span>
      <button class="avatar" id="avatarBtn" aria-label="Account">${esc((me.name || '?').trim().charAt(0).toUpperCase())}</button>
      <div class="acct hidden" id="acctMenu"><b>${esc(me.name)}</b><span class="role ${me.role}">${ROLES[me.role]}</span><span class="small">${esc(showNo(me.phone))}</span><label class="small" style="display:flex;gap:6px;align-items:center;margin:6px 0"><input type="checkbox" id="recToggle" style="width:auto"${recOn() ? ' checked' : ''}> Hide private info (for screen recording)</label><a href="#" class="btn ghost sm" data-logout>Sign out</a></div>`;
    $('#recToggle').onchange = (e) => setRec(e.target.checked);
    $('#recLink').onclick = (e) => { e.preventDefault(); setRec(!recOn()); e.currentTarget.textContent = recOn() ? 'Show private info' : 'Hide private info'; if ($('#recToggle')) $('#recToggle').checked = recOn(); };
    applyRec();
    $$('[data-logout]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); logout(); }));
    $('#avatarBtn').onclick = (e) => { e.stopPropagation(); $('#acctMenu').classList.toggle('hidden'); };
    document.addEventListener('click', (e) => { if (!e.target.closest('#acctMenu')) $('#acctMenu')?.classList.add('hidden'); });
    await loadTeam();
    renderTabs();
    show(tab);
  }

  async function loadTeam() {
    const r = await api('/api/admin/users');
    team = r.users; siteUrl = r.siteUrl || siteUrl;
  }
  const staff = () => team.filter((u) => u.active && (u.role === 'sales' || u.role === 'super_admin'));
  const partners = () => team.filter((u) => u.role === 'channel_partner');
  const shareLink = (u) => `${siteUrl}?r=${encodeURIComponent(u.share_id)}`;

  const ICONS = {
    followups: '<path d="M12 8v4l3 2"/><circle cx="12" cy="12" r="8"/>',
    clients: '<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3.2 3-5 5.5-5s4.7 1.8 5.5 5"/><path d="M16 5.5a3 3 0 0 1 0 5.6M17.5 14.3c1.6.7 2.6 2.2 3 4.7"/>',
    partners: '<path d="M8 12l2.5 2.5L16 9"/><path d="M3 12l4-4 3 1 2-2 3 1 6 4-4 5-2-1-2 2-3-1-3-2z"/>',
    requests: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  };
  const ic = (k) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${ICONS[k] || ICONS.more}</svg>`;
  const SHORT = { followups: 'Follow-ups', clients: 'Clients', partners: 'Partners', requests: 'Requests' };
  let tabList = [];
  function renderTabs() {
    tabList = [['followups', 'Follow-ups'], ['clients', 'Clients'], ['partners', 'Channel partners'], ['requests', 'Visit & callback requests']];
    tabList.push(['feedback', 'Visit feedback']);
    tabList.push(['inventory', 'Inventory']);
    if (isSuper()) tabList.push(['team', 'Team & roles'], ['activity', 'Team activity'], ['knowledge', 'AI knowledge'], ['integrations', 'CRM integration'], ['debug', 'Debug console']);
    const extra = tabList.slice(4);
    $('#mainTabs').innerHTML = tabList.map(([k, v], i) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}${i >= 4 ? ' extra' : ''}">${i < 4 ? `<i class="tab-ic">${ic(k)}</i>` : ''}<span class="t-full">${v}</span><span class="t-short">${SHORT[k] || v}</span>${k === 'followups' ? '<span class="count hidden" id="fuCount"></span>' : ''}</button>`).join('')
      + (extra.length ? `<button class="more-btn" id="moreBtn"><i class="tab-ic">${ic('more')}</i><span class="t-short">More</span></button>` : '');
    $$('#mainTabs button[data-tab]').forEach((b) => (b.onclick = () => show(b.dataset.tab)));
    refreshGapBadge();
    if ($('#moreBtn')) $('#moreBtn').onclick = () => {
      const d = document.createElement('div'); d.className = 'install-sheet more-sheet';
      d.innerHTML = `<h3>More</h3>${extra.map(([k, v]) => `<button class="more-item" data-go="${k}">${v}</button>`).join('')}<button class="btn ghost sm" data-x style="margin-top:8px">Close</button>`;
      document.body.appendChild(d);
      $$('[data-go]', d).forEach((b) => (b.onclick = () => { d.remove(); show(b.dataset.go); }));
      $('[data-x]', d).onclick = () => d.remove();
    };
  }
  function show(t) {
    tab = t;
    $$('#mainTabs button[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    if ($('#moreBtn')) $('#moreBtn').classList.toggle('on', tabList.findIndex(([k]) => k === t) >= 4);
    window.scrollTo(0, 0);
    ({ followups: viewFollowups, clients: viewClients, partners: viewPartners, requests: viewRequests, feedback: viewFeedback, inventory: viewInventory, team: viewTeam, activity: viewActivity, knowledge: viewKnowledge, integrations: viewIntegrations, debug: viewDebug }[t] || viewFollowups)();
  }

  // ---------- Follow-ups ----------
  let fuWho = null;
  async function viewFollowups() {
    fuWho = fuWho || (isSuper() ? 'all' : 'mine');
    $('#view').innerHTML = `<div class="toolbar"><div class="left">
        <select id="fuWho"><option value="mine">My follow-ups</option><option value="all">Everyone's</option>${staff().map((u) => `<option value="${u.code}">${esc(u.name)}</option>`).join('')}</select>
      </div><button class="btn primary sm" id="fuNew">+ New follow-up</button></div>
      <div id="fuNewBox"></div><div id="fuList"><p class="empty">Loading…</p></div>`;
    $('#fuWho').value = fuWho;
    $('#fuWho').onchange = (e) => { fuWho = e.target.value; loadFollowups(); };
    $('#fuNew').onclick = () => openNewFollowup($('#fuNewBox'));
    loadFollowups();
  }
  async function loadFollowups() {
    const [open, done, ld] = await Promise.all([api(`/api/admin/followups?who=${fuWho}&status=open`), api(`/api/admin/followups?who=${fuWho}&status=done`), api('/api/admin/leads?scope=all').catch(() => ({ leads: [] }))]);
    // Website inquiries nobody has marked as followed up yet
    const owner = fuWho === 'all' ? null : fuWho === 'mine' ? me.code : fuWho;
    const waiting = ld.leads.filter((l) => l.needs_followup && (!owner || l.assigned_to === owner)).sort((a, b) => b.score - a.score);
    const t = open.now, endToday = (() => { const d = new Date(); d.setHours(23, 59, 59, 999); return d / 1000; })();
    const groups = [
      ['overdue', 'Overdue', open.followups.filter((f) => f.due_at < t)],
      ['today', 'Today', open.followups.filter((f) => f.due_at >= t && f.due_at <= endToday)],
      ['upcoming', 'Upcoming', open.followups.filter((f) => f.due_at > endToday)],
      ['done', 'Recently completed', done.followups.slice(0, 30)],
    ];
    const n = groups[0][2].length + groups[1][2].length + waiting.length;
    const c = $('#fuCount'); if (c) { c.textContent = n; c.classList.toggle('hidden', !n); }
    const waitCard = (l) => `<div class="fu late" data-wl="${l.id}">
      <div class="fu-ic"><span class="pri ${l.priority}">${l.priority}</span></div>
      <div class="fu-main"><b>New inquiry · <a class="lnk" data-lead="${l.id}">${esc(l.name)}</a></b>
        <span class="small">${l.reactivated_at && l.followed_up_at ? 'Came back to the page' : 'Not followed up yet'} · ${l.source_user_name ? `via ${esc(l.source_user_name)}` : esc(l.added_by ? l.source || 'Manual' : 'Website')} · ${esc(l.assigned_name || 'Unassigned')}</span></div>
      <div class="fu-when late">${day(l.verified_at || l.created_at)}<br>${time(l.verified_at || l.created_at)}</div>
      <div class="fu-actions"><a class="btn ghost xs" href="tel:${esc(telNo(l.phone))}">Call</a><a class="btn ghost xs" href="https://wa.me/${esc(waNo(l.phone))}" target="_blank" rel="noopener">WhatsApp</a>
        <button class="btn primary xs" data-act="fudone">Mark followed up</button></div>
    </div>`;
    $('#fuList').innerHTML = groups.map(([k, label, items]) => `<div class="fu-group ${k}"><h3>${label} <span class="n">${items.length + (k === 'overdue' ? waiting.length : 0)}</span></h3>
      ${k === 'overdue' ? waiting.map(waitCard).join('') : ''}${items.map((f) => fuCard(f, t)).join('') || (k === 'overdue' && waiting.length ? '' : `<p class="small" style="margin:0 0 8px">${k === 'overdue' ? 'Nothing overdue 👍' : 'Nothing here.'}</p>`)}</div>`).join('');
    bindFuCards($('#fuList'), loadFollowups);
    $$('#fuList [data-wl] [data-act="fudone"]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      await api(`/api/admin/leads/${b.closest('[data-wl]').dataset.wl}`, { method: 'PATCH', body: JSON.stringify({ followed_up: Math.floor(Date.now() / 1000) }) });
      toast('Follow-up recorded'); loadFollowups();
    }));
  }
  function fuCard(f, t = Date.now() / 1000, compact) {
    const late = f.status === 'open' && f.due_at < t;
    const who = f.lead_id ? `<a class="lnk" data-lead="${f.lead_id}">${esc(f.lead_name || 'Client')}</a>` : `<a class="lnk" data-user="${esc(f.partner_code)}">${esc(f.partner_name || 'Channel partner')}</a> <span class="tag tag-cp">Channel partner</span>`;
    const phone = f.lead_phone || f.partner_phone;
    return `<div class="fu ${late ? 'late' : ''}" data-fu="${f.id}">
      <div class="fu-ic">${esc((KINDS[f.kind] || f.kind).slice(0, 4))}</div>
      <div class="fu-main">${compact ? `<b>${KINDS[f.kind] || f.kind}</b>` : `<b>${KINDS[f.kind] || f.kind} · ${who}</b>`}
        <span class="small">${f.status === 'open' ? '' : f.status === 'done' ? `Done ${when(f.done_at)} · ` : `Cancelled · `}Assigned to ${esc(f.assigned_name || '—')}${f.created_name && f.created_name !== f.assigned_name ? ` · by ${esc(f.created_name)}` : ''}${f.lead_status ? ` · ${STATUSES[f.lead_status] || ''}` : ''}</span>
        ${f.note ? `<div class="fu-note">${esc(f.note)}</div>` : ''}
        ${f.outcome ? `<div class="fu-out">↳ ${esc(f.outcome)}</div>` : ''}
      </div>
      <div class="fu-when ${late ? 'late' : ''}">${day(f.due_at)}<br>${time(f.due_at)}</div>
      ${f.status === 'open' ? `<div class="fu-actions">
        ${phone ? `<a class="btn ghost xs" href="tel:${esc(telNo(phone))}">Call</a><a class="btn ghost xs" href="https://wa.me/${esc(waNo(phone))}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
        <button class="btn primary xs" data-act="done">Mark done</button>
        <button class="btn ghost xs" data-act="snooze">Tomorrow</button>
        <button class="btn ghost xs" data-act="cancel">Cancel</button>
      </div>` : ''}
    </div>`;
  }
  function bindFuCards(root, reload) {
    $$('[data-lead]', root).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openLead(a.dataset.lead); }));
    $$('[data-user]', root).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openUser(a.dataset.user); }));
    $$('.fu [data-act]', root).forEach((b) => (b.onclick = async () => {
      const card = b.closest('.fu'); const id = card.dataset.fu;
      if (b.dataset.act === 'snooze') { await api(`/api/admin/followups/${id}`, { method: 'PATCH', body: JSON.stringify({ due_at: tomorrow11() }) }); toast('Moved to tomorrow 11 am'); return reload(); }
      if (b.dataset.act === 'cancel') { if (!confirm('Cancel this follow-up?')) return; await api(`/api/admin/followups/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }) }); return reload(); }
      if ($('.fu-done-form', card)) return;
      card.insertAdjacentHTML('beforeend', `<form class="fu-done-form form">
        <label>What happened?<textarea name="outcome" rows="2" placeholder="e.g. Interested in Zeal, wants a site visit on Sunday"></textarea></label>
        <div class="grid2"><label>Next follow-up (optional)<input type="datetime-local" name="next"></label>
        <label>Type<select name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label></div>
        <div class="btnrow"><button class="btn primary xs">Save</button><button type="button" class="btn ghost xs" data-x>Close</button></div></form>`);
      const f = $('.fu-done-form', card);
      $('[data-x]', f).onclick = () => f.remove();
      f.onsubmit = async (e) => {
        e.preventDefault();
        await api(`/api/admin/followups/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'done', outcome: f.elements.outcome.value, next_due_at: fromLocalInput(f.elements.next.value) || undefined, next_kind: f.elements.kind.value }) });
        toast('Follow-up completed'); reload();
      };
    }));
  }
  async function openNewFollowup(box, preset = {}) {
    if (!leadsCache.length) leadsCache = (await api('/api/admin/leads')).leads;
    box.innerHTML = `<form class="box form" id="nfu">
      <h4>New follow-up</h4>
      ${preset.lead_id || preset.partner_code ? '' : `<label>With<select name="target"><optgroup label="Clients">${leadsCache.map((l) => `<option value="lead:${l.id}">${esc(l.name)} · ${esc(l.phone)}</option>`).join('')}</optgroup><optgroup label="Channel partners">${partners().map((p) => `<option value="cp:${p.code}">${esc(p.name)}${p.company ? ` · ${esc(p.company)}` : ''}</option>`).join('')}</optgroup></select></label>`}
      <div class="grid2"><label>Type<select name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label>When<input type="datetime-local" name="due" value="${toLocalInput(tomorrow11())}" required></label></div>
      <label>Assign to<select name="assigned">${staff().map((u) => `<option value="${u.code}" ${u.code === me.code ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
      <label>Note<textarea name="note" rows="2" placeholder="e.g. Share Nova penthouse plan and cost sheet"></textarea></label>
      <p class="error"></p>
      <div class="btnrow"><button class="btn primary sm">Add follow-up</button><button type="button" class="btn ghost sm" data-x>Cancel</button></div></form>`;
    const f = $('#nfu', box);
    $('[data-x]', f).onclick = () => (box.innerHTML = '');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const tgt = preset.lead_id ? `lead:${preset.lead_id}` : preset.partner_code ? `cp:${preset.partner_code}` : f.elements.target.value;
      const body = { kind: f.elements.kind.value, due_at: fromLocalInput(f.elements.due.value), note: f.elements.note.value, assigned_to: f.elements.assigned.value };
      if (tgt.startsWith('lead:')) body.lead_id = Number(tgt.slice(5)); else body.partner_code = tgt.slice(3);
      try { await api('/api/admin/followups', { method: 'POST', body: JSON.stringify(body) }); box.innerHTML = ''; toast('Follow-up added'); preset.after ? preset.after() : loadFollowups(); }
      catch (ex) { $('.error', f).textContent = ex.message; }
    };
  }

  // ---------- Clients ----------
  let clientScope = 'all';
  let statFilter = 'all';
  async function viewClients() {
    $('#view').innerHTML = `<div class="toolbar"><div class="left">
        <input id="q" placeholder="Search name or number" />
        <select id="fScope"><option value="all">All clients</option><option value="mine">My clients</option><option value="partners">Via channel partners</option><option value="unassigned">Unassigned</option><option value="internal">Team & test entries (hidden)</option>${staff().map((u) => `<option value="user:${u.code}">${esc(u.name)}'s clients</option>`).join('')}${partners().map((u) => `<option value="user:${u.code}">Via ${esc(u.name)}</option>`).join('')}</select>
        <select id="fProj" hidden><option value="">All projects</option></select>
        <select id="fPri"><option value="">All priorities</option><option>P0</option><option>P1</option><option>P2</option><option>P3</option><option>P4</option><option>P5</option></select>
        <select id="fStatus"><option value="">All statuses</option>${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
      </div><div class="btnrow tb-actions"><button class="btn primary sm" id="addClient" aria-label="Add client">＋<span class="t-full"> Add client</span></button><button class="btn ghost sm" id="importClients" aria-label="Import clients">⇪<span class="t-full"> Import</span></button><button class="btn ghost sm btn-refresh" id="refresh" aria-label="Refresh"><span class="ic">↻</span><span class="t-full"> Refresh</span></button><button class="btn ghost sm" id="exportCsv" aria-label="Export CSV">⤓<span class="t-full"> Export CSV</span></button></div></div>
      <div class="stats" id="stats"></div>
      <div id="crmBulk"></div>
      <table class="list"><thead><tr><th>Priority</th><th>Client</th><th class="hide-m">Came via</th><th class="hide-m">Signals</th><th class="hide-m">Status</th><th class="hide-m">Next follow-up</th></tr></thead><tbody id="leadRows"></tbody></table>`;
    $('#fScope').value = clientScope;
    ['#q', '#fProj', '#fPri', '#fStatus'].forEach((s) => $(s).addEventListener('input', renderLeads));
    $('#fScope').onchange = (e) => { clientScope = e.target.value; loadLeads(); };
    $('#refresh').onclick = (e) => refreshWith(e.currentTarget, loadLeads);
    $('#addClient').onclick = addClientForm;
    $('#importClients').onclick = importForm;
    $('#exportCsv').onclick = async () => {
      const res = await fetch(C.API_BASE + '/api/admin/export.csv', { headers: { authorization: `Bearer ${token}` } });
      const url = URL.createObjectURL(await res.blob()); const a = document.createElement('a'); a.href = url; a.download = 'unity-clients.csv'; a.click();
    };
    loadLeads();
  }
  // Refresh buttons: spin, disable, then confirm
  async function refreshWith(btn, fn) {
    if (btn.classList.contains('loading')) return;
    btn.classList.add('loading'); btn.disabled = true;
    try { await fn(); toast('Updated'); } catch (err) { toast(err.message); }
    finally { btn.classList.remove('loading'); btn.disabled = false; }
  }
  async function loadLeads() {
    const d = await api(`/api/admin/leads?scope=${encodeURIComponent(clientScope)}`);
    leadsCache = clientScope === 'all' ? d.leads : leadsCache;
    window.__leads = d.leads; renderLeads();
  }
  // Verified clients who aren't in the CRM yet (didn't come from it and haven't been pushed)
  const notInCrm = (l) => !!(l.verified_at || l.added_by) && !l.crm_id && l.crm_push_status !== 'sent';
  // ---------- Add / import clients ----------
  const assignField = () => isSuper() ? `<label>Assign to<select name="assigned_to"><option value="">Unassigned</option>${staff().map((u) => `<option value="${u.code}">${esc(u.name)}</option>`).join('')}</select></label>` : '';
  function addClientForm() {
    drawer(`<div style="display:flex;justify-content:space-between;align-items:start"><h2>Add a client</h2><button class="icon-btn" data-close>✕</button></div>
      <form class="form" id="acForm">
        <label>Name *<input name="name" required maxlength="80" autocomplete="off"></label>
        <label>WhatsApp number *<input name="phone" required inputmode="tel" placeholder="10-digit mobile, or +971… for abroad" autocomplete="off"></label>
        <label>Email<input name="email" type="email" autocomplete="off"></label>
        <label>Channel partner <i>(optional — if the client came through one)</i><input name="partner" list="cpList" placeholder="Type a partner's name, firm or number" autocomplete="off">
          <datalist id="cpList">${team.filter((u) => u.role === 'channel_partner' && u.active).map((u) => `<option value="${esc(u.name)}${u.company ? ` — ${esc(u.company)}` : ''}${u.phone ? ` · ${esc(u.phone)}` : ''}"></option>`).join('')}</datalist></label>
        <label>Notes<textarea name="notes" rows="3"></textarea></label>
        ${assignField()}
        <label class="chk"><input type="checkbox" name="send" checked> Send the project brief on WhatsApp now</label>
        <p class="error"></p>
        <div class="btnrow"><button class="btn primary sm">Add client</button></div>
      </form>`);
    $('#acForm').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target, v = (n) => f.elements[n] ? f.elements[n].value : '';
      $('.error', f).textContent = '';
      // match the typed partner to a channel partner
      const pv = v('partner').trim();
      let partner = '';
      if (pv) {
        const cps = team.filter((u) => u.role === 'channel_partner' && u.active);
        const label = (u) => `${u.name}${u.company ? ` — ${u.company}` : ''}${u.phone ? ` · ${u.phone}` : ''}`;
        const digits = pv.replace(/\D/g, '');
        const hit = cps.find((u) => label(u) === pv) || cps.find((u) => u.name.toLowerCase() === pv.toLowerCase()) || (digits.length >= 10 ? cps.find((u) => u.phone && digits.endsWith(u.phone.replace('+', ''))) : null);
        if (!hit) { $('.error', f).textContent = 'Pick the channel partner from the list (or leave it empty).'; return; }
        partner = hit.code;
      }
      try {
        const r = await api('/api/admin/leads', { method: 'POST', body: JSON.stringify({ name: v('name'), phone: v('phone'), email: v('email'), notes: v('notes'), assigned_to: v('assigned_to'), partner }) });
        if (r.invalid.length) { $('.error', f).textContent = r.invalid[0].reason; return; }
        if (r.existing.length) { toast(`Already in the list as ${r.existing[0].name}`); openLead(r.existing[0].id); return; }
        const id = r.created[0].id;
        if (f.elements.send.checked) {
          const w = await api(`/api/admin/leads/${id}/whatsapp`, { method: 'POST' }).catch((err) => ({ message: err.message }));
          toast(w.ok ? 'Client added · brief sent on WhatsApp' : `Client added · WhatsApp not sent: ${w.skipped || w.message}`);
        } else toast('Client added');
        loadLeads(); openLead(id);
      } catch (err) { $('.error', f).textContent = err.message; }
    };
  }

  // CSV or rows pasted from Excel / Google Sheets → [{name, phone, email, source, notes}]
  function parseRows(text) {
    const t = text.replace(/\r\n?/g, '\n').trim();
    if (!t) return [];
    const first = t.split('\n')[0], delim = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (q) { if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
      else if (c === '"' && !cell) q = true;
      else if (c === delim) { row.push(cell.trim()); cell = ''; }
      else if (c === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    row.push(cell.trim()); rows.push(row);
    const data = rows.filter((r) => r.some((c) => c));
    const head = data[0].map((h) => h.toLowerCase());
    const find = (re) => head.findIndex((h) => re.test(h));
    let col = { name: find(/name/), phone: find(/whats|phone|mobile|contact|number|no\.?$/), email: find(/mail/), source: find(/source/), notes: find(/note|remark|comment/) };
    if (col.name >= 0 && col.phone >= 0) data.shift();
    else col = { name: 0, phone: 1, email: 2, source: -1, notes: 3 };
    const get = (r, i) => (i >= 0 ? r[i] || '' : '');
    return data.map((r) => ({ name: get(r, col.name), phone: get(r, col.phone), email: get(r, col.email), source: get(r, col.source), notes: get(r, col.notes) }));
  }
  function importForm() {
    drawer(`<div style="display:flex;justify-content:space-between;align-items:start"><h2>Import clients</h2><button class="icon-btn" data-close>✕</button></div>
      <p class="small">Upload a CSV file, or copy the rows from Excel / Google Sheets and paste them below. Columns: <b>Name</b> and <b>WhatsApp number</b> (required), then Email, Source, Notes (optional). A header row is fine. Numbers already in the list are skipped.</p>
      <div class="form">
        <label>CSV file<input type="file" id="impFile" accept=".csv,.txt,text/csv"></label>
        <label>…or paste rows<textarea id="impText" rows="7" placeholder="Name, WhatsApp number, Email&#10;Rahul Shah, 9876543210, rahul@example.com"></textarea></label>
        <div id="impPrev" class="small"></div>
        ${assignField().replace('name="assigned_to"', 'id="impAssign"')}
        <label class="chk"><input type="checkbox" id="impSend"> Also send the project brief on WhatsApp to everyone imported</label>
        <p class="error" id="impErr"></p>
        <div class="btnrow"><button class="btn primary sm" id="impGo" disabled>Import</button></div>
        <div id="impRes"></div>
      </div>`);
    let rows = [];
    const preview = () => {
      rows = parseRows($('#impText').value);
      const ok = rows.filter((r) => r.name && r.phone.replace(/\D/g, '').length >= 10);
      $('#impPrev').innerHTML = rows.length ? `<b>${rows.length} row${rows.length > 1 ? 's' : ''} found</b>${ok.length < rows.length ? ` · ${rows.length - ok.length} look incomplete` : ''}<table class="list mini"><tr><th>Name</th><th>Number</th><th>Email</th></tr>${rows.slice(0, 5).map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.phone)}</td><td>${esc(r.email)}</td></tr>`).join('')}</table>${rows.length > 5 ? `<span>…and ${rows.length - 5} more</span>` : ''}` : '';
      $('#impGo').disabled = !rows.length; $('#impGo').textContent = rows.length ? `Import ${rows.length} client${rows.length > 1 ? 's' : ''}` : 'Import';
    };
    $('#impText').oninput = preview;
    $('#impFile').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; if (/\.xlsx?$/i.test(f.name)) { $('#impErr').textContent = 'Please save the sheet as CSV first (File → Save as → CSV), or copy-paste the rows.'; return; } $('#impText').value = await f.text(); preview(); };
    $('#impGo').onclick = async () => {
      if (rows.length > 500) { $('#impErr').textContent = 'Please import up to 500 clients at a time.'; return; }
      $('#impErr').textContent = ''; $('#impGo').disabled = true; $('#impGo').textContent = 'Importing…';
      try {
        const r = await api('/api/admin/leads/import', { method: 'POST', body: JSON.stringify({ leads: rows, assigned_to: $('#impAssign') ? $('#impAssign').value : '' }) });
        let sent = 0, failed = 0, stop = '';
        if ($('#impSend').checked && r.created.length) {
          const ids = r.created.map((c) => c.id);
          for (let i = 0; i < ids.length && !stop; i += 10) {
            $('#impGo').textContent = `Sending WhatsApp… ${i}/${ids.length}`;
            const w = await api('/api/admin/whatsapp-bulk', { method: 'POST', body: JSON.stringify({ ids: ids.slice(i, i + 10) }) }).catch((err) => ({ results: [], error: err.message }));
            if (w.error) stop = w.error;
            w.results.forEach((x) => { if (x.ok) sent++; else if (x.skipped === 'WhatsApp message not set up yet') stop = 'the WhatsApp message isn’t set up yet (super admin → CRM integration)'; else failed++; });
          }
        }
        $('#impGo').textContent = 'Done';
        $('#impRes').innerHTML = `<div class="box"><b>${r.created.length} added</b>${r.existing.length ? ` · ${r.existing.length} already in the list` : ''}${r.invalid.length ? ` · <span class="od">${r.invalid.length} skipped</span>` : ''}
          ${$('#impSend').checked && r.created.length ? `<br>WhatsApp brief: ${sent} sent${failed ? ` · <span class="od">${failed} failed</span>` : ''}${stop ? ` · <span class="od">stopped: ${esc(stop)}</span>` : ''}` : ''}
          ${r.invalid.length ? `<p class="small" style="margin:8px 0 0">Skipped rows:<br>${r.invalid.slice(0, 20).map((x) => `Row ${x.row}: ${esc(x.name || '—')} ${esc(x.phone)} — ${esc(x.reason)}`).join('<br>')}</p>` : ''}
          ${r.existing.length ? `<p class="small" style="margin:8px 0 0">Already in the list: ${r.existing.slice(0, 20).map((x) => esc(x.name)).join(', ')}${r.existing.length > 20 ? '…' : ''}</p>` : ''}</div>`;
        loadLeads();
      } catch (err) { $('#impErr').textContent = err.message; $('#impGo').disabled = false; $('#impGo').textContent = 'Try again'; }
    };
  }

  async function bulkPush(ids) {
    if (!confirm(`Push ${ids.length} client${ids.length > 1 ? 's' : ''} to the Reecosys CRM?`)) return;
    const btn = $('#crmBulkBtn'); let sent = 0, failed = 0, stop = '';
    for (let i = 0; i < ids.length && !stop; i += 10) {
      if (btn) { btn.disabled = true; btn.textContent = `Pushing… ${Math.min(i, ids.length)}/${ids.length}`; }
      try {
        const r = await api('/api/admin/crm-push-bulk', { method: 'POST', body: JSON.stringify({ ids: ids.slice(i, i + 10) }) });
        r.results.forEach((x) => { if (x.ok) sent++; else if (x.status === 'failed') failed++; else if (x.skipped === 'Connection not set up yet') stop = 'The CRM connection isn’t set up yet (ask a super admin to add the project name).'; });
      } catch (err) { stop = err.message; }
    }
    toast(stop || `Pushed ${sent} to CRM${failed ? ` · ${failed} failed (open the client to see why)` : ''}`);
    loadLeads();
  }
  const projectLabel = (x) => ({ unity: 'Unity', altezza: 'Altezza' }[x] || x);
  function renderLeads() {
    const all = window.__leads || [];
    // Project filter appears once clients span more than one project
    const projs = [...new Set(all.flatMap((l) => (l.projects || '').split(',').filter(Boolean)))].sort();
    const fp = $('#fProj'), multi = projs.length > 1;
    fp.hidden = !multi;
    if (multi && fp.options.length !== projs.length + 1) { const v = fp.value; fp.innerHTML = '<option value="">All projects</option>' + projs.map((x) => `<option value="${x}">${esc(projectLabel(x))}</option>`).join(''); fp.value = v; }
    const pj = multi ? fp.value : '';
    const leads = pj ? all.filter((l) => (l.projects || '').split(',').includes(pj)) : all;
    const q = $('#q').value.toLowerCase().trim(), pr = $('#fPri').value, st = $('#fStatus').value;
    const dayAgo = Date.now() / 1000 - 86400;
    // Stat tiles double as quick filters (tap again, or tap "Clients", to clear)
    const TILES = [
      ['all', 'Clients', () => true],
      ['new', 'New today', (l) => l.created_at > dayAgo],
      ['hot', 'Hot (P0–P1)', (l) => ['P0', 'P1'].includes(l.priority)],
      ['overdue', 'Follow-up overdue', (l) => l.overdue],
      ['cp', 'Via channel partners', (l) => l.source_user_role === 'channel_partner'],
      ['ref', 'Via family/friends', (l) => !!l.referred_by],
      ['nocrm', 'Not in CRM', notInCrm],
      ['cold', 'Cold (P5)', (l) => !!l.cold_at],
    ];
    const tile = TILES.find((t) => t[0] === statFilter) || TILES[0];
    const inTile = (key, l, fn) => (key === 'cold' ? fn(l) : !l.cold_at && fn(l));
    const rows = leads.filter((l) => inTile(tile[0], l, tile[2]) && (!q || l.name.toLowerCase().includes(q) || l.phone.includes(q)) && (!pr || l.priority === pr) && (!st || l.status === st) && true);
    $('#stats').innerHTML = TILES.map(([key, label, fn]) => `<button type="button" class="stat stat-btn${key === tile[0] ? ' on' : ''}" data-f="${key}" aria-pressed="${key === tile[0]}"><span>${label}</span><b>${leads.filter((l) => inTile(key, l, fn)).length}</b></button>`).join('');
    $$('#stats .stat-btn').forEach((b) => (b.onclick = () => { statFilter = b.dataset.f === statFilter ? 'all' : b.dataset.f; renderLeads(); }));
    const pushable = rows.filter(notInCrm);
    const dueRows = rows.filter((l) => l.needs_followup);
    $('#crmBulk').innerHTML = tile[0] === 'overdue' && dueRows.length > 1 ? `<div class="box crm-bulk"><span>${dueRows.length} website inquir${dueRows.length > 1 ? 'ies' : 'y'} not marked as followed up.</span><button class="btn ghost sm" id="fuBulkBtn">Mark all ${dueRows.length} as followed up</button></div>` : tile[0] === 'nocrm' && pushable.length ? `<div class="box crm-bulk"><span>${pushable.length} verified client${pushable.length > 1 ? 's are' : ' is'} not in the CRM yet.</span><button class="btn primary sm" id="crmBulkBtn">Push ${pushable.length > 1 ? `all ${pushable.length}` : 'it'} to CRM</button></div>` : '';
    if ($('#fuBulkBtn')) $('#fuBulkBtn').onclick = async () => {
      if (!confirm(`Mark ${dueRows.length} clients as followed up now? Only do this if they've all been followed up in the CRM.`)) return;
      await api('/api/admin/leads/followed-up', { method: 'POST', body: JSON.stringify({ ids: dueRows.map((l) => l.id) }) });
      toast(`Marked ${dueRows.length} as followed up`); loadLeads();
    };
    if ($('#crmBulkBtn')) $('#crmBulkBtn').onclick = () => bulkPush(pushable.map((l) => l.id));
    const signals = (l) => `${l.wa_sent_at ? '<span class="tag tag-ok">Brief sent</span>' : ''}${l.openRequests.map((r) => `<span class="tag">${r === 'site_visit' ? 'Wants visit' : 'Callback'}</span>`).join('')}${l.sessions > 1 ? `<span class="tag">${l.sessions} visits</span>` : ''}${l.questions ? `<span class="tag">${l.questions} questions</span>` : ''}${l.referrals ? `<span class="tag tag-share">Brought ${l.referrals}</span>` : l.link_opens ? `<span class="tag tag-share">Shared · ${l.link_opens} opened</span>` : ''}`;
    $('#leadRows').innerHTML = rows.map((l) => { const sig = signals(l); return `<tr class="row" data-id="${l.id}">
        <td><span class="pri ${l.priority}">${l.priority}</span><span class="bar"><i style="width:${l.score}%"></i></span></td>
        <td><b>${esc(l.name)}</b>${multi ? (l.projects || '').split(',').filter(Boolean).map((x) => ` <span class="tag proj">${esc(projectLabel(x))}</span>`).join('') : ''}<br><span class="small">${esc(showNo(l.phone))}${l.assigned_name ? ` · ${esc(l.assigned_name)}` : ' · Unassigned'}</span>
          <div class="m-only m-meta"><span>${STATUSES[l.status] || l.status}</span>${l.verified_at ? '' : `<span class="od">${l.added_by ? 'Not opened yet' : 'Not verified yet'}</span>`}${l.next_followup ? `<span class="${l.overdue ? 'od' : ''}">Next: ${when(l.next_followup)}</span>` : '<span class="od">No follow-up</span>'}${l.source_user_role === 'channel_partner' ? `<span class="tag tag-cp">${esc(l.source_user_name)}</span>` : ''}${l.referred_by_name ? `<span class="tag tag-via">via ${esc(l.referred_by_name)}</span>` : ''}</div>${sig ? `<div class="m-only m-sig">${sig}</div>` : ''}</td>
        <td class="hide-m">${l.verified_at ? '' : `<span class="tag tag-red">${l.added_by ? 'Not opened yet' : 'Not verified yet'}</span>`}${l.referred_by_name ? `<span class="tag tag-via">via ${esc(l.referred_by_name)}</span>` : ''}${l.source_user_role === 'channel_partner' ? `<span class="tag tag-cp">${esc(l.source_user_name)}</span>` : l.source_user_name ? `<span class="small">${esc(l.source_user_name)}</span>` : l.referred_by_name ? '' : `<span class="small">${l.added_by ? esc(l.source || 'Manual') : 'Direct'}</span>`}</td>
        <td class="hide-m">${sig}</td>
        <td class="hide-m">${STATUSES[l.status] || l.status}</td>
        <td class="hide-m small">${l.next_followup ? `<span class="${l.overdue ? 'tag tag-red' : ''}">${when(l.next_followup)}</span>` : '<span class="tag tag-red" style="background:#F1F1EF;color:#888">None planned</span>'}</td>
      </tr>`; }).join('') || `<tr><td colspan="6" class="empty">${tile[0] === 'all' ? 'No clients here yet.' : `No clients under “${tile[1]}”.`}</td></tr>`;
    $$('#leadRows tr.row').forEach((tr) => (tr.onclick = () => openLead(tr.dataset.id)));
  }

  // Per-project time and the parts of the page the client used (one WhatsApp verification covers all projects)
  const dur = (v) => (v >= 3600 ? `${Math.floor(v / 3600)} h ${Math.round((v % 3600) / 60)} min` : v >= 60 ? `${Math.round(v / 60)} min` : `${v} s`);
  const secName = (pid, k) => (pid === 'altezza' && k === 'gallery' ? 'Sample home' : pid === 'altezza' && k === 'story' ? 'Photo story' : SECTION_NAMES[k] || k);
  const elementLabel = (e) => {
    const t = e.target || '';
    if (e.type === 'floorplan_open') return `Floor plan · ${t}`;
    if (e.type === 'gallery_open') return 'Photo opened full screen';
    if (e.type === 'map') return t.startsWith('place:') ? `Commute checked · ${t.slice(6)}` : `Nearby on map · ${t.replace(/^cat:/, '')}`;
    if (e.type === 'walkthrough_play') return 'Walkthrough film played';
    if (e.type === 'brochure_open') return 'Brochure opened';
    if (e.type === 'cta') return `Tapped · ${t}`;
    return `${e.type} ${t}`;
  };
  function projectBlocks(list) {
    if (!list || !list.length) return '<p class="small">No browsing recorded yet.</p>';
    const grand = Math.max(1, ...list.map((p) => p.total));
    return list.map((p) => {
      const max = Math.max(1, ...p.sections.map(([, v]) => v));
      return `<div class="proj-act">
        <div class="proj-head"><b>${esc(p.name)}</b><span class="bar"><i style="width:${(p.total / grand) * 100}%"></i></span><span>${p.total ? dur(p.total) : '—'}</span></div>
        <p class="small proj-meta">${p.visits ? `${p.visits} visit${p.visits > 1 ? 's' : ''}` : ''}${p.first_at ? `${p.visits ? ' · ' : ''}first ${when(p.first_at)}` : ''}${p.last_at ? ` · last ${when(p.last_at)}` : ''}</p>
        ${p.sections.map(([k, v]) => `<div class="dwell-row"><span>${esc(secName(p.project, k))}</span><span class="bar"><i style="width:${(v / max) * 100}%"></i></span><span>${dur(v)}</span></div>`).join('')}
        ${p.elements.length ? `<div class="proj-els">${p.elements.slice(0, 12).map((e) => `<span class="tag">${esc(elementLabel(e))}${e.n > 1 ? ` ×${e.n}` : ''}</span>`).join('')}</div>` : ''}
      </div>`;
    }).join('');
  }

  async function openLead(id) {
    const d = await api(`/api/admin/leads/${id}`);
    const l = d.lead;
    const maxDwell = Math.max(1, ...Object.values(d.dwell));
    const tlLabel = (e) => ({
      arrived_via: `Received the link from ${e.target}`, share_open: 'Someone opened the link they shared (not verified yet)', share_open_verified: `${e.target} opened the link they shared`,
      referral_verified: `${e.target} verified via their link`, session_start: 'Opened the page', project_open: `Opened ${projectLabel(e.target)} for the first time (already verified)`, floorplan_open: `Opened floor plan: ${e.target}`, brochure_open: 'Opened the brochure',
      gallery_open: 'Viewed a photo', walkthrough_play: 'Played the walkthrough', cta: e.target === 'share' ? 'Tapped Share' : `Tapped ${e.target}`,
      crm_created: 'Added from the CRM', staff_added: `Added by ${e.target}`, reactivated: 'Active again — moved out of cold', wa_brief: `${e.target} sent the project brief on WhatsApp`, wa_auto: `Automatic WhatsApp sent: ${WA_AUTO[e.target] || e.target}`, invite_open: 'Opened their personal link', map: (e.target || '').startsWith('place:') ? `Checked commute to ${e.target.slice(6)}` : `Viewed nearby ${(e.target || '').slice(4)} on map`, staff: e.target,
    }[e.type] || e.type);
    const wa = `https://wa.me/${waNo(l.phone)}?text=${encodeURIComponent(d.openingLine)}`;
    const t = Date.now() / 1000;
    const src = d.source ? `${esc(d.source.name)} <span class="role ${d.source.role || 'sales'}">${ROLES[d.source.role || 'sales']}</span>${d.source.company ? ` · ${esc(d.source.company)}` : ''}` : (d.network.referrer ? 'Family/friend link' : l.added_by ? esc(l.source || 'Manual') : 'Direct');
    drawer(`
      <div style="display:flex;justify-content:space-between;align-items:start">
        <div><span class="pri ${d.priority}">${d.priority}</span> <span class="small">Score ${d.score}/100</span><h2>${esc(l.name)}</h2></div>
        <button class="icon-btn" data-close>✕</button>
      </div>
      <div class="btnrow" style="margin:10px 0">
        <a class="btn primary sm" href="tel:${esc(telNo(l.phone))}">Call ${esc(showNo(l.phone))}</a>
        <a class="btn ghost sm" href="${wa}" target="_blank" rel="noopener">WhatsApp</a>
      </div>
      ${l.is_internal ? `<div class="box internal-note"><b>Hidden from the client list</b><p class="small" style="margin:4px 0 8px">${l.staff_match && l.internal !== 1 ? `This number belongs to ${esc(l.staff_match)} on the team, so it's treated as a team entry.` : 'Marked as a team member or test entry.'}</p><button class="btn ghost xs" id="toClient">Move back to clients</button></div>` : ''}
      ${l.is_internal ? '' : `<div class="box fu-box${l.needs_followup ? ' due' : ''}${l.cold_at ? ' cold' : ''}">
        <div class="fu-head"><h4>Follow-up</h4>${l.cold_at ? `<span class="pri P5">P5</span> <span class="small">Cold since ${when(l.cold_at)}</span>` : l.needs_followup ? '<span class="tag tag-red">Follow-up overdue</span>' : ''}</div>
        <p class="small" style="margin:4px 0 10px">${l.followed_up_at ? `Last followed up <b>${when(l.followed_up_at)}</b>${l.followed_up_name ? ` by ${esc(l.followed_up_name)}` : ''}.` : 'Not marked as followed up yet.'}${l.reactivated_at && l.followed_up_at && l.reactivated_at > l.followed_up_at ? ' Came back to the page after that.' : ''}</p>
        <div class="fu-row"><input type="datetime-local" id="fuAt" value="${localNow()}" max="${localNow()}"><input id="fuNote" placeholder="Note (optional)" maxlength="500" style="flex:1;min-width:160px"><button class="btn primary xs" id="fuMark">Mark followed up</button>
        <button class="btn ghost xs" id="coldBtn">${l.cold_at ? 'Remove from cold' : 'Mark as cold (P5)'}</button></div>
      </div>`}
      <div class="box opening"><h4>Suggested opening line</h4>${esc(d.openingLine)}</div>
      <div class="kv">
        <span>Came via</span><b>${src}${d.source && d.source.role === 'channel_partner' ? ` <a class="lnk" data-user="${esc(d.source.code)}">View</a>` : ''}</b>
        <span>Assigned to</span><b><select id="assignSel" style="padding:6px 10px;width:auto"><option value="">Unassigned</option>${staff().map((u) => `<option value="${u.code}" ${d.assigned && d.assigned.code === u.code ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></b>
        ${l.crm_id ? `<span>CRM lead ID</span><b>${esc(l.crm_id)}</b>` : ''}
        ${!l.is_internal ? `<span>WhatsApp brief</span><b>${l.wa_sent_at ? `<span class="tag tag-ok">Sent</span> <span class="small">${ago(l.wa_sent_at)}</span> ` : ''}<button class="btn ${l.wa_sent_at ? 'ghost' : 'primary'} xs" id="waBrief">${l.wa_sent_at ? 'Send again' : 'Send project brief'}</button></b>` : ''}
        ${!l.is_internal && (l.verified_at || l.added_by || l.crm_id) ? `<span>Reecosys CRM</span><b>${l.crm_push_status === 'sent' ? `<span class="tag tag-ok">Pushed</span> <span class="small">${ago(l.crm_push_at)}</span>` : l.crm_push_status === 'failed' ? `<span class="tag tag-red">Not pushed</span> <span class="small">${esc(l.crm_push_msg || '')}</span>` : l.crm_id ? '<span class="tag tag-ok">In CRM</span>' : '<span class="small">Not in CRM yet</span>'} <button class="btn ${l.crm_push_status === 'sent' || l.crm_id ? 'ghost' : 'primary'} xs" id="crmPush">${l.crm_push_status === 'sent' || l.crm_id ? 'Push again' : 'Push to CRM'}</button></b>` : ''}
        ${l.invite_id ? `<span>Personal link</span><b><span class="linkbox"><input readonly value="${esc(siteUrl + '?i=' + l.invite_id)}"><button class="btn ghost xs" data-copy="${esc(siteUrl + '?i=' + l.invite_id)}">Copy link</button></span></b>` : ''}
        ${l.verified_at ? '' : '<span>WhatsApp</span><b><span class="tag tag-red">Not verified yet</span></b>'}
        ${l.email ? `<span>Email</span><b>${esc(l.email)}</b>` : ''}
        <span>Profession</span><b>${esc(l.profession || '—')}</b>
        <span>${l.added_by && !l.verified_at ? 'Added' : 'First verified'}</span><b>${when(l.created_at)}</b>
        <span>Visits</span><b>${l.sessions} · last ${ago(l.last_seen)}</b>
      </div>
      <div class="box"><h4>Follow-ups <button class="btn ghost xs" id="addFu">+ Add</button></h4><div id="fuNewLead"></div>
        <div id="leadFus">${d.followups.map((f) => fuCard({ ...f, lead_id: null, partner_code: null }, t, true)).join('') || '<p class="small" style="margin:0">No follow-ups yet — add one so this client is not forgotten.</p>'}</div></div>
      ${d.requests.length ? `<div class="box"><h4>Requests</h4>${d.requests.map((r) => `<div class="tl"><span>${r.kind === 'site_visit' ? '🏠 Site visit' : '📞 Callback'} ${esc(r.preferred_date || '')} ${esc(r.slot || '')}${r.message ? ' — ' + esc(r.message) : ''}</span><span>${r.handled ? 'Handled' : 'Open'}</span></div>`).join('')}</div>` : ''}
      ${(d.feedback || []).length ? `<div class="box"><h4>Site visit feedback</h4>${d.feedback.map((f) => `<div class="fb"><div class="fb-top">${stars(f.rating)}<span class="small">${when(f.created_at)}</span></div>${feedbackBody(f)}</div>`).join('')}</div>` : ''}
      <div class="box"><h4>Status & notes</h4>
        <form id="leadForm" class="form">
          <label>Status<select name="status">${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}" ${k === l.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label>Notes<textarea name="notes" rows="3">${esc(l.notes || '')}</textarea></label>
          <div class="btnrow"><button class="btn primary sm">Save</button>${l.is_internal ? '' : '<button type="button" class="btn ghost sm" id="toInternal">Mark as team / test entry</button>'}</div>
        </form></div>
      ${l.staff_match ? '' : `<div class="box"><h4>Channel partner?</h4><p class="small" style="margin:0 0 10px">If ${esc(l.name)} is a broker or agent, make them a channel partner. They get their own tracked share link, move to the Channel partners list and leave the client list.</p>
        <div id="cpBox"><button class="btn ghost sm" id="toCp">Mark as channel partner</button></div></div>`}
      ${(d.network.referrer || d.network.opens || d.network.referees.length) ? `<div class="box"><h4>Family & friends</h4>
        ${d.network.referrer ? `<div class="tl"><span>Came via</span><span><a class="lnk" data-lead="${d.network.referrer.id}">${esc(d.network.referrer.name)}</a></span></div>` : ''}
        ${d.network.opens ? `<div class="tl"><span>Their shared link was opened</span><span>${d.network.opens} ${d.network.opens === 1 ? 'person' : 'people'}${d.network.unverifiedOpens ? ` · ${d.network.unverifiedOpens} not verified yet` : ''}</span></div>` : ''}
        ${d.network.referees.map((r) => `<div class="tl"><span><a class="lnk" data-lead="${r.id}">${esc(r.name)}</a> verified</span><span>${STATUSES[r.status] || r.status} · ${when(r.created_at)}</span></div>`).join('')}
      </div>` : ''}
      <div class="box"><h4>Why this score</h4>${d.parts.map((p) => `<div class="tl"><span>${esc(p.label)}</span><span>${p.pts > 0 ? '+' : ''}${p.pts}</span></div>`).join('') || '<p class="small">Only verified so far.</p>'}</div>
      <div class="box"><h4>Time spent, by project</h4>${projectBlocks(d.projectActivity)}</div>
      ${d.chats.length ? `<div class="box"><h4>Questions to the assistant</h4><div class="chatbox">${d.chats.map((c) => `<div class="msg ${c.role}">${c.role === 'user' && new Set(d.chats.map((x) => x.project)).size > 1 ? `<i class="tl-proj">${esc(projectLabel(c.project))}</i> ` : ''}${esc(c.content)}</div>`).join('')}</div></div>` : ''}
      <div class="box"><h4>Journey</h4>${d.timeline.slice(0, 80).map((e) => `<div class="tl ${e.type === 'staff' ? 'staff' : ''}"><span>${e.project && (d.projectActivity || []).length > 1 ? `<i class="tl-proj">${esc(projectLabel(e.project))}</i> ` : ''}${esc(tlLabel(e))}</span><span>${when(e.ts)}</span></div>`).join('')}</div>
      ${isSuper() ? `<div class="box danger"><h4>Delete client</h4><p class="small" style="margin:0 0 10px">Removes ${esc(l.name)} and their journey, questions, requests and follow-ups. This can't be undone.</p>
        <div id="delBox"><button class="btn danger sm" id="delLead">Delete this client</button></div></div>` : ''}`);
    const reopen = () => openLead(id);
    bindCopy($('#drawer'));
    if ($('#delLead')) $('#delLead').onclick = () => {
      $('#delBox').innerHTML = `<p class="small" style="margin:0 0 8px">Type <b>DELETE</b> to confirm.</p><div class="btnrow"><input id="delTxt" autocomplete="off" style="max-width:160px"><button class="btn danger sm" id="delGo" disabled>Delete permanently</button><button class="btn ghost sm" id="delNo">Keep</button></div>`;
      $('#delTxt').focus();
      $('#delTxt').oninput = (e) => ($('#delGo').disabled = e.target.value.trim().toUpperCase() !== 'DELETE');
      $('#delNo').onclick = reopen;
      $('#delGo').onclick = async () => {
        $('#delGo').disabled = true;
        try { await api(`/api/admin/leads/${id}`, { method: 'DELETE' }); toast(`${l.name} deleted`); closeDrawer(); leadsCache = []; if (tab === 'clients') loadLeads(); }
        catch (ex) { toast(ex.message); $('#delGo').disabled = false; }
      };
    };
    bindFuCards($('#leadFus'), reopen);
    $('#addFu').onclick = () => openNewFollowup($('#fuNewLead'), { lead_id: Number(id), after: reopen });
    const setInternal = async (v) => {
      await api(`/api/admin/leads/${id}`, { method: 'PATCH', body: JSON.stringify({ internal: v }) });
      toast(v ? `${l.name} hidden from the client list` : `${l.name} is back in the client list`);
      if (tab === 'clients') loadLeads();
      v ? closeDrawer() : reopen();
    };
    if ($('#toInternal')) $('#toInternal').onclick = () => setInternal(true);
    if ($('#toCp')) $('#toCp').onclick = () => {
      $('#cpBox').innerHTML = `<form class="form" id="cpForm"><label>Firm / company (optional)<input name="company" placeholder="e.g. Shree Realty"></label><p class="error"></p><div class="btnrow"><button class="btn primary sm">Make channel partner</button><button type="button" class="btn ghost sm" id="cpNo">Cancel</button></div></form>`;
      $('#cpNo').onclick = reopen;
      $('#cpForm').onsubmit = async (e) => {
        e.preventDefault();
        try {
          const r = await api(`/api/admin/leads/${id}/partner`, { method: 'POST', body: JSON.stringify({ company: e.target.elements.company.value }) });
          toast(`${l.name} is now a channel partner`); await loadTeam(); if (tab === 'clients') loadLeads(); openUser(r.code);
        } catch (ex) { $('#cpForm .error').textContent = ex.message; }
      };
    };
    if ($('#toClient')) $('#toClient').onclick = () => setInternal(false);
    if ($('#fuMark')) $('#fuMark').onclick = async () => {
      const v = $('#fuAt').value, at = v ? Math.floor(new Date(v).getTime() / 1000) : Math.floor(Date.now() / 1000);
      await api(`/api/admin/leads/${id}`, { method: 'PATCH', body: JSON.stringify({ followed_up: at, followed_up_note: $('#fuNote').value }) });
      toast('Follow-up recorded'); openLead(id); if (tab === 'clients') loadLeads();
    };
    if ($('#coldBtn')) $('#coldBtn').onclick = async () => {
      await api(`/api/admin/leads/${id}`, { method: 'PATCH', body: JSON.stringify({ cold: !l.cold_at }) });
      toast(l.cold_at ? 'Moved out of cold' : 'Moved to cold (P5)'); openLead(id); if (tab === 'clients') loadLeads();
    };
    if ($('#waBrief')) $('#waBrief').onclick = async (e) => {
      if (l.wa_sent_at && !confirm(`The brief was already sent ${ago(l.wa_sent_at)}. Send it again?`)) return;
      e.target.disabled = true; e.target.textContent = 'Sending…';
      try { const r = await api(`/api/admin/leads/${id}/whatsapp`, { method: 'POST' }); toast(r.ok ? 'Project brief sent on WhatsApp' : (r.skipped || r.message || 'Not sent')); } catch (err) { toast(err.message); }
      openLead(id); if (tab === 'clients') loadLeads();
    };
    if ($('#crmPush')) $('#crmPush').onclick = async (e) => {
      const again = !!(l.crm_push_status === 'sent' || l.crm_id);
      if (again && !confirm('This client is already in the CRM. Push the details again?')) return;
      e.target.disabled = true; e.target.textContent = 'Pushing…';
      try { const r = await api(`/api/admin/leads/${id}/crm-push`, { method: 'POST', body: JSON.stringify({ again }) }); toast(r.ok ? (r.crmId ? `Pushed to CRM · Lead ID ${r.crmId}` : (r.skipped || 'Pushed to CRM')) : (r.skipped || r.message || 'Not pushed')); } catch (err) { toast(err.message); }
      openLead(id); if (tab === 'clients') loadLeads();
    };
    $('#assignSel').onchange = async (e) => { await api(`/api/admin/leads/${id}`, { method: 'PATCH', body: JSON.stringify({ assigned_to: e.target.value }) }); toast('Assignment saved'); };
    $('#leadForm').onsubmit = async (e) => {
      e.preventDefault();
      await api(`/api/admin/leads/${id}`, { method: 'PATCH', body: JSON.stringify({ status: e.target.elements.status.value, notes: e.target.elements.notes.value }) });
      toast('Saved'); if (tab === 'clients') loadLeads(); reopen();
    };
  }

  // ---------- Channel partners ----------
  async function viewPartners() {
    await loadTeam();
    const list = partners();
    $('#view').innerHTML = `<div class="toolbar"><div class="left"><input id="pq" placeholder="Search partner, firm or number" /></div><div class="btnrow"><button class="btn ghost sm" id="importCp">Import list</button><button class="btn primary sm" id="addCp">+ Add channel partner</button></div></div>
      <div id="cpForm"></div>
      <table class="list"><thead><tr><th>Channel partner</th><th class="hide-m">Clients</th><th class="hide-m">Link opens</th><th class="hide-m">Added by</th><th>Share link</th></tr></thead><tbody id="cpRows"></tbody></table>`;
    const draw = () => {
      const q = $('#pq').value.toLowerCase().trim();
      const rows = list.filter((p) => !q || [p.name, p.company, p.phone].some((x) => (x || '').toLowerCase().includes(q)));
      $('#cpRows').innerHTML = rows.map((p) => `<tr class="row" data-code="${p.code}" style="${p.active ? '' : 'opacity:.5'}">
          <td><b>${esc(p.name)}</b>${p.active ? '' : ' <span class="tag">Inactive</span>'}<br><span class="small">${esc(p.company || '—')} · ${p.phone ? `${esc(showNo(p.phone))}` : 'No number'}${p.crm_cp_code || p.crm_cp_id ? ` · Reecosys ${esc(p.crm_cp_code || p.crm_cp_id)}` : ''}</span></td>
          <td class="hide-m">${p.clients}</td><td class="hide-m">${p.link_opens}</td><td class="hide-m small">${esc(p.created_by_name || '—')}</td>
          <td><button class="btn ghost xs" data-copy="${esc(shareLink(p))}">Copy link</button></td></tr>`).join('') || `<tr><td colspan="5" class="empty">No channel partners yet. Add one to give them a tracked link.</td></tr>`;
      $$('#cpRows tr.row').forEach((tr) => (tr.onclick = (e) => { if (e.target.closest('[data-copy]')) return; openUser(tr.dataset.code); }));
      bindCopy($('#cpRows'));
    };
    $('#pq').oninput = draw; draw();
    $('#addCp').onclick = () => userForm($('#cpForm'), { role: 'channel_partner' }, viewPartners);
    $('#importCp').onclick = () => importPartners($('#cpForm'));
  }
  function parsePartnerList(text) {
    return text.split(/\r?\n/).map((line) => {
      const cells = line.split(/\t|,|;/).map((c) => c.trim()).filter(Boolean);
      const pi = cells.findIndex((c) => c.replace(/\D/g, '').length >= 10);
      if (pi < 0) return null;
      const rest = cells.filter((c, i) => i !== pi && !/^\d{1,3}$/.test(c));
      return { name: rest[0] || '', company: rest[1] || '', phone: cells[pi] };
    }).filter((r) => r && r.name && !/^cp name$/i.test(r.name));
  }
  // Reads .xls / .xlsx / .csv in the browser (SheetJS, loaded only when needed)
  function loadSheetLib() {
    return window.XLSX ? Promise.resolve(window.XLSX) : new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'vendor/xlsx.full.min.js'; sc.onload = () => res(window.XLSX); sc.onerror = () => rej(new Error('Could not open the spreadsheet reader')); document.head.appendChild(sc); });
  }
  async function readSheet(file) {
    const X = await loadSheetLib();
    const wb = X.read(await file.arrayBuffer(), { type: 'array' });
    return X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: false });
  }
  // Rows with headers (e.g. the Reecosys CP export) → partner records incl. their Reecosys IDs
  function partnersFromObjects(objs) {
    const pick = (o, re) => { const k = Object.keys(o).find((h) => re.test(h.trim())); return k ? String(o[k]).trim() : ''; };
    return objs.map((o) => ({
      name: pick(o, /^(cp )?name$/i), phone: pick(o, /contact|mobile|phone|whats/i), email: pick(o, /mail/i), company: pick(o, /^(company|firm)( name)?$/i),
      crm_cp_id: pick(o, /^id$/i), crm_cp_code: pick(o, /^cp ?code$/i), crm_company_id: pick(o, /^company ?id$/i),
    })).map((r) => ({ ...r, company: r.company === '--' ? '' : r.company })).filter((r) => r.name);
  }
  function importPartners(box) {
    box.innerHTML = `<div class="box form" id="impBox"><h4>Import channel partners</h4>
      <p class="small" style="margin:0">Upload the channel partner export from Reecosys (.xls) — or any Excel/CSV with name, firm and mobile — or paste rows below. Each partner gets a tracked share link and is linked to their Reecosys CP. Numbers already in the system are not duplicated.</p>
      <label>File<input type="file" id="impFile" accept=".xls,.xlsx,.csv"></label>
      <textarea id="impTxt" rows="7" placeholder="Smit Sathvara	Gruham Properties	9601010763"></textarea>
      <p class="small" id="impCount" style="margin:0"></p><p class="error"></p>
      <div class="btnrow"><button class="btn primary sm" id="impGo" disabled>Import</button><button class="btn ghost sm" data-x>Cancel</button></div></div>`;
    const b = $('#impBox'); let rows = [];
    $('[data-x]', b).onclick = () => (box.innerHTML = '');
    $('#impFile').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { rows = partnersFromObjects(await readSheet(f)); } catch (ex) { $('.error', b).textContent = ex.message; return; }
      $('#impCount').textContent = rows.length ? `${rows.length} partner${rows.length === 1 ? '' : 's'} found${rows.some((r) => r.crm_cp_id) ? ' · with Reecosys IDs' : ''}` : 'No partners found in this file';
      $('#impGo').disabled = !rows.length;
    };
    $('#impTxt').oninput = (e) => { rows = parsePartnerList(e.target.value); $('#impCount').textContent = rows.length ? `${rows.length} partner${rows.length === 1 ? '' : 's'} found` : ''; $('#impGo').disabled = !rows.length; };
    $('#impGo').onclick = async () => {
      $('#impGo').disabled = true;
      try {
        const r = await api('/api/admin/users/bulk', { method: 'POST', body: JSON.stringify({ partners: rows }) });
        const tsv = ['Name\tFirm\tMobile\tLink'].concat(r.results.map((x) => [x.name, x.company || '', x.phone, x.link || x.reason || ''].join('\t'))).join('\n');
        box.innerHTML = `<div class="box"><h4>${r.added} added · ${r.results.filter((x) => x.status === 'existing').length} already in the system${r.results.some((x) => x.status === 'skipped') ? ` · ${r.results.filter((x) => x.status === 'skipped').length} skipped` : ''}</h4>
          <div class="btnrow" style="margin-bottom:8px"><button class="btn primary xs" id="impCopy">Copy table for Excel</button><button class="btn ghost xs" data-x>Close</button></div>
          ${r.results.map((x) => `<div class="tl"><span><b>${esc(x.name)}</b>${x.company ? ` · ${esc(x.company)}` : ''}<br><span class="small">${x.status === 'skipped' ? esc(x.reason) : `${x.crm ? `Reecosys ${esc(x.crm)} · ` : ''}${esc(x.link)}`}</span></span><span>${x.status === 'added' ? 'Added' : x.status === 'existing' ? 'Existing' : 'Skipped'}</span></div>`).join('')}</div>`;
        $('#impCopy').onclick = () => navigator.clipboard.writeText(tsv).then(() => toast('Copied — paste into Excel'));
        $('[data-x]', box).onclick = () => viewPartners();
        await loadTeam();
      } catch (ex) { $('.error', b).textContent = ex.message; $('#impGo').disabled = false; }
    };
  }
  function bindCopy(root) { $$('[data-copy]', root).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy link'), 1500); }); })); }

  function userForm(box, u = {}, after) {
    const canRole = isSuper();
    box.innerHTML = `<form class="box form" id="uf"><h4>${u.code ? 'Edit' : 'Add'} ${u.role === 'channel_partner' && !canRole ? 'channel partner' : 'user'}</h4>
      <div class="grid2"><label>Name<input name="name" value="${esc(u.name || '')}" required></label>
      <label>Mobile number <i>(optional for channel partners)</i><input name="phone" inputmode="numeric" value="${esc(u.phone || '')}" placeholder="98765 43210"></label></div>
      <div class="grid2">${canRole ? `<label>User type<select name="role">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${k === (u.role || 'sales') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` : ''}
      <label>Firm / company <i>(channel partners)</i><input name="company" value="${esc(u.company || '')}"></label></div>
      ${u.code ? `<label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" name="active" style="width:auto" ${u.active ? 'checked' : ''}> Active</label>` : ''}
      <p class="small" style="margin:0">${canRole ? 'Super admins and sales team sign in with this number using a WhatsApp code. Channel partners get a tracked share link.' : 'The partner gets a tracked share link; clients who verify through it are credited to them.'}</p>
      <p class="error"></p>
      <div class="btnrow"><button class="btn primary sm">Save</button><button type="button" class="btn ghost sm" data-x>Cancel</button></div></form>`;
    const f = $('#uf', box);
    $('[data-x]', f).onclick = () => (box.innerHTML = '');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const body = { code: u.code, name: f.elements.name.value, phone: f.elements.phone.value, company: f.elements.company.value, role: canRole ? f.elements.role.value : 'channel_partner', active: f.elements.active ? f.elements.active.checked : true };
      try { await api('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }); toast('Saved'); box.innerHTML = ''; await loadTeam(); after && after(); }
      catch (ex) { $('.error', f).textContent = ex.message; }
    };
  }

  async function openUser(code) {
    const d = await api(`/api/admin/users/${code}`);
    const u = d.user; const t = Date.now() / 1000;
    const editable = isSuper() || u.role === 'channel_partner';
    drawer(`
      <div style="display:flex;justify-content:space-between;align-items:start">
        <div><span class="role ${u.role}">${ROLES[u.role]}</span>${u.active ? '' : ' <span class="tag">Inactive</span>'}<h2>${esc(u.name)}</h2>${u.company ? `<p class="small" style="margin:2px 0 0">${esc(u.company)}</p>` : ''}</div>
        <button class="icon-btn" data-close>✕</button>
      </div>
      <div class="btnrow" style="margin:10px 0">${u.phone ? `<a class="btn primary sm" href="tel:${esc(telNo(u.phone))}">Call ${esc(showNo(u.phone))}</a><a class="btn ghost sm" href="https://wa.me/${esc(waNo(u.phone))}" target="_blank" rel="noopener">WhatsApp</a>` : ''}${editable ? '<button class="btn ghost sm" id="editU">Edit</button>' : ''}</div>
      <div id="editBox"></div>
      <div class="kv">
        <span>Share link</span><b><span class="linkbox"><input readonly value="${esc(shareLink(u))}"><button class="btn ghost xs" data-copy="${esc(shareLink(u))}">Copy link</button></span></b>
        <span>Added by</span><b>${esc(u.created_by_name || '—')} · ${when(u.created_at)}</b>
        ${u.client_record ? `<span>Was a client</span><b><a class="lnk" data-lead="${u.client_record.id}">View their journey</a></b>` : ''}
        ${u.role !== 'channel_partner' ? `<span>Last sign-in</span><b>${when(u.last_login)}</b>` : ''}
        <span>Link opened by</span><b>${d.opens} ${d.opens === 1 ? 'person' : 'people'}${d.unverifiedOpens ? ` · ${d.unverifiedOpens} not verified yet` : ''}</b>
      </div>
      ${u.role === 'channel_partner' ? `<div class="box"><h4>Follow-ups with this partner <button class="btn ghost xs" id="addFuU">+ Add</button></h4><div id="fuNewU"></div>
        <div id="uFus">${d.followups.filter((f) => f.partner_code === u.code).map((f) => fuCard({ ...f, lead_id: null, partner_code: null }, t, true)).join('') || '<p class="small" style="margin:0">None yet.</p>'}</div></div>` : ''}
      <div class="box"><h4>Clients ${u.role === 'channel_partner' ? 'brought in' : 'from their link'} (${d.clients.length})</h4>${d.clients.map((c) => `<div class="tl"><span><a class="lnk" data-lead="${c.id}">${esc(c.name)}</a> · ${esc(showNo(c.phone))}</span><span>${STATUSES[c.status] || c.status} · ${ago(c.last_seen)}</span></div>`).join('') || '<p class="small" style="margin:0">No verified clients yet.</p>'}</div>
      ${d.assigned.length ? `<div class="box"><h4>Assigned clients (${d.assigned.length})</h4>${d.assigned.map((c) => `<div class="tl"><span><a class="lnk" data-lead="${c.id}">${esc(c.name)}</a></span><span>${STATUSES[c.status] || c.status} · ${ago(c.last_seen)}</span></div>`).join('')}</div>` : ''}
      ${u.role !== 'channel_partner' && d.followups.length ? `<div class="box"><h4>Their follow-ups</h4>${d.followups.slice(0, 40).map((f) => `<div class="tl"><span>${KINDS[f.kind] || f.kind} · ${esc(f.lead_name || '')} ${f.status === 'open' ? (f.due_at < t ? '<span class="tag tag-red">Overdue</span>' : '') : `<span class="tag">${f.status}</span>`}</span><span>${when(f.due_at)}</span></div>`).join('')}</div>` : ''}
      ${d.activity.length ? `<div class="box feed"><h4>Activity</h4>${d.activity.map((a) => `<div class="tl"><span><b>${esc(a.user_name || '')}</b> ${esc(a.detail || a.action)}</span><span>${when(a.ts)}</span></div>`).join('')}</div>` : ''}
      ${isSuper() && u.code !== me.code ? `<div class="box danger"><h4>Delete ${u.role === 'channel_partner' ? 'channel partner' : 'user'}</h4><p class="small" style="margin:0 0 10px">Removes ${esc(u.name)}'s login and share link. Their clients stay in the system and become unassigned; their open follow-ups move to you. This can't be undone.</p>
        <div id="delUBox"><button class="btn danger sm" id="delUser">Delete ${esc(u.name)}</button></div></div>` : ''}`);
    bindCopy($('#drawer'));
    const reopen = () => openUser(code);
    if ($('#delUser')) $('#delUser').onclick = () => {
      $('#delUBox').innerHTML = `<p class="small" style="margin:0 0 8px">Type <b>DELETE</b> to confirm.</p><div class="btnrow"><input id="delUTxt" autocomplete="off" style="max-width:160px"><button class="btn danger sm" id="delUGo" disabled>Delete permanently</button><button class="btn ghost sm" id="delUNo">Keep</button></div>`;
      $('#delUTxt').focus();
      $('#delUTxt').oninput = (e) => ($('#delUGo').disabled = e.target.value.trim().toUpperCase() !== 'DELETE');
      $('#delUNo').onclick = reopen;
      $('#delUGo').onclick = async () => {
        $('#delUGo').disabled = true;
        try { await api(`/api/admin/users/${code}`, { method: 'DELETE' }); toast(`${u.name} deleted`); closeDrawer(); await loadTeam(); if (['team', 'partners'].includes(tab)) show(tab); }
        catch (ex) { toast(ex.message); $('#delUGo').disabled = false; }
      };
    };
    if ($('#uFus')) bindFuCards($('#uFus'), reopen);
    if ($('#addFuU')) $('#addFuU').onclick = () => openNewFollowup($('#fuNewU'), { partner_code: u.code, after: reopen });
    if ($('#editU')) $('#editU').onclick = () => userForm($('#editBox'), u, () => { reopen(); if (tab === 'partners' || tab === 'team') show(tab); });
  }

  // ---------- Requests ----------
  async function viewRequests() {
    const d = await api('/api/admin/requests');
    $('#view').innerHTML = `<table class="list" style="margin-top:16px"><thead><tr><th>Type</th><th>Client</th><th>Preferred</th><th class="hide-m">Note</th><th class="hide-m">Assigned</th><th class="hide-m">Received</th><th></th></tr></thead><tbody>
      ${d.requests.map((r) => `<tr style="${r.handled ? 'opacity:.5' : ''}">
        <td>${r.kind === 'site_visit' ? '🏠 Visit' : '📞 Callback'}</td>
        <td><a class="lnk" data-lead="${r.lead_id}">${esc(r.name)}</a><br><a class="small" href="tel:${esc(telNo(r.phone))}">${esc(showNo(r.phone))}</a></td>
        <td>${esc(r.preferred_date || '')} ${esc(r.slot || '')}</td><td class="hide-m small">${esc(r.message || '')}</td>
        <td class="hide-m small">${esc(r.assigned_name || '—')}</td><td class="hide-m small">${ago(r.created_at)}</td>
        <td>${r.handled ? 'Done' : `<button class="btn ghost xs" data-done="${r.id}">Mark done</button>`}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No requests yet.</td></tr>'}</tbody></table>`;
    $$('[data-lead]', $('#view')).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openLead(a.dataset.lead); }));
    $$('[data-done]').forEach((b) => (b.onclick = async () => { await api(`/api/admin/requests/${b.dataset.done}`, { method: 'PATCH' }); viewRequests(); }));
  }

  // ---------- Site visit feedback ----------
  const FB_LIKED = { location: 'Location', layout: 'Home layout', balconies: 'Balconies', amenities: 'Amenities', design: 'Building design', team: "Team's guidance" };
  const FB_CONCERNS = { price: 'Price or payment plan', size: 'Size or layout', location: 'Location', possession: 'Possession date', comparing: 'Comparing projects', family: 'Family discussion', nothing: 'Nothing, all clear' };
  const FB_NEXT = { call: 'Wants a call', visit: 'Wants to visit again', none: 'No follow-up needed now' };
  const stars = (n) => `<span class="fb-stars" role="img" aria-label="${n} out of 5">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;
  const feedbackBody = (f) => `
    ${f.liked.length ? `<div class="fb-line"><span>Liked</span><b>${f.liked.map((k) => esc(FB_LIKED[k] || k)).join(', ')}</b></div>` : ''}
    ${f.concerns.length ? `<div class="fb-line"><span>On their mind</span><b>${f.concerns.map((k) => esc(FB_CONCERNS[k] || k)).join(', ')}</b></div>` : ''}
    ${f.comment ? `<p class="fb-note">${esc(f.comment)}</p>` : ''}
    <div class="fb-tags"><span class="tag">${esc(projectLabel(f.project))}</span>${f.next_step ? `<span class="tag ${f.next_step === 'none' ? 'tag-via' : 'tag-ok'}">${FB_NEXT[f.next_step]}</span>` : ''}${f.wa_consent ? '<span class="tag tag-share">Agreed to WhatsApp updates</span>' : ''}${f.via === 'whatsapp' ? '<span class="tag tag-via">Answered on WhatsApp</span>' : ''}${f.via === 'typed' ? '<span class="tag tag-via">Number typed, not verified</span>' : ''}</div>`;
  async function viewFeedback() {
    const link = new URL('feedback', siteUrl || location.origin).href;
    $('#view').innerHTML = '<p class="empty">Loading…</p>';
    const { feedback, chatMode } = await api('/api/admin/feedback');
    if (tab !== 'feedback') return;
    const n = feedback.length;
    const top = (key, names) => { const c = {}; feedback.forEach((f) => f[key].forEach((k) => { if (k !== 'nothing') c[k] = (c[k] || 0) + 1; })); const best = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return best ? esc(names[best[0]] || best[0]) : '—'; };
    $('#view').innerHTML = `
      <div class="box"><h4>Form link</h4><p class="small" style="margin:0 0 8px">Share this with anyone who has visited. It asks for their name and number.</p>
        <span class="linkbox"><input readonly value="${esc(link)}"><button class="btn ghost xs" data-copy="${esc(link)}">Copy link</button></span></div>
      ${isSuper() ? `<div class="box"><h4>Questions in WhatsApp</h4><p class="small" style="margin:0 0 8px">When someone taps or types "Unity feedback" or "ALTEZZA feedback" in your WATI chat, we ask the questions there, one at a time. Test numbers are set under CRM integration, in WhatsApp AI replies.</p>
        <select id="fbMode" aria-label="Who gets the questions in WhatsApp" style="width:auto;max-width:100%"><option value="off">Off</option><option value="test">Test numbers only</option><option value="on">On for everyone</option></select></div>` : ''}
      ${n ? `<div class="stats fb-stats"><div class="stat"><span>Responses</span><b>${n}</b></div><div class="stat"><span>Average rating</span><b>${(feedback.reduce((s, f) => s + f.rating, 0) / n).toFixed(1)}</b></div>
        <div class="stat"><span>Most liked</span><b class="fb-word">${top('liked', FB_LIKED)}</b></div><div class="stat"><span>Most on their mind</span><b class="fb-word">${top('concerns', FB_CONCERNS)}</b></div></div>` : ''}
      ${feedback.map((f) => `<div class="box fb"><div class="fb-top"><span>${f.lead_id ? `<a class="lnk" data-lead="${f.lead_id}">${esc(f.name)}</a>` : `<b class="sens">${esc(f.name)}</b> <span class="tag tag-cp">Not in client list</span>`} <a class="small sens" href="tel:${esc(telNo(f.phone))}">${esc(showNo(f.phone))}</a></span>${stars(f.rating)}</div>
        ${feedbackBody(f)}<p class="small" style="margin:8px 0 0">${when(f.created_at)}${f.assigned_name ? ` · ${esc(f.assigned_name)}` : ''}</p></div>`).join('') || '<p class="empty">No feedback yet. Answers will show here as visitors send them.</p>'}`;
    if ($('#fbMode')) {
      $('#fbMode').value = chatMode;
      $('#fbMode').onchange = async (e) => { try { await api('/api/admin/feedback/chat-mode', { method: 'POST', body: JSON.stringify({ mode: e.target.value }) }); toast('Saved'); } catch (err) { toast(err.message); viewFeedback(); } };
    }
    bindCopy($('#view'));
    $$('[data-lead]', $('#view')).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openLead(a.dataset.lead); }));
  }

  // ---------- Team & roles (super admin) ----------
  async function viewTeam() {
    await loadTeam();
    $('#view').innerHTML = `<div class="toolbar"><div class="left"><select id="tRole"><option value="">All user types</option>${Object.entries(ROLES).filter(([k]) => k !== 'channel_partner').map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div><button class="btn primary sm" id="addU">+ Add user</button></div>
      <div id="uForm"></div>
      <table class="list"><thead><tr><th>User</th><th>Type</th><th class="hide-m">Clients</th><th class="hide-m">Open follow-ups</th><th class="hide-m">Last active</th><th></th></tr></thead><tbody id="tRows"></tbody></table>`;
    const draw = () => {
      const r = $('#tRole').value;
      // Channel partners are managed in the Channel partners tab, not here
      $('#tRows').innerHTML = team.filter((u) => u.role !== 'channel_partner' && (!r || u.role === r)).map((u) => `<tr class="row" data-code="${u.code}" style="${u.active ? '' : 'opacity:.5'}">
        <td><b>${esc(u.name)}</b>${u.code === me.code ? ' <span class="small">(you)</span>' : ''}<br><span class="small">${u.phone ? `${esc(showNo(u.phone))}` : 'No number'}${u.company ? ` · ${esc(u.company)}` : ''}</span></td>
        <td><span class="role ${u.role}">${ROLES[u.role]}</span>${u.active ? '' : ' <span class="tag">Inactive</span>'}</td>
        <td class="hide-m">${u.clients}</td><td class="hide-m">${u.open_followups}</td><td class="hide-m small">${ago(u.last_activity || u.last_login)}</td>
        <td><button class="btn ghost xs" data-edit="${u.code}">Edit</button></td></tr>`).join('');
      $$('#tRows tr.row').forEach((tr) => (tr.onclick = (e) => { if (e.target.closest('[data-edit]')) return; openUser(tr.dataset.code); }));
      $$('[data-edit]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); userForm($('#uForm'), team.find((u) => u.code === b.dataset.edit), viewTeam); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
    };
    $('#tRole').onchange = draw; draw();
    $('#addU').onclick = () => userForm($('#uForm'), { role: 'sales' }, viewTeam);
  }

  // ---------- Team activity (super admin) ----------
  async function viewActivity() {
    $('#view').innerHTML = `<div class="toolbar"><div class="left"><select id="aUser"><option value="">Everyone</option>${team.filter((u) => u.role !== 'channel_partner').map((u) => `<option value="${u.code}">${esc(u.name)}</option>`).join('')}</select></div></div><div class="box feed" id="feed"><p class="empty">Loading…</p></div>`;
    const load = async () => {
      const u = $('#aUser').value;
      const d = await api(`/api/admin/activity${u ? `?user=${u}` : ''}`);
      $('#feed').innerHTML = d.activity.map((a) => `<div class="tl"><span><b>${esc(a.user_name || a.user_code)}</b> ${a.action === 'login' ? 'signed in' : esc(a.detail || a.action)}${a.lead_name ? ` · <a class="lnk" data-lead="${esc(a.target_id)}">${esc(a.lead_name)}</a>` : ''}${a.partner_name ? ` · <a class="lnk" data-user="${esc(a.target_id)}">${esc(a.partner_name)}</a>` : ''}</span><span>${when(a.ts)}</span></div>`).join('') || '<p class="empty">No activity yet.</p>';
      $$('[data-lead]', $('#feed')).forEach((x) => (x.onclick = (e) => { e.preventDefault(); openLead(x.dataset.lead); }));
      $$('[data-user]', $('#feed')).forEach((x) => (x.onclick = (e) => { e.preventDefault(); openUser(x.dataset.user); }));
    };
    $('#aUser').onchange = load; load();
  }

  // ---------- CRM integration (super admin) ----------
  // ---------- Inventory (everyone can view; super admin edits) ----------
  const INV_ST = { available: 'Available', hold: 'On hold', sold: 'Sold out', resale: 'Resale', lease: 'Lease' };
  let inv = null, invProject = store.get('inv_project') || 'unity', invSel = new Set(), invPick = false, invFilt = '';
  const lakh = (v) => (v == null ? '—' : `₹ ${(+v).toFixed(2).replace(/\.00$/, '')} L`);
  const rupees = (v) => (v == null ? '—' : `₹ ${Math.round(v).toLocaleString('en-IN')}`);
  const dateIn = (t) => (t ? new Date(t * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10) : '');
  const expired = (u) => u.status === 'hold' && u.hold_until && u.hold_until < Date.now() / 1000;
  async function viewInventory() {
    $('#view').innerHTML = '<p class="empty">Loading…</p>';
    try { inv = await api(`/api/admin/inventory?project=${invProject}`); } catch (e) { $('#view').innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
    invSel.clear(); invPick = false; drawInventory();
  }
  function drawInventory() {
    const U = inv.units, can = inv.canEdit, cnt = Object.fromEntries(Object.keys(INV_ST).map((k) => [k, U.filter((u) => u.status === k).length]));
    const floors = [...new Set(U.map((u) => u.floor))].sort((a, b) => (parseFloat(b) || 0) - (parseFloat(a) || 0) || String(b).localeCompare(a));
    const wings = [...new Set(U.map((u) => u.wing))].sort();
    const types = [...new Set(U.map((u) => u.type).filter(Boolean))];
    const cell = (u) => {
      if (!u) return '<td class="iv-x"></td>';
      const dim = invFilt && (invFilt === 'expired' ? !expired(u) : u.status !== invFilt);
      return `<td><button class="iv st-${u.status}${expired(u) ? ' exp' : ''}${invSel.has(u.unit) ? ' sel' : ''}${dim ? ' dim' : ''}" data-iu="${esc(u.unit)}"><b>${esc(u.unit)}</b><span>${esc(u.type || '')}</span><span class="pr">${u.status === 'lease' ? (u.rent_month ? rupees(u.rent_month) + '/mo' : 'Lease') : u.status === 'sold' ? 'Sold out' : lakh(u.price_lakh)}</span>${u.status === 'hold' ? `<span class="hf">${expired(u) ? 'Hold ended' : esc(u.hold_for || 'On hold')}</span>` : ''}</button></td>`;
    };
    $('#view').innerHTML = `<div class="toolbar"><div class="left">
        <select id="ivProj">${inv.projects.map((p) => `<option value="${p.id}" ${p.id === invProject ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      </div><div class="left">${can ? `<button class="btn ghost sm" id="ivPick">${invPick ? 'Done selecting' : 'Select several'}</button><button class="btn ghost sm" id="ivCh">Charges</button><button class="btn ghost sm" id="ivImp">Import</button>` : ''}<button class="btn ghost sm" id="ivCsv">Export CSV</button><button class="btn ghost sm" id="ivLog">History</button></div></div>
      <div class="chipsrow iv-sum"><button data-if="" class="${invFilt ? '' : 'on'}">All ${U.length}</button>${Object.entries(INV_ST).map(([k, v]) => `<button data-if="${k}" class="${invFilt === k ? 'on' : ''}"><i class="dot st-${k}"></i>${v} ${cnt[k]}</button>`).join('')}${U.some(expired) ? `<button data-if="expired" class="${invFilt === 'expired' ? 'on' : ''}">Hold ended ${U.filter(expired).length}</button>` : ''}</div>
      ${!U.length ? `<div class="box"><p class="empty" style="margin:0">No homes yet for this project.${can ? ' Tap <b>Import</b> to load the home list (CSV or the JSON file you were given).' : ''}</p></div>` :
      `<div class="iv-wrap"><table class="iv-grid"><thead><tr><th>Floor</th>${wings.map((w) => `<th>${esc(w)}</th>`).join('')}</tr></thead><tbody>
        ${floors.map((f) => `<tr><th>${esc(f)}</th>${wings.map((w) => cell(U.find((u) => u.floor === f && u.wing === w))).join('')}</tr>`).join('')}</tbody></table></div>`}
      ${invPick && invSel.size ? `<div class="iv-bulk"><b>${invSel.size} selected</b>${Object.entries(INV_ST).map(([k, v]) => `<button class="btn ghost sm" data-bs="${k}"><i class="dot st-${k}"></i>${v}</button>`).join('')}<button class="btn ghost sm" data-bclear>Clear</button></div>` : ''}
      <p class="small">${can ? 'Tap a home to change its status or price. Changes reach the sales-gallery presenter within a minute.' : 'Only super admins can change inventory.'} ${types.length ? `Home types: ${types.map(esc).join(' · ')}.` : ''}</p>`;
    $('#ivProj').onchange = (e) => { invProject = e.target.value; store.set('inv_project', invProject); invFilt = ''; viewInventory(); };
    $$('[data-if]').forEach((b) => (b.onclick = () => { invFilt = b.dataset.if; drawInventory(); }));
    $$('[data-iu]').forEach((b) => (b.onclick = () => { const id = b.dataset.iu; if (invPick) { invSel.has(id) ? invSel.delete(id) : invSel.add(id); drawInventory(); } else openUnit(id); }));
    if ($('#ivPick')) $('#ivPick').onclick = () => { invPick = !invPick; invSel.clear(); drawInventory(); };
    if ($('#ivCh')) $('#ivCh').onclick = openCharges;
    if ($('#ivImp')) $('#ivImp').onclick = openImport;
    $('#ivLog').onclick = () => openInvLog();
    $('#ivCsv').onclick = () => {
      const head = ['unit', 'floor', 'wing', 'type', 'facing', 'status', 'price_lakh', 'rent_month', 'hold_for', 'hold_until', 'note'];
      const q = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
      const rows = inv.units.map((u) => head.map((h) => q(h === 'hold_until' ? dateIn(u[h]) : u[h])).join(','));
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([[head.join(','), ...rows].join('\n')], { type: 'text/csv' })); a.download = `${invProject}-inventory.csv`; a.click();
    };
    $$('[data-bs]').forEach((b) => (b.onclick = async () => {
      const st = b.dataset.bs;
      if (st === 'hold') { const ids = [...invSel]; invSel.clear(); invPick = false; return openUnit(ids[0], ids); }
      await saveUnits([...invSel], { status: st }); invSel.clear(); invPick = false; viewInventory();
    }));
    if ($('[data-bclear]')) $('[data-bclear]').onclick = () => { invSel.clear(); drawInventory(); };
  }
  async function saveUnits(ids, patch) {
    try { await api('/api/admin/inventory/units', { method: 'POST', body: JSON.stringify({ project: invProject, units: ids, patch }) }); toast(ids.length > 1 ? `${ids.length} homes updated` : `${ids[0]} updated`); return true; }
    catch (e) { toast(e.message); return false; }
  }
  function openUnit(id, many) {
    const u = inv.units.find((x) => x.unit === id); if (!u) return;
    const ids = many || [id], can = inv.canEdit, ch = inv.charges[u.type] || [];
    let st = u.status;
    const sum = ch.reduce((s, c) => s + c.lakh, 0);
    drawer(`<button class="close" data-close>×</button><h2>${ids.length > 1 ? `${ids.length} homes` : `Home ${esc(u.unit)}`}</h2>
      <p class="small">${ids.length > 1 ? esc(ids.join(', ')) : `${esc(u.type || '')} · Floor ${esc(u.floor)} · Wing ${esc(u.wing)}${u.facing ? ` · ${esc(u.facing)} facing` : ''}`}</p>
      <div class="box"><h4>Status</h4><div class="chipsrow" id="uSt">${Object.entries(INV_ST).map(([k, v]) => `<button data-st="${k}" class="${k === st ? 'on' : ''}" ${can ? '' : 'disabled'}><i class="dot st-${k}"></i>${v}</button>`).join('')}</div>
        <div id="uHold" class="form" style="display:grid;gap:10px"><label>On hold for<input id="uHf" value="${esc(u.hold_for || '')}" placeholder="Client name" ${can ? '' : 'disabled'}></label><label>Hold until<input id="uHu" type="date" value="${dateIn(u.hold_until)}" ${can ? '' : 'disabled'}></label></div></div>
      ${ids.length > 1 ? '' : `<div class="box form" style="display:grid;gap:10px"><h4>Price</h4>
        <label id="uPl">${st === 'resale' ? 'Resale price' : 'Basic price'} (₹ lakh)<input id="uP" type="number" step="0.01" inputmode="decimal" value="${u.price_lakh ?? ''}" ${can ? '' : 'disabled'}></label>
        <label id="uRl">Rent (₹ per month)<input id="uR" type="number" step="500" inputmode="numeric" value="${u.rent_month ?? ''}" ${can ? '' : 'disabled'}></label>
        ${ch.length ? `<p class="small" style="margin:0">Plus ${ch.map((c) => `${esc(c.label)} ${lakh(c.lakh)}`).join(' · ')} = ${lakh(sum)}${u.price_lakh != null ? `. Total ${lakh(u.price_lakh + sum)}` : ''}</p>` : '<p class="small" style="margin:0">No charges set for this home type yet (Charges button).</p>'}
        <label>Note<input id="uN" value="${esc(u.note || '')}" placeholder="Optional" ${can ? '' : 'disabled'}></label></div>`}
      ${can ? '<button class="btn primary" id="uSave" style="width:100%">Save</button>' : ''}
      ${ids.length > 1 ? '' : `<div class="box feed" id="uLog"><h4>History</h4><p class="empty">Loading…</p></div>`}`);
    const sync = () => { $('#uHold').style.display = st === 'hold' ? 'grid' : 'none'; if ($('#uRl')) { $('#uRl').style.display = st === 'lease' ? 'grid' : 'none'; $('#uPl').firstChild.textContent = st === 'resale' ? 'Resale price (₹ lakh)' : 'Basic price (₹ lakh)'; } };
    sync();
    $$('#uSt [data-st]').forEach((b) => (b.onclick = () => { st = b.dataset.st; $$('#uSt [data-st]').forEach((x) => x.classList.toggle('on', x === b)); sync(); }));
    if ($('#uSave')) $('#uSave').onclick = async () => {
      const patch = { status: st, hold_for: st === 'hold' ? $('#uHf').value : '', hold_until: st === 'hold' && $('#uHu').value ? Math.floor(new Date($('#uHu').value + 'T23:59:59').getTime() / 1000) : null };
      if (ids.length === 1) Object.assign(patch, { price_lakh: $('#uP').value, rent_month: $('#uR').value, note: $('#uN').value });
      if (await saveUnits(ids, patch)) { closeDrawer(); viewInventory(); }
    };
    if (ids.length === 1) api(`/api/admin/inventory/log?project=${invProject}&unit=${encodeURIComponent(id)}`).then((d) => { $('#uLog').innerHTML = '<h4>History</h4>' + (d.log.map(logRow).join('') || '<p class="empty">No changes yet.</p>'); }).catch(() => {});
  }
  const FIELD = { status: 'Status', price_lakh: 'Price (₹ L)', rent_month: 'Rent (₹/month)', hold_for: 'Held for', hold_until: 'Hold until', note: 'Note' };
  const logRow = (l) => `<div class="tl"><span>${l.unit !== '*' ? `<b>${esc(l.unit)}</b> · ` : ''}${esc(FIELD[l.field] || l.field)}: ${l.field === 'hold_until' ? `${dateIn(+l.old_value) || '—'} → ${dateIn(+l.new_value) || '—'}` : String(l.field).startsWith('charges') ? 'updated' : `${esc(INV_ST[l.old_value] || l.old_value || '—')} → ${esc(INV_ST[l.new_value] || l.new_value || '—')}`} <span class="small">· ${esc(l.by_name || l.by_code || '')}</span></span><span>${when(l.ts)}</span></div>`;
  async function openInvLog() {
    drawer(`<button class="close" data-close>×</button><h2>Inventory history</h2><p class="small">${esc(inv.projects.find((p) => p.id === invProject)?.name || '')} · latest 200 changes</p><div class="box feed" id="ivl"><p class="empty">Loading…</p></div>`);
    const d = await api(`/api/admin/inventory/log?project=${invProject}`); $('#ivl').innerHTML = d.log.map(logRow).join('') || '<p class="empty">No changes yet.</p>';
  }
  function openCharges() {
    const types = [...new Set([...inv.units.map((u) => u.type).filter(Boolean), ...Object.keys(inv.charges)])];
    const rowsFor = (t) => (inv.charges[t] && inv.charges[t].length ? inv.charges[t] : [{ label: 'Development charges', lakh: '' }, { label: 'Maintenance (2 years)', lakh: '' }, { label: 'Maintenance deposit', lakh: '' }]);
    drawer(`<button class="close" data-close>×</button><h2>Charges</h2><p class="small">Other charges added to the basic price, per home type, in ₹ lakh. Shown in the presenter's price breakup.</p>
      ${types.map((t) => `<div class="box form" data-ct="${esc(t)}"><h4>${esc(t)}</h4>${rowsFor(t).map((c) => `<div class="iv-ch"><input class="cl" value="${esc(c.label)}" placeholder="Charge"><input class="ca" type="number" step="0.01" inputmode="decimal" value="${c.lakh}" placeholder="₹ lakh"></div>`).join('')}
        <div class="iv-ch"><input class="cl" placeholder="Add a charge"><input class="ca" type="number" step="0.01" inputmode="decimal" placeholder="₹ lakh"></div>
        <button class="btn ghost sm" data-csave>Save ${esc(t)}</button></div>`).join('') || '<p class="empty">Import homes first.</p>'}`);
    $$('[data-csave]').forEach((b) => (b.onclick = async () => {
      const box = b.closest('[data-ct]'), t = box.dataset.ct;
      const charges = $$('.iv-ch', box).map((r) => ({ label: $('.cl', r).value.trim(), lakh: $('.ca', r).value })).filter((c) => c.label && c.lakh !== '');
      try { await api('/api/admin/inventory/charges', { method: 'POST', body: JSON.stringify({ project: invProject, type: t, charges }) }); inv.charges[t] = charges.map((c) => ({ ...c, lakh: +c.lakh })); toast(`Charges saved for ${t}`); } catch (e) { toast(e.message); }
    }));
  }
  function openImport() {
    drawer(`<button class="close" data-close>×</button><h2>Import homes</h2>
      <p class="small">Load the home list for <b>${esc(inv.projects.find((p) => p.id === invProject)?.name || '')}</b> from a JSON file you were given, or a CSV with the columns <code>unit, floor, wing, type, facing, status, price_lakh, rent_month</code> (Export CSV gives you the same layout). Existing homes are updated; homes not in the file stay unless you tick “Replace all”.</p>
      <div class="box form" style="display:grid;gap:10px"><input type="file" id="impF" accept=".json,.csv,text/csv,application/json">
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="impR" style="width:auto"> Replace all homes of this project</label>
        <p class="small" id="impInfo" style="margin:0"></p><button class="btn primary" id="impGo" disabled>Import</button></div>`);
    let payload = null;
    $('#impF').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return; const txt = await f.text(); payload = null;
      try {
        if (/\.json$/i.test(f.name) || txt.trim().startsWith('{')) { const j = JSON.parse(txt); payload = { units: j.units || [], charges: j.charges || null }; }
        else {
          const lines = txt.replace(/\r/g, '').split('\n').filter((l) => l.trim()); const split = (l) => { const o = []; let c = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { o.push(c); c = ''; } else c += ch; } o.push(c); return o.map((x) => x.trim()); };
          const head = split(lines[0]).map((h) => h.toLowerCase());
          payload = { units: lines.slice(1).map((l, i) => { const v = split(l), o = { sort: i }; head.forEach((h, k) => { if (v[k] !== undefined && v[k] !== '' && !['hold_until', 'hold_for', 'note'].includes(h)) o[h] = v[k]; }); return o; }) };
        }
        $('#impInfo').textContent = `${payload.units.length} homes${payload.charges ? ` and charges for ${Object.keys(payload.charges).length} home types` : ''} found.`; $('#impGo').disabled = !payload.units.length && !payload.charges;
      } catch { $('#impInfo').textContent = 'Could not read this file.'; }
    };
    $('#impGo').onclick = async () => {
      if (!payload) return; if ($('#impR').checked && !confirm('Replace all homes of this project with this file?')) return;
      try { const r = await api('/api/admin/inventory/import', { method: 'POST', body: JSON.stringify({ project: invProject, ...payload, replace: $('#impR').checked }) }); toast(`${r.added} added, ${r.changed} updated`); closeDrawer(); viewInventory(); } catch (e) { toast(e.message); }
    };
  }

  // ---------- Debug console (super admin) ----------
  async function viewDebug() {
    $('#view').innerHTML = `<div class="toolbar"><div class="left">
        <select id="dbgSvc"><option value="">All calls</option><option>Reecosys (lead push)</option><option>Reecosys → us</option><option>Wati (project brief)</option></select>
        <input id="dbgQ" placeholder="Search number, name, lead # or text" style="min-width:240px">
      </div><button class="btn ghost sm btn-refresh" id="dbgRefresh"><span class="ic">↻</span> Refresh</button></div>
      <p class="small" style="margin:0 0 10px">Every call we send to Reecosys and Wati, and every call Reecosys makes to us — with the exact parameters and the reply. Keys are masked. Tap a row for details.</p>
      <div id="dbgList"><p class="empty">Loading…</p></div>`;
    let last = 0, rows = [];
    const pretty = (t) => { try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t || '—'; } };
    const row = (r) => `<details class="dbg"><summary>
        <span class="dbg-t">${when(r.ts)}</span>
        <span class="dbg-dir ${r.direction}">${r.direction === 'in' ? '← in' : 'out →'}</span>
        <b>${esc(r.service)}</b>
        <span class="tag ${r.status >= 200 && r.status < 300 && !/"success"\s*:\s*"?0|"error"/i.test(r.response || '') ? 'tag-ok' : 'tag-red'}">${r.status ?? 'no reply'}</span>
        ${r.lead_id ? `<a class="lnk" data-lead="${r.lead_id}">${esc(r.lead_name || `Client #${r.lead_id}`)}</a>` : `<span class="small">${esc(r.method || '')} ${esc(r.url || '')}</span>`}
        <span class="small">${r.ms != null ? `${r.ms} ms` : ''}</span></summary>
      <div class="dbg-body"><div><h5>Sent</h5><pre>${esc(pretty(r.request))}</pre></div><div><h5>Reply</h5><pre>${esc(pretty(r.response))}</pre></div></div></details>`;
    const load = async (more) => {
      const qs = new URLSearchParams({ service: $('#dbgSvc').value, q: $('#dbgQ').value.trim() });
      if (more) qs.set('before', last);
      const d = await api(`/api/admin/api-log?${qs}`);
      rows = more ? rows.concat(d.rows) : d.rows;
      last = rows.length ? rows[rows.length - 1].id : 0;
      $('#dbgList').innerHTML = rows.length ? rows.map(row).join('') + (d.rows.length === 50 ? '<button class="btn ghost sm" id="dbgMore">Load older</button>' : '') : '<p class="empty">No calls recorded yet.</p>';
      $$('#dbgList [data-lead]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); openLead(a.dataset.lead); }));
      if ($('#dbgMore')) $('#dbgMore').onclick = () => load(true);
    };
    let tmr; $('#dbgQ').oninput = () => { clearTimeout(tmr); tmr = setTimeout(() => load(), 350); };
    $('#dbgSvc').onchange = () => load(); $('#dbgRefresh').onclick = (e) => refreshWith(e.currentTarget, () => load());
    load();
  }

  const WA_AUTO = { verified: 'number verified', site_visit: 'site visit request', callback: 'call back request', intro: 'introduction to a new lead' };
  async function viewIntegrations() {
    const [d, pu, wr, ar, au] = await Promise.all([api('/api/admin/integrations'), api('/api/admin/integrations/push'), api('/api/admin/integrations/whatsapp'), api('/api/admin/integrations/whatsapp-ai').catch(() => null), api('/api/admin/integrations/whatsapp-auto').catch(() => null)]);
    const push = pu.push, wa = wr.wa, ai = ar && ar.ai;
    if (au && !au.crm) au.crm = { leads: 0, noProject: 0 };   // API not updated yet
    const base = C.API_BASE;
    const sample = JSON.stringify({ crm_id: 'CRM-10234', name: 'Rahul Shah', phone: '9876543210', email: 'rahul@example.com', source: '99acres', project: 'Unity', assigned_to: '9900000002', notes: 'Wants 4 BHK' }, null, 2);
    const reply = JSON.stringify({ ok: true, result: 'created', crm_id: 'CRM-10234', lead_id: 128, link: siteUrl + '?i=k7m2qx' }, null, 2);
    const pst = push.stats || {};
    const aiBox = ai ? `<form class="box form" id="aiF"><h4>WhatsApp AI replies: Ask The Palm</h4>
        <p class="small" style="margin:0 0 10px">The website assistant also answers messages on your Wati WhatsApp number, from the same AI knowledge. When someone asks for a site visit, a callback, the price or a person, it tells them the team will reply, adds a callback request here, and goes quiet in that chat for 24 hours. It also goes quiet for 24 hours whenever a team member writes in the chat from Wati.
        <br><b>Status:</b> ${ai.mode === 'on' ? '<span class="tag tag-ok">On for everyone</span>' : ai.mode === 'test' ? '<span class="tag">Testing</span>' : '<span class="tag">Off</span>'} · last 7 days: ${ai.week.n || 0} message${ai.week.n === 1 ? '' : 's'} from ${ai.week.people || 0} ${ai.week.people === 1 ? 'person' : 'people'}${ai.paused ? ` · ${ai.paused} chat${ai.paused === 1 ? '' : 's'} with the team` : ''}</p>
        <div class="grid2"><label>Replies<select name="mode">${[['off', 'Off'], ['test', 'Testing: only the numbers below'], ['on', 'On for everyone']].map(([v, t]) => `<option value="${v}"${ai.mode === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Test numbers <i>(super admins are always included)</i><input name="testNumbers" value="${esc(ai.testNumbers)}" placeholder="e.g. 9876543210, 9898989898"></label></div>
        <div class="grid2"><label>Assign hand-offs to <i>(Wati team member email, optional)</i><input name="handoffEmail" value="${esc(ai.handoffEmail)}" placeholder="e.g. sales@thepalm.in"></label><span></span></div>
        <p class="small" style="margin:8px 0 4px"><b>Webhook URL for Wati</b> (Wati → Webhooks → Add Webhook, events: <i>Message Received</i> and <i>Session Message Sent</i>). Keep it private.</p>
        <span class="linkbox"><input readonly value="${esc(ai.webhook)}"><button type="button" class="btn ghost xs" data-copy="${esc(ai.webhook)}">Copy</button></span>
        <h4 style="margin:16px 0 4px">Mobile WhatsApp Business number (Meta, no Wati)</h4>
        <p class="small" style="margin:0 0 8px">Same assistant on your mobile number, connected straight to Meta while the WhatsApp Business app keeps working on the phone. When you reply from the phone, the bot stays quiet in that chat for 24 hours. Uses the same test numbers.
        <br><b>Status:</b> ${ai.meta.connected && ai.meta.number ? `<span class="tag tag-ok">Connected</span> · <b class="sens">${esc(ai.meta.number)}</b> · WhatsApp account <span class="sens">${esc(ai.meta.wabaId || '—')}</span> · number ID <span class="sens">${esc(ai.meta.phoneId || '—')}</span>` : `<span class="tag">Not connected yet</span>${ai.meta.connected ? ' · only the Meta test number is saved' : ''}`}</p>
        <div class="grid2"><label>Meta App ID<input name="metaAppId" value="${esc(ai.meta.appId)}" placeholder="e.g. 1182818477630603"></label>
        <label>Embedded Signup configuration ID<input name="metaConfigId" value="${esc(ai.meta.configId)}" placeholder="from Facebook Login for Business → Configurations"></label></div>
        <div class="grid2"><label>App secret <i>(App settings → Basic)</i><input name="metaAppSecret" type="password" autocomplete="off" placeholder="${ai.meta.secretSet ? 'Saved — leave blank to keep' : 'Paste the app secret'}"></label>
        <label>&nbsp;<button type="button" class="btn ghost sm" id="metaConnect"${ai.meta.appId && ai.meta.configId && ai.meta.secretSet ? '' : ' disabled'}>${ai.meta.number ? 'Reconnect mobile number' : 'Connect mobile number'}</button></label></div>
        <p class="small" id="metaMsg" style="margin:4px 0 0"></p>
        <div class="grid2"><label>Replies<select name="metaMode">${[['off', 'Off'], ['test', 'Testing: only the test numbers'], ['on', 'On for everyone']].map(([v, t]) => `<option value="${v}"${ai.meta.mode === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Phone number ID <i>(from the Meta app, WhatsApp → API setup)</i><input name="metaPhoneId" value="${esc(ai.meta.phoneId)}" placeholder="e.g. 123456789012345"></label></div>
        <p class="small" style="margin:8px 0 4px"><b>For the Meta app</b> (WhatsApp → Configuration → Webhook; subscribe to <i>messages</i> and <i>smb_message_echoes</i>)</p>
        <div class="grid2"><label>Callback URL<span class="linkbox"><input readonly value="${esc(ai.meta.webhook)}"><button type="button" class="btn ghost xs" data-copy="${esc(ai.meta.webhook)}">Copy</button></span></label>
        <label>Verify token<span class="linkbox"><input readonly value="${esc(ai.meta.verify)}"><button type="button" class="btn ghost xs" data-copy="${esc(ai.meta.verify)}">Copy</button></span></label></div>
        <p class="error"></p>
        <div class="btnrow"><button class="btn primary sm">Save</button>${ai.paused ? '<button type="button" class="btn ghost sm" id="aiResume">Let the AI answer all chats again</button>' : ''}</div>
      </form>` : '';
    const autoRows = (f) => (au ? au.messages : []).filter(f).map((x) => `<div class="tl"><span><b>${esc(projectLabel(x.project))}</b> · ${WA_AUTO[x.kind]}<br><span class="small">WATI template <code>${esc(x.template)}</code>${x.lastError ? `<br><span class="od" style="white-space:normal;overflow-wrap:anywhere">Last one failed: ${esc(x.lastError)}</span>` : ''}</span></span><span class="small">${x.sent} sent${x.failed ? `, ${x.failed} failed` : ''}</span></div>`).join('');
    const autoBox = au ? `<div class="box"><h4>Automatic WhatsApp messages</h4>
        <p class="small" style="margin:0 0 10px">Sent from your WATI number to every client, whatever their priority: about 10 minutes after they verify, and straight after a site visit or call back request. Clients who tap a button choose a new day and time in the chat, and it goes to Visit &amp; callback requests. “Chat here instead” is answered by Ask The Palm when WhatsApp AI replies are on; otherwise the question goes to the same list. Test numbers are the ones set in WhatsApp AI replies.</p>
        <select id="autoMode" aria-label="Who gets the automatic messages" style="width:auto;max-width:100%;margin-bottom:10px">${[['off', 'Off'], ['test', 'Test numbers only'], ['on', 'On for everyone']].map(([v, t]) => `<option value="${v}"${au.mode === v ? ' selected' : ''}>${t}</option>`).join('')}</select>
        ${autoRows((x) => x.kind !== 'intro')}
      </div>
      <div class="box"><h4>Introduction to new leads</h4>
        <p class="small" style="margin:0 0 10px">One message to each new lead from Reecosys who has not verified their number, whatever the source: about the project they asked for, with Brochure, Get directions and Call us buttons. Sent between 9 am and 9 pm, and never to someone who has replied STOP. WhatsApp charges these as marketing messages.
        <br><b>Last 30 days:</b> ${au.crm.leads} new lead${au.crm.leads === 1 ? '' : 's'} from Reecosys${au.crm.noProject ? `, <span class="od">${au.crm.noProject} without a project, so no message can be sent</span>` : ''}.</p>
        <select id="introMode" aria-label="Who gets the introduction" style="width:auto;max-width:100%;margin-bottom:10px">${[['off', 'Off'], ['test', 'Test numbers only'], ['on', 'On for everyone']].map(([v, t]) => `<option value="${v}"${au.introMode === v ? ' selected' : ''}>${t}</option>`).join('')}</select>
        ${autoRows((x) => x.kind === 'intro')}
        <div class="btnrow">${au.messages.filter((x) => x.kind === 'intro').map((x) => `<button type="button" class="btn ghost sm" data-introtest="${esc(x.project)}">Send me the ${esc(projectLabel(x.project))} one</button>`).join('')}</div>
      </div>` : '';
    $('#view').innerHTML = autoBox + aiBox + `<form class="box form" id="waF"><h4>WhatsApp project brief (Wati)</h4>
        <p class="small" style="margin:0 0 10px">Used by the “Send project brief” button. It sends your approved Wati template with the client's first name and their personal link to unity.thepalm.in (their visits are then tracked against them).
        <br><b>Status:</b> ${wa.template ? `<span class="tag tag-ok">On</span> · template <code>${esc(wa.template)}</code> · ${wa.sent} client${wa.sent === 1 ? '' : 's'} sent` : '<span class="tag">Not set up</span>'}</p>
        <div class="grid2"><label>Template name <i>(exactly as in Wati)</i><input name="template" value="${esc(wa.template)}" placeholder="e.g. unity_project_brief"></label><span></span></div>
        <div class="grid2"><label>Variable for first name<input name="nameParam" value="${esc(wa.nameParam)}"></label>
        <label>Variable for the page link<input name="linkParam" value="${esc(wa.linkParam)}"></label></div>
        <p class="error"></p>
        <div class="btnrow"><button class="btn primary sm">Save</button></div>
      </form>
      <form class="box form" id="pushF"><h4>Send website leads to Reecosys CRM</h4>
        <p class="small" style="margin:0 0 10px">When automatic sending is on, every new client is sent to the CRM: visitors who verify on WhatsApp for the first time (with their source, campaign and Google Ads click ID) and clients the team adds or imports in the dashboard. Leads that came from the CRM and team/test entries are never sent.
        ${push.keySet ? `<br><b>Status:</b> ${push.enabled && push.project ? '<span class="tag tag-ok">On</span>' : '<span class="tag">Off</span>'} · key ••••${esc(push.keyHint)} · ${pst.sent || 0} sent${pst.failed ? ` · <span class="od">${pst.failed} failed</span>` : ''}` : ''}</p>
        <div class="grid2"><label>API key<input name="apiKey" type="password" autocomplete="off" placeholder="${push.keySet ? 'Saved — leave blank to keep' : 'Paste the key from Reecosys'}"></label>
        <label>Project name <i>(exactly as in the CRM)</i><input name="project" value="${esc(push.project)}" placeholder="e.g. The Palm Unity"></label></div>
        <div class="grid2"><label>Sub-source<input name="subSource" value="${esc(push.subSource)}"></label>
        <label style="display:flex;gap:8px;align-items:center;font-weight:500;margin-top:22px"><input type="checkbox" name="enabled" style="width:auto" ${push.enabled ? 'checked' : ''}> Send new clients automatically <i>(recommended)</i></label></div>
        <h4 style="margin:14px 0 4px">Channel partner tagging</h4>
        <p class="small" style="margin:0 0 8px">Clients who came through a channel partner are sent with that partner's contact number, so the CRM files them under the same CP. ${push.cpLinked} channel partner${push.cpLinked === 1 ? ' is' : 's are'} linked to Reecosys (import the CP export in Channel partners → Import list).</p>
        <div class="grid2"><label>CRM field for the CP <i>(as told by Reecosys)</i><input name="cpField" value="${esc(push.cpField)}" placeholder="e.g. channel_partner_contact_no — blank = don't send"></label>
        <label>Which CP value to send<select name="cpValue">${[['phone', 'Contact number (number + country code)'], ['id', 'ID (e.g. C234095)'], ['code', 'CP code (e.g. CP0013)'], ['company', 'Company ID (e.g. 3193)']].map(([v, t]) => `<option value="${v}"${push.cpValue === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
        <p class="error"></p>
        <div class="btnrow"><button class="btn primary sm">Save</button></div>
      </form>
      <div class="box"><h4>CRM integration</h4>
        <p class="small" style="margin:0 0 10px">${d.linked} client${d.linked === 1 ? '' : 's'} linked to CRM lead IDs.</p>
        <div id="keyNew"></div>
        <div class="btnrow" style="margin-bottom:8px"><input id="keyName" placeholder="Key name, e.g. Our CRM" style="max-width:240px"><button class="btn primary sm" id="mkKey">Create API key</button></div>
        ${d.keys.map((k) => `<div class="tl"><span><b>${esc(k.name)}</b> · <span class="sens">${esc(k.prefix)}…</span> ${k.active ? '' : '<span class="tag">Revoked</span>'}<br><span class="small">Created ${when(k.created_at)} by ${esc(k.created_by_name || '—')} · last used ${k.last_used ? ago(k.last_used) : 'never'}</span></span><span>${k.active ? `<button class="btn ghost xs" data-revoke="${k.id}">Revoke</button>` : ''}</span></div>`).join('') || '<p class="small" style="margin:0">No API keys yet.</p>'}
      </div>
      <div class="box kn"><h4>For your CRM developer</h4>
        <p><b>1. Create a lead</b> — call this whenever a lead is created in the CRM. Sending the same <code>crm_id</code> again updates that lead instead of duplicating it.</p>
        <pre>POST ${esc(base)}/api/crm/leads
Authorization: Bearer plms_…
Content-Type: application/json

${esc(sample)}</pre>
        <p>Required: <code>crm_id</code>, <code>name</code>, <code>phone</code> (10-digit Indian mobile, or + and country code for other countries). Optional: <code>email</code>, <code>source</code> (where the enquiry came from, e.g. 99acres or Housing), <code>project</code> (Unity or ALTEZZA), <code>notes</code>, <code>assigned_to</code> (salesperson's mobile number or name in this dashboard).</p>
        <p><b>Reply</b> (201 when created, 200 when updated or linked to someone already on the page):</p>
        <pre>${esc(reply)}</pre>
        <p>Send <code>link</code> to the client (e.g. by WhatsApp). It greets them by name, and their visits are recorded against this lead. If the phone number already belongs to a different CRM lead, the reply is 409 with <code>phone_already_mapped</code> and that lead's <code>mapped_crm_id</code>; nothing changes.</p>
        <p><b>2. Get the link again</b> (optional) — for a lead already sent:</p>
        <pre>GET ${esc(base)}/api/crm/leads/CRM-10234
Authorization: Bearer plms_…</pre>
        <p>Returns the same <code>crm_id</code>, <code>lead_id</code> and <code>link</code>, or 404 <code>not_registered</code> if that lead hasn't been sent yet. No visit or engagement data is shared with the CRM.</p>
        <p><b>3. Create or update a channel partner</b> — call this whenever a channel partner is created or edited in the CRM. Sending the same <code>cp_id</code> again updates that partner.</p>
        <pre>POST ${esc(base)}/api/crm/channel-partners
Authorization: Bearer plms_…
Content-Type: application/json

${esc(JSON.stringify({ cp_id: 'C234095', cp_code: 'CP0013', name: 'Raj Shukla', contact_no: '+91 9664847418', email: 'raj@example.com', company_name: 'Coronation', company_id: '3193', active: true }, null, 2))}</pre>
        <p>Required: <code>cp_id</code>, <code>name</code>. Recommended: <code>contact_no</code> (mobile, any format such as +91 9664847418). Optional: <code>cp_code</code>, <code>email</code>, <code>company_name</code>, <code>company_id</code>, <code>active</code> (false to deactivate).</p>
        <p><b>Reply</b> (201 when created, 200 when updated or linked to a partner already in this dashboard with the same number):</p>
        <pre>${esc(JSON.stringify({ ok: true, result: 'created', cp_id: 'C234095', cp_code: 'CP0013', partner_code: 'CPAB12C', name: 'Raj Shukla', contact_no: '+91 9664847418', active: true, share_link: 'https://unity.thepalm.in/?r=td3wjg' }, null, 2))}</pre>
        <p><code>share_link</code> is the partner's tracked link to the project page; clients who open it are credited to them (and sent back to the CRM under the same partner). 409 <code>phone_already_mapped</code> means the number already belongs to a different CRM partner; nothing changes.</p>
        <pre>GET ${esc(base)}/api/crm/channel-partners/C234095
Authorization: Bearer plms_…</pre>
      </div>`;
    if ($('#introMode')) $('#introMode').onchange = async (e) => {
      if (e.target.value === 'on' && !confirm('Send the introduction to every new lead from Reecosys from now on?')) return viewIntegrations();
      try { await api('/api/admin/integrations/whatsapp-auto', { method: 'POST', body: JSON.stringify({ introMode: e.target.value }) }); toast('Saved'); } catch (err) { toast(err.message); viewIntegrations(); }
    };
    $$('[data-introtest]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await api('/api/admin/integrations/whatsapp-auto/test', { method: 'POST', body: JSON.stringify({ project: b.dataset.introtest }) }); toast('Sent to your WhatsApp number'); } catch (err) { toast(err.message); }
      b.disabled = false;
    }));
    if ($('#autoMode')) $('#autoMode').onchange = async (e) => { try { await api('/api/admin/integrations/whatsapp-auto', { method: 'POST', body: JSON.stringify({ mode: e.target.value }) }); toast('Saved'); } catch (err) { toast(err.message); viewIntegrations(); } };
    if ($('#aiF')) bindCopy($('#aiF'));
    if ($('#aiF')) $('#aiF').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target;
      try { await api('/api/admin/integrations/whatsapp-ai', { method: 'POST', body: JSON.stringify({ mode: f.elements.mode.value, testNumbers: f.elements.testNumbers.value, handoffEmail: f.elements.handoffEmail.value, metaMode: f.elements.metaMode.value, metaPhoneId: f.elements.metaPhoneId.value, metaAppId: f.elements.metaAppId.value, metaConfigId: f.elements.metaConfigId.value, metaAppSecret: f.elements.metaAppSecret.value }) }); toast('Saved'); viewIntegrations(); }
      catch (err) { $('.error', f).textContent = err.message; }
    };
    // Meta Embedded Signup in our own window → it comes back to this dashboard with a one-time code → our backend finishes.
    // We open the window ourselves (not Meta's FB.login) because Meta accepts the code only with the exact return address.
    if ($('#metaConnect')) $('#metaConnect').onclick = () => {
      const msg = $('#metaMsg'), ids = {}, events = [];
      const redirectUri = `${location.origin}/`, state = `wa-${crypto.randomUUID()}`;
      const q = new URLSearchParams({ client_id: ai.meta.appId, config_id: ai.meta.configId, redirect_uri: redirectUri, state, response_type: 'code', override_default_response_type: 'true', display: 'popup', extras: JSON.stringify({ version: 'v5' })   /* v5 keeps the number on the WhatsApp Business app by default */ });
      const w = window.open(`https://www.facebook.com/v25.0/dialog/oauth?${q}`, 'wa_connect', 'width=720,height=800');
      if (!w) { msg.textContent = 'The browser blocked the Facebook window. Allow pop-ups for this page and press the button again.'; return; }
      msg.textContent = 'Continue in the Facebook window…';
      const onMsg = (ev) => {
        if (!/(^|\.)facebook\.com$/.test(new URL(ev.origin).hostname)) return;
        try {
          const d = JSON.parse(ev.data); if (d.type !== 'WA_EMBEDDED_SIGNUP') return;
          events.push({ event: d.event, onApp: d.data?.is_on_biz_app, step: d.data?.current_step, error: d.data?.error_message });
          const waba = d.data?.waba_id || (d.data?.messaging_account_ids || [])[0]; if (waba) ids.wabaId = waba;
          if (d.data?.phone_number_id) ids.phoneId = d.data.phone_number_id;
        } catch {}
      };
      const ch = new BroadcastChannel('wa_connect');
      const stop = () => { window.removeEventListener('message', onMsg); ch.close(); };
      if (window.waConnectStop) window.waConnectStop();   // an earlier press that never finished
      window.waConnectStop = stop;
      window.addEventListener('message', onMsg);
      ch.onmessage = async (ev) => {
        if (ev.data?.state !== state) return;
        stop();
        if (!ev.data.code) { msg.textContent = `Facebook did not finish: ${ev.data.error || 'the sign-up was cancelled'}.`; return; }
        msg.textContent = 'Finishing the connection…';
        try { const r = await api('/api/admin/integrations/meta-connect', { method: 'POST', body: JSON.stringify({ code: ev.data.code, redirectUri, events, ...ids }) }); toast('Mobile number connected'); msg.textContent = `Connected ${r.number}. Contacts sync: ${r.synced.contacts ? 'started' : 'failed'} · chat history sync: ${r.synced.history ? 'started' : 'failed'}.`; setTimeout(viewIntegrations, 2500); }
        catch (err) { msg.textContent = err.message; }
      };
    };
    if ($('#aiResume')) $('#aiResume').onclick = async () => {
      try { await api('/api/admin/integrations/whatsapp-ai', { method: 'POST', body: JSON.stringify({ resume: true }) }); toast('The AI will answer again'); viewIntegrations(); } catch (err) { toast(err.message); }
    };
    $('#waF').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target;
      try { await api('/api/admin/integrations/whatsapp', { method: 'POST', body: JSON.stringify({ template: f.elements.template.value, nameParam: f.elements.nameParam.value, linkParam: f.elements.linkParam.value }) }); toast('Saved'); viewIntegrations(); }
      catch (err) { $('.error', f).textContent = err.message; }
    };
    $('#pushF').onsubmit = async (e) => {
      e.preventDefault(); const f = e.target;
      try {
        await api('/api/admin/integrations/push', { method: 'POST', body: JSON.stringify({ apiKey: f.elements.apiKey.value, project: f.elements.project.value, subSource: f.elements.subSource.value, enabled: f.elements.enabled.checked, cpField: f.elements.cpField.value, cpValue: f.elements.cpValue.value }) });
        toast('Saved'); viewIntegrations();
      } catch (err) { $('.error', f).textContent = err.message; }
    };
    $('#mkKey').onclick = async () => {
      const r = await api('/api/admin/integrations/keys', { method: 'POST', body: JSON.stringify({ name: $('#keyName').value }) });
      await viewIntegrations();
      $('#keyNew').innerHTML = `<div class="box internal-note"><b>Copy this key now — it won't be shown again.</b><div class="linkbox" style="margin-top:8px"><input readonly value="${esc(r.key)}"><button class="btn primary xs" data-copy="${esc(r.key)}">Copy key</button></div><p class="small" style="margin:6px 0 0">Give it only to your CRM developer. Anyone with it can add leads.</p></div>`;
      bindCopy($('#keyNew'));
    };
    $$('[data-revoke]').forEach((b) => (b.onclick = async () => { if (!confirm('Revoke this key? The CRM will stop being able to send leads with it.')) return; await api(`/api/admin/integrations/keys/${b.dataset.revoke}`, { method: 'DELETE' }); viewIntegrations(); }));
  }

  // ---------- AI knowledge (super admin) ----------
  function md(text) {
    const out = []; let list = false;
    const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/(https?:\/\/[^\s)]+)/g, '<a class="lnk" href="$1" target="_blank" rel="noopener">$1</a>');
    for (const line of text.split('\n')) {
      const li = line.match(/^\s*[-*] (.*)/);
      if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); continue; }
      if (list) { out.push('</ul>'); list = false; }
      const h = line.match(/^(#{1,3}) (.*)/);
      if (h) out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
      else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
    if (list) out.push('</ul>');
    return out.join('');
  }
  // Teach Ask The Palm: chat with an editor model that rewrites the "team updates" layer of the assistant's knowledge
  let teach = { thread: [], draft: null, gapIds: [] };
  async function refreshGapBadge() {
    if (!isSuper()) return;
    try {
      const { open } = await api('/api/admin/knowledge/gaps-count');
      const set = (el) => { if (!el) return; let b = el.querySelector('.nbadge'); if (!open) { b && b.remove(); return; } if (!b) { b = document.createElement('i'); b.className = 'nbadge'; el.appendChild(b); } b.textContent = open; };
      set($('#mainTabs button[data-tab="knowledge"]')); set($('#moreBtn'));
    } catch {}
  }
  function lineDiff(a, b) {
    const old = new Set((a || '').split('\n').map((x) => x.trim()).filter(Boolean));
    const now_ = new Set((b || '').split('\n').map((x) => x.trim()).filter(Boolean));
    const added = [...now_].filter((x) => !old.has(x)), removed = [...old].filter((x) => !now_.has(x));
    return { added, removed };
  }
  async function viewKnowledge() {
    $('#view').innerHTML = '<p class="empty">Loading…</p>';
    const d = await api('/api/admin/knowledge');
    refreshGapBadge();
    const base = d.knowledge.replace(/^# .*\n/, '').replace(/^\s*Edit this file[\s\S]*?\n\n/, '');
    const current = d.updates || '';
    const gapRows = d.gaps.map((g) => `<div class="gap" data-gap="${g.id}">
        <div class="gap-q">“${esc(g.question)}”</div>
        <div class="small">${g.lead_name ? `${esc(g.lead_name)} · ` : ''}${ago(g.created_at)}</div>
        <div class="btnrow"><button class="btn primary xs" data-ans="${g.id}">Answer this</button><button class="btn ghost xs" data-dis="${g.id}">Dismiss</button></div>
      </div>`).join('');
    $('#view').innerHTML = `
      <div class="kgrid">
        <div class="box">
          <h4>Questions Ask The Palm couldn't answer ${d.gaps.length ? `<span class="tag tag-red">${d.gaps.length} open</span>` : ''}</h4>
          ${gapRows || '<p class="small" style="margin:0">Nothing waiting. When a buyer asks something Ask The Palm doesn\'t know, it shows up here.</p>'}
        </div>
        <div class="box teach">
          <h4>Teach Ask The Palm</h4>
          <p class="small" style="margin:0 0 10px">Type new facts, corrections or answers the way you'd tell a colleague. Ask The Palm drafts the update; nothing changes until you tap Save.</p>
          <div class="tchat" id="tchat"></div>
          <form id="tform" class="tform"><textarea id="tmsg" rows="3" placeholder="e.g. Possession is planned for December 2028."></textarea><button class="btn primary sm" id="tsend">Send</button></form>
        </div>
      </div>
      <div class="box kn"><h4 style="margin-top:0">Team updates <span class="small">${d.updatedAt ? `· last saved ${ago(d.updatedAt)}` : ''}</span></h4>
        ${current ? md(current) : '<p class="small">No team updates yet. Anything you teach Ask The Palm appears here, and takes priority over the base knowledge below.</p>'}
      </div>
      <details class="box kn"><summary><b>Base knowledge</b> <span class="small">· from the project documents</span></summary>${md(base)}</details>`;

    const chatEl = $('#tchat');
    const paint = () => {
      chatEl.innerHTML = teach.thread.map((t) => `<div class="tm ${t.role}">${t.html || esc(t.content)}</div>`).join('') +
        (teach.draft ? `<div class="tm draft"><b>Proposed change</b>${teach.draft.summary ? `<p>${esc(teach.draft.summary)}</p>` : ''}
          ${(() => { const df = lineDiff(current, teach.draft.updates); return (df.added.length ? `<div class="df add">${df.added.map((x) => `<div>+ ${esc(x.replace(/^[-*]\s*/, ''))}</div>`).join('')}</div>` : '') + (df.removed.length ? `<div class="df del">${df.removed.map((x) => `<div>− ${esc(x.replace(/^[-*]\s*/, ''))}</div>`).join('')}</div>` : '') || '<p class="small">No change to the knowledge.</p>'; })()}
          <div class="btnrow"><button class="btn primary sm" id="tsave">Save to Ask The Palm</button><button class="btn ghost sm" id="tdiscard">Discard</button></div></div>` : '');
      chatEl.scrollTop = chatEl.scrollHeight;
      if ($('#tsave')) $('#tsave').onclick = async (e) => {
        e.target.disabled = true;
        try {
          await api('/api/admin/knowledge/save', { method: 'POST', body: JSON.stringify({ updates: teach.draft.updates, note: teach.draft.summary, resolveGaps: teach.gapIds }) });
          toast('Saved. Ask The Palm knows this now.');
          teach = { thread: [], draft: null, gapIds: [] };
          viewKnowledge(); refreshGapBadge();
        } catch (err) { toast(err.message); e.target.disabled = false; }
      };
      if ($('#tdiscard')) $('#tdiscard').onclick = () => { teach.draft = null; teach.thread.push({ role: 'assistant', content: 'Discarded. Nothing was changed.' }); paint(); };
    };
    paint();
    $('#tform').onsubmit = async (e) => {
      e.preventDefault();
      const msg = $('#tmsg').value.trim(); if (!msg) return;
      $('#tmsg').value = ''; $('#tsend').disabled = true;
      teach.thread.push({ role: 'user', content: msg });
      teach.thread.push({ role: 'assistant', content: 'Thinking…', pending: true }); paint();
      try {
        const r = await api('/api/admin/knowledge/propose', { method: 'POST', body: JSON.stringify({ message: msg, current: teach.draft ? teach.draft.updates : current, thread: teach.thread.filter((t) => !t.pending).slice(0, -1).map((t) => ({ role: t.role, content: t.content })) }) });
        teach.thread = teach.thread.filter((t) => !t.pending);
        if (r.question) { teach.thread.push({ role: 'assistant', content: r.question }); }
        else { teach.draft = { updates: r.updates, summary: r.summary }; teach.thread.push({ role: 'assistant', content: r.summary || 'Here is the update.' }); }
      } catch (err) { teach.thread = teach.thread.filter((t) => !t.pending); teach.thread.push({ role: 'assistant', content: `Sorry: ${err.message}` }); }
      $('#tsend').disabled = false; paint();
    };
    $('#tmsg').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#tform').requestSubmit(); });
    $$('[data-ans]').forEach((b) => (b.onclick = () => {
      const g = d.gaps.find((x) => x.id == b.dataset.ans);
      if (!teach.gapIds.includes(g.id)) teach.gapIds.push(g.id);
      $('#tmsg').value = `A buyer asked: "${g.question}"\nAnswer: `;
      $('#tmsg').focus(); $('#tmsg').setSelectionRange($('#tmsg').value.length, $('#tmsg').value.length);
      $('.teach').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    $$('[data-dis]').forEach((b) => (b.onclick = async () => {
      await api(`/api/admin/knowledge/gaps/${b.dataset.dis}`, { method: 'POST', body: JSON.stringify({ status: 'dismissed' }) });
      b.closest('.gap').remove(); refreshGapBadge();
    }));
  }

  // ---------- Drawer ----------
  function drawer(html) {
    $('#drawer').innerHTML = html; $('#drawer').classList.remove('hidden'); $('#scrim').classList.remove('hidden'); $('#drawer').scrollTop = 0;
    $$('[data-close]', $('#drawer')).forEach((b) => (b.onclick = closeDrawer));
    $$('#drawer [data-lead]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); openLead(a.dataset.lead); }));
    $$('#drawer [data-user]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); openUser(a.dataset.user); }));
  }
  function closeDrawer() { $('#drawer').classList.add('hidden'); $('#scrim').classList.add('hidden'); if (tab === 'followups') loadFollowups(); }
  $('#scrim').onclick = closeDrawer;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  // ---------- Install as a phone app ----------
  let installEvt = null;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent) || isIOS;
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('#installBtn').classList.remove('hidden'); });
  window.addEventListener('appinstalled', () => { $('#installBtn').classList.add('hidden'); toast('Unity Sales added to your home screen'); });
  if (!standalone && isMobile) $('#installBtn').classList.remove('hidden');
  function installSheet() {
    const steps = isIOS
      ? '<li>Tap the <b>Share</b> button in Safari (square with an arrow).</li><li>Scroll and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. The Unity Sales icon appears on your home screen.</li>'
      : '<li>Tap the <b>⋮</b> menu in Chrome (top right).</li><li>Tap <b>Add to Home screen</b> or <b>Install app</b>.</li><li>Tap <b>Install</b>. The Unity Sales icon appears on your home screen.</li>';
    const d = document.createElement('div'); d.className = 'install-sheet';
    d.innerHTML = `<img class="app-ic" src="icons/apple-touch-icon.png" alt=""><h3>Add Unity Sales to your phone</h3><p class="small" style="margin:0">Open the dashboard from your home screen like an app.</p><ol>${steps}</ol><button class="btn primary sm" data-x>Got it</button>`;
    document.body.appendChild(d); $('[data-x]', d).onclick = () => d.remove();
  }
  $('#installBtn').onclick = async () => {
    if (installEvt) { installEvt.prompt(); const r = await installEvt.userChoice; installEvt = null; if (r.outcome === 'accepted') $('#installBtn').classList.add('hidden'); return; }
    installSheet();
  };

  if (token) start();
})();
