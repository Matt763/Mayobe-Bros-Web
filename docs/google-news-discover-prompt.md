# Prompts for the Claude browser extension: Google News, Discover and Chrome suggestions, and a page-view test

Written 2026-11-22 from research on Google's own pages, Bing/Microsoft pages and each browser feed's own pages (notes are kept in the session; every claim there is
tagged verified / secondary / not verified). Nothing in the website's code was changed by this file.

## Read this first (for the owner, do not paste)

**The honest picture.** Most of what you asked for cannot be switched on from a settings page, so this prompt is mainly a check of where you stand.

| Where | What Google or the company says (checked Nov 2026) | What you can do |
|---|---|---|
| Google News | No application. Google "automatically considers all web content". New publications can no longer be created in Publisher Center (since 25 Apr 2024). Since March 2025 Google builds the publication page itself, from your site's name and favicon. Publisher Center now only runs Reader Revenue Manager and Showcase (paid licensing, not for a small blog). | Be indexed, follow the News policies (dates, bylines, author and publisher info, contact). The site already has these. |
| Google Discover | No application. Eligible if indexed and within the content policies; large images (1200 px or wider) and `max-image-preview:large` (your pages already send it). A February 2026 update started with US English users; other countries "in the coming months". Swahili support is not verified. | Keep publishing original, useful posts. Watch the Discover report in Search Console, which appears only after Google's minimum number of impressions. |
| Chrome suggestions (Android, iPhone) | They are the same Discover system. Nothing separate to apply for. Desktop Chrome shows no suggested articles. | Same as Discover. Do not plan around Chrome's "Follow" button: Google removed its guidance on 19 Nov 2025. |
| Top stories: "Preferred sources" | Readers can pick your site as a preferred source. Works in every Search language, needs no news status. A plain link is enough. | I add a link on the site (list at the end). Effect is not quantified by Google. |
| Bing, Microsoft Start, Edge feed | Bing's publisher portal closed in June 2025; Bing News is automatic now. MSN Partner Hub is invitation only. | Bing Webmaster Tools, sitemap, IndexNow (you already have these). |
| Opera, Phoenix, UC, Yahoo | Opera News Hub is a write-inside-the-Hub tool (not an RSS route) and takes an irrevocable licence to what you post. Phoenix has no publisher intake, and a Kenyan publisher sued its owner in 2024 for copying articles. Yahoo Creators is for US residents. UC and Samsung: not verified for Tanzania. | Nothing safe to do now. Never pay anyone who offers to "register" you; fee-charging look-alike sites exist. |

**How to run it.** Same set-up as before: a Chrome profile with no other extensions, signed in to the Google account that owns Search Console; strongest model offered;
"Manually approve" mode. Open a **new chat**, paste the Rules block from `docs/analytics-setup-prompt.md`, then one part below. Parts N and T change nothing.

---

## Part N: where do we stand with Google News, Discover and Bing? (read only)

```
<goal>
Look at what Google Search Console, Google Publisher Center, Google's Rich Results Test and Bing Webmaster Tools show for https://mayobebros.com, and report it exactly. Change nothing.
</goal>

<steps>
1. Open https://search.google.com/search-console and select the property for mayobebros.com. Open Indexing > Pages. Report: the number of Indexed pages, the number of Not indexed pages,
   and the list of "Why pages aren't indexed" reasons with their counts.
2. Open Performance > Search results. Look at the search type choices (Web, Image, Video, News, Discover, and any others shown) and report which are listed. For Web, set the date range to
   Last 3 months and report total clicks and total impressions. If "News" or "Discover" is listed, open each and report its clicks and impressions for the last 3 months; if one is not listed or
   says there is not enough data, say exactly what is shown. In the left menu, report whether separate "Discover" or "Google News" report pages exist.
3. Open https://mayobebros.com/post/ in a tab and write down the web addresses of the three newest posts. Then, in Search Console, use URL inspection on each (not "Request indexing"). Report for each:
   whether the URL is on Google, the last crawl date, the "User-declared canonical" and "Google-selected canonical", "Indexing allowed", and any structured-data item listed (name and status).
4. Open https://search.google.com/test/rich-results and test the same three addresses (use the "URL" tab). Report for each: the detected item types, the number of errors and warnings, and the text of each.
   If a CAPTCHA or sign-in check appears, stop and tell me.
5. Open https://publishercenter.google.com. Report exactly what the page shows: any publication listed, any message about Google News publications, and whether an "Add publication" button exists.
   Do not click it and do not create or change anything.
6. Open https://www.bing.com/webmasters. If the site is listed, report: verification status, the sitemaps list with each status and "Last read" date, the number of indexed pages in Site Explorer, and
   whether IndexNow shows any submissions. If the site is not listed, say so and stop this step.
7. Do not click "Request indexing", "Validate fix", "Add publication", "Add site" or any button that changes a setting.
</steps>

<report>
One table: item | value exactly as shown | where seen | status | anything unexpected.
Then three lines: (1) is the site indexed normally; (2) does Search Console show any News or Discover data; (3) any structured-data error on the three posts.
</report>
```

