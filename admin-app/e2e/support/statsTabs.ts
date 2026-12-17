// The Stats tab strip is one row: a tab that does not fit is kept under the "More" button (each is still a tab).
// These helpers open it when they have to, so a spec names a tab and does not care how wide the window is.
import type { Locator, Page } from '@playwright/test';

/** The tab with this name, wherever it is: in the strip, or (More opened first) in its menu. */
export async function statsTab(win: Page, name: string): Promise<Locator> {
  const tabs = win.getByTestId('stats-tabs');
  const tab = tabs.getByRole('tab', { name, exact: true });
  if ((await tab.count()) === 0) {
    const more = win.getByTestId('stats-more');
    if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
  }
  return tabs.getByRole('tab', { name, exact: true });
}

/** Choose a tab by its name. */
export async function clickTab(win: Page, name: string): Promise<void> {
  await (await statsTab(win, name)).click();
}

/** Every tab name, in order: the strip's, then the ones under More (it is opened and closed again). */
export async function allTabNames(win: Page): Promise<string[]> {
  const tabs = win.getByTestId('stats-tabs');
  const more = win.getByTestId('stats-more');
  if ((await more.count()) === 0) return (await tabs.getByRole('tab').allInnerTexts()).map((t) => t.trim());
  await more.click();
  const all = (await tabs.getByRole('tab').allInnerTexts()).map((t) => t.trim());
  await win.keyboard.press('Escape');
  return all;
}
