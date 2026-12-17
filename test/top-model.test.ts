import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTopModelPicker,
  pickTopModel,
  type CailModelCatalog,
  type CailModelCatalogEntry,
} from "../src/index.js";

function row(id: string, order: number, overrides: Partial<CailModelCatalogEntry> = {}): CailModelCatalogEntry {
  return {
    id,
    object: "model",
    recommended: true,
    tier: "recommended",
    order,
    status: "active",
    modality: "text",
    provider: "workers-ai",
    upstream_model: id,
    pricing_known: "catalog",
    streaming: true,
    sunset: null,
    capabilities: ["text-generation", "function-calling"],
    context_length: 4096,
    registry_url: null,
    ...overrides,
  };
}

function catalogOf(...data: CailModelCatalogEntry[]): CailModelCatalog {
  return { object: "list", data };
}

describe("pickTopModel", () => {
  it("takes the lowest order, whatever the list order", () => {
    expect(pickTopModel(catalogOf(row("second", 2), row("first", 1)))?.id).toBe("first");
  });

  it("skips a model that lacks a needed capability", () => {
    const catalog = catalogOf(
      row("text-only", 1, { capabilities: ["text-generation"] }),
      row("sees", 2, { capabilities: ["text-generation", "vision"] }),
    );
    expect(pickTopModel(catalog, ["vision"])?.id).toBe("sees");
    expect(pickTopModel(catalog, ["vision", "function-calling"])).toBeUndefined();
  });

  it.each([
    ["speech recognition", { capabilities: ["automatic-speech-recognition"] }],
    ["image", { modality: "image" }],
    ["advanced", { recommended: false, tier: "advanced" }],
    ["deprecated", { status: "deprecated" }],
    ["retiring", { status: "retiring" }],
  ] satisfies [string, Partial<CailModelCatalogEntry>][])("never picks a model that is %s", (_name, overrides) => {
    expect(pickTopModel(catalogOf(row("no", 1, overrides), row("yes", 2)))?.id).toBe("yes");
  });
});

describe("createTopModelPicker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("remembers the choice for five minutes, then follows a change in the catalog", async () => {
    const getCatalogSnapshot = vi.fn()
      .mockResolvedValueOnce(catalogOf(row("old", 1)))
      .mockResolvedValueOnce(catalogOf(row("new", 1), row("old", 2)));
    const topModel = createTopModelPicker();

    expect(await topModel({ getCatalogSnapshot })).toEqual(row("old", 1));
    vi.advanceTimersByTime(5 * 60 * 1000 - 1);
    expect((await topModel({ getCatalogSnapshot }))?.id).toBe("old");
    expect(getCatalogSnapshot).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect((await topModel({ getCatalogSnapshot }))?.id).toBe("new");
  });

  it("applies the needed capabilities", async () => {
    const getCatalogSnapshot = vi.fn().mockResolvedValue(catalogOf(
      row("text-only", 1),
      row("sees", 2, { capabilities: ["text-generation", "vision"] }),
    ));
    expect((await createTopModelPicker(["vision"])({ getCatalogSnapshot }))?.id).toBe("sees");
  });

  it("has no choice until the catalog can be read, and retries after 30 seconds", async () => {
    const getCatalogSnapshot = vi.fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(catalogOf(row("live", 1)));
    const topModel = createTopModelPicker();

    expect(await topModel({ getCatalogSnapshot })).toBeUndefined();
    expect(await topModel({ getCatalogSnapshot })).toBeUndefined();
    expect(getCatalogSnapshot).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30 * 1000);
    expect((await topModel({ getCatalogSnapshot }))?.id).toBe("live");
  });

  it.each([
    ["the catalog can't be read", () => Promise.reject(new Error("down"))],
    ["no model qualifies", () => Promise.resolve(catalogOf())],
  ])("keeps the last choice when %s", async (_name, secondRead) => {
    const getCatalogSnapshot = vi.fn()
      .mockResolvedValueOnce(catalogOf(row("live", 1)))
      .mockImplementationOnce(secondRead);
    const topModel = createTopModelPicker();

    await topModel({ getCatalogSnapshot });
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect((await topModel({ getCatalogSnapshot }))?.id).toBe("live");
    expect(getCatalogSnapshot).toHaveBeenCalledTimes(2);
  });

  it("gives up on a catalog read that hangs", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const choice = await createTopModelPicker()({
      getCatalogSnapshot: (options) => new Promise((_resolve, reject) => {
        if (options?.signal?.aborted) reject(options.signal.reason);
      }),
    });
    expect(choice).toBeUndefined();
    expect(timeout).toHaveBeenCalledWith(5000);
  });
});
