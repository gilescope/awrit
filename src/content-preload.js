const { contextBridge, ipcRenderer, webFrame } = require('electron');

  // Execute in main world (worldId 0) to override native APIs if needed
  // Currently empty as native window.open is used for Auth
  try {
    webFrame.executeJavaScriptInIsolatedWorld(0, [{
      code: `
        (function() {
          // A page may not close its pane, as a browser refuses window.close() to a tab no
          // script opened. An extension's pop-up, shown as the pane's page, closes itself
          // once it has opened what it wanted; the main process cannot veto that close.
          // The request is passed on instead: a tab an extension borrowed goes back to
          // the user's page, any other tab ignores it.
          window.close = () => window.postMessage({ type: 'awrit:close-page' }, '*');

          // Offscreen pages cannot reach the system clipboard. Report button
          // copies; the isolated world only accepts them during a real gesture.
          const clip = navigator.clipboard;
          if (clip && clip.writeText) {
            const writeText = clip.writeText.bind(clip);
            clip.writeText = (text) => {
              window.postMessage({ type: 'awrit:write-text', text: String(text) }, '*');
              return writeText(text);
            };
          }

          // Polyfill visual drag image for OSR
          let dragClone = null;
          let dragOffsetX = 0;
          let dragOffsetY = 0;

          document.addEventListener('dragstart', (e) => {
            if (dragClone) { dragClone.remove(); dragClone = null; }
            const target = e.target.nodeType === 3 ? e.target.parentElement : e.target;
            if (target && target.cloneNode && target.getBoundingClientRect) {
              const rect = target.getBoundingClientRect();
              dragOffsetX = e.clientX - rect.left;
              dragOffsetY = e.clientY - rect.top;

              dragClone = target.cloneNode(true);
              dragClone.style.position = 'fixed';
              dragClone.style.top = (e.clientY - dragOffsetY) + 'px';
              dragClone.style.left = (e.clientX - dragOffsetX) + 'px';
              dragClone.style.width = rect.width + 'px';
              dragClone.style.height = rect.height + 'px';
              dragClone.style.margin = '0';
              dragClone.style.boxSizing = 'border-box';
              dragClone.style.opacity = '0.9';
              dragClone.style.pointerEvents = 'none';
              dragClone.style.zIndex = '2147483647';
              dragClone.style.boxShadow = '0 10px 20px rgba(0,0,0,0.5)';

              const compBg = window.getComputedStyle(target).backgroundColor;
              if (compBg === 'rgba(0, 0, 0, 0)' || compBg === 'transparent') {
                dragClone.style.backgroundColor = '#222';
                dragClone.style.borderRadius = '8px';
                dragClone.style.padding = '4px';
              }

              // Prevent inherited transforms or transition animations from breaking the fixed position
              dragClone.style.transform = 'none';
              dragClone.style.transition = 'none';
              dragClone.style.animation = 'none';

              document.body.appendChild(dragClone);
            }
          }, true);

          document.addEventListener('dragover', (e) => {
            if (dragClone) {
              dragClone.style.top = (e.clientY - dragOffsetY) + 'px';
              dragClone.style.left = (e.clientX - dragOffsetX) + 'px';
            }
          }, true);

          document.addEventListener('dragend', (e) => {
            if (dragClone) {
              dragClone.remove();
              dragClone = null;
            }
          }, true);

          document.addEventListener('drop', (e) => {
            if (dragClone) {
              dragClone.remove();
              dragClone = null;
            }
          }, true);

        })();
      `
    }]).catch(e => {
      console.error('[Awrit Preload] Failed to execute in main world:', e);
    });
  } catch (e) {
    console.error('[Awrit Preload] Failed to inject main world scripts:', e);
  }

// Keep terminal clipboard synchronization in the isolated world. Page messages
// and synthetic copy events must not become privileged clipboard writes.
document.addEventListener('copy', (event) => {
  if (!event.isTrusted) return;
  const text = window.getSelection()?.toString();
  if (text) ipcRenderer.send('awrit:copy-to-clipboard', text);
}, true);

window.addEventListener('message', (event) => {
  if (event.source === window && event.data?.type === 'awrit:close-page') ipcRenderer.send('awrit:close-page');
});

