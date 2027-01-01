import { pool } from "@workspace/db";
import { logger } from "./logger";

/** Additive measurement columns. Existing property rows stay. */
export const PROPERTY_MEASUREMENT_SQL = [
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS measurement_polygons jsonb DEFAULT '[]'::jsonb`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS serviceable_area_sqft real`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS perimeter_linear_feet real`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS lat double precision`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS lng double precision`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS geofence_lat double precision`,
  `ALTER TABLE properties ADD COLUMN IF NOT EXISTS geofence_lng double precision`,
  `ALTER TABLE properties ALTER COLUMN lat TYPE double precision USING lat::double precision`,
  `ALTER TABLE properties ALTER COLUMN lng TYPE double precision USING lng::double precision`,
  `ALTER TABLE properties ALTER COLUMN geofence_lat TYPE double precision USING geofence_lat::double precision`,
  `ALTER TABLE properties ALTER COLUMN geofence_lng TYPE double precision USING geofence_lng::double precision`,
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
