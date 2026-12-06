/* The Palm ALTEZZA hook: photographs drift at different speeds as you scroll (gentle parallax). */
(() => {
  const hero = document.querySelector('.ax-ed');
  if (!hero) return;
  requestAnimationFrame(() => hero.classList.add('in'));
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const figs = [...hero.querySelectorAll('[data-speed]')].map((el) => ({ el, k: Number(el.dataset.speed) || 0 }));
  let ticking = false;
  const update = () => {
    ticking = false;
    const r = hero.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) return;
    const y = -r.top;
    const mobile = innerWidth < 760;
    figs.forEach(({ el, k }) => el.style.setProperty('--dy', `${(mobile ? 0 : y * k).toFixed(1)}px`));
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  addEventListener('resize', update);
  update();
})();
