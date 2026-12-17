# Ad networks for mayobebros.com: Adsterra, Adcash and Google AdSense

Read-only research, done 13 December 2026. Nothing was signed up for. Every claim carries a tag:
**[official]** = the network's own page (or the IAB / Google page named), **[independent]** = a third party,
**[unverified]** = seen only in marketing, forums or blogs, or not checked against a primary source. All pages were read on
2026-12-13 unless another date is given. Marketing pages are not proof of earnings or approval rates.

## Summary table

| Item | Adsterra | Adcash | Google AdSense |
| --- | --- | --- | --- |
| 1. Formats | Popunder, Social Bar, Native, Banner, Smartlink; popunder promoted first [official] | Autotag (pop-under, interstitial, in-page push, video slider) promoted; banners possible manually [official] | Display, in-feed, in-article, Auto ads; no pop-unders allowed [official] |
| 2. Approval | "About 10 minutes", no traffic minimum, discretionary [official] | Compliance review, no stated minimum or time [official] | Days to 2-4 weeks; **Swahili is not a supported language** [official] |
| 3. Payments (Tanzania) | $5 to $1,000 by method, 2-week hold, twice a month; no mobile money [official] | $5 to $100 by method, NET+30 default (faster costs 3-10%) [official] | $100 threshold; Western Union listed for Tanzania; 5% Tanzanian withholding [official] |
| 4. Revenue basis | CPM mostly; no credible Tanzania figure [unverified] | CPM/CPC/CPA; no credible Tanzania figure [unverified] | CPC/CPM rev share; no credible Tanzania figure |
| 5. Consent / TCF | Not on IAB Global Vendor List v189; terms require a cookie consent message [official] | Not on IAB GVL v189; terms require a privacy-policy disclosure [official] | On GVL (id 755); certified CMP needed only in EEA/UK/CH [official] |
| 6. CSP / tech | Script tags (iframe-sync banners, async native); domains not published [official] | JavaScript zone tags, optional anti-adblock code; domains not published [official] | Only strict nonce CSP supported, with `'unsafe-eval'` [official] |
| 7. Reputation | Named in malvertising research 2016-2019 and a 2024 East Africa report [independent] | Malvertising incident 2015, nothing recent found [independent] | Large, policy-driven; ban complaints exist but no malvertising-network reports found [unverified] |
| 8. Search / AdSense | Popunders on the site would **disqualify AdSense** on the whole site [official] | Same: Autotag's pop-under conflicts with AdSense [official] | Other networks allowed on the page if they are not pop-unders and do not look like Google ads [official] |
| 9. API | Publisher API, `X-API-Key` token [official] | Reporting API with a token from username/password [official] | AdSense Management API v2, OAuth 2.0 (`adsense.readonly`) [official] |

## 1. Ad formats

