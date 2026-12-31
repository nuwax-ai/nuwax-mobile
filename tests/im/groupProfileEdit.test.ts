import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const infoPage = readFileSync("subpackages/pages/im-group-info/im-group-info.uvue", "utf8");
const membersPage = readFileSync("subpackages/pages/im-group-members/im-group-members.uvue", "utf8");
const settingsPage = readFileSync("subpackages/pages/im-group-settings/im-group-settings.uvue", "utf8");
const namePopup = readFileSync(
  "subpackages/pages/im-group-settings/components/group-name-edit-popup/group-name-edit-popup.uvue",
  "utf8",
);
const pagesJson = readFileSync("pages.json", "utf8");

describe("group info and settings profile edit", () => {
  it("keeps group info member avatars the same size as the members list", () => {
    const membersSize = membersPage.match(/im-cached-avatar[^>]*:size="(\d+)"/);
    const gridAvatar = infoPage.match(/gi-grid-cell[\s\S]*im-cached-avatar[^>]*:size="(\d+)"/);
    expect(membersSize).not.toBeNull();
    expect(gridAvatar?.[1]).toBe(membersSize?.[1]);
  });

  it("opens a fullscreen name popup and picks a group avatar from the settings rows", () => {
    expect(pagesJson).not.toContain('"path": "pages/im-group-name/im-group-name"');
    expect(pagesJson).not.toContain('"path": "pages/im-group-avatar/im-group-avatar"');
    expect(settingsPage).toContain("group-name-edit-popup");
    expect(settingsPage).not.toContain("group-avatar-edit-popup");
    expect(settingsPage).toContain("openNameEdit");
    expect(settingsPage).toContain("handleChangeAvatar");
    expect(settingsPage).toContain("uni.chooseImage");
    expect(settingsPage).not.toContain("/subpackages/pages/im-group-name/im-group-name");
    expect(settingsPage).not.toContain("/subpackages/pages/im-group-avatar/im-group-avatar");
    expect(namePopup).toContain('height="100%"');
  });

  it("lets the name popup save a group name and uploads a newly picked group avatar", () => {
    expect(namePopup).toContain("apiImGroupSetName");
    expect(namePopup).toContain("handleSaveName");
    expect(namePopup).toContain("<textarea");
    expect(namePopup).toContain("gname-input");
    expect(settingsPage).toContain("apiImGroupSetAvatar");
    expect(settingsPage).toContain("uploadSingleFile");
    expect(settingsPage).toContain("uploadGroupAvatar");
  });
});