---

## Part T: page-view test (attached; run it now and again after the site fix)

This checks that GA4 counts one page view for each real page change, and not for typing. On 2026-11-22 I tested the live site with a headless browser (Google's hits were answered locally, nothing
was sent to your GA4). Results: full page loads and in-place changes (menu, pager, "other years") each gave one `page_view` with the right title, 6 to 9 seconds after the click (that delay is
Google's, not the site's). But **typing in the results school-name search gave an extra `page_view`** after each burst of typing, with the typed words in the address. That is the thing to fix on the site side.
So today the expected result is 5 page views for the test below, and the extension will probably report 6 (the extra one from typing). After the fix it should report exactly 5.

```
<goal>
Count the page_view events that Google Analytics records for a fixed list of actions on https://mayobebros.com, and compare them with the expected numbers. Report; do not change any setting.
</goal>

<steps>
1. In one tab open Google Analytics, property "Mayobe Bros" (ID 565370554), then Reports > Realtime. Note the time. Write down the current "Event count by Event name" value for page_view
   and the list under "Views by Page title and screen name" (title and views). Realtime shows only the last 30 minutes.
2. In a second tab open https://mayobebros.com/. If the cookie banner shows, press Accept. If it does not, use "Cookie choices" in the footer and press Accept. Do not type any candidate number or personal name anywhere.
3. Do these actions in order. After each one wait 20 seconds before the next. Say in one line what you did and which address is shown in the browser after it.
   a. The home page is open (action 1: full load).
   b. In the header menu click "Education" (action 2: the page changes in place).
   c. At the bottom of the list click page "2" (action 3: in place).
   d. Open https://mayobebros.com/post/educational/results/necta-csee-results-2025/ in the same tab (action 4: full load). Wait 20 seconds.
   e. Click the field "Search by school / centre / college" and type the letters  mary  slowly. Press nothing else. Wait 20 seconds. (action 5: typing; no page view is wanted here.)
   f. Scroll down a little to the "Other years" buttons and click "2024" (action 6: in place). Wait 20 seconds.
4. Wait 60 seconds. Go back to the Analytics tab. Read the Realtime numbers again: the new page_view count, and the "Views by Page title and screen name" list with each title and its views.
5. Expected for a correct set-up: 5 page views in total, one each for these titles: "Mayobe Bros: Plain-English guides for readers in Tanzania", "Education | Mayobe Bros",
   "Education, page 2 | Mayobe Bros", "Matokeo ya Kidato cha Nne 2025: CSEE Results by School" (one view only), "Matokeo ya Kidato cha Nne 2024: CSEE Results by School".
   Report the real numbers next to these, and any title that appears twice. If Realtime shows other visitors' pages that you did not open, ignore those and say so.
6. If the numbers differ, do not change any setting. Just report them.
</steps>

<report>
One table: action | expected page_view | seen | title seen.
Then: total page_view before and after; any title counted more than once; any difference you cannot explain.
</report>
```

---

## After the extension (Claude Code does this, in the repo)

None of this is done yet.
1. **DONE locally 2026-11-22, goes live with the next publish:** typing and filters now write the address with `MBMotion.replaceQuiet` (`js/motion.js`), the browser's own `History.prototype.replaceState`, which Google's tag does not replace (it patches `history.replaceState` on the page). Checked on the local build with the live Google tag: typing in the results search and the search page gave no page view, an in-place page change still gave one. No Tag Manager change was needed. Run Part T after the publish: expect exactly 5. Typed words can still appear in the address of later events (scroll, clicks); to keep them out of GA4, add the key `q` under Data streams > Redact data (optional; it also hides article search words from page addresses).
   (Original note follows.) **Fix the extra page views from typing and filters.** The results search and other filters write `?q=` to the address with `history.replaceState`, and GA4's "page changes based on browser history events" counts that as a page. Options, in order of my preference: (a) fire the page view from the site itself after each real page change (a data-layer event, one Tag Manager tag, and switch off the stream's history option; needs one extension run); (b) restrict Google's History Change recipe to `pushState` and back/forward; (c) change how the site writes the address. Decide before building. Either way no candidate number or typed word may reach GA4.
2. **Preferred sources link** on the About page and footer: `https://www.google.com/preferences/source?q=mayobebros.com` (a plain link, no script, no Content-Security-Policy change).
3. **Check posts for Discover:** each post's `og:image` is the 1200 x 630 share card and the cover is about 1400 px wide, which meets Google's 1200 px advice. Article markup already has headline, dates, author with address, image and publisher. Optional extras Google lists: images in 16x9, 4x3 and 1x1 and a time-zone offset on dates.
4. **News sitemap: not recommended now.** It is optional, holds only articles from the last two days, and most of your posts are guides. Revisit only if the Tanzania News category becomes a daily news stream.
5. Keep the RSS feed as it is (title, excerpt, link). Language: Google's technical guidelines want one language per article, and English posts are the safe route to news surfaces; Swahili in Discover is not verified.
6. Keep an eye on the Search Console Discover and News reports; they appear only after Google's own minimum number of impressions.
