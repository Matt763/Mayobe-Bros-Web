<script lang="ts">
  // Author profile: the same form as setup's profile step (name, slug, role line, bio, photo, links, live preview),
  // saved through PUT /v1/me/profile. After saving, the user is read again (the sidebar's name follows) and the
  // profile goes to the website the way a post does (POST /v1/me/site: one commit, then the build is followed here).
  // A failed send never loses the saved profile: the person sees why and can send again.
  import { onDestroy, onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { me, reloadMe } from '../lib/stores';
  import { siteCms, safe } from '../lib/cms';
  import { toast } from '../ui/toast';
  import { SITE_ORIGIN } from '../lib/publish';
  import { asSiteSync, siteLine, siteFailure, SITE_TEXT, type SiteSync } from '../lib/siteSync';
  import { PAGE_TEXT, asAuthorPages, type AuthorPages } from '../lib/authorPages';
  import { generalMessage } from '../lib/forms';
  import { serverErrorText } from '../lib/serverErrors';
  import ProfileStep from './setup/ProfileStep.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';
  import { siteNow, siteKey } from '../lib/sites';
  // This screen's calls stay with the website it was made on, also the ones made later (lib/cms.ts siteCms).
  const cms = siteCms();
  /** Whether this screen was made on the first website (where the author pages are). */
  const onFirstSite = siteKey(siteNow()?.id) === '';

  let sending = $state(false);
  let sync = $state<SiteSync | null>(null);
  let failure = $state<string | null>(null);
  let gone = false;
  onDestroy(() => (gone = true));

  // The owner is not invited, so no website author matches them by email: they choose their page once (cms-worker/src/author-link.js).
  let pages = $state<AuthorPages | null>(null);
  let pick = $state('');
  let linking = $state(false);
  let pageError = $state<string | null>(null);
  let formKey = $state(0); // the form is made again after a link, because the profile's address follows the page
  const linkedName = $derived(pages?.authors.find((a) => a.slug === pages?.linked)?.name ?? null);

  async function loadPages() {
    const r = await safe(() => cms.call('me.authors'));
    if (gone) return;
    const p = r.ok ? asAuthorPages(r.data) : null;
    if (!p) {
      pageError = PAGE_TEXT.loadFailed;
      return;
    }
    pages = p;
    pick = p.linked ?? '';
  }
  onMount(() => {
    if (get(me)?.role === 'owner') void loadPages();
  });

  async function link() {
    if (!pick || linking || pick === pages?.linked) return;
    linking = true;
    pageError = null;
    const r = await safe(() => cms.call('me.authorPage', {}, { authorSlug: pick }));
    if (gone) return;
    linking = false;
    if (!r.ok) {
      pageError = r.fields?.authorSlug ?? serverErrorText(r) ?? generalMessage(r);
      return;
    }
    await reloadMe();
    await loadPages();
    formKey += 1;
    toast(PAGE_TEXT.saved);
  }

  async function send() {
    if (sending) return;
    sending = true;
    failure = null;
    sync = null;
    const r = await safe(() => cms.call('me.site'));
    if (gone) return;
    sending = false;
    if (!r.ok) {
      failure = siteFailure(r);
      return;
    }
    const s = asSiteSync(r.data);
    if (!s) {
      failure = 'The answer could not be read.';
      return;
    }
    sync = s;
  }

  async function saved() {
    await reloadMe();
    toast(SITE_TEXT.saved);
    // someone with no author page on a website (they work elsewhere only) is not told one is on its way
    if ($me?.authorPage !== false) await send();
  }
</script>

<div class="profile-page">
  <PageHeader title="Author profile" subtitle={$me?.authorPage === false ? 'Your name and a few words about you' : 'Shown on your articles and your author page'} />
  {#if $me?.role === 'owner' && (pages || pageError)}
    <section class="card pages" aria-labelledby="pages-title" data-testid="author-page">
      <h2 id="pages-title">{PAGE_TEXT.title}</h2>
      {#if pages}
        <p class="note">{linkedName ? PAGE_TEXT.using(linkedName) : PAGE_TEXT.intro}</p>
        <div class="pick">
          <label for="author-page-pick">{PAGE_TEXT.field}</label>
          <select id="author-page-pick" bind:value={pick} aria-describedby={pageError ? 'author-page-error' : undefined} disabled={linking}>
            <option value="" disabled>{PAGE_TEXT.none}</option>
            {#each pages.authors as a (a.slug)}
              <option value={a.slug} disabled={a.taken && a.slug !== pages.linked}>{a.name}{a.taken && a.slug !== pages.linked ? PAGE_TEXT.taken : ''}</option>
            {/each}
          </select>
          <Button variant="secondary" icon="link" onclick={link} disabled={!pick || linking || pick === pages.linked}>{PAGE_TEXT.button}</Button>
        </div>
      {/if}
      {#if pageError}<p id="author-page-error" class="err" role="alert">{pageError}</p>{/if}
    </section>
  {/if}
  {#if $me}
    {#key `${$me.id}:${formKey}`}
      <section class="card" aria-labelledby="step-title">
        <ProfileStep me={$me} onDone={saved} />
      </section>
    {/key}
  {/if}

  <div class="site" data-testid="profile-site">
    {#if sending}
      <p class="line" role="status"><Loader label="" size="sm" inline status={false} /> {SITE_TEXT.sending}</p>
    {:else if failure}
      <div class="fail" role="alert">
        <p class="line">{SITE_TEXT.failed} {failure}</p>
        <div><Button variant="secondary" icon="refresh-cw" onclick={send}>{SITE_TEXT.retry}</Button></div>
      </div>
    {:else if sync?.state === 'published' && !onFirstSite}
      <!-- the author page is on the first website. Working on another one, its build is not followed here: "how is this
           commit doing" is asked of the website being worked on, and that is another repository -->
      <p class="line" role="status" data-testid="profile-sent">{SITE_TEXT.sentElsewhere}</p>
    {:else if sync?.state === 'published'}
      {#key sync.commit}
        <BuildStatus kind="profile" commit={sync.commit} title={SITE_TEXT.title} url={`${SITE_ORIGIN}/author/${sync.slug}/`} />
      {/key}
    {:else if sync}
      <p class="line" role="status">{siteLine(sync)}</p>
    {/if}
  </div>
</div>

<style>
  .profile-page { display: grid; gap: 1.5rem; max-width: 76rem; }
  .profile-page > :global(.ph) { margin-bottom: 0; }
  .site:empty { display: none; }
  .pages { display: grid; gap: 0.75rem; max-width: 40rem; }
  .pages h2 { margin: 0; font-size: 1.125rem; }
  .pages .note { margin: 0; color: var(--text-2); }
  .pick { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 0.5rem; }
  .pick label { font-weight: 500; }
  .pick select { min-width: 0; min-height: 44px; }
  .err { margin: 0; color: var(--err); font-weight: 500; }
  @media (max-width: 40rem) { .pick { grid-template-columns: 1fr; } }
  .line { margin: 0; display: flex; align-items: center; gap: 0.5rem; font-weight: 500; color: var(--text); }
  .fail { display: grid; gap: 0.5rem; }
  .fail .line { color: var(--err); }
</style>
