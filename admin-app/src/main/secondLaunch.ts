// What the copy of the app that is already open does when the app is started again (Electron's 'second-instance'): it puts a
// window in front of the person. No electron import, so the tests run in plain Node (test/secondLaunch.test.ts; real Electron
// in e2e/second-launch.spec.ts).
//
// Measured 2026-12-23 on Ubuntu 26.04 (GNOME 50, Wayland), Electron 45.6.1:
//   - A window that was never shown stays invisible when it is only focused. The launch ended with status 0 and nothing
//     appeared: the app "did not open at all". So a window that is not on screen is shown first.
//   - The desktop decides who may come to the front. The permission a launcher gives the second launch (XDG_ACTIVATION_TOKEN)
//     is handed to this copy by Electron and used by its next request for the front, so that request is made at once.
//   - A launch that brings no permission (from a terminal, a script) is refused: the window stays where it is. On Wayland the
//     app is also not told that its window is minimised, so restore() cannot be relied on there. For those cases there is the
//     "already open" notice: pressing a notice is an act of the person, and the desktop lets that bring the window forward.

/** What is needed of a window (a BrowserWindow has all of it). */
export interface ForwardWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isFocused(): boolean;
  show(): void;
  restore(): void;
  focus(): void;
}

/** The notice shown when the desktop did not bring the window forward. */
export const ALREADY_OPEN = Object.freeze({
  title: 'Mayobe Bros Admin is already open',
  body: 'Press here to bring its window to the front.',
});

/** How long the desktop gets to bring the window forward before the notice is shown (it took 0.2 to 0.5 s when it did). */
export const FORWARD_CHECK_MS = 2000;

export interface SecondLaunchDeps {
  /** The app's windows. */
  windows(): readonly ForwardWindow[];
  /** True once the start has made the first window. */
  started(): boolean;
  createWindow(): void;
  /** Shows a notice; `onPress` runs when the person presses it. A system without notices shows nothing. */
  notice(text: { title: string; body: string }, onPress: () => void): void;
  setTimeout(fn: () => void, ms: number): unknown;
}

/** 'starting': the first window is still on its way. 'window_made': the app had none, one was opened. 'forwarded': the window was asked to the front. */
export type SecondLaunchResult = 'starting' | 'window_made' | 'forwarded';

export interface SecondLaunch {
  onSecondLaunch(): SecondLaunchResult;
}

export function createSecondLaunch(d: SecondLaunchDeps): SecondLaunch {
  let checking = false;

  const current = (): ForwardWindow | undefined => d.windows().find((w) => !w.isDestroyed());

  /** On screen, not minimised, and asked to the front. */
  function bringForward(w: ForwardWindow): void {
    if (!w.isVisible()) w.show();
    if (w.isMinimized()) w.restore();
    w.focus();
  }

  /** The window in front of the person, or a new one when the app has none. Answers the window that was asked forward. */
  function windowToFront(): ForwardWindow | null {
    const w = current();
    if (w) {
      bringForward(w);
      return w;
    }
    if (d.started()) d.createWindow(); // not before the start has made the first window
    return null;
  }

  function checkLater(): void {
    if (checking) return;
    checking = true;
    d.setTimeout(() => {
      checking = false;
      const w = current();
      if (!w) {
        // it closed meanwhile: a new window, not a notice about nothing
        if (d.started()) d.createWindow();
        return;
      }
      if (w.isVisible() && w.isFocused()) return; // it came to the front
      d.notice(ALREADY_OPEN, () => void windowToFront());
    }, FORWARD_CHECK_MS);
  }

  return {
    onSecondLaunch() {
      if (windowToFront()) {
        checkLater();
        return 'forwarded';
      }
      return d.started() ? 'window_made' : 'starting';
    },
  };
}
