/**
 * Customer tags are the names defined once in Settings.
 * A free-text label attaches to that shared tag when the two match
 * ignoring case and extra spaces. Any other label already on the customer stays.
 */

export function tagMatchKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Settings-library key. Punctuation and spacing collapse so "Commercial" and "commercial" are one tag. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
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

export type TagReconcileResult =
  | { ok: true; tags: string[] }
  | { ok: false; error: string };

/**
 * Staff can pick a Settings tag, or keep a label already stored on the customer.
 * A new spelling that is not in Settings is refused, unless keepUnlisted is set for an import.
 */
export function reconcileCustomerTags(input: {
  incoming: unknown;
  libraryNames: string[];
  preserved?: string[];
  keepUnlisted?: boolean;
}): TagReconcileResult {
  if (!Array.isArray(input.incoming) || input.incoming.some(tag => typeof tag !== "string")) {
    return { ok: false, error: "tags must be a list of tag names" };
  }
  const library = new Map<string, string>();
  for (const name of input.libraryNames) {
    const key = tagMatchKey(name);
    if (key && !library.has(key)) library.set(key, name);
  }
  const preserved = new Map<string, string>();
  for (const tag of input.preserved ?? []) {
    const key = tagMatchKey(tag);
    if (key && !preserved.has(key)) preserved.set(key, tag);
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of input.incoming) {
    const key = tagMatchKey(raw);
    if (!key) continue;
    const canonical = library.get(key);
    if (canonical) {
      const identity = `lib:${tagMatchKey(canonical)}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      tags.push(canonical);
      continue;
    }
    const prior = preserved.get(key);
    if (prior) {
      const identity = `hist:${key}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      tags.push(prior);
      continue;
    }
    if (input.keepUnlisted) {
      const identity = `hist:${key}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      tags.push(raw.trim().replace(/\s+/g, " "));
      continue;
    }
    return {
      ok: false,
      error: `"${raw.trim()}" is not in Settings. Pick a tag from the list, or add it under Settings, Tags.`,
    };
  }
  return { ok: true, tags };
}
