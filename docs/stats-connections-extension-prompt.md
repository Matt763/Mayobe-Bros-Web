# Prompt for the Claude browser extension: connect the Stats screens (Cloudflare, Search Console, AdSense)

Written 2026-12-13 for the Stats phase of the admin app (plan `docs/superpowers/plans/2026-12-09-stats-phase.md`, tasks A6, C1, C3, C4, D2).
Nothing here changes the website's code. The Cloudflare and Google screens change over time: the prompt tells the extension to stop and describe
a screen that does not match instead of guessing.

## Read this first (for the owner, do not paste)

**What this does.** It does the clicking in the Cloudflare and Google web consoles that code cannot do: finds your account id and Web Analytics site tag,
makes a read-only Cloudflare API token, adds one rate-limit rule that protects the visitor counter, makes a Google Cloud project with a read-only
Search Console service account, and (only when you want it) a desktop OAuth client for AdSense.

**What it cannot or must not do.**
- It cannot sign in, pass 2-step verification or a CAPTCHA. You sign in first, and you click on any step it hands back to you.
- **You copy every secret yourself.** A Cloudflare token and a Google key are shown once. The extension stops on that screen and tells you; you copy
  the value straight into your password manager. It must never type, read aloud, screenshot or paste a secret into the chat.
- It never runs `wrangler` and never touches the Worker. Putting the secrets onto the Worker (`wrangler secret put ...`) is done later, on your computer,
  from the list in "Afterwards" below. Nothing is live until you say so.

**Which parts you need now.**
- **Part 1 (Cloudflare):** needed to turn the Stats screens on at all. Do it first.
- **Part 2 (Search Console):** adds search clicks and impressions to the Stats screens. Optional, free.
- **Part 3 (AdSense):** only after AdSense has approved the site. Skip it until then.

**How to run it.**
1. Use a Chrome profile with no other extensions, signed in to the Google account that owns Search Console and AdSense, and signed in to Cloudflare.
2. In the Claude side panel use the strongest model it offers and set the permission mode to **Manually approve**.
3. Run one part per **new chat**: paste the *Rules* block, then that part. Copy each report into the Claude Code session in the `my-site` folder.

---

## The Rules block (paste at the top of every part)

```
<role>
You help the owner of https://mayobebros.com connect read-only statistics. Work only in the browser tabs where I am already signed in.
Do only the numbered steps of the part I paste. Continue without asking unless a rule below says to stop.
</role>

<rules>
1. SECRETS: never type, read out, copy into this chat, screenshot or summarise any API token, secret, key, password or one-time password.
   When a screen shows a secret once, STOP and say: "A secret is on screen. Copy it into your password manager now, then tell me when to continue."
   Do not continue until I say so. In your report write only "token created: yes" or "key downloaded: yes", never the value.
2. STOP and hand over to me when you meet a sign-in, 2-step verification, a CAPTCHA, a payment or billing page, an "upgrade" prompt, or a terms
   dialog that asks me to accept something. Tell me exactly which button to press.
3. CHANGE ONLY what a step names. If a screen offers other settings, leave them alone. Never delete, disable or edit anything that already exists.
   Never turn on a paid feature. If a step would cost money, stop and tell me.
4. If the screen does not match the step (a menu has another name, a button is missing), STOP, describe in one sentence what you see and which
   step you were on. Do not guess or take another route.
5. Read-only means read-only: every permission you grant must end in "Read" or "Viewer"/"Restricted". If a screen only offers write or edit access, stop.
6. Report at the end as a short list: each step with Done / Handed to owner / Stopped, plus the non-secret facts requested (ids, names, URLs).
   Do not claim a step worked unless you saw the result on screen.
</rules>
```

---

## Part 1: Cloudflare (needed first)

