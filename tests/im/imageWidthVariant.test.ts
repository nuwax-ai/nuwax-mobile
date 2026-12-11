import { expect, it, vi } from "vitest";

vi.mock("@/constants/config", () => ({ getApiBaseUrl: () => "https://testagent.xspaceagi.com" }));
import { imageWidthVariant, inheritImageWidth } from "@/utils/im/imageWidthVariant.uts";

it("adds or replaces the width while preserving the file proxy signature, query and fragment", () => {
  const raw = "https://testagent.xspaceagi.com/api/f/s3/default/avatar.jpg?ak=token&v=2#view";
  const thumbnail = imageWidthVariant(raw, 192);
  expect(thumbnail).toBe("https://testagent.xspaceagi.com/api/f/s3/default/avatar.jpg?ak=token&v=2&w=192#view");
  expect(imageWidthVariant(thumbnail, 448)).toBe("https://testagent.xspaceagi.com/api/f/s3/default/avatar.jpg?ak=token&v=2&w=448#view");
  expect(raw).not.toContain("w=");
});

it("keeps the requested width across proxy signature refresh without changing other hosts", () => {
  expect(inheritImageWidth("/api/f/s3/b/image.png?w=448", "https://testagent.xspaceagi.com/api/f/s3/b/image.png?ak=new"))
    .toBe("https://testagent.xspaceagi.com/api/f/s3/b/image.png?ak=new&w=448");
  const external = "https://cdn.example/api/f/s3/b/image.png?signature=abc";
  expect(imageWidthVariant(external, 192)).toBe(external);
  expect(inheritImageWidth("/api/f/s3/b/image.png?w=448", external)).toBe(external);
  expect(imageWidthVariant("/api/user/avatar/123", 192)).toBe("/api/user/avatar/123");
  expect(imageWidthVariant("/api/f/s3/b/image.png", 0)).toBe("/api/f/s3/b/image.png");
});
