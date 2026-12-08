import { app, BrowserWindow, shell } from 'electron';
import { fileURLToPath } from 'node:url';
import { windowOptions, hardenApp, externalHosts, rendererDevUrl } from './window';

declare const __CMS_URL__: string; // set at build time from CMS_URL by electron.vite.config.ts ('' when unset)

// Every renderer runs in the OS sandbox; must be called before 'ready'.
app.enableSandbox();
hardenApp(app, { openExternal: (url) => shell.openExternal(url), hosts: externalHosts(__CMS_URL__) });

function createWindow(): void {
  const win = new BrowserWindow(windowOptions());
  win.once('ready-to-show', () => win.show());
  const devUrl = rendererDevUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL);
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)));
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
