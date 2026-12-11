/** Display name taken only from the names stored on the application row. */
export function recordedChemicalName(productName: string | null | undefined, mixtureName: string | null | undefined): string {
  const product = productName?.trim() ?? "";
  const mixture = mixtureName?.trim() ?? "";
  if (product && mixture && product !== mixture) return `${product} (${mixture})`;
  return product || mixture || "Recorded chemical";
}

function positiveIds(values: unknown[]): number[] {
  const ids: number[] = [];
  for (const value of values) {
    if (typeof value === "number" && Number.isInteger(value) && value > 0) ids.push(value);
  }
  return ids;
}

/** Job ids written on the invoice itself. Does not look up or create applications. */
export function jobIdsOnInvoice(invoice: { jobId?: number | null; lineItems?: unknown }): number[] {
  const fromLines = Array.isArray(invoice.lineItems)
    ? invoice.lineItems.flatMap(item => {
      if (!item || typeof item !== "object" || !("jobId" in item)) return [];
      return positiveIds([(item as { jobId?: unknown }).jobId]);
    })
    : [];
  return [...new Set([...positiveIds(invoice.jobId == null ? [] : [invoice.jobId]), ...fromLines])];
}