// Terminal links, tab://<org>/<clone> and session://<id> (src/terminalLinks.ts holds the
// pattern; a test keeps this copy equal). Underlined with a CSS highlight, so the page's own
// DOM is never touched; a real click on one hands it to the terminal. A page can write the
// text but not the click: synthetic events are ignored.
const TERMINAL_LINK = /\b(?:tab:\/\/[\w~./-]*[\w~-]\/?|session:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-]))/g;
const NOT_TEXT = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);
const terminalLinkAt = (text, offset) => {
  for (const match of text.matchAll(TERMINAL_LINK)) {
    if (match.index <= offset && offset < match.index + match[0].length) return match[0];
  }
  return undefined;
};
const markTerminalLinks = () => {
  if (!document.body || typeof Highlight !== 'function' || !CSS.highlights) return;
  const ranges = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.nodeValue.includes('://') && !NOT_TEXT.has(node.parentNode?.nodeName)
      ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
  });
  // A page of nothing but links costs a bounded amount.
  for (let node = walker.nextNode(); node && ranges.length < 500; node = walker.nextNode()) {
    for (const match of node.nodeValue.matchAll(TERMINAL_LINK)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      ranges.push(range);
    }
  }
  if (ranges.length) CSS.highlights.set('awrit-terminal-link', new Highlight(...ranges));
  else CSS.highlights.delete('awrit-terminal-link');
};
let markPending = null;
const markSoon = () => {
  if (markPending) return;
  markPending = setTimeout(() => { markPending = null; markTerminalLinks(); }, 400);
};
window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = '::highlight(awrit-terminal-link) { color: #58a6ff; text-decoration: underline; }'
    + '::highlight(awrit-find) { background-color: #ffeb3b; color: #000; }';
  document.head?.append(style);
  markTerminalLinks();
  new MutationObserver(markSoon).observe(document.body, { childList: true, subtree: true, characterData: true });
});
document.addEventListener('click', (event) => {
  if (!event.isTrusted || event.button !== 0) return;
  const caret = document.caretRangeFromPoint(event.clientX, event.clientY);
  const node = caret?.startContainer;
  if (!node || node.nodeType !== Node.TEXT_NODE) return;
  // The caret falls between letters: the one clicked is just before or just after it.
  const link = terminalLinkAt(node.nodeValue, caret.startOffset) ?? terminalLinkAt(node.nodeValue, caret.startOffset - 1);
  if (!link) return;
  event.preventDefault();
  event.stopPropagation();
  ipcRenderer.send('awrit:open-terminal-link', link);
}, true);

// The page can post this message itself, so it is honored only while the user's
// own click or key is active: the same rule browsers apply to writeText.
window.addEventListener('message', (event) => {
  if (event.source !== window || event.data?.type !== 'awrit:write-text') return;
  if (typeof event.data.text !== 'string' || !event.data.text || !navigator.userActivation?.isActive) return;
  ipcRenderer.send('awrit:copy-to-clipboard', event.data.text);
});

/**
 * awrit Secure Auth Bridge (Generic Solution)
 *
 * This API is exposed to all websites loaded in awrit.
 * It allows sites to detect the browser and securely request
 * out-of-band authentication via the user's default system browser.
 *
 * Usage for websites:
 * if (window.awrit) {
 *   window.awrit.openExternal('https://accounts.google.com/...');
 * }
 */

try {
  contextBridge.exposeInMainWorld('awrit', {
    isAwrit: true,
    version: '2.3.0', // x-release-please-version
    openExternal: (url) => {
      ipcRenderer.send('awrit:open-external', url);
    },
    goBack: () => {
      ipcRenderer.send('awrit:go-back');
    },
    retry: () => {
      ipcRenderer.send('awrit:retry');
    },
    pickFolder: () => ipcRenderer.invoke('awrit:pick-folder'),
    setAdbControlsVisible: (visible) => {
      ipcRenderer.send('awrit:adb-controls-visible', !!visible);
    },
  });

  ipcRenderer.on('awrit:set-design-mode', (_event, active) => {
    window.dispatchEvent(new CustomEvent('awrit:design-mode-changed', { detail: { active } }));
  });
} catch (e) {
  // If contextBridge fails (e.g. isolation disabled), we do nothing.
  // We want to remain secure and not fallback to dangerous patterns.
}

