<script lang="ts">
  // The first screen after sign-in (spec 5.3), in the old dashboard's layout, with data only from what exists: the
  // shared post list (lib/postsStore.ts), the activity log for the owner, and the status route ONCE on opening for this
  // person's last publish (lib/lastPublish.ts; never on a timer). Needs you shows only when something waits (now: the
  // last publish failed). Every number names its source in its tooltip. A publisher sees published posts and only
  // their own drafts and work; the activity log stays the owner's.
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { cms, safe } from '../lib/cms';
  import type { PostWant } from '../lib/postsLoader';
  import { me, posts, postRows, postsState, connection, type Page } from '../lib/stores';
  import { asStatus, type Stage } from '../lib/publish';
  import { readLastPublish, readLastLive, clearLastPublish, failedAlert, publishAlert, type LastPublish } from '../lib/lastPublish';
  import { EYEBROW, firstName, stats, recentPosts, ownActivity } from '../lib/dashboard';
  import { monthGrid, eventsFor, monthTitle, dayName, WEEKDAYS, type CalEvent } from '../lib/calendar';
  import { today, statusChip, STATUS_TEXT, type PostRow } from '../lib/posts';
  import { asAudit, actionLabel, when, type AuditItem } from '../lib/team';
  import { quality, hydrateQuality } from '../lib/qualityRun';
  import { liveTotals } from '../lib/quality';
  import EXAMS from '../data/exam-dates.json';
  import { createAnswerGuard } from '../lib/freshAnswer';
  import { createDashboardStats, dashboardCards, type StatsSet } from '../lib/dashboardStats';
  import PageHeader from '../ui/PageHeader.svelte';
  import StatCard from '../ui/StatCard.svelte';
  import Button from '../ui/Button.svelte';
  import Chip from '../ui/Chip.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import { reveal } from '../lib/reveal';
  import { waitFlag } from '../lib/loading';
  import { commentCounts } from '../lib/commentStore';
  import { waiting as commentsWaiting, waitingLine } from '../lib/comments';

  let { onGo, onNewPost, onOpenPost }: { onGo: (p: Page) => void; onNewPost: () => void; onOpenPost: (want: PostWant) => void } = $props();

  const role = $derived($me?.role ?? '');
  const isOwner = $derived(role === 'owner');
  const first = $derived(firstName($me));
  const counts = $derived(stats($postRows, $me));
  const recent = $derived(recentPosts($postRows, $me));
  const mine = $derived(ownActivity($postRows, $me));
  const loaded = $derived($postsState === 'ready' || ($postsState === 'error' && $postRows.length > 0));
  // the wait for the post list: the logo loader in Recent posts (kept its minimum time, then the rows rise in); a
  // list that was loaded already is shown at once, without the rise
  const waiting = $derived($postsState === 'loading' && !loaded);
  const wait = waitFlag();
  const waitShown = wait.shown;
  let waited = $state(false);
  $effect.pre(() => wait.set(waiting));
  // the rows rise only after a loader was really shown (a load under SHOW_AFTER_MS shows the list at once, still)
  $effect.pre(() => {
    if ($waitShown) waited = true;
  });
  const shown = $derived(loaded && !$waitShown);

  // ---------- the last publish (status route once) ----------
  let last = $state<LastPublish | null>(null);
  let stage = $state<Stage | 'checking' | 'unknown' | null>(null);
  let lastLive = $state<{ title: string; at: number } | null>(null);

  const statusGuard = createAnswerGuard(() => get(me)?.id);
  async function checkLastPublish() {
    const id = get(me)?.id;
    if (id == null) return;
    const stillMine = statusGuard.begin();
    last = readLastPublish(id);
    lastLive = readLastLive(id);
    if (!last) return;
    stage = 'checking';
    const params: Record<string, string> = { oid: last.oid };
    if (last.slug) params.slug = last.slug;
    const r = await safe(() => cms.call('status', params));
    if (!stillMine()) return;
    const s = r.ok ? asStatus(r.data) : null;
    if (!s) {
      stage = 'unknown';
      return;
    }
    stage = s.stage;
    if (s.stage === 'live') {
      clearLastPublish(id);
      publishAlert.set(null);
      lastLive = readLastLive(id);
      last = null;
    } else {
      publishAlert.set(failedAlert(s, last));
    }
  }

  const STAGE_WORD: Record<string, string> = {
    checking: 'Checking', unknown: 'Not known', queued: 'Building', building: 'Building', deploying: 'Putting it live', live: 'Live', failed: 'Failed',
  };
  const lastValue = $derived(last && stage ? STAGE_WORD[stage] : lastLive ? 'Live' : 'None yet');
  const lastLabel = $derived(last ? `Last publish, ${when(last.at)}` : lastLive ? `Last publish, ${when(lastLive.at)}` : 'Last publish');
  const lastSource = 'Publishes made from this computer; the build state is read from GitHub when this page opens.';

  // ---------- site figures (B7): the counter's own numbers, only for a source that exists ----------
  let siteSet = $state<StatsSet>({ quality: null, today: null, week: null, posts: null });
  const siteStats = createDashboardStats({
    call: (route, args) => safe(() => cms.call(route as 'stats.overview', args as never)) as never,
    user: () => get(me)?.id,
  });
  const loadSite = () => siteStats.load(get(me)?.role, (s) => (siteSet = s));
  const site = $derived(dashboardCards(role, siteSet));
  const siteRetry = $derived(site.qualityFailed || site.cards.some((c) => c.retry));

  // ---------- recent activity (owner: the activity log) ----------
  let audit = $state<AuditItem[]>([]);
  let auditError = $state(false);
  async function loadAudit() {
    const r = await safe(() => cms.call('audit', { limit: '6' }));
    const a = r.ok ? asAudit(r.data) : null;
    auditError = !a;
    audit = a ? a.items.slice(0, 6) : [];
  }

  // ---------- this month ----------
  const now = today();
  const year = Number(now.slice(0, 4));
  const month0 = Number(now.slice(5, 7)) - 1;
  const cells = monthGrid(year, month0, 1);
  const events = $derived(eventsFor($postRows, $me, EXAMS, cells.map((c) => c.date)));
  const kinds = (list: CalEvent[] | undefined) => new Set((list ?? []).map((e) => e.kind));
  function daySummary(list: CalEvent[] | undefined): string {
    if (!list?.length) return '';
    const n = (k: CalEvent['kind']) => list.filter((e) => e.kind === k).length;
    const parts: string[] = [];
    if (n('published')) parts.push(n('published') === 1 ? '1 published post' : `${n('published')} published posts`);
    if (n('draft')) parts.push(n('draft') === 1 ? '1 draft' : `${n('draft')} drafts`);
    for (const e of list) if (e.kind === 'exam') parts.push(`${e.title} (approximate)`);
    return parts.join(', ');
  }

  // the quality card and quick action: only once a report has run to the end in this session
  const qDone = $derived($quality.status === 'done' && $quality.at !== null);
  const qTotals = $derived(liveTotals($quality.rows));
  const qSource = $derived(
    qDone ? `Quality report, ${when($quality.at)}: warnings on published posts${qTotals.failed ? `; ${qTotals.failed} not loaded` : ''}` : '',
  );

  const rowDay = (r: PostRow) => r.date ?? (typeof r.updatedAt === 'number' ? today(new Date(r.updatedAt)) : '');

  onMount(() => {
    void posts.load();
    hydrateQuality();
    void checkLastPublish();
    void loadSite();
    if (get(me)?.role === 'owner') void loadAudit();
  });
