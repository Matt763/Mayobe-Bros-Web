<script lang="ts">
  // The owner's activity log (old panel's Live Activity look, without a "Live" claim: it is read when the page opens and
  // with Refresh): newest first, 50 at a time ("Load more" asks for the next page), as a timeline whose dots carry the
  // person's role colour. The server has no filter, so the kind pills and the person and action filters apply to the
  // entries loaded so far (the page says so).
  import { onMount } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { syncState } from '../lib/stores';
  import { siteState } from '../lib/sites';
  import {
    TEAM_TEXT, actionLabel, asAudit, asTeam, auditFacets, auditSiteName, detailText, filterAudit, targetName, teamMessage, when,
    type AuditItem, type Member,
  } from '../lib/team';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import { reveal, riseOnce } from '../lib/reveal';
  import { waitFlag } from '../lib/loading';
  import type { IconName } from '../ui/icons';
  import { ROLE_THEMES, type Role } from '../theme/tokens';

  const PAGE = 50;
  let items = $state<AuditItem[]>([]);
  let next = $state<number | null>(null);
  let team = $state<Member[]>([]);
  let person = $state('');
  let action = $state('');
  let kind = $state<Kind>('all');
  let loading = $state(true);
  let more = $state(false);
  // the logo loader keeps its minimum time; the entries rise in once right after a load (not when a filter brings them back)
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));
  const rise = riseOnce(); // the entries rise once right after a load, not when a filter brings them back
  let error = $state('');
  let announce = $state('');

  // ---------- kinds (by the action's first word) ----------
  type Kind = 'all' | 'content' | 'signin' | 'team' | 'profile' | 'other';
  const KINDS: { id: Kind; label: string; icon: IconName }[] = [
    { id: 'all', label: 'All', icon: 'activity' },
    { id: 'content', label: 'Posts', icon: 'file-text' },
    { id: 'signin', label: 'Sign-in and security', icon: 'key-round' },
    { id: 'team', label: 'Team', icon: 'users' },
    { id: 'profile', label: 'Profiles', icon: 'circle-user' },
    { id: 'other', label: 'Other', icon: 'info' },
  ];
  function kindOf(a: string): Exclude<Kind, 'all'> {
    const head = a.split('.')[0];
    if (head === 'post' || head === 'draft' || head === 'media') return 'content';
    if (['auth', 'device', 'totp', 'recovery', 'notice', 'vault'].includes(head)) return 'signin';
    if (head === 'team' || head === 'invite') return 'team';
    if (head === 'profile' || head === 'photo') return 'profile';
    return 'other';
  }
  const ICON: Record<Exclude<Kind, 'all'>, IconName> = { content: 'file-text', signin: 'key-round', team: 'users', profile: 'circle-user', other: 'info' };

  const roleById = $derived(new Map(team.map((m) => [m.id, (m.role === 'owner' || m.role === 'admin' ? m.role : 'publisher') as Role])));
  const ROLE_WORD: Record<Role, string> = { owner: 'Owner', admin: 'Admin', publisher: 'Publisher' };

  const facets = $derived(auditFacets(items));
  const shown = $derived(filterAudit(items, { person, action }).filter((i) => kind === 'all' || kindOf(i.action) === kind));
  const counts = $derived(
    items.reduce<Record<string, number>>((n, i) => ((n[kindOf(i.action)] = (n[kindOf(i.action)] ?? 0) + 1), n), {}),
  );

  async function page(before: number | null) {
    const params: Record<string, string> = { limit: String(PAGE) };
    if (before != null) params.before = String(before);
    const r = await safe(() => cms.call('audit', params));
    if (!r.ok) {
      await syncState();
      error = teamMessage(r);
      return;
    }
    const a = asAudit(r.data);
    if (!a) {
      error = TEAM_TEXT.loadFailed;
      return;
    }
    error = '';
    items = [...items, ...a.items];
    next = a.next;
    announce = `${items.length} entries loaded.`;
  }

  async function loadMore() {
    if (more || next == null) return;
    more = true;
    await page(next);
    more = false;
  }

  /** Reads the log again from the newest entry (the filters stay). */
  async function refresh() {
    loading = true;
    const t = await safe(() => cms.call('team.list'));
    if (t.ok) team = asTeam(t.data) ?? [];
    items = [];
    next = null;
    await page(null);
    loading = false;
    rise.arm();
  }

  onMount(refresh);
