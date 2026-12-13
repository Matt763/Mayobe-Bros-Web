<script lang="ts">
  // The editorial calendar (spec 5.6), read-only for now: a month of published posts (on their date, as written),
  // open drafts (on their last save; a publisher sees only their own) and the exam-season markers (approximate, the
  // note in each chip's tooltip). The month is a real grid (role=grid) with one tab stop: the arrows move the day,
  // PageUp and PageDown change the month, Home and End go to the week's start and end, Enter opens the day's post (or a
  // list when the day has several). Data: the shared post list (lib/postsStore.ts) and data/exam-dates.json.
  import { onMount, tick } from 'svelte';
  import { me, posts, postRows, postsState } from '../lib/stores';
  import { monthGrid, eventsFor, monthTitle, dayName, addDays, addMonths, weekStartOf, weekEndOf, WEEKDAYS, type CalEvent } from '../lib/calendar';
  import { today } from '../lib/posts';
  import EXAMS from '../data/exam-dates.json';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import type { IconName } from '../ui/icons';
  import Loader from '../ui/Loader.svelte';
  import { reveal } from '../lib/reveal';
  import { waitFlag } from '../lib/loading';

  let { onOpenPost }: { onOpenPost: (slug: string) => void } = $props();

  const SHOW = 3; // chips shown in a day; the rest are behind "+N more"
  const now = today();
  let focusDate = $state(now);
  const year = $derived(Number(focusDate.slice(0, 4)));
  const month0 = $derived(Number(focusDate.slice(5, 7)) - 1);
  const cells = $derived(monthGrid(year, month0, 1));
  // the wait for the post list: a small logo loader beside the month's name (the grid and the exam seasons stay); the
  // posts appear when it has had its minimum time, and their chips rise in once (not on every month change)
  const waiting = $derived($postsState === 'loading' && !$postRows.length);
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(waiting));
  const held = $derived($waitShown && !waiting);
  let fresh = $state(false);
  let wasWaiting = false;
  $effect(() => {
    const busy = waiting || held;
    if (wasWaiting && !busy) {
      fresh = true;
      const t = setTimeout(() => (fresh = false), 700);
      wasWaiting = busy;
      return () => clearTimeout(t);
    }
    wasWaiting = busy;
  });
  const events = $derived(eventsFor(held ? [] : $postRows, $me, EXAMS, cells.map((c) => c.date)));
  const readOnly = $derived(new Set($postRows.filter((r) => r.readOnly).map((r) => r.slug)));
  const title = $derived(monthTitle(year, month0));
  let grid: HTMLTableElement | undefined = $state();

  const LOOK: Record<CalEvent['kind'], { icon: IconName; word: string }> = {
    published: { icon: 'circle-check', word: 'Published' },
    draft: { icon: 'file-pen', word: 'Draft' },
    exam: { icon: 'graduation-cap', word: 'Exam season' },
  };
  const openable = (e: CalEvent) => !!e.slug && e.kind !== 'exam' && !readOnly.has(e.slug);
  function postsOf(date: string): CalEvent[] {
    const seen = new Set<string>();
    return (events.get(date) ?? []).filter((e) => openable(e) && !seen.has(e.slug!) && (seen.add(e.slug!), true));
  }
  const tip = (e: CalEvent) => (e.kind === 'exam' ? `${e.title}. ${e.note ?? ''}` : readOnly.has(e.slug ?? '') ? `${e.title}. Read only.` : e.title);

  async function moveTo(date: string, focus = true) {
    focusDate = date;
    if (!focus) return;
    await tick();
    grid?.querySelector<HTMLElement>(`[data-date="${date}"]`)?.focus();
  }

  function onKey(e: KeyboardEvent, date: string) {
    let next: string | null = null;
    switch (e.key) {
      case 'ArrowLeft': next = addDays(date, -1); break;
      case 'ArrowRight': next = addDays(date, 1); break;
      case 'ArrowUp': next = addDays(date, -7); break;
      case 'ArrowDown': next = addDays(date, 7); break;
      case 'PageUp': next = addMonths(date, -1); break;
      case 'PageDown': next = addMonths(date, 1); break;
      case 'Home': next = weekStartOf(date); break;
      case 'End': next = weekEndOf(date); break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        openDay(date);
        return;
      default:
        return;
    }
    e.preventDefault();
    void moveTo(next);
  }

  // ---------- a day with several posts: the list ----------
  let dayList = $state<{ date: string; items: CalEvent[] } | null>(null);
  function openDay(date: string) {
    focusDate = date;
    const list = postsOf(date);
    const all = events.get(date) ?? [];
    if (list.length === 1) onOpenPost(list[0].slug!);
    else if (all.length) dayList = { date, items: all }; // several posts, or only seasons and read-only posts to read
  }
  /** A press on a season or on "+N more": the day takes the focus first, so the dialog gives it back to the day. */
  async function showDay(date: string, items: CalEvent[]) {
    await moveTo(date);
    dayList = { date, items };
  }
  function choose(slug: string) {
    dayList = null;
    void tick().then(() => onOpenPost(slug));
  }

  onMount(() => {
    void posts.load();
  });
