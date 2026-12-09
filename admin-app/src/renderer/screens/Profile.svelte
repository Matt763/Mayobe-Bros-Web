<script lang="ts">
  // Author profile: the same form as setup's profile step (name, slug, role line, bio, photo, links, live preview),
  // saved through PUT /v1/me/profile. After saving, the user is read again (the sidebar's name follows) and a toast says so.
  import { me, reloadMe } from '../lib/stores';
  import { toast } from '../ui/toast';
  import ProfileStep from './setup/ProfileStep.svelte';
  import PageHeader from '../ui/PageHeader.svelte';

  async function saved() {
    await reloadMe();
    toast('Profile saved.');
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
</div>

<style>
  .profile-page { display: grid; gap: 1.5rem; max-width: 76rem; }
  .profile-page > :global(.ph) { margin-bottom: 0; }
</style>
