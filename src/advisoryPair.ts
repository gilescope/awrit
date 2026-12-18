/**
 * One click between a GitHub security advisory and the issue that tracks it.
 *
 * The tracker is a repo named by `AWRIT_ADVISORY_TRACKER=owner/repo` (usually private, so
 * it lives in the user's environment, never here). Its issues are titled
 * `GHSA-xxxx-xxxx-xxxx — <repo> — ...`, and the advisory is in `<repo>` under the
 * tracker's owner. An issue page's link back is read from its title; an advisory's link
 * to its issue needs a search, done with `gh` because only it holds the user's token.
 */
import { execFile } from 'node:child_process';

export type Pair = { lookup: string } | { url: string } | null;
type Result = { title: string; url: string };

// The id's alphabet: GitHub leaves out letters and digits that read alike.
const GHSA = 'GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}';
const NAME = '[A-Za-z0-9_.-]+';
const ADVISORY = new RegExp(`^/(${NAME})/(${NAME})/security/advisories/(${GHSA})$`);
const ISSUE = new RegExp(`^/(${NAME}/${NAME})/issues/\\d+$`);
const TITLE = new RegExp(`^(${GHSA})\\s+[—–-]\\s+(${NAME})\\s+[—–-]`);
const plain = (name: string) => name !== '.' && name !== '..';

export function trackerOf(env: Record<string, string | undefined>): string | undefined {
  const tracker = env.AWRIT_ADVISORY_TRACKER;
  const ok = tracker?.match(new RegExp(`^(${NAME})/(${NAME})$`));
  return ok && plain(ok[1]) && plain(ok[2]) ? tracker : undefined;
}

/** What `pageUrl` pairs with: an advisory to look up, a URL to go to, or nothing. */
export function pairOf(pageUrl: string, pageTitle: string, tracker: string | undefined): Pair {
  if (!tracker) return null;
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.host !== 'github.com') return null;
  const advisory = url.pathname.match(ADVISORY);
  if (advisory) return { lookup: advisory[3] };
  const issue = url.pathname.match(ISSUE);
  if (issue?.[1] !== tracker) return null;
  const named = pageTitle.match(TITLE);
  if (!named || !plain(named[2])) return null;
  const owner = tracker.split('/')[0];
  return { url: `https://github.com/${owner}/${named[2]}/security/advisories/${named[1]}` };
}

/** The tracker issue whose title starts with `ghsa`, from a search's results. */
export function issueFor(ghsa: string, tracker: string, results: Result[]): string | undefined {
  const inTracker = new RegExp(`^https://github\\.com/${tracker.replace(/\./g, '\\.')}/issues/\\d+$`);
  return results.find((r) => r.title.match(TITLE)?.[1] === ghsa && inTracker.test(r.url))?.url;
}

function search(ghsa: string, tracker: string): Promise<Result[]> {
  const args = ['search', 'issues', ghsa, '--repo', tracker, '--match', 'title', '--json', 'title,url'];
  return new Promise((resolve) => {
    execFile('gh', args, { timeout: 15_000 }, (error, stdout) => {
      try {
        resolve(error ? [] : JSON.parse(stdout));
      } catch {
        resolve([]);
      }
    });
  });
}

// One search per advisory per owner: the pairing does not change under a page.
const found = new Map<string, Promise<string | undefined>>();
let registered = false;

/** Answers `awrit:advisory-pair` (page URL and title) with the URL to pair with, or null. */
export function registerAdvisoryPair(env: Record<string, string | undefined> = process.env): void {
  if (registered) return;
  registered = true;
  // Required here, not imported: the pure functions above are tested outside Electron.
  const { ipcMain } = require('electron') as typeof import('electron');
  ipcMain.handle('awrit:advisory-pair', async (_event, pageUrl: unknown, title: unknown) => {
    const tracker = trackerOf(env);
    const pair = pairOf(String(pageUrl), String(title), tracker);
    if (!pair || !tracker) return null;
    if ('url' in pair) return pair.url;
    let hit = found.get(pair.lookup);
    if (!hit) {
      hit = search(pair.lookup, tracker).then((r) => issueFor(pair.lookup, tracker, r));
      found.set(pair.lookup, hit);
      // A miss may be a gh hiccup or an issue not filed yet: ask again next time.
      hit.then((url) => url || found.delete(pair.lookup));
    }
    return (await hit) ?? null;
  });
}
