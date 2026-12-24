// How the admin app's download page looks (app-share.js serves it): one hero over the whole window and nothing else, after the picture
// the owner chose (2026-12-24): a big wide title on white, green rings rising from the lower right corner, and the laptop with the
// publisher's Dashboard floating over them. No script: the motion is CSS on transform and opacity only (the graphics card does it), and
// it stops for people who switch motion off. Wide windows: words left, laptop right. Upright ones: words, then the laptop below.
import { FILES, LAPTOP } from './app-share-files.js';

const file = (key) => `/get-app/f/${FILES[key].name}`;
const letters = (word) => [...word].map((c) => `<span>${c}</span>`).join('');

export const PRELOAD = `<link rel="preload" href="${file('zen-dots')}" as="font" type="font/woff2" crossorigin>`;
export const previewUrl = (origin) => (FILES.preview ? `${origin}${file('preview')}` : '');

const arrow = '<svg class="arrow" viewBox="0 0 24 24" aria-hidden="true"><path class="fall" d="M12 3.5v11.5m0 0-4.5-4.5M12 15l4.5-4.5"/><path d="M4.5 20h15"/></svg>';

/** The two titles of the open page, set as one block: every line is exactly as wide as the word above it. */
export const TITLES = `<div class="titles">
<h1><span class="vh">Admin app</span><span class="word" aria-hidden="true">${letters('ADMIN')}</span></h1>
<p class="tag" aria-hidden="true"><span>App</span></p>
<p class="sub"><span>Write and publish</span></p>
<p class="line"><span>One app for all our websites</span></p>
</div>`;

export const button = (action, label) => `<form method="post" action="${action}">
<button class="pill">${arrow}<span class="label"><small>Download for</small> <strong>${label}</strong></span></button>
</form>`;

export const hero = (words) => `<main>
<section class="hero">
<div class="rings" aria-hidden="true"><i class="r1"></i><i class="r2"></i><i class="r3"></i></div>
<p class="logo"><img src="/assets/img/logo-500.webp" width="500" height="98" alt="Mayobe Bros"></p>
<div class="words">
${words}
</div>
<div class="art"><div class="enter"><div class="sway">
<img class="shadow" src="${file('shadow')}" width="480" height="${Math.round((360 * LAPTOP.height) / LAPTOP.width) + 120}" alt="">
<picture class="laptop">
<source type="image/avif" srcset="${file('laptop-640')} 640w, ${file('laptop-1000')} 1000w, ${file('laptop-1600')} 1600w" sizes="(min-width: 35rem) and (min-aspect-ratio: 6/5) min(54vw, 92vh), min(100vw, 50vh)">
<img src="${file('laptop')}" width="${LAPTOP.width}" height="${LAPTOP.height}" alt="A laptop showing the publisher’s Dashboard of the admin app" fetchpriority="high" decoding="async">
</picture>
</div></div></div>
</section>
</main>`;

