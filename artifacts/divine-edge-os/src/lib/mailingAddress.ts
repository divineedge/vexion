export type MailingPropertyChoice = {
  id: number;
  address: string;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  archived?: boolean;
};

export type MailingDraft = {
  sameAsProperty: boolean;
  propertyId: number | null;
  billingAddress: string;
  billingCity: string;
  billingState: string;
  billingZip: string;
};

export type MailingCustomer = {
  billingPropertyId?: number | null;
  billingAddress?: string | null;
  billingCity?: string | null;
  billingState?: string | null;
  billingZip?: string | null;
};

export function mailingPropertyChoices(rows: Array<{
  id: number;
  address: string;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  isArchived?: boolean | null;
  archivedAt?: string | Date | null;
}>): MailingPropertyChoice[] {
  return rows
    .map(row => ({
      id: row.id,
      address: row.address,
      city: row.city ?? null,
      state: row.state ?? null,
      zip: row.zip ?? null,
      archived: Boolean(row.isArchived || row.archivedAt),
    }))
    .sort((left, right) => Number(left.archived) - Number(right.archived) || left.address.localeCompare(right.address));
}

export function mailingDraftFromCustomer(
  customer: MailingCustomer,
  properties: MailingPropertyChoice[],
  propertiesLoaded: boolean,
): MailingDraft {
  const linked = properties.find(property => property.id === customer.billingPropertyId);
  const text = {
    billingAddress: customer.billingAddress ?? "",
    billingCity: customer.billingCity ?? "",
    billingState: customer.billingState ?? "",
    billingZip: customer.billingZip ?? "",
  };
  if (linked) return { sameAsProperty: true, propertyId: linked.id, ...text };
  if (customer.billingPropertyId && !propertiesLoaded) {
    return { sameAsProperty: true, propertyId: customer.billingPropertyId, ...text };
  }
  return { sameAsProperty: false, propertyId: null, ...text };
}

export function mailingUpdateFromDraft(
  draft: MailingDraft,
  properties: MailingPropertyChoice[],
): { ok: true; body: { billingPropertyId: number | null; billingAddress: string; billingCity: string; billingState: string; billingZip: string } } | { ok: false; error: string } {
  if (draft.sameAsProperty) {
    if (!draft.propertyId) return { ok: false, error: "Choose one of this customer's properties" };
    const property = properties.find(item => item.id === draft.propertyId);
    if (properties.length > 0 && !property) return { ok: false, error: "Choose one of this customer's properties" };
    return {
      ok: true,
      body: {
        billingPropertyId: draft.propertyId,
        billingAddress: property?.address ?? draft.billingAddress.trim(),
        billingCity: property?.city ?? draft.billingCity.trim(),
        billingState: property?.state ?? draft.billingState.trim(),
        billingZip: property?.zip ?? draft.billingZip.trim(),
      },
    };
  }
  return {
    ok: true,
    body: {
      billingPropertyId: null,
      billingAddress: draft.billingAddress.trim(),
      billingCity: draft.billingCity.trim(),
      billingState: draft.billingState.trim(),
      billingZip: draft.billingZip.trim(),
    },
  };
}

export function formatMailingLine(address?: string | null, city?: string | null, state?: string | null, zip?: string | null): string {
  const place = [city, state, zip].filter(Boolean).join(", ");
  return [address, place].filter(Boolean).join(", ");
}
