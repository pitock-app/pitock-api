import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.fn(() => ({}));
vi.mock("@openrouter/ai-sdk-provider", () => ({ createOpenRouter: vi.fn(() => ({ chat })) }));

import { createProviderModel } from "../../src/modules/ai/providers.js";

describe("createProviderModel", () => {
  beforeEach(() => chat.mockClear());

  it("creates OpenRouter models excluding data-collecting providers", () => {
    createProviderModel("openrouter", "some/model", "sk-or-test");
    expect(chat).toHaveBeenCalledWith("some/model", { provider: { data_collection: "deny" } });
  });
});
