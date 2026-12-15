# Prompt for the Claude browser extension: make the Resend API key for the admin app's emails

Written 2026-12-14. The admin app's server (`cms-worker/`) sends its one-time password (OTP) emails through Resend with the secret
`RESEND_API_KEY`. This prompt makes that key in the Resend dashboard. It follows the same rules as
`docs/stats-connections-extension-prompt.md` (paste the Rules block from that file first, in a NEW chat, then the part below).

**You copy the key yourself.** Resend shows a key once. The extension stops on that screen; you copy it into your password manager.
It must never type, read, screenshot or paste the key into the chat. Putting the key on the Worker is done on your computer afterwards
(the one `wrangler` command in the go-live checklist asks you to paste it at a hidden prompt).

## The part to paste (after the Rules block)

```
Open https://resend.com, already signed in.

1. Open Domains. Find mayobebros.com. Report its status (Verified or not) and whether the sending (DKIM and SPF) records show as verified.
   If it is not verified, STOP and report what the page says. Do not add or change DNS records.
2. Open API Keys. List the names of the keys that already exist (names only, never values). Do not edit or delete any.
3. Create ONE new key: Create API Key.
   Name: "Mayobe Bros admin app (sending only)".
   Permission: "Sending access" (not "Full access").
   Domain: mayobebros.com only (not "All domains").
   Press Add / Create.
4. The key is now on screen once. STOP and say: "A secret is on screen. Copy it into your password manager now, then tell me when to continue."
   Wait for my reply. Do not read the key aloud or write it anywhere.
5. After I reply, close the key dialog without copying it again. Open API Keys again and confirm the new key is listed with
   "Sending access" and the domain mayobebros.com. Report its name and its permission as shown (never the value).
6. Report: step results (Done / Handed to owner / Stopped), the domain status, the list of existing key NAMES, and the new key's
   name, permission and domain.
```

## Afterwards (you, on your computer)

Run the one command in the go-live checklist (section E). At its last prompt, "Paste the Resend API key", paste the key from your password manager.
Then send one sample email to yourself to check delivery: `RESEND_API_KEY=... node scripts/cms-mail-test.mjs <your address> --yes`
(run in `cms-worker/`, it never prints the key).

## Other keys you generate

- **Cloudflare API token (read-only statistics):** Part 1 of `docs/stats-connections-extension-prompt.md`.
- **Google Search Console / AdSense:** Parts 2 and 3 of the same file.
- **`PEPPER`, `TOTP_KEY`:** made by the command in the checklist, not in a browser. Save them in your password manager first.
