<script lang="ts">
  // The first screen after sign-in (spec 5.3), in the old dashboard's layout, with data only from what exists: the
  // shared post list (lib/postsStore.ts), the activity log for the owner, and the status route ONCE on opening for this
  // person's last publish (lib/lastPublish.ts; never on a timer). Needs you shows only when something waits (now: the
  // last publish failed). Every number names its source in its tooltip. A publisher sees published posts and only
  // their own drafts and work; the activity log stays the owner's.
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { siteCms, safe } from '../lib/cms';
  import type { PostWant } from '../lib/postsLoader';
  import { me, posts, postRows, postsState, type Page } from '../lib/stores';
  import { asStatus, type Stage } from '../lib/publish';
  import { readLastPublish, readLastLive, clearLastPublish, failedAlert, publishAlert, publishOwner, type LastPublish } from '../lib/lastPublish';
  import { stats, recentPosts, ownActivity } from '../lib/dashboard';
  import { monthGrid, eventsFor, monthTitle, dayName, WEEKDAYS, type CalEvent } from '../lib/calendar';
  import { today, statusChip, STATUS_TEXT, type PostRow } from '../lib/posts';
  import { asAudit, actionLabel, auditForSite, when, type AuditItem } from '../lib/team';
  import { quality, hydrateQuality } from '../lib/qualityRun';
  import { siteNow, siteServes, siteKey } from '../lib/sites';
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
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  let { onGo, onNewPost, onOpenPost }: { onGo: (p: Page) => void; onNewPost: () => void; onOpenPost: (want: PostWant) => void } = $props();

  const role = $derived($me?.role ?? '');
  const isOwner = $derived(role === 'owner');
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
    const user = get(me)?.id;
    if (user == null) return;
    // the last publish of THIS website (the one this screen was made on): never the other website's post or commit
    const id = publishOwner(user, siteKey(here?.id));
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
  // what the website being worked on has (the screen starts again when the website changes): its own counter, a calendar
  // screen, a quality report. A website without one is not asked for it and is not offered it.
  const here = siteNow();
  const hasCounter = !here || here.features.includes('stats');
  const hasCalendar = siteServes(here, 'calendar');
  const hasQuality = siteServes(here, 'quality');
  const hasComments = siteServes(here, 'comments'); // the counts are of this website only (main/commentWatch.ts); a website without comments shows none
  const loadSite = () => (hasCounter ? siteStats.load(get(me)?.role, (s) => (siteSet = s)) : Promise.resolve());
  const site = $derived(dashboardCards(role, siteSet));
  const siteRetry = $derived(site.qualityFailed || site.cards.some((c) => c.retry));

  // ---------- recent activity (owner: the activity log) ----------
  let audit = $state<AuditItem[]>([]);
  let auditError = $state(false);
  async function loadAudit() {
    // The log is the whole account's. This is ONE website's Dashboard: it shows what happened on this website and what is
    // about no website (sign-ins, the team), never a post of another website. More are asked than shown, so six are left.
    const r = await safe(() => cms.call('audit', { limit: '60' }));
    const a = r.ok ? asAudit(r.data) : null;
    auditError = !a;
    audit = a ? auditForSite(a.items, siteKey(here?.id)).slice(0, 6) : [];
  }

  // ---------- this month ----------
  const now = today();
  const year = Number(now.slice(0, 4));
  const month0 = Number(now.slice(5, 7)) - 1;
  const cells = monthGrid(year, month0, 1);
  const events = $derived(eventsFor($postRows, $me, hasCalendar ? EXAMS : [], cells.map((c) => c.date)));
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
  <PageHeader title="Dashboard">
    {#snippet actions()}
      <section class="qa" aria-label="Quick actions">
        <Button variant="primary" icon="plus" onclick={onNewPost}>New post</Button>
        <Button onclick={() => onGo('posts')}>Posts</Button>
        {#if hasCalendar}<Button onclick={() => onGo('calendar')}>Calendar</Button>{/if}
        {#if hasQuality}<Button onclick={() => onGo('quality')}>Quality report</Button>{/if}
      </section>
    {/snippet}
  </PageHeader>

  {#if hasComments && $commentCounts.state === 'ok' && commentsWaiting($commentCounts) > 0 && (role === 'owner' || role === 'admin')}
    <section class="needs" aria-labelledby="needs-comments-title" data-testid="needs-comments">
      <h2 id="needs-comments-title"><Icon name="message-square" size={16} />Comments waiting</h2>
      <div class="need">
        <p>{waitingLine($commentCounts)}</p>
        <Button size="sm" onclick={() => onGo('comments')}>Open comments</Button>
      </div>
    </section>
  {/if}

  {#if $publishAlert}
    <section class="needs" aria-labelledby="needs-title" data-testid="needs-you">
      <h2 id="needs-title"><Icon name="circle-alert" size={16} />Needs you</h2>
      <div class="need">
        <p>{$publishAlert.text}</p>
        <Button size="sm" onclick={() => $publishAlert && onOpenPost($publishAlert.slug)}>Open post</Button>
      </div>
    </section>
  {/if}

  <section class="stats" aria-label="Figures">
    <StatCard label="Published posts" value={shown ? counts.published : '–'} source="Posts on the site" />
    <StatCard label={role === 'publisher' ? 'Your drafts' : 'Drafts'} value={shown ? counts.drafts : '–'} source="CMS drafts" />
    <StatCard label={lastLabel} value={lastValue} source={lastSource} />
    {#if qDone && hasQuality}
      <StatCard label="Quality warnings" value={qTotals.warnings} source={qSource} onclick={() => onGo('quality')} />
    {/if}
  </section>

  {#if hasCounter && site.cards.length}
    <section class="stats wide" aria-label="Site figures">
      {#each site.cards as c (c.id)}
        <StatCard size="lg" label={c.label} value={c.loading ? '–' : c.value} source="Counted by {c.source}" notes={c.notes} sparkText={c.sparkText}
          title={[`Counted by ${c.source}`, c.title, c.explain].filter(Boolean).join('. ')} />
      {/each}
    </section>
  {/if}
  {#if hasCounter && siteRetry}
    <div class="err" data-testid="site-figures-error">
      <p class="muted">{site.qualityFailed ? 'The site figures could not be loaded.' : 'Some site figures could not be loaded.'}</p>
      <Button size="sm" icon="refresh-cw" onclick={() => loadSite()}>Try again</Button>
    </div>
  {/if}
  {#if $postsState === 'error'}
    <div class="err">
      <p class="form-error" role="alert">{$postRows.length ? 'Posts could not be loaded again. Showing posts loaded so far.' : 'Posts could not be loaded. Check the connection and try again.'}</p>
      <Button size="sm" icon="refresh-cw" onclick={() => posts.load({ force: true })}>Try again</Button>
    </div>
  {/if}

  <div class="two">
    <section class="card list" aria-labelledby="recent-title">
      <div class="list-head">
        <h2 id="recent-title">Recent posts</h2>
        <button type="button" class="link" onclick={() => onGo('posts')}>View all</button>
      </div>
      {#if waiting || ($waitShown && $postsState !== 'error')}
        <Loader label="Loading posts" shown={$waitShown} />
      {:else if !loaded}
        <p class="muted pad">{$postsState === 'error' ? 'Not loaded' : 'Loading posts'}</p>
      {:else if recent.length === 0}
        <p class="muted pad">No posts yet</p>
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
      <div class="list-head"><h2 id="activity-title">Recent activity</h2>
        {#if isOwner}<button type="button" class="link" onclick={() => onGo('activity')}>View all</button>{/if}
      </div>
      {#if isOwner}
        {#if auditError}
          <p class="muted pad">The activity log could not be read</p>
        {:else if audit.length === 0}
          <p class="muted pad">Nothing yet</p>
        {:else}
          <ol class="tl" data-testid="recent-activity" title="From the activity log">
            {#each audit as a (a.id)}
              <li><span class="tl-text">{a.actorName ?? 'No one signed in'}: {actionLabel(a.action)}</span><span class="tl-when">{when(a.at)}</span></li>
            {/each}
          </ol>
        {/if}
      {:else if !shown}
        <p class="muted pad">{$postsState === 'error' ? 'Not loaded' : 'Loading posts'}</p>
      {:else if mine.length === 0}
        <p class="muted pad">Nothing of yours yet</p>
      {:else}
        <ol class="tl" data-testid="recent-activity" title="Your drafts and published posts" use:reveal={{ off: !waited }}>
          {#each mine as a (a.kind + a.slug)}
            <li><span class="tl-text">{a.kind === 'draft' ? 'Draft saved' : 'Published'}: {a.title}</span><span class="tl-when">{a.day}</span></li>
          {/each}
        </ol>
      {/if}
    </section>
  </div>

  <section class="card month" aria-labelledby="month-title">
    <div class="list-head">
      <h2 id="month-title">This month: {monthTitle(year, month0)}</h2>
      {#if hasCalendar}<button type="button" class="link" onclick={() => onGo('calendar')}>Open calendar</button>{/if}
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
    <p class="legend" aria-hidden="true"><span><span class="d pub" data-mark></span>Published</span><span><span class="d dra" data-mark></span>Draft</span>{#if hasCalendar}<span><span class="d exa" data-mark></span>Exam season (approximate)</span>{/if}</p>
  </section>
</div>

<style>
  .dash { max-width: 75rem; display: grid; gap: 1.5rem; }
  .dash > :global(.ph) { margin-bottom: 0; }
  .qa { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  h2 { margin: 0; font-size: 0.9375rem; font-weight: 500; }
  .needs { padding: 1rem 1.25rem; border-radius: var(--radius); background: var(--t-surface); border: 1px solid var(--t-danger); }
  .needs h2 { display: flex; align-items: center; gap: 0.5rem; }
  .needs h2 :global(svg) { color: var(--t-danger); flex: none; }
  .need { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1rem; margin-top: 0.75rem; }
  .need p { margin: 0; flex: 1 1 18rem; min-width: 0; overflow-wrap: anywhere; color: var(--t-text); }
  /* the compact figures in one row, the site figures wider and larger under them: the sizes differ on purpose */
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 1rem; }
  .stats.wide { grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr)); }
  .err { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; }
  .err p { margin: 0; }
  .link:focus-visible, .r-btn:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .two { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 1.5rem; align-items: start; }
  @media (max-width: 1100px) { .two { grid-template-columns: minmax(0, 1fr); } }
  .card.list { padding: 0; overflow: hidden; } /* the rows run edge to edge (the shell's card padding would double the inset) */
  .list-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 1rem 1.25rem; border-bottom: 1px solid var(--t-hairline); }
  .month .list-head { padding: 0 0 1rem; border: 0; }
  .link {
    display: inline-flex; align-items: center; min-height: 2rem; padding: 0 0.5rem; font: inherit; font-size: 0.875rem; font-weight: 500;
    color: var(--t-nav-active); background: none; border: 0; border-radius: 6px; cursor: pointer; white-space: nowrap;
  }
  .link:hover { text-decoration: underline; text-underline-offset: 3px; }
  .pad { margin: 0; padding: 1rem 1.25rem; }
  .rows, .tl { list-style: none; margin: 0; padding: 0; }
  .rows li { display: grid; gap: 0.25rem; padding: 0.75rem 1.25rem; border-bottom: 1px solid var(--t-hairline); min-width: 0; }
  .rows li:last-child, .tl li:last-child { border-bottom: 0; }
  .r-title { font-weight: 500; color: var(--t-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; text-align: left; }
  .r-btn { padding: 0; font: inherit; font-weight: 500; background: none; border: 0; cursor: pointer; }
  .r-btn:hover { text-decoration: underline; text-underline-offset: 3px; }
  .r-meta { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
  .day { font-size: 0.8125rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .tl li { display: grid; gap: 0.125rem; padding: 0.75rem 1.25rem; border-bottom: 1px solid var(--t-hairline); min-width: 0; }
  .tl-text { font-size: 0.875rem; color: var(--t-text); overflow-wrap: anywhere; }
  .tl-when { font-size: 0.8125rem; color: var(--t-text-muted); font-variant-numeric: tabular-nums; }
  .month { padding: 1.25rem; }
  .mini { width: 100%; border-collapse: collapse; table-layout: fixed; }
  .mini th { padding: 0.25rem 0; font-size: 0.75rem; font-weight: 400; color: var(--t-text-muted); text-align: center; }
  .mini td { padding: 0.25rem 0; text-align: center; vertical-align: top; height: 2.5rem; }
  .num { display: inline-grid; place-items: center; width: 1.75rem; height: 1.75rem; border-radius: 50%; font-size: 0.875rem; font-variant-numeric: tabular-nums; color: var(--t-text); }
  .out .num { color: var(--t-text-muted); }
  .today .num { font-weight: 500; color: var(--t-accent-text); background: var(--t-accent-fill); }
  .dots { display: flex; justify-content: center; gap: 4px; margin-top: 2px; }
  .d { display: inline-block; width: 6px; height: 6px; border-radius: 50%; }
  .pub { background: var(--t-info); }
  .dra { background: var(--t-warn); }
  .exa { background: var(--t-text-muted); }
  .legend { display: flex; flex-wrap: wrap; gap: 0.5rem 1.25rem; margin: 0.75rem 0 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .legend > span { display: inline-flex; align-items: center; gap: 0.5rem; }
  @media (prefers-reduced-motion: no-preference) {
    .stats > :global(*), .two > section, .month { animation: dash-rise var(--dur-enter) var(--ease) backwards; }
    .stats > :global(*:nth-child(2)) { animation-delay: 40ms; }
    .stats > :global(*:nth-child(3)) { animation-delay: 80ms; }
    .stats > :global(*:nth-child(4)) { animation-delay: 120ms; }
    .two > section { animation-delay: 120ms; }
    .two > section + section { animation-delay: 160ms; }
    .month { animation-delay: 200ms; }
  }
  @keyframes dash-rise { from { opacity: 0; transform: translateY(8px); } }
</style>
