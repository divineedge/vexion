/** Where a signed-out customer may return after portal sign-in. Rejects off-site and unrelated paths. */
export function safePortalNext(raw: string | null): string | null {
  if (!raw || raw.length > 180) return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.includes("#") || raw.includes("@")) return null;
  const split = raw.indexOf("?");
  const pathname = split === -1 ? raw : raw.slice(0, split);
  const search = split === -1 ? "" : raw.slice(split);
  if (search.includes("?") && search.indexOf("?") !== 0) return null;
  if (/^\/(estimates|invoices)(\/\d+)?$/.test(pathname) && search === "") return pathname;
  if (/^\/properties\/\d+$/.test(pathname) && (search === "" || search === "?measurement=1")) return pathname + search;
  return null;
}
