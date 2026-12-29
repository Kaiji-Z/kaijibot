/**
 * The acceptance dataset the live quality tests read their `expected` from — one file, frozen
 * from `docs/ACCEPTANCE.md`, so the text is not copied into each test to drift apart.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { acceptanceCase, loadEvalDataset, type EvalCaseRecord } from "./dataset.js";

export const ACCEPTANCE_DATASET = loadEvalDataset(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "datasets", "acceptance.json"),
);

/** One case's record by id; throws when the id is not in the dataset. */
export function acceptanceRecord(id: string): EvalCaseRecord {
  return acceptanceCase(ACCEPTANCE_DATASET, id);
}
