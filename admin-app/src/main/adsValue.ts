// The ads manager's setting (the key "ads" of the group "ads", on either kind of website): fields only, in a closed shape. This is
// the shape of site/scripts/lib/ads-config.mjs checkAds, written again as zod so that main forwards nothing else under that key
// (test/routes.test.ts holds the two together); what fits where, and which size belongs to which platform, is checked by the screen
// and by the server with that module itself. A pasted tag never passes here as text: only what was read out of it.
import { z } from 'zod';

const key = z.string().regex(/^[a-f0-9]{32}$/);
const host = z.string().min(4).max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/);
const path = z.string().min(1).max(120).regex(/^[a-z0-9][a-z0-9.-]{0,63}(?:\/[a-z0-9][a-z0-9.-]{0,63}){0,4}$/).refine((v) => !v.includes('..'), 'path');
const zone = z.string().regex(/^[0-9]{4,12}$/);
const px = z.number().int().min(1).max(2000);
const text = z.string().max(300).regex(/^[A-Za-z0-9 _.,:;#%/=+@?&|()*-]*$/);

// Another platform's tag, in parts: a script or a frame by its https address, an empty box, one queue line (PARTS_MAX at most).
const platform = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 .&-]{1,29}$/).refine((v) => v === v.trim() && !/^(?:adsterra|adcash)$/i.test(v) && !/ad\s*sense/i.test(v), 'name');
const src = z.string().max(900).regex(/^https:\/\/[^/?#\s@:]+(?:\/[A-Za-z0-9._~/-]{0,300})?(?:\?[A-Za-z0-9._~=&%+,:@/-]{0,300})?$/).refine((v) => !v.includes('..') && host.safeParse(/^https:\/\/([^/?#]+)/.exec(v)?.[1]).success, 'address');
const attrs = z.record(z.string().regex(/^[a-z][a-z0-9-]{0,45}$/), text).refine((o) => Object.keys(o).length <= 20 && !Object.keys(o).some((k) => /^(?:on|style$|srcdoc$|src$|href$|data-(?:ads-|phone|desktop))/.test(k)), 'attributes');
const plainValue = z.union([z.boolean(), z.number().int().safe(), text]);
const word = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
const fields = (inner: z.ZodType) => z.record(word, inner).refine((o) => Object.keys(o).length <= 10, 'fields');
const pushValue = fields(z.union([plainValue, fields(z.union([plainValue, fields(plainValue)]))]));
const part = z.union([
  z.strictObject({ el: z.enum(['script', 'iframe']), src, attrs }),
  z.strictObject({ el: z.enum(['div', 'ins']), attrs }),
  z.strictObject({ el: z.literal('push'), list: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{2,39}$/).refine((v) => !['adsbygoogle', 'dataLayer', 'googletag'].includes(v), 'list'), value: pushValue }),
]);
const parts = z.array(part).min(1).max(6);

const unit = z.union([
  z.strictObject({ network: z.literal('adsterra'), format: z.literal('banner'), key, host, path, width: px, height: px }),
  z.strictObject({ network: z.literal('adsterra'), format: z.literal('native'), key, host, path }),
  z.strictObject({ network: z.literal('adcash'), format: z.literal('banner'), zone, width: px, height: px }),
  z.strictObject({ network: z.literal('other'), format: z.literal('banner'), name: platform, parts, width: px, height: px }),
  z.strictObject({ network: z.literal('other'), format: z.literal('native'), name: platform, parts }),
]);
const pair = z.strictObject({ phone: unit.nullable(), desktop: unit.nullable() });
const auto = (tag: z.ZodType) => z.strictObject({ on: z.boolean(), tag: tag.nullable() });
const adsterraAuto = (format: 'socialbar' | 'popunder') => z.strictObject({ network: z.literal('adsterra'), format: z.literal(format), host, path });

/** The lists of ads-config.mjs, copied (PLACEMENTS, PAGE_KINDS, SIDE_SPOTS, VIDEO_LIMITS, POOL_MAX, VERIFY_MAX): the test compares. */
export const AD_PLACEMENTS = Object.freeze(['postTop', 'postText', 'postEnd', 'sideTop', 'sideMiddle', 'sideLow', 'sideEnd', 'homeTop', 'homeMid', 'listTop', 'listEnd', 'pageEnd', 'papersTop', 'papersEnd', 'legalEnd'] as const);
export const AD_PAGES = Object.freeze(['post', 'home', 'listing', 'page', 'papers', 'legal'] as const);
export const AD_SPOTS = Object.freeze(['top', 'middle', 'low', 'end'] as const);
export const AD_VIDEO_LIMITS = Object.freeze({ skipAfter: [0, 15], everyMinutes: [0, 1440], perVisit: [1, 20], minSeconds: [0, 3600] } as const);
export const AD_POOL_MAX = 30;
export const AD_VERIFY_MAX = 8;
const number = (k: keyof typeof AD_VIDEO_LIMITS) => z.number().int().min(AD_VIDEO_LIMITS[k][0]).max(AD_VIDEO_LIMITS[k][1]);
const spots = z.array(z.enum(AD_SPOTS)).max(AD_SPOTS.length).refine((v) => new Set(v).size === v.length, 'twice');

export const ADS_VALUE = z.strictObject({
  on: z.boolean(),
  layout: z.enum(['auto', 'manual']),
  amount: z.enum(['light', 'balanced', 'more']),
  pages: z.strictObject(Object.fromEntries(AD_PAGES.map((k) => [k, z.boolean()])) as Record<(typeof AD_PAGES)[number], z.ZodBoolean>),
  pool: z.array(unit).max(AD_POOL_MAX),
  units: z.strictObject(Object.fromEntries(AD_PLACEMENTS.map((k) => [k, pair])) as Record<(typeof AD_PLACEMENTS)[number], typeof pair>).partial(), // a place left out holds nothing, as in checkAds
  side: z.strictObject({ phone: spots, desktop: spots }),
  auto: z.strictObject({
    socialBar: auto(z.union([adsterraAuto('socialbar'), z.strictObject({ network: z.literal('adcash'), format: z.literal('inpagepush'), zone, maxAds: z.number().int().min(1).max(20).optional() })])),
    popunder: auto(z.union([adsterraAuto('popunder'), z.strictObject({ network: z.literal('adcash'), format: z.literal('pop'), zone })])),
    autotag: auto(z.strictObject({ network: z.literal('adcash'), format: z.literal('autotag'), zone: z.string().regex(/^[a-z0-9]{10}$/) })),
    other: auto(z.strictObject({ network: z.literal('other'), format: z.literal('page'), name: platform, parts })),
  }),
  video: z.strictObject({
    on: z.boolean(),
    tag: z.strictObject({ network: z.literal('adcash'), format: z.literal('vast'), zone }).nullable(),
    skipAfter: number('skipAfter'), everyMinutes: number('everyMinutes'), perVisit: number('perVisit'), minSeconds: number('minSeconds'),
  }),
  verify: z.array(z.strictObject({ name: z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{2,59}$/), content: z.string().regex(/^[A-Za-z0-9_=+/.-]{6,200}$/) })).max(AD_VERIFY_MAX),
});
