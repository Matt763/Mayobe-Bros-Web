<script lang="ts">
  // Placeholder until the editor (Task 16): the menu, the Posts heading and a draft box whose text must survive a lock.
  import { cms, safe } from '../lib/cms';
  import { me, signedOut } from '../lib/stores';

  let draft = $state('');

  async function signOut() {
    await safe(() => cms.call('auth.logout'));
    signedOut();
  }
</script>

<div class="app">
  <header class="bar">
    <p class="brand">Mayobe Bros Admin</p>
    <nav aria-label="Main">
      <a href="#posts" aria-current="page">Posts</a>
    </nav>
    <div class="who">
      <span>{$me?.profile?.name ?? $me?.name ?? ''}</span>
      <button type="button" class="link-btn" onclick={signOut}>Sign out</button>
    </div>
  </header>
  <main class="content" id="posts">
    <h1>Posts</h1>
    <div class="field">
      <label for="draft">Draft</label>
      <textarea id="draft" rows="10" bind:value={draft}></textarea>
    </div>
  </main>
</div>

<style>
  .bar { display: flex; align-items: center; gap: 2rem; padding: 0.75rem 2rem; background: var(--surface); border-bottom: 1px solid var(--line-soft); }
  .bar .brand { margin: 0; }
  nav a { font-weight: 600; text-decoration: none; padding: 0.35rem 0.75rem; border-radius: 8px; }
  nav a[aria-current='page'] { background: var(--soft); color: var(--text); }
  .who { margin-left: auto; display: flex; gap: 1rem; align-items: center; color: var(--text-2); }
  .content { max-width: 60rem; margin: 0 auto; padding: 2rem; }
  h1 { margin: 0 0 1.5rem; font-size: 1.6rem; }
</style>
