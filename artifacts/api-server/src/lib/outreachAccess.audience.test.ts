import { describe, expect, it } from "vitest";
import { parseOutreachAudience, readOutreachAudience } from "./outreachAccess";
import { aiEmployeeApiNotes } from "./aiEmployeeNotes";
import { publicBroadcastPhotos } from "./broadcastPhotos";

describe("marketing audience aliases and API notes", () => {
  it("accepts all and interested as broadcast audiences", () => {
    expect(readOutreachAudience("all")).toBe("customers");
    expect(readOutreachAudience("interested")).toBe("prospective");
    expect(parseOutreachAudience("active")).toBe("active_customers");
    expect(readOutreachAudience("unknown-audience")).toBeNull();
  });

  it("lists create and edit fields for the marketing areas", () => {
    const notes = aiEmployeeApiNotes();
    const broadcast = notes.areas.find((area) => area.area === "broadcast");
    const customers = notes.areas.find((area) => area.area === "customers");
    expect(broadcast?.create).toEqual(expect.arrayContaining(["channel", "subject", "body", "audience", "photos"]));
    expect(customers?.view).toEqual(expect.arrayContaining(["smsOptOut", "emailOptOut", "receiveTexts", "receiveEmails"]));
  });

  it("hides stored photo keys from the public broadcast photo list", () => {
    expect(publicBroadcastPhotos([{ id: "p1", fileKey: "/objects/secret", mimeType: "image/png", sizeBytes: 12, caption: "Yard" }])).toEqual([
      { id: "p1", mimeType: "image/png", sizeBytes: 12, caption: "Yard" },
    ]);
  });
});
