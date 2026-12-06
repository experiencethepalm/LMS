/* Altezza hook: a living collage of real project photos. Tiles fade in, then one swaps every few seconds. */
(() => {
  const root = document.getElementById('collage');
  if (!root) return;
  const POOL = ["assets/img/altezza-aerial-dusk-800.webp", "assets/img/altezza-pool-evening-800.webp", "assets/img/altezza-sample-living-dining-800.webp", "assets/img/altezza-theatre-800.webp", "assets/img/altezza-zen-garden-800.webp", "assets/img/altezza-julla-court-800.webp", "assets/img/altezza-aerial-day-800.webp", "assets/img/altezza-gazebo-800.webp", "assets/img/altezza-sample-master-800.webp", "assets/img/altezza-amphitheatre-800.webp", "assets/img/altezza-garden-walk-800.webp", "assets/img/altezza-gym-800.webp", "assets/img/altezza-aerial-pool-800.webp", "assets/img/altezza-entrance-800.webp", "assets/img/altezza-center-square-800.webp", "assets/img/altezza-pool-800.webp", "assets/img/altezza-badminton-800.webp", "assets/img/altezza-box-cricket-800.webp", "assets/img/altezza-kids-play-800.webp", "assets/img/altezza-games-800.webp", "assets/img/altezza-lounge-800.webp", "assets/img/altezza-lawn-800.webp", "assets/img/altezza-sample-living-800.webp", "assets/img/altezza-sample-dining-800.webp", "assets/img/altezza-sample-kitchen-800.webp", "assets/img/altezza-sample-bedroom-800.webp", "assets/img/altezza-sample-bath-800.webp", "assets/img/altezza-sample-balcony-800.webp", "assets/img/altezza-sample-foyer-800.webp"];
  const TILES = 9;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const shown = POOL.slice(0, TILES), rest = POOL.slice(TILES);
  root.innerHTML = shown.map((src, i) => `<div class="ax-tile t${i}" style="--d:${(i * 0.12).toFixed(2)}s"><img src="${src}" alt="" decoding="async" ${i > 3 ? 'loading="lazy"' : ''}/></div>`).join('');
  requestAnimationFrame(() => root.classList.add('in'));
  if (reduce) return;
  let last = -1;
  setInterval(() => {
    if (document.hidden || !rest.length) return;
    const r = root.getBoundingClientRect(); if (r.bottom < 0) return;
    let i; do { i = Math.floor(Math.random() * TILES); } while (i === last); last = i;
    const tile = root.children[i], next = rest.shift(); rest.push(tile.querySelector('img:last-child').getAttribute('src'));
    const img = new Image(); img.alt = ''; img.decoding = 'async'; img.src = next;
    img.onload = () => { tile.appendChild(img); requestAnimationFrame(() => img.classList.add('show')); setTimeout(() => { while (tile.children.length > 1) tile.removeChild(tile.firstChild); }, 1400); };
  }, 2600);
})();
