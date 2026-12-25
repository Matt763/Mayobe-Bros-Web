// The installer's configuration (electron-builder.yml) must keep the fuses and identity the Electron review asked for.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { debugSwitch } from '../src/main/window';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const yml = read('../electron-builder.yml');
const pkg = JSON.parse(read('../package.json'));

describe('electron-builder.yml', () => {
  it('names the app and ships only the built files', () => {
    expect(yml).toMatch(/^appId: com\.mayobebros\.admin$/m);
    expect(yml).toMatch(/^productName: Mayobe Bros Admin$/m);
    expect(yml).toMatch(/^asar: true$/m);
    expect(yml).toMatch(/^ {2}- out\/\*\*$/m);
    expect(yml).not.toMatch(/^ {2}- (src|test|e2e)\//m);
  });
  it('sets the fuses of fuses.config.json (file:// privileges stay on: the renderer is loaded from the asar by file://)', () => {
    const fuses = JSON.parse(read('../fuses.config.json')).fuses;
    const map: Record<string, string> = {
      RunAsNode: 'runAsNode',
      EnableCookieEncryption: 'enableCookieEncryption',
      EnableNodeOptionsEnvironmentVariable: 'enableNodeOptionsEnvironmentVariable',
      EnableNodeCliInspectArguments: 'enableNodeCliInspectArguments',
      EnableEmbeddedAsarIntegrityValidation: 'enableEmbeddedAsarIntegrityValidation',
      OnlyLoadAppFromAsar: 'onlyLoadAppFromAsar',
    };
    for (const [k, v] of Object.entries(map)) expect(yml, k).toMatch(new RegExp(`^ {2}${v}: ${fuses[k]}$`, 'm'));
    expect(yml).toMatch(/^ {2}grantFileProtocolExtraPrivileges: true$/m);
  });
  it('is per user on Windows and ready for later updates', () => {
    expect(yml).toMatch(/oneClick: false/);
    expect(yml).toMatch(/perMachine: false/);
    expect(yml).toMatch(/^ {2}provider: \w+$/m);
    expect(yml).toMatch(/artifactName: Mayobe-Admin-\$\{version\}-\$\{arch\}\.\$\{ext\}/);
  });
  it('electron-builder is pinned exactly', () => {
    expect(pkg.devDependencies['electron-builder']).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('debugSwitch', () => {
  it('finds the switches that open a debugging door', () => {
    expect(debugSwitch(['--remote-debugging-port=9222'])).toBe('--remote-debugging-port');
    expect(debugSwitch(['--remote-debugging-pipe'])).toBe('--remote-debugging-pipe');
    expect(debugSwitch(['--inspect=0'])).toBe('--inspect');
    expect(debugSwitch(['--inspect-brk'])).toBe('--inspect-brk');
    expect(debugSwitch(['--remote-allow-origins=*'])).toBe('--remote-allow-origins');
  });
  it('leaves ordinary arguments alone', () => {
    expect(debugSwitch([])).toBeNull();
    expect(debugSwitch(['--no-sandbox', '--user-data-dir=/x', '--inspection-x'])).toBeNull();
  });
});

describe('the app icon and the window class (0.2.1)', () => {
  it('ships the full Linux icon set from build/icons', () => {
    expect(yml).toMatch(/^ {2}icon: build\/icons$/m);
    for (const s of [16, 24, 32, 48, 64, 96, 128, 192, 256, 512]) {
      expect(() => read(`../build/icons/${s}x${s}.png`), `${s}x${s}`).not.toThrow();
    }
  });
  it('StartupWMClass is the window class Electron reports (the app name from package.json); desktopName matches the desktop file', () => {
    expect(yml).toMatch(new RegExp(`^ {6}StartupWMClass: ${pkg.name}$`, 'm'));
    expect(pkg.desktopName).toBe('mayobe-admin.desktop');
  });
});

describe('the install script (0.2.1)', () => {
  it('refreshes the icon cache, guarded so a missing tool never fails the install, and keeps the sandbox and AppArmor steps', () => {
    expect(yml).toMatch(/^ {2}afterInstall: build\/linux-after-install\.tpl$/m);
    const sh = read('../build/linux-after-install.tpl');
    expect(sh).toMatch(/gtk-update-icon-cache -f -t \/usr\/share\/icons\/hicolor \|\| true/);
    expect(sh).toMatch(/hash gtk-update-icon-cache/);
    expect(sh).toMatch(/update-desktop-database \/usr\/share\/applications \|\| true/);
    expect(sh).toMatch(/chmod 4755/);
    expect(sh).toMatch(/apparmor_parser --replace/);
  });
  it('the version is 0.3.16 (single source)', () => {
    expect(pkg.version).toBe('0.3.16');
  });
});
