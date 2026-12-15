<script lang="ts">
  // Author profile: the same form as setup's profile step (name, slug, role line, bio, photo, links, live preview),
  // saved through PUT /v1/me/profile. After saving, the user is read again (the sidebar's name follows) and the
  // profile goes to the website the way a post does (POST /v1/me/site: one commit, then the build is followed here).
  // A failed send never loses the saved profile: the person sees why and can send again.
  import { onDestroy } from 'svelte';
  import { me, reloadMe } from '../lib/stores';
  import { cms, safe } from '../lib/cms';
  import { toast } from '../ui/toast';
  import { SITE_ORIGIN } from '../lib/publish';
  import { asSiteSync, siteLine, siteFailure, SITE_TEXT, type SiteSync } from '../lib/siteSync';
  import ProfileStep from './setup/ProfileStep.svelte';
  import PageHeader from '../ui/PageHeader.svelte';
  import Button from '../ui/Button.svelte';
  import Loader from '../ui/Loader.svelte';
  import BuildStatus from '../components/BuildStatus.svelte';

  let sending = $state(false);
  let sync = $state<SiteSync | null>(null);
  let failure = $state<string | null>(null);
  let gone = false;
  onDestroy(() => (gone = true));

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
    await send();
  }
</script>

<div class="profile-page">
  <PageHeader eyebrow="Account" title="Author profile" subtitle="How readers see you on every article and on your author page." />
  {#if $me}
    {#key $me.id}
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
  .line { margin: 0; display: flex; align-items: center; gap: 0.6rem; font-weight: 700; color: var(--text); }
  .fail { display: grid; gap: 0.6rem; }
  .fail .line { color: var(--err); }
</style>
