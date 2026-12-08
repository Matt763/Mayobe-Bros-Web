<script lang="ts">
  // The owner's activity log: newest first, 50 at a time ("Load more" asks for the next page). The server has no
  // filter, so the person and action filters apply to the entries loaded so far (the page says so).
  import { onMount } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { syncState } from '../lib/stores';
  import {
    TEAM_TEXT, actionLabel, asAudit, asTeam, auditFacets, detailText, filterAudit, targetName, teamMessage, when,
    type AuditItem, type Member,
  } from '../lib/team';

  const PAGE = 50;
  let items = $state<AuditItem[]>([]);
  let next = $state<number | null>(null);
  let team = $state<Member[]>([]);
  let person = $state('');
  let action = $state('');
  let loading = $state(true);
  let more = $state(false);
  let error = $state('');
  let announce = $state('');

  const facets = $derived(auditFacets(items));
  const shown = $derived(filterAudit(items, { person, action }));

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

  onMount(async () => {
    const t = await safe(() => cms.call('team.list'));
    if (t.ok) team = asTeam(t.data) ?? [];
    await page(null);
    loading = false;
  });
</script>

<div class="activity">
  <header>
    <h1 tabindex="-1">Activity</h1>
    <p class="lead">What people did in the admin app, newest first. Only you see this page.</p>
  </header>

  <section class="card" aria-labelledby="log-title">
    <h2 id="log-title" class="visually-hidden">Entries</h2>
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

    {#if loading}
      <p class="muted" role="status">Loading…</p>
    {:else}
      {#if shown.length}
        <table class="table">
          <thead>
            <tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">About</th><th scope="col">Details</th></tr>
          </thead>
          <tbody>
            {#each shown as i (i.id)}
              <tr>
                <td class="nowrap">{when(i.at)}</td>
                <td>{i.actorName ?? (i.actorId == null ? 'No one signed in' : `Person ${i.actorId}`)}</td>
                <td>{actionLabel(i.action)}</td>
                <td>{targetName(i.target, team)}</td>
                <td class="detail">{detailText(i.detail)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else if !error}
        <p class="muted">{TEAM_TEXT.noEntries}</p>
      {/if}
      {#if error}<p class="form-error" role="alert">{error}</p>{/if}
      <div class="actions">
        {#if next != null}
          <button type="button" class="btn btn-secondary" disabled={more} onclick={loadMore}>{more ? 'Loading…' : 'Load more'}</button>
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
  header .lead { margin: 0; }
  .filters { display: flex; flex-wrap: wrap; align-items: end; gap: 0.5rem 1rem; margin-bottom: 1rem; }
  .filters .field { margin: 0; min-width: 14rem; }
  .filters .hint { flex-basis: 100%; }
  .nowrap { white-space: nowrap; }
  .detail { font-size: 0.875rem; color: var(--text-3); }
</style>
