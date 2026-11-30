import type { Session } from 'electron';
import { installExtension } from 'electron-chrome-web-store';
import { ElectronChromeExtensions } from 'electron-chrome-extensions';
import path from 'node:path';
import { extensionIds } from './extensionIds';

const ids = extensionIds();
const loaded = new WeakMap<Session, Promise<ElectronChromeExtensions | null>>();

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
