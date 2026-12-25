// The Ads screen's reading of the ads manager's setting (the key "ads" of a website's settings file): the one sentence that says
// what is on, what a pasted tag became, which ad stands in which place, how many places use an ad, what is missing, the side
// column's two controls, and where a refused value's reasons belong on the screen. Pure, so the unit tests run in Node. Every
// change of the setting is a function here that answers a NEW setting; the screen only keeps the newest one.
//
// The rules themselves are NOT here: they are the websites' own module, site/scripts/lib/ads-config.mjs, imported from this one
// place (the alias @site, as lib/checks.ts imports the post rules). The server checks every save with the same file, and each
// website's build checks it again. Which ad stands where is asked of that module's unitFor() only, so the drawing on the screen is
// what the website does.
// Wording rules apply (no "Sorry", "Please", exclamation marks; a network's snippet is a "tag", a video advert's is an "address").
import {
  PLACEMENTS, PAGE_KINDS, SITE_PAGES, SIDE_SPOTS, SIDE_PLACES, SIDE_ORDER, AD_SIZES, OTHER_SIZES, AMOUNTS, AUTO_SLOTS, VIDEO_LIMITS, POOL_MAX, VERIFY_MAX,
  adsDefaults, checkAds, checkForSite, checkUnit, checkAutoTag, checkVideoTag, checkPlatformName, inTextCount, unitFor, layoutOf, unitId, parseTag, parseOther, parseVerify,
} from '@site/ads-config.mjs';
import { FIELD_MAX } from '../../shared/caps';

export type Device = 'phone' | 'desktop';
export type PageKind = 'post' | 'home' | 'listing' | 'page' | 'papers' | 'legal';
export type SideSpot = 'top' | 'middle' | 'low' | 'end';
export type Placement =
  | 'postTop' | 'postText' | 'postEnd' | 'sideTop' | 'sideMiddle' | 'sideLow' | 'sideEnd' | 'homeTop' | 'homeMid'
  | 'listTop' | 'listEnd' | 'pageEnd' | 'papersTop' | 'papersEnd' | 'legalEnd';
export type Layout = 'auto' | 'manual';
export type Amount = 'light' | 'balanced' | 'more';
export type AutoSlot = 'socialBar' | 'popunder' | 'autotag' | 'other';
export type VideoNumber = 'skipAfter' | 'everyMinutes' | 'perVisit' | 'minSeconds';
export type Platform = 'adsterra' | 'adcash' | 'other';

/** One piece of another platform's tag, as the module's parseOther made it: an address, a box or one line of plain values. */
export type TagPart = { el: string; src?: string; attrs?: Record<string, string>; list?: string; value?: unknown };
export type Unit =
  | { network: 'adsterra'; format: 'banner'; key: string; host: string; path: string; width: number; height: number }
  | { network: 'adsterra'; format: 'native'; key: string; host: string; path: string }
  | { network: 'adcash'; format: 'banner'; zone: string; width: number; height: number }
  | { network: 'other'; format: 'banner'; name: string; parts: TagPart[]; width: number; height: number }
  | { network: 'other'; format: 'native'; name: string; parts: TagPart[] };
export type AutoTag =
  | { network: 'adsterra'; format: 'socialbar' | 'popunder'; host: string; path: string }
  | { network: 'adcash'; format: 'autotag' | 'pop'; zone: string }
  | { network: 'adcash'; format: 'inpagepush'; zone: string; maxAds?: number }
  | { network: 'other'; format: 'page'; name: string; parts: TagPart[] };
export type VideoTag = { network: 'adcash'; format: 'vast'; zone: string };
export type AnyTag = Unit | AutoTag | VideoTag;
export type SiteCheck = { name: string; content: string };

export interface Ads {
  on: boolean;
  layout: Layout;
  amount: Amount;
  pages: Record<PageKind, boolean>;
  pool: Unit[];
  units: Record<Placement, Record<Device, Unit | null>>;
  side: Record<Device, SideSpot[]>;
  auto: Record<AutoSlot, { on: boolean; tag: AutoTag | null }>;
  video: { on: boolean; tag: VideoTag | null } & Record<VideoNumber, number>;
  verify: SiteCheck[];
}

/** Large displays first: the order the screen draws the two in. */
export const DEVICES: readonly Device[] = ['desktop', 'phone'];
export const SPOTS = SIDE_SPOTS as readonly SideSpot[];
export const AUTO_ORDER = Object.keys(AUTO_SLOTS) as readonly AutoSlot[];
export const AMOUNT_ORDER = Object.keys(AMOUNTS) as readonly Amount[];
export const VIDEO_NUMBERS = Object.keys(VIDEO_LIMITS) as readonly VideoNumber[];
export const LIMITS = VIDEO_LIMITS as Record<VideoNumber, { least: number; most: number; first: number }>;
export { POOL_MAX, VERIFY_MAX };
/** The drawing of a post is counted for an article of this many words. */
export const SAMPLE_WORDS = 1200;

const PLACES = PLACEMENTS as Record<Placement, { page: PageKind; phone: string[]; desktop: string[]; native: boolean; side?: SideSpot }>;
const SIZES = AD_SIZES as Record<'adsterra' | 'adcash', string[]>;
const AMOUNT = AMOUNTS as Record<Amount, { places: string[]; text: { most: number }; homeMid: number }>;
const SIDE_AT = SIDE_PLACES as Record<SideSpot, Placement>;
const ORDER = SIDE_ORDER as Record<Device, SideSpot[]>;
const ALL_PLACES = Object.keys(PLACES) as Placement[];

// ---------- the words ----------

