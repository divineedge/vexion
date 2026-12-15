/** Staff either use one of the customer's properties, or save a billing address that is not a property. */

export const MAILING_PROPERTY_ERROR = "Choose one of this customer's properties";

export type MailingProperty = {
  id: number;
  address: string;
  city: string | null;
  state: string | null;
  zip: string | null;
};

export type MailingUpdate = {
  billingPropertyId: number | null;
  billingAddress: string | null;
  billingCity: string | null;
  billingState: string | null;
  billingZip: string | null;
};

function clean(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function resolveMailingChoice(input: {
  mode: "property" | "billing";
  property: MailingProperty | null;
  billingAddress: unknown;
  billingCity: unknown;
  billingState: unknown;
  billingZip: unknown;
  existing: {
    billingAddress: string | null;
    billingCity: string | null;
    billingState: string | null;
    billingZip: string | null;
  };
  provided: { address: boolean; city: boolean; state: boolean; zip: boolean };
}): { ok: true; update: MailingUpdate } | { ok: false; error: string } {
  if (input.mode === "property") {
    if (!input.property) return { ok: false, error: MAILING_PROPERTY_ERROR };
    return {
      ok: true,
      update: {
        billingPropertyId: input.property.id,
        billingAddress: input.property.address,
        billingCity: input.property.city,
        billingState: input.property.state,
        billingZip: input.property.zip,
      },
    };
  }
  const pick = (provided: boolean, value: unknown, current: string | null) => provided ? clean(value) : current;
  return {
    ok: true,
    update: {
      billingPropertyId: null,
      billingAddress: pick(input.provided.address, input.billingAddress, input.existing.billingAddress),
      billingCity: pick(input.provided.city, input.billingCity, input.existing.billingCity),
      billingState: pick(input.provided.state, input.billingState, input.existing.billingState),
      billingZip: pick(input.provided.zip, input.billingZip, input.existing.billingZip),
    },
  };
}
