<script lang="ts">
  // A line chart by hand in SVG (no chart library): 2 px lines, one y-axis from 0, a recessive grid, a gap day drawn as
  // a gap (never 0), estimated days drawn dashed over a hatched band and named "estimated" in the legend (dashes AND a
  // texture AND a word: never colour alone), exam seasons as labelled bands ("Approximate"), at most 4 lines (counts
  // fold into "Other", measures marked `fold: 'none'` are never added: the rest are listed in the table only), a
  // legend plus direct labels at the line ends (cut to fit inside the card, or left to the legend when they would
  // collide). With no number at all it says "No data for this range." instead of an empty frame.
  // The plot is focusable: arrow keys (and the pointer) move a crosshair. A screen reader in browse mode keeps the arrow
  // keys, so its path is the aria-label summary and the table (one press away in ChartFrame); the crosshair serves
  // sighted keyboard users, and its short sentence goes to a polite live region at once for a key, and only after the
  // pointer rests 600 ms for the mouse (createAnnouncer). Loading and error states belong to the screens.
  // Three ways to say a day is not a plain counted one, each its own style and each named in words: estimated (dashed over
  // hatching), "so far" (today, or a part of a week: dotted) and the earlier period (a faint dotted line of the first
  // line's hue, `style: 'previous'`, never added to anything). On the time axis a diamond marks a day a post was published
  // and a triangle a day the server could not give figures for (the reason is in the tooltip and the summary).
  // Draws in with opacity only; nothing moves under reduced motion.
  import { onDestroy } from 'svelte';
  import {
    niceTicks, splitPath, pathFor, runs, foldSeries, hasData, lineSummary, daySentence, createAnnouncer, endLabels, guessWidth,
    longDay, shortDay, type Series,
  } from './scale';
  import { formatNumber, formatTick } from '../lib/format';
  import type { ExamMarker } from './markers';

  type Marks = { publish: { i: number; day: string; titles: string[] }[]; outage: { i: number; day: string; reason: string; low?: boolean }[] };

  let {
    series, days, estimatedDays = [], partialDays = [], partialNote = 'Dotted: so far', marks = { publish: [], outage: [] }, unit = 'day',
    markers = [], height = 240, integer = true,
  }: {
    series: Series[];
    days: string[];
    estimatedDays?: string[];
    /** Days still counting (today, or a week that is not whole): drawn dotted, named in the legend by `partialNote`. */
    partialDays?: string[];
    partialNote?: string;
    marks?: Marks;
    /** 'week': each point is a Monday week (the crosshair says "Week of ..."). */
    unit?: 'day' | 'week';
    markers?: ExamMarker[];
    height?: number;
    /** Whole-number y ticks (counts); false for rates and averages. */
    integer?: boolean;
  } = $props();

  const id = $props.id();
  let width = $state(640);
  let active = $state<number | null>(null);
  let live = $state('');
  const announcer = createAnnouncer((t) => (live = t));
  onDestroy(() => announcer.dispose());

  const folded = $derived(foldSeries(series));
  const shown = $derived(folded.shown);
  const any = $derived(hasData(series) && days.length > 0);
  const est = $derived(new Set(estimatedDays));
  const estFlags = $derived(days.map((d) => est.has(d)));
  const part = $derived(new Set(partialDays));
  const partFlags = $derived(days.map((d) => part.has(d)));
  const noFigures = $derived(marks.outage.filter((o) => !o.low));
  const tooLow = $derived(marks.outage.filter((o) => o.low));
  const summary = $derived.by(() => {
    const parts = [lineSummary(shown, days, estimatedDays)];
    if (partialDays.length) parts.push(`${partialNote}.`);
    const more = (n: number) => (n > 5 ? '; and more' : '');
    if (marks.publish.length) parts.push(`${marks.publish.length} ${marks.publish.length === 1 ? 'day' : 'days'} with a post published: ${marks.publish.slice(0, 5).map((p) => `${longDay(p.day)}, ${p.titles.join(' and ')}`).join('; ')}${more(marks.publish.length)}.`);
    for (const [list, what] of [[noFigures, 'without figures'], [tooLow, 'counted in part']] as const) {
      if (list.length) parts.push(`${list.length} ${list.length === 1 ? 'day' : 'days'} ${what}: ${list.slice(0, 5).map((o) => `${longDay(o.day)}, ${o.reason}`).join('; ')}${more(list.length)}.`);
    }
    return parts.join(' ');
  });
  const publishAt = $derived(new Map(marks.publish.map((p) => [p.i, p])));
  const outageAt = $derived(new Map(marks.outage.map((o) => [o.i, o])));

  const LABEL_PX = 12;
  const GAP = 15;
  /** Label widths measured with the chart's own font (canvas measureText); the estimate is used until it is known and
   * where there is no canvas (server rendering in the tests). */
  let root = $state<HTMLElement | null>(null);
  let font = $state<string | null>(null);
  $effect(() => {
    if (root) font = getComputedStyle(root).fontFamily || null;
  });
  const ctx = $derived.by(() => {
    if (!font || typeof document === 'undefined') return null;
    const c = document.createElement('canvas').getContext('2d');
    if (c) c.font = `${LABEL_PX}px ${font}`;
    return c;
  });
  const measure = (t: string) => (ctx ? Math.ceil(ctx.measureText(t).width) + 1 : guessWidth(t, LABEL_PX));
  const markerRows = $derived(markers.length > 1 ? 2 : 1);
  const PAD = $derived({ top: markers.length ? 10 + markerRows * 13 : 12, bottom: 26, left: 48 });
  /** The right margin: room for the longest line-end name (at most 30% of the card), or just a little air. */
  const padRight = $derived(
    shown.length > 1 ? Math.min(Math.max(...shown.map((s) => measure(s.name))) + 14, Math.max(60, width * 0.3)) : 16,
  );
  const plotW = $derived(Math.max(40, width - PAD.left - padRight));
  const plotH = $derived(Math.max(40, height - PAD.top - PAD.bottom));

  const maxVal = $derived(Math.max(0, ...shown.flatMap((s) => s.points.filter((v): v is number => v !== null && Number.isFinite(v)))));
  const ticks = $derived(niceTicks(0, maxVal, 4, { integer }));
  const yMax = $derived(ticks[ticks.length - 1] || 1);

  const step = $derived(days.length > 1 ? plotW / (days.length - 1) : plotW);
  const x = (i: number) => PAD.left + (days.length > 1 ? i * step : plotW / 2);
  const y = (v: number) => PAD.top + plotH * (1 - v / yMax);

  // the earlier period wears the hue of the first line (the same measure, an earlier time)
  const colour = (s: Series, i: number) => (s.other ? 'var(--t-text-muted)' : s.style === 'previous' ? 'var(--t-series1)' : `var(--t-series${i + 1})`);
  const paths = $derived(shown.map((s) => (s.style === 'previous' ? null : splitPath(s.points, estFlags, x, y, partFlags))));
  const prevPaths = $derived(shown.map((s) => (s.style === 'previous' ? pathFor(s.points, x, y) : '')));

  const half = $derived(days.length > 1 ? step / 2 : plotW / 2);
  const bandX = (from: number, to: number) => {
    const a = Math.max(PAD.left, x(from) - half);
    const b = Math.min(PAD.left + plotW, x(to) + half);
    return { x: a, w: Math.max(1, b - a) };
  };
  const estBands = $derived(runs(days, est).map((r) => bandX(r.from, r.to)));
  /** Exam bands; a label that would run into the one before it goes on the second row. */
  const markerBands = $derived.by(() => {
    const out: (ExamMarker & { x: number; w: number; row: number })[] = [];
    const ends = [-Infinity, -Infinity];
    for (const m of markers) {
      const a = days.findIndex((d) => d >= m.from);
      let b = -1;
      for (let i = days.length - 1; i >= 0; i--) if (days[i] <= m.to) { b = i; break; }
      if (a < 0 || b < a) continue;
      const band = bandX(a, b);
      const row = band.x >= ends[0] || markerRows === 1 ? 0 : 1;
      ends[row] = band.x + guessWidth(m.name, 11) + 8;
      out.push({ ...m, ...band, row });
    }
    return out;
  });

  const crossesYear = $derived(days.length > 1 && days[0].slice(0, 4) !== days[days.length - 1].slice(0, 4));
  const xLabels = $derived.by(() => {
    const n = days.length;
    if (n === 0) return [];
    const want = Math.max(2, Math.min(7, Math.floor(plotW / 90)));
    const idx: number[] = [];
    if (n <= want) days.forEach((_, i) => idx.push(i));
    else for (let k = 0; k < want; k++) idx.push(Math.round((k * (n - 1)) / (want - 1)));
    // across New Year the first label and the first label of each new year carry the year
    return [...new Set(idx)].map((i, k, all) => ({
      i,
      text: shortDay(days[i]) + (crossesYear && (k === 0 || days[all[k - 1]].slice(0, 4) !== days[i].slice(0, 4)) ? ` ${days[i].slice(0, 4)}` : ''),
    })).map((l) => {
      // a label at either end that would run past the card is anchored to its edge instead of centred
      const w = measure(l.text);
      const at = x(l.i);
      return { ...l, anchor: at - w / 2 < 2 ? 'start' : at + w / 2 > width - 2 ? 'end' : 'middle' };
    });
  });

  /** Direct labels at the last day with data: inside the plot's height (never on the x labels), cut to the margin. */
  const ends = $derived.by(() => {
    if (shown.length < 2) return [];
    const items = shown
      .map((s, i) => {
        let last = -1;
        s.points.forEach((v, j) => { if (v !== null && Number.isFinite(v) && j < days.length) last = j; });
        return last < 0 ? null : { i, name: s.name, y: y(s.points[last] as number) };
      })
      .filter((v): v is { i: number; name: string; y: number } => v !== null);
    return endLabels(items, { top: PAD.top + 6, bottom: PAD.top + plotH - 6, gap: GAP, maxWidth: padRight - 10, width: measure });
  });

  const sentence = (i: number) => {
    let t = daySentence(shown, days, i, est.has(days[i]));
    if (part.has(days[i])) t += unit === 'week' ? ', not a whole week yet' : ', today so far';
    const p = publishAt.get(i);
    if (p) t += `, published: ${p.titles.join(' and ')}`;
    const o = outageAt.get(i);
    if (o) t += `, ${o.reason}`;
    return unit === 'week' ? `Week of ${t}` : t;
  };
  function setActive(i: number | null, how: 'key' | 'pointer' | 'leave') {
    active = i;
    if (i === null || how === 'leave') announcer.leave();
    else if (how === 'key') announcer.key(sentence(i));
    else announcer.pointer(sentence(i));
  }

  function onKey(e: KeyboardEvent) {
    if (!any) return;
    const last = days.length - 1;
    const cur = active ?? -1;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(last, cur + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = cur < 0 ? last : Math.max(0, cur - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    else if (e.key === 'Escape' && active !== null) {
      setActive(null, 'leave');
      e.preventDefault();
      return;
    } else return;
    e.preventDefault();
    setActive(next, 'key');
  }

  function onMove(e: PointerEvent) {
    if (!any) return;
    const box = (e.currentTarget as Element).getBoundingClientRect();
    const px = ((e.clientX - box.left) / Math.max(1, box.width)) * width;
    const i = Math.max(0, Math.min(days.length - 1, days.length > 1 ? Math.round((px - PAD.left) / step) : 0));
    if (i !== active) setActive(i, 'pointer');
  }

  const tipLeft = $derived(active === null ? 0 : x(active));
  const tipFlip = $derived(active !== null && x(active) > width / 2);
</script>

<div class="line-chart" bind:clientWidth={width} bind:this={root}>
  {#if !any}
    <p class="empty">No data for this range.</p>
  {:else}
    <!-- the plot is an image with a crosshair the keys move (the brief: role="img", focusable, arrow keys) -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="plot"
      role="img"
      aria-label={summary}
      tabindex="0"
      onkeydown={onKey}
      onpointermove={onMove}
      onpointerleave={() => setActive(null, 'leave')}
      onblur={() => setActive(null, 'leave')}
    >
      <svg class="svg" {width} {height} viewBox="0 0 {width} {height}" aria-hidden="true" focusable="false">
        <defs>
          <pattern id="{id}-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" class="hatch" />
          </pattern>
        </defs>

        {#each markerBands as m (m.name + m.from)}
          <g class="marker">
            <title>{m.name}. {m.note}</title>
            <rect x={m.x} y={PAD.top} width={m.w} height={plotH} class="marker-band" />
            <line x1={m.x} x2={m.x} y1={PAD.top - 4 - m.row * 13} y2={PAD.top + plotH} class="marker-edge" />
            <text x={m.x + 3} y={PAD.top - 6 - m.row * 13} class="marker-label">{m.name}</text>
          </g>
        {/each}

        {#each estBands as b (b.x)}
          <rect x={b.x} y={PAD.top} width={b.w} height={plotH} fill="url(#{id}-hatch)" class="est-band" />
        {/each}

        {#each ticks as t (t)}
          <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} class={t === 0 ? 'axis' : 'grid'} />
          <text x={PAD.left - 6} y={y(t)} class="tick tick-y">{formatTick(t)}</text>
        {/each}

        {#each xLabels as l (l.i)}
          <text x={x(l.i)} y={PAD.top + plotH + 17} class="tick tick-x" text-anchor={l.anchor}>{l.text}</text>
        {/each}

        {#each shown as s, si (s.name)}
          {#if paths[si]}
            <g stroke={colour(s, si)} fill={colour(s, si)}>
              <path d={paths[si]!.solid} class="line" />
              <path d={paths[si]!.dashed} class="line dashed" />
              <path d={paths[si]!.dotted} class="line dotted" />
              {#each paths[si]!.dots as d (d.i)}
                <circle cx={d.x} cy={d.y} r="3" class:est-dot={d.est || part.has(days[d.i])} />
              {/each}
            </g>
          {:else}
            <g stroke={colour(s, si)}><path d={prevPaths[si]} class="line prev" /></g>
          {/if}
        {/each}

        {#each marks.publish as p (p.i)}
          <g class="mark-publish">
            <title>Published {longDay(p.day)}: {p.titles.join('; ')}</title>
            <path d="M{x(p.i)},{PAD.top + plotH - 11}l5,5l-5,5l-5,-5z" />
          </g>
        {/each}
        {#each marks.outage as o (o.i)}
          {@const lift = publishAt.has(o.i) ? 22 : 11}
          <g class="mark-outage">
            <title>No figures for {longDay(o.day)}: {o.reason}</title>
            <path d="M{x(o.i)},{PAD.top + plotH - lift}l5,9l-10,0z" />
          </g>
        {/each}

        {#each ends as e (e.i)}
          <text x={PAD.left + plotW + 8} y={e.y} class="end-label">{#if e.text !== e.full}<title>{e.full}</title>{/if}{e.text}</text>
        {/each}

        {#if active !== null}
          <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={PAD.top + plotH} class="crosshair" />
          {#each shown as s, si (s.name)}
            {@const v = s.points[active]}
            {#if v !== null && v !== undefined}
              <circle cx={x(active)} cy={y(v)} r="4.5" fill={colour(s, si)} class="ring" />
            {/if}
          {/each}
        {/if}
      </svg>

      {#if active !== null}
        <div class="tip" class:flip={tipFlip} style:left="{tipLeft}px" aria-hidden="true">
          <strong>{unit === 'week' ? `Week of ${longDay(days[active])}` : longDay(days[active])}</strong>
          {#if est.has(days[active])}<span class="tip-est">Estimated</span>{/if}
          {#if part.has(days[active])}<span class="tip-est">{unit === 'week' ? 'Not a whole week yet' : 'Today so far'}</span>{/if}
          {#if publishAt.get(active)}<span class="tip-mark">Published: {publishAt.get(active)!.titles.join('; ')}</span>{/if}
          {#if outageAt.get(active)}<span class="tip-mark">{outageAt.get(active)!.low ? 'Counted in part' : 'No figures'}: {outageAt.get(active)!.reason}</span>{/if}
          {#each shown as s, si (s.name)}
            {@const v = s.points[active]}
            <span class="tip-row">
              <span class="sw" style:background={colour(s, si)}></span>
              {s.name}: <b>{v === null || v === undefined ? 'no data' : (est.has(days[active]) ? 'about ' : '') + formatNumber(v)}</b>
            </span>
          {/each}
          {#each markers.filter((m) => days[active!] >= m.from && days[active!] <= m.to) as m (m.name + m.from)}
            <span class="tip-mark">{m.name} (approximate)</span>
          {/each}
        </div>
      {/if}
    </div>

    <ul class="legend">
      {#if shown.length > 1 && ends.length < shown.length}
        {#each shown as s, si (s.name)}
          <li><svg width="22" height="10" aria-hidden="true"><line x1="1" x2="21" y1="5" y2="5" stroke={colour(s, si)} class="key-line" class:key-prev={s.style === 'previous'} /></svg>{s.name}</li>
        {/each}
      {/if}
      {#if estimatedDays.length}
        <li>
          <svg width="22" height="12" aria-hidden="true">
            <rect x="0" y="0" width="22" height="12" fill="url(#{id}-hatch)" class="est-band" />
            <line x1="1" x2="21" y1="6" y2="6" stroke="var(--t-text-muted)" class="key-line dashed" />
          </svg>
          Dashed over hatching: estimated
        </li>
      {/if}
      {#if partialDays.length}
        <li><svg width="22" height="10" aria-hidden="true"><line x1="1" x2="21" y1="5" y2="5" stroke="var(--t-text-muted)" class="key-line key-dotted" /></svg>{partialNote}</li>
      {/if}
      {#if marks.publish.length}
        <li><svg width="12" height="12" aria-hidden="true"><path d="M6,0l5,6l-5,6l-5,-6z" class="mark-key" /></svg>Day a post was published</li>
      {/if}
      {#if noFigures.length}
        <li><svg width="12" height="12" aria-hidden="true"><path d="M6,1l5,10l-10,0z" class="mark-key out" /></svg>Day without figures: {[...new Set(noFigures.map((o) => o.reason))].join(', ')}</li>
      {/if}
      {#if tooLow.length}
        <li><svg width="12" height="12" aria-hidden="true"><path d="M6,1l5,10l-10,0z" class="mark-key out" /></svg>Day counted in part: the counter was off for some hours</li>
      {/if}
      {#if markerBands.length}
        <li><span class="key-band" aria-hidden="true"></span>Exam seasons: approximate. Check the official date.</li>
      {/if}
    </ul>
    {#if folded.hidden.length}
      <p class="hidden-note">In the table only (not added together): {folded.hidden.map((s) => s.name).join(', ')}.</p>
    {/if}
  {/if}
  <p class="visually-hidden" aria-live="polite">{live}</p>
</div>

<style>
  .line-chart { position: relative; min-width: 0; }
  .empty { margin: 0; padding: 1.5rem 0; color: var(--t-text-muted); font-size: 0.875rem; }
  .plot { position: relative; border-radius: var(--radius-sm); outline: none; }
  .plot:focus-visible { box-shadow: 0 0 0 2px var(--t-focus); }
  .svg { display: block; overflow: hidden; animation: mbc-in 0.32s ease-out both; }
  .grid { stroke: var(--t-grid); stroke-width: 1; }
  .axis { stroke: var(--t-axis); stroke-width: 1; }
  .tick { fill: var(--t-text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
  .tick-y { text-anchor: end; dominant-baseline: middle; }
  .line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
  .dashed { stroke-dasharray: 5 4; stroke-linecap: butt; }
  .dotted { stroke-dasharray: 1 5; }
  .prev { fill: none; stroke-width: 2; stroke-dasharray: 1 5; stroke-linecap: round; }
  .mark-publish path { fill: var(--t-text); stroke: var(--t-surface-strong); stroke-width: 1.5; }
  .mark-outage path { fill: var(--t-surface-strong); stroke: var(--t-text); stroke-width: 2; stroke-linejoin: round; }
  .mark-key { fill: var(--t-text); stroke: none; }
  .mark-key.out { fill: var(--t-surface-strong); stroke: var(--t-text); stroke-width: 2; }
  .key-prev { stroke-dasharray: 1 5; stroke-linecap: round; }
  .key-dotted { stroke-dasharray: 1 5; stroke-linecap: round; }
  circle { stroke: none; }
  .est-dot { fill: var(--t-surface-strong); stroke: inherit; stroke-width: 2; stroke-dasharray: 2 2; }
  .ring { stroke: var(--t-surface-strong); stroke-width: 2; }
  .hatch { stroke: var(--t-text-muted); stroke-width: 1; stroke-opacity: 0.5; }
  .est-band { stroke: none; }
  .marker-band { fill: color-mix(in srgb, var(--t-text) 6%, transparent); }
  .marker-edge { stroke: var(--t-axis); stroke-width: 1; stroke-dasharray: 2 3; }
  .marker-label { fill: var(--t-text-muted); font-size: 11px; }
  .end-label { fill: var(--t-text); font-size: 12px; dominant-baseline: middle; }
  .crosshair { stroke: var(--t-axis); stroke-width: 1; }
  .tip {
    position: absolute; top: 0.25rem; transform: translateX(0.75rem); z-index: 2; display: grid; gap: 0.15rem;
    min-width: 9rem; max-width: 16rem; padding: 0.5rem 0.65rem; border-radius: var(--radius-sm); pointer-events: none;
    background: var(--t-surface-strong); color: var(--t-text); border: 1px solid var(--t-border); font-size: 0.8125rem;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  }
  .tip.flip { transform: translateX(calc(-100% - 0.75rem)); }
  .tip b { font-variant-numeric: tabular-nums; }
  .tip-est, .tip-mark { color: var(--t-text-muted); }
  .tip-row { display: flex; align-items: center; gap: 0.35rem; }
  .sw { width: 0.6rem; height: 0.6rem; border-radius: 2px; flex: none; }
  .legend { display: flex; flex-wrap: wrap; gap: 0.35rem 1rem; margin: 0.6rem 0 0; padding: 0; list-style: none; font-size: 0.8125rem; color: var(--t-text); }
  .legend li { display: inline-flex; align-items: center; gap: 0.4rem; }
  .key-line { stroke-width: 2; }
  .key-band { width: 22px; height: 12px; border-radius: 2px; background: color-mix(in srgb, var(--t-text) 10%, transparent); border-left: 1px dashed var(--t-axis); }
  .hidden-note { margin: 0.4rem 0 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  @keyframes mbc-in { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .svg { animation: none; } }
</style>
