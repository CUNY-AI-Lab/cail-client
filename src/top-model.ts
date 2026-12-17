import type { CailCatalogOptions } from "./client.js";
import type { CailModelCatalog, CailModelCatalogEntry } from "./catalog.js";

const FRESH_MS = 5 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const READ_TIMEOUT_MS = 5 * 1000;

/**
 * The Gateway's first recommended chat model that has every needed capability.
 * Deprecated and retiring models are skipped.
 */
export function pickTopModel(
  catalog: CailModelCatalog,
  needs: readonly string[] = [],
): CailModelCatalogEntry | undefined {
  return catalog.data
    .filter((row) =>
      row.recommended &&
      row.status === "active" &&
      row.modality === "text" &&
      ["text-generation", ...needs].every((need) => row.capabilities.includes(need)))
    .sort((left, right) => left.order - right.order)[0];
}

export interface CailCatalogReader {
  getCatalogSnapshot(options?: CailCatalogOptions): Promise<CailModelCatalog>;
}

/**
 * Follow the Gateway's top pick. Keep the returned function at module scope: it
 * remembers the choice for five minutes. When the catalog can't be read, or no
 * model qualifies, it keeps the last choice and tries again after 30 seconds. It
 * resolves to undefined until there has been a first choice, and never rejects.
 *
 * Only finished choices are shared between callers, never a pending read, because
 * a Worker request can't wait on another request's fetch.
 */
export function createTopModelPicker(
  needs: readonly string[] = [],
): (client: CailCatalogReader) => Promise<CailModelCatalogEntry | undefined> {
  let choice: CailModelCatalogEntry | undefined;
  let readAgainAt = 0;
  return async (client) => {
    if (Date.now() < readAgainAt) return choice;
    let found: CailModelCatalogEntry | undefined;
    try {
      const catalog = await client.getCatalogSnapshot({
        modality: "text",
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      found = pickTopModel(catalog, needs);
    } catch {
      // Keep the last choice; the next read is in RETRY_MS.
    }
    readAgainAt = Date.now() + (found === undefined ? RETRY_MS : FRESH_MS);
    choice = found ?? choice;
    return choice;
  };
}
