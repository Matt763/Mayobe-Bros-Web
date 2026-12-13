<script lang="ts">
  // A line chart by hand in SVG (no chart library): 2 px lines, one y-axis from 0, a recessive grid, a gap day drawn as
  // a gap (never 0), estimated days drawn dashed over a hatched band and named "estimated" in the legend (dashes AND a
  // texture AND a word: never colour alone), exam seasons as labelled bands ("Approximate"), at most 4 series (more
  // fold into "Other"), a legend plus direct labels at the line ends. The plot is focusable: arrow keys (and the
  // pointer) move a crosshair whose tooltip is also read out in a polite live region; its aria-label sums the chart
  // up and the table is one press away in ChartFrame. Draws in with opacity only, nothing moves under reduced motion.
  import { niceTicks, splitPath, runs, foldSeries, lineSummary, formatNumber, longDay, shortDay, type Series } from './scale';
  import type { ExamMarker } from './markers';

  let { series, days, estimatedDays = [], markers = [], height = 240 }: {
    series: Series[];
    days: string[];
    estimatedDays?: string[];
    markers?: ExamMarker[];
    height?: number;
  } = $props();

  const id = $props.id();
  let width = $state(640);
  let active = $state<number | null>(null);
  let live = $state('');

  const shown = $derived(foldSeries(series));
  const est = $derived(new Set(estimatedDays));
  const estFlags = $derived(days.map((d) => est.has(d)));
  const summary = $derived(lineSummary(shown, days, estimatedDays));

  const PAD = { top: 22, bottom: 26, left: 48 };
  const padRight = $derived(shown.length > 1 ? 104 : 16);
  const plotW = $derived(Math.max(40, width - PAD.left - padRight));
  const plotH = $derived(Math.max(40, height - PAD.top - PAD.bottom));

  const maxVal = $derived(Math.max(0, ...shown.flatMap((s) => s.points.filter((v): v is number => v !== null && Number.isFinite(v)))));
  const ticks = $derived(niceTicks(0, maxVal, 4));
  const yMax = $derived(ticks[ticks.length - 1] || 1);

  const step = $derived(days.length > 1 ? plotW / (days.length - 1) : plotW);
  const x = (i: number) => PAD.left + (days.length > 1 ? i * step : plotW / 2);
  const y = (v: number) => PAD.top + plotH * (1 - v / yMax);

  const colour = (s: Series, i: number) => (s.other ? 'var(--t-text-muted)' : `var(--t-series${i + 1})`);
  const paths = $derived(shown.map((s) => splitPath(s.points, estFlags, x, y)));

  const half = $derived(days.length > 1 ? step / 2 : plotW / 2);
  const bandX = (from: number, to: number) => {
    const a = Math.max(PAD.left, x(from) - half);
    const b = Math.min(PAD.left + plotW, x(to) + half);
    return { x: a, w: Math.max(1, b - a) };
  };
  const estBands = $derived(runs(days, est).map((r) => bandX(r.from, r.to)));
  const markerBands = $derived(
    markers
      .map((m) => {
        const a = days.findIndex((d) => d >= m.from);
        let b = -1;
        for (let i = days.length - 1; i >= 0; i--) if (days[i] <= m.to) { b = i; break; }
        return a < 0 || b < a ? null : { ...m, ...bandX(a, b) };
      })
      .filter((m): m is ExamMarker & { x: number; w: number } => m !== null),
  );

  const xLabels = $derived.by(() => {
    const n = days.length;
    if (n === 0) return [];
    const want = Math.max(2, Math.min(7, Math.floor(plotW / 90)));
    if (n <= want) return days.map((_, i) => i);
    const out: number[] = [];
    for (let k = 0; k < want; k++) out.push(Math.round((k * (n - 1)) / (want - 1)));
    return [...new Set(out)];
  });

  /** Direct labels at the last day with data, pushed apart so they never overlap (at most 4). */
  const ends = $derived.by(() => {
    if (shown.length < 2) return [];
    const items = shown
      .map((s, i) => {
        let last = -1;
        s.points.forEach((v, j) => { if (v !== null && Number.isFinite(v) && j < days.length) last = j; });
        return last < 0 ? null : { i, name: s.name, ty: y(s.points[last] as number) };
      })
      .filter((v): v is { i: number; name: string; ty: number } => v !== null)
      .sort((a, b) => a.ty - b.ty);
    for (let k = 1; k < items.length; k++) if (items[k].ty - items[k - 1].ty < 14) items[k].ty = items[k - 1].ty + 14;
    return items;
  });

  function describe(i: number): string {
    const d = days[i];
    const parts = [longDay(d) + (est.has(d) ? ', estimated' : '')];
    for (const s of shown) {
      const v = s.points[i];
      parts.push(`${s.name}: ${v === null || v === undefined ? 'no data' : (est.has(d) ? 'about ' : '') + formatNumber(v)}`);
    }
    for (const m of markers) if (d >= m.from && d <= m.to) parts.push(`${m.name} (approximate)`);
    return parts.join('. ') + '.';
  }

  function setActive(i: number | null) {
    active = i;
    live = i === null ? '' : describe(i);
  }

  function onKey(e: KeyboardEvent) {
    if (days.length === 0) return;
    const last = days.length - 1;
    const cur = active ?? -1;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(last, cur + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = cur < 0 ? last : Math.max(0, cur - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    else if (e.key === 'Escape' && active !== null) {
      setActive(null);
      e.preventDefault();
      return;
    } else return;
    e.preventDefault();
    setActive(next);
  }

  function onMove(e: PointerEvent) {
    if (days.length === 0) return;
    const box = (e.currentTarget as Element).getBoundingClientRect();
    const px = ((e.clientX - box.left) / Math.max(1, box.width)) * width;
    const i = days.length > 1 ? Math.round((px - PAD.left) / step) : 0;
    setActive(Math.max(0, Math.min(days.length - 1, i)));
  }

  const tipLeft = $derived(active === null ? 0 : x(active));
  const tipFlip = $derived(active !== null && x(active) > width / 2);
</script>

<div class="line-chart" bind:clientWidth={width}>
  <!-- the plot is an image with a crosshair the keys move (the brief: role="img", focusable, arrow keys) -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="plot"
    role="img"
    aria-label={summary}
    tabindex="0"
    onkeydown={onKey}
    onpointermove={onMove}
    onpointerleave={() => setActive(null)}
    onblur={() => setActive(null)}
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
          <line x1={m.x} x2={m.x} y1={PAD.top - 4} y2={PAD.top + plotH} class="marker-edge" />
          <text x={m.x + 3} y={PAD.top - 8} class="marker-label">{m.name}</text>
        </g>
      {/each}

      {#each estBands as b (b.x)}
        <rect x={b.x} y={PAD.top} width={b.w} height={plotH} fill="url(#{id}-hatch)" class="est-band" />
      {/each}

      {#each ticks as t (t)}
        <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} class={t === 0 ? 'axis' : 'grid'} />
        <text x={PAD.left - 6} y={y(t)} class="tick tick-y">{formatNumber(t)}</text>
      {/each}

      {#each xLabels as i (i)}
        <text x={x(i)} y={PAD.top + plotH + 17} class="tick tick-x">{shortDay(days[i])}</text>
      {/each}

      {#each shown as s, si (s.name)}
        <g stroke={colour(s, si)} fill={colour(s, si)}>
          <path d={paths[si].solid} class="line" />
          <path d={paths[si].dashed} class="line dashed" />
          {#each paths[si].dots as d (d.i)}
            <circle cx={d.x} cy={d.y} r="3" class:est-dot={d.est} />
          {/each}
        </g>
      {/each}

      {#each ends as e (e.i)}
        <text x={PAD.left + plotW + 8} y={e.ty} class="end-label">{e.name}</text>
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
        <strong>{longDay(days[active])}</strong>
        {#if est.has(days[active])}<span class="tip-est">Estimated</span>{/if}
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
    {#if shown.length > 1}
      {#each shown as s, si (s.name)}
        <li><svg width="22" height="10" aria-hidden="true"><line x1="1" x2="21" y1="5" y2="5" stroke={colour(s, si)} class="key-line" /></svg>{s.name}</li>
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
    {#if markerBands.length}
      <li><span class="key-band" aria-hidden="true"></span>Exam seasons: approximate. Check the official date.</li>
    {/if}
  </ul>
  <p class="visually-hidden" aria-live="polite">{live}</p>
</div>

<style>
  .line-chart { position: relative; min-width: 0; }
  .plot { position: relative; border-radius: 8px; outline: none; }
  .plot:focus-visible { box-shadow: 0 0 0 2px var(--t-focus); }
  .svg { display: block; overflow: visible; animation: mbc-in 0.32s ease-out both; }
  .grid { stroke: var(--t-grid); stroke-width: 1; }
  .axis { stroke: var(--t-axis); stroke-width: 1; }
  .tick { fill: var(--t-text-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
  .tick-y { text-anchor: end; dominant-baseline: middle; }
  .tick-x { text-anchor: middle; }
  .line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
  .dashed { stroke-dasharray: 5 4; stroke-linecap: butt; }
  circle { stroke: none; }
  .est-dot { fill: var(--t-surface-strong); stroke: inherit; stroke-width: 2; stroke-dasharray: 2 2; }
  .ring { stroke: var(--t-surface-strong); stroke-width: 2; }
  .hatch { stroke: var(--t-text-muted); stroke-width: 1; stroke-opacity: 0.35; }
  .est-band { stroke: none; }
  .marker-band { fill: color-mix(in srgb, var(--t-text) 6%, transparent); }
  .marker-edge { stroke: var(--t-axis); stroke-width: 1; stroke-dasharray: 2 3; }
  .marker-label { fill: var(--t-text-muted); font-size: 11px; }
  .end-label { fill: var(--t-text); font-size: 12px; dominant-baseline: middle; }
  .crosshair { stroke: var(--t-axis); stroke-width: 1; }
  .tip {
    position: absolute; top: 0.25rem; transform: translateX(0.75rem); z-index: 2; display: grid; gap: 0.15rem;
    min-width: 9rem; max-width: 16rem; padding: 0.5rem 0.65rem; border-radius: 8px; pointer-events: none;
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
  @keyframes mbc-in { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .svg { animation: none; } }
</style>
