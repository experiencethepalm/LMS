/* The Palm ALTEZZA hook — photographs float up past the screen at different depths
   (bigger = closer = faster), while the line in the middle changes letter by letter. */
(() => {
  const sec = document.querySelector('.ax-fl'), box = document.getElementById('flPhotos');
  if (!sec || !box) return;
  const IMG = (n) => `assets/img/altezza-${n}-800.webp`;
  const LINES = [
    ['The Palm ALTEZZA · Sargasan, Gandhinagar', 'Ready to move. Already home.'],
    ['Only 70 homes', 'Two on each floor.'],
    ['82% open space', 'Gardens, courts and a pool, under open sky.'],
    ['No vehicles on the ground floor', 'Cars stay below. The ground is for people.'],
  ];
  // [photo, x (% of width), start y (screen heights), width (vw), depth]
  const P = [
    ['aerial-dusk', 2, 0.10, 25, 1.15], ['sample-living-dining', 74, 0.34, 22, 1.0], ['zen-garden', 78, -0.05, 13, 0.7],
    ['pool-evening', 8, 0.95, 18, 0.8], ['theatre', 71, 1.05, 25, 1.25], ['julla-court', 20, 1.60, 15, 0.65],
    ['sample-master', 74, 1.75, 17, 0.85], ['aerial-day', 2, 2.05, 25, 1.2], ['gazebo', 62, 2.35, 14, 0.6],
    ['sample-kitchen', 76, 2.70, 20, 1.05], ['garden-walk', 12, 2.85, 16, 0.75], ['center-square', 72, 3.30, 24, 1.3],
    ['kids-play', 25, 3.20, 13, 0.55], ['sample-bath', 4, 3.75, 14, 0.9], ['amphitheatre', 74, 3.95, 18, 0.8],
    ['pool', 3, 4.40, 24, 1.2], ['lawn', 60, 4.60, 15, 0.65],
  ];
  box.innerHTML = P.map(([n, x, , w, k]) => `<figure class="ax-fl-ph" style="--x:${x}%;--w:${w}vw;--k:${k};z-index:${Math.round(k * 10)}"><img src="${IMG(n)}" alt="" decoding="async" loading="lazy" /></figure>`).join('');
  const els = [...box.children];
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
    const mobile = innerWidth < 760;
    els.forEach((el, i) => {
      const [, , y0, , k] = P[i];
      const y = y0 * vh - s * k * (mobile ? 1.1 : 1);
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
