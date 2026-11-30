import type { BaseWindow, Session, WebContents } from 'electron';
import { installExtension } from 'electron-chrome-web-store';
import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import path from 'node:path';
import { extensionIds, extensionTabUrl } from './extensionIds';

const ids = extensionIds();
const loaded = new WeakMap<Session, Promise<ElectronChromeExtensions | null>>();
type Tab = { webContents: WebContents; window: BaseWindow };
const active = new WeakMap<Session, Tab>();

/** The tab an extension's "open a tab" or "open a window" lands in: the one last used. */
export function noteActiveTab(webContents: WebContents, window: BaseWindow): void {
  active.set(webContents.session, { webContents, window });
}

// A pane shows one page and awrit cannot open a pane for an extension, so what it asks to
// open replaces the page of the tab last used; Back returns.
function openInActiveTab(session: Session, url: string | string[] | undefined): Tab {
  const tab = active.get(session);
  if (!tab || tab.window.isDestroyed() || tab.webContents.isDestroyed())
    throw new Error('No open tab for the extension to use');
  const address = extensionTabUrl(url);
  if (address) void tab.webContents.loadURL(address).catch(() => {});
  return tab;
}


/**
 * The extensions of a profile's session, installed from the store on first use; null when
 * none are asked for. ElectronChromeExtensions adds IPC handlers and intercepts web
 * requests, so a setup without extensions never creates it.
 */
export function extensionsFor(session: Session): Promise<ElectronChromeExtensions | null> {
  if (ids.length === 0) return Promise.resolve(null);
  let pending = loaded.get(session);
  if (!pending) {
    pending = (async () => {
      const extensions = new ElectronChromeExtensions({
        session,
        license: 'GPL-3.0',
        modulePath: path.join(__dirname, '../node_modules/electron-chrome-extensions'),
        createTab: async (details) => {
          const tab = openInActiveTab(session, details.url);
          return [tab.webContents, tab.window];
        },
        createWindow: async (details) => openInActiveTab(session, details.url).window,
        // The tab is the user's pane: an extension that closes "its" tab or window (a
        // pop-up tidying up after itself) must not take the pane's page with it.
        removeTab: () => {},
        removeWindow: async () => {},
      });
      const results = await Promise.allSettled(ids.map((id) => installExtension(id, { session })));
      results.forEach((result, i) => {
        if (result.status === 'rejected')
          console.error(`[extensions] ${ids[i]} did not load: ${result.reason}`);
      });
      return extensions;
    })();
    loaded.set(session, pending);
  }
  return pending;
}
