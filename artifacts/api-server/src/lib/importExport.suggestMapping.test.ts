import { describe, expect, it } from "vitest";
import { suggestMapping, type ImportFieldMeta } from "./importExport";

const customerFields: ImportFieldMeta[] = [
  { key: "name", header: "Name" },
  { key: "firstName", header: "First Name" },
  { key: "lastName", header: "Last Name" },
  { key: "email", header: "Email", required: true },
  { key: "referringCustomerEmail", header: "Referring Customer Email" },
  { key: "phone", header: "Phone", required: true },
];

describe("suggestMapping", () => {
  it("maps a combined customer name without reusing Email for referring customer email", () => {
    expect(suggestMapping(["Name", "Email", "Phone"], customerFields)).toEqual({
      name: "Name",
      firstName: null,
      lastName: null,
      email: "Email",
      referringCustomerEmail: null,
      phone: "Phone",
    });
  });

  it("keeps a Phone column on the primary phone and leaves Secondary Phone empty", () => {
    const fields: ImportFieldMeta[] = [
      { key: "name", header: "Name" },
      { key: "phone", header: "Phone", aliases: ["Phone Number", "Mobile"] },
      { key: "secondaryPhone", header: "Secondary Phone", aliases: ["Phone 2", "Alt Phone"] },
      { key: "customerType", header: "Customer Type" },
    ];
    expect(suggestMapping(["Name", "Phone", "Customer Number"], fields)).toEqual({
      name: "Name",
      phone: "Phone",
      secondaryPhone: null,
      customerType: null,
    });
    expect(suggestMapping(["Name", "Mobile", "Alt Phone"], fields)).toEqual({
      name: "Name",
      phone: "Mobile",
      secondaryPhone: "Alt Phone",
      customerType: null,
    });
    expect(suggestMapping(["Name", "Secondary Phone"], fields)).toEqual({
      name: "Name",
      phone: null,
      secondaryPhone: "Secondary Phone",
      customerType: null,
    });
  });

  it("keeps realistic primary phone headers on Phone", () => {
    const fields: ImportFieldMeta[] = [
      { key: "name", header: "Name" },
      { key: "phone", header: "Phone", aliases: ["Phone Number", "Mobile", "Cell", "Primary Phone", "Customer Phone"] },
      { key: "secondaryPhone", header: "Secondary Phone", aliases: ["Phone 2", "Alt Phone", "Alternate Phone", "Other Phone"] },
    ];
    for (const header of ["Mobile Phone", "Home Phone", "Phone 1", "Customer Phone", "Telephone", "Phone Number", "Mobile", "Cell"]) {
      expect(suggestMapping(["Name", header], fields)).toEqual({
        name: "Name",
        phone: header,
        secondaryPhone: null,
      });
    }
  });

  it("maps separate first and last name columns", () => {
    expect(suggestMapping(["First Name", "Last Name", "Email", "Phone"], customerFields)).toEqual({
      name: null,
      firstName: "First Name",
      lastName: "Last Name",
      email: "Email",
      referringCustomerEmail: null,
      phone: "Phone",
    });
  });
});