</script>

<div class="dash">
  <PageHeader eyebrow={EYEBROW[role] ?? 'DASHBOARD'} title={first ? `Welcome back, ${first}` : 'Welcome back'} subtitle="What needs you, and what changed on the site.">
    {#snippet actions()}
      {#if $connection === 'live'}<span class="live" title="Last request reached the CMS server"><span class="dot" aria-hidden="true"></span>Live</span>{/if}
    {/snippet}
  </PageHeader>

  {#if $commentCounts.state === 'ok' && commentsWaiting($commentCounts) > 0 && (role === 'owner' || role === 'admin')}
    <section class="card needs" aria-labelledby="needs-comments-title" data-testid="needs-comments">
      <h2 id="needs-comments-title"><Icon name="message-square" size={18} />Comments waiting</h2>
      <div class="need">
        <p>{waitingLine($commentCounts)}.</p>
        <Button variant="secondary" size="sm" icon="message-square" onclick={() => onGo('comments')}>Open comments</Button>
      </div>
    </section>
  {/if}

  {#if $publishAlert}
    <section class="card needs" aria-labelledby="needs-title" data-testid="needs-you">
      <h2 id="needs-title"><Icon name="circle-alert" size={18} />Needs you</h2>
      <div class="need">
        <p>{$publishAlert.text}</p>
        <Button variant="secondary" size="sm" icon="pen-line" onclick={() => $publishAlert && onOpenPost($publishAlert.slug)}>Open post</Button>
      </div>
    </section>
  {/if}

  <section class="stats" aria-label="Figures">
    <StatCard label="Published posts" value={shown ? counts.published : '…'} icon="circle-check" tone="green" source="Posts on the site" />
    <StatCard label={role === 'publisher' ? 'Your drafts' : 'Drafts'} value={shown ? counts.drafts : '…'} icon="file-pen" tone="amber" source="CMS drafts" />
    <StatCard label={lastLabel} value={lastValue} icon="send" tone={stage === 'failed' ? 'pink' : 'blue'} source={lastSource} />
    {#if qDone}
      <StatCard label="Quality warnings" value={qTotals.warnings} icon="chart-column" tone="amber" source={qSource} onclick={() => onGo('quality')} />
    {/if}
    {#each site.cards as c (c.id)}
      <StatCard label={c.label} value={c.loading ? '…' : c.value} icon={c.id === 'visitors-7' ? 'users' : 'eye'} tone={c.id === 'visitors-7' ? 'green' : 'blue'}
        source="Counted by {c.source}" sourceLine={c.loading ? undefined : c.source} notes={c.notes} spark={c.spark} sparkText={c.sparkText} title={c.title} />
    {/each}
  </section>
  {#if siteRetry}
    <div class="err" data-testid="site-figures-error">
      <p class="muted">{site.qualityFailed ? 'The site figures could not be loaded.' : 'Some site figures could not be loaded.'}</p>
      <Button variant="secondary" size="sm" icon="refresh-cw" onclick={() => loadSite()}>Try again</Button>
    </div>
  {/if}
  {#if $postsState === 'error'}
    <div class="err">
      <p class="form-error" role="alert">{$postRows.length ? 'Posts could not be loaded again. Showing posts loaded so far.' : 'Posts could not be loaded. Check the connection and try again.'}</p>
      <Button variant="secondary" size="sm" icon="refresh-cw" onclick={() => posts.load({ force: true })}>Try again</Button>
    </div>
  {/if}

  <section class="card quick" aria-labelledby="quick-title">
    <h2 id="quick-title"><Icon name="zap" size={17} />Quick actions</h2>
    <div class="qa">
      <button type="button" class="qa-btn" onclick={onNewPost}><span class="qa-ico t-blue"><Icon name="plus" size={16} /></span>New post</button>
      <button type="button" class="qa-btn" onclick={() => onGo('posts')}><span class="qa-ico t-green"><Icon name="file-text" size={16} /></span>Posts</button>
      <button type="button" class="qa-btn" onclick={() => onGo('calendar')}><span class="qa-ico t-amber"><Icon name="calendar-days" size={16} /></span>Calendar</button>
      <button type="button" class="qa-btn" onclick={() => onGo('quality')}><span class="qa-ico t-blue"><Icon name="chart-column" size={16} /></span>Quality report</button>
    </div>
  </section>

  <div class="two">
    <section class="card list" aria-labelledby="recent-title">
      <div class="list-head">
        <h2 id="recent-title"><Icon name="file-text" size={17} />Recent posts</h2>
        <button type="button" class="link" onclick={() => onGo('posts')}>View all<Icon name="chevron-right" size={15} /></button>
      </div>
      {#if waiting || ($waitShown && $postsState !== 'error')}
        <Loader label="Loading posts" shown={$waitShown} />
      {:else if !loaded}
        <p class="muted pad">{$postsState === 'error' ? 'Not loaded.' : 'Loading posts'}</p>
      {:else if recent.length === 0}
        <p class="muted pad">No posts yet.</p>
      {:else}
        <ul class="rows" data-testid="recent-posts" use:reveal={{ off: !waited }}>
          {#each recent as r (r.slug + (r.draftId ?? ''))}
            <li>
              {#if r.readOnly}
                <span class="r-title" title={r.title || r.slug}>{r.title || r.slug}</span>
              {:else}
                <button type="button" class="r-title r-btn" title={r.title || r.slug} onclick={() => onOpenPost({ slug: r.slug, draftId: r.draftId })}>{r.title || r.slug}</button>
              {/if}
              <span class="r-meta"><Chip kind={statusChip(r)} text={STATUS_TEXT[r.status]} />{#if rowDay(r)}<span class="day">{rowDay(r)}</span>{/if}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <section class="card list" aria-labelledby="activity-title">
      <div class="list-head"><h2 id="activity-title"><Icon name="activity" size={17} />Recent activity</h2>
        {#if isOwner}<button type="button" class="link" onclick={() => onGo('activity')}>View all<Icon name="chevron-right" size={15} /></button>{/if}
      </div>
      {#if isOwner}
        {#if auditError}
          <p class="muted pad">The activity log could not be read.</p>
        {:else if audit.length === 0}
          <p class="muted pad">Nothing yet.</p>
        {:else}
          <ol class="tl" data-testid="recent-activity" title="From the activity log">
            {#each audit as a (a.id)}
              <li><span class="tl-dot" aria-hidden="true"></span><span class="tl-text">{a.actorName ?? 'No one signed in'}: {actionLabel(a.action)}</span><span class="tl-when">{when(a.at)}</span></li>
            {/each}
          </ol>
        {/if}
      {:else if !shown}
        <p class="muted pad">{$postsState === 'error' ? 'Not loaded.' : 'Loading posts'}</p>
      {:else if mine.length === 0}
        <p class="muted pad">Nothing of yours yet.</p>
      {:else}
        <ol class="tl" data-testid="recent-activity" title="Your drafts and published posts" use:reveal={{ off: !waited }}>
          {#each mine as a (a.kind + a.slug)}
            <li><span class="tl-dot" aria-hidden="true"></span><span class="tl-text">{a.kind === 'draft' ? 'Draft saved' : 'Published'}: {a.title}</span><span class="tl-when">{a.day}</span></li>
          {/each}
        </ol>
      {/if}
    </section>
  </div>

  <section class="card month" aria-labelledby="month-title">
    <div class="list-head">
      <h2 id="month-title"><Icon name="calendar-days" size={17} />This month: {monthTitle(year, month0)}</h2>
      <button type="button" class="link" onclick={() => onGo('calendar')}>Open calendar<Icon name="chevron-right" size={15} /></button>
    </div>
    <table class="mini" aria-labelledby="month-title">
      <thead><tr>{#each WEEKDAYS as d (d)}<th scope="col" abbr={d}>{d.slice(0, 3)}</th>{/each}</tr></thead>
      <tbody>
        {#each [0, 1, 2, 3, 4, 5] as w (w)}
          <tr>
            {#each cells.slice(w * 7, w * 7 + 7) as c (c.date)}
              {@const list = events.get(c.date)}
              {@const k = kinds(list)}
              <td class:out={!c.inMonth} class:today={c.date === now} title={daySummary(list) || undefined}>
                <span class="num" aria-hidden="true">{Number(c.date.slice(8, 10))}</span><span class="visually-hidden">{dayName(c.date)}</span>
                {#if list?.length}
                  <span class="dots" aria-hidden="true">
                    {#if k.has('published')}<span class="d pub" data-mark></span>{/if}{#if k.has('draft')}<span class="d dra" data-mark></span>{/if}{#if k.has('exam')}<span class="d exa" data-mark></span>{/if}
                  </span>
                  <span class="visually-hidden">: {daySummary(list)}</span>
                {/if}
              </td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
    <p class="legend" aria-hidden="true"><span><span class="d pub" data-mark></span>Published</span><span><span class="d dra" data-mark></span>Draft</span><span><span class="d exa" data-mark></span>Exam season (approximate)</span></p>
  </section>
</div>

<style>
  .dash { max-width: 75rem; display: grid; gap: 1.25rem; }
  .dash > :global(.ph) { margin-bottom: 0.25rem; }
  .live { display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.8125rem; font-weight: 600; color: var(--t-ok); }
  .live .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; background: currentColor; }
  h2 { display: flex; align-items: center; gap: 0.5rem; margin: 0; font-size: 1rem; }
  h2 :global(svg) { color: var(--t-nav-active); flex: none; }
  .needs { border-color: color-mix(in srgb, var(--t-danger) 45%, transparent); }
  .needs h2 :global(svg) { color: var(--t-danger); }
  .need { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1rem; margin-top: 0.75rem; padding: 0.75rem 0.9rem; border-radius: 10px; background: var(--t-danger-bg); }
  .need p { margin: 0; flex: 1 1 18rem; min-width: 0; overflow-wrap: anywhere; color: var(--t-text); }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 1rem; }
  .err { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }
  .err p { margin: 0; }
  .quick { padding: 1.1rem 1.25rem; }
  .qa { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.75rem; margin-top: 0.9rem; }
  .qa-btn {
    display: flex; align-items: center; gap: 0.7rem; padding: 0.7rem 0.85rem; font: inherit; font-weight: 600; text-align: left; color: var(--t-text);
    background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: 12px; cursor: pointer;
  }
  .qa-btn:hover { background: var(--t-accent-soft); }
  .qa-btn:focus-visible, .link:focus-visible, .r-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .qa-ico { display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 9px; flex: none; }
  .t-blue { color: var(--t-tone-blue); background: color-mix(in srgb, var(--t-tone-blue) 12%, transparent); }
  .t-green { color: var(--t-tone-green); background: color-mix(in srgb, var(--t-tone-green) 12%, transparent); }
  .t-amber { color: var(--t-tone-amber); background: color-mix(in srgb, var(--t-tone-amber) 12%, transparent); }
  .two { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 1.25rem; align-items: start; }
  @media (max-width: 1100px) { .two { grid-template-columns: minmax(0, 1fr); } }
  .card.list { padding: 0; overflow: hidden; } /* the rows run edge to edge (the shell's card padding would double the inset) */
  .list-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 1rem 1.25rem; border-bottom: 1px solid var(--t-hairline); }
  .month .list-head { padding: 0 0 0.85rem; border: 0; }
  .link {
    display: inline-flex; align-items: center; gap: 0.2rem; padding: 0.2rem 0.3rem; font: inherit; font-size: 0.875rem; font-weight: 700;
    color: var(--t-nav-active); background: none; border: 0; border-radius: 6px; cursor: pointer; white-space: nowrap;
  }
  .link:hover { text-decoration: underline; text-underline-offset: 3px; }
  .pad { margin: 0; padding: 1rem 1.25rem; }
  .rows { list-style: none; margin: 0; padding: 0; }
  .rows li { display: grid; gap: 0.3rem; padding: 0.75rem 1.25rem; border-bottom: 1px solid var(--t-hairline); min-width: 0; }
  .rows li:last-child { border-bottom: 0; }
  .r-title { font-weight: 600; color: var(--t-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; text-align: left; }
  .r-btn { padding: 0; font: inherit; font-weight: 600; background: none; border: 0; cursor: pointer; }
  .r-btn:hover { text-decoration: underline; text-underline-offset: 3px; }
  .r-meta { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
  .day { font-size: 0.8125rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .tl { list-style: none; margin: 0; padding: 0.75rem 1.25rem 1rem; display: grid; gap: 0.15rem; }
  .tl li { position: relative; display: grid; gap: 0.1rem; padding: 0.45rem 0 0.45rem 1.4rem; min-width: 0; }
  .tl li::before { content: ''; position: absolute; left: 0.3rem; top: 1.1rem; bottom: -0.6rem; width: 1px; background: var(--t-hairline); }
  .tl li:last-child::before { display: none; }
  .tl-dot { position: absolute; left: 0; top: 0.75rem; width: 0.65rem; height: 0.65rem; border-radius: 50%; background: var(--t-accent); }
  .tl-text { font-size: 0.9rem; color: var(--t-text); overflow-wrap: anywhere; }
  .tl-when { font-size: 0.8125rem; color: var(--t-text-muted); }
  .month { padding: 1.1rem 1.25rem 1rem; }
  .mini { width: 100%; border-collapse: collapse; table-layout: fixed; }
  .mini th { padding: 0.3rem 0; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.04em; color: var(--t-text-muted); text-align: center; }
  .mini td { padding: 0.35rem 0; text-align: center; vertical-align: top; height: 2.6rem; }
  .num { display: inline-grid; place-items: center; width: 1.85rem; height: 1.85rem; border-radius: 50%; font-size: 0.875rem; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .out .num { color: var(--t-text-muted); }
  .today .num { font-weight: 800; color: var(--t-accent-text); background: var(--t-accent-fill); }
  .dots { display: flex; justify-content: center; gap: 3px; margin-top: 2px; }
  .d { display: inline-block; width: 6px; height: 6px; border-radius: 50%; }
  .pub { background: var(--t-info); }
  .dra { background: var(--t-warn); }
  .exa { background: var(--t-text-muted); }
  .legend { display: flex; flex-wrap: wrap; gap: 0.4rem 1.2rem; margin: 0.6rem 0 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .legend > span { display: inline-flex; align-items: center; gap: 0.4rem; }
  @media (prefers-reduced-motion: no-preference) {
    .stats > :global(*), .quick, .two > section, .month { animation: dash-rise 0.4s ease-out backwards; }
    .stats > :global(*:nth-child(2)) { animation-delay: 50ms; }
    .stats > :global(*:nth-child(3)) { animation-delay: 100ms; }
    .stats > :global(*:nth-child(4)) { animation-delay: 150ms; }
    .quick { animation-delay: 150ms; }
    .two > section { animation-delay: 200ms; }
    .two > section + section { animation-delay: 250ms; }
    .month { animation-delay: 300ms; }
  }
  @keyframes dash-rise { from { opacity: 0; transform: translateY(14px); } }
</style>