</script>

<div class="activity">
  <PageHeader title="Activity" subtitle="Newest first">
    {#snippet actions()}
      <Button variant="secondary" icon="refresh-cw" aria-disabled={loading ? 'true' : undefined} aria-busy={loading ? 'true' : undefined}
        onclick={() => { if (!loading) refresh(); }}>Refresh</Button>
    {/snippet}
  </PageHeader>

  <section class="card log" aria-labelledby="log-title">
    <h2 id="log-title" class="visually-hidden">Entries</h2>
    <div class="pills" role="group" aria-label="Kind">
      {#each KINDS as k (k.id)}
        <button type="button" class="pill" aria-pressed={kind === k.id} onclick={() => (kind = k.id)}>
          <Icon name={k.icon} size={16} />{k.label}
          {#if !loading}<span class="n" title="Entries of this kind among those loaded">{k.id === 'all' ? items.length : counts[k.id] ?? 0}</span>{/if}
        </button>
      {/each}
    </div>
    <div class="filters">
      <div class="field">
        <label for="af-person">Person</label>
        <select id="af-person" bind:value={person} aria-describedby="af-note">
          <option value="">Everyone</option>
          {#each facets.people as p (p.value)}<option value={p.value}>{p.label}</option>{/each}
        </select>
      </div>
      <div class="field">
        <label for="af-action">Action</label>
        <select id="af-action" bind:value={action} aria-describedby="af-note">
          <option value="">Every action</option>
          {#each facets.actions as a (a.value)}<option value={a.value}>{a.label}</option>{/each}
        </select>
      </div>
      <p class="hint" id="af-note">{TEAM_TEXT.filtersNote}</p>
    </div>

    {#if loading || $waitShown}
      <Loader label="Loading…" shown={$waitShown} />
    {:else}
      {#if shown.length}
        <ol class="timeline" aria-label="Entries" use:reveal={{ off: !rise.take() }}>
          {#each shown as i (i.id)}
            {@const role = i.actorId != null ? roleById.get(i.actorId) : undefined}
            <li class="entry" style:--rc-l={role ? ROLE_THEMES[role].light.focus : null} style:--rc-d={role ? ROLE_THEMES[role].dark.focus : null}>
              <span class="dot" class:norole={!role}><Icon name={ICON[kindOf(i.action)]} size={16} /></span>
              <div class="what">
                <p class="line"><span class="act">{actionLabel(i.action)}</span>{#if targetName(i.target, team)}<span class="about">: {targetName(i.target, team)}</span>{/if}</p>
                <p class="meta">
                  <span class="who">{i.actorName ?? (i.actorId == null ? 'No one signed in' : `Person ${i.actorId}`)}</span>
                  {#if role}<span class="rtag">{ROLE_WORD[role]}</span>{/if}
                  {#if auditSiteName(i, $siteState.sites)}<span class="onsite" data-testid="entry-site">{auditSiteName(i, $siteState.sites)}</span>{/if}
                  {#if detailText(i.detail)}<span class="detail">{detailText(i.detail)}</span>{/if}
                </p>
              </div>
              <time class="at" datetime={new Date(i.at).toISOString()}>{when(i.at)}</time>
            </li>
          {/each}
        </ol>
      {:else if !error}
        <p class="muted">{TEAM_TEXT.noEntries}</p>
      {/if}
      {#if error}<p class="form-error" role="alert">{error}</p>{/if}
      <div class="actions">
        {#if next != null}
          <Button variant="secondary" disabled={more} onclick={loadMore}>{#if more}<Loader label="Loading…" size="sm" inline status={false} />{:else}Load more{/if}</Button>
        {:else if items.length}
          <p class="muted">That is everything.</p>
        {/if}
        <p class="visually-hidden" role="status">{announce}</p>
      </div>
    {/if}
  </section>
</div>

<style>
  .activity { display: grid; gap: 1.5rem; max-width: 76rem; }
  .activity > :global(.ph) { margin-bottom: 0; }
  .log { padding: 1.25rem 1.25rem 1rem; }
  .pills { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1rem; }
  .pill {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.25rem; padding: 0.25rem 0.75rem; font: inherit; font-size: 0.9rem;
    font-weight: 500; color: var(--t-text); background: var(--t-surface-strong); border: 1px solid var(--t-hairline); border-radius: var(--radius-sm);
    cursor: pointer;
  }
  .pill:hover { background: var(--t-accent-soft); }
  .pill[aria-pressed='true'] { background: var(--t-accent-fill); color: var(--t-accent-text); border-color: transparent; }
  .n { font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
  .filters { display: flex; flex-wrap: wrap; align-items: end; gap: 0.5rem 1rem; margin-bottom: 1rem; }
  .filters .field { margin: 0; flex: 0 1 20rem; min-width: 14rem; }
  /* a long name in the options must not widen the field over its neighbour (look pass of Plan 1b Task 9) */
  .filters select { width: 100%; min-width: 0; text-overflow: ellipsis; }
  .filters .hint { flex-basis: 100%; }
  .timeline { position: relative; margin: 0; padding: 0; list-style: none; }
  .entry {
    --rc: var(--rc-l, var(--t-text-muted));
    position: relative; display: grid; grid-template-columns: 2.5rem minmax(0, 1fr) auto; gap: 0.25rem 1rem; align-items: start;
    padding: 0.75rem 0.25rem; border-bottom: 1px solid var(--t-hairline);
  }
  :global(:root[data-mode='dark']) .entry { --rc: var(--rc-d, var(--t-text-muted)); }
  .entry:last-child { border-bottom: 0; }
  /* the line that joins the dots */
  .entry::before { content: ''; position: absolute; left: calc(0.25rem + 1.25rem - 1px); top: 3.1rem; bottom: -0.8rem; width: 2px; background: var(--t-hairline); }
  .entry:last-child::before { display: none; }
  .dot {
    position: relative; display: grid; place-items: center; width: 2.5rem; height: 2.5rem; border-radius: var(--radius); color: var(--rc);
    background: color-mix(in srgb, var(--rc) 12%, var(--t-surface-strong)); border: 1px solid color-mix(in srgb, var(--rc) 45%, transparent);
  }
  .line { margin: 0.125rem 0 0.25rem; color: var(--t-text); font-weight: 500; overflow-wrap: anywhere; }
  .about { font-weight: 500; }
  .meta { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.5rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .who { color: var(--t-text); font-weight: 500; overflow-wrap: anywhere; }
  .rtag {
    padding: 0 0.5rem; border-radius: 6px; font-size: 0.75rem; font-weight: 500; color: var(--t-text);
    border: 1px solid color-mix(in srgb, var(--rc) 60%, transparent);
  }
  /* the website a content entry is about (only when there is more than one website): a quiet hairline tag */
  .onsite { padding: 0 0.5rem; border-radius: 6px; font-size: 0.75rem; font-weight: 500; color: var(--t-text-muted); border: 1px solid var(--t-hairline); white-space: nowrap; }
  .detail { overflow-wrap: anywhere; }
  .at { font-size: 0.8125rem; color: var(--t-text-muted); white-space: nowrap; padding-top: 0.125rem; }
  @media (max-width: 52rem) { .entry { grid-template-columns: 2.5rem minmax(0, 1fr); } .at { grid-column: 2; } }
</style>
