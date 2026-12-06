/* The Palm ALTEZZA hook: a photo collage that assembles as you scroll.
   Starts close in on one photo, then the camera pulls back and the other photographs slide into place. */
(() => {
  const hero = document.querySelector('.ax-hero'), root = document.getElementById('collage');
  if (!hero || !root) return;
  const POOL = ["assets/img/altezza-aerial-dusk-800.webp", "assets/img/altezza-pool-evening-800.webp", "assets/img/altezza-sample-living-dining-800.webp", "assets/img/altezza-theatre-800.webp", "assets/img/altezza-zen-garden-800.webp", "assets/img/altezza-julla-court-800.webp", "assets/img/altezza-aerial-day-800.webp", "assets/img/altezza-gazebo-800.webp", "assets/img/altezza-sample-master-800.webp"];
  const N = 9;
  // where each tile drifts in from (percent of its own size) and when it arrives (share of the scroll)
  const FROM = [[0, 0, 0], [60, -40, .12], [90, -20, .17], [50, 30, .22], [80, 50, .27], [-40, 70, .32], [-10, 90, .37], [30, 80, .42], [70, 60, .47]];
  root.innerHTML = POOL.slice(0, N).map((src, i) => `<div class="ax-tile t${i}" style="--fx:${FROM[i][0]}%;--fy:${FROM[i][1]}%;--at:${FROM[i][2]}"><img src="${i === 0 ? src.replace('-800.webp', '.webp') : src}" alt="" decoding="async"${i > 2 ? ' loading="lazy"' : ''}/></div>`).join('');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) { ['--p', '--z', '--c2'].forEach((k) => hero.style.setProperty(k, 1)); hero.style.setProperty('--c1', 0); hero.classList.add('static'); return; }
  let ticking = false;
  const update = () => {
    ticking = false;
    const r = hero.getBoundingClientRect(), span = hero.offsetHeight - innerHeight;
    const p = Math.min(1, Math.max(0, -r.top / Math.max(1, span)));
    const ease = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);
    hero.style.setProperty('--p', p.toFixed(4));
    hero.style.setProperty('--z', ease(p / 0.72).toFixed(4));                       // camera pulls back
    hero.style.setProperty('--c1', (1 - Math.min(1, p / 0.16)).toFixed(3));           // opening title fades
    hero.style.setProperty('--c2', Math.min(1, Math.max(0, (p - 0.8) / 0.14)).toFixed(3)); // closing line
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  addEventListener('resize', update);
  update();
  requestAnimationFrame(() => hero.classList.add('ready'));
})();
