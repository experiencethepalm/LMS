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
