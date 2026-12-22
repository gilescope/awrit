import { expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

test('only trusted copy events synchronize selected text to the terminal', () => {
  const windowListeners = new Map<string, (event: unknown) => void>();
  const documentListeners = new Map<string, (event: unknown) => void>();
  const sent: unknown[][] = [];
  let injected = '';
  const window = {
    addEventListener: (name: string, listener: (event: unknown) => void) => windowListeners.set(name, listener),
    getSelection: () => ({ toString: () => 'selected text' }),
  };
  const document = {
    addEventListener: (name: string, listener: (event: unknown) => void) => documentListeners.set(name, listener),
    documentElement: null,
  };
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: () => {} },
      ipcRenderer: { send: (...args: unknown[]) => sent.push(args), on: () => {} },
      webFrame: { executeJavaScriptInIsolatedWorld: (_id: number, scripts: { code: string }[]) => {
        injected = scripts[0].code;
        return Promise.resolve();
      } },
    }),
    window, document, process: { isMainFrame: true }, setInterval: () => {}, console,
  });
  windowListeners.get('message')?.({ data: { type: 'awrit:copy', text: 'forged' } });
  expect(sent).toEqual([]);
  expect(injected).not.toContain('awrit:copy');
  const copy = documentListeners.get('copy');
  if (!copy) throw new Error('Trusted copy listener is missing');
  copy({ isTrusted: false });
  expect(sent).toEqual([]);
  copy({ isTrusted: true });
  expect(sent).toEqual([['awrit:copy-to-clipboard', 'selected text']]);
});

test('the bridge retries through the main process without a page-supplied URL', () => {
  let bridge: { retry: () => void } | undefined;
  const sent: unknown[][] = [];
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (_name: string, api: { retry: () => void }) => { bridge = api; } },
      ipcRenderer: { send: (...args: unknown[]) => sent.push(args), on: () => {} },
      webFrame: { executeJavaScriptInIsolatedWorld: () => Promise.resolve() },
    }),
    window: { addEventListener: () => {} },
    document: { addEventListener: () => {}, documentElement: null },
    process: { isMainFrame: true }, setInterval: () => {}, console,
  });
  bridge?.retry();
  expect(sent).toEqual([['awrit:retry']]);
});

test('page writeText reaches the terminal only during a real user gesture', () => {
  const listeners = new Map<string, (event: unknown) => void>();
  const sent: unknown[][] = [];
  const navigator = { userActivation: { isActive: false } };
  const window: Record<string, unknown> = {
    addEventListener: (name: string, listener: (event: unknown) => void) => listeners.set(name, listener),
  };
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: () => {} },
      ipcRenderer: { send: (...args: unknown[]) => sent.push(args), on: () => {} },
      webFrame: { executeJavaScriptInIsolatedWorld: () => Promise.resolve() },
    }),
    window, navigator, document: { addEventListener: () => {}, documentElement: null },
    process: { isMainFrame: true }, setInterval: () => {}, console,
  });
  const message = listeners.get('message');
  if (!message) throw new Error('writeText listener is missing');
  const data = { type: 'awrit:write-text', text: 'copied' };
  message({ source: window, data });
  expect(sent).toEqual([]);
  navigator.userActivation.isActive = true;
  message({ source: {}, data });
  message({ source: window, data: { ...data, text: 42 } });
  expect(sent).toEqual([]);
  message({ source: window, data });
  expect(sent).toEqual([['awrit:copy-to-clipboard', 'copied']]);
});

test('a page cannot close its own pane', () => {
  let injected = '';
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: () => {} },
      ipcRenderer: { send: () => {}, on: () => {} },
      webFrame: { executeJavaScriptInIsolatedWorld: (_id: number, scripts: { code: string }[]) => {
        injected = scripts[0].code;
        return Promise.resolve();
      } },
    }),
    window: { addEventListener: () => {} },
    document: { addEventListener: () => {}, documentElement: null },
    setInterval: () => 0,
  });
  let closed = false;
  const posted: any[] = [];
  const page: any = { close: () => { closed = true; }, navigator: {}, document: { addEventListener: () => {} }, addEventListener: () => {}, postMessage: (m: any) => posted.push(m) };
  page.window = page;
  vm.runInNewContext(injected, page);
  page.close();
  expect(closed).toBe(false);
  // The request is passed on: a tab an extension borrowed goes back to the user's page.
  expect(posted).toEqual([{ type: 'awrit:close-page' }]);
});

// The owner forgets "an input is focused" when a navigation starts. One that never commits
// (a download, a cancelled redirect) leaves the page and its focused field in place, so the
// page must say so again, or plain-letter shortcuts eat what the user types.
test('the focused-input state is repeated, not only sent when it changes', () => {
  const sent: unknown[][] = [];
  let tick = () => {};
  const listeners = new Map<string, () => void>();
  const document: any = { addEventListener: () => {}, documentElement: null, activeElement: null };
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: () => {} },
      ipcRenderer: { send: (...args: unknown[]) => sent.push(args), on: () => {} },
      webFrame: { executeJavaScriptInIsolatedWorld: () => Promise.resolve() },
    }),
    window: { addEventListener: (name: string, listener: () => void) => listeners.set(name, listener) },
    document,
    setInterval: (callback: () => void) => { tick = callback; return 0; },
  });
  document.activeElement = { tagName: 'INPUT', getAttribute: () => null };
  listeners.get('focusin')?.();
  tick();
  const focus = sent.filter(([channel]) => channel === 'awrit:input-focus');
  expect(focus).toEqual([['awrit:input-focus', true], ['awrit:input-focus', true]]);
});

