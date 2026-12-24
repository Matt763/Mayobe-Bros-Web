<script module lang="ts">
  import type { SectionId } from '../lib/connections';
  // The section that was open last, for as long as the app runs: memory only, nothing is stored.
  let lastSection: SectionId = 'ai';
</script>

<script lang="ts">
  // Settings (owner only; the server refuses everyone else too), in sections by purpose: AI tools, Email, Statistics, Readers and
  // what is kept on the server. The sections are tabs (Left and Right move between them). A section is a few cards; a card's row is
  // a name, one status word (Connected, Not set, Needs attention), a quiet line with where the value comes from, the last 4
  // characters of a token and who changed it and when, and ONE action (Set or Change); Test, Restore previous and Remove sit in
  // the row's "more" menu. The card of an AI service (Claude, OpenAI, Gemini) says at a glance whether it is On or Not set up,
  // and shows Test next to its key: saving the key is what switches its tools on. A plain setting with a default (the models, who
  // can use the AI tools) shows that default as the value in use. A value of a key is never shown again after it is saved and
  // never comes back from the server. The actions open the dialog (screens/ConnectionDialog.svelte), which asks for the
  // authenticator one-time password (OTP) and tests a new key before it is saved.
  import { onMount, onDestroy, tick } from 'svelte';
  import { cms, safe } from '../lib/cms';
  import { syncState } from '../lib/stores';
  import {
    SECTIONS, LABEL, KEPT_LABEL, CONN_TEXT, asConnections, statusOf, providerState, sourceText, plainSource, hintText, changedText, stepUpLeft, outcomeOf,
    describeTest, inUse, valueText, choicesOf, sectionOf,
    type Section, type Connections, type SecretRow, type PlainRow, type TestView, type Action, type Target,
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

  let section = $state<SectionId>(lastSection);
  const current = $derived(sectionOf(section));
  function openSection(id: SectionId, focus = false) {
    if (id !== section) status = ''; // the sentence about the last change belongs to the section it was made in
    section = id;
    lastSection = id;
    if (focus) void tick().then(() => document.getElementById(`tab-${id}`)?.focus());
  }
  /** The tabs' keys: Left and Right (and Home and End) open the neighbour and move the focus with it. */
  function tabKey(e: KeyboardEvent) {
    const at = SECTIONS.findIndex((s) => s.id === section);
    const to = e.key === 'ArrowRight' ? at + 1 : e.key === 'ArrowLeft' ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? SECTIONS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    openSection(SECTIONS[(to + SECTIONS.length) % SECTIONS.length].id, true);
  }
  /** Whether a key of this section needs a look (saved without a passing test, or it cannot be opened): its tab carries a mark. */
  const needsLook = (s: Section): boolean =>
    !!list && s.groups.some((g) => g.secrets.some((n) => statusOf(secretOf(n)).tone === 'attention'));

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
  <PageHeader title="Settings">
    {#snippet actions()}
      {#if list}
        <span class="open" class:on={!!left} data-testid="step-state"><Icon name={left ? 'lock-open' : 'lock-keyhole'} size={16} />{left ? `Changes are open. ${left.text}` : 'Changes ask for an authenticator one-time password (OTP).'}</span>
      {/if}
    {/snippet}
  </PageHeader>

  <div class="tabs" role="tablist" aria-label="Sections of Settings" tabindex="-1" onkeydown={tabKey}>
    {#each SECTIONS as s (s.id)}
      <button type="button" role="tab" class="tab" id="tab-{s.id}" aria-selected={section === s.id} aria-controls={section === s.id ? `panel-${s.id}` : undefined}
        tabindex={section === s.id ? 0 : -1} onclick={() => openSection(s.id)}>
        {s.title}{#if needsLook(s)}<span class="flag" data-testid="flag-{s.id}"><Icon name="circle-alert" size={15} /><span class="visually-hidden">(needs attention)</span></span>{/if}
      </button>
    {/each}
  </div>

  <p class="status" role="status" data-testid="settings-status">{status}</p>

  <div class="panel" role="tabpanel" id="panel-{section}" aria-labelledby="tab-{section}">
    {#if loading || ($waitShown && !loadError)}
      <section class="flat group" aria-label={current.title}>
        <Loader label="Loading settings" shown={$waitShown} />
      </section>
    {:else if loadError || !list}
      <section class="flat group" aria-label={current.title}>
        <p class="form-error" role="alert">{loadError || CONN_TEXT.loadFailed}</p>
        <div class="actions tight"><Button variant="secondary" onclick={load}>Try again</Button></div>
      </section>
    {:else}
      {#if !list.vaultReadable}
        <p class="bad unread" role="alert" data-testid="vault-unreadable"><Icon name="circle-alert" size={16} />{CONN_TEXT.vaultUnreadable}</p>
      {/if}

      {#if current.id === 'kept'}
        <section class="kept" aria-labelledby="kept-title" data-testid="kept">
          <h2 id="kept-title" class="visually-hidden">Kept on the server</h2>
          <p class="lead">{current.lead}</p>
          <ul class="kept-list">
            {#each list.kept as k (k)}<li><span>{KEPT_LABEL[k] ?? k}</span><span class="name">{k}</span></li>{/each}
          </ul>
        </section>
      {:else}
        {#key current.id}
          <section class="groups" aria-labelledby="sec-title" use:reveal={{ off: !rise.take() }}>
            <h2 id="sec-title" class="visually-hidden">{current.title}</h2>
            {#if current.lead}<p class="lead" data-testid="lead-{current.id}">{current.lead}</p>{/if}
            {#each current.groups as g (g.id)}
              <section class="flat group" aria-labelledby="g-{g.id}" data-testid="group-{g.id}">
                <div class="ghead">
                  <div class="gwords">
                    <h3 id="g-{g.id}">{g.title}</h3>
                    {#if g.text}<p class="gtext">{g.text}</p>{/if}
                    {#if g.tip}<p class="gtext" data-testid="tip-{g.id}">{g.tip}</p>{/if}
                  </div>
                  {#if g.provider}
                    {@const ps = providerState(secretOf(g.provider))}
                    <span class="pstate {ps.tone}" data-testid="state-{g.id}">
                      {#if ps.tone === 'none'}<span class="dot" aria-hidden="true"></span>{:else}<Icon name={ps.tone === 'ok' ? 'circle-check' : 'circle-alert'} size={16} />{/if}{ps.text}
                    </span>
                  {/if}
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
                          {#if !g.provider}<span class="state {st.tone}"><span class="dot" aria-hidden="true"></span>{st.text}</span>{/if}
                        </div>
                        {#if sourceText(r)}<p class="meta">{joined(sourceText(r), hintText(r.hint), changedText(r))}</p>{/if}
                        {#if r.forced}<p class="warn">Saved without a passing test.</p>{/if}
                        {#if r.unreadable}<p class="bad">The saved value cannot be opened. Set it again.</p>{/if}
                      </div>
                      <div class="acts">
                        {#if g.provider && r.set}
                          <Button size="sm" variant="ghost" disabled={!!testing} onclick={() => test(n)}>Test<span class="visually-hidden"> {LABEL[n]}</span></Button>
                        {/if}
                        <Button size="sm" variant="secondary" onclick={() => show('change', { kind: 'secret', name: n })}>{r.source === 'vault' ? 'Change' : 'Set'}<span class="visually-hidden"> {LABEL[n]}</span></Button>
                        {#if g.provider ? r.canRestore || r.source === 'vault' : r.set || r.canRestore}
                          <Menu label="More actions for {LABEL[n]}">
                            {#snippet children(close)}
                              {#if r.set && !g.provider}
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
                    {@const used = inUse(r)}
                    <li class="row" data-testid="row-{n}" data-source={r.source}>
                      <div class="main">
                        <div class="id">
                          <h4 id="row-{n}" tabindex="-1" title={n}>{LABEL[n]}</h4>
                          {#if !used}<span class="state none"><span class="dot" aria-hidden="true"></span>Not set</span>{/if}
                        </div>
                        {#if used}<p class="val" class:words={!!choicesOf(n)} data-testid="value-{n}">{valueText(n, used)}</p>{/if}
                        {#if plainSource(r)}<p class="meta">{joined(plainSource(r), changedText(r))}</p>{/if}
                      </div>
                      <div class="acts">
                        <Button size="sm" variant="secondary" onclick={() => show('change', { kind: 'plain', name: n })}>{r.source === 'vault' || r.default ? 'Change' : 'Set'}<span class="visually-hidden"> {LABEL[n]}</span></Button>
                        {#if r.source === 'vault'}
                          <Menu label="More actions for {LABEL[n]}">
                            {#snippet children(close)}
                              <button type="button" role="menuitem" class:danger={!r.default} onclick={() => { close(); show('remove', { kind: 'plain', name: n }); }}>{r.default ? 'Use the default' : 'Remove'}<span class="visually-hidden"> {LABEL[n]}</span></button>
                            {/snippet}
                          </Menu>
                        {/if}
                      </div>
                    </li>
                  {/each}
                </ul>
              </section>
            {/each}
          </section>
        {/key}
      {/if}
    {/if}
  </div>
</div>

{#if open && list}
  {#key open.id}
    <ConnectionDialog action={open.action} target={open.target} current={currentOf(open.target)} stepUpActive={!!left}
      maxLen={maxOf(open.target.name)} onStepUp={stepped} onDone={done(open.id, open.target)} onCancel={() => (open = null)} />
  {/key}
{/if}

<style>
  .settings { display: grid; gap: 1.25rem; max-width: 52rem; }
  .settings > :global(.ph) { margin-bottom: 0; align-items: center; }
  .open { display: inline-flex; align-items: center; gap: 0.5rem; font-size: var(--fs-small); color: var(--t-text-muted); }
  .open.on { color: var(--t-ok); }

  /* the sections: a row of tabs on a hairline; the open one carries a short accent line and the text colour */
  .tabs { display: flex; flex-wrap: wrap; gap: 0 0.25rem; border-bottom: 1px solid var(--t-hairline); }
  .tabs:focus { outline: none; }
  .tab {
    position: relative; display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.75rem; padding: 0 0.875rem; font: inherit; font-size: var(--fs-body);
    font-weight: 500; white-space: nowrap; color: var(--t-text-muted); background: none; border: 0; border-radius: var(--radius-sm) var(--radius-sm) 0 0; cursor: pointer;
  }
  .tab:hover { color: var(--t-text); background: var(--t-hover); }
  .tab[aria-selected='true'] { color: var(--t-text); }
  .tab::after {
    content: ''; position: absolute; left: 0.875rem; right: 0.875rem; bottom: -1px; height: 2px; border-radius: 2px; background: var(--t-accent-fill);
    opacity: 0; transform: scaleX(0.4);
  }
  .tab[aria-selected='true']::after { opacity: 1; transform: none; }
  .tab:focus-visible { outline: 2px solid var(--t-focus); outline-offset: -2px; }
  .flag { display: inline-flex; color: var(--t-warn); }
  @media (prefers-reduced-motion: no-preference) {
    .tab::after { transition: transform var(--dur-small) var(--spring-soft), opacity var(--dur-fast) var(--ease-move); }
  }

  .status { margin: 0; padding: 0.5rem 0.75rem; border: 1px solid var(--t-hairline); border-radius: var(--radius-sm); font-size: 0.875rem; }
  .status:empty { display: none; }
  .panel { display: grid; gap: 1rem; min-width: 0; }
  .lead { margin: 0; font-size: 0.875rem; color: var(--t-text-muted); }
  .groups { display: grid; gap: 1rem; min-width: 0; }
  .group { padding: 0; border-radius: var(--radius); }
  .ghead { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; padding: 1rem 1.25rem; border-bottom: 1px solid var(--t-hairline); }
  .gwords { display: grid; gap: 0.125rem; min-width: 0; }
  .ghead h3 { margin: 0; font-size: 1rem; font-weight: 500; }
  .gtext { margin: 0; color: var(--t-text-muted); font-size: var(--fs-small); }
  /* an AI service at a glance: a mark and a word, never the colour alone */
  .pstate {
    display: inline-flex; align-items: center; gap: 0.375rem; padding: 0.25rem 0.625rem; border-radius: var(--radius-sm); font-size: var(--fs-small); font-weight: 500;
    white-space: nowrap; color: var(--t-text-muted); background: var(--t-hover);
  }
  .pstate.ok { color: var(--t-ok); background: var(--t-ok-bg); }
  .pstate.attention { color: var(--t-warn); background: var(--t-warn-bg); }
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
  .state { display: inline-flex; align-items: center; gap: 0.375rem; font-size: var(--fs-small); color: var(--t-text-muted); }
  .dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; border: 1.5px solid var(--t-text-muted); }
  .state.ok .dot { background: var(--t-ok); border-color: var(--t-ok); }
  .state.attention { color: var(--t-warn); }
  .state.attention .dot { background: var(--t-warn); border-color: var(--t-warn); }
  .meta { margin: 0; font-size: var(--fs-small); color: var(--t-text-muted); overflow-wrap: anywhere; }
  .name { font-family: var(--font-mono); font-size: var(--fs-caption); overflow-wrap: anywhere; }
  .val { margin: 0; font-family: var(--font-mono); font-size: 0.875rem; overflow-wrap: anywhere; color: var(--t-text); }
  .val.words { font-family: inherit; font-size: 0.9375rem; }
  .warn, .bad, .good { display: flex; align-items: flex-start; gap: 0.5rem; margin: 0; font-size: var(--fs-small); }
  .warn { color: var(--t-warn); }
  .bad { color: var(--t-danger); }
  .good { color: var(--t-ok); }
  .warn :global(.icon), .bad :global(.icon), .good :global(.icon) { margin-top: 0.125rem; flex: none; }
  .acts { display: flex; align-items: center; gap: 0.25rem; }
  .acts :global(.ui-btn) { min-height: 2.75rem; }
  .test { grid-column: 1 / -1; display: grid; gap: 0.25rem; padding-top: 0.25rem; }
  .line { margin: 0 0 0 1.5rem; font-size: var(--fs-small); color: var(--t-text); overflow-wrap: anywhere; }
  .kept { display: grid; gap: 0.75rem; }
  .kept-list { margin: 0; padding: 0; list-style: none; border-top: 1px solid var(--t-hairline); }
  .kept-list li {
    display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0.125rem 1rem; padding: 0.625rem 0.25rem;
    border-bottom: 1px solid var(--t-hairline); font-size: 0.9375rem; color: var(--t-text);
  }
  .kept-list .name { color: var(--t-text-muted); }
  .actions.tight { margin: 0; padding: 0 1.25rem 1rem; }
  .group > :global(.mbl-loader), .group > .form-error { margin: 1rem 1.25rem; }
  @media (max-width: 40rem) {
    .row { grid-template-columns: 1fr; }
    .acts { justify-content: flex-start; }
  }
</style>
