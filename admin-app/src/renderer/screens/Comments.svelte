<script lang="ts">
  // Comments from the website (Phase C; owner and admin, the server refuses everyone else too). Three tabs: Waiting for approval,
  // Questions to answer, All. A row shows the post, a status chip with the reason it was held, the time and the first part of the
  // text; the buttons approve, mark as spam, delete (after a question that names the post) or reply as the team. The commenter's
  // name and address are never sent to the app. After any action the main process is asked for the new counts (bell, sidebar).
  import { onMount, onDestroy } from 'svelte';
  import { siteCms, safe } from '../lib/cms';
  import { SITE_ORIGIN } from '../lib/publish';
  import { currentSite } from '../lib/sites';
  import {
    COMMENT_TEXT as T, VIEWS, REPLY_MAX, asList, ago, checkReply, failureText, isOff, leavesView, doneText, waiting,
    type CommentRow, type CommentView, type Fail,
  } from '../lib/comments';
  import { commentCounts, loadCommentCounts } from '../lib/commentStore';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();

  type Verb = 'approve' | 'spam' | 'delete';
  let view = $state<CommentView>('pending');
  let rows = $state<CommentRow[]>([]);
  let next = $state<number | null>(null);
  let loading = $state(true);
  let more = $state(false);
  let failure = $state('');
  let off = $state(false);
  let busy = $state<number | null>(null);
  let leaving = $state<Set<number>>(new Set());
  let rowError = $state<Record<number, string>>({});
  let replyFor = $state<number | null>(null);
  let replyText = $state('');
  let replyError = $state('');
  let confirmDelete = $state<CommentRow | null>(null);
  let say = $state('');
  let gone = false;
  let seq = 0;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  onDestroy(() => {
    gone = true;
    rows = [];
    replyText = '';
  });

  async function load(v: CommentView, cursor?: number) {
    const mine = ++seq;
    if (cursor === undefined) {
      loading = true;
      rows = [];
      next = null;
    } else more = true;
    failure = '';
    const r = await safe(() => cms.call('comments.list', { status: v, ...(cursor ? { cursor } : {}) }));
    if (gone || mine !== seq) return;
    loading = false;
    more = false;
    if (!r.ok) {
      if (isOff(r)) off = true;
      else failure = failureText(r);
      return;
    }
    off = false;
    const list = asList(r.data);
    if (!list) {
      failure = T.unavailable;
      return;
    }
    rows = cursor === undefined ? list.rows : [...rows, ...list.rows.filter((x) => !rows.some((y) => y.id === x.id))];
    next = list.next;
    // a row already acted on stays gone if the list is read again
  }

  onMount(() => void load(view));

  function pick(v: CommentView) {
    if (v === view) return;
    view = v;
    replyFor = null;
    void load(v);
  }

  const counts = $derived($commentCounts);
  const badge = (v: CommentView): number => (v === 'pending' ? counts.pending : v === 'needs_reply' ? counts.needsReply : 0);

  function drop(id: number) {
    const done = () => {
      rows = rows.filter((r) => r.id !== id);
      const s = new Set(leaving);
      s.delete(id);
      leaving = s;
    };
    if (reduced) return done();
    leaving = new Set(leaving).add(id);
    setTimeout(() => !gone && done(), 220);
  }

  async function act(row: CommentRow, verb: Verb) {
    if (busy !== null) return;
    busy = row.id;
    rowError[row.id] = '';
    const r = await safe(() => cms.call(`comments.${verb}`, { id: row.id }, { slug: row.slug }));
    if (gone) return;
    busy = null;
    if (!r.ok) {
      if ((r as Fail).error === 'not_found' || (r as Fail).error === 'comment_deleted') {
        rowError[row.id] = failureText(r as Fail);
        drop(row.id);
      } else rowError[row.id] = failureText(r as Fail);
      void loadCommentCounts(cms, true);
      return;
    }
    say = `${doneText(verb)} ${row.postTitle || row.slug}`;
    if (leavesView(view, verb)) drop(row.id);
    else rows = rows.map((x) => (x.id === row.id ? { ...x, status: verb === 'approve' ? 'approved' : verb === 'spam' ? 'spam' : x.status } : x));
    void loadCommentCounts(cms, true);
  }

  function askDelete(row: CommentRow) {
    confirmDelete = row;
  }
  function deleted() {
    const row = confirmDelete;
    confirmDelete = null;
    if (row) void act(row, 'delete');
  }

  function startReply(row: CommentRow) {
    replyFor = row.id;
    replyText = '';
    replyError = '';
  }

  async function sendReply(row: CommentRow) {
    if (busy !== null) return;
    const ok = checkReply(replyText);
    if ('error' in ok) {
      replyError = ok.error;
      return;
    }
    busy = row.id;
    replyError = '';
    const r = await safe(() => cms.call('comments.reply', { id: row.id }, { body: ok.text }));
    if (gone) return;
    busy = null;
    if (!r.ok) {
      replyError = (r as Fail).error === 'invalid' ? ((r as Fail).fields?.body as string | undefined) ?? failureText(r as Fail) : failureText(r as Fail);
      return;
    }
    replyFor = null;
    replyText = '';
    say = `${T.replySent} ${row.postTitle || row.slug}`;
    if (leavesView(view, 'reply')) drop(row.id);
    else rows = rows.map((x) => (x.id === row.id ? { ...x, needsReply: false } : x));
    void loadCommentCounts(cms, true);
  }

  function openPost(row: CommentRow) {
    if (row.postPath) window.open(`${$currentSite?.origin ?? SITE_ORIGIN}${row.postPath}`, '_blank', 'noopener,noreferrer');
  }

  const chip = (r: CommentRow): { text: string; tone: 'warn' | 'ok' | 'bad' | 'muted' } =>
    r.status === 'pending' ? { text: 'Waiting', tone: 'warn' } : r.status === 'approved' ? { text: 'Published', tone: 'ok' } : r.status === 'spam' ? { text: 'Spam', tone: 'bad' } : { text: 'Deleted', tone: 'muted' };
