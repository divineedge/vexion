import { describe, expect, it } from "vitest";
import { DrizzleQueryError } from "drizzle-orm";
import { postgresErrorCode } from "./customerPermanentDelete";

describe("postgresErrorCode", () => {
  it("reads the SQLSTATE Drizzle stores on the cause", () => {
    const cause = Object.assign(
      new Error('update or delete on table "properties" violates foreign key constraint "property_service_logs_property_id_fkey" on table "property_service_logs"'),
      { code: "23503" },
    );
    const wrapped = new DrizzleQueryError("DELETE FROM properties WHERE tenant_id = $1 AND customer_id = $2", [1, 1], cause);
    expect(wrapped).not.toHaveProperty("code", "23503");
    expect(postgresErrorCode(wrapped)).toBe("23503");
  });

  it("reads a missing-column SQLSTATE from the same wrapper", () => {
    const cause = Object.assign(new Error('column "hidden_at" does not exist'), { code: "42703" });
    const wrapped = new DrizzleQueryError('select "hidden_at" from "customers"', [], cause);
    expect(postgresErrorCode(wrapped)).toBe("42703");
    expect(postgresErrorCode(new Error("connection refused"))).toBe("");
  });
});