</script>

<div class="cal">
  <PageHeader eyebrow="Insight" title="Calendar" subtitle="Published posts, drafts and exam seasons, day by day.">
    {#snippet actions()}
      <div class="nav" role="group" aria-label="Month">
        <Button variant="secondary" icon="chevron-left" aria-label="Previous month" title="Previous month (PageUp)" onclick={() => moveTo(addMonths(focusDate, -1), false)} />
        <Button variant="secondary" onclick={() => moveTo(now, false)}>Today</Button>
        <Button variant="secondary" icon="chevron-right" aria-label="Next month" title="Next month (PageDown)" onclick={() => moveTo(addMonths(focusDate, 1), false)} />
      </div>
    {/snippet}
  </PageHeader>

  <div class="bar">
    <div class="bar-l">
      <h2 id="cal-title" aria-live="polite">{title}</h2>
      {#if waiting || $waitShown}<Loader label="Loading posts" size="sm" inline shown={$waitShown} />{/if}
    </div>
    <p class="legend">
      <span class="chip published"><Icon name="circle-check" size={13} />Published</span>
      <span class="chip draft"><Icon name="file-pen" size={13} />Draft</span>
      <span class="chip exam"><Icon name="graduation-cap" size={13} />Exam season (approximate)</span>
    </p>
  </div>
  <p class="muted note-line" data-testid="cal-note">Exam seasons are approximate. Check the official date. Results and past-papers pages are not listed here: they are made from their data.</p>
  {#if $postsState === 'error'}
    <div class="err">
      <p class="form-error" role="alert">{$postRows.length ? 'Showing posts loaded so far.' : 'Posts could not be loaded. Exam seasons are shown.'}</p>
      <Button variant="secondary" size="sm" icon="refresh-cw" onclick={() => posts.load({ force: true })}>Try again</Button>
    </div>
  {/if}

  <div class="card wrap">
    <table bind:this={grid} class="grid" role="grid" aria-labelledby="cal-title" aria-describedby="cal-keys">
      <thead>
        <tr>{#each WEEKDAYS as d (d)}<th scope="col" role="columnheader" abbr={d}><span aria-hidden="true">{d.slice(0, 3)}</span><span class="visually-hidden">{d}</span></th>{/each}</tr>
      </thead>
      <tbody>
        {#each [0, 1, 2, 3, 4, 5] as w (w)}
          <tr>
            {#each cells.slice(w * 7, w * 7 + 7) as c (c.date)}
              {@const list = events.get(c.date) ?? []}
              <td role="gridcell" tabindex={c.date === focusDate ? 0 : -1} data-date={c.date} class:out={!c.inMonth} class:today={c.date === now}
                aria-selected={c.date === focusDate} aria-current={c.date === now ? 'date' : undefined}
                onkeydown={(e) => onKey(e, c.date)} onclick={() => (focusDate = c.date)}>
                <span class="num" aria-hidden="true">{Number(c.date.slice(8, 10))}</span>
                <span class="visually-hidden">{dayName(c.date)}{list.length ? '' : ', nothing'}</span>
                {#if list.length}
                  <ul class="evs" use:reveal={{ off: !fresh, step: 30, max: 3 }}>
                    {#each list.slice(0, SHOW) as e, i (e.kind + (e.slug ?? e.title) + i)}
                      <li>
                        {#if openable(e)}
                          <button type="button" tabindex="-1" class="chip {e.kind}" title={tip(e)} onclick={(ev) => { ev.stopPropagation(); onOpenPost(e.slug!); }}>
                            <Icon name={LOOK[e.kind].icon} size={12} /><span class="t"><span class="visually-hidden">{LOOK[e.kind].word}: </span>{e.title}</span></button>
                        {:else if e.kind === 'exam'}
                          <!-- a press shows the day with the season's note (the tooltip alone is hover-only) -->
                          <button type="button" tabindex="-1" class="chip exam" title={tip(e)} onclick={(ev) => { ev.stopPropagation(); void showDay(c.date, list); }}>
                            <Icon name="graduation-cap" size={12} /><span class="t"><span class="visually-hidden">{LOOK.exam.word}: </span>{e.title}<span class="visually-hidden">. {e.note}</span></span></button>
                        {:else}
                          <span class="chip {e.kind}" title={tip(e)}>
                            <Icon name={e.kind === 'exam' ? 'graduation-cap' : 'lock-keyhole'} size={12} /><span class="t"><span class="visually-hidden">{LOOK[e.kind].word}: </span>{e.title}{#if e.kind === 'exam'}<span class="visually-hidden">. {e.note}</span>{/if}</span></span>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                  {#if list.length > SHOW}
                    <button type="button" tabindex="-1" class="more" onclick={(ev) => { ev.stopPropagation(); void showDay(c.date, list); }}>+{list.length - SHOW} more</button>
                  {/if}
                {/if}
              </td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <p class="muted keys" id="cal-keys">Arrow keys move the day, Page Up and Page Down change the month, Enter opens the day's post.</p>
</div>

{#if dayList}
  <Dialog title={dayName(dayList.date)} onCancel={() => { const d = dayList?.date; dayList = null; if (d) void moveTo(d); }}>
    <ul class="day-list">
      {#each dayList.items as e, i (e.kind + (e.slug ?? e.title) + i)}
        <li>
          <span class="chip {e.kind}"><Icon name={LOOK[e.kind].icon} size={13} />{LOOK[e.kind].word}</span>
          {#if openable(e)}
            <button type="button" class="pick" onclick={() => choose(e.slug!)}>{e.title}</button>
          {:else}
            <span class="txt">{e.title}{#if e.kind === 'exam'}<span class="note">{e.note}</span>{:else}<span class="note">Read only.</span>{/if}</span>
          {/if}
        </li>
      {/each}
    </ul>
    {#snippet actions()}<Button variant="secondary" onclick={() => { const d = dayList?.date; dayList = null; if (d) void moveTo(d); }}>Close</Button>{/snippet}
  </Dialog>
{/if}

<style>
  .cal { max-width: 75rem; }
  .nav { display: flex; gap: 0.4rem; }
  .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.6rem 1rem; margin-bottom: 0.75rem; }
  .bar h2 { margin: 0; font-size: 1.25rem; }
  .bar-l { display: flex; align-items: center; gap: 1rem; min-height: 1.75rem; }
  .legend { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0; }
  .err { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; margin-bottom: 0.75rem; }
  .err p { margin: 0; }
  .wrap { padding: 0.5rem; overflow-x: auto; }
  .grid { width: 100%; min-width: 44rem; border-collapse: separate; border-spacing: 4px; table-layout: fixed; }
  .grid th { padding: 0.35rem 0.25rem; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--t-text-muted); text-align: left; }
  .grid td {
    height: 7.25rem; padding: 0.35rem; vertical-align: top; border-radius: 10px; background: var(--t-surface-strong);
    border: 1px solid var(--t-hairline); cursor: default; overflow: hidden;
  }
  .grid td.out { background: transparent; }
  .grid td.out .num { color: var(--t-text-muted); }
  .grid td:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 1px; }
  .grid td[aria-selected='true'] { border-color: var(--t-border); }
  .num { display: inline-grid; place-items: center; min-width: 1.6rem; height: 1.6rem; padding: 0 0.3rem; border-radius: 999px; font-size: 0.8125rem; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .today .num { color: var(--t-accent-text); background: var(--t-accent-fill); }
  .evs { list-style: none; margin: 0.25rem 0 0; padding: 0; display: grid; gap: 3px; }
  .chip {
    display: inline-flex; align-items: center; gap: 0.3rem; max-width: 100%; padding: 0.1rem 0.45rem; border-radius: 999px; font: inherit;
    font-size: 0.75rem; font-weight: 600; line-height: 1.45; white-space: nowrap; border: 1px solid transparent; text-align: left;
  }
  .evs li { min-width: 0; }
  .evs .chip { width: 100%; min-width: 0; overflow: hidden; box-sizing: border-box; }
  .chip :global(svg) { flex: none; }
  .t { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  button.chip { cursor: pointer; min-height: 1.5rem; } /* 24 px pointer targets (WCAG 2.5.8; look pass of Plan 1b Task 9) */
  button.chip:hover { text-decoration: underline; text-underline-offset: 2px; }
  .published { color: var(--t-info); background: var(--t-info-bg); }
  .draft { color: var(--t-warn); background: var(--t-warn-bg); }
  .exam { color: var(--t-text-muted); background: var(--t-surface-strong); border-color: color-mix(in srgb, var(--t-border) 45%, transparent); }
  .more { min-height: 1.5rem; margin-top: 3px; padding: 0 0.3rem; font: inherit; font-size: 0.75rem; font-weight: 700; color: var(--t-nav-active); background: none; border: 0; border-radius: 6px; cursor: pointer; }
  .more:hover { text-decoration: underline; }
  .keys { margin: 0.6rem 0 0; }
  .note-line { margin: -0.25rem 0 0.75rem; font-size: 0.875rem; }
  .day-list { list-style: none; margin: 0.5rem 0 0; padding: 0; display: grid; gap: 0.5rem; max-height: 50vh; overflow-y: auto; }
  .day-list li { display: grid; gap: 0.25rem; justify-items: start; }
  .pick { padding: 0; font: inherit; font-weight: 600; text-align: left; color: var(--t-text); background: none; border: 0; cursor: pointer; overflow-wrap: anywhere; }
  .pick:hover { text-decoration: underline; text-underline-offset: 3px; }
  .pick:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .txt { overflow-wrap: anywhere; }
  .note { display: block; font-size: 0.8125rem; color: var(--t-text-muted); }
  @media (prefers-reduced-motion: no-preference) {
    .wrap { animation: cal-rise 0.35s ease-out backwards; animation-delay: 50ms; }
  }
  @keyframes cal-rise { from { opacity: 0; transform: translateY(14px); } }
</style>
