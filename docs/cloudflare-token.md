# Cloudflare API token for scripts/cf.mjs (owner does this once)
1. Cloudflare dashboard > profile (top right) > My Profile > API Tokens > Create Token > Create Custom Token.
2. Name: `mayobebros-claude`. Permissions (Zone): Cache Purge: Purge; Zone: Read. Add `Zone > Transform Rules: Edit` / `Firewall Services: Edit` only if you want me to change rules too (start without).
3. Zone Resources: Include > Specific zone > mayobebros.com. Optional: set an expiry date and your IP filter.
4. Copy the token once, then in a terminal (never paste it into chat or the repo):
   `mkdir -p ~/.config/mayobe && chmod 700 ~/.config/mayobe && nano ~/.config/mayobe/cloudflare.env` and write `CF_API_TOKEN=<token>`, then `chmod 600 ~/.config/mayobe/cloudflare.env`.
5. Test: `node scripts/cf.mjs verify`. Revoke any time in the same dashboard page.
Workers and R2 keep using wrangler's own login (`~/.config/.wrangler`).