</script>

<div class="cm-page">
  <PageHeader title={T.title} subtitle={T.subtitle} />

  <nav class="tabs" aria-label="Comment lists">
    {#each VIEWS as v (v)}
      <button type="button" class="tab" aria-current={view === v ? 'page' : undefined} onclick={() => pick(v)} data-testid="tab-{v}">
        {T.tabs[v]}{#if badge(v) > 0}<span class="n" aria-hidden="true">{badge(v)}</span><span class="visually-hidden"> ({badge(v)})</span>{/if}
      </button>
    {/each}
  </nav>

  <p class="visually-hidden" role="status" aria-live="polite" data-testid="comments-say">{say}</p>

  {#if loading}
    <p class="line" role="status"><Loader label={T.loading} size="sm" inline /></p>
  {:else if off}
    <section class="card empty" data-testid="comments-off">
      <h2><Icon name="info" size={18} />{T.off}</h2>
      <p class="muted">{T.offHelp}</p>
    </section>
  {:else if failure}
    <div class="fail" role="alert">
      <p class="line err">{failure}</p>
      <div><Button variant="secondary" icon="refresh-cw" onclick={() => load(view)}>{T.retry}</Button></div>
    </div>
  {:else if rows.length === 0}
    <section class="card empty" data-testid="comments-empty">
      <p class="none"><Icon name="circle-check" size={18} />{T.empty[view]}</p>
    </section>
  {:else}
    <ul class="list" aria-label={T.tabs[view]} data-testid="comments-list">
      {#each rows as row (row.id)}
        {@const c = chip(row)}
        <li class="row card" class:leaving={leaving.has(row.id)} data-testid="comment-{row.id}">
          <div class="top">
            <span class="chip {c.tone}">{c.text}</span>
            {#each row.reasons as why (why)}<span class="chip why">{why}</span>{/each}
            {#if row.needsReply}<span class="chip ask">{T.needsReplyChip}</span>{/if}
            {#if row.isReply}<span class="chip muted">Reply</span>{/if}
            <span class="when">{ago(row.at)}</span>
          </div>
          <p class="post">
            {#if row.postPath}
              <button type="button" class="link" onclick={() => openPost(row)} aria-label="{T.openPost}: {row.postTitle || row.slug}">{row.postTitle || row.slug}<Icon name="external-link" size={16} /></button>
            {:else}{row.postTitle || row.slug}{/if}
          </p>
          <p class="text">{row.excerpt}</p>
          {#if rowError[row.id]}<p class="field-error" role="alert">{rowError[row.id]}</p>{/if}
          <div class="acts">
            {#if row.status !== 'approved' && row.status !== 'deleted'}
              <Button size="sm" variant="primary" icon="check" disabled={busy !== null} onclick={() => act(row, 'approve')}>{T.approve}</Button>
            {/if}
            {#if row.status !== 'spam' && row.status !== 'deleted'}
              <Button size="sm" variant="secondary" icon="ban" disabled={busy !== null} onclick={() => act(row, 'spam')}>{T.spam}</Button>
            {/if}
            {#if row.status === 'approved' && !row.isReply}
              <Button size="sm" variant="secondary" icon="reply" disabled={busy !== null} aria-expanded={replyFor === row.id} onclick={() => (replyFor === row.id ? (replyFor = null) : startReply(row))}>{T.reply}</Button>
            {/if}
            {#if row.status !== 'deleted'}
              <Button size="sm" variant="ghost" icon="trash-2" disabled={busy !== null} onclick={() => askDelete(row)}>{T.delete}</Button>
            {/if}
          </div>
          {#if replyFor === row.id}
            <div class="reply">
              <label for="reply-{row.id}">{T.replyLabel}</label>
              <textarea id="reply-{row.id}" rows="3" bind:value={replyText} aria-invalid={replyError ? 'true' : undefined} aria-describedby="reply-{row.id}-n" data-testid="reply-text"></textarea>
              <div class="reply-foot">
                <span id="reply-{row.id}-n" class="muted" class:over={[...replyText].length > REPLY_MAX}>{[...replyText].length} / {REPLY_MAX}</span>
                <span class="reply-btns">
                  <Button size="sm" variant="ghost" onclick={() => (replyFor = null)}>{T.cancel}</Button>
                  <Button size="sm" variant="primary" icon="send" disabled={busy !== null} onclick={() => sendReply(row)}>{T.sendReply}</Button>
                </span>
              </div>
              {#if replyError}<p class="field-error" role="alert">{replyError}</p>{/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
    {#if next}
      <div class="more"><Button variant="secondary" disabled={more} onclick={() => load(view, next ?? undefined)}>{more ? T.loadingMore : T.more}</Button></div>
    {/if}
  {/if}
</div>

{#if confirmDelete}
  <ConfirmDialog title="Delete this comment?" text={`This removes the comment on "${confirmDelete.postTitle || confirmDelete.slug}" from the website. It cannot be undone.`} confirmLabel="Delete" onConfirm={deleted} onCancel={() => (confirmDelete = null)} />
{/if}

<style>
  .cm-page { display: grid; gap: 1.25rem; max-width: 56rem; }
  .cm-page > :global(.ph) { margin-bottom: 0; }
  .tabs { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .tab {
    display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; padding: 0.5rem 1rem; border-radius: 999px;
    border: 1px solid var(--t-hairline); background: var(--t-surface-strong); color: var(--t-text); font: inherit; font-weight: 500; cursor: pointer;
  }
  .tab:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .tab[aria-current='page'] { background: var(--t-accent-fill); color: var(--t-accent-text); border-color: transparent; }
  .n { min-width: 1.25rem; padding: 0 0.25rem; border-radius: 999px; font-size: 0.75rem; font-weight: 500; text-align: center; background: var(--t-danger-fill); color: var(--t-danger-fill-text); }
  .list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.75rem; }
  .row { display: grid; gap: 0.5rem; padding: 1rem 1.25rem; transition: opacity 0.2s ease, transform 0.2s ease; }
  .row.leaving { opacity: 0; transform: translateX(14px); pointer-events: none; }
  @media (prefers-reduced-motion: no-preference) {
    .row { animation: cm-in 0.28s ease-out backwards; }
  }
  @keyframes cm-in { from { opacity: 0; transform: translateY(8px); } }
  .top { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  .chip { display: inline-flex; padding: 0.125rem 0.5rem; border-radius: 6px; font-size: 0.8125rem; font-weight: 500; border: 1px solid var(--t-border); color: var(--t-text); background: var(--t-surface-strong); }
  .chip.warn { color: var(--t-text); background: var(--t-danger-bg); }
  .chip.ok { color: var(--t-ok); background: var(--t-ok-bg); }
  .chip.bad { color: var(--t-danger); background: var(--t-danger-bg); }
  .chip.ask { color: var(--t-text); background: var(--t-accent-soft); }
  .chip.muted, .chip.why { color: var(--t-text-muted); }
  .when { margin-left: auto; color: var(--t-text-muted); font-size: 0.8125rem; }
  .post { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
  .link { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 2.75rem; padding: 0; border: 0; background: none; font: inherit; font-weight: 500; color: var(--t-text); text-decoration: underline; cursor: pointer; text-align: left; }
  .link:focus-visible { outline: 2px solid var(--t-focus); outline-offset: 2px; }
  .text { margin: 0; color: var(--t-text); overflow-wrap: anywhere; white-space: pre-wrap; }
  .acts { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .acts :global(.ui-btn) { min-height: 2.75rem; }
  .reply { display: grid; gap: 0.5rem; padding-top: 0.25rem; }
  .reply label { font-weight: 500; }
  .reply textarea { width: 100%; min-height: 5.5rem; resize: vertical; }
  .reply-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
  .reply-btns { display: inline-flex; gap: 0.5rem; }
  .over { color: var(--t-danger); font-weight: 500; }
  .muted { color: var(--t-text-muted); font-size: 0.875rem; }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .line.err { color: var(--err); }
  .fail { display: grid; gap: 0.5rem; }
  .empty h2 { margin: 0 0 0.5rem; display: flex; align-items: center; gap: 0.5rem; font-size: 1.125rem; }
  .none { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
  .more { display: flex; justify-content: center; }
</style>
