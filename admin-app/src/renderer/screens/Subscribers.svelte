<script lang="ts">
  // The subscribers of the website's newsletter. THE OWNER ONLY (the menu hides it from everyone else and the server refuses
  // them). The total and what is new at the top; three lists (subscribed, waiting to confirm, unsubscribed) with a search;
  // one person can be unsubscribed or removed; "Add subscribers" takes one address or a pasted or chosen list, with no
  // confirm step. Addresses live only in this screen's memory while it is open: nothing is kept on this computer.
  import { onMount, onDestroy } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import {
    SUB_TEXT as T, VIEWS, OUTCOME_TEXT, asPeople, asAdded, chunksOf, csvOf, emailOk, joined, readAddresses, summaryOf, tally,
    type AddResult, type SubCounts, type SubView, type Subscriber,
  } from '../lib/subscribers';
  import { subscriberCounts, loadSubscriberCounts } from '../lib/subscriberStore';
  import { currentSite } from '../lib/sites';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import Dialog from '../ui/Dialog.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  type Fail = { ok: false; status: number; error: string };
  let view = $state<SubView>('active');
  let rows = $state<Subscriber[]>([]);
  let counts = $state<SubCounts | null>(null);
  let next = $state<number | null>(null);
  let loading = $state(true);
  let more = $state(false);
  let failure = $state('');
  let off = $state(false);
  let q = $state('');
  let busy = $state<number | null>(null);
  let rowError = $state<Record<number, string>>({});
  let confirmRemove = $state<Subscriber | null>(null);
  let say = $state('');
  let newMarks = $state(0); // how many of the newest website sign-ups are new to the person (the notifier's number when the screen opened)
  let saving = $state(false);
  let gone = false;
  let seq = 0;
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  // the add dialog
  let adding = $state(false);
  let mode = $state<'one' | 'many'>('one');
  let email = $state('');
  let listText = $state('');
  let welcomeMany = $state(false);
  let addError = $state('');
  let askAgain = $state(false);
  let sending = $state(false);
  let sent = $state(0);
  let sendTotal = $state(0);
  let results = $state<AddResult[] | null>(null);
  let stopped = $state('');
  let fileInput: HTMLInputElement | undefined = $state();
  let dlg: Dialog | undefined = $state();
  const found = $derived(readAddresses(listText));

  onDestroy(() => {
    gone = true;
    clearTimeout(searchTimer);
    rows = [];
    listText = '';
    email = '';
    results = null;
  });

  const failText = (r: Fail): string =>
    r.status === 429 ? 'Too many requests. Try again in a few minutes.' : r.status === 404 ? 'That subscriber is no longer on the list.' : T.unavailable;

  async function load(v: SubView, cursor?: number) {
    const mine = ++seq;
    if (cursor === undefined) {
      loading = true;
      next = null;
    } else more = true;
    failure = '';
    const r = await safe(() => cms.call('subscribers.list', { status: v, ...(cursor ? { cursor: String(cursor) } : {}), ...(q.trim() ? { q: q.trim() } : {}) }));
    if (gone || mine !== seq) return;
    loading = false;
    more = false;
    if (!r.ok) {
      if ((r as Fail).error === 'subscribers_off') off = true;
      else failure = failText(r as Fail);
      return;
    }
    off = false;
    const list = asPeople(r.data);
    if (!list) {
      failure = T.unavailable;
      return;
    }
    rows = cursor === undefined ? list.rows : [...rows, ...list.rows.filter((x) => !rows.some((y) => y.id === x.id))];
    next = list.next;
    counts = list.counts;
  }

  onMount(async () => {
    newMarks = $subscriberCounts.state === 'ok' ? $subscriberCounts.fresh : 0;
    await load(view);
    void loadSubscriberCounts(cms, 'seen'); // the list was looked at: nothing is new any more
  });

  function pick(v: SubView) {
    if (v === view) return;
    view = v;
    rows = [];
    void load(v);
  }

  function search() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void load(view), 250);
  }

  // the newest website sign-ups carry "New" until the screen is left
  const isNew = (row: Subscriber): boolean => {
    if (view !== 'active' || q.trim() || newMarks < 1) return false;
    return rows.filter((x) => x.source === 'site').slice(0, newMarks).some((x) => x.id === row.id);
  };

  async function act(row: Subscriber, verb: 'unsubscribe' | 'remove') {
    if (busy !== null) return;
    busy = row.id;
    rowError[row.id] = '';
    const r = await safe(() => cms.call(`subscribers.${verb}`, { id: String(row.id) }));
    if (gone) return;
    busy = null;
    if (!r.ok && (r as Fail).status !== 404) {
      rowError[row.id] = failText(r as Fail);
      return;
    }
    rows = rows.filter((x) => x.id !== row.id);
    say = verb === 'remove' ? T.removed : T.unsubscribed;
    void load(view);
    void loadSubscriberCounts(cms, 'refresh');
  }

  async function subscribeAgain(row: Subscriber) {
    if (busy !== null) return;
    busy = row.id;
    rowError[row.id] = '';
    const r = await safe(() => cms.call('subscribers.add', {}, { emails: [row.email], welcome: true, source: 'manual', again: true }));
    if (gone) return;
    busy = null;
    if (!r.ok) {
      rowError[row.id] = failText(r as Fail);
      return;
    }
    say = OUTCOME_TEXT.resubscribed;
    void load(view);
    void loadSubscriberCounts(cms, 'refresh');
  }

  // ---------- adding ----------
  function openAdd() {
    mode = 'one';
    email = '';
    listText = '';
    welcomeMany = false;
    addError = '';
    askAgain = false;
    results = null;
    stopped = '';
    adding = true;
  }
  function closeAdd() {
    adding = false;
    listText = '';
    email = '';
    results = null;
  }

  async function addOne(again = false) {
    const v = email.trim();
    if (!v) return void (addError = T.noEmail);
    if (!emailOk(v)) return void (addError = T.badEmail);
    addError = '';
    sending = true;
    const r = await safe(() => cms.call('subscribers.add', {}, { emails: [v], welcome: true, source: 'manual', ...(again ? { again: true } : {}) }));
    if (gone) return;
    sending = false;
    const added = r.ok ? asAdded(r.data) : null;
    if (!r.ok || !added) return void (addError = r.ok ? T.unavailable : failText(r as Fail));
    const one = added.results[0];
    if (one?.outcome === 'unsubscribed' && !again) {
      askAgain = true;
      return;
    }
    askAgain = false;
    results = added.results;
    after();
  }

  async function addMany() {
    const emails = found.emails;
    if (!emails.length) return void (addError = T.nothingFound);
    addError = '';
    stopped = '';
    sending = true;
    sent = 0;
    sendTotal = emails.length;
    const all: AddResult[] = [];
    for (const part of chunksOf(emails, welcomeMany)) {
      const r = await safe(() => cms.call('subscribers.add', {}, { emails: part, welcome: welcomeMany, source: 'import' }));
      if (gone) return;
      const added = r.ok ? asAdded(r.data) : null;
      if (!r.ok || !added) {
        stopped = `${r.ok ? T.unavailable : failText(r as Fail)} ${sent.toLocaleString('en-US')} of ${emails.length.toLocaleString('en-US')} were sent before it stopped.`;
        break;
      }
      all.push(...added.results);
      sent += part.length;
    }
    sending = false;
    results = all;
    after();
  }

  function after() {
    void load(view);
    void loadSubscriberCounts(cms, 'refresh');
  }

  async function chooseFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return void (addError = 'That file is larger than 2 MB.');
    addError = '';
    listText = await file.text();
  }

  const leftOut = $derived((results ?? []).filter((r) => r.outcome === 'invalid' || r.outcome === 'unsubscribed' || r.outcome === 'suppressed'));
  const summary = $derived(results ? summaryOf(tally(results)) : []);

  // ---------- the owner's own copy ----------
  async function saveList() {
    if (saving) return;
    saving = true;
    failure = '';
    const all: Subscriber[] = [];
    let cursor: number | null = null;
    for (let page = 0; page < 200; page++) {
      const r = await safe(() => cms.call('subscribers.list', { status: view, limit: '100', ...(cursor ? { cursor: String(cursor) } : {}) }));
      if (gone) return;
      const list = r.ok ? asPeople(r.data) : null;
      if (!list) {
        saving = false;
        failure = r.ok ? T.unavailable : failText(r as Fail);
        return;
      }
      all.push(...list.rows);
      cursor = list.next;
      if (!cursor) break;
    }
    const name = `${$currentSite?.id ?? 'website'}-subscribers-${view}-${new Date().toISOString().slice(0, 10)}.csv`;
    const done = await cms.saveText(name, csvOf(all)).catch(() => null);
    if (gone) return;
    saving = false;
    if (done && (done as { saved?: boolean }).saved) say = T.saved;
  }

  const total = $derived(counts?.active ?? ($subscriberCounts.state === 'ok' ? $subscriberCounts.total : null));
  const emptyText = $derived(q.trim() ? T.emptyFound : view === 'pending' ? T.emptyPending : view === 'unsubscribed' ? T.emptyGone : '');
