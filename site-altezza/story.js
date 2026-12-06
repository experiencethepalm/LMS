/* The Palm ALTEZZA — scroll story gallery: one sticky frame, the photo changes as each chapter reaches the reading line. */
(() => {
  const steps = [...document.querySelectorAll('.ax-step')];
  const imgs = [...document.querySelectorAll('.ax-frame img')];
  const links = [...document.querySelectorAll('.ax-prog a')];
  const cap = document.getElementById('axCap'), stage = document.querySelector('.ax-stage');
  if (steps.length && stage) {
    let active = 0, queued = false;
    const sync = () => {
      queued = false;
      const mobile = matchMedia('(max-width: 720px)').matches;
      const line = mobile ? stage.getBoundingClientRect().bottom + (innerHeight - stage.getBoundingClientRect().bottom) * 0.34 : innerHeight * 0.5;
      let cur = 0;
      steps.forEach((s, i) => { if (s.getBoundingClientRect().top <= line) cur = i; });
      if (cur === active) return;
      imgs[active].classList.remove('on'); links[active].removeAttribute('aria-current');
      imgs[cur].classList.add('on'); links[cur].setAttribute('aria-current', 'step');
      cap.textContent = steps[cur].dataset.caption;
      active = cur;
    };
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(sync); } };
    addEventListener('scroll', queue, { passive: true });
    addEventListener('resize', queue);
    queue();
  }
  // Header links: before verification they lead to the WhatsApp step; once inside, to the plans and the visit form
  const inside = () => document.getElementById('gate')?.classList.contains('hidden');
  document.getElementById('navHomes')?.addEventListener('click', (e) => { if (inside() && document.getElementById('floorplans')) { e.preventDefault(); document.getElementById('floorplans').scrollIntoView({ behavior: 'smooth' }); } });
  document.getElementById('navVisit')?.addEventListener('click', (e) => { if (inside()) { e.preventDefault(); document.getElementById('openVisit')?.click(); } });
})();

/* Browse all photos (open to everyone): filters + a simple full-screen viewer */
(() => {
  const all = window.AX_PHOTOS || [], grid = document.getElementById('axPhotos'), dlg = document.getElementById('axViewer');
  if (!grid || !dlg) return;
  let shown = all, idx = 0;
  const vImg = document.getElementById('axVImg'), vCap = document.getElementById('axVCap'), vCount = document.getElementById('axVCount');
  const set = () => { const [, src, cap] = shown[idx]; vImg.src = src; vImg.alt = cap; vCap.textContent = cap; vCount.textContent = `${idx + 1} / ${shown.length}`; };
  const open = (i) => { idx = i; set(); dlg.showModal ? dlg.showModal() : dlg.setAttribute('open', ''); };
  const step = (d) => { idx = (idx + d + shown.length) % shown.length; set(); };
  const render = (f) => {
    shown = f === 'All' ? all : all.filter((x) => x[3] === f);
    grid.innerHTML = shown.map(([thumb, , cap], i) => `<figure class="ax-photo"><button type="button" data-i="${i}" aria-label="Enlarge ${cap}"><img src="${thumb}" alt="${cap}" loading="lazy" decoding="async" /></button><figcaption>${cap}</figcaption></figure>`).join('');
    grid.querySelectorAll('button').forEach((b) => (b.onclick = () => open(+b.dataset.i)));
  };
  document.querySelectorAll('.ax-filters button').forEach((b) => (b.onclick = () => {
    document.querySelectorAll('.ax-filters button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    render(b.dataset.f);
  }));
  document.getElementById('axPrev').onclick = () => step(-1);
  document.getElementById('axNext').onclick = () => step(1);
  document.getElementById('axClose').onclick = () => (dlg.close ? dlg.close() : dlg.removeAttribute('open'));
  dlg.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); });
  let x0 = null;
  vImg.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  vImg.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1); x0 = null; });
  dlg.addEventListener('contextmenu', (e) => e.preventDefault());
  grid.addEventListener('contextmenu', (e) => e.preventDefault());
  render('All');
})();
