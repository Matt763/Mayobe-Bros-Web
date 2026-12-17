# Stats screens: how the best products present site statistics, and what to change in ours

Research done 2026-12-13, read only. Written for the Stats phase of the admin app (`docs/superpowers/plans/2026-12-09-stats-phase.md`).
I read the plan header (lines 1 to 171), the B1, B3 and B4 reports, the B5 brief and the B6 to B8 task text, so nothing below
asks for something that already exists or that the owner's rules forbid. The rules always win: every number names its source,
sources are never added, estimated days stay apart and dashed, gaps are gaps, no visitor identifiers, no new npm dependency,
motion only transform and opacity.

Tags: **[official page]** = the product's own docs or help, **[independent]** = a reputable third party, **[unverified]** = a
user forum, an old article, or my own judgment that no source confirms. Every claim carries a number pointing at the source
list at the end; all pages were read on 2026-12-13.

---

## Short answer: the ten changes that matter most

1. **Compare to the previous period on the Overview cards** (MUST, M, server gap): a small chip "+12% vs previous 7 days" with
   an arrow and the word "up"/"down", plus the previous period as a faint dotted second line on the chart. Compare complete
   days only, and give no percent at all when either period holds estimated hours, gaps, or fewer than 50 views.
2. **Treat today as "so far"** (MUST, S): draw today's point as a short dotted segment, write "Today so far (until 14:20)",
   and never compare a partial day with a full one.
3. **Sparkline in each card** (SHOULD, S): a word-sized line of the same range under the big number, with gaps left blank
   and estimated days dashed, end value marked.
4. **Posts rankings with honest minimums** (MUST, M): give each tab a one-line rule. Rising and Falling show "+48 views (from
   12 to 60)" before any percent, keep the server's 20-view floor, and every row gets a 30-day sparkline.
5. **Annotations on the time chart** (SHOULD, M): publishing dates of posts as small ticks under the axis, plus outage and gap
   days already known from `states`, beside the exam bands that already exist.
6. **Countries as a ranked list with the share in words** (MUST, S): Tanzania first with "Tanzania 91%", the rest grouped.
   No map, no donut. Add the Tanzanian regions list under it.
7. **"Not enough data yet" states** (MUST, S): no ranking, percent or trend below a fixed floor. Round shares to whole
   percents. Write "fewer than 5" instead of a 1, 2 or 3 in search terms and 404 lists.
8. **Time controls fitted to East Africa** (SHOULD, M): week starts on Monday, 24-hour time, fixed "Dar es Salaam time
   (UTC+3)" label, a custom range picker, and Day/Week/Month granularity on long ranges.
9. **CSV download and a two-minute weekly summary** (SHOULD, M): every data table downloads as CSV with the source and time
   zone in the header lines. A "This week" card says five facts in sentences.
10. **Real time as a column chart over time, not a ranked bar list** (SHOULD, S): 30 vertical minute bars in time order with
    an "x minutes ago" axis. A bar list is for ranking, and minutes are a sequence.

---

## 1. The first screen for a small site

**What the leaders show.**
- Plausible's top row has unique visitors, visits, page views, views per visit, bounce rate and visit duration. Each is
  defined in its docs: a visitor counts once a day and again on another device or day; a visit ends after 30 minutes idle
  [official page, 1][official page, 2].
- Fathom shows site visitors ("unique people in a 24-hour period"), views, average time and bounce rate. You click a metric
  to show it on the chart. A comparison is opt-in through "+ Add comparison", with changes shown beside each metric and an
  option to show them as percents [official page, 4].
- Jetpack's Traffic page opens with views, visitors, comments and likes for the last 7 days, "each with its percentage change
  from the previous period", and a bar or line chart beside them [official page, 9].
- Ghost keeps two headline numbers, "Unique visitors" and "Total views", with a 24-hour cookie-free window [official page, 11].
- Substack's home shows three things for 30 days: subscribers, post views and open rate [official page, 17].
- Blogger shows page views for now, today, the week, the month and all time, plus top posts, traffic sources and audience
  (countries, browsers, systems). It has a "Don't track my pageviews" switch [independent, 13][unverified, 14]. I could not
  reach a current official Blogger help page for Stats. Its API documents only `7DAYS`, `30DAYS` and `all` page-view ranges
  [official page, 12].

