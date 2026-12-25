// HTML templates for every page type. Pure functions: data in, HTML string out.
import { createHash } from 'node:crypto';
import { escapeHtml as e, addHeadingIds } from './markdown.mjs';
import { emailAlt } from './email-images.mjs';
import { skeletonCss, skeletonScript, skeletonHtml } from './skeleton.mjs';
import { popularOrder } from './popular.mjs';
import { resultsAppHtml, resultsPostDescription, resultsPostTitle } from './results-app.mjs';
import { papersAppHtml, yearH1, EXAMS as PAPER_EXAMS, GROUPS as PAPER_GROUPS, SEARCH_ORDER as PAPER_ORDER } from './papers-app.mjs';
import { subjectYearHtml, subjectHubHtml, subjectYearMeta, subjectHubMeta, nameForms, SECTION_OF, yearPostSlug } from './papers-pages.mjs';
import { papersSearchHtml } from './papers-search.mjs';
import { aiRobotsGroups, AI_TERMS_DATE } from './ai-policy.mjs';
import { maintenanceBodyHtml, noticeBodyHtml } from './maintenance.mjs';
import { SIDE_SPOTS, SIDE_PLACES } from './ads-config.mjs';
import { noOwnSlots } from './validate.mjs';
import { adsPlan, adNetworks, verifyMeta, videoAdsOn, NO_AUTO } from './ads-render.mjs';
// the day the Privacy and Cookie Policies began to describe the visit counter (shown as their date while stats.enabled is true)
const STATS_POLICY_DATE = '2026-12-14';
const STATS_POLICY_PAGES = ['privacy-policy', 'cookie-policy'];
// The day the advertising paragraphs of the same two pages were written ({{#ads}}): their "Last updated" while the ads manager loads a network.
const ADS_POLICY_DATE = '2026-12-25';

/* ------------------------------------------------------------------ icons */
const ICONS = {
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  rxLike: '<path d="M12 20.2S4.6 15.9 4.6 10.2A4.2 4.2 0 0 1 12 7.7a4.2 4.2 0 0 1 7.4 2.5c0 5.7-7.4 10-7.4 10Z"/>',
  rxAmazed: '<path d="M10.5 6.5c.5 4 2 5.5 6 6-4 .5-5.5 2-6 6-.5-4-2-5.5-6-6 4-.5 5.5-2 6-6Z"/><path d="M18.5 3.5v4M16.5 5.5h4"/>',
  rxSad: '<path d="M12 3.8c3.2 3.9 5.4 6.8 5.4 9.8a5.4 5.4 0 0 1-10.8 0c0-3 2.2-5.9 5.4-9.8Z"/><path d="M9.6 14.6a2.6 2.6 0 0 0 1.9 1.9"/>',
  rxAngry: '<path d="M12 20.8c-3.7 0-6.2-2.5-6.2-5.9 0-2.5 1.5-4.2 2.9-5.7.4 1.5 1.3 2.3 2.3 2.6C11 8.4 11.7 5.7 13.8 3.2c.2 2.9 3.5 4.8 4.3 8 .9 4.2-1.7 9.6-6.1 9.6Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  arrowLeft: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  arrowUp: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
  facebook: '<path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/>',
  twitter: '<path d="M22 4s-.7 2.1-2 3.4c1.6 10-9.4 17.3-18 11.6 2.2.1 4.4-.6 6-2C3 15.5.5 9.6 3 5c2.2 2.6 5.6 4.1 9 4-.9-4.2 4-6.6 7-3.8 1.1 0 3-1.2 3-1.2z"/>',
  linkedin: '<path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z"/><rect width="4" height="12" x="2" y="9"/><circle cx="4" cy="4" r="2"/>',
  instagram: '<rect width="20" height="20" x="2" y="2" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" x2="17.51" y1="6.5" y2="6.5"/>',
  whatsapp: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  rss: '<path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  tag: '<path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/>',
  trendingUp: '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  skipBack: '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>',
  skipForward: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
  sliders: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  chevronsDown: '<path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/>',
  headphones: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  mapPin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  landmark: '<line x1="3" x2="21" y1="22" y2="22"/><line x1="6" x2="6" y1="18" y2="11"/><line x1="10" x2="10" y1="18" y2="11"/><line x1="14" x2="14" y1="18" y2="11"/><line x1="18" x2="18" y1="18" y2="11"/><polygon points="12 2 20 7 4 7"/>',
  /* Lucide icons (ISC licence) used by the phone menu and the candidate pop-up */
  gamepad: '<line x1="6" x2="10" y1="11" y2="11"/><line x1="8" x2="8" y1="9" y2="13"/><line x1="15" x2="15.01" y1="12" y2="12"/><line x1="18" x2="18.01" y1="10" y2="10"/><path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z"/>',
  cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  graduationCap: '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
  lightbulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  briefcase: '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  newspaper: '<path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2"/><path d="M18 14h-8"/><path d="M15 18h-5"/><path d="M10 6h8v4h-8V6Z"/>',
  bookOpen: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  cart: '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
  megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
  smartphone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/><path d="M4 17v2"/><path d="M5 18H3"/>',
  fileText: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  award: '<path d="m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526"/><circle cx="12" cy="8" r="6"/>',
  monitorPlay: '<path d="m10 7 5 3-5 3Z"/><rect width="20" height="14" x="2" y="3" rx="2"/><path d="M12 17v4"/><path d="M8 21h8"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
};

const BRANDS = {
  facebook: 'M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z',
  x: 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z',
  whatsapp: 'M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z',
  linkedin: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z',
  instagram: 'M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077',
};
// real logo shapes (Simple Icons, CC0) for the sharing and social buttons; filled, so they can take the brand colour on hover
export function brandIcon(name, size = 18) {
  return `<svg class="icon icon-brand" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="${BRANDS[name] || ''}"/></svg>`;
}

export function icon(name, size = 20, cls = '') {
  return `<svg class="icon${cls ? ' ' + cls : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`;
}

export const REACTIONS = [
  ['like', 'rxLike', 'Like'],
  ['amazed', 'rxAmazed', 'Amazed'],
  ['sad', 'rxSad', 'Sad'],
  ['angry', 'rxAngry', 'Angry'],
];

const LABEL_HEADINGS = (label, cat) => [
  { heading: `Inside ${label}`, sub: `The stories shaping ${cat}, picked for curious minds` },
  { heading: `${label} Spotlight`, sub: `Deep dives and fresh angles from ${cat}` },
  { heading: `Fresh from ${label}`, sub: `What is new and what matters in ${cat}` },
  { heading: `${label} in Focus`, sub: `Essential reads for everyone following ${cat}` },
];

/** True when the results Worker's pages exist and may be indexed (its sitemap is then named in robots.txt). */
export const resultsPagesIndexed = (config) => !!(config.resultsData?.pages && /^(hubs(\+20\d\d)?|all)$/.test(config.resultsData.index || ''));

const NO_AD_PAGES = new Set(['legal', 'search', 'notfound']);

// The newsletter switch. "newsletterAction" in site.config.json is "" (off: the footer shows the RSS button) or "api" (the footer form
// posts to the comments API); `node scripts/build.mjs --newsletter` turns it on for one build. Any other value is a build error.
export function newsletterSetting(action, flag = false) {
  const a = action === undefined || action === null ? '' : action;
  if (a !== '' && a !== 'api') return { error: '"newsletterAction" must be "" (off) or "api" (the footer form posts to the comments API)' };
  return { action: flag ? 'api' : a };
}
// On only when there is a comments API to post to.
export const newsletterOn = (config) => !!(config.commentsApi || '').trim() && config.newsletterAction === 'api';

/* The visitor counter (js/stats.js, Stats phase). site.config.json "stats" = { enabled, consent, budget }: enabled puts the script on every
   page that has the comments API (it posts to <commentsApi>/v1/hit), consent "none" counts at once, "accept" only after the cookie notice's
   Accept, budget is the counter's share of the Worker's daily requests (read by the CMS budget guard). content/stats-rate.json =
   { rate, set: 'YYYY-MM-DD', reason } is the sample rate the guard changes: 0 = off, 1 = every view, 2 or 4 = one view in 2 or 4 (the Worker
   honours only these). The builder writes { rate, consent } to /data/stats.json, which the script reads. Errors come as [file, message]. */
export const STATS_RATES = Object.freeze([0, 1, 2, 4]);
export function statsSetting(stats, rateFile) {
  const s = stats === undefined || stats === null ? { enabled: false, consent: 'none', budget: 50000 } : stats;
  const errors = [];
  const enabled = s.enabled === undefined ? false : s.enabled;
  const consent = s.consent === undefined ? 'none' : s.consent;
  const budget = s.budget === undefined ? 50000 : s.budget;
  if (typeof enabled !== 'boolean') errors.push(['site.config.json', '"stats.enabled" must be true or false (true = the visitor counter js/stats.js is on every page)']);
  if (consent !== 'none' && consent !== 'accept') errors.push(['site.config.json', '"stats.consent" must be "none" (views are counted at once) or "accept" (only after the reader pressed Accept)']);
  if (!Number.isInteger(budget) || budget < 1 || budget > 100000) errors.push(['site.config.json', '"stats.budget" must be a whole number from 1 to 100000 (the counter\'s share of the Worker\'s daily requests)']);
  const r = rateFile && typeof rateFile === 'object' ? rateFile : null;
  if (!r) errors.push(['content/stats-rate.json', 'must be { "rate": 0 | 1 | 2 | 4, "set": "YYYY-MM-DD", "reason": "..." }']);
  else {
    if (!STATS_RATES.includes(r.rate)) errors.push(['content/stats-rate.json', `"rate" must be 0 (counter off), 1 (every view), 2 or 4 (one view in 2 or 4), not ${JSON.stringify(r.rate)}`]);
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.set)) || typeof r.reason !== 'string') errors.push(['content/stats-rate.json', '"set" must be a date like 2026-12-09 and "reason" a short text']);
  }
  return { enabled, consent, budget, rate: r && STATS_RATES.includes(r.rate) ? r.rate : 0, errors };
}

