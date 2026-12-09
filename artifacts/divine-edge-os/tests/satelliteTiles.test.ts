import { describe, expect, it } from "vitest";
import {
  ESRI_SATELLITE_MAX_NATIVE_ZOOM,
  ESRI_SATELLITE_TILE_URL,
  GOOGLE_SATELLITE_MAX_NATIVE_ZOOM,
  GOOGLE_SATELLITE_TILE_URL,
  SATELLITE_TILE_URL,
} from "../src/lib/satelliteTiles";

describe("satellite imagery tiles", () => {
  it("requests Google satellite images with x, y, and z and no Maps key", () => {
    expect(SATELLITE_TILE_URL).toBe(GOOGLE_SATELLITE_TILE_URL);
    expect(GOOGLE_SATELLITE_TILE_URL).toBe("https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}");
    expect(GOOGLE_SATELLITE_TILE_URL.toLowerCase()).not.toContain("key=");
    expect(GOOGLE_SATELLITE_MAX_NATIVE_ZOOM).toBe(21);
  });

  it("keeps Esri World Imagery for tiles Google does not return", () => {
    expect(ESRI_SATELLITE_TILE_URL).toContain("World_Imagery/MapServer/tile/{z}/{y}/{x}");
    expect(ESRI_SATELLITE_MAX_NATIVE_ZOOM).toBe(19);
  });
});