**Lesson.** Small-site tools agree on **two to four headline numbers**, with views and a daily-unique count first and the
rest one click away. Six numbers (Plausible) is the upper end, and those tools have sessions, which we do not. Our four cards
(Views, Average daily visitors, Engaged reads, Newest post) are the right count. NN/g's advice fits: a dashboard is for
glancing, on one screen, with length and position as the main cues [independent, 15]. Do **not** add a fifth card. Put any
extra figure in the chart's table.

**Honest labels.** Everyone defines "visitor" as a daily unique and says so in the docs: Plausible [1], Fathom [4], Ghost
[11]. Cloudflare's "visit" means something else: a page view whose referrer is another site or none [official page, 7].
Our labels already follow the strictest form ("Average daily visitors", "at least", lower estimate). One addition: when the
Cloudflare card arrives in Part C, its "Visits" must keep Cloudflare's own word plus a one-line definition. It must never sit
in a "Visitors" card, or readers will add or compare it with ours.

**Comparison.** Plausible [2], Fathom [4] and Jetpack [9] all show a percent change against the previous period on the top
numbers. Plausible draws both periods as separate lines on the graph, and its hover shows both values and the percent
[official page, 2]. Plausible's "Today" compares today up to the current hour with the same hours yesterday [2]. Its "match
day of week" option lines weekdays up, because weekday and weekend traffic differ [official page, 2]. Google Analytics'
previous period does not line weekdays up [independent, 18]. For an education site with strong weekday and exam-season
swings, weekday matching matters. Our 7, 30 and 365-day rolling ranges are whole weeks except 30. For Month, compare the
previous 30 days and say "previous 30 days", never "last month".

**Partial days.**
- Plausible draws the current, incomplete period as a dotted segment at the right end. Only Month to date, Year to date
  and All time include today [official page, 3].
- Search Console draws preliminary data as a dotted line and shows complete days by default [official page, 6][official
  page, 5].
- Discourse users complained that an incomplete today makes the line "drop" [unverified, 19].

Our dashed style already means "estimated". A partial day is a different kind of uncertainty, so it needs its own look. Use
a dotted stroke (round caps, 1 2 dash) for "so far" and the existing long dash over hatching for "estimated", and name both
in the legend.

**Sparklines.** Tufte defines them as small, intense, word-sized graphics. He recommends a shaded normal-range band and a
labelled end value [independent, 16]. Our cards are a good home for one: 30 to 40 px tall, with no axis. It is not a second
chart; the main chart below stays the place to read values.

## 2. Time controls

- **Presets.** Plausible offers Today, Realtime, Last 24 hours, Month to date, Year to date, All time and fixed "last N days"
  ranges that end with yesterday [official page, 3]. Jetpack offers relative ranges, a custom range, a "vs" menu and arrows
  that step one period back or forward [official page, 9]. Our pills (Now, Today, Week, Month, Year, All time) match the
  market. Two things are missing:
  - **a custom range** (two date fields, Dar es Salaam days, capped by `MAX_DAYS`);
  - **step arrows** ("previous 7 days" and "next"). They let the owner look at last January's results season without typing
    dates. Both need the routes to accept `from`/`to` (server gap).
- **Granularity.**
  - Fathom groups by hour, day, week, month, quarter or year, with hourly only under two weeks [official page, 4].
  - Plausible switches between minute, hour, day, week and month by range [official page, 3].
  - Jetpack has the same interval menu [official page, 9].

  For us: Year and All time drawn per day give 365+ points of noise at 300 to 400 views a day. Offer Day and Week on Month,
  Week and Month on Year and All time. A week bucket must be Monday to Sunday and marked partial (dotted) when it holds
  today, a gap, or estimated days. A week that contains any gap day should show "6 of 7 days" in the tooltip, never a lower
  bar.
- **Week start.** CLDR, the data behind every browser's `Intl.Locale.weekInfo`, puts Tanzania under the default group
  `001`, which starts on **Monday**. Kenya is in the Sunday group [official page, 20]. I checked in Node: `sw-TZ` and `en-TZ`
  both give `firstDay: 1` (Monday) [official page, 20]. Use Monday, as a constant, not from the user's computer locale.
