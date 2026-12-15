<script lang="ts">
  // Settings > Connections (owner only; the server refuses everyone else too). The keys the server uses, grouped by what they are
  // for: where each comes from (set in the app, set on the server, not set), the last 4 characters of a token, who changed it and
  // when. A value is never shown again after it is saved and never comes back from the server. Change, Test, Restore previous and
  // Remove open the dialog (screens/ConnectionDialog.svelte), which asks for the authenticator one-time password (OTP) and tests a
  // new value before it is saved. The keys that stay on the server are listed with one honest sentence.
  import { onMount, onDestroy, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { syncState } from '../lib/stores';
  import {
    GROUPS, LABEL, HELP, KEPT_LABEL, CONN_TEXT, asConnections, statusOf, hintText, changedText, stepUpLeft, outcomeOf, describeTest,
    type Connections, type SecretRow, type PlainRow, type TestView, type Action, type Target,
  } from '../lib/connections';
  import type { SecretName, PlainName } from '../../shared/vault';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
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
  <PageHeader eyebrow="Configuration" title="Settings" subtitle="The keys and settings the server uses. Only you can see and change them." />

  <p class="status" role="status" data-testid="settings-status">{status}</p>

  {#if loading || ($waitShown && !loadError)}
    <section class="card" aria-label="Connections">
      <Loader label="Loading connections…" shown={$waitShown} />
    </section>
  {:else if loadError || !list}
    <section class="card" aria-label="Connections">
      <p class="form-error" role="alert">{loadError || CONN_TEXT.loadFailed}</p>
      <div class="actions tight"><Button variant="secondary" onclick={load}>Try again</Button></div>
    </section>
  {:else}
    <section aria-labelledby="conn-title">
      <h2 id="conn-title" class="section-label">Connections</h2>
      <p class="intro">
        A change asks for your authenticator one-time password (OTP), is tested first and is emailed to you.
        A value is never shown again after it is saved. For a long token the app shows only its last 4 characters.
        <span class="open" class:on={!!left} data-testid="step-state"><Icon name={left ? 'lock-open' : 'lock-keyhole'} size={15} />{left ? `Changes are open. ${left.text}` : 'Changes ask for an authenticator OTP.'}</span>
      </p>

      {#if !list.vaultReadable}
        <p class="bad unread" role="alert" data-testid="vault-unreadable"><Icon name="circle-alert" size={15} />{CONN_TEXT.vaultUnreadable}</p>
      {/if}

      <div class="groups" use:reveal={{ off: !rise.take() }}>
        {#each GROUPS as g (g.id)}
          <section class="card group" aria-labelledby="g-{g.id}">
            <h3 id="g-{g.id}">{g.title}</h3>
            <p class="gtext">{g.text}</p>
            <ul class="rows">
              {#each g.secrets as n (n)}
                {@const r = secretOf(n)}
                {@const st = statusOf(r)}
                {@const t = tests[n]}
                <li class="row" data-testid="row-{n}" data-source={r.source}>
                  <div class="top">
                    <h4 id="row-{n}" tabindex="-1">{LABEL[n]}</h4>
                    <span class="chip {st.tone}"><Icon name={st.tone === 'app' ? 'circle-check' : st.tone === 'server' ? 'info' : 'minus'} size={14} />{st.text}</span>
                  </div>
                  <p class="meta"><span class="name">{n}</span>{#if hintText(r.hint)}<span>{hintText(r.hint)}</span>{/if}{#if changedText(r)}<span>{changedText(r)}</span>{/if}</p>
                  <p class="help">{HELP[n]}</p>
                  {#if r.forced}<p class="warn"><Icon name="circle-alert" size={15} />Saved without a passing test.</p>{/if}
                  {#if r.unreadable}<p class="bad"><Icon name="circle-alert" size={15} />The saved value cannot be opened. Set it again.</p>{/if}
                  <div class="acts">
                    <Button size="sm" variant="secondary" onclick={() => show('change', { kind: 'secret', name: n })}>{r.source === 'vault' ? 'Change' : 'Set'}<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {#if r.set}
                      <Button size="sm" variant="secondary" disabled={!!testing} onclick={() => test(n)}>Test<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {/if}
                    {#if r.canRestore}
                      <Button size="sm" variant="secondary" onclick={() => show('restore', { kind: 'secret', name: n })}>Restore previous<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {/if}
                    {#if r.source === 'vault'}
                      <Button size="sm" variant="secondary" onclick={() => show('remove', { kind: 'secret', name: n })}>Remove<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {/if}
                  </div>
                  {#if testing === n}
                    <Loader label="Testing {LABEL[n]}…" size="sm" inline />
                  {:else if t}
                    <div class="test" role="status" data-testid="test-{n}">
                      {#if 'error' in t}
                        <p class="bad"><Icon name="circle-alert" size={15} />{t.error}</p>
                      {:else}
                        <p class={t.view.kind === 'failed' ? 'bad' : t.view.kind === 'pending' ? 'warn' : 'good'}>
                          <Icon name={t.view.kind === 'failed' ? 'circle-alert' : t.view.kind === 'pending' ? 'info' : 'circle-check'} size={15} />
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
                {@const st = statusOf(r)}
                <li class="row" data-testid="row-{n}" data-source={r.source}>
                  <div class="top">
                    <h4 id="row-{n}" tabindex="-1">{LABEL[n]}</h4>
                    <span class="chip {st.tone}"><Icon name={st.tone === 'app' ? 'circle-check' : st.tone === 'server' ? 'info' : 'minus'} size={14} />{st.text}</span>
                  </div>
                  <p class="meta"><span class="name">{n}</span>{#if changedText(r)}<span>{changedText(r)}</span>{/if}</p>
                  <p class="help">{HELP[n]}</p>
                  {#if r.set}<p class="val" data-testid="value-{n}">{r.value}</p>{/if}
                  <div class="acts">
                    <Button size="sm" variant="secondary" onclick={() => show('change', { kind: 'plain', name: n })}>{r.source === 'vault' ? 'Change' : 'Set'}<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {#if r.source === 'vault'}
                      <Button size="sm" variant="secondary" onclick={() => show('remove', { kind: 'plain', name: n })}>Remove<span class="visually-hidden"> {LABEL[n]}</span></Button>
                    {/if}
                  </div>
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
    </section>

    <section class="card kept" aria-labelledby="kept-title" data-testid="kept">
      <h2 id="kept-title">Kept on the server</h2>
      <p class="gtext">These stay on the server. They are the base of the sign-in and of the link to GitHub, so they cannot be seen or changed from the app. Change them in Cloudflare, with the steps in the server&rsquo;s README.</p>
      <ul class="kept-list">
        {#each list.kept as k (k)}<li><span>{KEPT_LABEL[k] ?? k}</span><span class="name">{k}</span></li>{/each}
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
  .settings { display: grid; gap: 1.5rem; max-width: 76rem; container: settings / inline-size; }
  .settings > :global(.ph) { margin-bottom: 0; }
  .status { margin: 0; min-height: 1.25rem; }
  .status:empty { display: none; }
  .settings h2.section-label {
    display: flex; align-items: center; gap: 0.75rem; margin: 0 0 0.5rem; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.1em;
    text-transform: uppercase; color: var(--t-text-muted);
  }
  .settings h2.section-label::after { content: ''; flex: 1; height: 1px; background: var(--t-hairline); }
  .intro { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem 1.25rem; margin: 0 0 1rem; color: var(--t-text-muted); font-size: 0.9rem; }
  .open { display: inline-flex; align-items: center; gap: 0.4rem; font-weight: 600; color: var(--t-text); }
  .open.on { color: var(--t-ok); }
  .groups { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.25rem; align-items: start; }
  @container settings (max-width: 56rem) { .groups { grid-template-columns: 1fr; } }
  .group { display: grid; gap: 0.5rem; }
  .group h3 { margin: 0; font-size: 1.1rem; }
  .gtext { margin: 0; color: var(--t-text-muted); font-size: 0.9rem; }
  .rows { margin: 0.5rem 0 0; padding: 0; list-style: none; display: grid; }
  .row { display: grid; gap: 0.3rem; padding: 0.9rem 0; border-top: 1px solid var(--t-hairline); }
  .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.35rem 0.75rem; }
  .row h4 { margin: 0; font-size: 1rem; line-height: 1.3; }
  .row h4:focus { outline: none; }
  .chip { display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.1rem 0.55rem; border-radius: 999px; font-size: 0.8125rem; font-weight: 600; border: 1px solid var(--t-hairline); color: var(--t-text-muted); }
  .chip.app { color: var(--t-ok); }
  .chip.server { color: var(--t-text); }
  .meta { display: flex; flex-wrap: wrap; gap: 0.1rem 0.9rem; margin: 0; font-size: 0.8125rem; color: var(--t-text-muted); }
  .name { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.78rem; overflow-wrap: anywhere; }
  .help { margin: 0; font-size: 0.875rem; color: var(--t-text); }
  .val { margin: 0.1rem 0 0; font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: 0.875rem; overflow-wrap: anywhere; color: var(--t-text); }
  .warn, .bad, .good { display: flex; align-items: flex-start; gap: 0.4rem; margin: 0.1rem 0 0; font-size: 0.875rem; font-weight: 600; }
  .warn { color: var(--t-warn); }
  .bad { color: var(--t-danger); }
  .good { color: var(--t-ok); }
  .warn :global(.icon), .bad :global(.icon), .good :global(.icon) { margin-top: 0.15rem; flex: none; }
  .unread { margin: 0 0 1rem; }
  .acts { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.4rem; }
  .acts :global(.ui-btn) { min-height: 2.75rem; }
  .test { display: grid; gap: 0.15rem; margin-top: 0.3rem; }
  .line { margin: 0 0 0 1.55rem; font-size: 0.875rem; color: var(--t-text); overflow-wrap: anywhere; }
  .kept h2 { margin: 0 0 0.35rem; }
  .kept-list { display: flex; flex-wrap: wrap; gap: 0.5rem 1.25rem; margin: 0.75rem 0 0; padding: 0; list-style: none; }
  .kept-list li { display: grid; gap: 0.1rem; }
  .kept-list li > span:first-child { font-weight: 600; font-size: 0.9rem; }
  .actions.tight { margin-top: 0.75rem; }
</style>
