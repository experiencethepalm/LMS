/* Site visit feedback form. Opens with a personal link (?i=code) or without one. */
(() => {
  const C = window.UNITY_CONFIG;
  const $ = (s) => document.querySelector(s);
  const form = $('#form');
  let invite = (new URLSearchParams(location.search).get('i') || '').trim().toLowerCase();
  let firstName = '';

  async function post(path, body) {
    const res = await fetch(C.API_BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-project': C.PROJECT }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || 'Something went wrong. Please try again.');
    return d;
  }

  const setKnown = (name) => {
    firstName = name;
    $('#hello').textContent = name ? `How was your visit, ${name}?` : 'How was your visit?';
    $('#knownName').textContent = name;
    $('#known').classList.toggle('hidden', !name);
    $('#who').classList.toggle('hidden', !!name);
  };
  $('#notMe').onclick = () => { invite = ''; setKnown(''); form.name.focus(); };
  if (invite) post('/api/feedback/open', { invite }).then((d) => { if (d.ok && d.firstName && invite) setKnown(d.firstName); }).catch(() => {});

  // "Nothing, all clear" and the other answers cancel each other out
  form.addEventListener('change', (e) => {
    $('#error').textContent = '';
    if (e.target.name === 'rating') $('#qRating').classList.remove('bad');
    if (e.target.name !== 'concerns' || !e.target.checked) return;
    form.querySelectorAll('[name=concerns]').forEach((c) => { if ((c.value === 'nothing') !== (e.target.value === 'nothing')) c.checked = false; });
  });

  const fail = (msg, el) => { $('#error').textContent = msg; el?.focus(); };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    if (!f.get('rating')) { $('#qRating').classList.add('bad'); return fail('Please choose how your visit was.', form.querySelector('[name=rating]')); }
    if (!firstName) {
      if (f.get('name').trim().length < 2) return fail('Please enter your name.', form.name);
      if (f.get('phone').replace(/\D/g, '').length < 10) return fail('Please enter your mobile number.', form.phone);
    }
    const btn = $('#send');
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      await post('/api/feedback', {
        invite: firstName ? invite : '', name: f.get('name'), phone: f.get('phone'),
        rating: Number(f.get('rating')), liked: f.getAll('liked'), concerns: f.getAll('concerns'),
        next: f.get('next'), comment: f.get('comment'), waConsent: f.get('waConsent') === 'on',
      });
      const name = firstName || f.get('name').trim().split(' ')[0];
      $('#doneName').textContent = name ? `, ${name}` : '';
      $('#doneText').textContent = { call: 'We have your feedback. Our team will call you.', visit: 'We have your feedback. Our team will contact you to plan your next visit.' }[f.get('next')] || 'We have your feedback.';
      form.classList.add('hidden');
      $('#done').classList.remove('hidden');
      $('#done').focus();
      window.scrollTo(0, 0);
    } catch (err) {
      fail(err instanceof TypeError ? 'We could not send this. Please check your connection and try again.' : err.message);
      btn.disabled = false; btn.textContent = 'Send feedback';
    }
  };
})();