export const ADS_TEXT = Object.freeze({
  title: 'Ads',
  loading: 'Loading the ads settings',
  loadFailed: 'The ads settings could not be loaded.',
  notReady: 'Ads are not ready on this website yet.',
  notReadyNote: 'The website itself has to be prepared first. There is nothing to set or save here until then.',
  notOwner: 'Only the Administrator can change the ads.',
  unreachable: 'The website could not be reached. Try again in a minute.',
  unknown: 'The website’s ads setting holds something this version of the app does not know. Nothing was changed.',
  retry: 'Try again',

  master: 'Ads on this website',
  todoLead: 'Before readers can see ads:',
  todo: { add: 'Add an ad', pages: 'Turn on a kind of page', on: 'Turn ads on' },
  firstOn: 'Posts, home, lists and the other pages are now on too. Legal pages stay off.',

  poolTitle: 'Your ads',
  poolLead: 'Add each ad once. The website puts it where it fits.',
  addAd: 'Add an ad',
  platform: 'Where is the ad from?',
  platforms: { adsterra: 'Adsterra', adcash: 'Adcash', other: 'Another platform' } as Record<Platform, string>,
  tagLabel: 'The ad’s tag',
  tagHint: {
    adsterra: 'In Adsterra, open the ad unit, copy its whole tag and paste it here.',
    adcash: 'In Adcash, open the zone, copy its whole tag and paste it here.',
    other: 'Copy the whole tag the platform gives you and paste it here.',
  } as Record<Platform, string>,
  nameLabel: 'Name of the platform',
  nameHint: 'Readers see this name on the Privacy and Cookie pages.',
  sizeAdcash: 'Which size did you choose for it at Adcash?',
  sizeOther: 'Which size is it?',
  noSize: 'No fixed size',
  addThis: 'Add this ad',
  done: 'Done',
  cancel: 'Cancel',
  remove: 'Remove',
  change: 'Change',
  replace: 'Replace tag',
  replaceLabel: 'New tag',
  replaceHint: 'Paste the new tag the platform gave you. The ad keeps its size and its places.',
  pageWide: 'This tag has no box of its own. If the platform says it works on the whole page, add it under “Formats that appear by themselves”.',
  readAsOther: 'Read it as another platform’s tag',
  goAuto: 'Go to that part',
  pupils: 'Pupils read this website. Before the first ad goes live, ask each network to block adult and betting ads.',
  checkTitle: 'Site check lines',
  checkAdd: 'Add a site check line',
  checkLabel: 'Site check line',
  checkHint: 'Some platforms look for a line on your website before they give you ads. It starts with <meta',
  checkSave: 'Add this line',
  missingTitle: 'What is missing',

  whereTitle: 'Where ads stand',
  layouts: {
    auto: { label: 'Automatic', note: 'The website gives each place the ad that fits it best.' },
    manual: { label: 'I choose', note: 'You pick the ad for each place on the drawing.' },
  } as Record<Layout, { label: string; note: string }>,
  recommended: 'Recommended',
  amountTitle: 'How many',
  amounts: { light: 'Light', balanced: 'Balanced', more: 'More' } as Record<Amount, string>,
  pick: 'Press a place on the drawing to choose its ad.',
  startAgain: 'Start again from Automatic',
  useEarlier: 'Use my earlier places',
  drawnFor: 'Drawn for a post of about 1,200 words.',
  pageOff: 'Ads are off on this kind of page.',
  turnOnPage: 'Turn on',
  noneHere: 'No ad here',
  noFit: 'No ad fits',
  anAd: 'Ad', // on the drawing, before the first ad is added
  none: 'No ad',
  repeats: 'The same ad stands in every one of these places.',
  noneFits: 'None of your ads fits this place.',

  sideTitle: 'Sidebar ads',
  sideLead: 'The sidebar is the column that comes with every post. Choose how many ads it holds, or press a spot to turn it on or off.',
  sideCount: 'How many',
  sideMore: 'One more ad in the sidebar',
  sideLess: 'One ad less in the sidebar',
  stillOff: 'Ads are off for the whole website, so readers see none, also on the pages turned on here.',
  stillOffSave: 'Ads stay off for readers after this save.',
  stillOffTurn: 'Turn ads on',
  sidePostsOff: 'Ads are off on posts, so the sidebar shows none yet.',
  stays: 'Stays in view',

  pagesTitle: 'Pages with ads',
  pagesNever: 'Never any ads: exam results pages, search, contact and the newsletter page. Results pages show pupils’ results.',
  pagesNeverPlain: 'Never any ads: search, contact and the newsletter page.',

  autoTitle: 'Formats that appear by themselves',
  autoLead: 'These need no place on the page. They never run on legal pages or past papers pages.',
  autoLeadPlain: 'These need no place on the page. They never run on legal pages.',
  addTag: 'Add its tag',
  tagFirst: 'Add its tag first.',

  videoTitle: 'Video adverts',
  videoLead: 'An advert plays before the website’s own videos in posts, never before a YouTube video.',
  videoSwitch: 'Video adverts',
  videoLabel: 'Video advert address',
  videoAdd: 'Add the address',
  videoFirst: 'Add the address first.',
  videoHint: 'Only Adcash has these. The address starts with https://youradexchange.com/video/',
  videoNeedsPosts: 'Ads are off on posts, so no video advert plays yet.',

  consent: 'Ads load only after a reader accepts the cookie notice.',
  save: 'Save',
  saving: 'Saving',
  saved: 'Saved. Readers see the change in a few minutes.',
  progress: 'See progress',
  unchanged: 'Nothing changed. The website already has these values.',
  noChanges: 'No changes yet',
  changes: 'Changes not saved yet',
  discard: 'Discard changes',
  otp: 'Saving asks for your authenticator one-time password (OTP).',
  fix: 'Some values need fixing. They are marked in their part.',
  show: 'Show me',
  conflict: 'The ads settings changed on the website after you opened them. Nothing was saved.',
  unread: 'The answer could not be read.',
  tooLong: 'These settings are too long to save. Remove an ad of another platform, or use it in fewer places.',
});

export const PAGE_INFO: Record<PageKind, { label: string; short: string; note: string }> = {
  post: { label: 'Posts', short: 'posts', note: 'Every article' },
  home: { label: 'Home page', short: 'home', note: 'The front page' },
  listing: { label: 'Lists', short: 'lists', note: 'Categories, labels and all posts' },
  page: { label: 'Site pages', short: 'site pages', note: 'About and pages like it' },
  papers: { label: 'Past papers', short: 'past papers', note: 'The past papers part' },
  legal: { label: 'Legal pages', short: 'legal pages', note: 'Privacy, Terms and the other policies. Best left off' },
};

