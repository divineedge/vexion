import { pool } from "@workspace/db";
import { logger } from "./logger";

/** Additive measurement columns. Existing property rows stay. */
export const PROPERTY_MEASUREMENT_SQL = [
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS measurement_polygons jsonb DEFAULT '[]'::jsonb`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS serviceable_area_sqft real`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS perimeter_linear_feet real`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS lat real`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS lng real`,
];

export async function installPropertyMeasurementSchema(): Promise<void> {
  for (const statement of PROPERTY_MEASUREMENT_SQL) {
    try {
      await pool.query(statement);
    } catch (error) {
      logger.error({ err: error, statement }, "Property measurement schema step failed. Existing property rows were left in place.");
    }
  }
}
