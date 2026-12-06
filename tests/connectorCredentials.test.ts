import { describe, expect, it } from "vitest";
import {
  buildConnectorCredentialFields,
  clearConnectorCredentialValues,
  hasConnectorCredentialValues,
} from "@/utils/connectorCredentials";

describe("连接器动态凭证", () => {
  it("使用提供方字段顺序、提交键及展示配置，密钥初始隐藏", () => {
    const fields = buildConnectorCredentialFields({
      authType: "custom",
      authConfig: {
        fields: [
          { name: "clientId", label: "Client ID", secret: false },
          { name: "clientSecret", label: "Client Secret", placeholder: "Paste secret" },
        ],
      },
    } as UTSJSONObject);
    expect(fields).toMatchObject([
      { name: "clientId", label: "Client ID", secret: false, revealed: false, value: "" },
      { name: "clientSecret", label: "Client Secret", placeholder: "Paste secret", secret: true, revealed: false, value: "" },
    ]);
  });

  it.each([
    ["api_key", { keyName: "apiToken" }, "apiToken"],
    ["api_key", { fields: [] }, "apiKey"],
    ["bearer", { fields: "legacy" }, "token"],
  ])("兼容 %s 的单字段配置", (authType, authConfig, name) => {
    const fields = buildConnectorCredentialFields({ authType, authConfig } as UTSJSONObject);
    expect(fields).toMatchObject([{ name, secret: true, value: "" }]);
  });

  it("过滤无效、重复或不安全的提交键，只接受明确布尔值来取消掩码", () => {
    const fields = buildConnectorCredentialFields({
      authType: "custom",
      authConfig: { fields: [null, "bad", {}, { name: "__proto__" }, { name: "key", secret: 0 }, { name: "key" }] },
    } as UTSJSONObject);
    expect(fields).toMatchObject([{ name: "key", secret: true }]);
    expect(buildConnectorCredentialFields({ authType: "custom" } as UTSJSONObject)).toEqual([]);
  });

  it("凭证填完整才允许提交，收起或成功时清空值与显隐状态", () => {
    const fields = buildConnectorCredentialFields({
      authType: "custom",
      authConfig: { fields: [{ name: "tenantId" }, { name: "secret" }] },
    } as UTSJSONObject);
    fields[0].value = "tenant";
    fields[1].value = " ";
    expect(hasConnectorCredentialValues(fields)).toBe(false);
    fields[1].value = "value-" + "x".repeat(200);
    fields[1].revealed = true;
    expect(hasConnectorCredentialValues(fields)).toBe(true);
    clearConnectorCredentialValues(fields);
    expect(hasConnectorCredentialValues(fields)).toBe(false);
    expect(fields.every((field) => field.value === "" && !field.revealed)).toBe(true);
  });
});