export const PAGE_CSS = `@font-face { font-family: "Zen Dots"; src: url("${file('zen-dots')}") format("woff2"); font-display: swap; }
:root {
  --ink: #07100a; --quiet: #42524a; --deep: #1f3a29; --mint: #a9d8a9;
  --spring: cubic-bezier(0.16, 1, 0.3, 1);
  --display: "Zen Dots", "Arial Black", ui-sans-serif, system-ui, sans-serif;
  --text: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif;
  --edge: clamp(1.25rem, 5vw, 6rem);
  --k: 1vw;                       /* the unit of the rings */
  --w: min(100%, max(34rem, min(76vw, 50vh)));          /* the width of the titles */
}
@supports (transition-timing-function: linear(0, 1)) {
  :root { --spring: linear(0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1.004 83.8%, 1); }
}
* { box-sizing: border-box; }
html { background: #fff; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; color: var(--ink); font-family: var(--text); line-height: 1.5; }
p, h1 { margin: 0; }
.vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.hero { position: relative; isolation: isolate; overflow: hidden; min-height: 100vh; min-height: 100svh; display: grid; grid-template: "logo" auto "words" auto "art" minmax(0, 1fr) / minmax(0, 1fr); row-gap: clamp(1.25rem, 4svh, 3rem); padding: max(clamp(1.25rem, 3.5svh, 3rem), env(safe-area-inset-top)) max(var(--edge), env(safe-area-inset-right)) 0 max(var(--edge), env(safe-area-inset-left)); background: #fff; }
.logo { grid-area: logo; }
.logo img { display: block; width: clamp(8.75rem, 7rem + 5vw, 15rem); height: auto; }
.words { grid-area: words; position: relative; z-index: 2; container-type: inline-size; width: var(--w); }

/* the titles: 1cqi is one hundredth of the block's width, so the lines keep the same width at every size */
.titles { display: grid; }
.word { display: flex; justify-content: space-between; font: 400 23.6cqi/0.86 var(--display); letter-spacing: 0; margin-inline: -0.02em; }
.tag { justify-self: end; margin-top: 2.6cqi; overflow: hidden; }
.tag span { display: block; min-width: 19cqi; padding: 0.42em 0.9em 0.2em; font: 400 max(0.6875rem, 3.3cqi)/1.25 var(--display); letter-spacing: 0.12em; text-align: center; text-transform: uppercase; color: #fff; background: linear-gradient(90deg, #1f3a29, #3d6b4b); }
.sub { margin-top: 2.6cqi; clip-path: inset(0 -1em); font: 400 7.34cqi/1.2 var(--display); text-transform: uppercase; white-space: nowrap; }
.line { margin-top: 1cqi; clip-path: inset(0 -1em); font-size: max(0.6875rem, 3.5cqi); letter-spacing: 0.3em; margin-right: -0.3em; text-transform: uppercase; text-align-last: justify; color: var(--quiet); }
.sub span, .line span { display: block; }

.pills { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr)); gap: 0.75rem; margin-top: clamp(1.25rem, 4svh, 2.75rem); }
.pills form { display: grid; }
.pill { position: relative; overflow: hidden; display: flex; align-items: center; justify-content: center; gap: 0.625rem; min-height: 3.75rem; padding: 0.5rem 0.875rem; border: 2px solid transparent; border-radius: 999px; font: inherit; color: var(--ink); text-align: left; text-decoration: none; cursor: pointer; background: linear-gradient(100deg, #7fae88 0%, #a9d8a9 50%, #7fae88 100%) 0 0 / 200% 100% border-box; box-shadow: 0 0.75rem 1.5rem -0.75rem rgba(31, 58, 41, 0.55); transition: background-position 0.7s var(--ease, cubic-bezier(0.22, 1, 0.36, 1)), transform 0.5s var(--spring), box-shadow 0.4s ease; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
.pill .label { display: grid; line-height: 1.2; white-space: nowrap; }
.pill small { font-size: 0.8125rem; }
.pill strong { font-size: clamp(1.125rem, 1rem + 0.35vw, 1.5rem); font-weight: 800; letter-spacing: -0.01em; }
.arrow { flex: none; width: 1.5rem; height: 1.5rem; fill: none; stroke: currentColor; stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round; overflow: visible; }
.pill:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
.pill:active { transform: scale(0.965); transition-duration: 0.7s, 0.12s, 0.12s; }
.foot { margin-top: clamp(0.875rem, 2.4svh, 1.5rem); font-size: 0.875rem; letter-spacing: 0.03em; color: var(--quiet); text-wrap: balance; }
.note { font-size: clamp(2.25rem, 13cqi, 5.5rem); font-weight: 800; line-height: 1; letter-spacing: -0.03em; text-wrap: balance; }
.lead { margin-top: 1rem; max-width: 30rem; font-size: clamp(1rem, 0.95rem + 0.3vw, 1.25rem); color: var(--quiet); text-wrap: pretty; }
.words > .pill { display: inline-flex; margin-top: 1.5rem; }

/* the laptop */
/* the laptop is as large as the free space allows, measured on that space itself (cqi, cqb), so it never pushes the page taller */
.art { grid-area: art; position: relative; z-index: 1; display: grid; place-items: center; container-type: size; min-height: 16rem; margin-bottom: max(1rem, env(safe-area-inset-bottom)); perspective: 1400px; pointer-events: none; }
.enter, .sway { display: grid; }
.enter { width: min(100cqi + 1rem, 100cqb); }
.sway { position: relative; }
.laptop, .laptop img { display: block; width: 100%; height: auto; }
.laptop { position: relative; }
.shadow { position: absolute; left: -16.7%; top: -16.7%; width: 133.4%; height: 133.4%; transform: translate3d(-1.5%, 7%, 0); }

/* the rings: three circles, each inside the one before it, cut by the corner of the window */
.rings { position: absolute; inset: 0; z-index: 0; overflow: hidden; }
.rings i { position: absolute; border-radius: 50%; }
.rings i::before { content: ""; position: absolute; inset: 0; border-radius: 50%; }
.r1 { right: calc(-14 * var(--k)); bottom: calc(-34 * var(--k)); width: calc(108 * var(--k)); aspect-ratio: 1; }
.r2 { right: calc(-16 * var(--k)); bottom: calc(-26 * var(--k)); width: calc(82 * var(--k)); aspect-ratio: 1; }
.r3 { right: calc(-14 * var(--k)); bottom: calc(-18 * var(--k)); width: calc(54 * var(--k)); aspect-ratio: 1; }
.r1::before { background: linear-gradient(150deg, #cfdccf, #a9bdab); }
.r2::before { background: linear-gradient(150deg, #8fb394, #5c8767); }
.r3::before { background: linear-gradient(150deg, #1f3a29 8%, #47714f 48%, #a9d8a9 96%); }

/* wide windows, a phone on its side included: words left, laptop right, as in the owner's picture */
@media (min-width: 35rem) and (min-aspect-ratio: 6/5) {
  :root { --k: min(1vw, 1.75vh); --w: min(100%, max(19.25rem, min(38vw, 64vh))); }
  @supports (height: 1svh) { :root { --k: min(1vw, 1.75svh); --w: min(100%, max(19.25rem, min(38vw, 64svh))); } }
  .hero { grid-template: "logo art" auto "words art" minmax(0, 1fr) / max-content minmax(0, 1fr); column-gap: clamp(0.5rem, 2vw, 3rem); padding-bottom: clamp(1.25rem, 5svh, 4rem); padding-right: max(clamp(0.75rem, 3vw, 4rem), env(safe-area-inset-right)); }
  .words { align-self: center; width: max(19.25rem, min(38vw, 64vh)); width: max(19.25rem, min(38vw, 64svh)); }
  .art { min-height: 0; margin: 0; }
  .enter { width: min(100cqi, 100cqb); }
  .r1 { right: calc(-8.5 * var(--k)); bottom: calc(-26 * var(--k)); width: calc(68 * var(--k)); }
  .r2 { right: calc(-4.5 * var(--k)); bottom: calc(-18 * var(--k)); width: calc(52 * var(--k)); }
  .r3 { right: calc(-0.5 * var(--k)); bottom: calc(-10 * var(--k)); width: calc(35 * var(--k)); }
}

@media (hover: hover) {
  .pill:hover { background-position: 100% 0; transform: translate3d(0, -3px, 0); box-shadow: 0 1.1rem 1.75rem -0.85rem rgba(31, 58, 41, 0.6); }
  .pill:hover .fall { animation: fall 1.1s cubic-bezier(0.45, 0, 0.2, 1) infinite; }
  .pill:active { transform: scale(0.965); }
}

/* the motion: everything arrives once, then the laptop and the rings keep drifting, each on its own time, so it never repeats alike */
@media (prefers-reduced-motion: no-preference) {
  .rings i { animation: grow 1.5s var(--spring) both; }
  .rings .r2 { animation-delay: 0.09s; }
  .rings .r3 { animation-delay: 0.18s; }
  .rings i::before { animation: drift 17s ease-in-out infinite alternate; will-change: transform; }
  .rings .r2::before { animation: drift-2 13s ease-in-out infinite alternate; }
  .rings .r3::before { animation: drift-3 10s ease-in-out infinite alternate; }
  .logo { animation: settle 0.9s cubic-bezier(0.22, 1, 0.36, 1) both; }
  .word span { animation: rise 1.1s var(--spring) both; }
  .word span:nth-child(1) { animation-delay: 0.08s; }
  .word span:nth-child(2) { animation-delay: 0.13s; }
  .word span:nth-child(3) { animation-delay: 0.18s; }
  .word span:nth-child(4) { animation-delay: 0.23s; }
  .word span:nth-child(5) { animation-delay: 0.28s; }
  .tag span { animation: wipe 0.8s cubic-bezier(0.22, 1, 0.36, 1) 0.42s both; }
  .sub span { animation: lift 0.9s cubic-bezier(0.22, 1, 0.36, 1) 0.36s both; }
  .line span { animation: lift 0.9s cubic-bezier(0.22, 1, 0.36, 1) 0.46s both; }
  .pills form { animation: rise 1s var(--spring) 0.52s both; }
  .pills form + form { animation-delay: 0.6s; }
  .foot, .note, .lead, .words > .pill { animation: settle 0.9s cubic-bezier(0.22, 1, 0.36, 1) 0.6s both; }
  .note { animation-delay: 0.1s; }
  .lead { animation-delay: 0.2s; }
  .enter { animation: arrive 1.6s var(--spring) 0.12s both; }
  .sway { animation: sway 11s ease-in-out infinite; transform-style: preserve-3d; will-change: transform; }
  .laptop { animation: float 7s ease-in-out infinite; will-change: transform; }
  .shadow { animation: breathe 7s ease-in-out infinite; will-change: transform, opacity; }
}
@keyframes grow { from { transform: translate3d(22%, 26%, 0) scale(0.2); opacity: 0; } 20% { opacity: 1; } }
@keyframes drift { to { transform: translate3d(-1.6%, -1.2%, 0) scale(1.035); } }
@keyframes drift-2 { to { transform: translate3d(1.4%, -1.8%, 0) scale(1.03); } }
@keyframes drift-3 { to { transform: translate3d(-1.8%, 1.2%, 0) scale(1.05) rotate(9deg); } }
@keyframes rise { from { transform: translate3d(0, 55%, 0); opacity: 0; } 30% { opacity: 1; } }
@keyframes lift { from { transform: translate3d(0, 105%, 0); } }
@keyframes wipe { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0); } }
@keyframes settle { from { transform: translate3d(0, 0.75rem, 0); opacity: 0; } }
@keyframes arrive { from { transform: translate3d(16%, 14%, 0) rotate(9deg) scale(0.8); opacity: 0; } 16% { opacity: 1; } }
@keyframes float { 0%, 100% { transform: translate3d(0, 1.1%, 0); } 50% { transform: translate3d(0, -1.5%, 0); } }
@keyframes breathe { 0%, 100% { transform: translate3d(-1.5%, 6.2%, 0) scale(0.99); opacity: 1; } 50% { transform: translate3d(-1.8%, 8.6%, 0) scale(1.035); opacity: 0.8; } }
@keyframes sway { 0%, 100% { transform: rotate(-0.7deg) rotateY(-3deg) rotateX(1deg); } 50% { transform: rotate(0.8deg) rotateY(3.5deg) rotateX(-1.2deg); } }
@keyframes fall { 0% { transform: translateY(0); opacity: 1; } 45% { transform: translateY(5px); opacity: 0; } 46% { transform: translateY(-7px); opacity: 0; } 100% { transform: translateY(0); opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .pill, .pill:active, .pill:hover { transition: none; transform: none; } .pill:hover .fall { animation: none; } }
@media (forced-colors: active) { .pill { border-color: ButtonText; } .rings, .shadow { display: none; } .tag span { border: 1px solid; } }
`;
