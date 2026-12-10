import { describe, expect, it } from "vitest";
import { conversationModelMatchesAgentType, resolveConversationModelScope, resolveBoundConversationComputerId, resolveBoundComputerUnavailableKey } from "@/components/conversation-input/conversationInputOptions.uts";

describe("conversation input model selection", () => {
  it("matches the PC scope, space type, and legacy fallback rules", () => {
    expect(resolveConversationModelScope("Tenant", "", 10)).toBe("system");
    expect(resolveConversationModelScope("Space", "Personal", 10)).toBe("personal");
    expect(resolveConversationModelScope("Space", "Team", 10)).toBe("team");
    expect(resolveConversationModelScope("Space", "", 10)).toBe("personal");
    expect(resolveConversationModelScope("", "", -1)).toBe("system");
    expect(resolveConversationModelScope("", "", 10)).toBe("personal");
  });

  it("filters usage scenarios only when restrictions exist", () => {
    expect(conversationModelMatchesAgentType([], "ChatBot")).toBe(true);
    expect(conversationModelMatchesAgentType(["ChatBot"], "ChatBot")).toBe(true);
    expect(conversationModelMatchesAgentType(["TaskAgent"], "ChatBot")).toBe(false);
  });

});

describe("conversation computer availability", () => {
  it("restores the historical personal computer even when the agent defaults to cloud", () => {
    const id = resolveBoundConversationComputerId("366", "-1");
    expect(id).toBe("366");
    expect(resolveBoundComputerUnavailableKey(id, ["-1"])).toBe("Mobile.Sandbox.personalUnavailable");
  });

  it("keeps the historical computer instead of the agent's newer binding", () => {
    expect(resolveBoundConversationComputerId("366", "377")).toBe("366");
    expect(resolveBoundConversationComputerId("-1", "377")).toBe("-1");
  });

});
