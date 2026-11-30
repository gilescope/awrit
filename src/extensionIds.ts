/**
 * `AWRIT_EXTENSIONS`: Chrome Web Store ids, comma separated, loaded into every profile.
 * Only ids: never a path or URL, so the setting cannot be pointed at an unpacked or
 * side-loaded extension.
 */
export function extensionIds(env: Record<string, string | undefined> = process.env): string[] {
  const ids = (env.AWRIT_EXTENSIONS ?? '').split(',').map((id) => id.trim());
  return [...new Set(ids.filter((id) => /^[a-p]{32}$/.test(id)))];
}
