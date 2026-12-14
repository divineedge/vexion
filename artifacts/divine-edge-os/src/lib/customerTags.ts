/** Keep in step with artifacts/api-server/src/lib/customerTags.ts */

export function tagMatchKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function attachSettingsTags(tags: string[], libraryNames: string[]): string[] {
  const library = new Map<string, string>();
  for (const name of libraryNames) {
    const key = tagMatchKey(name);
    if (key && !library.has(key)) library.set(key, name);
  }
  const seen = new Set<string>();
  const attached: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const key = tagMatchKey(tag);
    if (!key) continue;
    const canonical = library.get(key);
    const identity = canonical ? `lib:${tagMatchKey(canonical)}` : `raw:${tag}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    attached.push(canonical ?? tag);
  }
  return attached;
}

export function findSettingsTag<T extends { name: string }>(library: T[], tag: string): T | undefined {
  const key = tagMatchKey(tag);
  return library.find(item => tagMatchKey(item.name) === key);
}

export function libraryTagSelected(tags: string[], libraryName: string): boolean {
  const key = tagMatchKey(libraryName);
  return tags.some(tag => tagMatchKey(tag) === key);
}

export function toggleLibraryTag(tags: string[], libraryName: string): string[] {
  const key = tagMatchKey(libraryName);
  if (libraryTagSelected(tags, libraryName)) return tags.filter(tag => tagMatchKey(tag) !== key);
  return [...tags, libraryName];
}
