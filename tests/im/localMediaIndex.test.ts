import { describe, expect, it } from "vitest";
import { LocalMediaEntry, LocalMediaIndex, localMediaResourceKey } from "../../utils/im/localMediaIndex.uts";

describe("local media identity and ownership", () => {
  it("shares the same proxy image across signing changes but separates width variants", () => {
    const base = "https://example.test";
    const a = localMediaResourceKey(`${base}/api/f/s3/b/a.jpg?ak=old&w=192`, base);
    expect(a).toBe("/api/f/s3/b/a.jpg?w=192");
    expect(localMediaResourceKey("/api/f/s3/b/a.jpg?w=192&ak=new", base)).toBe(a);
    expect(localMediaResourceKey("/api/f/s3/b/a.jpg?w=448", base)).not.toBe(a);
  });

  it("does not reinterpret an external or unknown signed URL", () => {
    expect(localMediaResourceKey("https://other.test/api/f/s3/b/a.jpg?ak=x", "https://example.test")).toBe("");
    expect(localMediaResourceKey("/api/f/s3/b/a.jpg?version=2", "https://example.test")).toBe("");
  });

  it("tracks references without duplicating the stored file", () => {
    const index = new LocalMediaIndex();
    const entry = new LocalMediaEntry();
    entry.key = "file"; entry.bytes = 1024; entry.storedAt = 1000;
    index.entries.push(entry);
    index.addReference(entry, "group-a", "image");
    index.addReference(entry, "group-b", "avatar");
    index.addReference(entry, "group-a", "image");
    expect(entry.conversations).toEqual(["group-a", "group-b"]);
    expect(entry.uses).toEqual(["image|group-a", "avatar|group-b"]);
    expect(index.bytes()).toBe(1024);
    expect(index.isFresh(entry, 2000, 3600000)).toBe(true);
    expect(index.isFresh(entry, 3601000, 3600000)).toBe(false);
  });
});
