// The application menu (Electron review 2026-12-14, I4). Windows and Linux have none (null: the default menu held Reload and the
// developer tools' shortcuts). macOS needs a menu for Cut, Copy and Paste in text fields and for Quit, so it gets an explicit
// minimal one: no View menu, no Reload, no Toggle Developer Tools. Only plain data, so the tests run in plain Node.
import type { MenuItemConstructorOptions } from 'electron';

export function appMenuTemplate(platform: NodeJS.Platform): MenuItemConstructorOptions[] | null {
  if (platform !== 'darwin') return null;
  return [
    { label: 'Mayobe Bros Admin', submenu: [{ role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
    },
  ];
}
