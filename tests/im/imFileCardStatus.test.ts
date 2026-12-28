import { describe, expect, it } from "vitest";
import { imFileCardStatusKey } from "@/utils/imFileCard.uts";

describe("文件气泡状态", () => {
  it("在线预览的文件不冒充本地下载，已下载的文件仍显示真实状态", () => {
    const url = "https://example.com/manual.docx?token=abc";
    expect(imFileCardStatusKey(url, false)).toBe("Mobile.Message.fileOnlinePreview");
    expect(imFileCardStatusKey(url, true)).toBe("Mobile.Message.fileDownloaded");
  });

  it("需要下载的文件只在下载成功后显示已下载", () => {
    const url = "https://example.com/archive.zip";
    expect(imFileCardStatusKey(url, false)).toBe("Mobile.Message.fileNotDownloaded");
    expect(imFileCardStatusKey(url, true)).toBe("Mobile.Message.fileDownloaded");
    expect(imFileCardStatusKey("", false)).toBe("Mobile.Message.fileNotDownloaded");
  });
});