/** Each place: its name on the drawing, and what it is in a sentence ("No ad fits ... on large displays"). */
export const PLACEMENT_INFO: Record<Placement, { label: string; kind: 'strip' | 'text' | 'end' | 'gap' | 'side' }> = {
  postTop: { label: 'Strip above the text', kind: 'strip' },
  postText: { label: 'In the text', kind: 'text' },
  postEnd: { label: 'After the text', kind: 'end' },
  sideTop: { label: 'Sidebar, top spot', kind: 'side' },
  sideMiddle: { label: 'Sidebar, middle spot', kind: 'side' },
  sideLow: { label: 'Sidebar, low spot', kind: 'side' },
  sideEnd: { label: 'Sidebar, end spot', kind: 'side' },
  homeTop: { label: 'Strip at the top', kind: 'strip' },
  homeMid: { label: 'Between the sections', kind: 'gap' },
  listTop: { label: 'Strip above the cards', kind: 'strip' },
  listEnd: { label: 'After the cards', kind: 'end' },
  pageEnd: { label: 'End of the page', kind: 'end' },
  papersTop: { label: 'Strip at the top', kind: 'strip' },
  papersEnd: { label: 'End of the page', kind: 'end' },
  legalEnd: { label: 'End of the page', kind: 'end' },
};
export const DEVICE_INFO: Record<Device, { label: string; many: string; one: string }> = {
  desktop: { label: 'Large display', many: 'large displays', one: 'large display' },
  phone: { label: 'Phone', many: 'phones', one: 'phone' },
};
export const SPOT_INFO: Record<SideSpot, string> = { top: 'Top', middle: 'Middle', low: 'Low', end: 'End' };
export const SIDE_INFO: Record<Device, { label: string; note: string; rule: string }> = {
  desktop: { label: 'Large displays', note: 'Beside the post', rule: 'The end spot stays in view while the reader scrolls. Beside a short post, an ad that has no room is left out.' },
  phone: { label: 'Phones and tablets', note: 'Under the post, one below the other', rule: 'An ad that would come nearer than half a screen to another ad is left out.' },
};

export const AUTO_INFO: Record<AutoSlot, { label: string; what: string; warn?: string; takes: string }> = {
  socialBar: { label: 'Social Bar or In-Page Push', what: 'A small message in a corner of the page.', takes: 'an Adsterra Social Bar tag or an Adcash In-Page Push tag' },
  popunder: {
    label: 'Popunder', what: 'Opens a page of its own when a reader presses anywhere.',
    warn: 'Readers dislike it, and AdSense refuses a website that uses it.', takes: 'an Adsterra Popunder tag or an Adcash Pop-Under tag',
  },
  autotag: { label: 'Adcash AutoTag', what: 'Adcash chooses the formats, also ads that cover the whole screen.', takes: 'an Adcash AutoTag tag' },
  other: { label: 'Another platform’s page-wide tag', what: 'One tag that works on the whole page. The platform decides what readers see.', takes: 'a page-wide tag of another platform' },
};

export const VIDEO_INFO: Record<VideoNumber, { label: string; unit: string; note: string }> = {
  skipAfter: { label: 'Skip after', unit: 'seconds', note: 'When “Skip advert” appears' },
  everyMinutes: { label: 'Wait between adverts', unit: 'minutes', note: 'For one reader. 0 is no wait' },
  perVisit: { label: 'Most in one visit', unit: 'adverts', note: 'For one reader' },
  minSeconds: { label: 'Shortest video', unit: 'seconds', note: 'Shorter videos get no advert' },
};

