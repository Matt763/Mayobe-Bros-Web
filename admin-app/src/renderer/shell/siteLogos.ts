// The round logo of each website the app knows, shown in the site switcher (shell/SiteSwitcher.svelte). The pictures are
// part of the app (no request leaves the computer). A website with no logo here shows its initials on its own colour.
import mayobe from '../assets/sites/mayobe.png';
import wildlife from '../assets/sites/wildlife.png';

const LOGOS: Record<string, string> = { mayobe, wildlife };

export function siteLogo(id: string): string | null {
  return Object.prototype.hasOwnProperty.call(LOGOS, id) ? LOGOS[id] : null;
}
