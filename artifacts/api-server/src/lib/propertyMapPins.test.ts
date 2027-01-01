import { describe, expect, it } from "vitest";
import { presentMapPins, readPinMove } from "./propertyMapPins";

describe("property map pins", () => {
  it("reads a location pin move from lat and lng", () => {
    expect(readPinMove({ lat: 39.74, lng: -104.99 })).toEqual({
      kind: "location", lat: 39.74, lng: -104.99,
    });
  });

  it("reads a measurement pin move from measurementId and vertexIndex", () => {
    expect(readPinMove({
      measurementId: "front", vertexIndex: 2, lat: 39.74, lng: -104.99,
    })).toEqual({
      kind: "measurement", measurementId: "front", index: 2, lat: 39.74, lng: -104.99,
    });
  });

  it("does not treat a measurement save as a location pin move", () => {
    expect(readPinMove({
      lat: 39.74,
      lng: -104.99,
      measurements: [{ mode: "area", vertices: [[39.74, -104.99], [39.75, -104.99], [39.75, -104.98]] }],
    })).toBeNull();
  });

  it("keeps an explicit location pin move when measurements are also on the draft", () => {
    expect(readPinMove({
      pinMove: "location",
      lat: 39.7405,
      lng: -104.9915,
      measurements: [{ mode: "area", vertices: [[39.74, -104.99], [39.75, -104.99], [39.75, -104.98]] }],
    })).toEqual({
      kind: "location", lat: 39.7405, lng: -104.9915,
    });
  });

  it("returns every location, geofence, and measurement pin", () => {
    const pins = presentMapPins({
      lat: 39.7392,
      lng: -104.9903,
      geofenceLat: 39.7392,
      geofenceLng: -104.9903,
      geofenceRadius: 80,
      measurementPolygons: [{
        id: "front",
        label: "Front Lawn",
        vertices: [[39.7392, -104.9903], [39.7392, -104.9901], [39.7394, -104.9901]],
      }],
    });
    expect(pins.location).toEqual({ lat: 39.7392, lng: -104.9903 });
    expect(pins.geofence).toEqual({ lat: 39.7392, lng: -104.9903, radius: 80 });
    expect(pins.measurements).toHaveLength(3);
    expect(pins.measurements[0]).toMatchObject({ measurementId: "front", label: "Front Lawn", index: 0 });
  });
});
