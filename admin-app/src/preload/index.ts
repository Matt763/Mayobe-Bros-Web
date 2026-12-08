// Sandboxed preload (CommonJS). Exposes nothing yet beyond the app version; later tasks add narrow calls here.
import { contextBridge } from 'electron';

declare const __APP_VERSION__: string; // set from package.json by electron.vite.config.ts
const VERSION: string = __APP_VERSION__;

contextBridge.exposeInMainWorld('mayobe', Object.freeze({ version: VERSION }));
