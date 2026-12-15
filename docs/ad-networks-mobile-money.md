# Ad networks that can pay a Tanzanian publisher by mobile money or Skrill

Read-only research, 13 December 2026. Nothing was signed up for and no personal data was entered anywhere. Every
page was read on 2026-12-13 unless another date is given. Tags: **[official]** = the company's own page,
**[independent]** = a third party (press, review, regulator), **[unverified]** = marketing, forums, aggregators, or not
confirmed from a primary source. A network's claims about earnings are never treated as fact here.

Follows `docs/ad-networks-comparison.md` (Adsterra, Adcash, AdSense). Its finding stands: **none of those three offers
mobile money.** This document widens the search to other networks, Skrill (owner's request) and payout routes.

## Summary table

| Option | Formats fit (no pop/push) | Entry bar | Payout methods a Tanzanian could use | Mobile money / Skrill | Verdict |
| --- | --- | --- | --- | --- | --- |
| **AdSense** (see earlier doc) | Yes | Content review; Swahili not a supported language | Western Union Quick Cash, wire (unconfirmed for TZ); $100; 5% withholding | Neither; bank, then bank app to M-Pesa | Short list #1 |
| **Infolinks** | Mostly (in-text, in-fold, in-article; check that interstitial can be off) | No traffic minimum [independent] | PayPal, Payoneer, wire, ACH; $50, Net-45 [independent] | Neither directly; PayPal then M-Pesa (new link) | Short list #2 |
| **Adcash** (banners only) | Only if Autotag is never used | Compliance review | Skrill, PayPal, Revolut from 5; bank 100 [official snippet] | **Skrill** (then Airtel Money) | Short list #3 |
| Adsterra (banners only) | Only with pop formats off | ~10 min, no minimum | PayPal via Hyperwallet $25, Paxum, WebMoney, USDT, wire [official] | Neither | Fallback (earlier doc) |
| Monetag / PropellerAds | **No** (pop-under, push, in-page push, vignette, interstitial) | None | PayPal, Payoneer, Skrill $5 [official, 2024 article] | Skrill | Rejected |
| HilltopAds | Mainly pop; one 300x250 banner [independent] | None | PayPal, Paxum, crypto, wire [independent] | Neither | Rejected |
| AdMaven | Pop/redirect focus | None | PayPal, Payoneer, Paxum, crypto [official] | Neither | Rejected |
| ExoClick | Adult-focused | None | BitPay, crypto, Paxum, wire [official] | Neither | Rejected |
| Ezoic | Yes | **250,000 users/month** for new sites since Feb 2026 [official] | Wise, PayPal, Payoneer, check; $20 [official] | Neither | Rejected (traffic) |
| Media.net, Mediavine/Journey, Raptive, Setupad, Playwire, Taboola, Outbrain, MGID, Revcontent | Yes | High traffic and/or US/UK traffic | PayPal / Payoneer / wire, $100+ | Neither | Rejected |
| African networks found (Suss Ads, Ad Dynamo, Eskimi/Seebait, Dochase) | n/a | n/a | No publisher payout terms published | None found | No usable option |

**Bottom line:** no ad network was found that officially pays a publisher straight to M-Pesa, Airtel Money, Mixx by
Yas (Tigo Pesa) or HaloPesa. Skrill is the only official "wallet" route, and Skrill's own Tanzania fee page lists an
**Airtel** mobile-wallet withdrawal. PayPal became a second possible route in 2026 (M-Pesa and KCB integrations).

## 1. Payout routes that end in Tanzanian shillings

### Skrill (owner's request)
- **Can a Tanzanian use it?** Skrill serves "all countries available on our account registration form under the
  'Country of residence' drop-down"; the only exclusion named is India (no new registrations); non-EEA, non-US
  countries are served by Skrill Limited [official, https://www.skrill.com/en/support/question/11/]. Tanzania appears in
  the country selector of the fee page [official, https://www.skrill.com/en/siteinformation/fees/tza/]. Whether the
  sign-up form accepts Tanzania today must be checked by hand (not tried: no sign-up).
- **Verification and limits:** an account can send and receive "up to a limited amount" unverified; limits are "set
  dynamically depending on your verification status"; ID (passport, ID card, driving licence) and proof of address
  (utility bill under 90 days, same name) are asked for [official, https://www.skrill.com/en/support/question/12/do-i-need-to-verify-my-identity/,
  https://skrill.com/en-us/support/question/8]. Mobile wallet withdrawal needs a fully verified account [official,
  https://www.skrill.com/gr/support/question/77/].
- **Withdrawing in Tanzania** (Tanzania fee page, `/fees/tza/`) [official, https://www.skrill.com/en/siteinformation/fees/tza/]:
  - **Airtel (mobile wallet): 1.45%.** No M-Pesa, Tigo/Mixx or HaloPesa line. For comparison the Kenya page lists
    both "Airtel 1.45%" and "M-Pesa 1.45%" [official, https://www.skrill.com/en/siteinformation/fees/ken/], and the UK
    page lists no Airtel, so the TZ list is country-specific.
  - Bank transfer: EUR 5.50. Neteller 3.49%. No card withdrawal listed for TZ.
  - **Currency conversion: 4.49%** on any conversion (a USD balance paid out as TZS is converted). Mobile wallet
    payouts "are always sent in the local currency" and limits "vary depending on the mobile wallet operator"
    [official, question/77].
  - Receiving money: free "where no currency conversion is involved".
  - **Inactivity: EUR 5.00 a month** after 6 months without a login or transaction.
  - Administration fees up to EUR 150 for "inaccurate information or non-cooperation" or prohibited transactions.
- **Cost example (arithmetic, not a quote):** USD 50 from a network, USD account, withdrawn to Airtel Money:
  4.49% FX + 1.45% = about 5.9%, roughly USD 3, plus any Airtel cash-out tariff if cash is taken out.
- **Reputation:** many account-restriction and closure complaints exist, mostly UK, US and Portuguese users; UK
  Financial Ombudsman decisions describe closures without notice and held balances [independent,
  https://www.financial-ombudsman.org.uk/decision/DRN-6040852.pdf, https://www.complaintsboard.com/skrill-b120703].
  One South African reviewer reports a 2023 closure [unverified, https://www.smartcustomer.com/reviews/skrill.com?page=2].
  **No 2025-2026 report specific to Tanzanian users was found** (absence, not proof of safety).

### PayPal (new in 2026)
- The earlier doc found PayPal widely reported as send-only in Tanzania. Two 2026 changes:
  - **Vodacom M-Pesa x PayPal** (announced 26 May 2026): eligible customers link PayPal in the M-Pesa Super App and
    "withdraw funds from PayPal back into their M-Pesa wallets" [independent, https://africa.com/vodacom-m-pesa-and-paypal-partner-to-expand-access-to-global-digital-payments-for-tanzanians/].
    Vodacom "has not disclosed fees, transaction limits or a firm launch date" [independent, https://tech.africa/mpesa-tanzania-paypal/,
    published 31 May 2026]. No vodacom.co.tz page was found.
  - **KCB Bank Tanzania x PayPal** (6 November 2026): customers can "Receive international payments from customers
    and clients around the world" and "Withdraw PayPal balances directly into their KCB accounts in Tanzanian
    shillings"; no fees or limits stated [independent, press release on
    https://africa.com/apo/kcb-bank-tanzania-becomes-the-first-bank-to-integrate-paypal-services-into-its-mobile-app-connecting-tanzanians-to-global-payments].
  - Whether a Tanzanian PayPal account may now **receive business payouts** from an ad network is not stated by
    PayPal (paypal.com refused the fetch). Ezoic warns a PayPal payout fails when the account is "restricted from
    receiving international payments" [official, https://support.ezoic.com/kb/article/ezoic-payments].

### Payoneer
- No Payoneer-to-M-Pesa withdrawal exists for Tanzania; the usual route is Payoneer, Tanzanian bank, then the bank
  app to M-Pesa (CRDB SimBanking, NMB Mkononi, NBC) [unverified, https://mctaba.com/learn/tanzania/get-paid-from-abroad-tanzania].
  Payoneer's pricing page refused the fetch; third parties cite about USD 29.95 a year (waived over USD 2,000) and
  up to 3-3.5% FX [unverified, G2/ERPResearch via search]. Whether TZS bank withdrawal is offered is disputed [unverified].

### Wise
- Tanzania is not in Wise's list of countries where you can hold money; sending TZS to Tanzania is "not quite there
  yet" [official, https://wise.com/help/articles/2813542, https://wise.com/ae/send-money/send-money-to-tanzania].
  Not usable for a Tanzanian resident today.

### Grey (USD account for Tanzanians, payout to mobile money)
- Grey offers Tanzanians a USD, EUR or GBP receiving account and pays out to M-Pesa, Tigo Pesa and Airtel Money
  [official, https://grey.co/tanzania, https://grey.co/blog/send-money-to-mpesa]. TZS withdrawal: mobile money about
  USD 0.50, bank about USD 1, plus **1% conversion** (updated 9 August 2026) [official,
  https://support.grey.co/en/articles/6583933-withdrawal-fees-tzs]. Incoming USD: 0.8% (min USD 2, max USD 10) for
  ACH, USD 20 for Fedwire [official, https://grey.co/blog/fees-and-charges-on-grey]. Grey is "not a bank", registered
  with FinCEN [official]. Whether an ad network will pay a non-US publisher into a US account held at Grey, and
  whether Grey accepts ad-network payouts, was **not found** [unverified]. AdSense in particular may require a bank in
  the payee's country (not checked today).

## 2. Candidates checked

### Infolinks
- Formats: in-text, in-fold, in-article, in-frame, and an interstitial ("InScreen") [unverified, reviews]; whether
  the interstitial can be switched off must be checked in the dashboard.
- Approval: no traffic minimum, review in about 48 h [independent, https://www.adpushup.com/blog/infolinks-review-factsheet-overview-pros-and-cons/].
- Payout: PayPal, Payoneer, eCheck, ACH, wire (wire USD 100), threshold USD 50, Net-45 [independent, same; official
  Infolinks payment page not reached]. **No Skrill or mobile money.**
- Consent, CSP, ads.txt: not documented in what was read [unverified].

### Adcash (banners only)
- Covered in the earlier doc. Payout: "Bank transfer 100 USD/EUR; PayPal, Revolut, **Skrill 5**", default NET+30,
  faster payment costs 3-10% [official, support.adcash.com articles 315, 329, 364 as quoted in search snippets; bodies
  did not load]. Skrill also listed by third parties [independent, https://www.adpushup.com/blog/adcash-review-factsheet-overview-pros-and-cons/].
- Formats: Autotag (pop-under, interstitial, in-page push) is promoted; banner zones exist [official, earlier doc].
- Not on the IAB vendor list; 2015 malvertising incident; late-payment reports [earlier doc].

### Monetag (formerly PropellerAds' publisher side)
- Formats: "MultiTag, OnClick Popunder, Vignette Banners, Push Notification, In-Page Push, Interstitial and
  SmartLink" [official, https://wordpress.org/plugins/monetag-official/]. No ordinary banner; the "vignette banner"
  is a full-page format shown on arrival. **Every format is one the owner refuses.**
- Payout: PayPal 5, Payoneer 20, Skrill 5, WebMoney 5, wire 500; weekly needs 10,000+ daily visitors [official,
  https://propellerads.com/blog/pub-weekly-payouts-from-5-best-conditions-on-the-market/, updated 7 May 2024]. Monetag
  minimum "from $5, depending on the payment method" [official, https://intercom.help/monetag/en/articles/9154493-monetag-priority-program].
  PropellerAds publishers moved to the Monetag name [unverified, Trustpilot reviews from 2022].

### HilltopAds
- Pop-under, in-page, video, MultiTag and one 300x250 banner [independent, https://affninja.com/hilltopads-review/].
  Payout PayPal, Paxum, Capitalist, USDT, Bitcoin, WebMoney, wire; minimum USD 20 to 50 by source [independent,
  conflicting]. Official page refused the fetch. No Skrill.

### AdMaven
- Payout: PayPal (fee USD 1, min 1), Payoneer (min 10), Paxum, WebMoney, Capitalist, Bitcoin, USDT, wire 800 [official,
  https://publishers-help.ad-maven.com/en/article/payment-method-fees-policy-1ltqfqd/]. No Skrill. Known for pop-unders
  and redirect formats [unverified].

### ExoClick
- Payout: BitPay 25, crypto 50, Paxum 20, wire 200; weekly or monthly [official,
  https://docs.exoclick.com/docs/faqs/publishers/earnings-payments/payment-options-timescales]. No Skrill or mobile money.
  Mainly adult advertisers [unverified]: wrong for an education site.

### Ezoic
- Payout: Wise, PayPal (up to 4% FX), Payoneer (2%, USD 15 to receive USD), check; USD 20; Net 30 [official,
  https://support.ezoic.com/kb/article/ezoic-payments]. New sites need **250,000 monthly users** since 19 February
  2026; smaller ones may join an "Incubator" [official, https://support.ezoic.com/kb/article/getting-started-ezoics-requirements].

### Premium managers and native networks
- **Mediavine Journey:** 5,000 sessions a month, and qualifying traffic must come from "the U.S., the U.K., Canada,
  Australia, Germany, France or the Netherlands" [official, https://help.mediavine.com/what-does-it-take-to-get-approved-by-mediavine].
  Tanzanian readers do not count. Payout PayPal, Wise/Payoneer USD, wire, USD 100+ [official, https://help.mediavine.com/mediavine-payment-methods].
- **Raptive:** 25,000 monthly pageviews since October 2025 [independent, https://www.searchenginejournal.com/raptive-drops-traffic-requirement-by-75-to-25000-views/558780/].
- **Setupad:** 100,000 monthly visitors [unverified, comparison sites]. **Playwire:** no public figure found.
- **Media.net:** invitation-based, English content, mainly US/UK/Canada traffic [unverified, reviews only].
- **Taboola:** 500,000 to 1 million pageviews reported [unverified]. **Outbrain** (now Teads): "any scale" if guidelines
  are met [official, https://www.outbrain.com/help/publishers/kind-publishers-work-outbrain], reviews cite millions [unverified].
- **MGID:** PayPal, Tipalti bank, ACH, international wire; USD 100 (wire 1,000) [official, https://help.mgid.com/what-are-your-payout-methods].
- **Revcontent:** PayPal under USD 1,000 (max 2,500), wire USD 1,000; "We do not transfer earnings to Payoneer
  accounts" [official, https://help.revcontent.com/knowledge/publisher-payment-requirements-methods].
- None lists Skrill or mobile money.

### African networks
- **Suss Ads** (Nairobi, offices in Kenya and Tanzania): M-Pesa is used by **advertisers** to fund campaigns; no
  publisher payout terms found [independent, https://www.the-star.co.ke/sasa/technology/2026-11-16-suss-ads-expands-chatgpt-advertising-to-seven-african-markets-introduces-m-pesa-payments].
- **Ad Dynamo** retired its online ad network in 2014 to sell Twitter ads [independent, https://techcabal.com/?p=33357].
- **Seebait** (Tanzania) merged into **Eskimi** in May 2023 [official, https://www.eskimi.com/blog/seebait-eskimi-merger];
  Eskimi is an advertiser-side platform, no open publisher programme found.
- **Dochase** (Nigeria; Ghana and Kenya ads), **MunchAds** (Nigeria native), **SpryAds** (Zimbabwe, beta): no current
  publisher terms for Tanzania found [unverified].
- RevenueHits was not verified today and is dropped.

### Running next to AdSense
AdSense allows other ad code on the same page ("you may place your ad code on the same page as the other publisher's
ad code") but "Publishers are not permitted to place Google ads on sites that contain or trigger pop-unders", and
Google ads may not be disguised [official, https://support.google.com/adsense/answer/1346295, quoted in the earlier
doc]. So Infolinks or Adcash **banners** can sit beside AdSense; any pop-under, redirect or push tag cannot, on any page
of the site.

## 3. Short list (ranked for this site)

### 1. Google AdSense, paid to a Tanzanian bank, then moved to M-Pesa
- **Why:** best fit for an education/news site (IAB vendor, no pop formats, the cleanest reputation found). Not a
  mobile-money network, but the route ends in a wallet in minutes.
- **Path:** AdSense balance reaches USD 100 → Western Union Quick Cash (listed for Tanzania, up to USD 2,000 a payment)
  or wire to a Tanzanian bank account (unconfirmed) → bank app (CRDB, NMB, NBC) to M-Pesa / Airtel / Mixx. Google
  withholds 5% on Tanzanian payees [official, earlier doc].
- **Check by hand:** the Payments page options for a Tanzanian address; whether wire is offered; the bank's TZS
  conversion margin and transfer fee to the wallet; the strict-CSP setup (nonce + `'unsafe-eval'`, earlier doc).
- **Main risk:** approval (Swahili is not a supported language) and the USD 100 threshold at modest traffic.

### 2. Infolinks, paid by PayPal, then to M-Pesa through the Vodacom link (or KCB)
- **Why:** no traffic minimum, USD 50 threshold, formats without pop-unders, can run beside AdSense.
- **Path:** Infolinks → PayPal (USD) → M-Pesa Super App "withdraw from PayPal" (Vodacom, May 2026) or KCB Mobile App
  to a KCB TZS account → wallet. Fallback: Payoneer → Tanzanian bank → bank app → M-Pesa.
- **Check by hand:** that a Tanzanian PayPal account can receive a business payout (send a small test from someone
  you know first); the live fees and limits in the M-Pesa Super App (not published); PayPal's conversion rate;
  Infolinks' current payment page and whether InScreen/interstitial can be turned off; its consent and script domains.
- **Main risk:** the PayPal receive and withdraw path is new and undocumented by PayPal or Vodacom; low revenue on
  in-text formats for East African traffic (no credible figure exists).

### 3. Adcash banner zones only, paid by Skrill, withdrawn to Airtel Money
- **Why:** the only checked network with an **official Skrill** payout (from 5), and Skrill's Tanzania fee page
  lists an **Airtel mobile-wallet** withdrawal. This is the shortest official chain to a mobile wallet.
- **Path:** Adcash (NET+30) → Skrill (USD, receive free) → verify ID and address → Withdraw → Airtel (1.45% +
  4.49% FX, about 6% in all) → Airtel Money in TZS. Alternative: Skrill → Tanzanian bank (EUR 5.50 + 4.49% FX) → M-Pesa.
- **Check by hand:** that Skrill's sign-up accepts Tanzania and that "Airtel" appears in your own Withdraw screen with
  its limits; that the Airtel line is in the same name as the Skrill account; Adcash's payment page for Skrill and its
  minimum; create **banner zones only** and never add Autotag; ad domains for the CSP; log in to Skrill at least every
  6 months (EUR 5 a month fee otherwise).
- **Main risk:** Adcash's weaker reputation (malvertising 2015, late-payment reports, not on the IAB vendor list) and
  Skrill account restrictions with balances held (UK ombudsman cases). Keep balances small and withdraw often.

## 4. Rejected and why
- **Monetag / PropellerAds:** only pop-under, push, in-page push, vignette, interstitial, Smartlink (pays Skrill, but
  every format is refused).
- **HilltopAds:** pop-first network; no Skrill or mobile money; official page unreachable.
- **AdMaven:** pop/redirect focus; no Skrill.
- **ExoClick:** adult-focused; crypto/Paxum/wire only.
- **RevenueHits:** not verified today.
- **Adsterra:** kept only as a banner fallback (earlier doc); no Skrill or mobile money; PayPal via Hyperwallet.
- **Ezoic:** 250,000 monthly users for new sites since February 2026.
- **Mediavine Journey:** traffic must be US/UK/CA/AU/DE/FR/NL. **Raptive, Setupad, Playwire:** traffic floors far above today's.
- **Media.net:** US/UK/CA English traffic expected; invitation-based.
- **Taboola, Outbrain, MGID, Revcontent:** high traffic or USD 100-1,000 thresholds; no Skrill or mobile money.
- **African networks found:** none publishes publisher terms or a payout to Tanzanian wallets.

## 5. Honest note
**No ad network was found that officially pays a publisher directly into M-Pesa, Airtel Money, Mixx by Yas or
HaloPesa.** The realistic routes are an intermediary plus a wallet:
- **Skrill → Airtel Money**: official on Skrill's Tanzania fee page, about 6% (1.45% + 4.49% FX), ID verification,
  EUR 5 a month after 6 idle months.
- **PayPal → M-Pesa** (Vodacom, May 2026) or **PayPal → KCB** (November 2026): new, fees and limits unpublished.
- **Bank (Western Union / wire / Payoneer) → bank app → wallet**: bank margins and Payoneer fees, about 1-3.5% FX.
- **Grey USD account → M-Pesa/Tigo/Airtel**: 0.8% in (min USD 2) + 1% FX + USD 0.50, but no network was confirmed
  to pay into it.
Treat every fee above as "check in the app before the first payout": Skrill, PayPal and Vodacom all say limits and
fees depend on the account and can change.