**Adsterra.** The publisher page lists Popunder (Onclick), Social Bar (in-page push and interstitials), Native Banners,
Smartlink and Banners. It calls popunders "one of the highest-paid formats" and also sells an anti-adblock feature
[official, https://adsterra.com/publishers/]. You pick formats per site when you add it and can add more later. A
"BOOST CPM" toggle "allows all ad types"; when it is off, some ad types are kept out "if your audience is sensitive"
[official, https://adsterra.com/blog/set-up-publishers-dashboard/]. So a banner-and-native-only setup looks possible, but
exactly which ad types the toggle removes is not documented publicly [unverified].

**Adcash.** The publisher page names Video, Pop-Under, In-Page Push, Interstitial and Display ads
[official, https://adcash.com/publishers/]. The promoted product is **Autotag**, one tag that rotates pop-under, in-page
push, interstitial and video slider. Formats can also be chosen one by one ("zones"), including display banners in
skyscraper, rectangle and leaderboard sizes [official, https://adcash.com/blog/adcash-publisher-platform-guide/]. Native
ads appear only in advertiser copy; no publisher native format was found [official, same page]. Banner-only use looks
possible by creating only banner zones [official].

**AdSense.** Display, in-feed, in-article and Auto ads. Google ads may not be shown in pop-ups or pop-unders
[official, https://support.google.com/publisherpolicies/answer/48182].

## 2. Approval

**Adsterra.** Sign up, confirm email, add a site; approval "about 10 minutes"; "no traffic or other limits"
[official, https://adsterra.com/publishers/]. The terms (last updated 29.06.2026) allow refusal of sites with
"Inappropriate Content" or "extremely limited audiences", and bar sites with "hidden redirects or parent page redirects"
[official, https://adsterra.com/publishers-terms-managed/, cl. 4.2]. No language or country restriction was found;
Tanzanian traffic and Swahili content are not mentioned anywhere [official, absence]. Trustpilot reviewers report
rejections and bans with no clear reason [unverified, https://ca.trustpilot.com/review/adsterra.com].

**Adcash.** "Our compliance team will review it"; no review time or traffic minimum stated; most major languages
accepted [official, https://adcash.com/blog/adcash-publisher-platform-guide/]. Its legal page lists prohibited
content (violence, hate, spam, hacking, drugs, weapons, IP infringement, "any other content deemed inappropriate by
Adcash in its sole discretion") [official, https://adcash.com/legal/, 6.1]. Swahili and Tanzania: not mentioned.

**AdSense.** Review "usually takes a few days" but "can take 2-4 weeks"
[official, https://support.google.com/adsense/answer/7584263]. Reasons a site is not ready include too little unique
content, a poor experience, an unreachable site or policy violations
[official, https://support.google.com/adsense/answer/12176698]. **Swahili (Kiswahili) is not in the list of languages
allowed as a site's primary language**; English is [official, https://support.google.com/adsense/answer/9727]. The site
must therefore be primarily English, and Swahili-only pages may not earn or may be flagged. The often-quoted rules
"18 or older, site one month old, indexed" come from community posts, not an official page found today [unverified].

## 3. Payments for a publisher in Tanzania

**Adsterra** [official, https://help-publishers.adsterra.com/en/articles/5385757-receiving-and-tracking-payouts]:

| Method | Minimum | Fee |
| --- | --- | --- |
| PayPal (Hyperwallet) | $25 | $0.65 |
| WebMoney | $5 | 1-2% |
| Paxum | $5 | $1 |
| Wire transfer | $1,000 | $50 (USD) |
| Local bank transfer (Hyperwallet) | $25 | $7 + exchange rate |
| USDT / Bitcoin | $100 | 1% + network fee |

Payouts run on the 1st-2nd and 16th-17th, after a **2-week hold**; options "vary by account"; wire and local bank need
KYC. Whether Hyperwallet local bank transfer covers Tanzania was not found [unverified]. **No mobile money** (M-Pesa,
Tigo Pesa, Airtel Money) was found for any of the three networks.

**Adcash.** Bank transfer 100 USD/EUR; PayPal, Revolut, Skrill 5; Bitcoin/USDC 50 (one article) or 5 (another). Default
NET+30 with nothing kept; NET+15 keeps 3%, NET+7 keeps 5%, NET+1 keeps 10%; "minimum amounts can be changed"
[official, support.adcash.com articles 315, 329, 364, as quoted in search snippets; the article bodies did not load, so
treat the exact numbers as needing a check in the account].

**PayPal in Tanzania** is widely reported as send-only, so PayPal payouts may not be receivable
[independent, https://www.paypal-community.com/t5/Payments-Archives/Why-can-t-Tanzanian-s-receive-money-in-PayPal/td-p/2810996;
PayPal's own help page confirms send-only countries exist without listing them,
https://pep.paypal.com/tm/cshelp/article/why-does-my-paypal-account-have-only-send-capabilities-help1027].
Crypto payouts may raise legal and tax questions in Tanzania [unverified, not researched].

**AdSense.** Threshold $100 (or local equivalent) [official, https://support.google.com/adsense/answer/1709871].
Western Union Quick Cash is listed for Tanzania with a per-payment limit of 7,000 EUR / 2,000 USD
[official, https://support.google.com/adsense/answer/2850006]. Wire transfer availability for Tanzania was not confirmed
today [unverified; check the Payments page in the account]. Google withholds **5%** on AdSense payments to Tanzanian
payees [official, https://support.google.com/product-documentation/answer/16349838].

## 4. Revenue basis and earnings

Adsterra and Adcash pay mainly per thousand impressions (CPM), with CPC/CPA on some formats [official, publisher pages].
AdSense is a revenue share on clicks and impressions [official]. **No credible earnings figure for Tanzanian or East
African traffic was found for any network.** Adsterra's own blog lists African CPM examples for "XXX and niche" popunder
traffic (Tanzania absent) [official but marketing, https://adsterra.com/blog/geos-with-high-cpm-rates-for-publishers];
blogs quote Tier 3 ranges of $0.30-$1.50 CPM [unverified, https://affmaven.com/adsterra-review/]. Do not plan on any
number until real traffic has been measured.

## 5. Privacy and consent

- **IAB TCF:** the current Global Vendor List (version 189, updated 2026-12-10) has **no vendor named Adsterra or
  Adcash**; Google Advertising Products is vendor 755 [official, https://vendor-list.consensu.org/v3/vendor-list.json,
  searched by name]. A TCF consent string therefore cannot target the two smaller networks.
- **Adsterra terms** (cl. 4.9): the site "must contain a privacy policy section that clearly discloses any data
  collection" and "the cookies consent message should be provided to each visitor" [official,
  https://adsterra.com/publishers-terms-managed/]. A vendor directory says Adsterra scripts must be held until opt-in
  [independent, https://www.consentstack.io/vendors/adsterra].
- **Adcash legal page** (5, 5.2): the publisher must disclose data collection and that third parties may place cookies
  or web beacons; no consent mechanism specified [official, https://adcash.com/legal/].
- **AdSense:** a Google-certified, TCF-integrated CMP is required only for EEA, UK and Switzerland traffic [official,
  https://support.google.com/adsense/answer/13554116]. For Tanzanian readers the site's own Accept notice can decide
  whether the script is inserted at all.
- All three can be loaded only after Accept because the site inserts the script itself; none needs to run before
  consent [assessment, not a network statement]. Which cookies each script sets was not published by any of them and
  would have to be observed in a browser [unverified].

## 6. Technical fit (strict CSP, ads.txt, speed)

- **AdSense CSP:** Google says "we only support strict CSP" because "the domains that the AdSense ad code uses change
  over time", and its recommended policy is `script-src 'nonce-{random}' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic'
  https: http:` [official, https://support.google.com/adsense/answer/16283098]. Hashes are not mentioned. This clashes
  with the site's rules (static pages cannot carry a per-request nonce; the site forbids `'unsafe-eval'`). A
  hash-plus-`'strict-dynamic'` policy may work in modern browsers but is outside what Google supports [assessment].
- **Adsterra:** banners and Social Bar come as "iFRAME Sync" scripts, Native Banners as "JSAsync" [official,
  https://adsterra.com/blog/how-to-add-ads-to-wix-website-with-ad-codes/]. Script and frame domains are not published;
  they must be read from the code in the dashboard and watched in a browser, and may change.
- **Adcash:** a JavaScript tag per zone, with or without anti-adblock code [official,
  https://adcash.com/blog/adcash-publisher-platform-guide/]. Its terms forbid putting tags in iframes without written
  approval (7.10) [official, https://adcash.com/legal/]. Domains not published.
- **ads.txt:** all three use ads.txt lines in the standard IAB format; the exact line (account id) comes from each
  dashboard. No line is given here on purpose. No Adsterra or Adcash ads.txt help article was found.
- **Speed:** no independent Core Web Vitals measurement of Adsterra or Adcash tags was found. Google's guidance on
  loading ads without hurting speed (lazy loading, reserving space) is at https://web.dev/articles/loading-ads-page-speed
  [official]. Measure on this site before and after.

## 7. Reputation and risk

**Adsterra.** Check Point named Adsterra the central party in the "Master134" malvertising campaign; Adsterra denied it
[independent, TechTarget, 30 April 2019,
https://www.techtarget.com/cybersecurity/feature/Inside-Master134-Adsterras-history-shows-red-flags-abuses; the article
also cites Malwarebytes 2016 and FireEye 2017 reports]. Qurium traced redirect chains from hacked **East African media
Facebook pages** (Nation Media Group) to Adsterra-linked infrastructure, ending in spam notifications and scareware
[independent, 7 February 2024,
https://www.qurium.org/forensics/uganda/adsterra-used-to-promote-malicious-content-using-hacked-facebook-pages/]. Note:
that abuse was by Adsterra's customers, not on Adsterra's publishers' own sites. Trustpilot reviews from 2025-2026
report bans near payout time [unverified]. The terms let Adsterra hold payment during investigations (5.17), suspend
without notice (7.1) and keep the balance on termination for cause (7.5), and give "no warranties" on ad content (10)
[official]. Adsterra says it scans creatives, landing pages and delivery paths [official, 5 May 2026,
https://adsterra.com/blog/adsterra-malvertising-prevention-techniques/].

**Adcash.** Malwarebytes documented auto-redirecting Adcash-linked ads leading to exploit kits and ransomware in November
2015; Adcash acted after being told [independent,
https://www.malwarebytes.com/blog/news/2015/11/the-casino-malvertising-campaign]. No recent research was found.
Third-party listings report late payments [unverified, https://www.affpaying.com/Adcash]. Its terms allow suspension
without notice and set-off of unpaid earnings against a penalty (4, 6.1, 12.3) [official, https://adcash.com/legal/].

**AdSense.** No malvertising-network reports found; account disablements for "invalid traffic" are a common forum
complaint [unverified].

## 8. Search engines and AdSense together

- **AdSense placement policy:** "Publishers are not permitted to place Google ads on sites that contain or trigger
  pop-unders", sites may have at most three pop-ups, and pop-ups "may not interfere with site navigation"
  [official, https://support.google.com/adsense/answer/1346295]. The program policies also bar sites that "redirect users
  to unwanted websites" and make the publisher responsible that "no ad network or affiliate" uses such methods
  [official, https://support.google.com/publisherpolicies/answer/48182].
- **Other networks on the same page:** allowed. Under "Ads on the same page or site as another publisher": "you may place
  your ad code on the same page as the other publisher's ad code", and "Publishers may not implement Google ads in a
  manner that disguises the ads in any way" [official, https://support.google.com/adsense/answer/1346295]. Adcash's own
  terms likewise require non-Adcash ads on a page to be visually distinct (7.4) [official].
- **So:** AdSense plus Adsterra/Adcash **banners or native** can coexist; AdSense plus **any pop-under** (Adsterra's
  default, Adcash's Autotag) cannot. Publishers who combine them use display-only units from the second network.
- **Search:** Google Search Central warns that intrusive interstitials and dialogs can lead to "poor search performance"
  [official, https://developers.google.com/search/docs/appearance/avoid-intrusive-interstitials]. Pop-unders are not
  named there. Chrome's Abusive Experience Report lists "Auto Redirect", "Fake Messages" (ads resembling chat apps,
  warnings or notifications) and "Malware or Unwanted Software" [official,
  https://support.google.com/webtools/answer/7347327]. Social Bar and in-page push imitate notifications, so they risk
  the "Fake Messages" category depending on the creative [assessment].

## 9. Reporting tools for the admin app

- **Adsterra:** Publisher API at `https://api3.adsterratools.com/publisher`, GET only, token sent as `X-API-Key`; stats
  by date, domain, placement, country; JSON/CSV/XML [official,
  https://adsterra.com/blog/how-to-use-adsterra-publishers-api/, docs https://docs.adsterratools.com/public/v3/publishers-api/].
- **Adcash:** "Publisher Reporting API" with a token generated from username and password [official,
  https://adcash.com/blog/adcash-publisher-platform-guide/]; endpoint documentation was not found publicly [unverified].
- **AdSense:** Management API v2, `accounts.reports.generate` (and `generateCsv`), OAuth 2.0 with the
  `adsense.readonly` scope, `ESTIMATED_EARNINGS` metric, `accounts.payments.list` [official,
  https://developers.google.com/adsense/management/reference/rest/v2/accounts.reports/generate].

## Recommendation for this site

AdSense remains the best fit for an education-and-news site with a strict privacy posture: it is on the IAB vendor list,
has no pop-under formats, a read-only OAuth API, and no malvertising-network history found. Its costs are real: Swahili
is not a supported primary language (keep the site primarily English), the $100 threshold with Western Union or wire
and 5% withholding, and Google supports only a nonce-based CSP with `'unsafe-eval'`, which the static site does not
do today.

Avoid pop-unders, Social Bar, interstitials, Smartlinks and Adcash Autotag entirely: they break AdSense eligibility for
the whole site and risk Chrome's abusive-experience filters and readers' trust. If AdSense is refused, Adsterra or Adcash
**banners only** are a possible fallback, accepting their weaker reputation, opaque bans and no TCF registration.

Check by hand before signing up: which payout methods the dashboard offers for Tanzania (and whether PayPal can receive),
the AdSense CSP in Report-Only mode, the exact script and frame domains each tag loads, the ads.txt line in each
dashboard, and the current Adsterra/Adcash terms.
