import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ESRI_SATELLITE_MAX_NATIVE_ZOOM,
  ESRI_SATELLITE_TILE_URL,
  GOOGLE_SATELLITE_MAX_NATIVE_ZOOM,
  GOOGLE_SATELLITE_TILE_URL,
  GOOGLE_STREET_LABEL_TILE_URL,
  SATELLITE_TILE_URL,
} from "../src/lib/satelliteTiles";

const propertyMapSource = readFileSync(new URL("../src/components/map/PropertySatelliteMap.tsx", import.meta.url), "utf8");

describe("satellite imagery tiles", () => {
  it("requests Google satellite images with x, y, and z and no Maps key", () => {
    expect(SATELLITE_TILE_URL).toBe(GOOGLE_SATELLITE_TILE_URL);
    expect(GOOGLE_SATELLITE_TILE_URL).toBe("https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}");
    expect(GOOGLE_SATELLITE_TILE_URL.toLowerCase()).not.toContain("key=");
    expect(GOOGLE_SATELLITE_MAX_NATIVE_ZOOM).toBe(21);
  });

  it("draws street names over the property satellite view without taking clicks from the pin or dots", () => {
    expect(GOOGLE_STREET_LABEL_TILE_URL).toBe("https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}");
    expect(GOOGLE_STREET_LABEL_TILE_URL.toLowerCase()).not.toContain("key=");
    expect(propertyMapSource).toContain("addStreetNameLayer(L, map)");
    expect(propertyMapSource).toContain("draggable: !readonly");
  });

  it("keeps Esri World Imagery for tiles Google does not return", () => {
    expect(ESRI_SATELLITE_TILE_URL).toContain("World_Imagery/MapServer/tile/{z}/{y}/{x}");
    expect(ESRI_SATELLITE_MAX_NATIVE_ZOOM).toBe(19);
  });
});