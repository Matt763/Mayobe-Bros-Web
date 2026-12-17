/* Under construction page (css/maintenance.css). The scene already moves without this file; the script only adds two small things:
   1. on a computer with a mouse, the scene tilts a few degrees toward the pointer (eased, `transform` only, on the two scene wrappers);
   2. the animations pause while the tab is hidden or the scene is scrolled out of view.
   It makes no request, stores nothing and sets no attributes other than a class and a transform. */
(function () {
  'use strict';
  var stage = document.querySelector('[data-mt-stage]');
  if (!stage) return;
  var tilts = stage.querySelectorAll('[data-mt-tilt]'); // two scenes with one camera (the ground behind, the crew in front)
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---- pause when nobody can see it ---- */
  var hidden = false, offscreen = false;
  function sync() { stage.classList.toggle('is-paused', hidden || offscreen); }
  document.addEventListener('visibilitychange', function () { hidden = document.hidden; sync(); });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (list) {
      offscreen = !list[list.length - 1].isIntersecting;
      sync();
    }, { threshold: 0 }).observe(stage);
  }

  /* ---- pointer tilt: fine pointers only, never with reduced motion ---- */
  if (reduce || !tilts.length || !window.matchMedia || !matchMedia('(pointer: fine)').matches) return;
  var MAX_Y = 5, MAX_X = 3; // degrees
  var tx = 0, ty = 0, cx = 0, cy = 0, raf = 0;
  function frame() {
    raf = 0;
    cx += (tx - cx) * 0.08;
    cy += (ty - cy) * 0.08;
    if (Math.abs(tx - cx) < 0.01 && Math.abs(ty - cy) < 0.01) { cx = tx; cy = ty; }
    var t = 'rotateX(' + cy.toFixed(3) + 'deg) rotateY(' + cx.toFixed(3) + 'deg)';
    for (var i = 0; i < tilts.length; i++) tilts[i].style.transform = t;
    if (cx !== tx || cy !== ty) raf = requestAnimationFrame(frame);
  }
  function go() { if (!raf && !stage.classList.contains('is-paused')) raf = requestAnimationFrame(frame); }
  window.addEventListener('pointermove', function (e) {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    var w = window.innerWidth || 1, h = window.innerHeight || 1;
    tx = ((e.clientX / w) * 2 - 1) * MAX_Y;
    ty = -((e.clientY / h) * 2 - 1) * MAX_X;
    go();
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', function () { tx = 0; ty = 0; go(); });
  window.addEventListener('blur', function () { tx = 0; ty = 0; go(); });
})();
