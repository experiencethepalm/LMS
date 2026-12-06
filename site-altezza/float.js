/* The Palm ALTEZZA hook — photographs float up past the screen at different depths
   (bigger = closer = faster), while the line in the middle changes letter by letter. */
(() => {
  const sec = document.querySelector('.ax-fl'), box = document.getElementById('flPhotos');
  if (!sec || !box) return;
  const IMG = (n) => `assets/img/altezza-${n}-800.webp`;
  const LINES = [
    ['Sargasan, Gandhinagar', 'Ready to move. Already home.'],
    ['Only 70 homes', 'Two on each floor.'],
    ['82% open space', 'Gardens, courts and a pool, under open sky.'],
    ['No vehicles on the ground floor', 'Cars stay below. The ground is for people.'],
  ];
  // Mobile first: few, large photographs that alternate sides and run off the edge.
  // [photo, x (% of width), start y (screen heights), width (% of width), depth]
  const MOBILE = [
    ['aerial-day', -6, 0.04, 88, 1.0], ['sample-living-dining', 20, 0.55, 90, 1.12],
    ['pool-evening', -10, 1.1, 86, 1.0], ['theatre', 24, 1.6, 88, 1.15],
    ['zen-garden', -8, 2.15, 84, 1.0], ['sample-master', 22, 2.65, 90, 1.12],
    ['julla-court', -12, 3.2, 88, 1.05], ['aerial-dusk', 18, 3.7, 92, 1.15],
    ['gazebo', -6, 4.25, 86, 1.0],
  ];
  const DESKTOP = [
    ['aerial-day', 1, 0.02, 38, 1.0], ['sample-living-dining', 60, 0.2, 38, 1.15],
    ['pool-evening', 3, 0.7, 34, 0.9], ['theatre', 62, 0.95, 36, 1.2],
    ['zen-garden', 6, 1.35, 32, 0.85], ['sample-master', 60, 1.65, 37, 1.1],
    ['julla-court', 2, 2.0, 36, 1.05], ['amphitheatre', 63, 2.35, 33, 0.9],
    ['aerial-dusk', 4, 2.7, 38, 1.15], ['gazebo', 61, 3.05, 36, 1.05],
    ['pool', 5, 3.45, 35, 1.0], ['sample-kitchen', 62, 3.8, 34, 0.95],
    ['garden-walk', 3, 4.2, 34, 1.05],
  ];
  let P = innerWidth < 760 ? MOBILE : DESKTOP;
  const IMG2 = (n) => `assets/img/altezza-${n}.webp`;
  let els = [];
  const build = () => {
    box.innerHTML = P.map(([n, x, , w, k]) => `<figure class="ax-fl-ph" style="--x:${x}%;--w:${w}%;--k:${k};z-index:${Math.round(k * 10)}"><img src="${IMG(n)}" srcset="${IMG(n)} 800w, ${IMG2(n)} 1600w" sizes="${w}vw" alt="" decoding="async" /></figure>`).join('');
    els = [...box.children];
  };
  build();
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // --- the centre line: letters dissolve out, the next line forms ---
  const cap = document.getElementById('flCap'), line = document.getElementById('flLine'), count = document.getElementById('flCount');
  // letters animate one by one, but words never break in the middle
  const spell = (el, text) => {
    let i = 0;
    el.innerHTML = text.split(' ').map((w) => `<span class="wd">${[...w].map((ch) => `<span class="ch" style="--r:${((i++ * 37) % 11) / 11}">${ch}</span>`).join('')}</span>`).join(' ');
  };
  let stage = -1, swapT;
  const show = (i) => {
    if (i === stage) return;
    stage = i;
    if (reduce) { cap.textContent = LINES[i][0]; line.textContent = LINES[i][1]; count.textContent = `0${i + 1} / 04`; return; }
    sec.classList.add('out');
    clearTimeout(swapT);
    swapT = setTimeout(() => {
      spell(cap, LINES[i][0]); spell(line, LINES[i][1]);
      count.textContent = `0${i + 1} / 04`;
      sec.classList.remove('out'); sec.classList.add('pre');
      requestAnimationFrame(() => requestAnimationFrame(() => sec.classList.remove('pre')));
    }, stage === 0 && !sec.dataset.started ? 0 : 420);
    sec.dataset.started = '1';
  };

  let ticking = false;
  const update = () => {
    ticking = false;
    const r = sec.getBoundingClientRect(), vh = innerHeight, span = sec.offsetHeight - vh;
    const s = Math.min(Math.max(-r.top, 0), span), p = span > 0 ? s / span : 0;
    const want = innerWidth < 760 ? MOBILE : DESKTOP;
    if (want !== P) { P = want; build(); }
    els.forEach((el, i) => {
      const [, , y0, , k] = P[i];
      const y = y0 * vh - s * k;
      el.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0)`;
    });
    show(Math.min(LINES.length - 1, Math.floor(p * LINES.length * 0.999)));
    sec.classList.toggle('done', p > 0.97);
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  addEventListener('resize', update);
  spell(cap, LINES[0][0]); spell(line, LINES[0][1]); stage = 0;
  update();
  requestAnimationFrame(() => sec.classList.add('ready'));
})();