- **Time zone.** Fathom and Plausible give each site one reporting time zone [official page, 4]. Search Console dates are
  Pacific Time, except its 24-hour view, which uses the browser's zone [official page, 5][official page, 6]. Ours is fixed
  to Africa/Dar_es_Salaam, which is right. The chart frame should say "Days: Dar es Salaam time (UTC+3)" once, in the
  ChartFrame footer next to the source. The Part C Search Console card must say "Days: Pacific Time (Google's days)", so
  the two are not read as the same days.

## 3. Chart type per question

| Question | Best form | Why / source |
| --- | --- | --- |
| How did views move over time? | Line (we have it); columns for 30 minutes of real time | Position on a common scale reads most accurately [independent, 15] |
| Which posts, pages, sources, countries lead? | Sorted horizontal bar list with the value printed at the bar end (we have `BarList`) | Length plus sorted order [independent, 15]; Jetpack shows a bar under each top page [official page, 9] |
| What share is Tanzania? | One sentence plus the sorted bar list, share in whole percents | NN/g: pie/donut only for one overwhelming share, and even then hard to read [independent, 15] |
| Where in the country? | Ranked list of regions (B6 has this) | A map needs a geography file and reads by colour alone (plan ruling 11); Plausible itself shows locations as lists [official page, 3] |
| When in the week do people read? | Hour x weekday heatmap: only on Month or longer | See below |
| How do posts compare in shape? | Small multiples: same scale, sorted, at most about 12 | Shared axes allow comparison; non-specialists can find many panels overwhelming [independent, 21][independent, 22] |
| What happened on that day? | Annotations on the time axis | GA4 added notes on line charts in 2025: a 60-character title, a date or range, shown on every line chart [official page, 10] |

**Donut vs bars.** A donut is honest only for 2 or 3 parts where one dominates and the exact split does not matter. Even then
NN/g says linear charts read better [15]. Our countries (one country at about 90%) are that case, but the same message fits
in one sentence ("91% of views came from Tanzania") with no new chart type. Keep bars.

**Choropleth.** Not worth it. One country at about 90% paints the map one colour and hides the rest. The plan's ruling 11
stands. Jetpack [9] and Ghost [11] do show maps, but those sites have world-wide audiences.

**Heatmap at 400 views a day.**
- The arithmetic: 168 cells (7 days x 24 hours) over 7 days gives about 17 views per cell, and many night cells near 0.
- Over 4 weeks it is about 67 per cell, enough to show a pattern.
- So offer it only on Month, Year and All time, with a note "Each square is the average views in that hour" and the table
  beside it (COULD).
- Colour has no natural order and must not carry magnitude alone [independent, 15]. Use one sequential hue in 5 steps,
  with the value in the tooltip and table.
- The question it answers, "when should we publish or share on WhatsApp", is real for this owner. Its value is a guess
  [unverified].

**Funnels.** Not applicable. No sign-ups or checkout to follow. The newsletter belongs to the engage Worker, a separate source.

**Small multiples.** Not in B5's per-post view as "this post vs the site median": that is a derived figure the owner did
not ask for. Use them only on the Posts tab: the top 6 to 12 posts, each with its own 30-day line on a shared y-scale,
sorted by views. That is the "compare shapes" view (COULD).

## 4. Low-traffic honesty

- Google Analytics withholds rows below a minimum count, for privacy. A data-quality note at the top of the report says so,
  and the fix offered is a wider date range [official page, 8]. Our search-terms rule (2+ visitors) already does the privacy
  part.
- Matomo's "Movers and Shakers" shows only changes above a share of total traffic; a forum proposal suggested at least 20
  visits [official page, 23][unverified, 24]. Our server's `MIN_TREND_VIEWS = 20` matches this order of size.

What to add on screen:

- **A floor for every percent:** no percent change when either side has fewer than 50 views (a constant). Show the two
  counts in words instead ("60 views, 41 the previous week").
