// The sidebar's model: the old panel's sections and order (feature-report.md section 1), with only the screens that
// exist and only those this person may open. Sections left empty are dropped.
import type { Me } from '../lib/forms';
import { mayOpen, BUILT, type Page } from '../lib/pages';
import type { IconName } from '../ui/icons';
import { siteServes, type SiteInfo } from '../lib/sites';

export { BUILT };

export interface NavItem {
  id: Page;
  label: string;
  icon: IconName;
}
export interface NavSection {
  label: string;
  items: NavItem[];
}

const MENU: NavSection[] = [
  { label: 'Main', items: [{ id: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard' }, { id: 'share', label: 'Share app', icon: 'share-2' }] },
  { label: 'Content', items: [{ id: 'posts', label: 'Posts', icon: 'file-text' }, { id: 'site', label: 'Website', icon: 'globe' }, { id: 'media', label: 'Pictures', icon: 'image' }, { id: 'library', label: 'Pictures', icon: 'image' }, { id: 'pages', label: 'Pages', icon: 'file-text' }, { id: 'comments', label: 'Comments', icon: 'message-square' }, { id: 'subscribers', label: 'Subscribers', icon: 'mail' }, { id: 'necta', label: 'NECTA Results', icon: 'graduation-cap' }, { id: 'ads', label: 'Ads', icon: 'megaphone' }] },
  {
    label: 'Insight',
    items: [
      { id: 'stats', label: 'Stats', icon: 'chart-line' },
      { id: 'quality', label: 'Quality', icon: 'chart-column' },
      { id: 'readiness', label: 'AdSense readiness', icon: 'shield-check' },
      { id: 'calendar', label: 'Calendar', icon: 'calendar-days' },
    ],
  },
  {
    label: 'Configuration',
    items: [
      { id: 'team', label: 'Team', icon: 'users' },
      { id: 'activity', label: 'Activity', icon: 'activity' },
      { id: 'settings', label: 'Settings', icon: 'settings' },
    ],
  },
  {
    label: 'Account',
    items: [
      { id: 'account', label: 'Account & Security', icon: 'key-round' },
      { id: 'profile', label: 'Author profile', icon: 'circle-user' },
    ],
  },
];

/** The menu for this person on this website (`site`: null on a server without a list of sites, which shows every screen). `built`: the screens that exist (the app's own list unless a test passes another). */
export function navFor(m: Me | null, built: ReadonlySet<Page> = BUILT, site: SiteInfo | null = null): NavSection[] {
  return MENU.map((s) => ({ label: s.label, items: s.items.filter((i) => built.has(i.id) && mayOpen(m, i.id) && siteServes(site, i.id)) })).filter((s) => s.items.length > 0);
}
