/* Motion helpers: the gliding view pill, staggered entrances, count-up numbers,
 * the Gantt hover tooltip and the badge pop. Everything here only moves transform
 * and opacity, and does nothing extra when the person asks for reduced motion. */

const calm = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; }
};

/* ---- view tabs: one dark pill that slides to the active tab ---- */
export function glidePill(nav, instant = false) {
  if (!nav) return;
  let pill = nav.querySelector('.vpill');
  if (!pill) {
    pill = document.createElement('span');
    pill.className = 'vpill';
    pill.setAttribute('aria-hidden', 'true');
    nav.prepend(pill);
    nav.classList.add('has-pill');
    instant = true;
  }
  const on = nav.querySelector('[aria-pressed="true"]');
  if (!on || !on.offsetWidth) { pill.style.opacity = '0'; return; }
  if (instant) pill.style.transition = 'none';
  pill.style.opacity = '1';
  pill.style.width = on.offsetWidth + 'px';
  pill.style.transform = `translateX(${on.offsetLeft}px)`;
  if (instant) { pill.offsetWidth; pill.style.transition = ''; }
}

/* ---- staggered entrance for a freshly shown view ---- */
const STEP = 34;          // ms between neighbours
const MAX_STEPS = 14;     // later items share the last delay, so long lists never lag
let enterTimer = 0;
/**
 * Marks the board as entering, so its columns, cards and bars play their entrance once,
 * one after another. Repaints that are not entrances (live updates, typing in search)
 * add `still` instead, so nothing flickers.
 */
export function stage(board, entering) {
  clearTimeout(enterTimer);
  board.classList.toggle('entering', entering);
  board.classList.toggle('still', !entering);
  if (!entering) return;
  const groups = board.querySelectorAll('.col, .kcol, .wcol');
  groups.forEach((g, gi) => {
    g.style.setProperty('--i', Math.min(gi, MAX_STEPS));
    g.querySelectorAll('.card, .kcard, .witem').forEach((c, ci) => c.style.setProperty('--i', Math.min(gi + ci + 1, MAX_STEPS)));
  });
  board.querySelectorAll('.g-row').forEach((r, i) => r.style.setProperty('--i', Math.min(i, MAX_STEPS)));
  if (!calm()) board.querySelectorAll('[data-count]').forEach((el) => countUp(el));
  enterTimer = setTimeout(() => { board.classList.remove('entering'); board.classList.add('still'); }, 1600);
}

/* ---- numbers count up from 0 ---- */
export function countUp(el, ms = 700) {
  const to = parseInt(el.dataset.count, 10);
  if (!(to > 0) || calm()) return;
  const t0 = performance.now();
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    el.textContent = String(Math.round(to * (1 - Math.pow(1 - k, 3))));
    if (k < 1 && el.isConnected) requestAnimationFrame(tick); else el.textContent = String(to);
  };
  el.textContent = '0';
  requestAnimationFrame(tick);
}

/* ---- small dark tooltip for [data-tip] (Gantt bars) ---- */
export function bindTips(root) {
  const tip = document.createElement('div');
  tip.className = 'mtip';
  tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  let on = null;
  const hide = () => { on = null; tip.classList.remove('show'); };
  root.addEventListener('pointerover', (e) => {
    const t = e.target.closest('[data-tip]');
    if (!t || t === on || e.pointerType === 'touch') return;
    on = t;
    tip.innerHTML = t.dataset.tip;
    const r = t.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const x = Math.max(8, Math.min(window.innerWidth - w - 8, Math.min(r.right, Math.max(r.left, e.clientX)) - w / 2));
    const above = r.top - h - 8 > 8;
    tip.style.left = x + 'px';
    tip.style.top = (above ? r.top - h - 8 : r.bottom + 8) + 'px';
    tip.classList.toggle('below', !above);
    tip.classList.add('show');
  });
  root.addEventListener('pointerout', (e) => { if (on && !on.contains(e.relatedTarget)) hide(); });
  root.addEventListener('scroll', hide, true);
  root.addEventListener('pointerdown', hide);
}

/* ---- header badges pop when their number goes up ---- */
export function watchBadges(sel = '.icon-btn .count') {
  const last = new WeakMap();
  const check = (el) => {
    const n = parseInt(el.textContent, 10) || 0, prev = last.get(el);
    last.set(el, n);
    if (prev !== undefined && n > prev && !calm()) {
      el.classList.remove('pop');
      void el.offsetWidth;
      el.classList.add('pop');
    }
  };
  document.querySelectorAll(sel).forEach((el) => {
    check(el);
    new MutationObserver(() => check(el)).observe(el, { childList: true, characterData: true, subtree: true });
  });
}