- **Rounding:** shares to whole percents, and changes to whole percents only from 100 views up. Never decimals below that.
- **Rankings:** "Weakest" and "No readers" need context, or every new post looks bad. Show the post's age in days next to
  its views, and leave posts younger than 30 days out (the server already does).
- **Small cells:** in search terms, 404 lists and countries, show 1 to 4 as "fewer than 5". This avoids false precision and
  avoids pointing at one person.
- **Moving average:** offer a "7-day average" line only as an option. Label it "7-day average", draw it in the series colour
  with the raw line faded behind it, and never compute it across a gap day or an estimated day (leave those windows empty).
  Do not turn it on by default: raw daily values with gaps shown are the honest default.
- **Empty and thin states:** "Not enough data yet: rankings start after 20 views in the period" is better than an empty
  table. Wording rules apply (no "Sorry", no "!").

## 5. Small windows, accessibility, language and numbers

- **Tables as alternative.** WAI recommends a short text alternative plus a long one, which may be a table of values, kept
  visible near the chart and not packed into `aria-describedby` [official page, 25]. We already have the table toggle and
  `lineSummary`. Add one plain-language summary sentence above each chart, visible to all: "Views rose from 2,310 to 2,680
  compared with the previous 7 days." It helps the two-minute reader as well as screen readers.
- **Colour.**
  - Our 4-colour palette passes the CVD checks.
  - The new comparison line must be the same hue as the current one, faded and dotted, so it never uses a second
    series colour.
  - The change chip must not rely on green and red alone: use an arrow and the words "up" or "down", and keep the
    neutral text colour. A rise in views is not always "good" (a bot spike), so do not use status colours.
- **Reduced motion and keyboard.** Already in the kit. New pieces (sparklines, chips, heatmap) need no animation. If they
  appear, opacity only.
- **Small window (1000 x 700).** Cards in a 2 x 2 grid. Hide sparklines below about 12rem card width rather than squash
  them. Truncate long Swahili titles with the full title in the tooltip and table.
- **Numbers.** I checked with Node's Intl:
  - `sw-TZ` and `en-TZ` both format 1234567.5 as `1,234,567.5`.
  - Time is 24-hour (`18:05`).
  - Currency shows as `TSh 125,000.00` [official page, 20].
  - For TZS earnings use `maximumFractionDigits: 0` ("TSh 125,000"). Shilling cents are not used in practice
    [unverified].
  - Keep `en` comma grouping, which is what we have.
  - Compact notation differs: Swahili gives "elfu 12", English "12K". Use the English form, because the app's interface
    is English.
- **Swahili names.** Intl gives `Januari`, `Jumatatu`, and "Tanzania" for the region name in `sw`. The app's interface is
  English, so keep English month and day names. Show Swahili only where the data is Swahili (post titles, search terms),
  marked `lang="sw"` so screen readers pronounce it right.

## 6. Export, sharing and the weekly summary

- GA4 lets admins export annotations to CSV [official page, 10]. Plausible and Fathom offer CSV export of the dashboard
  (I did not open their export pages, so [unverified]).
- Our tables are already in the DOM, so a **"Download CSV"** button per table is cheap. It should:
  - write two comment-style header lines: `# Source: our counter` and `# Days: Africa/Dar_es_Salaam, 2026-12-07 to
    2026-12-13`;
  - put an `estimated` column (yes/no) and leave gap cells empty, never 0;
  - save through main's existing `saveText` IPC (no new preload key).
- **Weekly summary (two minutes).** One card on the Overview, or the top of the Dashboard, "Last 7 complete days", in five
  sentences:
  - views, with the change in words;
  - average daily visitors;
  - the top post;
  - the top channel (WhatsApp, Google, Old blog);
  - one data-quality line (gaps, estimated hours).

  An email version would need the Worker's mail budget and is out of scope.
- **From Blogger.**
  - Worth copying: the Now/Day/Week/Month/All time pills (we have them), a single top-posts list, and "Don't track my
    pageviews" (B7 has it as "Don't count my visits").
  - Worth avoiding: Blogger counted some bots and its numbers did not match other counters, with no explanation on screen
    [unverified, 14]. Our data-quality panel is the answer to that.

## 7. Prioritised change list for our plan