</script>

<div class="sb-page">
  <PageHeader title={T.title}>
    {#snippet actions()}
      <Button variant="secondary" icon="download" disabled={saving || off || loading} onclick={saveList}>{T.export}</Button>
      <Button variant="primary" icon="plus" disabled={off} onclick={openAdd} data-testid="sub-add">{T.add}</Button>
    {/snippet}
  </PageHeader>

  {#if total !== null && !off}
    <section class="hero card" aria-label="Total">
      <p class="figure" data-testid="sub-total">{total.toLocaleString('en-US')}</p>
      <p class="cap">{total === 1 ? 'person receives your updates' : 'people receive your updates'}</p>
      {#if newMarks > 0}<p class="fresh" data-testid="sub-fresh"><span class="pill">+{newMarks.toLocaleString('en-US')}</span> since you last looked</p>{/if}
    </section>
  {/if}

  {#if !off}
    <div class="bar">
      <nav class="tabs" aria-label="Subscriber lists">
        {#each VIEWS as v (v.id)}
          <button type="button" class="tab" aria-current={view === v.id ? 'page' : undefined} onclick={() => pick(v.id)} data-testid="sub-tab-{v.id}">
            {v.label}{#if counts}<span class="n">{counts[v.id].toLocaleString('en-US')}</span>{/if}
          </button>
        {/each}
      </nav>
      <label class="search">
        <span class="visually-hidden">{T.search}</span>
        <Icon name="search" size={16} />
        <input type="search" placeholder={T.search} bind:value={q} oninput={search} maxlength="100" autocomplete="off" spellcheck="false" data-testid="sub-search" />
      </label>
    </div>
  {/if}

  <p class="visually-hidden" role="status" aria-live="polite" data-testid="sub-say">{say}</p>

  {#if loading && rows.length === 0}
    <p class="line" role="status"><Loader label="Loading subscribers" size="sm" inline /></p>
  {:else if off}
    <section class="card empty" data-testid="sub-off">
      <h2><Icon name="info" size={18} />{T.off}</h2>
      <p class="muted">{T.offLine}</p>
    </section>
  {:else if failure}
    <div class="fail" role="alert">
      <p class="line err">{failure}</p>
      <div><Button variant="secondary" icon="refresh-cw" onclick={() => load(view)}>{T.retry}</Button></div>
    </div>
  {:else if rows.length === 0}
    <section class="card empty" data-testid="sub-empty">
      {#if emptyText}
        <p class="none">{emptyText}</p>
      {:else}
        <h2>{T.empty}</h2>
        <p class="muted">{T.emptyLine}</p>
        <div><Button variant="primary" icon="plus" onclick={openAdd}>{T.add}</Button></div>
      {/if}
    </section>
  {:else}
    <ul class="list card" aria-label={VIEWS.find((v) => v.id === view)?.label} data-testid="sub-list">
      {#each rows as row (row.id)}
        <li class="row" data-testid="sub-{row.id}">
          <span class="who">
            <span class="mail">{row.email}</span>
            {#if isNew(row)}<span class="chip new">{T.isNew}</span>{/if}
            {#if row.source !== 'site'}<span class="chip">{T.byHand}</span>{/if}
          </span>
          <span class="when">{joined(view === 'unsubscribed' ? (row.unsubscribedAt ?? row.at) : (row.confirmedAt ?? row.at))}</span>
          <span class="acts">
            {#if row.status === 'unsubscribed'}
              <Button size="sm" variant="ghost" disabled={busy !== null} onclick={() => subscribeAgain(row)}>{T.again}</Button>
            {:else}
              <Button size="sm" variant="ghost" disabled={busy !== null} aria-label="{T.unsubscribe} {row.email}" onclick={() => act(row, 'unsubscribe')}>{T.unsubscribe}</Button>
            {/if}
            <Button size="sm" variant="ghost" icon="trash-2" disabled={busy !== null} aria-label="{T.remove} {row.email}" onclick={() => (confirmRemove = row)} />
          </span>
          {#if rowError[row.id]}<p class="field-error" role="alert">{rowError[row.id]}</p>{/if}
        </li>
      {/each}
    </ul>
    {#if next}
      <div class="more"><Button variant="secondary" disabled={more} onclick={() => load(view, next ?? undefined)}>{T.more}</Button></div>
    {/if}
  {/if}
</div>

{#if confirmRemove}
  <ConfirmDialog title={T.removeAsk} text="{confirmRemove.email}. {T.removeBody}" confirmLabel={T.remove}
    onConfirm={() => { const row = confirmRemove; confirmRemove = null; if (row) void act(row, 'remove'); }} onCancel={() => (confirmRemove = null)} />
{/if}

{#if adding}
  <Dialog bind:this={dlg} title={T.add} onCancel={closeAdd} canCancel={() => !sending} class="sb-add">
    {#if results}
      <div class="done" data-testid="sub-result">
        {#each summary as line (line)}<p class="sum">{line}</p>{/each}
        {#if stopped}<p class="field-error" role="alert">{stopped}</p>{/if}
        {#if leftOut.length}
          <ul class="left" aria-label="Left out">
            {#each leftOut.slice(0, 200) as r, i (i)}<li><span class="mail">{r.email}</span><span class="why">{OUTCOME_TEXT[r.outcome]}</span></li>{/each}
          </ul>
        {/if}
      </div>
    {:else}
      <div class="seg" role="tablist" aria-label="How many">
        <button type="button" role="tab" aria-selected={mode === 'one'} class:on={mode === 'one'} disabled={sending} onclick={() => { mode = 'one'; addError = ''; }}>{T.one}</button>
        <button type="button" role="tab" aria-selected={mode === 'many'} class:on={mode === 'many'} disabled={sending} onclick={() => { mode = 'many'; addError = ''; askAgain = false; }} data-testid="sub-mode-many">{T.many}</button>
      </div>
      {#if mode === 'one'}
        <label class="field"><span>{T.emailLabel}</span>
          <input type="email" bind:value={email} disabled={sending} autocomplete="off" spellcheck="false" maxlength="254" aria-invalid={addError ? 'true' : undefined}
            onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addOne(); } }} oninput={() => (askAgain = false)} data-testid="sub-email" />
        </label>
        <p class="note">{T.welcomeOne}</p>
        {#if askAgain}<p class="ask" role="alert">{T.wasUnsubscribed}</p>{/if}
      {:else}
        <label class="field"><span>{T.listLabel}</span>
          <textarea rows="7" bind:value={listText} disabled={sending} spellcheck="false" placeholder={T.listHint} data-testid="sub-list-text"></textarea>
        </label>
        <div class="pickrow">
          <input bind:this={fileInput} type="file" accept=".csv,.txt,text/csv,text/plain" class="visually-hidden" tabindex="-1" onchange={chooseFile} />
          <Button size="sm" variant="secondary" icon="upload" disabled={sending} onclick={() => fileInput?.click()}>{T.choose}</Button>
          <span class="count" data-testid="sub-found">
            {found.emails.length.toLocaleString('en-US')} {found.emails.length === 1 ? 'address' : 'addresses'}{#if found.repeats}{' · '}{found.repeats.toLocaleString('en-US')} repeated{/if}{#if found.invalid.length}{' · '}{found.invalid.length.toLocaleString('en-US')} not usable{/if}
          </span>
        </div>
        {#if found.over}<p class="note">{T.tooMany}</p>{/if}
        <label class="check"><input type="checkbox" bind:checked={welcomeMany} disabled={sending} /><span>{T.welcomeMany}</span></label>
        {#if sending}
          <div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax={sendTotal} aria-valuenow={sent} aria-label="Adding"><span style="transform: scaleX({sendTotal ? sent / sendTotal : 0})"></span></div>
          <p class="note">{sent.toLocaleString('en-US')} of {sendTotal.toLocaleString('en-US')}</p>
        {/if}
      {/if}
      <p class="consent">{T.consent}</p>
      {#if addError}<p class="field-error" role="alert">{addError}</p>{/if}
    {/if}
    {#snippet actions()}
      {#if results}
        <Button variant="primary" onclick={() => dlg?.close(true)} data-testid="sub-done">{T.done}</Button>
      {:else}
        <Button variant="secondary" disabled={sending} onclick={() => dlg?.close(true)}>Cancel</Button>
        {#if mode === 'one'}
          <Button variant="primary" disabled={sending} onclick={() => addOne(askAgain)} data-testid="sub-submit">{askAgain ? T.again : T.subscribe}</Button>
        {:else}
          <Button variant="primary" disabled={sending || found.emails.length === 0} onclick={addMany} data-testid="sub-submit">{T.subscribeAll}</Button>
        {/if}
      {/if}
    {/snippet}
  </Dialog>
{/if}

<style>
  .sb-page { display: grid; gap: 1.25rem; max-width: 56rem; }
  .sb-page > :global(.ph) { margin-bottom: 0; }
  .hero { display: grid; gap: 0.125rem; padding: 1.5rem 1.75rem; }
  .figure { margin: 0; font-family: var(--font-display); font-size: var(--fs-figure, 3.25rem); line-height: 1; font-weight: 500; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .cap { margin: 0.375rem 0 0; color: var(--t-text-muted); }
  .fresh { margin: 0.75rem 0 0; display: flex; align-items: center; gap: 0.5rem; font-size: 0.875rem; color: var(--t-text-muted); }
  .pill { padding: 0.125rem 0.5rem; border-radius: 999px; font-weight: 600; color: var(--t-ok); background: var(--t-ok-bg); }
  .bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .tab {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; padding: 0.5rem 1rem; border-radius: 999px;
    border: 1px solid var(--t-hairline); background: var(--t-surface-strong); color: var(--t-text); font: inherit; font-weight: 500; cursor: pointer;
  }
  .tab:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .tab[aria-current='page'] { background: var(--t-accent-fill); color: var(--t-accent-text); border-color: transparent; }
  .n { font-size: 0.8125rem; font-weight: 500; font-variant-numeric: tabular-nums; }
  .search { position: relative; display: inline-flex; color: var(--t-text-muted); }
  .search :global(svg) { position: absolute; left: 0.875rem; top: 50%; translate: 0 -50%; pointer-events: none; }
  .search input { width: 17rem; min-height: 2.75rem; padding: 0 1rem 0 2.5rem; border: 1px solid var(--t-border); border-radius: 999px; background: var(--t-surface-strong); color: var(--t-text); font: inherit; }
  .search input:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .sb-page .list.card { list-style: none; margin: 0; padding: 0.25rem 0; }
  .row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 0.75rem 1rem; min-height: 3.5rem; padding: 0.375rem 0.75rem 0.375rem 1.25rem; }
  .row + .row { border-top: 1px solid var(--t-hairline); }
  .row .field-error { grid-column: 1 / -1; margin: 0; }
  @media (prefers-reduced-motion: no-preference) {
    .row { animation: sb-in var(--dur-enter) var(--ease) backwards; animation-delay: calc((min(sibling-index(), 12) - 1) * 18ms); }
    .figure { animation: sb-in 420ms var(--ease) backwards; }
    .prog span { transition: transform var(--dur-enter) var(--ease-move); }
  }
  @keyframes sb-in { from { opacity: 0; transform: translateY(6px); } }
  .who { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; min-width: 0; }
  .mail { overflow-wrap: anywhere; font-weight: 500; }
  .chip { display: inline-flex; padding: 0.0625rem 0.5rem; border-radius: 999px; font-size: 0.75rem; font-weight: 500; color: var(--t-text-muted); border: 1px solid var(--t-hairline); }
  .chip.new { color: var(--t-ok); background: var(--t-ok-bg); border-color: transparent; }
  .when { color: var(--t-text-muted); font-size: 0.8125rem; white-space: nowrap; }
  .acts { display: inline-flex; align-items: center; gap: 0.25rem; }
  .acts :global(.ui-btn) { min-height: 2.75rem; min-width: 2.75rem; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.5rem; }
  .empty { display: grid; gap: 0.5rem; justify-items: start; }
  .empty h2 { margin: 0; display: flex; align-items: center; gap: 0.5rem; }
  .none { margin: 0; font-weight: 500; }
  .more { display: flex; justify-content: center; }
  @media (max-width: 40rem) {
    .row { grid-template-columns: minmax(0, 1fr) auto; }
    .when { grid-column: 1; grid-row: 2; }
    .acts { grid-column: 2; grid-row: 1 / span 2; }
    .search, .search input { width: 100%; }
  }

  /* the add dialog */
  :global(.sb-add) { width: min(32rem, calc(100vw - 2rem)); }
  .seg { display: grid; grid-template-columns: 1fr 1fr; gap: 0.25rem; padding: 0.25rem; margin-bottom: 1rem; border-radius: var(--radius); background: var(--t-hover); }
  .seg button { min-height: 2.5rem; border: 0; border-radius: var(--radius-sm); background: none; color: var(--t-text-muted); font: inherit; font-weight: 500; cursor: pointer; }
  .seg button.on { color: var(--t-text); background: var(--t-surface-strong); box-shadow: var(--shadow-rest); }
  .seg button:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .field { display: grid; gap: 0.375rem; font-weight: 500; }
  .field input, .field textarea { width: 100%; font-weight: 400; }
  .field textarea { resize: vertical; min-height: 8rem; }
  .note, .consent { margin: 0.5rem 0 0; color: var(--t-text-muted); font-size: 0.875rem; }
  .consent { margin-top: 1rem; }
  .ask { margin: 0.75rem 0 0; font-weight: 500; }
  .pickrow { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; margin-top: 0.625rem; }
  .count { color: var(--t-text-muted); font-size: 0.875rem; font-variant-numeric: tabular-nums; }
  .check { display: flex; align-items: center; gap: 0.625rem; min-height: 2.75rem; margin-top: 0.5rem; cursor: pointer; }
  .check input { width: 1.125rem; height: 1.125rem; min-height: 0; accent-color: var(--t-accent); }
  .prog { height: 6px; margin-top: 0.75rem; border-radius: 999px; background: var(--t-hover); overflow: hidden; }
  .prog span { display: block; height: 100%; background: var(--t-accent); transform-origin: left; }
  .done { display: grid; gap: 0.375rem; }
  .sum { margin: 0; }
  .sum:first-child { font-family: var(--font-display); font-size: 1.375rem; line-height: 1.25; }
  .left { list-style: none; margin: 0.75rem 0 0; padding: 0; max-height: 12rem; overflow: auto; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); }
  .left li { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.25rem 1rem; padding: 0.5rem 0.75rem; font-size: 0.875rem; }
  .left li + li { border-top: 1px solid var(--t-hairline); }
  .why { color: var(--t-text-muted); }
</style>
