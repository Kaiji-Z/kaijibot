/**
 * Reports a `models.json` the model registry could not read.
 *
 * The registry keeps a load error and goes on with the built-in catalog alone
 * (`getError()`), and nothing asked for it: a file the schema rejected was
 * dropped whole and silently for months. `discoverModels` builds a registry on
 * every call, so an error is news the first time this process sees it — and
 * once more after a read that succeeded.
 */

/** How many lines of an error the log shows before it counts the rest. */
const MAX_DETAIL_LINES = 3;

/** A registry's multi-line error, shortened for the log; its file path stays. */
function summarizeModelsJsonError(error: string): string {
  const lines = error.split("\n");
  const file = lines.find((line) => line.startsWith("File: "));
  const detail = lines.filter((line) => line.trim() !== "" && !line.startsWith("File: "));
  const shown =
    detail.length > MAX_DETAIL_LINES
      ? [...detail.slice(0, MAX_DETAIL_LINES), `… and ${detail.length - MAX_DETAIL_LINES} more`]
      : detail;
  return [...shown, ...(file ? [file] : [])].join("\n");
}

/** Reports the registry's load error, or takes note that the file read. */
export type ModelsJsonLoadErrorReporter = (error: string | undefined) => void;

export function createModelsJsonLoadErrorReporter(deps: {
  warn: (message: string) => void;
}): ModelsJsonLoadErrorReporter {
  let reported: string | undefined;
  return (error) => {
    if (!error) {
      reported = undefined;
      return;
    }
    if (error === reported) {
      return;
    }
    reported = error;
    deps.warn(
      `models.json is not read by the model registry; only the built-in catalog is in use until it is fixed:\n${summarizeModelsJsonError(error)}`,
    );
  };
}