Format: change, MUST/SHOULD/COULD, effort S/M/L. Server needs are flagged **[server]** and collected at the end.

### Existing Overview (B4)
- Compare with the previous period:
  - a chip on Views, Average daily visitors and Engaged reads: arrow, word, percent, plus "vs previous 7 days";
  - complete days only, with today left out of both sides;
  - no chip when either side has estimated hours, a gap or fewer than 50 views; say why in the tooltip;
  - Engaged reads compared only with engaged reads (same source).

  MUST, M. **[server]**
- Draw the previous period as a faint dotted line of the same hue, with a legend entry "Previous 7 days". Use `fold: 'none'`.
  It is the same source, so it is not a cross-source line. SHOULD, M. **[server]**
- Today as "so far": a dotted last segment, "Today so far, until HH:MM" in the card note and the tooltip. A new
  `partialDays` style in `splitPath`, separate from estimated. MUST, S.
- Sparkline in the Views and Average daily visitors cards: the same days as the chart, gaps blank, estimated days dashed,
  end dot, `aria-hidden` (the card text carries the value). SHOULD, S. Visitors per day may need **[server]**.
- A visible one-sentence summary above the chart. SHOULD, S.
- "Days: Dar es Salaam time (UTC+3)" in the ChartFrame footer. MUST, S.
- Granularity switch (Day / Week) on Month, Year and All time. Monday weeks; partial and gap weeks marked. SHOULD, M.
- Publishing ticks on the time axis from the app's own post list (date, title in the tooltip), plus gap and outage days
  from `states`. SHOULD, M (no server change).
- Custom date range and step arrows. COULD, M. **[server]**
- CSV download on every DataTable. SHOULD, S.
- Weekly summary card ("Last 7 complete days", five sentences). SHOULD, M. Its comparison needs **[server]**.
- Optional 7-day average line (off by default, never across a gap or estimated day). COULD, S.

### Existing Real time (B4)
- Views per minute as 30 vertical columns in time order, x labels "30 min ago", "15", "now", the current minute dotted
  (partial). A new small `ColumnChart` in the kit, or a `vertical` option on BarList. SHOULD, S.
- A headline "Views in the last 30 minutes: N (counted)" above the chart. Estimated stays a separate sentence. SHOULD, S.
- Countries: show "fewer than 5" for small rows. SHOULD, S.

### B5 Post rankings and the per-post view
- One-line rule under each tab:
  - Best = most views in the range;
  - Weakest = fewest views among posts older than 30 days;
  - Rising / Falling = biggest change against the previous same-length range, at least 20 views;
  - No readers = no views in the last 30 days.

  MUST, S.
- Rising and Falling rows show the absolute change first ("+48 views, from 12 to 60"), then the percent only when the
  smaller side is 50 or more. Rows with an estimated range are marked "estimated" and never ranked against exact ones
  without that mark. MUST, S (`previous` already in the answer).
- Each row shows the post's age ("published 12 days ago") and a 30-day sparkline. Age: SHOULD, S. Sparkline: SHOULD, M.
  **[server]** (per-row daily series).
- "Not enough data yet" state when fewer than 20 views. MUST, S.
- Per-post view:
  - views per day since publishing, with a "published" marker at day 0, exam bands, and the post's own update dates;
  - a "first 7 days" vs "last 7 days" pair of numbers in words;
  - top 5 sources as a bar list;
  - engagement in a separate card (source: reads count);
  - Search Console in its own card when connected (Part C).

  MUST, M.
- Small multiples of the top 12 posts on a shared scale. COULD, M. **[server]**

### B6 Sources, countries, devices, pages
- Channels as a sorted bar list with named rows (WhatsApp, Old blog, Google, Direct). Value and whole-percent share at the
  bar end. MUST, S.
- Countries: sentence "N% of views came from Tanzania" plus a bar list. Then Tanzanian regions with the planned "from the
  network's location" note. Flags are optional and decorative (emoji flags render poorly on Windows: use text). MUST, S.
- Devices: screen classes as a 3-to-4-row bar list (phone, tablet, desktop), not a donut. MUST, S.
- A change column on each dim table ("vs previous"), complete days only, hidden under the 50-view floor. SHOULD, M.
  **[server]**