// ---------- small tools ----------

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "a", "a and b", "a, b and c". */
export const listed = (words: readonly string[], last = 'and'): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} ${last} ${words[words.length - 1]}` : (words[0] ?? ''));

/** Two values of the setting hold the same (the order of keys does not matter). */
export function sameAds(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && sameAds((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** The stored value when it is exactly what the websites accept, else null (the screen then says so and changes nothing). */
export const asAds = (value: unknown): Ads | null => (checkAds(value).ok ? (clone(value) as Ads) : null);
export const emptyAds = (): Ads => adsDefaults() as unknown as Ads;

// ---------- what a website offers ----------

/** The kinds of page this website has, in the order of the screen. */
export const pagesOf = (siteKind?: string | null): PageKind[] => [...(((SITE_PAGES as Record<string, string[]>)[siteKind ?? ''] ?? PAGE_KINDS) as PageKind[])];
/** The places of this website, in the order of the page; with `page`, that kind's only. */
export function placementsOf(siteKind?: string | null, page?: PageKind): Placement[] {
  const has = pagesOf(siteKind);
  return ALL_PLACES.filter((p) => has.includes(PLACES[p].page) && (!page || PLACES[p].page === page));
}
/** The page kinds the setting is about: the ones switched on; before the first one is, the ones Turn on will switch on. */
export function plannedPages(ads: Ads, siteKind?: string | null): PageKind[] {
  const on = pagesOf(siteKind).filter((k) => ads.pages[k]);
  return on.length ? on : pagesOf(siteKind).filter((k) => k !== 'legal');
}

// ---------- the state, in one sentence, and what is left to do ----------

const formatsOn = (ads: Ads): string[] => [...AUTO_ORDER.filter((s) => ads.auto[s].on).map((s) => AUTO_INFO[s].label), ...(ads.video.on ? ['video adverts'] : [])];

/** "On. 5 ads, Balanced, on posts, home and lists." `live`: the switch as the website has it now. */
export function stateLine(ads: Ads, siteKind?: string | null, live: boolean = ads.on): string {
  const after = live === ads.on ? '' : ' after you save';
  if (!ads.on) return `Off${after}`;
  const pages = pagesOf(siteKind).filter((k) => ads.pages[k]);
  const also = formatsOn(ads);
  if (!pages.length) return `On${after}, but no kind of page has ads yet.`;
  if (!ads.pool.length && !also.length) return `On${after}, but there is no ad yet.`;
  const where = `on ${listed(pages.map((k) => PAGE_INFO[k].short))}`;
  if (!ads.pool.length) return `On${after}. ${also.join(', ').replace(/^./, (c) => c.toUpperCase())}, ${where}.`;
  return `On${after}. ${plural(ads.pool.length, 'ad')}, ${ads.layout === 'manual' ? 'placed by you' : ADS_TEXT.amounts[ads.amount]}, ${where}.${also.length ? ` Also on: ${listed(also)}.` : ''}`;
}

export type TodoId = 'add' | 'pages' | 'on';
/** What has to be true before a reader can see an ad, each with whether it is done. */
export function todo(ads: Ads, siteKind?: string | null): { id: TodoId; done: boolean }[] {
  return [
    { id: 'add', done: ads.pool.length > 0 || formatsOn(ads).length > 0 },
    { id: 'pages', done: pagesOf(siteKind).some((k) => ads.pages[k]) },
    { id: 'on', done: ads.on },
  ];
}

/** Ads and a kind of page are ready, but the main switch is off: readers see nothing, which is easy to miss further down the page. */
export const stillOff = (ads: Ads, siteKind?: string | null): boolean =>
  !ads.on && todo(ads, siteKind).every((s) => s.done || s.id === 'on');

/** The master switch. The first time, with no kind of page on yet, it also turns on every kind of page but the legal ones, so
 * "add my ads, turn on, save" is all there is to do. Turning ads off leaves the pages as they are. */
export function turnOn(ads: Ads, on: boolean, siteKind?: string | null): Ads {
  const first = on && !pagesOf(siteKind).some((k) => ads.pages[k]);
  const pages = first ? { ...ads.pages, ...Object.fromEntries(plannedPages(ads, siteKind).map((k) => [k, true])) } : ads.pages;
  return { ...ads, on, pages };
}

// ---------- an ad in words ----------

const NETWORK: Record<string, string> = { adsterra: 'Adsterra', adcash: 'Adcash' };
const FORMAT: Record<string, string> = {
  socialbar: 'Social Bar', popunder: 'Popunder', autotag: 'AutoTag', pop: 'Pop-Under', inpagepush: 'In-Page Push', page: 'page-wide tag', vast: 'video adverts',
};
const tail = (s: string) => `…${s.slice(-6)}`;
const hostOf = (parts: TagPart[]): string => (parts.find((p) => p.src)?.src ?? '').split('/')[2] ?? '';

export interface Facts {
  platform: string;
  /** "300x250", "Native banner", "No fixed size", "Social Bar" */
  kind: string;
  /** which one it is, shortened: the end of its key, its zone, or the address it is asked from */
  id: string;
}
/** What the screen shows of an ad: never the pasted text, only these three. */
export function factsOf(t: AnyTag): Facts {
  const platform = t.network === 'other' ? t.name : NETWORK[t.network];
  const kind = 'width' in t ? `${t.width}x${t.height}` : t.format === 'native' ? (t.network === 'other' ? ADS_TEXT.noSize : 'Native banner') : FORMAT[t.format];
  const id = t.network === 'adcash' ? `zone ${t.zone}` : t.network === 'other' ? hostOf(t.parts) : 'key' in t ? tail(t.key) : tail(t.path.split('/').pop()!.replace(/\.js$/, ''));
  return { platform, kind, id };
}
/** "Adsterra 300x250", "Adsterra native banner", "Adcash AutoTag", "ExoClick ad with no fixed size". */
export function adName(t: AnyTag): string {
  const f = factsOf(t);
  if (t.format === 'native') return t.network === 'other' ? `${f.platform} ad with no fixed size` : `${f.platform} native banner`;
  return `${f.platform} ${f.kind}`;
}
export const idOf = (u: Unit): string => unitId(u) as string;

// ---------- which ad stands where ----------

/** How many times a place comes on the page that is drawn: the text of a post and the home page's sections repeat. */
const timesOf = (ads: Ads, p: Placement): number => (p === 'postText' ? inTextCount(SAMPLE_WORDS, ads.amount) : p === 'homeMid' ? AMOUNT[ads.amount].homeMid : 1);
const at = (ads: Ads, p: Placement, d: Device, i = 0): Unit | null => unitFor(ads, p, d, i) as Unit | null;
/** The ads of the pool that fit a place. */
export const fitting = (ads: Ads, p: Placement, d: Device): Unit[] => ads.pool.filter((u) => checkUnit(u, p, d) === '');
/** Whether the setting wants an ad there: the side column's own lists, else the chosen amount. */
const wanted = (ads: Ads, p: Placement, d: Device): boolean => (PLACES[p].side ? ads.side[d].includes(PLACES[p].side) : AMOUNT[ads.amount].places.includes(p));

export interface Stand {
  key: string;
  place: Placement;
  device: Device;
  unit: Unit | null;
  /** read out and shown in the choice: "Strip above the text" ("In the text, 2 of 4") */
  label: string;
}
/** The places to draw on one kind of page for one screen, in the order of the page. Automatic: the ones the website fills and the
 * ones it would fill if an ad fitted. "I choose": every place the owner may fill (a side spot only when it is on). */
export function standsOf(ads: Ads, page: PageKind, device: Device): Stand[] {
  const out: Stand[] = [];
  for (const p of ALL_PLACES.filter((x) => PLACES[x].page === page)) {
    if (PLACES[p].side ? !wanted(ads, p, device) : ads.layout === 'auto' && !wanted(ads, p, device)) continue;
    const n = timesOf(ads, p);
    const first = at(ads, p, device);
    for (let i = 0; i < n; i++) {
      const unit = i ? at(ads, p, device, i) : first;
      if (i && !unit && first) continue; // a native banner stands on a page only once
      out.push({ key: `${p}-${i}`, place: p, device, unit, label: n > 1 ? `${PLACEMENT_INFO[p].label}, ${i + 1} of ${n}` : PLACEMENT_INFO[p].label });
    }
  }
  return out;
}
export const countOn = (stands: Stand[]): number => stands.filter((s) => s.unit).length;
/** The name of a place on the drawing for a screen reader: what it is, on which screen, and what stands there. */
export const standName = (s: Stand): string => `${s.label}, ${DEVICE_INFO[s.device].many}: ${s.unit ? adName(s.unit) : 'no ad'}`;

export interface Use { phone: number; desktop: number }
/** In how many places each ad of the pool stands now, by its id: the places of the planned pages, a repeated place counted once. */
export function usage(ads: Ads, siteKind?: string | null): Map<string, Use> {
  const seen = new Map<string, Use>(ads.pool.map((u) => [idOf(u), { phone: 0, desktop: 0 }]));
  for (const page of plannedPages(ads, siteKind)) for (const p of placementsOf(siteKind, page)) for (const d of DEVICES) {
    const here = new Set<string>();
    for (let i = 0; i < timesOf(ads, p); i++) {
      const u = at(ads, p, d, i);
      if (u) here.add(idOf(u));
    }
    for (const id of here) {
      const n = seen.get(id);
      if (n) n[d] += 1;
    }
  }
  return seen;
}
/** "In 6 places", and on which screens. While ads are off (`live`: on the website now, not only on this screen) the places are the ones
 * it is ready for. An ad that stands nowhere says why. */
export function useLine(ads: Ads, unit: Unit, use: Use | undefined, siteKind?: string | null, live = ads.on): { line: string; detail: string } {
  const n = use ? use.phone + use.desktop : 0;
  if (!use || !n) return { line: 'Not in any place', detail: !fitCount(unit, ads, siteKind) ? 'No page with ads has a place this size' : ads.layout === 'manual' ? 'Choose a place for it on the drawing' : 'Other ads fit those places better' };
  const shown = live && ads.on && pagesOf(siteKind).some((k) => ads.pages[k]);
  const detail = use.phone && use.desktop ? `${use.desktop} on large displays, ${use.phone} on phones` : `${n > 1 ? 'All on' : 'On'} ${use.phone ? 'phones' : 'large displays'}`;
  return { line: `${shown ? 'In' : 'Ready for'} ${plural(n, 'place')}`, detail };
}
/** How many places of the planned pages an ad fits, whether it stands there or not. */
function fitCount(unit: Unit, ads: Ads, siteKind?: string | null): number {
  let n = 0;
  for (const page of plannedPages(ads, siteKind)) for (const p of placementsOf(siteKind, page)) for (const d of DEVICES) if (checkUnit(unit, p, d) === '') n += 1;
  return n;
}

/** The sizes to suggest for a place: the one each network has that the place likes best ("320x50 or a 300x100"). */
function suggestion(p: Placement, d: Device): string {
  const best = (['adsterra', 'adcash'] as const).map((n) => PLACES[p][d].find((s) => SIZES[n].includes(s))).filter((s): s is string => !!s);
  return [...new Set(best)].join(' or a ');
}
/** The places no ad of the pool fits, as short pieces of advice: "No ad fits the strip at the top of posts on large displays. A
 * 728x90 would." Places that need the same size on the same screen share one sentence. Empty while the pool is empty. */
export function missing(ads: Ads, siteKind?: string | null): string[] {
  if (!ads.pool.length) return [];
  const groups = new Map<string, { device: Device; size: string; places: Placement[] }>();
  for (const page of plannedPages(ads, siteKind)) for (const p of placementsOf(siteKind, page)) for (const d of DEVICES) {
    if (!wanted(ads, p, d) || fitting(ads, p, d).length) continue;
    const size = suggestion(p, d);
    const key = `${d}:${size}`;
    if (!groups.has(key)) groups.set(key, { device: d, size, places: [] });
    groups.get(key)!.places.push(p);
  }
  const of = (places: Placement[], kind: string) => places.filter((p) => PLACEMENT_INFO[p].kind === kind);
  return [...groups.values()].sort((a, b) => DEVICES.indexOf(a.device) - DEVICES.indexOf(b.device)).map(({ device, size, places }) => {
    const pages = (list: Placement[]) => listed(list.map((p) => PAGE_INFO[PLACES[p].page].short));
    const parts: string[] = [];
    if (of(places, 'strip').length) parts.push(`the strip at the top of ${pages(of(places, 'strip'))}`);
    if (of(places, 'text').length) parts.push('the text of posts');
    if (of(places, 'end').length) parts.push(`the end of ${pages(of(places, 'end'))}`);
    if (of(places, 'gap').length) parts.push('the gaps between the home page’s sections');
    if (of(places, 'side').length) parts.push('the sidebar');
    return `No ad fits ${listed(parts, 'or')} on ${DEVICE_INFO[device].many}. A ${size} would.`;
  });
}

// ---------- the pool ----------

export type Added = { ok: true; ads: Ads } | { ok: false; reason: string };
/** The setting with one more ad, or why not: the list is full, the ad is in it already, or its zone is under another size. */
export function addAd(ads: Ads, unit: Unit): Added {
  if (ads.pool.some((u) => idOf(u) === idOf(unit))) return { ok: false, reason: 'This ad is already in your list.' };
  const twin = unit.network === 'adcash' ? ads.pool.find((u) => u.network === 'adcash' && u.zone === unit.zone) : undefined;
  if (twin) return { ok: false, reason: `This zone is already in your list as ${factsOf(twin).kind}. Remove that one first.` };
  if (ads.pool.length >= POOL_MAX) return { ok: false, reason: `The list is full: ${POOL_MAX} ads at most.` };
  const bad = checkUnit(unit);
  return bad ? { ok: false, reason: sentence(bad) } : { ok: true, ads: { ...ads, pool: [...ads.pool, clone(unit)] } };
}
const without = (units: Ads['units'], id: string): Ads['units'] =>
  Object.fromEntries(ALL_PLACES.map((p) => [p, Object.fromEntries((['phone', 'desktop'] as const).map((d) => { const u = units[p][d]; return [d, u && idOf(u) === id ? null : u]; }))])) as Ads['units'];
/** The setting without that ad: it leaves the pool and every place that was given it by hand. */
export const removeAd = (ads: Ads, id: string): Ads => ({ ...ads, pool: ads.pool.filter((u) => idOf(u) !== id), units: without(ads.units, id) });
/** The setting with a new tag for one ad: the new one takes its spot in the list and every place it was given by hand, so nothing on
 * the website moves. It has to be the same kind and size; what a tag does not say (an Adcash banner's size, another platform's name
 * and size) stays as it was. */
export function replaceTag(ads: Ads, id: string, text: string): { ok: true; ads: Ads; unit: Unit } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  const old = ads.pool.find((u) => idOf(u) === id);
  if (!old) return no('This ad is no longer in your list.');
  const read = readAd(text, old.network);
  if (!read.ok) return no(read.reason);
  const size = 'width' in old ? `${old.width}x${old.height}` : '';
  if (read.kind === 'adcash' && size && !read.sizes.includes(size)) return no(`Adcash has no ${size}. Add this tag as a new ad instead.`);
  if (read.kind === 'adcash' && !size) return no('This tag is for a banner, and the ad you are replacing has no fixed size. Add it as a new ad instead.');
  const made = makeAd(read, { size: size || NO_SIZE, name: old.network === 'other' ? old.name : '' });
  if (!made.ok) return no(made.reason);
  const unit = made.unit;
  const now = 'width' in unit ? `${unit.width}x${unit.height}` : '';
  if (now !== size) return no(`This tag is for ${now ? `a ${now}` : 'an ad with no fixed size'}, and the ad you are replacing ${size ? `is a ${size}` : 'has no fixed size'}. Add it as a new ad instead.`);
  const next = idOf(unit);
  if (next === id) return no('This is the tag the ad has now.');
  const added = addAd({ ...ads, pool: ads.pool.filter((u) => u !== old) }, unit); // the same checks a new ad gets
  if (!added.ok) return no(added.reason);
  const units = Object.fromEntries(ALL_PLACES.map((p) => [p, Object.fromEntries((['phone', 'desktop'] as const).map((d) => { const u = ads.units[p][d]; return [d, u && idOf(u) === id ? clone(unit) : u]; }))])) as Ads['units'];
  return { ok: true, unit, ads: { ...ads, pool: ads.pool.map((u) => (u === old ? clone(unit) : u)), units } };
}
/** The question before an ad in use is removed. */
export function removeText(ads: Ads, use: Use | undefined): string {
  const n = use ? use.phone + use.desktop : 0;
  return ads.layout === 'manual'
    ? `It stands in ${plural(n, 'place')}. ${n === 1 ? 'That place becomes' : 'Those places become'} empty until you choose another ad.`
    : `It stands in ${plural(n, 'place')}. Your other ads take over the places they fit.`;
}

export function addCheck(ads: Ads, line: SiteCheck): Added {
  if (ads.verify.some((v) => v.name === line.name && v.content === line.content)) return { ok: false, reason: 'This line is already in your list.' };
  if (ads.verify.length >= VERIFY_MAX) return { ok: false, reason: `The list is full: ${VERIFY_MAX} lines at most.` };
  return { ok: true, ads: { ...ads, verify: [...ads.verify, { ...line }] } };
}
export const removeCheck = (ads: Ads, i: number): Ads => ({ ...ads, verify: ads.verify.filter((_, n) => n !== i) });
export function readCheck(text: string): { ok: true; line: SiteCheck } | { ok: false; reason: string } {
  const r = parseVerify(text) as { ok: true; verify: SiteCheck } | { ok: false; error: string };
  return r.ok ? { ok: true, line: r.verify } : { ok: false, reason: sentence(r.error) };
}

// ---------- automatic, or place by place ----------

/** "I choose", starting from what the automatic layout does now, so nothing on the website changes until the owner changes it. A
 * place of a page this website does not have stays empty (the server refuses an ad there). */
export function startManual(ads: Ads, siteKind?: string | null): Ads {
  const from = layoutOf(ads) as Ads['units'];
  const has = placementsOf(siteKind);
  const units = Object.fromEntries(ALL_PLACES.map((p) => [p, has.includes(p) ? clone(from[p]) : { phone: null, desktop: null }])) as Ads['units'];
  return { ...ads, layout: 'manual', units };
}
export const startAuto = (ads: Ads): Ads => ({ ...ads, layout: 'auto' });
/** The places chosen by hand earlier, when they say something else than the automatic layout would; null when there is nothing to
 * bring back. An ad that has left the pool since is left out. */
export function earlierUnits(ads: Ads, siteKind?: string | null): Ads['units'] | null {
  const ids = new Set(ads.pool.map(idOf));
  const kept = Object.fromEntries(ALL_PLACES.map((p) => [p, Object.fromEntries((['phone', 'desktop'] as const).map((d) => { const u = ads.units[p][d]; return [d, u && ids.has(idOf(u)) ? u : null]; }))])) as Ads['units'];
  const any = ALL_PLACES.some((p) => kept[p].phone || kept[p].desktop);
  return any && !sameAds(kept, startManual(ads, siteKind).units) ? kept : null;
}
export const setPlace = (ads: Ads, p: Placement, d: Device, unit: Unit | null): Ads => ({ ...ads, units: { ...ads.units, [p]: { ...ads.units[p], [d]: unit ? clone(unit) : null } } });

/** One line of plain numbers for an amount. By hand, the amount only decides what repeats: the text and the home page's gaps. */
export function amountLine(a: Amount, layout: Layout = 'auto'): string {
  const n = inTextCount(SAMPLE_WORDS, a) as number;
  const text = `${plural(n, 'ad')} in the text of a 1,200-word post, up to ${AMOUNT[a].text.most} in a longer one`;
  if (layout === 'manual') return `${text}. ${AMOUNT[a].homeMid} between the sections of the home page.`;
  return `${AMOUNT[a].places.includes('postTop') ? 'A strip at the top' : 'No strip at the top'}, ${text}.`;
}

// ---------- the side column ----------

const inOrder = (d: Device, on: readonly SideSpot[]): SideSpot[] => ORDER[d].filter((s) => on.includes(s));
const withSide = (ads: Ads, d: Device, list: SideSpot[]): Ads => ({ ...ads, side: { ...ads.side, [d]: inOrder(d, list) } });
/** One spot on or off. */
export const toggleSpot = (ads: Ads, d: Device, spot: SideSpot): Ads => withSide(ads, d, ads.side[d].includes(spot) ? ads.side[d].filter((s) => s !== spot) : [...ads.side[d], spot]);
/** One ad more (the next free spot of the module's order) or one less (the last one of that order). */
export function stepSide(ads: Ads, d: Device, by: 1 | -1): Ads {
  const on = inOrder(d, ads.side[d]);
  if (by === -1) return withSide(ads, d, on.slice(0, -1));
  const next = ORDER[d].find((s) => !on.includes(s));
  return next ? withSide(ads, d, [...on, next]) : ads;
}
export interface Spot { spot: SideSpot; on: boolean; unit: Unit | null; name: string }
/** The four spots from the top of the column to its foot. The name says the spot, the screen and its state. */
export const spotsOf = (ads: Ads, d: Device): Spot[] => SPOTS.map((spot) => {
  const on = ads.side[d].includes(spot);
  return { spot, on, unit: on ? at(ads, SIDE_AT[spot], d) : null, name: `Sidebar, ${spot} spot, ${DEVICE_INFO[d].many}, ${on ? 'on' : 'off'}` };
});
/** "2 ads: top and end." */
export function sideLine(ads: Ads, d: Device): string {
  const on = SPOTS.filter((s) => ads.side[d].includes(s));
  return on.length ? `${plural(on.length, 'ad')}: ${listed(on)}.` : 'No ads in the sidebar.';
}

// ---------- a pasted tag ----------

/** A reason of the shared module as a sentence for the screen: a capital, a full stop, and the screen's own words. */
export function sentence(reason: string): string {
  let s = String(reason ?? '').trim();
  if (!s) return '';
  if (/^this is not a tag we know/.test(s)) return 'This is not a tag as Adsterra or Adcash gives it. Copy the whole tag there again, and paste it with nothing added.';
  if (/^this is not a tag we can read/.test(s)) return 'This tag cannot be read. Copy the whole tag from the platform again, and paste it with nothing added.';
  s = s.replace(/\bzone codes?\b/gi, 'zone tag').replace(/\bcodes?\b/gi, 'tag').replace(/!/g, '.');
  s = s[0].toLocaleUpperCase() + s.slice(1);
  return /[.?]$/.test(s) ? s : `${s}.`;
}

export type ReadAd =
  /** a whole ad: nothing more to ask */
  | { ok: true; kind: 'ready'; unit: Unit }
  /** an Adcash banner: its tag does not say its size */
  | { ok: true; kind: 'adcash'; zone: string; sizes: string[] }
  /** another platform's: its name, and its size when the tag does not say it. `pageWide`: scripts only, no box of its own. */
  | { ok: true; kind: 'other'; parts: TagPart[]; size: string; sizes: string[]; pageWide: boolean }
  /** `part`: the part of the screen it belongs to; `asOther`: another platform's reading would take it */
  | { ok: false; reason: string; part?: 'auto' | 'video'; asOther?: boolean };

const ELSEWHERE: Record<string, string> = {
  autotag: 'This is an Adcash AutoTag tag', pop: 'This is an Adcash Pop-Under tag', inpagepush: 'This is an Adcash In-Page Push tag',
};
type Tagged = { ok: true; tag: AnyTag | { network: 'adcash'; format: 'banner'; zone: string } } | { ok: false; error: string };
type Parted = { ok: true; parts: TagPart[]; width: number; height: number } | { ok: false; error: string };

/** What a pasted tag is, for "Your ads". Nothing of the pasted text is kept: the answer holds only what the module made of it.
 * An Adsterra and an Adcash tag say themselves whose they are, whichever of the two was chosen. */
export function readAd(text: string, platform: Platform): ReadAd {
  const r = parseTag(text) as Tagged;
  if (r.ok) {
    const t = r.tag;
    if (t.format === 'vast') return { ok: false, reason: 'This is a video advert address. It belongs under “Video adverts”.', part: 'video' };
    if (t.network === 'adcash' && t.format === 'banner') return { ok: true, kind: 'adcash', zone: t.zone, sizes: [...SIZES.adcash] };
    if (t.format === 'banner' || t.format === 'native') return { ok: true, kind: 'ready', unit: t as Unit };
    return { ok: false, reason: `${ELSEWHERE[t.format] ?? 'This tag needs no place'}. It belongs under “${ADS_TEXT.autoTitle}”.`, part: 'auto' };
  }
  if (/look the same/.test(r.error)) return { ok: false, reason: `This is a Popunder or Social Bar tag. It belongs under “${ADS_TEXT.autoTitle}”.`, part: 'auto' };
  const o = parseOther(text) as Parted;
  if (platform !== 'other') return o.ok ? { ok: false, reason: 'This is not an Adsterra or Adcash tag.', asOther: true } : { ok: false, reason: sentence(r.error) };
  if (!o.ok) return { ok: false, reason: sentence(o.error) };
  const size = o.width && o.height ? `${o.width}x${o.height}` : '';
  if (size && !(OTHER_SIZES as string[]).includes(size)) return { ok: false, reason: `This ad is ${size}, and no place takes that size. Ask the platform for a 300x250, 728x90, 320x50 or 160x600.` };
  return { ok: true, kind: 'other', parts: o.parts, size, sizes: size ? [] : [...(OTHER_SIZES as string[])], pageWide: o.parts.every((p) => p.el === 'script' || p.el === 'push') };
}
export const NO_SIZE = 'none';
/** The ad, with what the person added to what the tag said; or which answer is still missing or wrong. */
export function makeAd(read: Extract<ReadAd, { ok: true }>, more: { size?: string; name?: string }): { ok: true; unit: Unit } | { ok: false; field: 'size' | 'name'; reason: string } {
  if (read.kind === 'ready') return { ok: true, unit: read.unit };
  if (read.kind === 'other') {
    const bad = checkPlatformName((more.name ?? '').trim()) as string;
    if (bad) return { ok: false, field: 'name', reason: (more.name ?? '').trim() ? sentence(bad) : 'Write the name of the platform.' };
  }
  const size = (read.kind === 'other' && read.size) || more.size || '';
  if (!size) return { ok: false, field: 'size', reason: 'Choose the size.' };
  if (read.kind === 'other' && size === NO_SIZE) return { ok: true, unit: { network: 'other', format: 'native', name: more.name!.trim(), parts: read.parts } };
  if (!read.sizes.includes(size) && !(read.kind === 'other' && size === read.size)) return { ok: false, field: 'size', reason: 'Choose one of the sizes.' };
  const [width, height] = size.split('x').map(Number);
  return { ok: true, unit: read.kind === 'adcash' ? { network: 'adcash', format: 'banner', zone: read.zone, width, height } : { network: 'other', format: 'banner', name: more.name!.trim(), parts: read.parts, width, height } };
}

/** Where an ad that was read, but not added yet, could stand. */
export function fitsLine(ads: Ads, unit: Unit, siteKind?: string | null): string {
  const n = fitCount(unit, ads, siteKind);
  return n ? `It fits ${plural(n, 'place')}.` : 'No page with ads has a place this size.';
}

export type ReadTag<T> = { ok: true; tag: T } | { ok: true; parts: TagPart[] } | { ok: false; reason: string };
/** A pasted tag for one of the formats that appear by themselves. Another platform's needs its name (makePageTag). */
export function readAuto(text: string, slot: AutoSlot): ReadTag<AutoTag> {
  const wrong = `This place takes ${AUTO_INFO[slot].takes}.`;
  if (slot === 'other') {
    const o = parseOther(text) as Parted;
    return o.ok ? { ok: true, parts: o.parts } : { ok: false, reason: sentence(o.error) };
  }
  const r = parseTag(text, slot === 'socialBar' ? 'socialbar' : slot === 'popunder' ? 'popunder' : '') as Tagged;
  if (!r.ok) return { ok: false, reason: /look the same/.test(r.error) ? `This is a Popunder or Social Bar tag. ${wrong}` : sentence(r.error) };
  if (r.tag.format === 'banner' || r.tag.format === 'native') return { ok: false, reason: `This is a banner. It belongs under “${ADS_TEXT.poolTitle}”.` };
  const bad = checkAutoTag(r.tag, slot) as string;
  return bad ? { ok: false, reason: /^this place takes/.test(bad) ? wrong : sentence(bad) } : { ok: true, tag: r.tag as AutoTag };
}
export function makePageTag(name: string, parts: TagPart[]): { ok: true; tag: AutoTag } | { ok: false; reason: string } {
  const bad = checkPlatformName(name.trim()) as string;
  return bad ? { ok: false, reason: name.trim() ? sentence(bad) : 'Write the name of the platform.' } : { ok: true, tag: { network: 'other', format: 'page', name: name.trim(), parts } };
}
export function readVideo(text: string): ReadTag<VideoTag> {
  const r = parseTag(text) as Tagged;
  if (!r.ok) return { ok: false, reason: /^this is not a tag we know|look the same/.test(r.error) ? `This is not a video advert address. ${ADS_TEXT.videoHint}.` : sentence(r.error) };
  const bad = checkVideoTag(r.tag) as string;
  return bad ? { ok: false, reason: `This is not a video advert address. ${ADS_TEXT.videoHint}.` } : { ok: true, tag: r.tag as VideoTag };
}
/** A format's tag set or taken away; without a tag there is nothing to run, so its switch goes off too. */
export const setAuto = (ads: Ads, slot: AutoSlot, tag: AutoTag | null): Ads => ({ ...ads, auto: { ...ads.auto, [slot]: { on: tag ? ads.auto[slot].on : false, tag } } });
export const setVideo = (ads: Ads, tag: VideoTag | null): Ads => ({ ...ads, video: { ...ads.video, on: tag ? ads.video.on : false, tag } });

/** A whole number within a video limit, from what was typed; null when it is not one (the field then says the range). */
export function videoNumber(name: VideoNumber, typed: unknown): number | null {
  const n = typeof typed === 'number' ? typed : typeof typed === 'string' && /^[0-9]{1,5}$/.test(typed.trim()) ? Number(typed.trim()) : NaN;
  const lim = LIMITS[name];
  return Number.isInteger(n) && n >= lim.least && n <= lim.most ? n : null;
}
export const rangeText = (name: VideoNumber): string => `A whole number from ${LIMITS[name].least.toLocaleString('en')} to ${LIMITS[name].most.toLocaleString('en')}.`;

// ---------- what is wrong, and where ----------

export type PartId = 'master' | 'pool' | 'where' | 'side' | 'pages' | 'auto' | 'video' | 'save';
/** The part of the screen a reason belongs to. */
export function partOf(where: string): PartId {
  const head = where.split('.')[0];
  return ({ on: 'master', pool: 'pool', verify: 'pool', layout: 'where', amount: 'where', units: 'where', side: 'side', pages: 'pages', auto: 'auto', video: 'video' } as Record<string, PartId>)[head] ?? 'save';
}
/** The reasons of a refused save, by the place they belong to. The server answers them under "ads." (and "ads" for the value as a
 * whole); checkAds itself answers them bare. Either comes out bare, as a sentence. */
export function fieldErrors(fields: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (typeof v !== 'string' || !v) continue;
    const where = k === 'ads' || k === 'form' ? 'ads' : k.replace(/^ads\./, '');
    if (!(where in out)) out[where] = sentence(v);
  }
  return out;
}
/** What this screen can see is wrong before anything is sent (the same checks the server makes). */
export function localErrors(ads: Ads, siteKind?: string | null): Record<string, string> {
  const r = checkAds(ads) as { ok: boolean; errors: Record<string, string> };
  if (JSON.stringify(ads).length > FIELD_MAX) return { ...fieldErrors(r.errors), ads: ADS_TEXT.tooLong };
  return fieldErrors(r.ok ? (checkForSite(ads, siteKind ?? 'mayobe') as Record<string, string>) : r.errors);
}
/** What a reason is about, in words, for the list at the head of its part: "Strip above the text, phones". */
function whereName(where: string, ads: Ads): string {
  const [head, a, b] = where.split('.');
  if (head === 'pool' && a !== undefined && ads.pool[Number(a)]) return adName(ads.pool[Number(a)]);
  if (head === 'verify' && a !== undefined && ads.verify[Number(a)]) return ads.verify[Number(a)].name;
  if (head === 'units' && PLACEMENT_INFO[a as Placement]) return `${PAGE_INFO[PLACES[a as Placement].page].label}, ${PLACEMENT_INFO[a as Placement].label.toLowerCase()}${b === 'phone' || b === 'desktop' ? `, ${DEVICE_INFO[b].many}` : ''}`;
  if (head === 'side' && (a === 'phone' || a === 'desktop')) return SIDE_INFO[a].label;
  if (head === 'pages' && PAGE_INFO[a as PageKind]) return PAGE_INFO[a as PageKind].label;
  if (head === 'auto' && AUTO_INFO[a as AutoSlot]) return AUTO_INFO[a as AutoSlot].label;
  if (head === 'video' && VIDEO_INFO[a as VideoNumber]) return VIDEO_INFO[a as VideoNumber].label;
  return '';
}
/** The reasons, gathered by the part of the screen they are shown in, each with what it is about. */
export function errorsByPart(errors: Record<string, string>, ads: Ads): Partial<Record<PartId, string[]>> {
  const out: Partial<Record<PartId, string[]>> = {};
  for (const [where, reason] of Object.entries(errors)) {
    const name = whereName(where, ads);
    (out[partOf(where)] ??= []).push(name ? `${name}: ${reason}` : reason);
  }
  return out;
}

// ---------- the server's answers ----------

const isObj = (v: unknown): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v);

export type AdsGroup = { state: 'ok'; ads: Ads; rev: string } | { state: 'none' | 'missing' | 'unknown' };
/** The group "ads" of GET site/settings. 'none': the server shows this person no such group (it is the owner's);
 * 'missing': the website's file has no such key yet; 'unknown': the stored value is not one this version understands. */
export function asAdsGroup(data: unknown): AdsGroup | null {
  if (!isObj(data) || !isObj(data.groups)) return null;
  const g = data.groups.ads;
  if (g === undefined) return { state: 'none' };
  if (!isObj(g) || !isObj(g.values) || typeof g.rev !== 'string' || !/^[0-9a-f]{8,64}$/.test(g.rev)) return null;
  if (g.values.ads === null || g.values.ads === undefined) return { state: 'missing' };
  const ads = asAds(g.values.ads);
  return ads ? { state: 'ok', ads, rev: g.rev } : { state: 'unknown' };
}

export type AdsSaved = { state: 'published'; commit: string } | { state: 'unchanged' };
/** The answer of a save, or null when it is not what the server sends. */
export function asAdsSaved(data: unknown): AdsSaved | null {
  if (!isObj(data) || data.group !== 'ads') return null;
  if (data.state === 'unchanged') return { state: 'unchanged' };
  if (data.state === 'published' && typeof data.commit === 'string' && /^[0-9a-f]{40}$/.test(data.commit)) return { state: 'published', commit: data.commit };
  return null;
}
