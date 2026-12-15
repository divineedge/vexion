import { describe, expect, it } from "vitest";
import { mailingDraftFromCustomer, mailingPropertyChoices, mailingUpdateFromDraft } from "../src/lib/mailingAddress";

const properties = mailingPropertyChoices([
  { id: 2, address: "20 Oak St", city: "Boulder", state: "CO", zip: "80301", isArchived: true },
  { id: 1, address: "10 Service Rd", city: "Denver", state: "CO", zip: "80202" },
]);

describe("mailing address checkbox", () => {
  it("checks the box for the customer's property", () => {
    const draft = mailingDraftFromCustomer({
      billingPropertyId: 1,
      billingAddress: "10 Service Rd",
      billingCity: "Denver",
      billingState: "CO",
      billingZip: "80202",
    }, properties, true);
    expect(draft.sameAsProperty).toBe(true);
    expect(mailingUpdateFromDraft({ ...draft, billingAddress: "PO Box 1" }, properties)).toEqual({
      ok: true,
      body: {
        billingPropertyId: 1,
        billingAddress: "10 Service Rd",
        billingCity: "Denver",
        billingState: "CO",
        billingZip: "80202",
      },
    });
  });

  it("leaves the box off and saves a typed billing address", () => {
    const draft = mailingDraftFromCustomer({
      billingPropertyId: null,
      billingAddress: "PO Box 500",
      billingCity: "Chicago",
      billingState: "IL",
      billingZip: "60601",
    }, properties, true);
    expect(draft.sameAsProperty).toBe(false);
    expect(mailingUpdateFromDraft(draft, properties)).toEqual({
      ok: true,
      body: {
        billingPropertyId: null,
        billingAddress: "PO Box 500",
        billingCity: "Chicago",
        billingState: "IL",
        billingZip: "60601",
      },
    });
  });

  it("asks for a property when the box is checked and none is chosen", () => {
    expect(mailingUpdateFromDraft({
      sameAsProperty: true,
      propertyId: null,
      billingAddress: "",
      billingCity: "",
      billingState: "",
      billingZip: "",
    }, properties)).toEqual({ ok: false, error: "Choose one of this customer's properties" });
  });

  it("lists active properties before archived ones", () => {
    expect(properties.map(property => property.id)).toEqual([1, 2]);
  });
});