- Hour x weekday heatmap (Month or longer, one hue, table beside it, Monday first). COULD, M. **[server]**
- Pages: section bars first, then pages, with "(other pages)" explained. Already planned. Add CSV. SHOULD, S.

### B7 Events, search terms, 404s, data quality
- Engagement: two separate card groups as planned. Each card gets a "vs previous" chip under the same floors as the
  Overview. SHOULD, M. **[server]**
- Search terms and 404s:
  - "fewer than 5" for small counts;
  - "no results" as a word mark, not a colour;
  - a 404 row shows "first seen" and "last seen" days, so the owner can tell a broken link from an old one.

  "Fewer than 5" and the word mark: MUST, S. First and last seen: SHOULD, M. **[server]**
- Data quality: a strip calendar of the range (one square per day: data, estimated, gap with its state). It is the
  quickest way to see "is this chart whole?". SHOULD, M (uses `states` and `estimated`, no server change).
- Dashboard cards "Views today (so far)" and "Average daily visitors (7 days)" with a sparkline and no percent (today is
  partial). MUST, S.

### B8 Polish and contrast
- Add to the look checks:
  - comparison lines and dotted "so far" segments as marks (3:1 against the card);
  - change chips as text (4.5:1);
  - the heatmap's lightest step at 3:1 against the card, or a border on it.

  MUST, S.
- Long labels: 80-character campaign names and Swahili titles truncate with an ellipsis, and the full text is in the
  tooltip and table. MUST, S.
- Wording check over new strings: "Not enough data yet", "so far", "fewer than 5", "vs previous 7 days" all pass
  `wording.test.ts`. MUST, S.
- Number formatting in one helper (`en` grouping, 24-hour time, `TSh` with 0 decimals for Part C). SHOULD, S.

### Server gaps (not in the B1 routes today)
1. **Previous-period figures for `overview`, `dim/:dim` and `events`**: totals over the previous same-length range, plus
   their `estimated` and `gaps`, so the app can refuse a comparison honestly. Today only `posts` with rising/falling
   carries `previous`.
2. **The previous period's daily series on `overview`**, for the faint line.
3. **Visitors per day on `overview`** (if the answer gives only the average). Needed for the visitors sparkline.
4. **Per-row daily series on `posts`** (last 30 days, about 30 numbers x at most 200 rows). Alternatively a separate
   `posts?spark=1` within the one-batch budget.
5. **`from`/`to` custom ranges** on every route, whitelisted as ISO dates and capped by `MAX_DAYS`, with the previous range
   derived from them.
6. **Hour x weekday totals** (`dim/hour` or a new grouping over `st_hour` or AE), exact views only, estimated hours
   flagged.
7. **First and last seen day per 404 path** (`MIN(day)`, `MAX(day)` over `st_event_day`).
8. **Week and month buckets** can be made in the app from daily rows. No server need unless All time passes `MAX_DAYS`.

---

## Sources (all read 2026-12-13)

1. Plausible, "Metrics definitions". https://plausible.io/docs/metrics-definitions [official page]
2. Plausible, "Compare stats" (previous period, year over year, custom, match day of week, today vs same hours yesterday,
   two lines on the graph, arrows on top stats). https://plausible.io/docs/compare-stats (served at
   ingest.plausible.io/docs/compare-stats in search) [official page]
3. Plausible, "Guided tour" (presets, intervals, dotted current period, locations as lists, current visitors in last
   5 minutes). https://plausible.io/docs/guided-tour [official page]
4. Fathom, "Dashboard" (metrics, + Add comparison, grouping options, per-site time zone, realtime).
   https://usefathom.com/docs/start/dashboard [official page]
5. Google Search Console Help, "Performance report: About the data" (preliminary data dotted, complete days by default).
   https://support.google.com/webmasters/answer/17011364?hl=en-GB [official page]; dates in Pacific Time per
   https://support.google.com/webmasters/answer/17011259 (seen in search summary, not opened) [official page]