```
Open the Cloudflare dashboard (https://dash.cloudflare.com), already signed in.

1. Find the account that holds the domain mayobebros.com. Report the Account ID (a 32-character code; it is not a secret) shown on the domain's
   overview page, right-hand column, or in the account's Workers & Pages overview.
2. Open Web Analytics (left menu, Analytics & Logs > Web Analytics). Find the site mayobebros.com. Report its "site tag"
   (a 32-character code shown in the site's setup or "Manage site" page; it is not a secret). If the site is not listed, STOP and report that.
3. Workers Analytics Engine: open Workers & Pages > Analytics Engine (or the account's Analytics Engine page). Report whether the feature is available
   on this plan and whether any dataset named mayobe_hits already exists. Do NOT create or change anything here (the dataset appears by itself the first
   time the site's Worker writes to it).
4. Create ONE API token for reading statistics:
   My Profile (top right) > API Tokens > Create Token > "Create Custom Token".
   Name: "Mayobe Bros stats read-only".
   Permissions (exactly these, nothing else): Account > Account Analytics > Read.
   Account Resources: Include > the one account from step 1 only (not "All accounts").
   Zone Resources: none. Client IP filtering: leave empty. TTL: leave empty.
   Press Continue, then Create Token. A secret is now on screen: apply rule 1 and STOP for me to copy it. After I say "continue", do not open the token
   again. Report only "token created: yes" and the token's name.
5. Add ONE rate-limit rule that protects the visitor counter's address:
   open the domain mayobebros.com > Security > WAF > Rate limiting rules > Create rule.
   Rule name: "Stats hit flood brake".
   If incoming requests match: Field "URI Path", Operator "equals", Value /v1/hit. (If the engine only offers an expression editor, use
   (http.request.uri.path eq "/v1/hit").)
   Characteristics: IP (the default). Requests: 40. Period: 10 seconds. Action: Block. Duration: 10 seconds.
   If this plan does not allow a period of 10 seconds, or does not allow these values, STOP and report which values it offers; do not choose others.
   Deploy the rule. Report the rule's name and that it is enabled. Do not change any other rule.
   Note for the report: the visitor counter lives on the comments Worker's address, which may be a different hostname than mayobebros.com
   (for example a workers.dev address). If the rule cannot be created for that hostname in this zone, say so; do not work around it.
6. Report: Account ID, site tag, whether Analytics Engine is available, the token's name (not its value), and the rate-limit rule's name and state.
```

## Part 2: Google Search Console service account (optional)

```
Open https://console.cloud.google.com, already signed in with the Google account that owns the Search Console property for mayobebros.com.

1. Create a project named "Mayobe Bros stats" (top bar project picker > New project). If a project with that name exists, use it. Do not set up billing.
2. In that project: APIs & Services > Library > search "Google Search Console API" > Enable.
3. IAM & Admin > Service Accounts > Create service account. Name: "mayobe-stats-reader". Skip the optional role and user-access steps (grant no project roles).
   Report the service account's email address (it ends in .iam.gserviceaccount.com; it is not a secret).
4. Open that service account > Keys > Add key > Create new key > JSON > Create. A key file is downloaded: apply rule 1 (do not open or read the file;
   tell me its file name and that it downloaded). I will move it into my password manager.
5. Open https://search.google.com/search-console, choose the property for mayobebros.com (the "Domain" property if there is one, written
   sc-domain:mayobebros.com; otherwise report which property type exists). Settings > Users and permissions > Add user.
   Email: the service account email from step 3. Permission: Restricted (read-only). Add. Do not add it as Owner or Full.
6. Report: project name, the service account email, key downloaded yes/no, the exact property name used, and that the user was added as Restricted.
```

## Part 3: AdSense sign-in client (only after AdSense approves the site)

```
Use the same Google Cloud project "Mayobe Bros stats".

1. APIs & Services > Library > search "AdSense Management API" > Enable.
2. APIs & Services > OAuth consent screen. If it is not configured: user type External; app name "Mayobe Bros stats"; support and developer contact:
   ask me to type the address (do not guess or reuse one). Scope: add only https://www.googleapis.com/auth/adsense.readonly.
   Set the publishing status to "In production" (otherwise the sign-in expires after 7 days). If Google asks for verification, STOP and tell me what it asks.
3. Credentials > Create credentials > OAuth client ID > Application type "Desktop app", name "Mayobe Bros stats desktop". Create.
   A client id and client secret are shown: apply rule 1 and STOP for me to copy both.
4. Report: API enabled yes/no, consent screen status, client created yes/no (not the values).
```

---

## Afterwards (done by the owner with Claude Code, in this order; nothing here runs before you say so)

1. Put the values into the password manager; keep them out of chat and out of the repository.
2. In `cms-worker/`, with the Cloudflare login on your own computer: set the variables `CF_ACCOUNT_ID`, `CWA_SITE_TAG`, `GSC_PROPERTY` in `wrangler.jsonc`
   and the secrets `CF_API_TOKEN` (Part 1), `GOOGLE_SA_KEY` (Part 2, the JSON file's contents) and, later, `GOOGLE_ADSENSE_CLIENT`,
   `GOOGLE_ADSENSE_SECRET`, `GOOGLE_ADSENSE_REFRESH` (Part 3, from `node cms-worker/scripts/google-adsense-auth.mjs`).
3. The deploy order and the four by-hand checks of the analytics queries are in the go-live checklist (Task D2 of the Stats plan).
4. Delete the downloaded Google key file from the Downloads folder once it is in the password manager.

## Honest limits

- The Cloudflare and Google screens are described from how they looked when this was written and were not opened by Claude Code; names and menu
  positions may differ. The prompt tells the extension to stop when they do.
- The rate-limit rule on Cloudflare's Free plan may not allow a 10-second period for every hostname; if so, report it and decide together.
- A read-only token cannot read your visitors' personal data (the counter stores none); it can read the account's analytics numbers, so treat it as private.