export function createRenderer(ctx) {
  const { config, categories, posts, pages, authors, versions, heroSets = {}, shareCards = new Map(), emailImages = new Map(), qa = {}, popularRanked = [], resultsLastmod = '', papersSearch = false, paperPages = null } = ctx;
  const base = (config.basePath || '').replace(/\/$/, '');
  const siteUrl = config.siteUrl.replace(/\/$/, '');
  // js/copy-note.js: what a long copy from an article does (site.config.json "copyGuard"; mode 'attribute', 'limit' or 'off')
  const copyGuard = { mode: 'attribute', minChars: 160, ...config.copyGuard };
  const api = (config.commentsApi || '').replace(/\/$/, '');
  const newsletter = newsletterOn(config);
  // the visitor counter: only with the comments API (it posts to <api>/v1/hit, an origin connect-src already lists) and stats.enabled
  const statsOn = !!api && !!(config.stats && config.stats.enabled === true);
  const adsenseId = (config.adsense?.client || '').trim();
  const cfToken = /^[a-f0-9]{32}$/.test(config.analytics?.cloudflareToken || '') ? config.analytics.cloudflareToken : ''; // Cloudflare Web Analytics: no cookies, so it loads for every visitor
  const gtmId = /^GTM-[A-Z0-9]{4,12}$/.test(config.analytics?.gtmId || '') ? config.analytics.gtmId : '';

  // The ads manager (site.config.json "ads"; Adsterra and Adcash; rules in scripts/lib/ads-config.mjs, printing in scripts/lib/ads-render.mjs).
  // It stands beside AdSense ("adsense", above) and shares nothing with it. adsFor(kind) is one page's plan: with ads off for that kind every
  // slot is '' and the page comes out byte for byte as it did before. kind: one of PAGE_KINDS ('post', 'home',
  // 'listing', 'page', 'papers', 'legal'); no other page has ads, and the exam results pages never do (they show pupils' results).
  const adsFor = (kind, opts) => adsPlan(config.ads, kind, opts);
  const adNames = adNetworks(config.ads); // the networks some page of the site really loads: what the policies have to name
  const adsPop = adNames.length > 0 && Object.values(config.ads.auto).some((a) => a.on) && Object.entries(config.ads.pages).some(([k, on]) => on && !NO_AUTO.includes(k));
  const siteChecks = verifyMeta(config.ads);
  const adLine = (slot, indent = '') => (slot ? `\n${indent}${slot}` : '');

  const u = (p) => `${base}${p}`;
  // a results search page has no reading time: cards say what it is instead
  const readTime = (x, short = false) => (x.app ? (x.app.type === 'papers' ? (short ? 'Papers' : 'Past papers') : (short ? 'Results' : 'Search results')) : `${x.readingMinutes} min${short ? '' : ' read'}`);
  const abs = (p) => `${siteUrl}${base}${p}`;
  const assetUrl = (p) => `${u('/' + p)}${versions[p] ? `?v=${versions[p]}` : ''}`;
  const resolveImage = (src) => {
    if (!src) return '';
    if (/^(https?:)?\/\//i.test(src) || src.startsWith('data:')) return src;
    return u(src.startsWith('/') ? src : '/' + src);
  };
  const absImage = (src) => {
    const r = resolveImage(src);
    return /^https?:/i.test(r) ? r : `${siteUrl}${r}`;
  };
  const fmtDate = (d, long = false) => d.toLocaleDateString('en-US', { year: 'numeric', month: long ? 'long' : 'short', day: 'numeric', timeZone: 'UTC' });
  const timeTag = (d, long) => `<time datetime="${d.toISOString()}">${fmtDate(d, long)}</time>`;
  const json = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
  const nameParts = () => {
    const w = config.name.trim().split(/\s+/);
    return w.length > 1 ? [w.slice(0, -1).join(' '), w[w.length - 1]] : [config.name, ''];
  };
  // Tags: a tag used by 2 or more articles becomes a topic page at /tag/<slug>/; one used by 3 or more is also indexable and in the sitemap.
  const tagSlug = (t) => String(t).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const tagMap = new Map();
  posts.forEach((x) => x.tags.forEach((t) => { const k = tagSlug(t); if (!k) return; const cur = tagMap.get(k) || { slug: k, name: t, list: [] }; if (!cur.list.includes(x)) cur.list.push(x); tagMap.set(k, cur); }));
  const tagTopics = [...tagMap.values()].filter((t) => t.list.length >= 2).sort((a, b) => b.list.length - a.list.length || a.name.localeCompare(b.name));
  const tagHref = (t) => (tagMap.get(tagSlug(t))?.list.length >= 2 ? u(`/tag/${tagSlug(t)}/`) : u(`/search/?q=${encodeURIComponent(t)}`));
  const hash = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

  // Pool of local pictures for hero banners (never hot-linked)
  const pool = [...new Set([...categories.map((c) => c.image), ...posts.map((p) => p.image)].filter((x) => x && !/^https?:/i.test(x)))];
  const heroFor = (key, preferred) => resolveImage(preferred || config.pageHeroes?.[key] || (pool.length ? pool[hash(key) % pool.length] : config.heroImage));
  const fallbackImage = (p) => resolveImage(p?.image || p?.category?.image || config.heroImage);
  const authorOf = (name) => authors.find((a) => a.name === name) || null;

  /* ------------------------------------------------------------- <head> */
  // The picture apps show when a link is shared. It is always a 1200 x 630 JPEG from assets/share/ (see scripts/lib/share.mjs): never the
  // WebP cover, which WhatsApp and others may not show. The "?v=" part changes when the picture is redrawn, so apps that cache by
  // address fetch the new one. Pages without a card of their own (about, search, ...) share the home card; if no card could be drawn,
  // the brand JPEG from site.config.json "ogImage" is used.
  const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
  function shareImage(share, alt) {
    const own = shareCards.get(share);
    const card = own || shareCards.get('site');
    if (card) return { url: absImage(`/${card.rel}?v=${card.v}`), w: card.w, h: card.h, type: 'image/jpeg', alt: own ? alt : '' };
    const src = config.ogImage || config.logo;
    return { url: absImage(src), w: 1200, h: 630, type: MIME[(src.split('.').pop() || '').toLowerCase()] || 'image/jpeg', alt: '' };
  }

  // <title> gets the brand when it still fits in search results; og:title and twitter:title never do: WhatsApp's own guide says the title
  // must be "without any branding" (the app prints the domain under it), and it shows at most 2 lines, so the brand would only push words out.
  /* Content-Security-Policy, written into every page as a <meta> tag (GitHub Pages cannot send headers). It lists exactly what the pages load:
     our own files, the comments Worker, and the third parties that are switched on in site.config.json (Cloudflare Web Analytics, Google Tag
     Manager, YouTube after a press on play, AdSense only when ads are on). The one inline script a page has is allowed by its SHA-256, computed
     here from the page's own text, so it cannot drift. A meta tag cannot enforce frame-ancestors, report-uri or sandbox (no clickjacking
     protection without a real header), and a policy cannot be checked by a test alone: after changing a host, load a post, press play on a video
     and press Accept with the browser console open. When ads are switched on (adsense.autoAds), re-test ads: Google's host list changes. */
  const adsOn = !!(adsenseId && config.adsense?.autoAds);
  function contentSecurityPolicy(inlineScripts, bare, extraConnect = [], pdfjs = false, turnstile = false, isolated = false, adPlan = null) {
    let apiOrigin = '';
    try { apiOrigin = api && !isolated ? new URL(api).origin : ''; } catch { apiOrigin = ''; } // isolated (the under-construction page): nothing but this site's own files
    const hashes = inlineScripts.map((t) => `'sha256-${createHash('sha256').update(t, 'utf8').digest('base64')}'`);
    const google = ['https://*.google-analytics.com', 'https://analytics.google.com', 'https://*.analytics.google.com', 'https://*.googletagmanager.com', 'https://*.g.doubleclick.net', 'https://www.google.com'];
    const script = ["'self'", ...hashes];
    if (pdfjs) script.push("'wasm-unsafe-eval'"); // pdf.js decodes some scanned images with WebAssembly (past-papers pages only)
    const connect = ["'self'", apiOrigin, ...extraConnect];
    const img = ["'self'", 'data:'];
    const media = ["'self'"];
    const frame = [];
    if (!bare) {
      script.push('https://www.youtube.com'); // the player's iframe API, loaded only after a press on play
      img.push('https://i.ytimg.com'); // video posters
      frame.push('https://www.youtube-nocookie.com');
      if (cfToken) { script.push('https://static.cloudflareinsights.com'); connect.push('https://cloudflareinsights.com'); }
      if (gtmId) { script.push('https://www.googletagmanager.com'); connect.push(...google); img.push(...google); }
      if (adsOn) {
        script.push('https://pagead2.googlesyndication.com', 'https://*.googlesyndication.com', 'https://partner.googleadservices.com', 'https://www.googletagservices.com', 'https://*.adtrafficquality.google');
        connect.push('https://pagead2.googlesyndication.com', 'https://*.googlesyndication.com', 'https://*.doubleclick.net', 'https://*.adtrafficquality.google', 'https://www.google.com');
        img.push('https:'); // ad creatives come from many hosts
        frame.push('https://googleads.g.doubleclick.net', 'https://tpc.googlesyndication.com', 'https://*.googlesyndication.com', 'https://*.doubleclick.net', 'https://*.adtrafficquality.google', 'https://www.google.com');
      }
      /* The ads manager (Adsterra, Adcash): only on a page that really holds a slot or runs an automatic format; every other page keeps the
         policy above unchanged. Neither network publishes where its creatives, frames and trackers come from, and the hosts change, so
         pictures, media, frames, connections and scripts are opened to any https address on these pages. An advert is often a small page of
         its own in a srcdoc frame (Adcash's banner.js builds one, sandboxed to "allow-scripts") or a blank frame, and such a frame lives under
         THIS page's policy: without 'unsafe-inline' its own scripts are stopped and the ad stays blank (found on 2026-12-25). A hash beside
         'unsafe-inline' switches it off, so the hashes of the page's own inline scripts are left out here. Never 'unsafe-eval'. */
      /* Video adverts before the site's own videos (js/ads-video.js, the site's own file: script-src does not change for them). Only an
         article that holds such a video, with video adverts on, gets this: the VAST tag is fetched from its host, and what it answers with
         (further tags, the advert's video file, the tracking pixels) comes from hosts nobody can list in advance, so connections, media
         and pictures are opened to any https address on that page. Every other page keeps "media-src 'self'". */
      if (adPlan && adPlan.videoActive) {
        connect.push(`https://${adPlan.videoHost()}`, 'https:');
        media.push('https:');
        img.push('https:');
      }
      if (adPlan && adPlan.active) {
        for (const h of hashes) script.splice(script.indexOf(h), 1);
        script.push("'unsafe-inline'", ...adPlan.scriptHosts().map((h) => `https://${h}`), 'https:');
        img.push('https:');
        media.push('https:');
        connect.push('https:');
        frame.push('https:');
      }
    }
    // Cloudflare's check for the sign-up, contact and comment forms: on normal pages, and on a bare status page only when it holds such a form (/newsletter/)
    if (config.turnstileSiteKey && (!bare || turnstile)) { script.push('https://challenges.cloudflare.com'); connect.push('https://challenges.cloudflare.com'); frame.push('https://challenges.cloudflare.com'); }
    const uniq = (a) => [...new Set(a.filter(Boolean))].join(' ');
    return [
      "default-src 'self'", `script-src ${uniq(script)}`, "style-src 'self' 'unsafe-inline'", `img-src ${uniq(img)}`, `connect-src ${uniq(connect)}`,
      frame.length ? `frame-src ${uniq(frame)}` : "frame-src 'none'", `media-src ${uniq(media)}`, "font-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'",
    ].join('; ');
  }
  // Puts the policy first in <head> (right after the viewport tag, before any script) and a referrer policy on pages that do not set their own.
  function withPolicy(headHtml, bare, noReferrer, extraConnect = [], pdfjs = false, turnstile = false, isolated = false, adPlan = null) {
    const inline = [...headHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const tag = `<meta http-equiv="Content-Security-Policy" content="${e(contentSecurityPolicy(inline, bare, extraConnect, pdfjs, turnstile, isolated, adPlan))}">${noReferrer ? '' : '\n<meta name="referrer" content="strict-origin-when-cross-origin">'}`;
    return headHtml.replace('<meta name="viewport" content="width=device-width, initial-scale=1">', (m) => `${m}\n${tag}`);
  }

  // robots: the whole robots meta text when a page needs its own (the under-construction page asks for "noarchive" only, the notice for an
  // unpublished article for "noindex, nofollow"); sheets: the stylesheets to link instead of css/style.css alone; isolated: no comments Worker
  // origin in the policy and no preconnect to it (the under-construction page makes no request of any kind beyond its own files)
  function head({ title, description, path, share = '', imageAlt = '', type = 'website', jsonLd = [], noindex = false, article = null, preload = '', noReferrer = false, bare = false, skeleton = false, connect = [], pdfjs = false, turnstile = false, robots: robotsText = '', sheets = null, isolated = false, plainTitle = false, ads: adPlan = null }) {
    // the brand is added only when the whole title still fits in search results (about 60 characters)
    // a title that already ends with the brand ("NECTA CSEE RESULTS 2025 | MAYOBE BROS") is not branded twice, and og:title / twitter:title drop it
    const brandTail = new RegExp(`\\s*\\|\\s*${config.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
    const hasBrand = brandTail.test(title), shareTitle = title.replace(brandTail, '');
    const branded = `${title} | ${config.name}`;
    const fullTitle = plainTitle || title === config.title || hasBrand || branded.length > 62 ? title : branded;
    const url = abs(path);
    const si = shareImage(share, imageAlt);
    const img = si.url;
    const robots = robotsText || (noindex ? 'noindex, follow' : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1');
    const ogSize = `\n<meta property="og:image:secure_url" content="${img}">\n<meta property="og:image:type" content="${si.type}">\n<meta property="og:image:width" content="${si.w}">\n<meta property="og:image:height" content="${si.h}">${si.alt ? `\n<meta property="og:image:alt" content="${e(si.alt)}">` : ''}`;
    const art = article
      ? `
<meta property="article:published_time" content="${article.published}">
<meta property="article:modified_time" content="${article.modified}">
<meta property="article:section" content="${e(article.section)}">
<meta property="article:author" content="${e(article.authorUrl || article.author)}">${article.tags.map((t) => `\n<meta property="article:tag" content="${e(t)}">`).join('')}`
      : '';
    const out = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="content-language" content="${config.language}">
<title>${e(fullTitle)}</title>
<meta name="description" content="${e(description)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="${robots}">${config.blockAiCrawlers ? `\n<link rel="license" type="application/rsl+xml" href="${u('/license.xml')}">` : ''}${noReferrer ? '\n<meta name="referrer" content="no-referrer">' : ''}
<meta name="author" content="${e(config.author)}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#070b14" media="(prefers-color-scheme: dark)">${config.verification?.yandex ? `\n<meta name="yandex-verification" content="${e(config.verification.yandex)}">` : ''}${adsenseId ? `\n<meta name="google-adsense-account" content="${e(adsenseId)}">` : ''}${config.verification?.google ? `\n<meta name="google-site-verification" content="${e(config.verification.google)}">` : ''}${config.verification?.bing ? `\n<meta name="msvalidate.01" content="${e(config.verification.bing)}">` : ''}${siteChecks ? `\n${siteChecks}` : ''}
<link rel="icon" href="${u('/favicon.ico')}" sizes="16x16 32x32 48x48">
<link rel="icon" href="${u('/assets/img/favicon-48.png')}" type="image/png" sizes="48x48">
<link rel="icon" href="${u('/assets/img/favicon-32.png')}" type="image/png" sizes="32x32">
<link rel="icon" href="${u('/assets/img/icon-192.png')}" type="image/png" sizes="192x192">
<link rel="apple-touch-icon" href="${u('/assets/img/icon-180.png')}">
<link rel="manifest" href="${u('/manifest.json')}">
<link rel="alternate" type="application/rss+xml" title="${e(config.name)} RSS Feed" href="${u('/feed.xml')}">
<meta property="og:site_name" content="${e(config.name)}">
<meta property="og:locale" content="en_US">
<meta property="og:type" content="${type}">
<meta property="og:title" content="${e(shareTitle)}">
<meta property="og:description" content="${e(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${img}">${ogSize}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${e(shareTitle)}">
<meta name="twitter:description" content="${e(description)}">
<meta name="twitter:image" content="${img}">${si.alt ? `\n<meta name="twitter:image:alt" content="${e(si.alt)}">` : ''}${art}${preload ? `\n<link rel="preload" as="image" href="${preload}"${topicSet(preload) ? ` imagesrcset="${topicSet(preload)}" imagesizes="100vw"` : ''} fetchpriority="high">` : ''}${api && !isolated ? `\n<link rel="preconnect" href="${new URL(api).origin}" crossorigin>` : ''}
<script>(function(){var d=document.documentElement,t=null;d.classList.add('js');try{t=localStorage.getItem('theme')}catch(e){}if(t==='dark')d.classList.add('dark');else if(t==='light')d.classList.add('light');else if(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches)d.classList.add('dark')})();</script>
${skeleton ? `<style>${skeletonCss}</style>\n<script>${skeletonScript(assetUrl('css/style.css'))}</script>\n<link rel="preload" as="style" href="${assetUrl('css/style.css')}">` : (sheets || ['css/style.css']).map((f) => `<link rel="stylesheet" href="${assetUrl(f)}">`).join('\n')}${jsonLd.map((j) => `\n<script type="application/ld+json">${json(j)}</script>`).join('')}`;
    return withPolicy(out, bare, noReferrer, connect, pdfjs, turnstile, isolated, adPlan);
  }

  /* ------------------------------------------------------------- header */
  function header(cur = {}) {
    const active = (cond) => (cond ? ' is-active' : '');
    const menuPages = pages.filter((p) => p.menu);
    const catItem = (c) => {
      const isCat = cur.cat === c.slug;
      const link = `<a class="nav-link${active(isCat)}" href="${u(`/category/${c.slug}/`)}"${isCat ? ' aria-current="page"' : ''}>${e(c.name)}${c.labels.length ? icon('chevronDown', 13, 'nav-caret') : ''}</a>`;
      if (!c.labels.length) return `<div class="nav-item">${link}</div>`;
      // a label with sections (Results) opens a second panel beside it, with every section; the arrow button is for touch screens and keyboards
      const labelItem = (l) => {
        const href = u(`/category/${c.slug}/${l.slug}/`);
        // a label's optional "short" name (content/categories.json) is what the menus and hero pills print; its page heading keeps "name"
        const ln = l.short || l.name;
        if (!(l.sections || []).length) return `<a href="${href}">${e(ln)}</a>`;
        const id = `fly-${c.slug}-${l.slug}`;
        return `<div class="sub-fly"><a class="sub-fly-link" href="${href}">${e(ln)}</a><button class="sub-fly-btn" type="button" aria-expanded="false" aria-controls="${id}" aria-label="Show the ${e(ln)} sections">${icon('chevronRight', 15, 'sub-fly-caret')}</button><div class="flyout" id="${id}"><a href="${href}">All ${e(ln)}</a>${l.sections.map((x) => `<a href="${u(`/category/${c.slug}/${l.slug}/${x.slug}/`)}">${e(x.name)}</a>`).join('')}</div></div>`;
      };
      return `<div class="nav-item has-sub">${link}<div class="submenu">${c.labels.map(labelItem).join('')}</div></div>`;
    };
    // Categories that have no post yet sit under "More". On very wide screens there is room, so they show inline instead.
    const emptyCats = categories.filter((c) => c.empty);
    const moreOn = emptyCats.some((c) => cur.cat === c.slug);
    const more = emptyCats.length
      ? `<div class="nav-item has-sub nav-more"><button class="nav-link${active(moreOn)}" type="button" aria-haspopup="true">More${icon('chevronDown', 13, 'nav-caret')}</button><div class="submenu">${emptyCats.map((c) => `<a href="${u(`/category/${c.slug}/`)}">${e(c.name)}</a>`).join('')}</div></div>`
      : '';
    const dropdown = categories.map((c) => (c.empty ? catItem(c).replace('class="nav-item', 'class="nav-item nav-empty') : catItem(c))).join('') + more;
    // phones and tablets: a label with sections (Results) is a nested accordion: its own link first, then every section
    // every row of the phone menu has an icon that says what it is about (a new category or label needs an entry here; a tag is the fallback)
    const CAT_ICON = { educational: 'graduationCap', 'business-ideas': 'lightbulb', 'world-histories': 'globe', 'video-games-updates': 'gamepad', 'technology-solutions': 'cpu', 'jobs-and-internships': 'briefcase', 'tanzania-news': 'newspaper' };
    const LABEL_ICON = { 'online-learning': 'monitorPlay', 'study-tips': 'bookOpen', 'a-level-subjects': 'graduationCap', 'classic-games': 'gamepad', 'career-development': 'briefcase', results: 'award', 'examination-past-papers': 'fileText', startups: 'rocket', 'e-commerce': 'cart', marketing: 'megaphone', smartphones: 'smartphone', software: 'code', 'ai-tools': 'sparkles', 'cyber-security': 'shield' };
    const subIcon = (name) => `<span class="drawer-subico" aria-hidden="true">${icon(name, 17)}</span>`;
    const drawerLabelFor = (c) => (l) => {
      const href = u(`/category/${c.slug}/${l.slug}/`);
      const ic = subIcon(LABEL_ICON[l.slug] || 'tag');
      const ln = l.short || l.name;
      if (!(l.sections || []).length) return `<a href="${href}">${ic}<span>${e(ln)}</span></a>`;
      return `<details class="drawer-subgroup"><summary>${ic}<span class="drawer-label">${e(ln)}</span>${icon('chevronDown', 14, 'drawer-caret')}</summary><div class="drawer-sub2"><a href="${href}">All ${e(ln)}</a>${l.sections.map((x) => `<a href="${u(`/category/${c.slug}/${l.slug}/${x.slug}/`)}">${e(x.name)}</a>`).join('')}</div></details>`;
    };
    // the phone menu (redesigned 2026-11-11): a search bar, a shortcut card to the exam results, one row per category with its own icon tile,
    // groups that open smoothly (js/site.js), and a footer with the theme switch and the main pages
    const rowIcon = (c) => `<span class="drawer-ico" aria-hidden="true">${icon(CAT_ICON[c.slug] || 'tag', 18)}</span>`;
    const drawerCats = categories
      .map((c) => {
        if (!c.labels.length) return `<a class="drawer-row drawer-link${active(cur.cat === c.slug)}" href="${u(`/category/${c.slug}/`)}">${rowIcon(c)}<span class="drawer-label">${e(c.name)}</span>${icon('chevronRight', 16, 'drawer-go')}</a>`;
        return `<details class="drawer-group"${cur.cat === c.slug ? ' open' : ''}><summary class="drawer-row">${rowIcon(c)}<span class="drawer-label">${e(c.name)}</span>${icon('chevronDown', 16, 'drawer-caret')}</summary><div class="drawer-sub"><a href="${u(`/category/${c.slug}/`)}">${subIcon('list')}<span>All ${e(c.name)}</span></a>${c.labels.map(drawerLabelFor(c)).join('')}</div></details>`;
      })
      .join('');
    const resultsHub = categories.flatMap((c) => c.labels.map((l) => ({ c, l }))).find((x) => (x.l.sections || []).length);
    const drawerResults = resultsHub
      ? `<section class="drawer-results" aria-labelledby="drawer-res-h"><p class="drawer-res-h" id="drawer-res-h">Exam results</p><div class="drawer-res-chips">${resultsHub.l.sections.slice(0, 6).map((x) => `<a href="${u(`/category/${resultsHub.c.slug}/${resultsHub.l.slug}/${x.slug}/`)}">${e(x.short || x.name)}</a>`).join('')}<a class="drawer-res-all" href="${u(`/category/${resultsHub.c.slug}/${resultsHub.l.slug}/`)}">All ${icon('arrowRight', 14)}</a></div></section>`
      : '';
    const brand = `<img src="${resolveImage(config.logoSmall || config.logo)}" alt="${e(config.name)}" width="246" height="48">`;
    return `<a class="skip-link" href="#main">Skip to content</a>
<div class="read-progress" aria-hidden="true"><span></span></div>
<header class="site-header" id="top">
  <div class="wrap">
    <div class="header-top">
      <a class="brand" href="${u('/')}" aria-label="${e(config.name)} home">${brand}</a>
      <div class="header-actions">
        <button class="icon-btn" type="button" data-search-open aria-label="Search" aria-haspopup="dialog">${icon('search')}</button>
        <button class="icon-btn theme-btn" type="button" data-theme-toggle aria-label="Switch to dark mode" title="Dark mode">${icon('monitor', 20, 'i-auto')}${icon('sun', 20, 'i-sun')}${icon('moon', 20, 'i-moon')}</button>
        <button class="icon-btn menu-btn" type="button" data-drawer-open aria-label="Open menu" aria-controls="drawer" aria-expanded="false">${icon('menu', 24)}</button>
      </div>
    </div>
    <nav class="header-nav" aria-label="Primary">
      <div class="nav-item"><a class="nav-link${active(cur.type === 'home')}" href="${u('/')}">Home</a></div>
      ${dropdown}
    </nav>
  </div>
</header>
<div class="drawer-backdrop" data-drawer-close></div>
<aside class="drawer" id="drawer" aria-label="Navigation menu" aria-hidden="true">
  <div class="drawer-head">
    <a href="${u('/')}"><img src="${resolveImage(config.logoSmall || config.logo)}" alt="${e(config.name)}" width="154" height="30"></a>
    <button class="icon-btn" type="button" data-drawer-close aria-label="Close menu">${icon('x')}</button>
  </div>
  <nav class="drawer-nav" aria-label="Mobile">
    <button class="drawer-search" type="button" data-search-open aria-haspopup="dialog">${icon('search', 20)}<span>Search articles</span></button>
    ${drawerResults}
    <a class="drawer-row drawer-link${active(cur.type === 'home')}" href="${u('/')}"><span class="drawer-ico" aria-hidden="true">${icon('home', 18)}</span><span class="drawer-label">Home</span>${icon('chevronRight', 16, 'drawer-go')}</a>
    <p class="drawer-title">Categories</p>
    ${drawerCats}
  </nav>
  <div class="drawer-foot">
    <button class="drawer-theme theme-btn" type="button" data-theme-toggle aria-label="Switch to dark mode" title="Dark mode"><span class="drawer-ico" aria-hidden="true">${icon('monitor', 18, 'i-auto')}${icon('sun', 18, 'i-sun')}${icon('moon', 18, 'i-moon')}</span><span class="drawer-label">Appearance</span><span class="drawer-theme-state" data-theme-state>Light</span></button>
    <p class="drawer-quick"><a href="${u('/about/')}">About</a><a href="${u('/contact/')}">Contact</a><a href="${u('/privacy-policy/')}">Privacy</a></p>
  </div>
</aside>`;
  }

  const SEARCH_MODAL = () => `<div class="search-modal" id="search-modal" role="dialog" aria-modal="true" aria-label="Search" hidden>
  <div class="search-backdrop" data-search-close></div>
  <div class="search-panel">
    <form class="search-form" action="${u('/search/')}" method="get" role="search">
      ${icon('search', 22)}
      <input type="search" name="q" id="search-input" placeholder="Search articles…" autocomplete="off" aria-label="Search articles">
      <button type="button" class="search-esc" data-search-close aria-label="Close search">Esc</button>
    </form>
    <div class="search-results" id="search-results" aria-live="polite"></div>
  </div>
</div>`;

  /* The newsletter sign-up form, used twice: in the footer band ('foot') and as a mini version in the article sidebar ('rail', mini).
     js/subscribe.js wires every form[data-newsletter]; ids carry the prefix so a page can hold both. Hidden until the script shows it. */
  function newsletterForm(idp, mini = false) {
    return `<form class="foot-form nl-form${mini ? ' nl-mini' : ''}" action="${u('/newsletter/')}" method="get" data-newsletter data-endpoint="${e(api)}/v1/newsletter/subscribe" data-state="idle" novalidate hidden>
          <div class="nl-stack">
            <div class="nl-panel nl-panel-form" data-nl-form>
              <label class="sr-only" for="${idp}-email">Email address</label>
              <div class="nl-field">
                <span class="nl-ico" aria-hidden="true">${icon('mail', 20)}</span>
                <input id="${idp}-email" type="email" name="email" required maxlength="254" placeholder="Your email address" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" enterkeyhint="send" aria-describedby="${idp}-status ${idp}-note">
                <button class="nl-btn" type="submit"><span class="nl-btn-label">Subscribe</span><span class="nl-btn-ico" aria-hidden="true">${icon('arrowRight', 18)}</span><span class="nl-spin" aria-hidden="true"></span></button>
              </div>
              <div class="hp" aria-hidden="true"><label>Leave this field empty <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
              <p class="foot-status nl-status" id="${idp}-status" role="status"></p>
              <p class="foot-form-note" id="${idp}-note">One email when we publish a new article. Stop any time. See our <a href="${u('/privacy-policy/#newsletter')}">Privacy Policy</a>.</p>
            </div>
            <div class="nl-panel nl-panel-done" data-nl-done inert aria-hidden="true">
              <span class="nl-check" aria-hidden="true"><svg viewBox="0 0 52 52" width="46" height="46" fill="none" stroke-linecap="round" stroke-linejoin="round"><circle class="nl-check-ring" cx="26" cy="26" r="23"/><path class="nl-check-tick" d="M15.5 27.5l7.5 7.5 14-16"/></svg></span>
              <div class="nl-done-text">
                <h3 class="nl-done-title" tabindex="-1" data-nl-title>Check your inbox</h3>
                <p class="nl-done-body" data-nl-body>If the address can receive email, a link is on its way:<strong>${mini ? 'reader.name@example.com' : 'firstname.lastname@example.com'}</strong>Open it to finish.</p>
                <p class="nl-done-help">Nothing yet? Check spam or Promotions. <button class="nl-link" type="button" data-nl-again>Use a different address</button></p>
              </div>
            </div>
          </div>
        </form>`;
  }

  /* The sign-up modal for readers who arrive from the old blog (mbagamc.blogspot.com). It sits in a <template>, so it is not part of the page
     text and nothing in it is read or sent: js/site.js loads js/oldblog-prompt.js only for those readers, and that script puts a copy on
     the page once, after the reader finishes the article, and opens it with showModal() (a native <dialog>: top layer, the page behind is
     inert). The form inside is the ordinary sign-up form (`newsletterForm`), wired by js/subscribe.js (`window.MBNewsletter.wire`).
     Written only for articles, and only when the newsletter is on. The scrim is its own element (not ::backdrop) so the script can tie its
     opacity to a finger dragging the sheet down; .obp-glow is decoration only (aria-hidden). */
  function oldBlogPrompt() {
    return `<template data-oldblog-prompt data-src="${assetUrl('js/oldblog-prompt.js')}">
<dialog class="obp" aria-modal="true" aria-labelledby="obp-title" aria-describedby="obp-text" data-obp>
  <div class="obp-scrim" data-obp-scrim aria-hidden="true"></div>
  <div class="obp-card" data-obp-card>
    <div class="obp-glow" aria-hidden="true"><i></i><i></i><b></b></div>
    <div class="obp-grab" data-obp-drag aria-hidden="true"><span></span></div>
    <button class="obp-x" type="button" data-obp-close aria-label="Close">${icon('x', 20)}</button>
    <div class="obp-body">
      <div class="obp-head" data-obp-drag>
        <div class="obp-top"><span class="obp-badge" aria-hidden="true">${icon('mail', 24)}</span><span class="obp-kicker">From our old blog</span></div>
        <h2 class="obp-title" id="obp-title" tabindex="-1">Thanks for reading. Stay in touch.</h2>
      </div>
      <p class="obp-text" id="obp-text">New articles are published here now. Get each one by email.</p>
      ${newsletterForm('obp', true)}
      <button class="obp-later" type="button" data-obp-close data-obp-later>Not now</button>
    </div>
  </div>
</dialog>
</template>`;
  }

  /* ------------------------------------------------------------- footer */
  function footer() {
    const socials = [['facebook', 'Facebook'], ['twitter', 'X'], ['instagram', 'Instagram'], ['linkedin', 'LinkedIn'], ['whatsapp', 'WhatsApp Channel']].filter(([k]) => config.social?.[k]);
    const li = (href, label) => `<li><a class="foot-link" href="${href}">${e(label)}</a></li>`;
    const legal = pages.filter((p) => p.kind === 'legal');
    const company = [['About us', '/about/'], ['Contact', '/contact/'], ['Work with us', '/advertise/'], ['Authors', '/author/']];
    // the newsletter form: hidden in the HTML and shown by js/subscribe.js, which sends it. Without JavaScript nothing can be sent
    // (no address in a URL or a log); the <noscript> line after it offers RSS instead.
    const cta = newsletter
      ? `${newsletterForm('foot')}
        <noscript><p class="foot-form-note foot-nojs">Email sign-up needs JavaScript. You can follow new articles with RSS instead.</p><a class="btn btn-primary btn-lg" href="${u('/rss/')}">${icon('rss', 18)} Follow with RSS</a></noscript>`
      : `<a class="btn btn-primary btn-lg" href="${u('/rss/')}">${icon('rss', 18)} Follow with RSS</a>`;
    return `<footer class="site-footer">
  <div class="foot-cta" id="subscribe">
    <div class="wrap foot-cta-in">
      <div>
        <h2>${newsletter ? 'Get new articles by email' : 'Learn something useful every week'}</h2>
        <p>Clear, honest guides on education, money, business and technology in Tanzania. No spam, no paywall.</p>
      </div>
      <div class="foot-cta-act">${cta}</div>
    </div>
  </div>
  <div class="wrap">
    <div class="foot-grid">
      <div class="foot-brand">
        <a href="${u('/')}" aria-label="${e(config.name)} home"><img class="foot-logo" src="${resolveImage(config.logoSmall || config.logo)}" alt="${e(config.name)}" width="246" height="48" loading="lazy"></a>
        <p class="foot-text">${e(config.footerText || '')}</p>
        <ul class="foot-contact">
          <li>${icon('mail', 17)} <a href="mailto:${e(config.contact.general)}">${e(config.contact.general)}</a></li>
          <li>${icon('mapPin', 17)} <span>Tanzania</span></li>
        </ul>
        ${socials.length ? `<div class="foot-social">${socials.map(([k, l]) => `<a href="${e(config.social[k])}" target="_blank" rel="noopener noreferrer" aria-label="${l}" class="brand-${k === 'twitter' ? 'x' : k}">${brandIcon(k === 'twitter' ? 'x' : k, 18)}</a>`).join('')}</div>` : ''}
      </div>
      <nav aria-labelledby="fh-explore"><h2 class="foot-title" id="fh-explore">Explore</h2><ul class="foot-list">${categories.map((c) => li(u(`/category/${c.slug}/`), c.name)).join('')}${li(u('/popular/'), 'Popular posts')}${li(u('/post/'), 'All posts')}${li(u('/label/'), 'Topics')}</ul></nav>
      <nav aria-labelledby="fh-company"><h2 class="foot-title" id="fh-company">Company</h2><ul class="foot-list">${company.map(([l, h]) => li(u(h), l)).join('')}${li(u('/search/'), 'Search')}${li(u('/rss/'), 'RSS feed')}${li(u('/sitemap/'), 'Sitemap')}</ul></nav>
      <nav aria-labelledby="fh-legal"><h2 class="foot-title" id="fh-legal">Legal and trust</h2><ul class="foot-list">${legal.map((p) => li(u(`/${p.slug}/`), p.title)).join('')}</ul></nav>
    </div>
    <div class="foot-bottom">
      <p>${e(config.footerCopyright || `© ${new Date().getFullYear()} ${config.name}. All rights reserved.`)}</p>
      <p class="foot-note">Content is for information only and is not professional advice. <a href="${u('/terms-of-service/')}">Terms</a> · <a href="${u('/privacy-policy/')}">Privacy</a> · <button type="button" class="linklike" data-cookie-settings>Cookie choices</button></p>
      <a class="foot-top" href="#top" aria-label="Back to top">${icon('arrowUp', 18)}</a>
    </div>
  </div>
</footer>`;
  }

  /* ------------------------------------------------------------- layout */
  function layout(meta, cur, body) {
    const ads = adsenseId && config.adsense?.autoAds && !NO_AD_PAGES.has(meta.adKind || '') && meta.adKind === 'post';
    // the ads manager: its stylesheet, its script and the wider policy only on a page that printed a slot or runs an automatic format
    const adPlan = meta.ads && (meta.ads.active || meta.ads.videoActive) && !meta.notFound && !meta.noSkeleton && meta.app !== 'results' ? meta.ads : null;
    if (adPlan) meta = { ...meta, extraCss: [...(meta.extraCss || []), 'css/ads.css'] };
    else if (meta.ads) meta = { ...meta, ads: null };
    return `<!doctype html>
<html lang="${config.language}" data-base="${base}"${api ? ` data-api="${e(api)}"` : ''}${config.turnstileSiteKey ? ` data-turnstile="${e(config.turnstileSiteKey)}"` : ''}${adsenseId ? ` data-adsense="${e(adsenseId)}"` : ''}${gtmId ? ` data-gtm="${e(gtmId)}"` : ''}>
<head>
${head({ ...meta, skeleton: !meta.notFound && !meta.noSkeleton, ...(meta.noSkeleton ? { sheets: ['css/style.css', ...(meta.extraCss || [])] } : {}) })}
</head>
<body class="${meta.bodyClass || ''}"${ads ? ' data-ads="1"' : ''}>
${meta.notFound || meta.noSkeleton ? '' : `${skeletonHtml(meta.bodyClass === 'page-post' || !!meta.skeletonLeft)}\n<link rel="stylesheet" href="${assetUrl('css/style.css')}">\n${(meta.extraCss || []).map((f) => `<link rel="stylesheet" href="${assetUrl(f)}" data-extra>\n`).join('')}`}${header(cur)}
<main id="main">
${body}
</main>
${meta.footer === false ? '' : footer()}
${SEARCH_MODAL()}
<script src="${assetUrl('js/motion.js')}" defer></script>
${config.turnstileSiteKey && !meta.app ? `<script src="${assetUrl('js/turnstile.js')}" defer></script>\n` : ''}${meta.notFound ? `<script src="${assetUrl('js/notfound.js')}" defer></script>\n<script src="${assetUrl('js/notfound-posts.js')}" defer></script>\n` : ''}<script src="${assetUrl('js/site.js')}" defer></script>${statsOn && !meta.manage && !meta.newsletterPage ? `\n<script src="${assetUrl('js/stats.js')}" defer data-api="${e(api)}"${meta.notFound || meta.stats404 ? ' data-404="1"' : ''}${config.stats.consent === 'accept' ? ' data-consent="accept"' : ''}></script>` : ''}${meta.heroVideo ? `\n<script src="${assetUrl('js/hero-video.js')}" defer></script>` : ''}${meta.listen ? `\n<script src="${assetUrl('js/listen.js')}" defer></script>` : ''}${meta.listen && copyGuard.mode !== 'off' ? `\n<script src="${assetUrl('js/copy-note.js')}" defer data-copy-mode="${copyGuard.mode}" data-copy-min="${copyGuard.minChars}"></script>` : ''}${!meta.app && body.includes('class="table-wrapper"') ? `\n<script src="${assetUrl('js/tables.js')}" defer></script>` : ''}${!meta.app && (body.includes('class="pagination"') || body.includes('hero-listing')) ? `\n<script src="${assetUrl('js/pager.js')}" defer></script>` : ''}${api && !meta.app ? `\n<script src="${assetUrl('js/engage.js')}" defer></script>` : ''}${api && meta.listen ? `\n<script src="${assetUrl('js/reads.js')}" defer></script>` : ''}${api && meta.contact ? `\n<script src="${assetUrl('js/contact.js')}" defer></script>` : ''}${api && meta.manage ? `\n<script src="${assetUrl('js/manage.js')}" defer></script>` : ''}${newsletter ? `\n<script src="${assetUrl('js/subscribe.js')}" defer></script>` : ''}${(meta.moduleScripts || []).map((f) => `\n<script type="module" src="${assetUrl(f)}"></script>`).join('')}${newsletter && meta.newsletterPage ? `\n<script src="${assetUrl('js/newsletter.js')}" defer></script>` : ''}${cfToken && !meta.manage && !meta.newsletterPage ?`\n<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${cfToken}"}'></script>` : ''}${adPlan && adPlan.active ? `\n<script src="${assetUrl('js/ads.js')}" defer data-consent-key="mayobebros-cookie-consent" data-consent-event="mb:consent" data-content-event="mb:content"${adPlan.autoAttrs()}></script>` : ''}${adPlan && adPlan.videoActive ? `\n<script src="${assetUrl('js/ads-video.js')}" defer data-consent-key="mayobebros-cookie-consent" data-videos=".video-figure video" data-visit-key="mayobebros-ad-video-visit" data-last-key="mayobebros-ad-video-last"${adPlan.videoAttrs()}></script>` : ''}
</body>
</html>
`;
  }

  /* --------------------------------------------------------------- hero */
  // Topic photographs come in several widths (see scripts/tools/make-topic-heroes.mjs); the browser picks the one that suits the screen.
  // the home picture comes in three widths so a phone does not download the 1920 px file
  const HOME_HERO = '/assets/img/hero.webp';
  const homeSet = (src) => (src === HOME_HERO || src === u(HOME_HERO) ? [[640, '/assets/img/hero-640.webp'], [1080, '/assets/img/hero-1080.webp'], [1920, HOME_HERO]].map(([w, f]) => `${u(f)} ${w}w`).join(', ') : '');
  const topicSet = (src) => {
    if (homeSet(src)) return homeSet(src);
    const m = /\/assets\/img\/topics\/([a-z0-9-]+)-(\d+)\.webp$/.exec(src || '');
    const widths = m && heroSets[m[1]];
    return widths ? widths.map((w) => `${u(`/assets/img/topics/${m[1]}-${w}.webp`)} ${w}w`).join(', ') : '';
  };
  const smallTopic = (src) => (/\/assets\/img\/topics\/[a-z0-9-]+-\d+\.webp$/.test(src || '') ? src.replace(/-\d+\.webp$/, '-1280.webp') : src);

  // "Popular posts": the order comes from scripts/lib/popular.mjs (most-read order saved by `node scripts/popular-sync.mjs`, else editor's picks first).
  const { mostRead } = popularOrder(posts, popularRanked);
  const popularList = () => popularOrder(posts, popularRanked).list;

  // `video` (home page only): the base address of the converted clip (see scripts/tools/make-hero-video.mjs). The picture stays under it as the
  // first frame (it IS frame 1 of the loop), so the page paints at once, and is all that is shown without script, with Save-Data, on a very slow
  // network or with reduced motion. js/hero-video.js picks one size and format, starts it, and shows the pause button (WCAG 2.2.2).
  function hero({ image, title, sub = '', extra = '', kind = 'page', h1 = true, kicker = '', alt = '', titleAttrs = '', video = '' }) {
    const tag = h1 ? 'h1' : 'h2';
    const clip = video
      ? `\n  <video class="hero-video" data-no-plyr muted loop playsinline preload="none" tabindex="-1" aria-hidden="true" disablepictureinpicture disableremoteplayback data-hero-video="${e(u('/' + video))}"></video>`
      : '';
    const toggle = video
      ? `\n  <button class="hero-video-toggle" type="button" hidden aria-pressed="false" aria-label="Pause the background video" data-hero-video-toggle>${icon('pause', 20, 'i-pause')}${icon('play', 20, 'i-play')}</button>`
      : '';
    return `<section class="hero hero-${kind}${/\/img\/heroes\//.test(image) ? ' hero-art' : ''}${video ? ' hero-has-video' : ''}">
  <img class="hero-img" src="${image}"${topicSet(image) ? ` srcset="${topicSet(image)}" sizes="100vw"` : ''} alt="${e(alt)}" fetchpriority="high" decoding="async">${clip}
  <div class="hero-scrim" aria-hidden="true"></div>
  <div class="hero-inner wrap">
    ${kicker ? `<p class="hero-kicker">${kicker}</p>` : ''}
    <${tag} class="hero-title"${titleAttrs}>${title}</${tag}>
    ${sub ? `<p class="hero-sub">${e(sub)}</p>` : ''}
    ${extra}
  </div>${toggle}
</section>`;
  }

  const breadcrumbs = (items) =>
    `<nav class="breadcrumbs" aria-label="Breadcrumb"><ol>${items
      .map((it, i) => (i === items.length - 1 ? `<li aria-current="page">${e(it[0])}</li>` : `<li><a href="${it[1]}">${e(it[0])}</a></li>`))
      .join('')}</ol></nav>`;

  /* -------------------------------------------------------------- cards */
  const stats = (p) =>
    api
      ? `<div class="card-stats" data-stats="${p.slug}" hidden><span class="stat" title="Comments">${icon('message', 15)}<b data-s="c">0</b></span><span class="stat" title="Reactions">${icon('smile', 15)}<b data-s="r">0</b></span></div>`
      : '';

  function card(p, i = 0, size = 'normal', h = 'h3') {
    const href = u(p.path);
    const img = fallbackImage(p);
    if (size === 'horizontal') {
      return `<article class="card card-h">
  <div class="card-thumb"><img src="${img}" alt="" width="${p.imageW || 1400}" height="${p.imageH || 800}" loading="lazy" decoding="async"></div>
  <div class="card-body">
    <span class="card-cat">${e(p.category.name)}</span>
    <${h} class="card-title"><a class="card-link" href="${href}">${e(p.title)}</a></${h}>
    <div class="card-meta">${timeTag(p.date)}${stats(p)}</div>
  </div>
</article>`;
    }
    const small = size === 'small';
    return `<article class="card${small ? ' card-sm' : ''}">
  <div class="card-media"><img class="lazyfade" src="${img}" alt="" width="${p.imageW || 1400}" height="${p.imageH || 800}" loading="lazy" decoding="async"><span class="badge">${e(p.category.name)}</span></div>
  <div class="card-body">
    <${h} class="card-title"><a class="card-link" href="${href}">${e(p.title)}</a></${h}>
    ${small ? '' : `<p class="card-excerpt">${e(p.excerpt)}</p>`}
    <div class="card-meta">${timeTag(p.date)}<span class="meta-item">${icon('clock', 15)} ${readTime(p)}</span>${stats(p)}</div>
  </div>
</article>`;
  }

  const grid = (items, size = 'normal', cls = '', h = 'h3') =>
    `<div class="grid${size === 'small' ? ' grid-small' : ''}${size === 'horizontal' ? ' grid-h' : ''}${cls ? ' ' + cls : ''}" data-reveal-stagger>${items.map((p, i) => card(p, i, size, h)).join('')}</div>`;

  function catTile(c, i) {
    return `<a class="cat-tile" href="${u(`/category/${c.slug}/`)}">
  <img class="lazyfade" src="${smallTopic(resolveImage(c.image)) || resolveImage(config.heroImage)}" alt="" width="1280" height="853" loading="lazy" decoding="async">
  <div class="cat-tile-body">
    <h3>${e(c.name)}</h3>
    <p>${e(c.description)}</p>${c.empty ? '<span class="tile-soon">First article coming soon</span>' : ''}
    <span class="cat-tile-cta">Explore ${icon('arrowRight', 14)}</span>
  </div>
</a>`;
  }

  const sectionHead = (title, linkText, linkHref, kicker = '') =>
    `<div class="section-head">
  <div>${kicker}<h2>${e(title)}</h2></div>
  ${linkHref ? `<a class="more-link" href="${linkHref}">${e(linkText)} ${icon('arrowRight', 16)}</a>` : ''}
</div>`;

  const perPage = Number(config.postsPerPage) || 15;
  // Page numbers to show around the current page. `reach` = how many neighbours on each side. A gap of exactly one page is
  // filled with that page instead of "..." (an ellipsis that hides one number looks silly).
  const pageItems = (cur, total, reach) => {
    const show = new Set([1, total]);
    for (let n = cur - reach; n <= cur + reach; n++) if (n >= 1 && n <= total) show.add(n);
    const arr = [...show].sort((x, y) => x - y);
    const out = [];
    arr.forEach((n, i) => {
      if (i) {
        const gap = n - arr[i - 1];
        if (gap === 2) out.push(arr[i - 1] + 1);
        else if (gap > 2) out.push('…');
      }
      out.push(n);
    });
    return out;
  };
  // info = { count: total articles, perPage }
  const pagination = (current, total, hrefFor, info = null) => {
    if (total <= 1) return '';
    const list = (reach, cls) =>
      `<ul class="page-list ${cls}">${pageItems(current, total, reach)
        .map((n) => (n === '…' ? '<li class="page-gap" aria-hidden="true">…</li>' : `<li><a class="page-num${n === current ? ' is-current' : ''}" href="${hrefFor(n)}" aria-label="Page ${n}"${n === current ? ' aria-current="page"' : ''}>${n}</a></li>`))
        .join('')}</ul>`;
    const prev = current > 1
      ? `<a class="page-btn page-prev" href="${hrefFor(current - 1)}" rel="prev">${icon('arrowLeft', 18)}<span>Newer</span></a>`
      : `<span class="page-btn page-prev is-disabled" aria-disabled="true">${icon('arrowLeft', 18)}<span>Newer</span></span>`;
    const next = current < total
      ? `<a class="page-btn page-next" href="${hrefFor(current + 1)}" rel="next"><span>Older</span>${icon('arrowRight', 18)}</a>`
      : `<span class="page-btn page-next is-disabled" aria-disabled="true"><span>Older</span>${icon('arrowRight', 18)}</span>`;
    let note = `Page ${current} of ${total}`;
    if (info && info.count) {
      const from = (current - 1) * info.perPage + 1;
      const to = Math.min(current * info.perPage, info.count);
      note += ` · Articles ${from} to ${to} of ${info.count}`;
    }
    return `<nav class="pagination" aria-label="Pagination">
  <div class="pagination-bar">
    ${prev}
    ${list(2, 'page-list-full')}
    ${list(1, 'page-list-compact')}
    ${next}
  </div>
  <p class="pagination-note" role="status" aria-live="polite">${note}</p>
</nav>`;
  };

  // names a search engine may use for the site, and the profiles that are really ours (only filled-in links are sent)
  const altNames = [config.name.replace(/\s+/g, ''), new URL(config.siteUrl).host].filter((n) => n && n !== config.name);
  const sameAs = Object.values(config.social || {}).filter((v) => /^https:\/\//.test(v || ''));
  const orgJson = () => ({ '@type': 'Organization', '@id': abs('/') + '#organization', name: config.name, alternateName: altNames, url: abs('/'), logo: { '@type': 'ImageObject', url: absImage(config.orgLogo || config.logo), width: 512, height: 512 }, ...(sameAs.length ? { sameAs } : {}) });

  /* --------------------------------------------------------------- home */
  /* ------------------------------------------- "Discover more" section on the home page
     Everything here is computed from real content: reading paths you choose in site.config.json (homePaths), topics that have
     articles, the shortest articles, the commonest tags and the newest article. Nothing is invented or counted from visitors. */
  function discover() {
    const bySlug = new Map(posts.map((x) => [x.slug, x]));
    const paths = (config.homePaths || [])
      .map((hp) => ({ ...hp, list: (hp.posts || []).map((sl) => bySlug.get(sl)).filter(Boolean), cat: categories.find((c) => c.slug === hp.category) }))
      .filter((hp) => hp.list.length >= 2)
      .slice(0, 3);
    // topics that really have articles: labels, and categories that have no labels
    const topics = [];
    for (const c of categories) {
      const inCat = posts.filter((x) => x.category.slug === c.slug);
      if (!inCat.length) continue;
      const labelled = c.labels.map((l) => ({ l, n: inCat.filter((x) => x.label?.slug === l.slug).length })).filter((x) => x.n);
      if (labelled.length) labelled.forEach(({ l, n }) => topics.push({ name: l.name, parent: c.name, n, href: u(`/category/${c.slug}/${l.slug}/`), image: l.image || c.image }));
      else topics.push({ name: c.name, parent: 'Category', n: inCat.length, href: u(`/category/${c.slug}/`), image: c.image });
    }
    const quick = posts.filter((x) => !x.app).sort((a, b) => a.readingMinutes - b.readingMinutes || b.date - a.date).slice(0, 3);
    const tagCount = new Map();
    posts.forEach((x) => x.tags.forEach((t) => tagCount.set(t, (tagCount.get(t) || 0) + 1)));
    const tags = [...tagCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 7).map((x) => x[0]);
    const newest = posts.find((x) => !x.app) || posts[0];
    if (!paths.length && topics.length < 3) return '';
    const thumb = (src) => smallTopic(resolveImage(src)) || resolveImage(config.heroImage);

    const pathTile = (hp, i) => `<article class="dsc-path" style="--tone:${['#2f6bff', '#2dd4bf', '#f5b042'][i % 3]}">
      <img class="dsc-path-img lazyfade" src="${thumb(hp.cat?.image)}" alt="" width="1280" height="853" loading="lazy" decoding="async">
      <div class="dsc-path-body">
        <p class="dsc-path-kicker"><span class="dsc-num" aria-hidden="true">${i + 1}</span> ${e(hp.kicker || 'Reading path')}</p>
        <h3>${e(hp.title)}</h3>
        ${hp.sub ? `<p class="dsc-path-sub">${e(hp.sub)}</p>` : ''}
        <ol class="dsc-steps">${hp.list.map((x) => `<li><a href="${u(x.path)}"><span class="dsc-step-title">${e(x.title)}</span><span class="dsc-step-meta">${readTime(x)}</span></a></li>`).join('')}</ol>
      </div>
    </article>`;
    const topicCard = (t) => `<li class="dsc-topic"><a href="${t.href}">
        <img class="lazyfade" src="${thumb(t.image)}" alt="" width="1280" height="853" loading="lazy" decoding="async">
        <span class="dsc-topic-shade" aria-hidden="true"></span>
        <span class="dsc-topic-body"><span class="dsc-topic-parent">${e(t.parent)}</span><strong>${e(t.name)}</strong><span class="dsc-topic-n">${t.n} ${t.n === 1 ? 'article' : 'articles'} ${icon('arrowRight', 14)}</span></span>
      </a></li>`;

    return `<section class="section dsc" aria-labelledby="dsc-h" data-reveal>
  <div class="dsc-bg" aria-hidden="true"></div>
  <div class="wrap dsc-wrap">
    <div class="dsc-head">
      <span class="dsc-kicker">${icon('star', 15)} Discover more</span>
      <h2 id="dsc-h">More from ${e(config.name)}, your way</h2>
      <p>Follow a short reading path, jump into a topic, or find something quick to read or listen to.</p>
    </div>
    ${paths.length ? `<div class="dsc-paths" data-reveal-stagger>${paths.map(pathTile).join('')}</div>` : ''}
    ${topics.length >= 3 ? `<div class="dsc-rail-block">
      <div class="dsc-rail-head"><h3>Jump into a topic</h3>
        <div class="dsc-rail-btns" hidden><button type="button" class="dsc-rail-btn" data-rail="-1" aria-label="Scroll topics back">${icon('arrowLeft', 18)}</button><button type="button" class="dsc-rail-btn" data-rail="1" aria-label="Scroll topics forward">${icon('arrowRight', 18)}</button></div>
      </div>
      <ul class="dsc-rail" data-rail-list role="list" aria-label="Topics with articles" tabindex="0">${topics.map(topicCard).join('')}</ul>
    </div>` : ''}
    <div class="dsc-tools" data-reveal-stagger>
      <div class="dsc-tool">
        <h3>${icon('clock', 18)} Short on time?</h3>
        <ul class="dsc-quick">${quick.map((x) => `<li><a href="${u(x.path)}"><span>${e(x.title)}</span><em>${readTime(x, true)}</em></a></li>`).join('')}</ul>
      </div>
      <div class="dsc-tool dsc-listen">
        <h3>${icon('headphones', 18)} Prefer to listen?</h3>
        <p>Every article has a <strong>Listen</strong> button. It reads the article aloud, highlights each sentence and scrolls with you, so your eyes can rest.</p>
        ${newest ? `<a class="dsc-btn" href="${u(newest.path)}">${icon('play', 16)} Try it on our newest article</a>` : ''}
      </div>
      <div class="dsc-tool">
        <h3>${icon('search', 18)} Looking for something?</h3>
        <form class="dsc-search" action="${u('/search/')}" method="get" role="search">
          <label class="sr-only" for="dsc-q">Search ${e(config.name)}</label>
          <input id="dsc-q" name="q" type="search" placeholder="Try: student loan" autocomplete="off">
          <button type="submit" aria-label="Search">${icon('search', 18)}</button>
        </form>
        ${tags.length ? `<p class="dsc-try">Common topics in our articles:</p><div class="dsc-tags">${tags.map((t) => `<a href="${tagHref(t)}">${e(t)}</a>`).join('')}</div>` : ''}
        <a class="dsc-rss" href="${u('/rss/')}">${icon('rss', 16)} Follow with RSS</a>
      </div>
    </div>
  </div>
</section>`;
  }

  /* ----------------------------------------------------------- tag topic pages */
  // A tag page shows the cover of one of ITS OWN ordinary articles, never a random one (audit 2026-11-29: 99 tag pages showed unrelated covers, 45 of them past-papers
  // covers). Each cover goes to one tag only: tags with the fewest articles choose first, the biggest tags take what is left. A tag with no ordinary article of its
  // own (only results or past papers) shows the picture of its main category.
  const tagHeroMap = (() => {
    const used = new Set(), map = new Map();
    const order = [...tagTopics].sort((a, b) => a.list.length - b.list.length || a.slug.localeCompare(b.slug));
    for (const t of order) {
      const mine = t.list.filter((p) => !p.app && p.image).sort((a, b) => b.date - a.date);
      const pick = mine.find((p) => !used.has(p.image));
      if (pick) { used.add(pick.image); map.set(t.slug, resolveImage(pick.image)); continue; }
      const counts = new Map();
      for (const p of t.list) counts.set(p.category.slug, (counts.get(p.category.slug) || 0) + 1);
      const top = [...counts].sort((a, b) => b[1] - a[1])[0];
      const cat = top && categories.find((c) => c.slug === top[0]);
      if (cat && cat.image) map.set(t.slug, resolveImage(cat.image));
    }
    return map;
  })();
  function tagPage(t, list, pageNo, pageCount, total) {
    const root = `/tag/${t.slug}/`;
    const hrefFor = (n) => u(n === 1 ? root : `${root}page/${n}/`);
    const title = `${t.name}`;
    const desc = `Articles about ${t.name} on ${config.name}: ${t.list.slice(0, 2).map((x) => x.title).join('; ')}.`;
    const related = tagTopics.filter((x) => x.slug !== t.slug && x.list.some((p) => t.list.includes(p))).slice(0, 8);
    const chips = related.length ? `<div class="chips hero-chips" role="list">${related.map((r) => `<a role="listitem" class="chip" href="${u(`/tag/${r.slug}/`)}">${e(r.name)}</a>`).join('')}</div>` : '';
    return listingShell(
      { title: pageNo > 1 ? `${title}, page ${pageNo}` : `${title}: articles and guides`, description: describe(desc, `Plain-English guides for readers in Tanzania.`, pageNo), noindex: total < 3, path: pageNo === 1 ? root : `${root}page/${pageNo}/`, adKind: 'category', jsonLd: [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, description: desc, url: abs(root) }] },
      {},
      { image: (config.pageHeroes && config.pageHeroes[`tag/${t.slug}`] && heroFor(`tag/${t.slug}`)) || tagHeroMap.get(t.slug) || heroFor(`tag/${t.slug}`), kind: 'listing', title: e(t.name), sub: `${total} articles tagged "${t.name}".`, extra: chips ? `<div class="hero-foot">${chips}</div>` : '' },
      `${grid(list, 'normal', '', 'h2')}${pagination(pageNo, pageCount, hrefFor, { count: total, perPage })}`,
    );
  }

  // Home page: the commonest tags as topics, each with its articles
  function tagTopicsSection() {
    const top = tagTopics.slice(0, 6);
    if (top.length < 3) return '';
    return `<section class="section" aria-labelledby="tt-h" data-reveal>
  <div class="wrap">
    <div class="center-head"><h2 id="tt-h">Topics from our tags</h2><p>The subjects our articles come back to. Choose one to see everything we have on it.</p></div>
    <div class="tt-grid" data-reveal-stagger>${top.map((t, i) => `<article class="tt-card" style="--tone:${['#2f6bff', '#2dd4bf', '#f5b042', '#a78bfa', '#4ade80', '#f472b6'][i % 6]}">
      <header><span class="tt-ico">${icon('tag', 18)}</span><h3><a href="${u(`/tag/${t.slug}/`)}">${e(t.name)}</a></h3><span class="tt-n">${t.list.length}</span></header>
      <ul>${t.list.slice(0, 3).map((x) => `<li><a href="${u(x.path)}">${e(x.title)}</a></li>`).join('')}</ul>
      <a class="tt-more" href="${u(`/tag/${t.slug}/`)}">All ${t.list.length} articles ${icon('arrowRight', 15)}</a>
    </article>`).join('')}</div>
    ${tagTopics.length > top.length ? `<p class="tt-all"><a class="btn btn-outline" href="${u('/tag/')}">Browse all ${tagTopics.length} topics ${icon('arrowRight', 16)}</a></p>` : ''}
  </div>
</section>`;
  }

  function home() {
    const recent = posts.slice(0, config.homeRecentCount);
    const picks = posts.filter((p) => p.featured).slice(0, 4);
    const used = new Set([...recent, ...picks].map((p) => p.slug));
    const more = posts.filter((p) => !used.has(p.slug)).slice(0, 3);
    const spotlights = [];
    for (const c of categories.slice(0, 6)) {
      const withPosts = c.labels.map((l) => ({ l, list: posts.filter((p) => p.category.slug === c.slug && p.label?.slug === l.slug) })).filter((x) => x.list.length);
      if (!withPosts.length) continue;
      withPosts.sort((a, b) => b.list.length - a.list.length);
      spotlights.push({ category: c, label: withPosts[0].l, posts: withPosts[0].list.slice(0, 3) });
    }
    const [first, last] = nameParts();
    const heroImg = resolveImage(config.heroImage);
    const hero0 = hero({
      kind: 'home',
      image: heroImg,
      video: config.heroVideo?.src || '',
      kicker: `<span class="pulse"></span>${e(config.heroBadge)}`,
      title: `${e(first)}${last ? ` <span>${e(last)}</span>` : ''}`,
      sub: config.slogan,
      extra: `<div class="hero-cta">
        <a class="btn btn-primary btn-lg" href="${u('/post/')}">${icon('list', 18)} Read the latest</a>
        <a class="btn btn-glass btn-lg" href="${u('/popular/')}">${icon('trendingUp', 18)} Popular posts</a>
      </div>`,
    });
    // the home page's ads: one under the hero, then after the categories, after the label sections and after "More to read", as many as the
    // amount allows (never two without a section between them)
    const ad = adsFor('home');
    const adTop = adLine(ad.slot('homeTop')), adMid1 = adLine(ad.slot('homeMid', 0)), adMid2 = spotlights.length ? adLine(ad.slot('homeMid', 1)) : '', adMid3 = more.length ? adLine(ad.slot('homeMid', 2)) : '';
    const body = `${hero0}${adTop}
<section class="section" id="latest" data-reveal>
  <div class="wrap">
    ${sectionHead('Latest posts', 'View all', u('/post/'))}
    ${recent.length ? grid(recent) : '<p class="empty">No posts published yet.</p>'}
    ${posts.length > recent.length ? `<div class="more-posts">
      <button class="btn btn-outline btn-lg" type="button" data-more-posts data-step="6" hidden>${icon('arrowRight', 18)} <span>Show ${Math.min(6, Math.min(perPage, posts.length) - recent.length)} more posts</span></button>
      <a class="btn btn-outline btn-lg more-posts-link" href="${u('/post/')}">View all ${posts.length} posts ${icon('arrowRight', 18)}</a>
    </div>` : ''}
  </div>
</section>
${picks.length ? `<section class="section section-alt" data-reveal>
  <div class="wrap">
    ${sectionHead("Editor's picks", 'All articles', u('/post/'), `<span class="kicker">${icon('star', 16)} Hand-picked</span>`)}
    ${grid(picks, 'small')}
  </div>
</section>` : ''}
<section class="section" data-reveal>
  <div class="wrap">
    <div class="center-head"><h2>Explore our categories</h2><p>Pick a topic and keep reading.</p></div>
    <div class="grid grid-tiles" data-reveal-stagger>${categories.map(catTile).join('')}</div>
  </div>
</section>${adMid1}
${spotlights.map((s, i) => {
  const h = LABEL_HEADINGS(s.label.name, s.category.name)[i % 4];
  return `<section class="section${i % 2 === 0 ? ' section-alt' : ''}" data-reveal>
  <div class="wrap">
    <div class="section-head section-head-end">
      <div>
        <div class="kicker-row"><span class="kicker">${icon('tag', 14)} ${e(s.label.name)}</span><span class="slash">/</span><span class="kicker-cat">${e(s.category.name)}</span></div>
        <h2>${e(h.heading)}</h2>
        <p class="section-sub">${e(h.sub)}</p>
      </div>
      <a class="more-link" href="${u(`/category/${s.category.slug}/${s.label.slug}/`)}">See all in ${e(s.label.name)} ${icon('arrowRight', 16)}</a>
    </div>
    ${grid(s.posts)}
  </div>
</section>`;
}).join('\n')}${adMid2}
${more.length ? `<section class="section" data-reveal>
  <div class="wrap">
    ${sectionHead('More to read', 'All posts', u('/post/'), `<span class="kicker kicker-green">${icon('zap', 16)} Keep going</span>`)}
    ${grid(more, 'horizontal')}
  </div>
</section>` : ''}${adMid3}
${tagTopicsSection()}
${discover()}`;
    return layout(
      {
        title: config.title,
        description: config.description,
        path: '/',
        preload: heroImg,
        adKind: 'home',
        ads: ad,
        heroVideo: Boolean(config.heroVideo?.src),
        jsonLd: [{ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebSite', '@id': abs('/') + '#website', name: config.name, alternateName: altNames, url: abs('/'), description: config.description, publisher: { '@id': abs('/') + '#organization' }, inLanguage: config.language }, orgJson()] }],
        bodyClass: 'page-home',
      },
      { type: 'home' },
      body,
    );
  }

  /* -------------------------------------------------- listings & indexes */
  // lead: what stands right under the hero (a search bar, the sub-menu). The two listing ads stand outside the grid of cards, which
  // js/pager.js swaps in place: "listTop" above the cards, "listEnd" between the cards and the page numbers (or at the end of a list
  // that has one page). Only the real lists (adKind 'category') carry them, not the authors page.
  function listingShell(meta, cur, heroOpts, inner, lead = '') {
    const ad = adsFor(meta.adKind === 'category' ? 'listing' : '', { auto: !meta.adsQuiet });
    const top = ad.slot('listTop'), end = ad.slot('listEnd');
    const at = end ? inner.lastIndexOf('<nav class="pagination"') : -1;
    const list = end ? (at < 0 ? `${inner}${end}` : `${inner.slice(0, at)}${end}${inner.slice(at)}`) : inner;
    return layout({ ...meta, preload: heroOpts.image, ads: ad }, cur, `${hero(heroOpts)}<section class="section"><div class="wrap">${lead}${top}${list}</div></section>`);
  }

  /* The sub-menu under the hero of a label that has sections (Results: All | CSEE | ACSEE | PSLE | Guides). Every item is a real
     page with its own address, so it works without JavaScript; js/pager.js swaps the content in place when it can. Centred.
     On phones the long names turn into the short ones (CSEE, ACSEE...) so five items fit in two rows with nothing hidden. */
  function subnav(c, label, section) {
    const secs = label.sections || [];
    if (!secs.length) return '';
    // The exam's own letters (CSEE, ACSEE, PSLE...) are the part a reader looks for: they get their own strong style (.sn-key) and the words
    // around them ("NECTA", "Results") a quiet one (.sn-aux). The spaces stay real text, so a screen reader still says "NECTA CSEE Results".
    const keyed = (full, short) => {
      const i = full.indexOf(short);
      if (i < 0) return e(full);
      const pre = full.slice(0, i).trim(), post = full.slice(i + short.length).trim();
      return `${pre ? `<span class="sn-aux">${e(pre)}</span> ` : ''}<span class="sn-key">${e(short)}</span>${post ? ` <span class="sn-aux">${e(post)}</span>` : ''}`;
    };
    const item = (href, full, short, on) =>
      `<li><a class="subnav-link${on ? ' is-active' : ''}" href="${href}"${on ? ' aria-current="page"' : ''}>${short && short !== full ? `<span class="sn-full">${keyed(full, short)}</span><span class="sn-short"><span class="sn-key">${e(short)}</span></span>` : `<span>${e(full)}</span>`}</a></li>`;
    return `<nav class="subnav" aria-label="${e(label.name)} sections"><ul class="subnav-list">${item(u(`/category/${c.slug}/${label.slug}/`), 'All', '', !section)}${secs
      .map((s) => item(u(`/category/${c.slug}/${label.slug}/${s.slug}/`), s.name, s.short, section?.slug === s.slug))
      .join('')}</ul></nav>`;
  }

  /* The "check your results" card of a section (content/portals.json): the official results page, steps, what to have ready and the
     clarifications. Plain, checked content: no result is shown here (we cannot see anyone's result), and every link is the exam board's own. */
  function portalCard(label, section, portal) {
    const id = `portal-${section.slug}`;
    const ext = (url, text, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${e(url)}" target="_blank" rel="noopener noreferrer">${text}<span class="sr-only"> (opens in a new tab)</span></a>`;
    const checked = fmtDate(new Date(`${portal.checked}T00:00:00Z`), true);
    const guides = (portal.guides || []).map((slug) => posts.find((x) => x.slug === slug)).filter(Boolean);
    const faq = (portal.faq || [])
      .map((q) => `<details class="portal-q"><summary><span>${e(q.q)}</span>${icon('chevronDown', 18, 'portal-q-caret')}</summary><div class="portal-a"><p>${e(q.a)}</p>${q.source && /^https:\/\//.test(q.source.url || '') ? `<p class="portal-src">Source: ${ext(q.source.url, e(q.source.label || 'official page'))}</p>` : ''}</div></details>`)
      .join('');
    const next = (portal.next || []).map((n) => `<li>${ext(n.url, `${e(n.label)} ${icon('external', 14)}`)}${n.note ? `<span>${e(n.note)}</span>` : ''}</li>`).join('');
    return `<section class="portal" aria-labelledby="${id}-h" data-portal="${e(section.slug)}">
  <div class="portal-head">
    <p class="portal-kicker">${icon('landmark', 16)} Official results portal</p>
    <h2 class="portal-title" id="${id}-h">${e(portal.title)}</h2>
    <p class="portal-intro">${e(portal.intro)}</p>
    <div class="portal-actions">${ext(portal.button.url, `${e(portal.button.label)} ${icon('external', 18)}`, 'btn btn-primary btn-lg portal-btn')}</div>
    <p class="portal-note">${icon('shield', 16)} <span>${e(config.name)} is not the exam board and cannot see anyone's result. Links last checked on ${checked}.</span></p>
  </div>
  <div class="portal-cols">
    <div class="portal-col">
      <h3>How to check</h3>
      <ol class="portal-steps">${portal.steps.map((t) => `<li>${e(t)}</li>`).join('')}</ol>
    </div>
    <div class="portal-col">
      ${portal.before && portal.before.length ? `<h3>Before you start</h3><ul class="portal-list">${portal.before.map((t) => `<li>${icon('check', 16)}<span>${e(t)}</span></li>`).join('')}</ul>` : ''}
      ${portal.warning ? `<p class="portal-warn">${icon('alert', 18)} <span>${e(portal.warning)}</span></p>` : ''}
    </div>
  </div>
  ${faq ? `<div class="portal-faq"><h3>Questions and clarifications</h3><div class="portal-qs">${faq}</div></div>` : ''}
  <div class="portal-foot">
    ${next ? `<div class="portal-next"><h3>What comes next</h3><ul>${next}</ul></div>` : ''}
    <div class="portal-help">
      <h3>Still unsure?</h3>
      <p>Send us your question and we will answer it in plain words. Never send your candidate number or any password in a comment or message.</p>
      <p class="portal-help-links"><a class="btn btn-outline btn-sm" href="${u('/contact/')}">Ask us a question</a>${guides.map((g) => `<a class="portal-guide" href="${u(g.path)}">${icon('arrowRight', 14)} ${e(g.title)}</a>`).join('')}</p>
    </div>
  </div>
</section>`;
  }

  function category(c, label, pageNo, pageCount, list, total, section = null) {
    const root = section ? `/category/${c.slug}/${label.slug}/${section.slug}/` : label ? `/category/${c.slug}/${label.slug}/` : `/category/${c.slug}/`;
    const hrefFor = (n) => u(n === 1 ? root : `${root}page/${n}/`);
    const chips = c.labels.length
      ? `<div class="chips hero-chips" role="list"><a role="listitem" class="chip${label ? '' : ' is-active'}" href="${u(`/category/${c.slug}/`)}">All</a>${c.labels.map((l) => `<a role="listitem" class="chip${label?.slug === l.slug ? ' is-active' : ''}" href="${u(`/category/${c.slug}/${l.slug}/`)}">${e(l.short || l.name)}</a>`).join('')}</div>`
      : '';
    const title = section ? section.name : label ? `${label.name} in ${c.name}` : c.name;
    const desc = (section ? section.description : label ? label.description : c.description) || c.description || `Browse ${title} articles on ${config.name}.`;
    const img = heroFor(section ? `${c.slug}/${label.slug}/${section.slug}` : label ? `${c.slug}/${label.slug}` : c.slug, (section && section.image) || (label && label.image) || c.image);
    // a section that has its own portal always has something to show; the others say so when they have no article yet
    const countLine = `<p class="hero-count">${total ? `${total} ${total === 1 ? 'article' : 'articles'}` : section && section.portal ? 'Results portal' : 'No articles yet'}</p>`;
    const papersOn = !!(label && label.search === 'papers' && papersSearch);
    const src = papersOn ? pdfSource() : null;
    const search = papersOn
      ? papersSearchHtml({ u, e, indexUrl: u('/data/papers-index.json'), pdfBase: src.base, trust: src.origin ? [src.origin] : [], postPath: u(`/post/${c.slug}/${label.slug}/necta-{exam}-past-papers-{year}/`), levels: PAPER_ORDER.map((id) => ({ id, name: PAPER_EXAMS[id].abbr, group: PAPER_EXAMS[id].group || '' })), groups: PAPER_GROUPS })
      : '';
    const menu = (label ? subnav(c, label, section) : '');
    const lead = `${search}${menu}`; // the search bar (when the label has one) comes first, right under the hero, then the sub-menu
    // thin pages stay out of search engines: fewer than 3 articles, unless the page carries its own results portal
    const noindex = section ? !section.portal && total < 3 : !total || (!!label && total < 3);
    let inner;
    if (section && section.portal) {
      const head = list.length ? sectionHead(`Articles on ${section.short || section.name}`, '', '') : '';
      inner = `${portalCard(label, section, section.portal)}${head}${list.length ? `${grid(list, 'normal', '', 'h3')}${pagination(pageNo, pageCount, hrefFor, { count: total, perPage })}` : `<p class="portal-none">No ${e(section.short || section.name)} articles yet. Our <a href="${u(`/category/${c.slug}/${label.slug}/guides/`)}">Results guides</a> explain results for every exam.</p>`}`;
    } else if (list.length) {
      inner = `${grid(list, 'normal', '', 'h2')}${pagination(pageNo, pageCount, hrefFor, { count: total, perPage })}`;
    } else {
      inner = `<div class="empty-cat"><h2>No articles in ${e(title)} yet</h2><p>We only publish a topic when an article has been researched and checked. Until the first one is ready, here are our latest articles.</p></div>${sectionHead('Latest articles', 'All posts', u('/post/'))}${grid(posts.slice(0, 6))}`;
    }
    return listingShell(
      { ...(papersOn ? { adsQuiet: true, extraCss: ['css/papers-search.css'], moduleScripts: ['js/papers-search.js'], pdfjs: true, connect: src.origin ? [src.origin] : [] } : {}), title: pageNo > 1 ? `${title}, page ${pageNo}` : title, description: describe(desc, `Browse ${title} articles on ${config.name}: plain-English guides for readers in Tanzania.`, pageNo), noindex, path: pageNo === 1 ? root : `${root}page/${pageNo}/`, adKind: 'category', share: section ? `label-${c.slug}-${label.slug}-${section.slug}` : label ? `label-${c.slug}-${label.slug}` : `category-${c.slug}`, jsonLd: [{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, description: desc, url: abs(root), ...(section ? { isPartOf: { '@type': 'CollectionPage', name: `${label.name} in ${c.name}`, url: abs(`/category/${c.slug}/${label.slug}/`) } } : {}) }] },
      { type: 'category', cat: c.slug },
      { image: img, kind: 'listing', title: e(section ? section.name : label ? label.name : c.name), sub: desc, extra: `<div class="hero-foot">${countLine}${chips}</div>` },
      inner,
      lead,
    );
  }

  function categoriesIndex() {
    return listingShell(
      { title: 'Categories', description: describe(`Browse all content categories on ${config.name}.`, 'Pick a topic to see every article in it, from education and business to technology and news.', 1), path: '/category/', adKind: 'category' },
      { type: 'category' },
      { image: heroFor('categories'), kind: 'listing', title: 'Categories', sub: 'Choose a topic to see every article in it.' },
      `<div class="grid grid-tiles" data-reveal-stagger>${categories.map(catTile).join('')}</div>`,
    );
  }

  // every tag topic on one page (noindex: it is a directory for readers, like the sitemap page); also the no-JavaScript fallback of the sidebar's "More topics"
  function tagsIndex() {
    const byLetter = new Map();
    for (const t of [...tagTopics].sort((a, b) => a.name.localeCompare(b.name))) {
      const k = (t.name[0] || '#').toUpperCase();
      if (!byLetter.has(k)) byLetter.set(k, []);
      byLetter.get(k).push(t);
    }
    return listingShell(
      { title: 'All topics', description: describe(`Every topic on ${config.name}, from A to Z, with the number of articles in each.`, 'Choose a topic to see all the articles we have on it.', 1), path: '/tag/', noindex: true, adKind: 'category' },
      {},
      { image: heroFor('topics'), kind: 'listing', title: 'All topics', sub: `${tagTopics.length} topics from our tags, from A to Z, with the number of articles in each.` },
      `<div class="label-groups">${[...byLetter].map(([k, list]) => `<div class="label-group"><h2>${e(k)}</h2><div class="chips">${list.map((t) => `<a class="chip" href="${u(`/tag/${t.slug}/`)}">${e(t.name)} <span class="chip-count">${t.list.length}</span></a>`).join('')}</div></div>`).join('') || '<p class="empty">No topics yet.</p>'}</div>`,
    );
  }
  // [name, slug, number of articles] for the sidebar's "More topics" button, most covered first
  const tagsJson = () => tagTopics.map((t) => [t.name, t.slug, t.list.length]);

  function labelsIndex() {
    return listingShell(
      { title: 'Topics', description: describe(`Browse every topic on ${config.name}.`, 'Every category and label, with the number of articles in each.', 1), path: '/label/', adKind: 'category' },
      {},
      { image: heroFor('labels'), kind: 'listing', title: 'Topics', sub: 'Every label across every category, with the number of articles in each.' },
      `<div class="label-groups">${categories
        .filter((c) => c.labels.length)
        .map((c) => `<div class="label-group"><h2><a href="${u(`/category/${c.slug}/`)}">${e(c.name)}</a></h2><div class="chips">${c.labels.map((l) => `<a class="chip" href="${u(`/category/${c.slug}/${l.slug}/`)}">${e(l.name)} <span class="chip-count">${posts.filter((p) => p.category.slug === c.slug && p.label?.slug === l.slug).length}</span></a>`).join('')}</div></div>`)
        .join('') || '<p class="empty">No labels yet.</p>'}</div>`,
    );
  }

  // keeps a description 70 to 160 characters, and different on page 2, 3 and so on
  const describe = (d, more, pageNo) => {
    let t = String(d || '').trim();
    if (t.length < 90 && more) t = `${t.replace(/\s*$/, '')} ${more}`;
    if (pageNo > 1) t = `${t.slice(0, 140)} Page ${pageNo}.`;
    return t.length > 160 ? `${t.slice(0, 157).replace(/\s+\S*$/, '')}...` : t;
  };

  function postsDirectory(pageNo, pageCount, list, total = list.length) {
    const hrefFor = (n) => u(n === 1 ? '/post/' : `/post/page/${n}/`);
    return listingShell(
      { title: pageNo > 1 ? `All posts, page ${pageNo}` : 'All posts', description: describe(`Browse every article on ${config.name}, newest first.`, 'Guides on education, jobs, money and technology for readers in Tanzania.', pageNo), path: pageNo === 1 ? '/post/' : `/post/page/${pageNo}/`, adKind: 'category' },
      {},
      { image: heroFor('all-posts'), title: 'All posts', sub: `Every article on ${config.name}, newest first.` },
      `${list.length ? grid(list, 'normal', '', 'h2') : '<p class="empty">No posts published yet.</p>'}${pagination(pageNo, pageCount, hrefFor, { count: total, perPage })}`,
    );
  }

  function popular(pageNo = 1, pageCount = 1, list = null, total = 0) {
    list = list || popularList().slice(0, perPage);
    total = total || list.length;
    const hrefFor = (n) => u(n === 1 ? '/popular/' : `/popular/page/${n}/`);
    return listingShell(
      { title: pageNo > 1 ? `Popular posts, page ${pageNo}` : 'Popular posts', description: describe(mostRead ? `The articles readers open most on ${config.name} come first, then editor's picks and the latest.` : `Our editors' picks and most useful articles on ${config.name}.`, 'Plain-English guides for readers in Tanzania.', pageNo), noindex: !(mostRead || posts.some((x) => x.featured)), path: pageNo === 1 ? '/popular/' : `/popular/page/${pageNo}/`, adKind: 'category' },
      { type: 'popular' },
      { image: heroFor('popular'), title: 'Popular posts', sub: mostRead ? 'The articles our readers open most come first, then editor\'s picks and the latest.' : "Editors' picks first, then the latest stories." },
      `${list.length ? grid(list, 'normal', '', 'h2') : '<p class="empty">No posts published yet.</p>'}${pagination(pageNo, pageCount, hrefFor, { count: total, perPage })}`,
    );
  }

  function searchPage() {
    return layout(
      { title: 'Search', description: `Search articles on ${config.name}.`, path: '/search/', noindex: true, adKind: 'search', preload: heroFor('search') },
      {},
      `${hero({ image: heroFor('search'), title: 'Search', sub: `Find articles on ${config.name}.` })}
<section class="section"><div class="wrap wrap-narrow">
    <form class="search-big" action="${u('/search/')}" method="get" role="search">
      ${icon('search', 22)}
      <input type="search" name="q" id="search-page-input" placeholder="Search articles…" autocomplete="off" aria-label="Search articles">
      <button class="btn btn-primary" type="submit">Search</button>
    </form>
    <p class="search-count" id="search-page-count" role="status" aria-live="polite"></p>
    <div id="search-page-results" class="result-list"></div>
    <noscript><p class="empty">Search needs JavaScript. You can still browse by <a href="${u('/category/')}">category</a> or see <a href="${u('/post/')}">all posts</a>.</p></noscript>
</div></section>`,
    );
  }

  /* ------------------------------------------------------------ authors */
  // The round portrait: the real photo when the author has one ("photo" in site.config.json), otherwise a faceless black silhouette (man or woman, from "gender" in site.config.json). Never a stock or generated face.
  const authorAvatar = (a, cls = '') => `<span class="ap-ring${cls ? ' ' + cls : ''}">${a.photo
    ? `<img class="ap-avatar ap-photo" src="${resolveImage(a.photo)}" alt="${e(a.photoAlt || `Portrait of ${a.name}`)}" width="256" height="256" decoding="async">`
    : `<img class="ap-avatar ap-photo ap-default" src="${u(a.gender === 'female' ? '/assets/img/avatar-woman.svg' : '/assets/img/avatar-man.svg')}" alt="" width="256" height="256" decoding="async">`}</span>`;
  const SOCIAL_LABEL = { facebook: 'Facebook', twitter: 'X', instagram: 'Instagram', linkedin: 'LinkedIn' };
  const authorSocials = (a) => Object.keys(SOCIAL_LABEL).map((k) => [k, String((a.social || {})[k] || '').trim()]).filter(([, v]) => /^https?:\/\//i.test(v));
  const listText = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] || '');

  // /author/: who writes here, one card per author (the footer's "Authors" link). Every number is counted from the real articles.
  function authorsIndex() {
    const card = (a) => {
      const n = posts.filter((x) => x.author === a.name).length;
      return `<a class="au-card" href="${u(`/author/${a.slug}/`)}">${authorAvatar(a, 'ap-sm')}<span class="au-text"><span class="au-name">${e(a.name)}</span>${a.role ? `<span class="au-role">${e(a.role)}</span>` : ''}<span class="au-count">${n} ${n === 1 ? 'article' : 'articles'}</span></span><span class="au-go" aria-hidden="true">${icon('arrowRight', 18)}</span></a>`;
    };
    return listingShell(
      { title: 'Authors', description: describe(`The people who research and write the articles on ${config.name}.`, 'Choose an author to read their page and articles.', 1), path: '/author/', noindex: true, adKind: 'page' },
      {},
      { image: heroFor('authors'), title: 'Authors', sub: 'Choose an author to see their page and articles.' },
      `<div class="au-grid">${authors.map(card).join('')}</div>`,
    );
  }

  function authorPage(a, list, pageNo = 1, pageCount = 1, total = list.length) {
    const hrefFor = (n) => u(n === 1 ? `/author/${a.slug}/` : `/author/${a.slug}/page/${n}/`);
    // everything below is counted from the real articles; nothing here is typed in by hand
    const all = posts.filter((x) => x.author === a.name);
    const byCat = new Map();
    all.forEach((x) => { const cur = byCat.get(x.category.slug) || { c: x.category, n: 0 }; cur.n += 1; byCat.set(x.category.slug, cur); });
    const cats = [...byCat.values()].sort((x, y) => y.n - x.n || x.c.name.localeCompare(y.c.name));
    const tagCount = new Map();
    all.forEach((x) => x.tags.forEach((t) => { const k = tagSlug(t); const cur = tagCount.get(k) || { name: t, n: 0 }; cur.n += 1; tagCount.set(k, cur); }));
    const topTags = [...tagCount.values()].filter((t) => t.n >= 2).sort((x, y) => y.n - x.n || x.name.localeCompare(y.name)).slice(0, 8);
    const newest = all[0]?.date, oldest = all[all.length - 1]?.date;
    const roleTitle = String(a.role || '').split(',')[0].trim();
    const first = a.name.trim().split(/\s+/)[0];
    const mail = a.email || config.contact.general;
    const socials = authorSocials(a);
    const bio = String(a.bio).split(/\n{2,}/).map((t) => `<p>${e(t.trim())}</p>`).join('');
    const stat = (label, value) => `<div class="ap-stat"><dt>${label}</dt><dd>${value}</dd></div>`;
    const how = [
      'Official and primary sources come first.',
      'Every article ends with the sources that were used.',
      'Nothing is invented: no made-up quotes, people, studies or statistics.',
      'Mistakes are corrected openly, with a note at the top of the article when the change is big.',
      'Software, including AI tools, may help with research and editing. A person checks the facts and is accountable for every article.',
    ];
    const body = `${hero({ image: heroFor(`author/${a.slug}`), title: e(a.name), sub: a.role || '', kicker: 'Author', kind: 'page' })}
<section class="section ap-section"><div class="wrap">
  <div class="ap-card" data-reveal>
    ${authorAvatar(a)}
    <div class="ap-main">
      <h2 class="ap-name">About ${e(a.name)}</h2>
      <div class="ap-bio">${bio}</div>
      <div class="ap-actions">
        <a class="btn btn-primary" href="mailto:${e(mail)}">${icon('mail', 18)} Email ${e(first)}</a>
        <a class="btn btn-outline" href="#articles">Read the articles ${icon('arrowRight', 16)}</a>
        ${socials.length ? `<span class="ap-social">${socials.map(([k, v]) => `<a class="share-btn brand-${k === 'twitter' ? 'x' : k}" href="${e(v)}" target="_blank" rel="me noopener noreferrer" aria-label="${e(a.name)} on ${SOCIAL_LABEL[k]}">${brandIcon(k === 'twitter' ? 'x' : k, 18)}</a>`).join('')}</span>` : ''}
      </div>
    </div>
    <dl class="ap-stats">
      ${stat('Articles', all.length)}
      ${stat('Topics', cats.length)}
      ${oldest ? stat('First article', timeTag(oldest, false)) : ''}
      ${newest ? stat('Latest article', timeTag(newest, false)) : ''}
    </dl>
  </div>

  <div class="ap-trio" data-reveal-stagger>
    <section class="ap-box" aria-labelledby="ap-t1">
      <span class="ap-box-ico" aria-hidden="true">${icon('tag', 22)}</span>
      <h2 id="ap-t1">Topics covered</h2>
      ${cats.length ? `<ul class="ap-topics">${cats.map(({ c, n }) => `<li><a href="${u(`/category/${c.slug}/`)}"><span>${e(c.name)}</span><b>${n} ${n === 1 ? 'article' : 'articles'}</b></a></li>`).join('')}</ul>` : '<p class="empty">No articles yet.</p>'}
      ${topTags.length ? `<div class="chips">${topTags.map((t) => `<a class="chip" href="${tagHref(t.name)}">${e(t.name)}</a>`).join('')}</div>` : ''}
    </section>
    <section class="ap-box" aria-labelledby="ap-t2">
      <span class="ap-box-ico" aria-hidden="true">${icon('shield', 22)}</span>
      <h2 id="ap-t2">How articles are made</h2>
      <ul class="ap-checks">${how.map((t) => `<li>${icon('check', 18)}<span>${e(t)}</span></li>`).join('')}</ul>
      <p class="ap-links"><a href="${u('/editorial-policy/')}">Editorial Policy</a> <a href="${u('/fact-checking-policy/')}">Fact-Checking Policy</a></p>
    </section>
    <section class="ap-box" aria-labelledby="ap-t3">
      <span class="ap-box-ico" aria-hidden="true">${icon('message', 22)}</span>
      <h2 id="ap-t3">Contact and corrections</h2>
      <p>Questions, ideas and corrections are welcome. For a correction, send the article link, what is wrong and, if you can, a source.</p>
      <p class="ap-mail"><a href="mailto:${e(mail)}">${icon('mail', 17)} ${e(mail)}</a></p>
      <p class="ap-links"><a href="mailto:${e(mail)}?subject=${encodeURIComponent(`Correction for ${config.name}`)}">Report a correction</a> <a href="${u('/contact/')}">Contact page</a> <a href="${u('/rss/')}">RSS feed</a></p>
    </section>
  </div>

  <div class="ap-list-head" id="articles">
    <div><p class="ap-eyebrow">Newest first</p><h2>Articles by ${e(a.name)}</h2></div>
    <p class="ap-count">${total} ${total === 1 ? 'article' : 'articles'}</p>
  </div>
  ${list.length ? grid(list, 'normal', '', 'h3') : '<p class="empty">No posts yet.</p>'}
  ${pagination(pageNo, pageCount, hrefFor, { count: total, perPage })}
</div></section>`;
    const topicNames = cats.map((x) => x.c.name.toLowerCase());
    const desc = `${a.name}${a.role ? `, ${a.role}` : ''}. ${all.length} ${all.length === 1 ? 'article' : 'articles'} on ${listText(topicNames)}, checked against official sources where they exist.`;
    const person = {
      '@type': 'Person',
      '@id': `${abs(`/author/${a.slug}/`)}#person`,
      name: a.name,
      ...(roleTitle ? { jobTitle: roleTitle } : {}),
      description: String(a.bio).replace(/\s+/g, ' ').trim(),
      url: abs(`/author/${a.slug}/`),
      ...(a.photo ? { image: absImage(a.photo) } : {}),
      worksFor: { '@type': 'Organization', name: config.name, url: abs('/') },
      ...(cats.length ? { knowsAbout: cats.map((x) => x.c.name) } : {}),
      ...(socials.length ? { sameAs: socials.map(([, v]) => v) } : {}),
    };
    return layout(
      { title: pageNo > 1 ? `${a.name}, page ${pageNo}` : `${a.name}${roleTitle ? `, ${roleTitle}` : ''}`, preload: heroFor(`author/${a.slug}`), description: describe(desc, '', pageNo), path: pageNo === 1 ? `/author/${a.slug}/` : `/author/${a.slug}/page/${pageNo}/`, adKind: 'author', jsonLd: [{ '@context': 'https://schema.org', '@type': 'ProfilePage', mainEntity: person }] },
      {},
      body,
    );
  }

  /* ------------------------------------------------------- static pages */
  function contactForm() {
    const c = config.contact;
    const endpoint = api ? `${api}/v1/contact` : c.formAction || ''; // with the comments service on, the form sends email through it
    const field = (id, label, input, hint = '') => `<div class="field"><label for="cf-${id}">${label}</label>${input}<p class="field-err" id="cf-${id}-err" hidden></p>${hint}</div>`;
    return `<form class="form" id="contact-form" action="${e(c.formAction || '#')}" method="post" novalidate data-mailto="${e(c.general)}" data-endpoint="${e(endpoint)}"${api ? ' data-mail-api' : ''}>
  <div class="form-row">
    ${field('name', 'Your name', '<input id="cf-name" name="name" type="text" autocomplete="name" required maxlength="50" placeholder="Your name" aria-describedby="cf-name-err">')}
    ${field('email', 'Your email', '<input id="cf-email" name="email" type="email" autocomplete="email" required maxlength="254" placeholder="Email" aria-describedby="cf-email-err">')}
  </div>
  ${field('subject', 'Subject', '<input id="cf-subject" name="subject" type="text" required maxlength="120" placeholder="Subject" aria-describedby="cf-subject-err">')}
  ${field('message', 'Message', '<textarea id="cf-message" name="message" rows="6" required maxlength="3000" placeholder="Write your message here" aria-describedby="cf-message-err"></textarea>')}
  ${endpoint ? '<div class="hp" aria-hidden="true"><label>Leave this field empty <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>' : ''}
  <button class="btn btn-primary btn-lg" type="submit">Send message ${icon('arrowRight', 18)}</button>
  <p class="form-status" role="status" aria-live="polite" tabindex="-1"></p>
  <noscript><p>This form needs JavaScript. Email us at <a href="mailto:${e(c.general)}">${e(c.general)}</a>.</p></noscript>
</form>`;
  }

  function latestPosts(n) {
    const list = posts.slice(0, n);
    if (!list.length) return '';
    return `<section class="next-reads" data-next hidden aria-labelledby="next-reads-h"><h2 id="next-reads-h">Read our latest articles</h2>
<div class="next-grid">${list.map((p, i) => card(p, i, 'horizontal', 'h3')).join('')}</div>
<p class="next-more"><a class="btn btn-primary" href="${u('/post/')}">See all articles</a><a class="btn btn-outline" href="${u('/')}">Home page</a></p>
</section>`;
  }

  /* Pages that confirm something from an email link (/manage/: comment links and the team's Approve / Ignore; /newsletter/: confirm and
     unsubscribe) are "status" pages (kind: status in content/pages): a bare page (light or dark like the device, with a toggle) with only the logo, one card with the
     answer, and one quiet line of links. No header, hero, footer, article list, cookie notice or search: nothing here but the
     purpose. The card is drawn by js/manage.js or js/newsletter.js (data-state: mail, busy, ok, info, err) and css/style.css (.page-status). */
  function statusPage(pg, inner) {
    // /newsletter/ also holds the sign-up form (for someone who arrives with no code, such as from the goodbye email's "Subscribe again"
    // button), so it alone loads Turnstile and the sign-up script and has its policy opened to Cloudflare's check
    const signup = newsletter && pg.slug === 'newsletter' && /<form[^>]*\bdata-newsletter\b/.test(inner);
    const meta = { title: pg.title, description: pg.description, path: `/${pg.slug}/`, noindex: true, noReferrer: true, bare: true, jsonLd: [], turnstile: signup };
    return `<!doctype html>
<html lang="${config.language}" data-base="${base}"${api ? ` data-api="${e(api)}"` : ''}${signup && config.turnstileSiteKey ? ` data-turnstile="${e(config.turnstileSiteKey)}"` : ''}>
<head>
${head(meta)}
</head>
<body class="page-status">
<div class="st-bar" aria-hidden="true"></div>
<button class="icon-btn theme-btn st-theme" type="button" data-theme-toggle aria-label="Switch to dark mode" title="Dark mode">${icon('sun', 20, 'i-sun')}${icon('moon', 20, 'i-moon')}</button>
<main id="main" class="st">
  <a class="st-logo" href="${u('/')}" aria-label="${e(config.name)} home"><img src="${resolveImage(config.logoSmall || config.logo)}" alt="${e(config.name)}" width="500" height="98"></a>
${inner}
  <p class="st-links"><a href="${u('/')}">Go to ${e(config.name)}</a><span aria-hidden="true">&middot;</span><a href="${u('/contact/')}">Contact us</a><span aria-hidden="true">&middot;</span><a href="${u('/privacy-policy/')}">Privacy</a></p>
</main>
<script src="${assetUrl('js/status-theme.js')}" defer></script>${api && pg.slug === 'manage' ? `\n<script src="${assetUrl('js/manage.js')}" defer></script>` : ''}${signup && config.turnstileSiteKey ? `\n<script src="${assetUrl('js/turnstile.js')}" defer></script>` : ''}${signup ? `\n<script src="${assetUrl('js/subscribe.js')}" defer></script>` : ''}${newsletter && pg.slug === 'newsletter' ? `\n<script src="${assetUrl('js/newsletter.js')}" defer></script>` : ''}
</body>
</html>
`;
  }

  function staticPage(pg) {
    // the two policy pages that describe the visit counter carry its date as their "Last updated" while it is on (nothing changes while it is off)
    const statsDate = new Date(`${STATS_POLICY_DATE}T00:00:00Z`);
    const adsDate = new Date(`${ADS_POLICY_DATE}T00:00:00Z`);
    const textDates = STATS_POLICY_PAGES.includes(pg.slug) ? [statsOn ? statsDate : null, adNames.length ? adsDate : null].filter(Boolean) : [];
    const updated = textDates.length ? new Date(Math.max(pg.updated ? pg.updated.getTime() : 0, ...textDates.map((d) => d.getTime()))) : (pg.updated || new Date());
    // {{#comments}}...{{/comments}} is kept only when the comments server is switched on; {{^comments}}...{{/comments}} only when it is not
    const fill = (h) =>
      h
        .replace(/\{\{#comments\}\}([\s\S]*?)\{\{\/comments\}\}/g, (_m, t) => (api ? t : ''))
        .replace(/\{\{\^comments\}\}([\s\S]*?)\{\{\/comments\}\}/g, (_m, t) => (api ? '' : t))
        // {{#newsletter}}...{{/newsletter}} only when the newsletter is on (newsletterAction "api" with a comments API); {{^newsletter}} when it is not
        // {{#ads}} only while the ads manager loads a network on some page, {{ad-networks}} is their names; {{#ads-pop}}: a page-wide format is on
        // (Social Bar, Popunder, AutoTag); {{#ads-video}}: an advert may play before the site's own videos. The longer names first.
        .replace(/\{\{#ads-pop\}\}([\s\S]*?)\{\{\/ads-pop\}\}/g, (_m, t) => (adsPop ? t : ''))
        .replace(/\{\{#ads-video\}\}([\s\S]*?)\{\{\/ads-video\}\}/g, (_m, t) => (videoAdsOn(config.ads) ? t : ''))
        .replace(/\{\{#ads\}\}([\s\S]*?)\{\{\/ads\}\}/g, (_m, t) => (adNames.length ? t : ''))
        .replace(/\{\{ad-networks\}\}/g, () => e(adNames.length > 1 ? `${adNames.slice(0, -1).join(', ')} and ${adNames[adNames.length - 1]}` : adNames.join('')))
        // {{#stats-accept}} only when the visit counter is on AND waits for Accept; {{^stats-accept}} when it is off or counts at once. {{#stats}} / {{^stats}}:
        // the counter is on (the same test as the js/stats.js tag). Order matters: the longer name first.
        .replace(/\{\{#stats-accept\}\}([\s\S]*?)\{\{\/stats-accept\}\}/g, (_m, t) => (statsOn && config.stats.consent === 'accept' ? t : ''))
        .replace(/\{\{\^stats-accept\}\}([\s\S]*?)\{\{\/stats-accept\}\}/g, (_m, t) => (statsOn && config.stats.consent === 'accept' ? '' : t))
        .replace(/\{\{#stats\}\}([\s\S]*?)\{\{\/stats\}\}/g, (_m, t) => (statsOn ? t : ''))
        .replace(/\{\{\^stats\}\}([\s\S]*?)\{\{\/stats\}\}/g, (_m, t) => (statsOn ? '' : t))
        // the opt-out of the visit counter: js/stats.js wires the button and writes the state text (it also answers #stats-off / #stats-on)
        .replace(/\{\{stats-optout\}\}/g, () => '<p><button type="button" class="btn btn-outline" data-stats-toggle>Stop or start counting</button></p><p data-stats-state role="status"></p>')
        .replace(/\{\{#newsletter\}\}([\s\S]*?)\{\{\/newsletter\}\}/g, (_m, t) => (newsletter ? t : ''))
        .replace(/\{\{\^newsletter\}\}([\s\S]*?)\{\{\/newsletter\}\}/g, (_m, t) => (newsletter ? '' : t))
        .replace(/\{\{#turnstile\}\}([\s\S]*?)\{\{\/turnstile\}\}/g, (_m, t) => (config.turnstileSiteKey ? t : ''))
        .replace(/\{\{\^turnstile\}\}([\s\S]*?)\{\{\/turnstile\}\}/g, (_m, t) => (config.turnstileSiteKey ? '' : t))
        .replace(/\{\{#cfanalytics\}\}([\s\S]*?)\{\{\/cfanalytics\}\}/g, (_m, t) => (cfToken ? t : ''))
        .replace(/\{\{\^cfanalytics\}\}([\s\S]*?)\{\{\/cfanalytics\}\}/g, (_m, t) => (cfToken ? '' : t))
        .replace(/\{\{#analytics\}\}([\s\S]*?)\{\{\/analytics\}\}/g, (_m, t) => (gtmId ? t : ''))
        .replace(/\{\{\^analytics\}\}([\s\S]*?)\{\{\/analytics\}\}/g, (_m, t) => (gtmId ? '' : t))
        .replace(/\{\{base\}\}/g, base)
        .replace(/\{\{contact-form\}\}/g, contactForm())
        .replace(/\{\{email:(general|support|executive)\}\}/g, (_m, k) => `<a href="mailto:${config.contact[k]}">${config.contact[k]}</a>`)
        .replace(/\{\{mail:(general|support|executive)\}\}/g, (_m, k) => config.contact[k])
        .replace(/\{\{site-name\}\}/g, e(config.name))
        .replace(/\{\{site-url\}\}/g, e(siteUrl))
        .replace(/\{\{updated\}\}/g, fmtDate(updated, true));
    const withIds = addHeadingIds(noOwnSlots(fill(pg.html)));
    // {{latest-posts:N}} (N 1 to 6): the newest articles as horizontal cards, hidden until a page script shows them (/manage/, /newsletter/).
    // Filled after the heading ids, so the card titles do not join the page's contents list.
    withIds.html = withIds.html.replace(/\{\{latest-posts:([^}]*)\}\}/g, (_m, n) => {
      if (!/^[1-6]$/.test(n)) throw new Error(`content/pages/${pg.slug}.html: {{latest-posts:${n}}} needs a number from 1 to 6`);
      return latestPosts(Number(n));
    });
    // {{signup-form}}: the ordinary newsletter sign-up form (the small version), only when the newsletter is on. Filled after the heading ids so its
    // own headings get none. /newsletter/ uses it for people who open the page with no code (js/newsletter.js shows it then).
    withIds.html = withIds.html.replace(/\{\{signup-form\}\}/g, () => (newsletter ? newsletterForm('nlp', true) : ''));
    if (pg.kind === 'status') return statusPage(pg, withIds.html);
    const isDoc = pg.kind === 'legal';
    // one ad at the end of a site page ("pageEnd") or of a policy ("legalEnd", its own switch, off unless the owner turns it on); never on the
    // pages that hold a form or a reader's own settings (contact, manage, newsletter)
    const ad = adsFor(isDoc ? 'legal' : ['contact', 'manage', 'newsletter'].includes(pg.slug) ? '' : 'page');
    const adEnd = adLine(ad.slot(isDoc ? 'legalEnd' : 'pageEnd'));
    const toc = withIds.toc.filter((t) => t.level === 2 || t.level === 3);
    const rail = pages.filter((p) => p.kind === 'legal' && p.slug !== pg.slug);
    const inner = isDoc
      ? `<div class="doc wrap">
  <aside class="doc-toc" aria-label="On this page">${toc.filter((t) => t.level === 2).length > 2 ? `<p class="aside-title">On this page</p>${tocList(toc)}` : ''}</aside>
  <div class="prose-page">
    ${pg.updatedLabel ? '' : `<p class="doc-updated">Last updated: ${fmtDate(updated, true)}</p>`}
${withIds.html}${adEnd}
  </div>
  <aside class="doc-rail" aria-label="Related pages"><p class="aside-title">Other policies</p><ul>${rail.map((p) => `<li><a href="${u(`/${p.slug}/`)}">${e(p.title)}</a></li>`).join('')}</ul><div class="aside-box"><strong>Questions?</strong><p>Email <a href="mailto:${e(config.contact.general)}">${e(config.contact.general)}</a></p></div></aside>
</div>`
      : `<div class="wrap"><div class="prose-page prose-wide">
${withIds.html}${adEnd}
</div></div>`;
    const body = `${hero({ image: heroFor(pg.slug, pg.hero), title: e(pg.heading || pg.title), sub: pg.subtitle })}
<section class="section">${inner}</section>`;
    return layout(
      { title: pg.title, description: pg.description, path: `/${pg.slug}/`, noindex: true, noReferrer: pg.slug === 'manage' || pg.slug === 'newsletter', bodyClass: pg.slug === 'manage' || pg.slug === 'newsletter' ? 'page-manage' : '', manage: pg.slug === 'manage', newsletterPage: pg.slug === 'newsletter', contact: pg.slug === 'contact', adKind: isDoc ? 'legal' : 'page', ads: ad, preload: heroFor(pg.slug, pg.hero), jsonLd: [{ '@context': 'https://schema.org', '@type': pg.slug === 'about' ? 'AboutPage' : pg.slug === 'contact' ? 'ContactPage' : 'WebPage', name: pg.title, description: pg.description, url: abs(`/${pg.slug}/`) }] },
      { page: pg.slug },
      body,
    );
  }

  /* The 404 page: no hero. Everything that needs JavaScript (the email-link notice, "Go back") ships hidden; there is no countdown and no automatic redirect;
     js/notfound.js reveals the right parts. Every address goes through u(), because GitHub Pages serves this file at any missing path. */
  function notFound() {
    const mail = config.contact?.general || '';
    const newest = [...posts].sort((x, y) => y.date - x.date).slice(0, 9);
    return layout(
      { title: 'Page not found', description: 'The page you were looking for could not be found.', path: '/404.html', noindex: true, noReferrer: true, notFound: true, adKind: 'notfound' },
      {},
      `<section class="nf" data-nf><div class="wrap nf-in">
  <p class="nf-code"><span class="sr-only">Error </span>404</p>
  <span class="nf-badge" aria-hidden="true">${icon('search', 44)}</span>
  <h1 class="nf-title">Page not found</h1>
  <p class="nf-text">We could not find the page you are looking for. It may have moved or been removed, or the address may be wrong.</p>
  <div class="nf-card nf-flow" data-nf-flow hidden>
    <h2 class="nf-card-title">This email link is not working right now</h2>
    <p>You opened a link from one of our emails, but the page it opens is not available at the moment. Nothing has been changed. Please try the link in the email again later. If it still does not work, email us at <a href="mailto:${e(mail)}">${e(mail)}</a> and tell us what you were trying to do.</p>
  </div>
  <div class="nf-actions"><a class="btn btn-primary btn-lg" href="${u('/')}">${icon('home', 18)} Go to homepage</a><button class="btn btn-outline btn-lg" type="button" data-nf-back hidden>${icon('arrowLeft', 18)} Go back</button></div>
</div>
  <div class="wrap nf-more" data-nf-posts data-per="9">
    <h2 class="nf-more-title">Posts you may be interested in</h2>
    <div class="grid nf-grid" data-nf-grid>${newest.map((p) => card(p)).join('')}</div>
    <p class="nf-all" data-nf-all><a class="btn btn-outline" href="${u('/post/')}">More articles ${icon('arrowRight', 16)}</a></p>
    <div data-nf-pager></div>
    <p class="sr-only" role="status" aria-live="polite" data-nf-pager-status></p>
  </div>
</section>`,
    );
  }

  /* Under construction (scripts/lib/maintenance.mjs, docs/under-construction.md): a bare page with the crew at work, written over the
     site's pages by the build's last pass. It makes no request beyond this site's own files (isolated policy, no analytics, ads, comments or
     newsletter scripts), keeps the canonical on the page's own address and asks only for "noarchive" (the page must not drop out of the index).
     `path` is the address being covered, `contactHref` a link that still works while that page is covered (a mailto when /contact/ is). */
  function maintenancePage({ path: pagePath, title, message, eta = '', contactHref = '', is404 = false }) {
    const socials = [['whatsapp', 'WhatsApp channel'], ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['twitter', 'X'], ['linkedin', 'LinkedIn']].filter(([k]) => /^https:\/\//.test(config.social?.[k] || ''));
    const meta = { title, description: message, path: pagePath, robots: is404 ? 'noindex, noarchive' : 'noarchive', bare: true, isolated: true, plainTitle: true, sheets: ['css/maintenance.css'], jsonLd: [] };
    return `<!doctype html>
<html lang="${config.language}">
<head>
${head(meta)}
</head>
<body class="mt-page">
${maintenanceBodyHtml({ name: config.name, title, message, eta, logo: resolveImage(config.logoSmall || config.logo), contactHref: contactHref.startsWith('/') ? u(contactHref) : contactHref, socials: socials.map(([k, l]) => ({ label: l, href: config.social[k], icon: brandIcon(k === 'twitter' ? 'x' : k, 18) })), icons: { mail: icon('mail', 18), clock: icon('clock', 18) } })}
<script src="${assetUrl('js/maintenance.js')}" defer></script>
</body>
</html>
`;
  }

  /* The page at the address of an article that was taken offline for a while (front matter draft: true + unpublished: updating | review, see
     checkUnpublished() in scripts/lib/maintenance.mjs). The site's own header and footer like the 404 page, no ads, noindex. */
  function unpublishedNotice({ path: pagePath, state, note = '', at = '' }) {
    const review = state === 'review';
    const heading = review ? 'This article is under review' : 'This article is not available right now';
    const text = review ? 'We are checking it and will publish it again when it is ready.' : 'We are updating it and it will be back soon.';
    return layout(
      { title: heading, description: `${text} Meanwhile, the home page and all of our other articles are open.`, path: pagePath, robots: 'noindex, nofollow', noSkeleton: true, extraCss: ['css/maintenance.css'], stats404: true, adKind: 'notfound', bodyClass: 'page-unpublished' },
      {},
      noticeBodyHtml({ state, heading, text, note, at: at ? fmtDate(new Date(`${at}T00:00:00Z`), true) : '', home: u('/'), all: u('/post/'), arrowRight: icon('arrowRight', 18), homeIcon: icon('home', 18) }),
    );
  }

  /* The "Listen" player bar. It stays hidden until the reader presses Listen; js/listen.js drives it. */
  function listenPlayer() {
    const b = (act, label, inner, cls = '') => `<button class="pl-btn${cls ? ' ' + cls : ''}" type="button" data-lp="${act}" aria-label="${label}">${inner}</button>`;
    return `<section class="player" id="listen-player" data-listen-player data-state="idle" aria-label="Listen to this article">
  <div class="player-track" data-lp-track role="progressbar" aria-label="Listening progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span class="player-fill" data-lp-fill></span></div>
  <div class="player-body">
    <div class="player-info">
      <span class="eq eq-lg" aria-hidden="true"><i></i><i></i><i></i></span>
      <div class="player-text"><p class="player-label" data-lp-label>Ready</p><p class="player-sub" data-lp-sub></p></div>
    </div>
    <div class="player-controls">
      ${b('prev', 'Previous paragraph', icon('skipBack', 20))}
      ${b('toggle', 'Play or pause', `${icon('play', 22, 'i-play')}${icon('pause', 22, 'i-pause')}`, 'pl-play')}
      ${b('next', 'Next paragraph', icon('skipForward', 20))}
      <button class="pl-btn pl-speed" type="button" data-lp="speed" aria-label="Reading speed"><span data-lp-speed>1×</span></button>
      <button class="pl-btn" type="button" data-lp="follow" aria-pressed="true" aria-label="Auto-scroll with the reading" title="Auto-scroll">${icon('chevronsDown', 20)}</button>
      <button class="pl-btn" type="button" data-lp="settings" aria-expanded="false" aria-controls="listen-settings" aria-label="Voice settings">${icon('sliders', 20)}</button>
      ${b('close', 'Stop listening and close the player', icon('x', 20))}
    </div>
  </div>
  <div class="player-settings" id="listen-settings" data-lp-settings>
    <label for="listen-voice">Voice</label>
    <select id="listen-voice" data-lp-voice></select>
    <p class="player-hint">Voices come from your device and browser, so they differ between phones and computers. The first one in the list is the one we think sounds best.</p>
  </div>
  <p class="sr-only" role="status" aria-live="polite" data-lp-status></p>
</section>`;
  }

  /* Previous / next article cards: the other article's picture, with its title over a dark gradient so the words stay readable. */
  function postNav(older, newer) {
    const card = (x, dir) => {
      const label = dir === 'prev' ? `${icon('arrowLeft', 16)} Previous<span class="pn-long"> article</span>` : `Next<span class="pn-long"> article</span> ${icon('arrowRight', 16)}`;
      if (!x) {
        return `<a class="pn pn-${dir} pn-all" href="${u('/post/')}">
  <img class="pn-img" src="${resolveImage(config.heroImage)}" alt="" width="1400" height="800" loading="lazy" decoding="async">
  <span class="pn-shade" aria-hidden="true"></span>
  <span class="pn-body"><span class="pn-dir">${dir === 'prev' ? icon('arrowLeft', 16) : ''} All articles ${dir === 'next' ? icon('arrowRight', 16) : ''}</span><strong class="pn-title">${dir === 'prev' ? 'That is our oldest article' : 'You have read our newest article'}</strong><span class="pn-meta">Browse everything on ${e(config.name)}</span></span>
</a>`;
      }
      return `<a class="pn pn-${dir}" href="${u(x.path)}" rel="${dir}">
  <img class="pn-img" src="${fallbackImage(x)}" alt="" width="${x.imageW || 1400}" height="${x.imageH || 800}" loading="lazy" decoding="async">
  <span class="pn-shade" aria-hidden="true"></span>
  <span class="pn-body"><span class="pn-dir">${label}</span><strong class="pn-title">${e(x.title)}</strong><span class="pn-meta">${e(x.category.name)} · ${readTime(x)}</span></span>
</a>`;
    };
    return `<nav class="post-nav" aria-label="Previous and next articles">${card(older, 'prev')}${card(newer, 'next')}</nav>`;
  }

  /* --------------------------------------------------------------- post */
  function shareBar(p, label = 'Share', cls = '') {
    const url = abs(p.path);
    const q = encodeURIComponent;
    const links = [
      ['facebook', 'Facebook', `https://www.facebook.com/sharer/sharer.php?u=${q(url)}`],
      ['x', 'X', `https://x.com/intent/tweet?url=${q(url)}&text=${q(p.title)}`],
      // only the address: WhatsApp then shows the picture card (picture, bold title, description, domain) with the link under it,
      // so a title in the message text would only repeat what the card already says
      ['whatsapp', 'WhatsApp', `https://wa.me/?text=${q(url)}`],
      ['linkedin', 'LinkedIn', `https://www.linkedin.com/sharing/share-offsite/?url=${q(url)}`],
    ];
    return `<div class="share${cls ? ' ' + cls : ''}" data-share data-url="${url}" data-title="${e(p.title)}">
  <span class="share-label">${icon('share', 17)} ${label}</span>
  ${links.map(([ic, name, href]) => `<a class="share-btn brand-${ic}" href="${href}" target="_blank" rel="noopener noreferrer" aria-label="Share on ${name}">${brandIcon(ic, 18)}</a>`).join('')}
  <button class="share-btn" type="button" data-copy-link aria-label="Copy link">${icon('link', 18)}</button>
  <button class="share-btn" type="button" data-native-share aria-label="Share" hidden>${icon('share', 18)}</button>
  <span class="share-note" role="status" aria-live="polite"></span>
</div>`;
  }

  // The table of contents: every ## and ### heading as a plain link to its id, with the ### questions nested under their ## section.
  // It is real HTML in the page (not drawn by JavaScript), so search engines see each heading's address and can offer it as a "jump to" link.
  const tocList = (items) => {
    const top = [];
    for (const t of items) {
      if (t.level === 3 && top.length) top[top.length - 1].kids.push(t);
      else top.push({ ...t, kids: [] });
    }
    const link = (t) => `<a href="#${t.id}">${e(t.text)}</a>`;
    return `<ol>${top.map((t) => `<li>${link(t)}${t.kids.length ? `<ol>${t.kids.map((k) => `<li>${link(k)}</li>`).join('')}</ol>` : ''}</li>`).join('')}</ol>`;
  };

  // Questions readers asked in the comments that the team answered (content/qa.json, refreshed with `node scripts/qa-sync.mjs`).
  // Written into the page as plain HTML so search engines can read them; js/engage.js replaces this list with the live one.
  const staticComments = (slug) => {
    const items = qa[slug] || [];
    if (!items.length) return '';
    const day = (ms) => fmtDate(new Date(ms));
    const node = (c, team) => `<article class="comment${team ? ' is-team' : ''}" id="comment-${Number(c.id) || 0}"><span class="avatar" aria-hidden="true">${team ? `<img class="avatar-logo" src="${u('/assets/img/icon-192.png')}" alt="" width="96" height="96">` : e((c.name[0] || '?').toUpperCase())}</span><div><div class="comment-head"><span class="comment-name">${e(c.name)}</span>${team ? `<span class="team-badge">Team</span>` : ''}<time class="comment-time" datetime="${new Date(c.at).toISOString()}">${day(c.at)}</time></div><p class="comment-body">${e(c.body)}</p></div></article>`;
    return items.map((c) => `<article class="comment" id="comment-${Number(c.id) || 0}"><span class="avatar" aria-hidden="true">${e((c.name[0] || '?').toUpperCase())}</span><div><div class="comment-head"><span class="comment-name">${e(c.name)}</span><time class="comment-time" datetime="${new Date(c.at).toISOString()}">${day(c.at)}</time></div><p class="comment-body">${e(c.body)}</p></div><div class="comment-replies">${c.replies.map((r) => node(r, true)).join('')}</div></article>`).join('');
  };

  const engageBlock = (p) =>
    !api
      ? ''
      : `<section class="engage" data-engage data-slug="${p.slug}" aria-labelledby="react-h">
  <div class="engage-head">
    <h2 id="react-h">How did this post make you feel?</h2>
    <p class="engage-total" data-total aria-live="polite"></p>
  </div>
  <div class="reactions" role="group" aria-label="Reactions">
    ${REACTIONS.map(([k, ic, label]) => `<button class="reaction" type="button" data-r="${k}" aria-pressed="false" aria-label="${label}"><span class="medal">${icon(ic, 26)}</span><span class="lbl">${label}</span><b class="n" aria-live="polite">0</b></button>`).join('')}
  </div>
  <p class="engage-note" role="status"></p>
</section>
<section class="comments" id="comments" data-comments data-slug="${p.slug}" aria-labelledby="comments-h">
  <h2 id="comments-h" tabindex="-1">Comments <span class="count" data-comment-count>(0)</span></h2>
  <p class="sr-only" role="status" data-comment-live></p>
  <form class="comment-form" novalidate>
    <div class="form-row">
      <div class="field"><label for="cm-name">Name</label><input id="cm-name" name="name" type="text" maxlength="50" autocomplete="nickname" required placeholder="Your name"></div>
      <div class="field"><label for="cm-email">Email <span class="opt">(optional, never shown)</span></label><input id="cm-email" name="email" type="email" maxlength="120" autocomplete="email" placeholder="Email"></div>
    </div>
    <div class="field"><label for="cm-body">Your comment</label><textarea id="cm-body" name="body" rows="4" maxlength="1500" required placeholder="Share your thoughts, question or experience"></textarea></div>
    <p class="sr-only" role="status" data-notify-live></p>
    <div class="notify-row" data-notify-row hidden>
      <input id="cm-notify" class="notify-box" type="checkbox" name="notify" value="1" aria-describedby="cm-notify-hint">
      <label for="cm-notify">Email me a link to edit or delete this comment, and tell me when someone replies</label>
      <p id="cm-notify-hint" class="notify-hint">We use your address only for this and it is never shown. Reply emails come at most once a day for each comment, and each one has a link to stop them.</p>
    </div>
    <input class="hp" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
    <input type="hidden" name="parent" value="">
    ${config.turnstileSiteKey ? '<div class="cf-turnstile-slot" data-turnstile-slot></div>' : ''}
    <div class="comment-actions"><button class="btn btn-primary" type="submit">Post comment ${icon('arrowRight', 16)}</button><button class="btn btn-outline" type="button" data-cancel-reply hidden>Cancel reply</button></div>
    <p class="form-status" id="cm-status" role="status" aria-live="polite"></p>
  </form>
  <div class="comment-list" data-comment-list>${staticComments(p.slug)}</div>
</section>`;

  // The one ad slot in the article sidebar. Nothing is written to the page until ads are really switched on
  // (adsense.client + adsense.autoAds + adsense.sidebarSlot in site.config.json), so there is never an empty "advertisement" box.
  // js/site.js turns it on only for readers who pressed Accept, and hides it again if no ad comes back.
  // Google's rules: the label may only say "Advertisements" or "Sponsored Links"; the unit must not start hidden.
  function sidebarAd() {
    const slot = String(config.adsense?.sidebarSlot || '').trim();
    if (!adsenseId || !config.adsense?.autoAds || !/^\d{6,20}$/.test(slot)) return '';
    return `<section class="rail-mod rail-ad" data-ad-box aria-label="Advertisements">
      <p class="ad-label">Advertisements</p>
      <ins class="adsbygoogle" style="display:block" data-ad-client="${e(adsenseId)}" data-ad-slot="${e(slot)}" data-ad-format="rectangle" data-full-width-responsive="false"></ins>
    </section>`;
  }

  /* ------------------------------------------------------ the sidebar of an article page
     Six modules (five on most articles, plus one ad slot once ads are on), each in its own style; everything is real (related articles, the reading path this article belongs to, topics that
     have posts, this article's own tags). The last module stays in view while you read: your progress and the Listen button.
     sideAds: the ads manager's four spots, { top, middle, low, end }, each a slot or ''. "end" shares the place that stays in view with the
     progress box. On phones the column lies under the article, so the same ads stand one below the other with a module between them. */
  function postRail(p, upNext, latest, sideAds = {}) {
    const mods = [];
    const spot = (name) => { if (sideAds[name]) mods.push(sideAds[name]); };
    if (upNext) {
      mods.push(`<section class="rail-mod rail-next" aria-labelledby="rn-h"><a href="${u(upNext.path)}">
        <img src="${fallbackImage(upNext)}" alt="" width="${upNext.imageW || 1400}" height="${upNext.imageH || 800}" loading="lazy" decoding="async">
        <span class="rn-shade" aria-hidden="true"></span>
        <span class="rn-body"><span class="rn-kicker" id="rn-h">${icon('arrowRight', 14)} Read next</span><strong>${e(upNext.title)}</strong><span class="rn-meta">${e(upNext.category.name)} · ${readTime(upNext)}</span></span>
      </a></section>`);
    }
    spot('top');
    // the reading path (set in site.config.json, homePaths) that contains this article
    const hp = (config.homePaths || []).find((x) => (x.posts || []).includes(p.slug));
    const steps = hp ? hp.posts.map((sl) => posts.find((x) => x.slug === sl)).filter(Boolean) : [];
    if (hp && steps.length >= 2) {
      const at = steps.findIndex((x) => x.slug === p.slug) + 1;
      mods.push(`<section class="rail-mod rail-path" aria-labelledby="rp-h">
        <p class="rail-eyebrow">${icon('list', 14)} Reading path · step ${at} of ${steps.length}</p>
        <h2 class="rail-title" id="rp-h">${e(hp.title)}</h2>
        <ol>${steps.map((x, i) => (x.slug === p.slug ? `<li class="is-here" aria-current="step"><span class="rp-n">${i + 1}</span><span class="rp-t">${e(x.title)}<em>You are here</em></span></li>` : `<li><a href="${u(x.path)}"><span class="rp-n">${i + 1}</span><span class="rp-t">${e(x.title)}<em>${readTime(x)}</em></span></a></li>`)).join('')}</ol>
      </section>`);
    }
    // the mini sign-up (same script and states as the footer form); only when the newsletter is on
    if (newsletter) {
      mods.push(`<section class="rail-mod rail-news" aria-labelledby="rnw-h">
        <h2 class="rail-title" id="rnw-h">${icon('mail', 16)} New articles by email</h2>
        <p class="rnw-sub">Each new guide in your inbox. No spam, no paywall.</p>
        ${newsletterForm('rail', true)}
      </section>`);
    }
    if (latest.length) {
      mods.push(`<section class="rail-mod rail-latest" aria-labelledby="rl-h"><h2 class="rail-title" id="rl-h">More like this</h2><ul class="rail-list">${latest.map((x) => `<li><a href="${u(x.path)}"><img src="${fallbackImage(x)}" alt="" width="96" height="64" loading="lazy" decoding="async"><span class="rl-body"><span class="rl-t">${e(x.title)}</span><em>${readTime(x)}</em></span></a></li>`).join('')}</ul></section>`);
    }
    const ad = sidebarAd();
    if (ad) mods.push(ad);
    else spot('middle'); // never next to the AdSense box
    // topics: this article's category and label first, then its tags (six chips at most)
    const chipList = [
      [p.category.name, u(`/category/${p.category.slug}/`)],
      ...(p.label ? [[p.label.name, u(`/category/${p.category.slug}/${p.label.slug}/`)]] : []),
      ...p.tags.map((t) => [t, tagHref(t)]),
    ].slice(0, 6);
    // "More topics" reveals the rest of the tag topics 12 at a time (js/site.js, list from /data/tags.json); without JavaScript it is a link to /tag/
    const more = tagTopics.length ? `<div class="rail-more" data-more-tags="${u('/data/tags.json')}" data-base="${u('/tag/')}" data-step="12"><button class="rail-more-btn" type="button" hidden>${icon('plus', 15)} <span>More topics</span></button><a class="rail-more-link" href="${u('/tag/')}">All topics ${icon('arrowRight', 14)}</a><span class="sr-only" role="status" aria-live="polite"></span></div>` : '';
    mods.push(`<section class="rail-mod rail-tags" aria-labelledby="rg-h"><h2 class="rail-title" id="rg-h">${icon('tag', 16)} Topics</h2><div class="chips" data-tag-chips>${chipList.map(([n, h]) => `<a class="chip" href="${h}">${e(n)}</a>`).join('')}</div>${more}</section>`);
    spot('low');
    mods.push(`<section class="rail-mod rail-follow" aria-labelledby="rf-h">
      <h2 class="rail-title" id="rf-h">Follow</h2>
      <a class="rf-rss" href="${u('/rss/')}">${icon('rss', 18)} <span>Follow with RSS<small>New articles in your feed reader</small></span></a>
      ${config.social?.whatsapp ? `<a class="rf-rss" href="${e(config.social.whatsapp)}" target="_blank" rel="noopener noreferrer">${brandIcon('whatsapp', 18)} <span>WhatsApp Channel<small>Get a message when we publish</small></span></a>` : ''}
    </section>`);
    const stick = `<section class="rail-mod rail-stick" aria-label="Your reading progress" data-rail-progress data-min="${p.readingMinutes}">
      <div class="rs-ring" style="--p:0" aria-hidden="true"><span data-rs-pct>0%</span></div>
      <div class="rs-text"><p class="rs-title">Your progress</p><p class="rs-sub" data-rs-left role="status" aria-live="off">${readTime(p)}</p></div>
      <button class="rs-listen" type="button" data-listen-proxy hidden>${icon('headphones', 17)} <span>Listen</span></button>
    </section>`;
    mods.push(sideAds.end ? `<div class="rail-hold">${stick}${sideAds.end}</div>` : stick);
    const column = SIDE_SPOTS.some((s) => sideAds[s]) ? ' data-ads-column=".post-main" data-ads-items=".rail-mod"' : ''; // js/ads.js: is there room next to the text?
    return `<aside class="post-rail" aria-label="More from ${e(config.name)}"${column}>\n      ${mods.join('\n      ')}\n    </aside>`;
  }

  /* The results search page (front matter `app: results`): the site navbar and nothing else of the blog. The body is the app in
     scripts/lib/results-app.mjs, js/results-app.js and css/results.css; data is fetched from config.resultsData.base at run time. Spec:
     docs/superpowers/specs/2026-11-10-results-app-design.md. A post without a dataset says so plainly and stays out of search engines. */
  function resultsAppPage(p) {
    const a = p.app;
    const rd = config.resultsData || {};
    const rdBase = String(rd.base || '/results-data').replace(/\/$/, '');
    const dataBase = /^https?:\/\//.test(rdBase) ? rdBase : u(rdBase);
    let dataOrigin = '';
    try { dataOrigin = /^https?:\/\//.test(rdBase) ? new URL(rdBase).origin : ''; } catch { dataOrigin = ''; }
    const section = p.label?.sections?.find((s) => s.slug === a.cat);
    const crumbs = [
      { name: 'Home', href: u('/') },
      { name: 'Results', href: u(`/category/${p.category.slug}/${p.label.slug}/`) },
      { name: a.cat.toUpperCase(), href: u(`/category/${p.category.slug}/${p.label.slug}/${a.cat}/`) },
      { name: String(a.year), href: '' },
    ];
    const siblings = posts.filter((x) => x.app && x.app.type === 'results' && x.app.cat === a.cat).sort((x, y) => y.app.year - x.app.year)
      .map((x) => ({ label: String(x.app.year), href: u(x.path), current: x.slug === p.slug, hasData: !!x.app.dataset }));
    const html = resultsAppHtml(p, { u, e, icon, config, dataset: a.dataset || null, pending: !!a.pending, imageCredit: p.imageCredit || '', siblings, crumbs, official: a.official || null, verified: a.dataset?.verified || '', dataBase, sectionName: section?.name || '', pagesBase: rd.pages ? u('/results') : '', browse: rd.pages && rd.index !== 'off' ? (a.dataset?.letters || null) : null, cacheKey: a.dataset?.key || versions['js/results-app.js'] || '' });
    // the description says what the page does and how many schools it covers (from the dataset), so every exam-year has its own
    const seoDescription = p.metaDescription || resultsPostDescription(p, a.dataset) || p.excerpt;
    const seoTitle = p.metaTitle || resultsPostTitle(p, a.dataset) || p.title;
    return layout(
      {
        title: seoTitle,
        description: seoDescription,
        path: p.path,
        share: `post-${p.slug}`,
        imageAlt: p.imageAlt,
        type: 'website',
        noindex: !a.dataset,
        adKind: 'results-app',
        bodyClass: 'page-results',
        skeletonLeft: true,
        app: 'results',
        extraCss: ['css/results.css'],
        moduleScripts: ['js/results-app.js'],
        connect: dataOrigin ? [dataOrigin] : [],
        jsonLd: [
          { '@context': 'https://schema.org', '@type': 'WebPage', name: seoTitle.replace(/\s*\|\s*MAYOBE BROS\s*$/i, ''), description: seoDescription, url: abs(p.path), inLanguage: config.language, ...(a.dataset ? { datePublished: p.date.toISOString(), dateModified: a.dataset.verified } : {}), isPartOf: { '@type': 'WebSite', name: config.name, url: abs('/') } },
          { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.href ? `${siteUrl}${c.href}` : abs(p.path) })) },
        ],
      },
      { type: 'post', cat: p.category.slug },
      html,
    );
  }

  /* results-shell.html: the page frame the results Worker (results-worker/) fills in. Same header, footer, styles and scripts as
     every page, with tokens where the Worker writes its own text. noindex; not in sitemaps or the search index. See "Results search pages" in CLAUDE.md. */
  function resultsShell() {
    const html = layout(
      { title: '%%TITLE%%', description: '%%DESC%%', path: '%%PATH%%', noindex: true, adKind: 'results-app', bodyClass: 'page-results', skeletonLeft: true, app: 'results', extraCss: ['css/results.css'], moduleScripts: ['js/results-app.js'], jsonLd: ['__JSONLD__'] },
      { type: 'post', cat: 'educational' },
      '%%MAIN%%',
    );
    const moduleTag = (/\n?(<script type="module" src="[^"]*js\/results-app\.js[^"]*"><\/script>)/.exec(html) || [])[1];
    if (!moduleTag) throw new Error('results shell: the app script tag was not found');
    let out = html
      .replace(/<title>[^<]*<\/title>/, '<title>%%TITLEFULL%%</title>')
      .replace(/<meta name="robots" content="[^"]*">/, '%%ROBOTS%%')
      .replace(/<script type="application\/ld\+json">[^<]*<\/script>/, '%%JSONLD%%')
      .replace(moduleTag, '%%APPJS%%');
    // the link-preview picture: the Worker puts the exam-year's own cover card here (its default is the site card, kept in a comment)
    const ogImage = (/<meta property="og:image" content="([^"]+)">/.exec(out) || [])[1];
    if (!ogImage) throw new Error('results shell: og:image was not found');
    out = out.split(ogImage).join('%%OGIMG%%');
    // the picture's description (search engines and screen readers use it): the Worker writes the exam-year's own words here
    out = out
      .replace(/(<meta property="og:image:height" content="\d+">)/, '$1\n<meta property="og:image:alt" content="%%OGALT%%">')
      .replace(/(<meta name="twitter:image" content="%%OGIMG%%">)/, '$1\n<meta name="twitter:image:alt" content="%%OGALT%%">');
    for (const t of ['%%TITLEFULL%%', '%%ROBOTS%%', '%%JSONLD%%', '%%APPJS%%', '%%MAIN%%', '%%OGIMG%%', '%%OGALT%%']) if (!out.includes(t)) throw new Error(`results shell: token ${t} is missing`);
    return `${out.replace(/\n+$/, '')}\n<!--app-js:${moduleTag}-->\n<!--og-image:${ogImage}-->\n`;
  }

  // Where the past-paper PDFs are read from (config.pastPapers.pdfBase: a path on this site, or the https address of the file host)
  function pdfSource() {
    const raw = String((config.pastPapers || {}).pdfBase || '/pdf').replace(/\/$/, '');
    const isAbs = /^https?:\/\//.test(raw);
    let origin = '';
    try { origin = isAbs ? new URL(raw).origin : ''; } catch { origin = ''; }
    const base = isAbs ? raw : u(raw);
    // the view patches (/view/<hash>.mbv) are served next to the PDFs by the same host
    return { base, view: base.replace(/\/pdf$/, '/view'), origin };
  }

  /* The past papers page (front matter `app: papers`): hero with the year's cover, filter, one card per subject (papers and solutions) and the in-site reader.
     Built from content/papers-manifest.json (see scripts/lib/papers-app.mjs); the PDFs are read from config.pastPapers.pdfBase. */
  // The two ads of a past papers page: under the hero, and after everything the page holds. The papers themselves (the cards and the reader) stay clear of them.
  function withPaperAds(html, ad) {
    const top = ad.slot('papersTop'), end = ad.slot('papersEnd');
    let out = top ? html.replace('\n<section class="pp-body">', () => `\n${top}\n<section class="pp-body">`) : html;
    const at = end ? out.lastIndexOf('</div></section>') : -1;
    if (at >= 0) out = `${out.slice(0, at)}${end}\n${out.slice(at)}`;
    return out;
  }
  function papersAppPage(p) {
    const ad = adsFor('papers');
    const a = p.app;
    const { base: pdfBase, view: viewBase, origin: pdfOrigin } = pdfSource();
    const ex = PAPER_EXAMS[a.cat];
    const siblings = posts.filter((x) => x.app && x.app.type === 'papers' && x.app.cat === a.cat).map((x) => ({ year: x.app.year, href: u(x.path) }));
    const html = papersAppHtml(p, { u, e, image: resolveImage(p.image), imageAlt: p.imageAlt, siblings, labelHref: u(`/category/${p.category.slug}/${p.label.slug}/`), pdfBase, viewBase, trust: pdfOrigin ? [pdfOrigin] : [], subjectHref: (slug) => u(`/past-papers/${a.cat}/${slug}/${a.year}/`) });
    const crumbs = [
      { name: 'Home', href: u('/') },
      { name: p.category.name, href: u(`/category/${p.category.slug}/`) },
      { name: p.label.name, href: u(`/category/${p.category.slug}/${p.label.slug}/`) },
      { name: `${ex.abbr} ${a.year}`, href: '' },
    ];
    return layout(
      {
        title: p.metaTitle || p.title,
        description: p.metaDescription || p.excerpt,
        path: p.path,
        share: `post-${p.slug}`,
        imageAlt: p.imageAlt,
        type: 'website',
        adKind: 'results-app',
        ads: ad,
        bodyClass: 'page-papers',
        skeletonLeft: true,
        app: 'papers',
        pdfjs: true,
        extraCss: ['css/papers.css'],
        moduleScripts: ['js/papers-app.js'],
        connect: pdfOrigin ? [pdfOrigin] : [],
        jsonLd: [
          { '@context': 'https://schema.org', '@type': 'CollectionPage', name: a.dataset.solutions ? yearH1(a.cat, a.year, a.dataset) : p.title.replace(/\s*\|\s*MAYOBE BROS\s*$/i, ''), description: p.excerpt, url: abs(p.path), inLanguage: config.language, isPartOf: { '@type': 'WebSite', name: config.name, url: abs('/') }, about: `${ex.name} ${a.year}` },
          { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.href ? `${siteUrl}${c.href}` : abs(p.path) })) },
        ],
      },
      { type: 'post', cat: p.category.slug },
      withPaperAds(html, ad),
    );
  }

  /* The pages under /past-papers/ (docs/past-papers-publishing.md): one page for every exam + subject + year (what the QR code on the paper and on its solution opens)
     and one hub for every exam + subject. Made from content/papers-manifest.json by scripts/lib/papers-pages.mjs. */
  function papersPageShell(exam, year, title, description, path, indexable, jsonLdExtra, body) {
    const ad = adsFor('papers');
    const { origin: pdfOrigin } = pdfSource();
    const yp = posts.find((x) => x.app && x.app.type === 'papers' && x.app.exam === `${exam}-${year}`) || posts.find((x) => x.app && x.app.type === 'papers' && x.app.cat === exam);
    return layout(
      {
        title, description, path,
        share: yp ? `post-${yp.slug}` : '',
        imageAlt: yp ? yp.imageAlt : '',
        type: 'website',
        noindex: !indexable,
        adKind: 'results-app',
        ads: ad,
        bodyClass: 'page-papers',
        skeletonLeft: true,
        app: 'papers',
        pdfjs: true,
        extraCss: ['css/papers.css'],
        moduleScripts: ['js/papers-app.js'],
        connect: pdfOrigin ? [pdfOrigin] : [],
        jsonLd: jsonLdExtra,
      },
      { type: 'post', cat: yp ? yp.category.slug : 'educational' },
      withPaperAds(body, ad),
    );
  }
  function papersCtx(exam, year) {
    const yp = posts.find((x) => x.app && x.app.type === 'papers' && x.app.exam === `${exam}-${year}`) || posts.find((x) => x.app && x.app.type === 'papers' && x.app.cat === exam);
    const { base: pdfBase, view: viewBase, origin: pdfOrigin } = pdfSource();
    const cat = yp ? yp.category.slug : 'educational', lab = yp ? yp.label.slug : 'examination-past-papers';
    return {
      u, e, pdfBase, viewBase, trust: pdfOrigin ? [pdfOrigin] : [],
      labelHref: u(`/category/${cat}/${lab}/`), sectionHref: u(`/category/${cat}/${lab}/${SECTION_OF(exam)}/`),
      yearPostHref: year ? u(`/post/${cat}/${lab}/${yearPostSlug(exam, year)}/`) : '',
      contactHref: u('/contact/'),
      cat, lab,
    };
  }
  const papersCrumbLd = (crumbs, here) => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.href ? `${siteUrl}${c.href}` : abs(here) })) });
  function papersSubjectYearPage(page, hub, sameYear) {
    const ex = PAPER_EXAMS[page.exam];
    const meta = subjectYearMeta(page, { indexFrom: (config.pastPapers || {}).indexFrom });
    const ctx = { ...papersCtx(page.exam, page.year), sameYear };
    const html = subjectYearHtml(page, ctx, hub);
    const names = nameForms(page.name);
    const crumbs = [
      { name: 'Home', href: u('/') }, { name: 'Past papers', href: ctx.labelHref }, { name: ex.abbr, href: ctx.sectionHref },
      { name: names[names.length - 1], href: u(hub.path) }, { name: String(page.year), href: '' },
    ];
    return papersPageShell(page.exam, page.year, meta.title, meta.description, page.path, meta.indexable, [
      { '@context': 'https://schema.org', '@type': 'WebPage', name: meta.h1, description: meta.description, url: abs(page.path), inLanguage: config.language, isPartOf: { '@type': 'WebSite', name: config.name, url: abs('/') }, about: `${ex.name} ${page.year}: ${page.name}`, ...(page.updated ? { dateModified: page.updated } : {}) },
      papersCrumbLd(crumbs, page.path),
    ], html);
  }
  function papersSubjectHubPage(hub, others) {
    const ex = PAPER_EXAMS[hub.exam];
    const meta = subjectHubMeta(hub);
    const ctx = { ...papersCtx(hub.exam, hub.last), otherSubjects: others };
    const html = subjectHubHtml(hub, ctx);
    const names = nameForms(hub.name);
    const crumbs = [
      { name: 'Home', href: u('/') }, { name: 'Past papers', href: ctx.labelHref }, { name: ex.abbr, href: ctx.sectionHref }, { name: names[names.length - 1], href: '' },
    ];
    return papersPageShell(hub.exam, hub.last, meta.title, meta.description, hub.path, meta.indexable, [
      { '@context': 'https://schema.org', '@type': 'CollectionPage', name: meta.h1, description: meta.description, url: abs(hub.path), inLanguage: config.language, isPartOf: { '@type': 'WebSite', name: config.name, url: abs('/') }, about: `${ex.name}: ${hub.name}` },
      papersCrumbLd(crumbs, hub.path),
    ], html);
  }

  function post(p, idx) {
    if (p.app) return p.app.type === 'papers' ? papersAppPage(p) : resultsAppPage(p);
    const related = posts
      .filter((x) => x.slug !== p.slug)
      .map((x) => ({ x, s: (x.category.slug === p.category.slug ? 3 : 0) + (x.label && x.label.slug === p.label?.slug ? 2 : 0) + x.tags.filter((t) => p.tags.includes(t)).length }))
      .sort((a, b) => b.s - a.s || b.x.date - a.x.date)
      .map((r) => r.x);
    const ranked = related;
    const newer = idx > 0 ? posts[idx - 1] : null;
    const older = idx < posts.length - 1 ? posts[idx + 1] : null;
    const crumbs = [['Home', u('/')], [p.category.name, u(`/category/${p.category.slug}/`)]];
    if (p.label) crumbs.push([p.label.name, u(`/category/${p.category.slug}/${p.label.slug}/`)]);
    crumbs.push([p.title, '']);
    const tocItems = p.toc.filter((t) => t.level === 2 || t.level === 3);
    const toc = p.toc.filter((t) => t.level === 2).length >= 3 ? `<nav class="toc" aria-label="Table of contents"><details open data-toc-details><summary class="aside-title">${icon('list', 16)} <span class="toc-text"><span class="toc-label">In this article</span><span class="toc-now" data-toc-now aria-hidden="true" hidden></span></span></summary>${tocList(tocItems)}</details></nav>` : '';
    const author = authorOf(p.author);
    const authorName = author ? `<a href="${u(`/author/${author.slug}/`)}" rel="author">${e(p.author)}</a>` : `<span>${e(p.author)}</span>`;
    const latest = posts.filter((x) => x.slug !== p.slug).slice(0, 4);
    // the ads manager on an article: under the breadcrumbs, in the text (placed when the page is printed, so the stored article, its word
    // count, its contents list and its JSON-LD never change), after the text, and in the sidebar
    const ad = adsFor('post');
    ad.useVideo(p.html); // a video of the site's own in the article: an advert may play before it (js/ads-video.js)
    const body = `<article class="post">
  ${hero({
    kind: 'post',
    image: resolveImage(p.heroImage || p.image || p.category.image || config.heroImage),
    alt: (p.heroImage ? p.heroImageAlt : p.imageAlt) || '',
    title: e(p.title),
    sub: p.excerpt,
    extra: `<div class="post-chips">
      <a class="badge badge-link" href="${u(`/category/${p.category.slug}/`)}">${e(p.category.name)}</a>
      ${p.label ? `<a class="badge badge-soft" href="${u(`/category/${p.category.slug}/${p.label.slug}/`)}">${e(p.label.name)}</a>` : ''}
    </div>
    <div class="post-meta">
      <span class="meta-item">${icon('user', 16)} ${authorName}</span>
      <span class="meta-item">${icon('calendar', 16)} ${timeTag(p.date, true)}</span>
      ${p.updated && p.updated > p.date ? `<span class="meta-item">Updated ${timeTag(p.updated, true)}</span>` : ''}
      ${api ? `<a class="meta-item meta-link" href="#comments">${icon('message', 16)} <span data-comment-count-link>Comments</span></a>` : ''}
    </div>`,
  })}
  <div class="post-crumbs wrap">${breadcrumbs(crumbs)}</div>${adLine(ad.slot('postTop'), '  ')}
  <div class="post-layout wrap">
    <aside class="post-toc">${toc}</aside>
    <div class="post-main">
      <div class="post-tools">
        ${shareBar(p)}
        <button class="listen-btn" type="button" data-listen hidden aria-pressed="false" aria-controls="listen-player" title="Listen to this article">
          <span class="listen-ico">${icon('headphones', 20, 'i-head')}<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span></span>
          <span class="listen-text"><span data-listen-label>Listen</span><span class="listen-long"> to this article</span><span class="listen-time" data-listen-time></span></span>
        </button>
      </div>
      <div class="article-content" id="article">
${ad.inText(p.html)}
      </div>${adLine(ad.slot('postEnd'), '      ')}
      <div class="post-end">
      ${p.imageCredit ? `<p class="image-credit">${icon('image', 15)} ${e(p.imageCredit)}${p.imageSource ? ` · <a href="${e(p.imageSource)}" target="_blank" rel="noopener noreferrer">source</a>` : ''}</p>` : ''}
      ${p.tags.length ? `<div class="post-tags"><span>${icon('tag', 16)} Tags</span>${p.tags.map((t) => `<a class="chip" href="${tagHref(t)}">${e(t)}</a>`).join('')}</div>` : ''}
      ${engageBlock(p)}
        ${shareBar(p, 'Found this useful? Share it', 'share-end')}
      ${author ? `<div class="author-box">${authorAvatar(author, 'ap-sm')}<div><p class="author-name">Written by <a href="${u(`/author/${author.slug}/`)}">${e(author.name)}</a>${author.role ? `<span class="author-role">${e(author.role)}</span>` : ''}</p><p>${e(author.bio)}</p><a class="author-more" href="${u(`/author/${author.slug}/`)}">All articles by ${e(author.name)} ${icon('arrowRight', 15)}</a></div></div>` : ''}
      <p class="post-disclaimer">This article is for general information only. Check the official sources linked above before you make decisions about money, health, study or work. Spotted a mistake? <a href="mailto:${e(config.contact.general)}?subject=Correction:%20${encodeURIComponent(p.title)}">Tell us</a> and we will fix it. See our <a href="${u('/editorial-policy/')}">Editorial Policy</a>.</p>
        ${postNav(older, newer)}
      </div>
    </div>
    ${postRail(p, ranked[0], ranked.slice(1, 6), Object.fromEntries(SIDE_SPOTS.map((s) => [s, ad.slot(SIDE_PLACES[s])])))}
  </div>
</article>
${related.length ? `<section class="section section-alt">
  <div class="wrap">
    ${sectionHead('Keep reading', 'All posts', u('/post/'))}
    ${grid(related.slice(0, 3))}
  </div>
</section>` : ''}
${listenPlayer()}
${newsletter ? oldBlogPrompt() : ''}
<button class="to-top" type="button" data-to-top aria-label="Back to top" hidden>${icon('arrowUp', 20)}</button>`;
    const published = p.date.toISOString();
    const modified = (p.updated || p.date).toISOString();
    return layout(
      {
        title: p.metaTitle || p.title,
        description: p.metaDescription || p.excerpt,
        path: p.path,
        share: `post-${p.slug}`,
        imageAlt: p.imageAlt,
        type: 'article',
        adKind: 'post',
        ads: ad,
        preload: resolveImage(p.heroImage || p.image || p.category.image || config.heroImage),
        article: { published, modified, section: p.category.name, author: p.author, authorUrl: author ? abs(`/author/${author.slug}/`) : '', tags: p.tags },
        bodyClass: 'page-post',
        listen: true,
        // a post with a ::pdf line gets the card's look, its script and the reader's WebAssembly allowance, and no other post does
        ...(p.html.includes('data-pdf-embed') ? { pdfjs: true, extraCss: ['css/pdf-embed.css'], moduleScripts: ['js/pdf-embed.js'] } : {}),
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'Article',
            headline: p.title,
            description: p.excerpt,
            image: [p.image ? absImage(p.image) : absImage(config.orgLogo || config.logo)],
            datePublished: published,
            dateModified: modified,
            author: { '@type': 'Person', name: p.author, ...(author ? { '@id': `${abs(`/author/${author.slug}/`)}#person`, url: abs(`/author/${author.slug}/`) } : {}) },
            publisher: orgJson(),
            mainEntityOfPage: { '@type': 'WebPage', '@id': abs(p.path) },
            articleSection: p.category.name,
            keywords: p.tags.join(', ') || undefined,
            wordCount: p.words,
            inLanguage: config.language,
          },
          { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c[0], item: c[1] ? `${siteUrl}${c[1]}` : abs(p.path) })) },
        ],
      },
      { type: 'post', cat: p.category.slug },
      body,
    );
  }

  // Tiny redirect page so an old/alternate URL keeps working (GitHub Pages has no server redirects).
  // The stub also carries the preview tags of the post it points to: an app that does not follow meta refreshes (WhatsApp, for one) would
  // otherwise show a bare "Redirecting" card when someone shares an old address.
  function aliasStub(fromPath, toPath, title, p = null) {
    const to = abs(toPath);
    const si = p ? shareImage(`post-${p.slug}`, p.imageAlt) : null;
    const og = si
      ? `
<meta property="og:site_name" content="${e(config.name)}"><meta property="og:type" content="article"><meta property="og:title" content="${e(title)}"><meta property="og:description" content="${e(p.metaDescription || p.excerpt)}"><meta property="og:url" content="${to}">
<meta property="og:image" content="${si.url}"><meta property="og:image:secure_url" content="${si.url}"><meta property="og:image:type" content="${si.type}"><meta property="og:image:width" content="${si.w}"><meta property="og:image:height" content="${si.h}">${si.alt ? `<meta property="og:image:alt" content="${e(si.alt)}">` : ''}
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${si.url}">`
      : '';
    return `<!doctype html>
<html lang="${config.language}"><head><meta charset="utf-8"><title>${e(title)}</title>${og}
<link rel="canonical" href="${to}">
<meta http-equiv="refresh" content="0; url=${u(toPath)}"><meta name="viewport" content="width=device-width, initial-scale=1">
<script>location.replace(${JSON.stringify(u(toPath))}+location.search+location.hash)</script></head>
<body><p>This page has moved to <a href="${u(toPath)}">${e(title)}</a>.</p></body></html>
`;
  }

  /* ------------------------------------------------------- xml & friends */
  const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // sitemap.xml is an index. It lists child sitemaps by type (pages, posts, categories, labels, images, videos), and each child holds at most
  // `sitemapUrlsPerFile` addresses (default 200). When a type grows past that, the next file appears on its own: posts-sitemap2.xml, and so on.
  // Company and legal pages are noindex on purpose, so they are left out. People get the same lists as ordinary web pages under /sitemap/
  // (sitemapHtml below), because browsers are dropping the XSLT that styled the XML.
  function sitemapData() {
    const perFile = Math.max(1, Number(config.sitemapUrlsPerFile) || 200);
    const day = (d) => (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);
    const newest = posts[0]?.updated || posts[0]?.date || new Date();
    // a results post changes when its data is checked again (the date shown on the page), not when the post file was written
    const when = (p) => {
      const base = p.updated || p.date;
      const d = p.app && p.app.dataset && (p.app.dataset.verified || p.app.dataset.updated); // results: the day the data was checked; past papers: the newest paper or solution
      const v = d ? new Date(`${d}T00:00:00Z`) : null;
      return v && !Number.isNaN(v.getTime()) && v > base ? v : base;
    };
    const url = (loc, lastmod, changefreq, priority, extra = '', info = {}) =>
      ({ loc, lastmod, info, xml: `  <url><loc>${xml(loc)}</loc><lastmod>${day(lastmod)}</lastmod>${changefreq ? `<changefreq>${changefreq}</changefreq><priority>${priority}</priority>` : ''}${extra}</url>` });

    const pageUrls = [url(abs('/'), newest, 'daily', '1.0', '', { title: 'Home' }), url(abs('/post/'), newest, 'daily', '0.8', '', { title: 'All posts' })];
    if (mostRead || posts.some((x) => x.featured)) pageUrls.push(url(abs('/popular/'), newest, 'weekly', '0.6', '', { title: 'Popular posts' }));
    pageUrls.push(url(abs('/category/'), newest, 'weekly', '0.6', '', { title: 'Categories' }), url(abs('/label/'), newest, 'weekly', '0.4', '', { title: 'Topics' }));
    for (const t of tagTopics) if (t.list.length >= 3) pageUrls.push(url(abs(`/tag/${t.slug}/`), when(t.list[0]), 'weekly', '0.5', '', { title: `Tag: ${t.name || t.slug}` }));
    for (const a of authors) pageUrls.push(url(abs(`/author/${a.slug}/`), newest, 'monthly', '0.4', '', { title: `Author: ${a.name}` }));

    const indexable = posts.filter((p) => !p.app || p.app.type === 'papers' || p.app.dataset);
    const postUrls = indexable.map((p) => url(abs(p.path), when(p), 'monthly', '0.9', '', { title: p.title, note: p.category.name }));

    const categoryUrls = [];
    const labelUrls = [];
    for (const c of categories.filter((x) => !x.empty)) {
      const latest = posts.find((p) => p.category.slug === c.slug);
      categoryUrls.push(url(abs(`/category/${c.slug}/`), latest ? when(latest) : newest, 'weekly', '0.8', '', { title: c.name }));
      for (const l of c.labels) {
        const mine = posts.filter((x) => x.category.slug === c.slug && x.label?.slug === l.slug);
        if (mine.length >= 3) labelUrls.push(url(abs(`/category/${c.slug}/${l.slug}/`), when(mine[0]), 'weekly', '0.6', '', { title: `${l.name} in ${c.name}` }));
        // sections under a label (the sub-menu): listed when they carry their own results portal or have at least three articles (same rule as the page's noindex)
        for (const s of l.sections || []) {
          const inSection = mine.filter((x) => x.sections.includes(s.slug));
          if (s.portal || inSection.length >= 3) labelUrls.push(url(abs(`/category/${c.slug}/${l.slug}/${s.slug}/`), inSection[0] ? when(inSection[0]) : newest, 'weekly', '0.6', '', { title: s.name }));
        }
      }
    }

    // the pages under /past-papers/: subject hubs with three or more years and subject-year pages that have the paper's own facts (the same rule as their noindex);
    // lastmod is the date the newest paper or solution of the page was published, never the build date
    const paperUrls = [];
    if (paperPages) {
      const when2 = (d) => (d ? new Date(`${d}T00:00:00Z`) : newest);
      // newest years first (owner's roll-out: everything indexable at once, but the newest papers lead)
      paperPages.pages.sort((a, b) => b.year - a.year);
      for (const h of paperPages.hubs) if (subjectHubMeta(h).indexable) paperUrls.push(url(abs(h.path), when2(h.updated), 'monthly', '0.6', '', { title: subjectHubMeta(h).title, note: 'Subject' }));
      for (const pg of paperPages.pages) { const m = subjectYearMeta(pg, { indexFrom: (config.pastPapers || {}).indexFrom }); if (m.indexable) paperUrls.push(url(abs(pg.path), when2(pg.updated), 'monthly', '0.7', '', { title: m.title, note: 'Paper' })); }
    }

    // pictures: the cover and every picture inside the article, on the article's address
    const imageUrls = [];
    for (const p of indexable) {
      const srcs = new Map();
      if (p.image) srcs.set(absImage(p.image), p.imageAlt || p.title);
      for (const m of p.html.matchAll(/<img\b[^>]*?\ssrc="([^"]+)"[^>]*>/gi)) {
        const src = /^https?:\/\//i.test(m[1]) ? m[1] : m[1].startsWith('/') ? `${siteUrl}${m[1]}` : '';
        if (!src || srcs.has(src)) continue;
        const alt = /\salt="([^"]*)"/i.exec(m[0]);
        srcs.set(src, (alt && alt[1].trim()) || p.title);
      }
      if (!srcs.size) continue;
      const extra = [...srcs].slice(0, 1000).map(([loc, title]) => `\n    <image:image><image:loc>${xml(loc)}</image:loc><image:title>${xml(String(title).slice(0, 200))}</image:title></image:image>`).join('');
      imageUrls.push(url(abs(p.path), when(p), '', '', `${extra}\n  `, { title: p.title, thumb: [...srcs.keys()][0], note: `${srcs.size} ${srcs.size === 1 ? 'picture' : 'pictures'}` }));
    }

    // videos: own files and YouTube videos named with ::video and ::youtube lines
    const videoUrls = [];
    for (const p of posts) {
      for (const v of p.videos || []) {
        const yt = v.kind === 'youtube' ? /(?:youtu\.be\/|[?&]v=|\/embed\/)([A-Za-z0-9_-]{11})/.exec(v.src) : null;
        if (v.kind === 'youtube' && !yt) continue;
        const thumb = absImage(v.poster || p.image);
        if (!thumb) continue;
        const target = yt ? `<video:player_loc>https://www.youtube.com/embed/${yt[1]}</video:player_loc>` : `<video:content_loc>${xml(/^https?:\/\//i.test(v.src) ? v.src : abs(`/${v.src.replace(/^\//, '')}`))}</video:content_loc>`;
        const title = (v.caption || p.title).slice(0, 100);
        const desc = (v.caption || p.excerpt || p.title).slice(0, 2000);
        videoUrls.push(url(abs(p.path), when(p), '', '', `\n    <video:video><video:thumbnail_loc>${xml(thumb)}</video:thumbnail_loc><video:title>${xml(title)}</video:title><video:description>${xml(desc)}</video:description>${target}</video:video>\n  `, { title: p.title, thumb, note: title }));
      }
    }

    const groups = [
      { type: 'pages', stem: 'pages-sitemap', name: 'Pages', title: 'Home, lists, topics and authors', blurb: 'The home page, article lists, tag pages and author pages.', list: pageUrls },
      { type: 'posts', stem: 'posts-sitemap', name: 'Posts', title: 'All published articles', blurb: 'Every article, with the date it was last changed.', list: postUrls },
      { type: 'category', stem: 'category-sitemap', name: 'Categories', title: 'Category pages', blurb: 'One page for each topic area.', list: categoryUrls },
      { type: 'label', stem: 'label-sitemap', name: 'Labels', title: 'Topic label pages', blurb: 'Label pages that have at least three articles, and the sections under a label.', list: labelUrls },
      { type: 'papers', stem: 'papers-sitemap', name: 'Past papers', title: 'Past paper pages', blurb: 'One page for each exam, subject and year, and one for each subject across the years.', list: paperUrls },
      { type: 'image', stem: 'image-sitemap', name: 'Images', title: 'Pictures in the articles', blurb: 'Each article with its cover and body pictures.', list: imageUrls },
      { type: 'video', stem: 'video-sitemap', name: 'Videos', title: 'Videos in the articles', blurb: 'Each article that has a video.', list: videoUrls },
    ].filter((g) => g.list.length);
    // every file of every type: its name, its position and the addresses in it
    const parts = [];
    for (const g of groups) {
      const total = Math.ceil(g.list.length / perFile);
      for (let i = 0; i < g.list.length; i += perFile) parts.push({ g, n: i / perFile + 1, total, start: i + 1, items: g.list.slice(i, i + perFile) });
    }
    return { day, parts, NS: { image: ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"', video: ' xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"' } };
  }

  function sitemaps() {
    const { day, parts, NS } = sitemapData();
    const head = `<?xml version="1.0" encoding="UTF-8"?>\n<?xml-stylesheet type="text/xsl" href="${u('/sitemap.xsl')}"?>\n`;
    const files = new Map();
    const index = [];
    for (const { g, n, total, start, items } of parts) {
      const name = `${g.stem}${n}.xml`;
      // a note for the styled view (sitemap.xsl): which type, which part, the number of its first address and the neighbouring files
      const note = `<!-- mb-sitemap type=${g.type} part=${n} of=${total} start=${start}${n > 1 ? ` prev=${u(`/${g.stem}${n - 1}.xml`)}` : ''}${n < total ? ` next=${u(`/${g.stem}${n + 1}.xml`)}` : ''} -->\n`;
      files.set(name, `${head}${note}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${NS[g.type] || ''}>\n${items.map((x) => x.xml).join('\n')}\n</urlset>\n`);
      const last = items.reduce((a, x) => (x.lastmod > a ? x.lastmod : a), items[0].lastmod);
      index.push(`  <sitemap><loc>${xml(abs(`/${name}`))}</loc><lastmod>${day(last)}</lastmod></sitemap>`);
    }
    // The results Worker's sitemap (/results/sitemap.xml) is an index itself, and the protocol does not allow an index inside an index, so it is NOT
    // listed here: robots.txt names it as its own "Sitemap:" line (see robots()), and it is submitted on its own in Search Console and Bing.
    files.set('sitemap.xml', `${head}<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${index.join('\n')}\n</sitemapindex>\n`);
    return files;
  }

  // The same lists as ordinary web pages for people: /sitemap/ (the index), then /sitemap/posts-1/, /sitemap/posts-2/ and so on.
  // They are noindex (search engines read the XML), and they work in every browser.
  function sitemapHtml() {
    const { day, parts } = sitemapData();
    const out = new Map();
    const local = (s) => (String(s).startsWith(siteUrl) ? String(s).slice(siteUrl.length) : s);
    const pathOf = ({ g, n }) => `/sitemap/${g.type}-${n}/`;
    const image = heroFor('sitemap');
    const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

    const cards = parts.map((pt) => {
      const last = pt.items.reduce((a, x) => (x.lastmod > a ? x.lastmod : a), pt.items[0].lastmod);
      return `<li><a class="sm-card" href="${u(pathOf(pt))}">
  <span class="sm-kind">${e(pt.g.name)}${pt.total > 1 ? ` &middot; part ${pt.n}` : ''}</span>
  <h2>${e(pt.g.title)}</h2>
  <p>${e(pt.g.blurb)}</p>
  <span class="sm-meta">${count(pt.items.length, 'address', 'addresses')} &middot; changed ${day(last)}</span>
  <span class="sm-open">Open the list ${icon('arrowRight', 16)}</span>
</a></li>`;
    });
    out.set('/sitemap/', layout(
      { title: 'Sitemap', description: describe(`A complete index of every article and page on ${config.name}, grouped by type.`, 'Open a list, then choose any article.', 1), path: '/sitemap/', noindex: true, adKind: 'page', preload: image },
      {},
      `${hero({ image, title: 'Sitemap', sub: `Every article and page on ${config.name}, grouped by type. Open a list, then choose any address.` })}
<section class="section"><div class="wrap">
  <ul class="sm-grid">${cards.join('')}</ul>
  <p class="sm-note">Search engines read the XML version, <a href="${u('/sitemap.xml')}">sitemap.xml</a>. About, Contact, Work with us and the policy pages are not listed.</p>
</div></section>`,
    ));

    for (const pt of parts) {
      const { g, n, total, start, items } = pt;
      const label = total > 1 ? `${g.name} sitemap, part ${n} of ${total}` : `${g.name} sitemap`;
      const rows = items.map((x, k) => `<tr>
  <td class="sm-n">${start + k}</td>
  <td class="sm-t">${x.info.thumb ? `<img class="sm-thumb" src="${e(local(x.info.thumb))}" alt="" width="72" height="48" loading="lazy" decoding="async">` : ''}<span class="sm-tt"><a href="${local(x.loc)}">${e(x.info.title)}</a>${x.info.note ? `<small>${e(x.info.note)}</small>` : ''}</span></td>
  <td class="sm-d">${day(x.lastmod)}</td>
</tr>`).join('');
      const prev = n > 1 ? `<a class="btn btn-outline" rel="prev" href="${u(pathOf({ g, n: n - 1 }))}">${icon('arrowLeft', 16)} Previous list</a>` : '<span></span>';
      const next = n < total ? `<a class="btn btn-outline" rel="next" href="${u(pathOf({ g, n: n + 1 }))}">Next list ${icon('arrowRight', 16)}</a>` : '<span></span>';
      out.set(pathOf(pt), layout(
        { title: label, description: describe(`${g.blurb} Addresses ${start} to ${start + items.length - 1} on ${config.name}.`, 'Choose any address to open it.', 1), path: pathOf(pt), noindex: true, adKind: 'page', preload: image },
        {},
        `${hero({ image, title: e(label), sub: `${g.blurb} Addresses ${start} to ${start + items.length - 1}. Choose any address to open it.` })}
<section class="section"><div class="wrap">
  <div class="sm-table-wrap"><table class="sm-table">
    <caption class="sr-only">${e(label)}</caption>
    <thead><tr><th scope="col">#</th><th scope="col">${g.type === 'posts' ? 'Article' : 'Page'}</th><th scope="col">Last changed</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  <nav class="sm-pager" aria-label="Sitemap lists">${prev}<a class="btn btn-outline" href="${u('/sitemap/')}">All lists</a>${next}</nav>
</div></section>`,
      ));
    }
    return out;
  }

  // /rss/ is the page people open. feed.xml itself is plain XML for feed readers (browsers show it as code), so no visible link points at it.
  function rssPage() {
    const feedUrl = abs('/feed.xml');
    const latest = posts.slice(0, 5);
    const image = heroFor('rss');
    const faq = [
      ['Does it cost anything, and do I need an account?', 'No. The feed is free and you do not need to sign up with us. Some reader apps ask you to make an account with them, which is their rule, not ours.'],
      ['Do you know who follows the feed?', `No. Your reader asks our site for the feed file, in the same way a browser asks for a web page. We do not collect names or email addresses through the feed. Our hosting provider handles technical data as described in the <a href="${u('/privacy-policy/')}">Privacy Policy</a>.`],
      ['How do I stop following?', 'Remove the feed from your reader app. Nothing else is needed.'],
      ['Does the feed have the whole article?', `No. Each item has the title, a short summary and a link, so your reader tells you what is new and takes you to the article. The full article, with its pictures, videos and the "Listen to this article" button, is on the website.`],
    ];
    return layout(
      { title: 'Follow with RSS', description: describe(`Get new ${config.name} articles in your feed reader. Copy the feed address, paste it into a reader and read for free.`, 'No account or email needed.', 1), path: '/rss/', noindex: true, adKind: 'page', preload: image },
      {},
      `${hero({ image, title: 'Follow with RSS', sub: 'New articles in the app you choose. No account and no email needed.' })}
<section class="section"><div class="wrap wrap-narrow">
  <div class="rss-box">
    <h2 class="rss-h">${icon('rss', 22)} Your feed address</h2>
    <p>Copy this address and paste it into a feed reader.</p>
    <div class="rss-copy">
      <input id="rss-url" class="rss-url" type="text" readonly value="${e(feedUrl)}" aria-label="Feed address" spellcheck="false" autocomplete="off">
      <button class="btn btn-primary" type="button" data-copy="#rss-url" hidden>Copy address</button>
    </div>
    <p class="rss-status" role="status" aria-live="polite"></p>
    <p class="rss-raw">The feed file itself is plain XML made for apps, so it looks technical in a browser. <a href="${u('/feed.xml')}">Open the feed file</a> if you want to see it.</p>
  </div>
  <div class="prose-page">
    <h2>What is RSS?</h2>
    <p>RSS is a simple way to get the new articles of a website in one place. You choose an app, add the feed address once, and the app shows new articles when we publish them. You do not need to visit the site to check.</p>
    <h2>How to follow in three steps</h2>
    <ol>
      <li><strong>Pick a feed reader.</strong> Examples are Feedly, Inoreader, NetNewsWire and Thunderbird. We have no link with these apps and do not endorse them.</li>
      <li><strong>Copy the address above.</strong> Press the Copy address button.</li>
      <li><strong>Add it in your reader.</strong> Look for "Add feed", "Add subscription" or a plus button, and paste the address.</li>
    </ol>
    <h2>The latest articles in the feed</h2>
    <ul class="rss-latest">${latest.map((p) => `<li><a href="${u(p.path)}">${e(p.title)}</a> <span class="rss-date">${timeTag(p.date)}</span></li>`).join('')}</ul>
    <h2>Common questions</h2>
  </div>
  <div class="faq">${faq.map(([q, a]) => `<details><summary>${e(q)}</summary><p>${a}</p></details>`).join('')}</div>
</div></section>`,
    );
  }

  function feed() {
    const items = posts.slice(0, 30);
    return `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/css" href="${u('/feed.css')}"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>${xml(config.name)}</title>
  <link>${abs('/')}</link>
  <description>${xml(config.description)}</description>
  <language>${config.language}</language>
  <lastBuildDate>${(items[0]?.date || new Date()).toUTCString()}</lastBuildDate>
  <atom:link href="${abs('/feed.xml')}" rel="self" type="application/rss+xml"/>
${items.map((p) => `  <item>
    <title>${xml(p.title)}</title>
    <link>${abs(p.path)}</link>
    <guid isPermaLink="true">${abs(p.path)}</guid>
    <pubDate>${p.date.toUTCString()}</pubDate>
    <dc:creator>${xml(p.author)}</dc:creator>
    <category>${xml(p.category.name)}</category>
    <description>${xml(p.excerpt)}</description>
    <content:encoded><![CDATA[${`<p>${e(p.excerpt)}</p><p><a href="${abs(p.path)}">Read the full article on ${e(config.name)}</a></p>`.replace(/\]\]>/g, ']]]]><![CDATA[>')}]]></content:encoded>
  </item>`).join('\n')}
</channel>
</rss>
`;
  }

  function robots() {
    // Every group repeats these rules: a bot with its own group ignores the "*" group (RFC 9309), so a tier A AI bot would otherwise be allowed into
    // the source folders and the candidate files.
    const closed = [
      '# Site sources and notes are not for search results',
      'Disallow: /content/',
      'Disallow: /scripts/',
      'Disallow: /worker/',
      'Disallow: /docs/',
      'Disallow: /CLAUDE.md',
      'Disallow: /DEPLOY.md',
      'Disallow: /README.md',
      'Disallow: /site.config.json',
      'Disallow: /results-shell.html',
      'Disallow: /results/data/',
      // The lists and the small meta files hold centre names and numbers only (no candidate); the pages that search need them to draw, and so does a crawler
      // that renders those pages. The centre files (with the candidates) and everything else under /results/data/ stay closed. The longer rule wins.
      'Allow: /results/data/*/list.json$',
      'Allow: /results/data/*/meta.json$',
    ];
    const ai = config.blockAiCrawlers;
    const lines = [
      ...(ai
        ? [
            `# AI use terms (effective ${AI_TERMS_DATE}): ${abs('/ai-use-terms/')}`,
            '# AI search and answer tools may read this site only with visible credit to Mayobe Bros and a link to the article. AI training and copying',
            '# need written permission: contact the Mayobe Bros Team at ' + abs('/contact/'),
            `License: ${abs('/license.xml')}`,
            '',
          ]
        : []),
      // Googlebot, Bingbot (also feeds Yahoo and DuckDuckGo), YandexBot, Applebot and the link-preview bots are not named anywhere in this file on
      // purpose: they use this group. Google's AdSense crawlers (Mediapartners-Google, AdsBot-Google) ignore this group and are never refused.
      'User-agent: *',
      ...(ai ? ['Content-Signal: search=yes, ai-train=no'] : []),
      'Allow: /',
      ...closed,
      '',
      `Sitemap: ${abs('/sitemap.xml')}`,
      // every single school page has its own sitemap index; the year, A to Z and region lists have another (/results/sitemap.xml holds both and is not named: it would repeat them)
      ...(resultsPagesIndexed(config) ? [...(config.resultsData.index !== 'hubs' ? [`Sitemap: ${abs('/results/sitemap-schools.xml')}`] : []), `Sitemap: ${abs('/results/sitemap-hubs.xml')}`] : []),
    ];
    if (ai) lines.push('', ...aiRobotsGroups({ closed, answers: config.aiAnswers }));
    return lines.join('\n').replace(/\n+$/, '\n');
  }

  function manifest() {
    return (
      JSON.stringify(
        {
          name: config.name,
          short_name: config.name.replace(/\s+/g, ''),
          description: config.slogan,
          id: u('/'),
          start_url: u('/'),
          scope: u('/'),
          display: 'standalone',
          background_color: '#ffffff',
          theme_color: config.themeColor,
          icons: [
            { src: u('/assets/img/icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: u('/assets/img/icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
          ],
          categories: ['news', 'education', 'lifestyle'],
          // long-press the installed icon: straight to the two tools people come for (only pages that exist on this build)
          shortcuts: [
            { name: 'Past papers', short_name: 'Past papers', url: u('/category/educational/examination-past-papers/') },
            { name: 'Exam results', short_name: 'Results', url: u('/category/educational/results/') },
          ],
        },
        null,
        2,
      ) + '\n'
    );
  }

  function searchIndex() {
    return (
      JSON.stringify(
        posts.map((p) => {
          // m / w: version of the email pictures (assets/email/post-, thumb-, video-<slug>), only when the files exist; a: the cover's alt text
          const em = emailImages.get(p.slug) || {};
          const a = emailAlt(p.emailImage ? p.emailImageAlt : p.imageAlt); // with emailImage the email shows that picture, not the cover
          return { t: p.title, u: u(p.path), s: p.slug, e: p.excerpt, c: p.category.name, l: p.label?.name || '', g: p.tags, d: p.date.toISOString().slice(0, 10), i: fallbackImage(p) || '', x: p.text.slice(0, 700), ...(em.m ? { m: em.m } : {}), ...(em.w ? { w: em.w } : {}), ...(a ? { a } : {}) };
        }),
      ) + '\n'
    );
  }

  return { maintenancePage, unpublishedNotice, papersSubjectYearPage, papersSubjectHubPage, resultsShell, authorsIndex, popularList, rssPage, sitemapHtml, tagTopics, tagsIndex, tagsJson, tagPage, home, category, categoriesIndex, labelsIndex, postsDirectory, popular, searchPage, staticPage, authorPage, notFound, post, aliasStub, sitemaps, feed, robots, manifest, searchIndex, helpers: { u, abs } };
}
