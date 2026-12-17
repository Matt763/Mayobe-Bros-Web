<script lang="ts">
  // Settings > Connections (owner only; the server refuses everyone else too). The keys the server uses, grouped by what they are
  // for. A row is a name, one status word (Connected, Not set, Needs attention), a quiet line with where the value comes from, the
  // last 4 characters of a token and who changed it and when, and ONE action (Set or Change); Test, Restore previous and Remove
  // sit in the row's "more" menu. A value is never shown again after it is saved and never comes back from the server. The
  // actions open the dialog (screens/ConnectionDialog.svelte), which asks for the authenticator one-time password (OTP) and tests
  // a new value before it is saved. The keys that stay on the server are one quiet note at the end.
  import { onMount, onDestroy, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { syncState } from '../lib/stores';
  import {
    GROUPS, LABEL, KEPT_LABEL, CONN_TEXT, asConnections, statusOf, sourceText, hintText, changedText, stepUpLeft, outcomeOf, describeTest,
    type Connections, type SecretRow, type PlainRow, type TestView, type Action, type Target,
  } from '../lib/connections';
  import type { SecretName, PlainName } from '../../shared/vault';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Menu from '../ui/Menu.svelte';
  import Icon from '../ui/Icon.svelte';
  import Loader from '../ui/Loader.svelte';
  import { reveal, riseOnce } from '../lib/reveal';
  import { waitFlag } from '../lib/loading';
  import ConnectionDialog from './ConnectionDialog.svelte';

  let list = $state<Connections | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  const wait = waitFlag();
  const waitShown = wait.shown;
  $effect.pre(() => wait.set(loading));
  const rise = riseOnce();

  let now = $state(Date.now());
  let status = $state('');
  let testing = $state<string | null>(null);
  let tests = $state<Record<string, { view: TestView } | { error: string }>>({});
  let open = $state<{ id: number; action: Action; target: Target } | null>(null);
  let seq = 0;

  const secretOf = (n: SecretName): SecretRow => list!.secrets.find((s) => s.name === n)!;
  const plainOf = (n: PlainName): PlainRow => list!.settings.find((s) => s.name === n)!;
  const left = $derived(stepUpLeft(list?.stepUp ?? null, now));
  const maxOf = (n: string) => list?.maxLen[n] ?? 0;
  const joined = (...parts: string[]) => parts.filter(Boolean).join(' · ');

  // the "time left" line follows the clock, and the page notices when the 5 minutes are over
  let timer: ReturnType<typeof setInterval> | null = null;
  onMount(() => {
    timer = setInterval(() => (now = Date.now()), 10_000);
  });
  onDestroy(() => {
    if (timer) clearInterval(timer);
    list = null; // nothing stays behind on sign-out
  });

  async function load() {
    loading = true;
    const r = await safe(() => cms.call('settings.get'));
    if (!r.ok) {
      await syncState();
      loadError = outcomeOf(r).kind === 'error' ? (outcomeOf(r) as { text: string }).text : CONN_TEXT.loadFailed;
      loading = false;
      return;
    }
    const c = asConnections(r.data);
    if (!c) {
      loadError = CONN_TEXT.loadFailed;
      loading = false;
      return;
    }
    loadError = '';
    list = c;
    now = Date.now();
    loading = false;
    rise.arm();
  }
  onMount(load);

  function show(action: Action, target: Target) {
    status = '';
    open = { id: ++seq, action, target };
  }
  const currentOf = (t: Target): SecretRow | PlainRow => (t.kind === 'secret' ? secretOf(t.name) : plainOf(t.name));

  /** The change went through: the new list, a sentence, and focus back on the row (a button that was removed cannot take it). */
  function done(id: number, target: Target) {
    return async (c: Connections | null, text: string) => {
      if (open?.id === id) open = null;
      status = text;
      if (c) {
        list = c;
        now = Date.now();
      } else {
        await load();
      }
      await tick();
      document.getElementById(`row-${target.name}`)?.focus({ preventScroll: true });
    };
  }

  function stepped(until: number) {
    if (list) list = { ...list, stepUp: { until } };
    now = Date.now();
  }

  async function test(name: SecretName) {
    if (testing) return;
    status = '';
    testing = name;
    delete tests[name];
    const r = await safe(() => cms.call('settings.test', { secret: name }));
    testing = null;
    if (!r.ok) {
      await syncState();
      const o = outcomeOf(r);
      tests[name] = { error: o.kind === 'error' ? o.text : o.kind === 'failed_test' ? o.message : CONN_TEXT.generic };
      return;
    }
    const view = describeTest((r.data as { test?: unknown } | null)?.test);
    tests[name] = view ? { view } : { error: CONN_TEXT.generic };
  }
</script>

<div class="settings">
  <PageHeader title="Settings" />

  <p class="status" role="status" data-testid="settings-status">{status}</p>

  {#if loading || ($waitShown && !loadError)}
    <section class="flat group" aria-label="Connections">
      <Loader label="Loading connections" shown={$waitShown} />
    </section>
  {:else if loadError || !list}
    <section class="flat group" aria-label="Connections">
      <p class="form-error" role="alert">{loadError || CONN_TEXT.loadFailed}</p>
      <div class="actions tight"><Button variant="secondary" onclick={load}>Try again</Button></div>
    </section>
  {:else}
    <section aria-labelledby="conn-title">
      <div class="head">
        <h2 id="conn-title">Connections</h2>
        <span class="open" class:on={!!left} data-testid="step-state"><Icon name={left ? 'lock-open' : 'lock-keyhole'} size={16} />{left ? `Changes are open. ${left.text}` : 'Changes ask for an authenticator one-time password (OTP).'}</span>
      </div>

      {#if !list.vaultReadable}
        <p class="bad unread" role="alert" data-testid="vault-unreadable"><Icon name="circle-alert" size={16} />{CONN_TEXT.vaultUnreadable}</p>
      {/if}

      <div class="groups" use:reveal={{ off: !rise.take() }}>
        {#each GROUPS as g (g.id)}
          <section class="flat group" aria-labelledby="g-{g.id}">
            <div class="ghead">
              <h3 id="g-{g.id}">{g.title}</h3>
              <p class="gtext">{g.text}</p>
            </div>
            <ul class="rows">
              {#each g.secrets as n (n)}
                {@const r = secretOf(n)}
                {@const st = statusOf(r)}
                {@const t = tests[n]}
                <li class="row" data-testid="row-{n}" data-source={r.source}>
                  <div class="main">
                    <div class="id">
                      <h4 id="row-{n}" tabindex="-1" title={n}>{LABEL[n]}</h4>
                      <span class="state {st.tone}"><span class="dot" aria-hidden="true"></span>{st.text}</span>
                    </div>
                    {#if sourceText(r)}<p class="meta">{joined(sourceText(r), hintText(r.hint), changedText(r))}</p>{/if}
                    {#if r.forced}<p class="warn">Saved without a passing test.</p>{/if}
                    {#if r.unreadable}<p class="bad">The saved value cannot be opened. Set it again.</p>{/if}
                  </div>
                  <div class="acts">
                    <Button size="sm" variant="secondary" onclick={() => show('change', { kind: 'secret', name: n })}>{r.source === 'vault' ? 'Change' : 'Set'}<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {#if r.set || r.canRestore}
                      <Menu label="More actions for {LABEL[n]}">
                        {#snippet children(close)}
                          {#if r.set}
                            <button type="button" role="menuitem" disabled={!!testing} onclick={() => { close(); void test(n); }}>Test<span class="visually-hidden"> {LABEL[n]}</span></button>
                          {/if}
                          {#if r.canRestore}
                            <button type="button" role="menuitem" onclick={() => { close(); show('restore', { kind: 'secret', name: n }); }}>Restore previous<span class="visually-hidden"> {LABEL[n]}</span></button>
                          {/if}
                          {#if r.source === 'vault'}
                            <button type="button" role="menuitem" class="danger" onclick={() => { close(); show('remove', { kind: 'secret', name: n }); }}>Remove<span class="visually-hidden"> {LABEL[n]}</span></button>
                          {/if}
                        {/snippet}
                      </Menu>
                    {/if}
                  </div>
                  {#if testing === n}
                    <div class="test"><Loader label="Testing {LABEL[n]}" size="sm" inline /></div>
                  {:else if t}
                    <div class="test" role="status" data-testid="test-{n}">
                      {#if 'error' in t}
                        <p class="bad"><Icon name="circle-alert" size={16} />{t.error}</p>
                      {:else}
                        <p class={t.view.kind === 'failed' ? 'bad' : t.view.kind === 'pending' ? 'warn' : 'good'}>
                          <Icon name={t.view.kind === 'failed' ? 'circle-alert' : t.view.kind === 'pending' ? 'info' : 'circle-check'} size={16} />
                          {t.view.kind === 'passed' ? 'It works.' : t.view.kind === 'pending' ? 'Not fully checked yet.' : 'It did not pass its test.'}
                        </p>
                        {#each t.view.lines as line (line)}<p class="line">{line}</p>{/each}
                      {/if}
                    </div>
                  {/if}
                </li>
              {/each}
              {#each g.settings as n (n)}
                {@const r = plainOf(n)}
                <li class="row" data-testid="row-{n}" data-source={r.source}>
                  <div class="main">
                    <div class="id">
                      <h4 id="row-{n}" tabindex="-1" title={n}>{LABEL[n]}</h4>
                      {#if !r.set}<span class="state none"><span class="dot" aria-hidden="true"></span>Not set</span>{/if}
                    </div>
                    {#if r.set}<p class="val" data-testid="value-{n}">{r.value}</p>{/if}
                    {#if sourceText(r)}<p class="meta">{joined(sourceText(r), changedText(r))}</p>{/if}
                  </div>
                  <div class="acts">
                    <Button size="sm" variant="secondary" onclick={() => show('change', { kind: 'plain', name: n })}>{r.source === 'vault' ? 'Change' : 'Set'}<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {#if r.source === 'vault'}
                      <Menu label="More actions for {LABEL[n]}">
                        {#snippet children(close)}
                          <button type="button" role="menuitem" class="danger" onclick={() => { close(); show('remove', { kind: 'plain', name: n }); }}>Remove<span class="visually-hidden"> {LABEL[n]}</span></button>
                        {/snippet}
                      </Menu>
                    {/if}
                  </div>
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
    </section>

    <section class="kept" aria-labelledby="kept-title" data-testid="kept">
      <h2 id="kept-title">Kept on the server</h2>
      <p>These cannot be seen or changed from the app. Change them in Cloudflare, with the steps in the server&rsquo;s README.</p>
      <ul class="kept-list">
        {#each list.kept as k (k)}<li>{KEPT_LABEL[k] ?? k} <span class="name">{k}</span></li>{/each}
      </ul>
    </section>
  {/if}
</div>

{#if open && list}
  {#key open.id}
    <ConnectionDialog action={open.action} target={open.target} current={currentOf(open.target)} stepUpActive={!!left}
      maxLen={maxOf(open.target.name)} onStepUp={stepped} onDone={done(open.id, open.target)} onCancel={() => (open = null)} />
  {/key}
{/if}

<style>
  .settings { display: grid; gap: 1.5rem; max-width: 52rem; }
  .settings > :global(.ph) { margin-bottom: 0; }
  .status { margin: 0; padding: 0.5rem 0.75rem; border: 1px solid var(--t-hairline); border-radius: 8px; font-size: 0.875rem; }
  .status:empty { display: none; }
  .head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.25rem 1rem; margin-bottom: 0.75rem; }
  .head h2, .kept h2 { margin: 0; font-size: 1.0625rem; font-weight: 500; }
  .open { display: inline-flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .open.on { color: var(--t-ok); }
  .groups { display: grid; gap: 1rem; }
  .group { padding: 0; border-radius: var(--radius); }
  .ghead { display: grid; gap: 0.125rem; padding: 1rem 1.25rem; border-bottom: 1px solid var(--t-hairline); }
  .ghead h3 { margin: 0; font-size: 1rem; font-weight: 500; }
  .gtext { margin: 0; color: var(--t-text-muted); font-size: 0.8125rem; }
  .rows { margin: 0; padding: 0; list-style: none; }
  .row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 0.5rem 1rem; padding: 0.75rem 1.25rem;
    border-bottom: 1px solid var(--t-hairline);
  }
  .row:last-child { border-bottom: 0; }
  .main { display: grid; gap: 0.25rem; min-width: 0; }
  .id { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.75rem; }
  .row h4 { margin: 0; font-size: 0.9375rem; font-weight: 500; line-height: 1.3; }
  .row h4:focus { outline: none; }
  .state { display: inline-flex; align-items: center; gap: 0.375rem; font-size: 0.8125rem; color: var(--t-text-muted); }
  .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; border: 1.5px solid var(--t-text-muted); }
  .state.ok .dot { background: var(--t-ok); border-color: var(--t-ok); }
  .state.attention { color: var(--t-warn); }
  .state.attention .dot { background: var(--t-warn); border-color: var(--t-warn); }
  .meta { margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); overflow-wrap: anywhere; }
  .name { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.75rem; overflow-wrap: anywhere; }
  .val { margin: 0; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.875rem; overflow-wrap: anywhere; color: var(--t-text); }
  .warn, .bad, .good { display: flex; align-items: flex-start; gap: 0.5rem; margin: 0; font-size: 0.8125rem; }
  .warn { color: var(--t-warn); }
  .bad { color: var(--t-danger); }
  .good { color: var(--t-ok); }
  .warn :global(.icon), .bad :global(.icon), .good :global(.icon) { margin-top: 0.125rem; flex: none; }
  .unread { margin: 0 0 0.75rem; }
  .acts { display: flex; align-items: center; gap: 0.25rem; }
  .acts :global(.ui-btn) { min-height: 2.75rem; }
  .test { grid-column: 1 / -1; display: grid; gap: 0.25rem; padding-top: 0.25rem; }
  .line { margin: 0 0 0 1.5rem; font-size: 0.8125rem; color: var(--t-text); overflow-wrap: anywhere; }
  .kept { padding-top: 1rem; border-top: 1px solid var(--t-hairline); }
  .kept p { margin: 0.25rem 0 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .kept-list { display: flex; flex-wrap: wrap; gap: 0.25rem 1.25rem; margin: 0.5rem 0 0; padding: 0; list-style: none; font-size: 0.8125rem; color: var(--t-text); }
  .actions.tight { margin: 0; padding: 0 1.25rem 1rem; }
  .group > :global(.mbl-loader), .group > .form-error { margin: 1rem 1.25rem; }
  @media (max-width: 40rem) {
    .row { grid-template-columns: 1fr; }
    .acts { justify-content: flex-start; }
  }
</style>