6. Google Search Central blog, "An improved way to view your recent performance data" (24-hour view, local time zone,
   dotted preliminary data), Dec 2024. https://developers.google.com/search/blog/2024/12/recent-data-search-console
   (seen in search summary) [official page]; Search Console Help 7576553 (fresh data dotted).
   https://support.google.com/webmasters/answer/7576553 [official page]
7. Cloudflare, "Web Analytics: High-level metrics" (visit = referrer not this host; page view = HTML response).
   https://developers.cloudflare.com/web-analytics/data-metrics/high-level-metrics/ [official page]
8. Google Analytics Help, "[GA4] Data thresholds". https://support.google.com/analytics/answer/9383630 [official page]
9. Jetpack, "Navigating the Traffic dashboard". https://jetpack.com/support/jetpack-stats/traffic-dashboard/ [official page]
10. Google Analytics Help, "[GA4] Annotations" (seen through search summary; title 60 and description 150 characters, line
    charts, CSV export). https://support.google.com/analytics/answer/15884203 [official page]
11. Ghost, "Native analytics". https://ghost.org/help/native-analytics/ [official page]
12. Blogger API v3, "PageViews: get" (ranges 7DAYS, 30DAYS, all).
    https://developers.google.com/blogger/docs/3.0/reference/pageViews/get [official page]
13. Blogger Buzz, "Introducing Blogger Stats" (2010; the body did not load, so facts come from the search summary of that
    post: real time, built in, exclude own views). https://blogger.googleblog.com/2010/08/introducing-blogger-stats.html
    [independent: official blog but old and not read in full]
14. Sneeit, "Understand more about Blogger stats" (Now/Day/Week/Month/All time pills, posts, traffic sources, audience), and
    Chron "What is a pageview on Blogspot" (counts differ from other tools). https://sneeit.com/understand-more-about-blogger-status ,
    https://smallbusiness.chron.com/pageview-blogspot-59699.html [unverified]
15. Nielsen Norman Group, "Dashboards: Making Charts and Graphs Easier to Understand".
    https://www.nngroup.com/articles/dashboards-preattentive/ [independent]
16. Edward Tufte, "Sparkline theory and practice".
    https://www.edwardtufte.com/notebook/sparkline-theory-and-practice-edward-tufte/ [independent]
17. Substack, "Dashboard" announcement (home tab: subscribers, views, open rate over 30 days).
    https://on.substack.com/p/dashboard [official page]
18. Google Analytics blog, "Back to basics: comparing days of week" (2009), via search summary.
    https://analytics.googleblog.com/2009/07/back-to-basics-comparing-days-of-week.html [independent]
19. Discourse Meta, "Suggestion: ignore current day on the forum stats".
    https://meta.discourse.org/t/suggestion-ignore-current-day-on-the-forum-stats-in-admin/182131 [unverified]
20. Unicode CLDR `supplementalData.xml`, `weekData/firstDay` (TZ falls under 001 = Monday; KE under Sunday), checked in the
    raw file, plus Node's `Intl` output for `sw-TZ` and `en-TZ` on this machine.
    https://github.com/unicode-org/cldr/blob/main/common/supplemental/supplementalData.xml [official page]
21. Pew Research Center, "How Pew Research Center uses small multiple charts" (2018).
    https://www.pewresearch.org/decoded/2018/12/20/how-pew-research-center-uses-small-multiple-charts/ [independent]
22. CDC COVE, "Small multiples". https://www.cdc.gov/cove/data-visualization-types/small-multiples.html [independent]
23. Matomo FAQ, "How do I find the movers and shakers".
    https://matomo.org/faq/general/how-do-i-find-the-movers-and-shakers-increasers-and-decreasers/ [official page]
24. Matomo forum and issue threads on the Insights thresholds (via search summary). https://issues.matomo.org/19437
    [unverified]
25. W3C WAI, "Complex images" tutorial. https://www.w3.org/WAI/tutorials/images/complex/ [official page]

Pages that did not load (named so nobody relies on them): GA4 Reports snapshot help (9212670, time-out and then no detail),
Plausible dashboard-guide and dashboard-graph (404), Simple Analytics dashboard docs (404), Matomo Insights FAQ (404),
Stephen Few "Save the pies for dessert" (PDF not readable through the fetcher).
