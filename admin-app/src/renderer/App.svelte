<script lang="ts">
  // Placeholder screen; the real sign-in form arrives in Task 14.
</script>

<main class="signin">
  <section class="card" aria-labelledby="signin-title">
    <p class="brand">Mayobe Bros</p>
    <h1 id="signin-title">Sign in</h1>
  </section>
</main>

<style>
  .signin {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 2rem;
  }
  .card {
    width: min(26rem, 100%);
    padding: 2rem;
    background: var(--surface);
    border: 1px solid var(--soft);
    border-radius: 14px;
  }
  .brand {
    margin: 0 0 0.25rem;
    color: var(--link);
    font-weight: 600;
  }
  h1 {
    margin: 0;
    font-size: 1.6rem;
  }
</style>