// Find in page: Chromium's own marks for the other matches do not reach an offscreen
// page's frames, so every match is marked here; Chromium still selects and scrolls to
// the current one. The main process sends the query, and '' when the find bar closes.
const MAX_FIND_MARKS = 5000;
let findMatchCase = false;
let findQuery = '';
const markFindMatches = () => {
  if (!globalThis.CSS?.highlights) return;
  if (!findQuery || !document.body) {
    CSS.highlights.delete('awrit-find');
    return;
  }
  const fold = (t) => (findMatchCase ? t : t.toLowerCase());
  const needle = fold(findQuery);
  const ranges = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && ranges.length < MAX_FIND_MARKS; node = walker.nextNode()) {
    const text = fold(node.nodeValue);
    // Lower-casing changed the length (rare letters such as İ): offsets would be wrong.
    if (text.length !== node.nodeValue.length) continue;
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      ranges.push(range);
    }
  }
  CSS.highlights.set('awrit-find', new Highlight(...ranges));
};
let findMarkPending = null;
ipcRenderer.on('awrit:find-highlight', (_event, text, matchCase) => {
  const query = typeof text === 'string' ? text : '';
  const exact = matchCase === true;
  // Enter and Shift+Enter resend the same query; the marks already stand.
  if (query === findQuery && exact === findMatchCase) return;
  findQuery = query;
  findMatchCase = exact;
  markFindMatches();
});
// Pages that fill in later (infinite scroll, late renders) gain marks too.
window.addEventListener('DOMContentLoaded', () => {
  new MutationObserver(() => {
    if (!findQuery || findMarkPending) return;
    findMarkPending = setTimeout(() => { findMarkPending = null; markFindMatches(); }, 400);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
});

// A security advisory and the issue tracking it link to each other (advisoryPair.ts holds
// the rules). Polled: GitHub changes page without a load, and the title arrives late.
let pairShown = null;
let pairedFor = '';
const showAdvisoryPair = async () => {
  if (!process.isMainFrame || location.host !== 'github.com') return;
  const key = `${location.href}\n${document.title}`;
  if (key === pairedFor) return;
  pairedFor = key;
  const url = await ipcRenderer.invoke('awrit:advisory-pair', location.href, document.title).catch(() => null);
  if (pairedFor !== key) return;
  pairShown?.remove();
  pairShown = null;
  if (typeof url !== 'string' || !url.startsWith('https://github.com/')) return;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647';
  const root = host.attachShadow({ mode: 'closed' });
  const link = document.createElement('a');
  link.href = url;
  link.textContent = url.includes('/security/advisories/') ? '⇄ Advisory' : '⇄ Tracking issue';
  link.style.cssText = 'display:block;padding:8px 14px;border-radius:8px;background:#1a7fc1;'
    + 'color:#fff;font:600 14px system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 8px #0008';
  root.append(link);
  document.documentElement.append(host);
  pairShown = host;
};
setInterval(showAdvisoryPair, 1000);

// Input focus detection — must run regardless of contextBridge success
// so vim keybinds are disabled when typing in input fields.
let lastFocused = false;
const updateFocus = (repeat) => {
  // Into shadow roots: a field inside a web component reports its host as the active element.
  let activeEl = document.activeElement;
  while (activeEl?.shadowRoot?.activeElement) activeEl = activeEl.shadowRoot.activeElement;
  const isInput = !!(activeEl && (
    ['INPUT', 'TEXTAREA', 'SELECT', 'IFRAME', 'CANVAS'].includes(activeEl.tagName) ||
    activeEl.isContentEditable ||
    activeEl.getAttribute('role') === 'textbox'
  ));
  if (isInput !== lastFocused || repeat === true) {
    lastFocused = isInput;
    ipcRenderer.send('awrit:input-focus', isInput);
  }
};

window.addEventListener('focusin', updateFocus);
window.addEventListener('focusout', updateFocus);
window.addEventListener('load', updateFocus);
// Repeated, not only on change: the owner forgets the state when a navigation starts, and one
// that never commits leaves this page, and its focused field, where they were.
setInterval(() => updateFocus(true), 1000);
