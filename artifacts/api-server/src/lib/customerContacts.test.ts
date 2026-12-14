import { describe, expect, it } from "vitest";
import { officeCallContact, readAccountKind, readContacts } from "./customerContactRules";

const jane = { name: "Jane Smith", phone: "555-0100", email: "jane@acme.test", role: "Office manager", isCallContact: true };
const bob = { name: "Bob Lee", phone: "555-0101", email: "bob@acme.test", role: "Site lead", isCallContact: false };

describe("business customer contacts", () => {
  it("keeps a person as one name and does not surface a contact", () => {
    expect(readAccountKind(undefined)).toEqual({ ok: true });
    expect(readAccountKind("person")).toEqual({ ok: true, kind: "person" });
    expect(officeCallContact("person", [jane])).toEqual({
      callContactName: null,
      callContactPhone: null,
      callContactEmail: null,
      callContactRole: null,
    });
  });

  it("keeps a business name that has no contact person", () => {
    const parsed = readContacts([]);
    expect(parsed).toEqual({ ok: true, contacts: [] });
    expect(officeCallContact("business", [])).toEqual({
      callContactName: null,
      callContactPhone: null,
      callContactEmail: null,
      callContactRole: null,
    });
  });

  it("shows the marked person as who to call and leaves the account name alone", () => {
    const parsed = readContacts([bob, jane]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || !parsed.contacts) throw new Error("expected contacts");
    expect(parsed.contacts.map(contact => contact.name)).toEqual(["Bob Lee", "Jane Smith"]);
    expect(officeCallContact("business", parsed.contacts)).toEqual({
      callContactName: "Jane Smith",
      callContactPhone: "555-0100",
      callContactEmail: "jane@acme.test",
      callContactRole: "Office manager",
    });
    expect(officeCallContact("business", parsed.contacts).callContactName).not.toBe("Acme Lawn");
  });

  it("does not invent a contact from a blank row or a second caller", () => {
    expect(readContacts([{ name: "  ", phone: "" }])).toEqual({ ok: true, contacts: [] });
    expect(readContacts([{ name: "  ", phone: "555-0100" }])).toEqual({ ok: false, error: "Each contact needs a name" });
    expect(readContacts([{ name: "Ada" }, { name: "Bea" }])).toEqual({ ok: false, error: "Mark who to call" });
    expect(readContacts([
      { name: "Ada", isCallContact: true },
      { name: "Bea", isCallContact: true },
    ])).toEqual({ ok: false, error: "Mark one person as who to call" });
    expect(readAccountKind("company")).toEqual({ ok: false, error: "accountKind must be person or business" });
  });
});
