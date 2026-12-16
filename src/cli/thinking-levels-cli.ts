import type { Api, Model } from "@earendil-works/pi-ai/compat";
import type { Command } from "commander";
import { ModelRegistry } from "../agent-engine/model-registry.js";
import { getAgentDir } from "../agent-engine/paths.js";
import { ThinkingEvidenceStore } from "../agent-engine/thinking-levels/evidence.js";
import {
  refreshThinkingLevels,
  type RefreshReport,
} from "../agent-engine/thinking-levels/refresh.js";
import { resolveOpenRouterReasoningDeclaration } from "../agents/pi-embedded-runner/openrouter-model-capabilities.js";
import {
  AuthStorage,
  discoverModels,
  resolvePiCredentialsForDiscovery,
} from "../agents/pi-model-discovery.js";
import { t } from "./i18n/translate.js";

/**
 * `kaijibot thinking-levels` — refresh the runtime thinking-level evidence
 * table. Reads the model catalog, probes each declared level with tiny
 * requests, records acceptances / rejections (with TTL) atomically.
 *
 * Test seams: `--models-json` and `--evidence-path` point at throwaway files
 * so no run ever touches the real ~/.kaijibot or leaves the host.
 */
export function registerThinkingLevelsCli(program: Command): void {
  const cmd = program
    .command("thinking-levels")
    .description(t("cli.commands.thinkingLevels.description"));

  cmd
    .command("refresh")
    .description(t("cli.commands.thinkingLevels.refresh.description"))
    .option("--json", t("cli.commands.thinkingLevels.refresh.optionJson"))
    .option("--provider <id>", t("cli.commands.thinkingLevels.refresh.optionProvider"))
    .option("--model <fragment>", t("cli.commands.thinkingLevels.refresh.optionModel"))
    .option("--models-json <path>", t("cli.commands.thinkingLevels.refresh.optionModelsJson"))
    .option("--evidence-path <path>", t("cli.commands.thinkingLevels.refresh.optionEvidencePath"))
    .option("--dry", t("cli.commands.thinkingLevels.refresh.optionDry"))
    .option("--probe-default", "Also probe which supported level the default effort behaves like")
    .option("--probe-enum", "Also probe an invalid effort value to enumerate the legal ones")
    .action(
      async (options: {
        json?: boolean;
        provider?: string;
        model?: string;
        modelsJson?: string;
        evidencePath?: string;
        dry?: boolean;
        probeDefault?: boolean;
        probeEnum?: boolean;
      }) => {
        const agentDir = getAgentDir();
        const credentials = resolvePiCredentialsForDiscovery(agentDir);
        const authStorage = AuthStorage.inMemory(credentials);
        // Custom models-json (test seam) loads without plugin decoration;
        // the default path runs the full KaijiBot discovery pipeline.
        const models = options.modelsJson
          ? ModelRegistry.create(authStorage, options.modelsJson).getAll()
          : discoverModels(authStorage, agentDir).getAll();
        const evidence = new ThinkingEvidenceStore(
          options.evidencePath ? { filePath: options.evidencePath } : {},
        );
        // A probe sends the model's provider key. A provider without an
        // api_key credential on this host is skipped, never probed with a
        // made-up key.
        const hasApiKey = (model: Model<Api>): boolean =>
          credentials[model.provider]?.type === "api_key";
        const resolveApiKey = (model: Model<Api>): string | undefined => {
          const credential = credentials[model.provider];
          return credential?.type === "api_key" ? credential.key : undefined;
        };

        if (options.dry) {
          const plan = models
            .filter((m) => !options.provider || m.provider === options.provider)
            .filter((m) => !options.model || m.id.includes(options.model))
            .filter((m) => m.reasoning)
            .map((m) => ({ provider: m.provider, modelId: m.id, hasKey: hasApiKey(m) }));
          const payload = {
            dryRun: true,
            evidencePath: evidence.path,
            candidateModels: plan,
            modelCount: plan.length,
          };
          emit(
            options,
            payload,
            () =>
              `Dry run: ${plan.length} reasoning model(s) would be probed (${plan.filter((m) => !m.hasKey).length} without credentials, skipped); evidence at ${evidence.path}`,
          );
          return;
        }

        const report: RefreshReport = await refreshThinkingLevels({
          models,
          provider: options.provider,
          modelFilter: options.model ? [options.model] : undefined,
          evidence,
          resolveApiKey,
          resolveDeclaration: (model) =>
            resolveOpenRouterReasoningDeclaration({
              provider: model.provider,
              modelId: model.id,
              baseUrl: typeof model.baseUrl === "string" ? model.baseUrl : undefined,
            }),
          probeDefaultEffort: options.probeDefault,
          probeErrorEnum: options.probeEnum,
        });
        emit(options, report, () => {
          const defaultLine =
            report.defaultProbes && report.defaultProbes.length > 0
              ? report.defaultProbes
                  .map(
                    (p) =>
                      `${p.modelId}: default ≈ ${p.closest ? p.closest.level : "?"} ` +
                      `(default ${p.defaultReasoningTokens} tok, n=${p.n})`,
                  )
                  .join("; ") + ". "
              : "";
          const enumLine =
            report.errorEnumProbes && report.errorEnumProbes.length > 0
              ? report.errorEnumProbes
                  .map((p) =>
                    p.status === "enumerated"
                      ? `${p.modelId}: legal efforts ${p.values?.join(", ")}`
                      : `${p.modelId}: ${p.status}`,
                  )
                  .join("; ") + ". "
              : "";
          return (
            `Probed ${report.results.length} level(s): ${report.summary.accepted} accepted, ` +
            `${report.summary.proven} proven, ${report.summary.rejected} rejected, ` +
            `${report.summary.skipped} skipped (budget), ${report.summary.noKey} skipped (no credentials), ` +
            `${report.summary.error} error. ` +
            (report.declarations.length > 0
              ? `${report.declarations.length} host declaration(s) attached. `
              : "") +
            defaultLine +
            enumLine +
            `Evidence: ${report.evidencePath}`
          );
        });
      },
    );
}

function emit(options: { json?: boolean }, payload: unknown, humanLine: () => string): void {
  if (options.json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  } else {
    process.stdout.write(humanLine() + "\n");
  }
}
