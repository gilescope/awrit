/**
 * `AWRIT_EXTENSIONS`: Chrome Web Store ids, comma separated, loaded into every profile.
 * Only ids: never a path or URL, so the setting cannot be pointed at an unpacked or
 * side-loaded extension.
 */
export function extensionIds(env: Record<string, string | undefined> = process.env): string[] {
  const ids = (env.AWRIT_EXTENSIONS ?? '').split(',').map((id) => id.trim());
  return [...new Set(ids.filter((id) => /^[a-p]{32}$/.test(id)))];
}

export type ExtensionButton = { id: string; label: string; url: string };

/**
 * The top bar's buttons: one per extension that has a pop-up, opening that pop-up's page in
 * the tab. A pop-up path that is not a plain path inside the extension gets no button.
 */
export function extensionButtons(
  extensions: Array<{ id: string; name: string; manifest: any }>,
): ExtensionButton[] {
  const buttons: ExtensionButton[] = [];
  for (const { id, name, manifest } of extensions) {
    const popup = (manifest?.action ?? manifest?.browser_action)?.default_popup;
    if (typeof popup !== 'string' || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(popup)) continue;
    const label = (name.match(/[\p{L}\p{N}]+/u)?.[0] ?? 'Extension').slice(0, 14);
    buttons.push({ id, label, url: `chrome-extension://${id}/${popup.replace(/^\/+/, '')}` });
  }
  return buttons;
}

/** The address an extension asked to open (the first, if several), when it is one a tab may show. */
export function extensionTabUrl(url: string | string[] | undefined): string | undefined {
  const first = Array.isArray(url) ? url[0] : url;
  return typeof first === 'string' && /^(https?|chrome-extension):\/\//.test(first) ? first : undefined;
}
