import { describe, expect, it } from "vitest";
import {
  inventoryPhotoType,
  isBlockedInventoryPhotoAddress,
  isBlockedInventoryPhotoHost,
  resolveInventoryPhoto,
} from "./inventoryPhoto";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe("inventory photo validation", () => {
  it("accepts PNG JPEG and WebP magic bytes and rejects other files", () => {
    expect(inventoryPhotoType(PNG)).toBe("image/png");
    expect(inventoryPhotoType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(inventoryPhotoType(Buffer.from("RIFF....WEBP"))).toBe("image/webp");
    expect(inventoryPhotoType(Buffer.from("<svg></svg>"))).toBeNull();
    expect(inventoryPhotoType(Buffer.from("%PDF-1.4"))).toBeNull();
  });

  it("blocks private and local photo hosts", () => {
    expect(isBlockedInventoryPhotoHost("localhost")).toBe(true);
    expect(isBlockedInventoryPhotoHost("127.0.0.1")).toBe(true);
    expect(isBlockedInventoryPhotoHost("169.254.169.254")).toBe(true);
    expect(isBlockedInventoryPhotoHost("10.0.0.8")).toBe(true);
    expect(isBlockedInventoryPhotoHost("192.168.1.20")).toBe(true);
    expect(isBlockedInventoryPhotoAddress("::1")).toBe(true);
    expect(isBlockedInventoryPhotoHost("example.com")).toBe(false);
    expect(isBlockedInventoryPhotoAddress("8.8.8.8")).toBe(false);
  });

  it("rejects oversized, non-image, and local URL photos", async () => {
    const huge = `data:image/png;base64,${Buffer.alloc(5 * 1024 * 1024 + 10, 1).toString("base64")}`;
    const oversized = await resolveInventoryPhoto(1, { photoUrl: huge });
    expect(oversized.ok).toBe(false);

    const svg = await resolveInventoryPhoto(1, { photoBase64: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>").toString("base64") });
    expect(svg.ok).toBe(false);

    const local = await resolveInventoryPhoto(1, { photoUrl: "https://127.0.0.1/secret.png" });
    expect(local).toMatchObject({ ok: false, status: 400 });

    const http = await resolveInventoryPhoto(1, { photoUrl: "http://example.com/part.png" });
    expect(http).toMatchObject({ ok: false, status: 400 });
  });
});