test('a GitHub page asks once for its advisory pair and shows a link to it', async () => {
  const invoked: unknown[][] = [];
  const ticks: (() => void)[] = [];
  const appended: any[] = [];
  const element = (tag: string): any => {
    const el: any = { tag, style: {}, children: [] as any[], remove: () => {} };
    el.append = (...kids: any[]) => el.children.push(...kids);
    el.attachShadow = () => el;
    return el;
  };
  const document: any = {
    addEventListener: () => {},
    title: 'GHSA-x — node — y · Issue #1 · acme/sec-tracker',
    createElement: element,
    documentElement: { append: (el: any) => appended.push(el) },
  };
  const location = { host: 'github.com', href: 'https://github.com/acme/sec-tracker/issues/1' };
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: () => {} },
      ipcRenderer: {
        send: () => {},
        on: () => {},
        invoke: async (...args: unknown[]) => {
          invoked.push(args);
          return 'https://github.com/acme/node/security/advisories/GHSA-x';
        },
      },
      webFrame: { executeJavaScriptInIsolatedWorld: () => Promise.resolve() },
    }),
    window: { addEventListener: () => {} },
    document, location, process: { isMainFrame: true },
    setInterval: (callback: () => void) => { ticks.push(callback); return 0; },
  });
  for (const tick of ticks) tick();
  for (const tick of ticks) tick();
  await new Promise((r) => setTimeout(r, 0));
  expect(invoked).toEqual([['awrit:advisory-pair', location.href, document.title]]);
  const link = appended[0]?.children[0];
  expect(link?.href).toBe('https://github.com/acme/node/security/advisories/GHSA-x');
  expect(link?.textContent).toContain('Advisory');
});

test('a page off GitHub never asks for an advisory pair', () => {
  const invoked: unknown[][] = [];
  const ticks: (() => void)[] = [];
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: () => {} },
      ipcRenderer: { send: () => {}, on: () => {}, invoke: async (...a: unknown[]) => invoked.push(a) },
      webFrame: { executeJavaScriptInIsolatedWorld: () => Promise.resolve() },
    }),
    window: { addEventListener: () => {} },
    document: { addEventListener: () => {}, title: 'x', documentElement: null },
    location: { host: 'github.com.evil.example', href: 'https://github.com.evil.example/a/b/issues/1' },
    process: { isMainFrame: true },
    setInterval: (callback: () => void) => { ticks.push(callback); return 0; },
  });
  for (const tick of ticks) tick();
  expect(invoked).toEqual([]);
});

test('a find marks every match, any case, and clearing it removes the marks', () => {
  const handlers = new Map<string, (event: unknown, text: string) => void>();
  const highlights = new Map<string, any>();
  const nodes = [{ nodeValue: 'a foo b FOO' }, { nodeValue: 'nothing' }, { nodeValue: 'Foo' }];
  const document: any = {
    addEventListener: () => {},
    documentElement: null,
    body: {},
    createRange: () => {
      const range: any = {};
      range.setStart = (node: any, offset: number) => Object.assign(range, { node, start: offset });
      range.setEnd = (_node: any, offset: number) => Object.assign(range, { end: offset });
      return range;
    },
    createTreeWalker: () => {
      let i = -1;
      return { nextNode: () => nodes[++i] ?? null };
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(import.meta.dir, 'content-preload.js'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: () => {} },
      ipcRenderer: { send: () => {}, on: (name: string, handler: any) => handlers.set(name, handler) },
      webFrame: { executeJavaScriptInIsolatedWorld: () => Promise.resolve() },
    }),
    window: { addEventListener: () => {} },
    document,
    process: { isMainFrame: true },
    setInterval: () => 0,
    NodeFilter: { SHOW_TEXT: 4 },
    CSS: { highlights },
    Highlight: class {
      ranges: unknown[];
      constructor(...ranges: unknown[]) { this.ranges = ranges; }
    },
  });
  handlers.get('awrit:find-highlight')?.(null, 'foo');
  const marks = highlights.get('awrit-find')?.ranges.map((r: any) => [r.node.nodeValue, r.start, r.end]);
  expect(marks).toEqual([['a foo b FOO', 2, 5], ['a foo b FOO', 8, 11], ['Foo', 0, 3]]);
  // Match case: the same text, now only where the case agrees.
  (handlers.get('awrit:find-highlight') as any)?.(null, 'foo', true);
  const exact = highlights.get('awrit-find')?.ranges.map((r: any) => [r.node.nodeValue, r.start, r.end]);
  expect(exact).toEqual([['a foo b FOO', 2, 5]]);
  handlers.get('awrit:find-highlight')?.(null, '');
  expect(highlights.has('awrit-find')).toBe(false);
});
