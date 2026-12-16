import { describe, expect, it } from "vitest";

import {
  createPhotoStore,
  isAllowedImageMime,
  sniffImageMime,
} from "../src/services/photos.js";

const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const WEBP = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe("image sniffing", () => {
  it("recognises JPEG, PNG and WebP by magic bytes", () => {
    expect(sniffImageMime(JPEG)).toBe("image/jpeg");
    expect(sniffImageMime(PNG)).toBe("image/png");
    expect(sniffImageMime(WEBP)).toBe("image/webp");
  });

  it("rejects a text file with an image header", () => {
    expect(sniffImageMime(Buffer.from("hello, this is not an image"))).toBeNull();
    expect(sniffImageMime(Buffer.alloc(12))).toBeNull();
    expect(isAllowedImageMime("text/plain")).toBe(false);
  });
});

describe("memory photo store", () => {
  it("returns the bytes and metadata, then expires them after the TTL", () => {
    let now = 1_000;
    const store = createPhotoStore({ clock: () => now, ttlMs: 60_000 });

    const photo = store.put({
      requestId: "r1",
      buffer: JPEG,
      mimeType: "image/jpeg",
    });
    expect(store.size).toBe(1);
    expect(store.get(photo.ref)).toMatchObject({
      requestId: "r1",
      mimeType: "image/jpeg",
      sizeBytes: JPEG.length,
      expiresAt: 61_000,
    });

    now = 60_999;
    expect(store.get(photo.ref)).not.toBeNull();

    now = 61_000;
    expect(store.get(photo.ref)).toBeNull();
    expect(store.size).toBe(0);
  });

  it("removes every photo for a request but not another request's photo", () => {
    const store = createPhotoStore({ clock: () => 0 });
    const first = store.put({ requestId: "r1", buffer: JPEG, mimeType: "image/jpeg" });
    const second = store.put({ requestId: "r1", buffer: PNG, mimeType: "image/png" });
    const other = store.put({ requestId: "r2", buffer: WEBP, mimeType: "image/webp" });

    expect(store.removeByRequest("r1")).toBe(2);
    expect(store.get(first.ref)).toBeNull();
    expect(store.get(second.ref)).toBeNull();
    expect(store.get(other.ref)).not.toBeNull();
  });

  it("prunes only expired photos", () => {
    let now = 0;
    const store = createPhotoStore({ clock: () => now, ttlMs: 1_000 });
    const old = store.put({ requestId: "r1", buffer: JPEG, mimeType: "image/jpeg" });
    now = 500;
    const fresh = store.put({ requestId: "r2", buffer: PNG, mimeType: "image/png" });

    now = 1_000;
    expect(store.prune()).toBe(1);
    expect(store.get(old.ref)).toBeNull();
    expect(store.get(fresh.ref)).not.toBeNull();
  });

  it("refuses an empty buffer and an unsupported type", () => {
    const store = createPhotoStore({ clock: () => 0 });
    expect(() =>
      store.put({ requestId: "r1", buffer: Buffer.alloc(0), mimeType: "image/jpeg" }),
    ).toThrow();
    expect(() =>
      store.put({ requestId: "r1", buffer: JPEG, mimeType: "text/plain" }),
    ).toThrow();
  });
});
