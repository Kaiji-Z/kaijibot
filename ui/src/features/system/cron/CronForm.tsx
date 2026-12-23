import { useMemo, useState } from "react";
// The parent remounts this form (via the `key` prop) whenever the editing target changes, so
// the fields derive once from the target in the lazy initializer below.
import { Button } from "../../../components/Button.tsx";
import { Sheet } from "../../../components/Sheet.tsx";
import { useI18n } from "../../../i18n/index.ts";
import type { CronJob } from "../../../rpc/system-data.ts";

// The cron job create/edit/clone form (T5.4), one Sheet. The field set mirrors the old
// overlay form (views/cron.ts): basics, schedule (every/at/cron + stagger), execution
// (sessionTarget/wakeMode/payload), delivery (announce/webhook/none) and the advanced block
// (deleteAfterRun/clearAgent/sessionKey/lightContext/failureAlert). Validation is client-side
// like the old validateCronForm: name and payload text are required, the schedule needs its
// kind-specific field.

export type CronFormFieldErrors = Partial<
  Record<"name" | "payloadText" | "everyAmount" | "at" | "cronExpr" | "staggerAmount", string>
>;

export type CronFormState = {
  name: string;
  description: string;
  agentId: string;
  enabled: boolean;
  scheduleKind: "every" | "at" | "cron";
  everyAmount: string;
  everyUnit: "seconds" | "minutes" | "hours";
  at: string;
  cronExpr: string;
  cronTz: string;
  scheduleExact: boolean;
  staggerAmount: string;
  staggerUnit: "seconds" | "minutes";
  /** `session:<key>` targets round-trip too (the gateway's union allows them); a `session:`
   *  string means the select shows the raw value and submits it unchanged. */
  sessionTarget: string;
  wakeMode: "now" | "next-heartbeat";
  payloadKind: "systemEvent" | "agentTurn";
  payloadText: string;
  payloadModel: string;
  payloadThinking: string;
  timeoutSeconds: string;
  deliveryMode: "none" | "announce" | "webhook";
  deliveryChannel: string;
  deliveryTo: string;
  deliveryAccountId: string;
  deleteAfterRun: boolean;
  clearAgent: boolean;
  sessionKey: string;
  lightContext: boolean;
  failureAlertMode: "inherit" | "disabled" | "custom";
  failureAlertAfter: string;
  failureAlertTo: string;
};

export const emptyCronForm: CronFormState = {
  name: "",
  description: "",
  agentId: "",
  enabled: true,
  scheduleKind: "every",
  everyAmount: "30",
  everyUnit: "minutes",
  at: "",
  cronExpr: "",
  cronTz: "",
  scheduleExact: false,
  staggerAmount: "",
  staggerUnit: "seconds",
  // The gateway's own default for agentTurn jobs is ISOLATED ("NOT current/main, to avoid
  // token accumulation", cron/normalize.ts) — defaulting the form to main silently filed
  // every new job into the main session (review finding).
  sessionTarget: "isolated",
  wakeMode: "now",
  payloadKind: "agentTurn",
  payloadText: "",
  payloadModel: "",
  payloadThinking: "",
  timeoutSeconds: "",
  deliveryMode: "none",
  deliveryChannel: "last",
  deliveryTo: "",
  deliveryAccountId: "",
  deleteAfterRun: false,
  clearAgent: false,
  sessionKey: "",
  lightContext: false,
  failureAlertMode: "inherit",
  failureAlertAfter: "",
  failureAlertTo: "",
};

const UNIT_MS: Record<CronFormState["everyUnit"], number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
};

/** UTC ISO → the local `datetime-local` string, so the input shows the wall-clock time the
 *  job will actually run at (the old slice(0,16) showed UTC, and submitting re-parsed that as
 *  local — every edit shifted the run time by the UTC offset, review finding). */
function utcToLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 16);
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Derives the form state from an existing job (edit / clone). */
export function formFromJob(job: CronJob): CronFormState {
  const form: CronFormState = { ...emptyCronForm };
  form.name = job.name ?? "";
  form.description = job.description ?? "";
  form.agentId = typeof job.agentId === "string" ? job.agentId : "";
  form.enabled = job.enabled;
  // `session:<key>` targets survive the round trip; only unknown values fall back to main.
  form.sessionTarget =
    typeof job.sessionTarget === "string" &&
    (job.sessionTarget === "isolated" ||
      job.sessionTarget === "main" ||
      job.sessionTarget.startsWith("session:"))
      ? job.sessionTarget
      : "main";
  form.wakeMode = job.wakeMode === "next-heartbeat" ? "next-heartbeat" : "now";
  form.deleteAfterRun = job.deleteAfterRun === true;
  form.sessionKey = typeof job.sessionKey === "string" ? job.sessionKey : "";
  const schedule = job.schedule ?? {};
  if (schedule.kind === "at" && typeof schedule.at === "string") {
    form.scheduleKind = "at";
    form.at = utcToLocalInput(schedule.at);
  } else if (schedule.kind === "cron" && typeof schedule.expr === "string") {
    form.scheduleKind = "cron";
    form.cronExpr = schedule.expr;
    form.cronTz = typeof schedule.tz === "string" ? schedule.tz : "";
    if (typeof schedule.staggerMs === "number" && schedule.staggerMs > 0) {
      form.staggerAmount = String(Math.round(schedule.staggerMs / 1000));
      form.staggerUnit = "seconds";
    }
  } else if (typeof schedule.everyMs === "number") {
    form.scheduleKind = "every";
    if (schedule.everyMs % 3_600_000 === 0) {
      form.everyAmount = String(schedule.everyMs / 3_600_000);
      form.everyUnit = "hours";
    } else if (schedule.everyMs % 60_000 === 0) {
      form.everyAmount = String(schedule.everyMs / 60_000);
      form.everyUnit = "minutes";
    } else {
      form.everyAmount = String(Math.round(schedule.everyMs / 1000));
      form.everyUnit = "seconds";
    }
  }
  const payload = job.payload ?? {};
  if (payload.kind === "systemEvent") {
    form.payloadKind = "systemEvent";
    form.payloadText = typeof payload.text === "string" ? payload.text : "";
  } else {
    form.payloadKind = "agentTurn";
    form.payloadText = typeof payload.message === "string" ? payload.message : "";
    form.payloadModel = typeof payload.model === "string" ? payload.model : "";
    form.payloadThinking = typeof payload.thinking === "string" ? payload.thinking : "";
    form.timeoutSeconds =
      typeof payload.timeoutSeconds === "number" ? String(payload.timeoutSeconds) : "";
    form.lightContext = payload.lightContext === true;
  }
  const delivery = job.delivery ?? null;
  if (delivery && typeof delivery === "object") {
    form.deliveryMode = delivery.mode === "webhook" ? "webhook" : "announce";
    form.deliveryChannel = typeof delivery.channel === "string" ? delivery.channel : "last";
    form.deliveryTo = typeof delivery.to === "string" ? delivery.to : "";
    form.deliveryAccountId = typeof delivery.accountId === "string" ? delivery.accountId : "";
  }
  const alert = (job as { failureAlert?: unknown }).failureAlert;
  if (alert === false) {
    form.failureAlertMode = "disabled";
  } else if (alert && typeof alert === "object") {
    const alertRecord = alert as Record<string, unknown>;
    form.failureAlertMode = "custom";
    form.failureAlertAfter = typeof alertRecord.after === "number" ? String(alertRecord.after) : "";
    form.failureAlertTo = typeof alertRecord.to === "string" ? alertRecord.to : "";
  }
  return form;
}

export function validateCronForm(form: CronFormState): CronFormFieldErrors {
  const errors: CronFormFieldErrors = {};
  if (!form.name.trim()) {
    errors.name = "required";
  }
  if (!form.payloadText.trim()) {
    errors.payloadText = "required";
  }
  if (form.scheduleKind === "every") {
    const amount = Number(form.everyAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      errors.everyAmount = "invalid";
    }
  }
  if (form.scheduleKind === "at" && !form.at.trim()) {
    errors.at = "required";
  }
  if (form.scheduleKind === "cron" && !form.cronExpr.trim()) {
    errors.cronExpr = "required";
  }
  if (!form.scheduleExact && form.staggerAmount.trim()) {
    const stagger = Number(form.staggerAmount);
    if (!Number.isFinite(stagger) || stagger < 0) {
      errors.staggerAmount = "invalid";
    }
  }
  return errors;
}

/** Builds the cron.add / cron.update patch body from the form. */
export function buildCronJobBody(
  form: CronFormState,
  options?: { mode?: "create" | "update" },
): {
  job: Record<string, unknown>;
  errors: CronFormFieldErrors;
} {
  const errors = validateCronForm(form);
  if (Object.keys(errors).length > 0) {
    return { job: {}, errors };
  }
  // An update is a per-key merge on the gateway: a field the body leaves out keeps its saved
  // value. So on an update a blank override goes out as `null`, which takes it off; a new job
  // has nothing to clear and the blank is simply left out.
  const blank = options?.mode === "update" ? null : undefined;
  const override = (
    key: string,
    value: string | number | boolean | undefined,
  ): Record<string, unknown> =>
    value === undefined && blank === undefined
      ? {}
      : { [key]: value === undefined ? blank : value };
  // A ticked box is `true`; on an update an unticked one goes out as `false`, which takes it off.
  const lightContext = form.lightContext ? true : options?.mode === "update" ? false : undefined;
  const schedule: Record<string, unknown> =
    form.scheduleKind === "every"
      ? {
          kind: "every",
          everyMs: Number(form.everyAmount) * UNIT_MS[form.everyUnit],
        }
      : form.scheduleKind === "at"
        ? { kind: "at", at: new Date(form.at).toISOString() }
        : {
            kind: "cron",
            expr: form.cronExpr.trim(),
            ...(form.cronTz.trim() ? { tz: form.cronTz.trim() } : {}),
          };
  if (form.scheduleKind === "cron") {
    // 精确时机 goes out as an explicit 0: a patch without `staggerMs` means 「keep the job's」
    // to the gateway, so checking the box on an existing job changed nothing (review
    // 2026-12-23).
    const staggerMs = form.scheduleExact
      ? 0
      : Number(form.staggerAmount) * (form.staggerUnit === "minutes" ? 60_000 : 1000);
    if (form.scheduleExact || staggerMs > 0) {
      schedule.staggerMs = staggerMs;
    }
  }
  const payload: Record<string, unknown> =
    form.payloadKind === "systemEvent"
      ? { kind: "systemEvent", text: form.payloadText }
      : {
          kind: "agentTurn",
          message: form.payloadText,
          ...override("model", form.payloadModel.trim() || undefined),
          ...override("thinking", form.payloadThinking.trim() || undefined),
          ...override(
            "timeoutSeconds",
            form.timeoutSeconds.trim() ? Number(form.timeoutSeconds) : undefined,
          ),
          ...override("lightContext", lightContext),
        };
  // A cleared field goes out as the empty value, not as an absent key (see `blank` above):
  // omitting a blank description, session key or delivery target used to leave the saved one in
  // place while the form showed the blank (review 2026-12-23).
  const delivery: Record<string, unknown> =
    form.deliveryMode === "none"
      ? { mode: "none" }
      : form.deliveryMode === "announce"
        ? {
            mode: "announce",
            channel: form.deliveryChannel.trim() || "last",
            to: form.deliveryTo.trim(),
            accountId: form.deliveryAccountId.trim(),
          }
        : { mode: "webhook", to: form.deliveryTo.trim() };
  // 「inherit」 says 「back to the gateway default」 on an update (null); a new job has nothing
  // to go back from.
  const failureAlert: Record<string, unknown> | false | null | undefined =
    form.failureAlertMode === "disabled"
      ? false
      : form.failureAlertMode === "custom"
        ? {
            after: form.failureAlertAfter.trim() ? Number(form.failureAlertAfter) : 2,
            to: form.failureAlertTo.trim(),
          }
        : blank;
  const job: Record<string, unknown> = {
    name: form.name.trim(),
    description: form.description.trim(),
    ...(form.clearAgent
      ? { agentId: null }
      : form.agentId.trim()
        ? { agentId: form.agentId.trim() }
        : {}),
    enabled: form.enabled,
    deleteAfterRun: form.deleteAfterRun,
    schedule,
    sessionTarget: form.sessionTarget,
    wakeMode: form.wakeMode,
    payload,
    delivery,
    ...(failureAlert !== undefined ? { failureAlert } : {}),
    sessionKey: form.sessionKey.trim() || null,
  };
  return { job, errors };
}

/** One-line schedule text for the job card. */
export function formatCronSchedule(schedule: Record<string, unknown>): string {
  if (schedule.kind === "every" && typeof schedule.everyMs === "number") {
    if (schedule.everyMs % 3_600_000 === 0) {
      return `every ${schedule.everyMs / 3_600_000}h`;
    }
    if (schedule.everyMs % 60_000 === 0) {
      return `every ${schedule.everyMs / 60_000}m`;
    }
    return `every ${Math.round(schedule.everyMs / 1000)}s`;
  }
  if (schedule.kind === "at" && typeof schedule.at === "string") {
    return `at ${schedule.at}`;
  }
  if (schedule.kind === "cron" && typeof schedule.expr === "string") {
    return schedule.expr;
  }
  return "—";
}

type CronFormProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Null = create; a job = edit; a job + clone = clone. */
  editing: { job: CronJob | null; clone: boolean } | null;
  agents: { id: string }[];
  models: string[];
  channels: string[];
  submitting: boolean;
  error: string | null;
  onSubmit: (form: CronFormState) => void;
};

export function CronForm({
  open,
  onOpenChange,
  editing,
  agents,
  models,
  channels,
  submitting,
  error,
  onSubmit,
}: CronFormProps) {
  const { t } = useI18n();
  const [form, setForm] = useState<CronFormState>(() =>
    editing?.job ? formFromJob(editing.job) : emptyCronForm,
  );
  const errors = validateCronForm(form);
  const err = (field: keyof CronFormFieldErrors) => (errors[field] ? "cron-field--error" : "");
  const set = (patch: Partial<CronFormState>) => setForm((prev) => ({ ...prev, ...patch }));
  const channelOptions = useMemo(() => {
    const options = ["last", ...channels.filter((ch) => ch !== "last")];
    return Array.from(new Set(options));
  }, [channels]);

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={editing?.job && !editing.clone ? t("cron.form.edit") : t("cron.form.new")}
      description={t("cron.form.subtitle")}
      className="cron-form-sheet"
    >
      <div className="cron-form" data-testid="cron-form">
        <section className="cron-form__section">
          <h4 className="cron-form__title">{t("cron.form.basics")}</h4>
          <label className="cron-field">
            <span className="cron-field__label">{t("cron.form.name")} *</span>
            <input
              value={form.name}
              className={err("name")}
              data-testid="cron-form-name"
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          <label className="cron-field">
            <span className="cron-field__label">{t("cron.form.description")}</span>
            <input
              value={form.description}
              onChange={(e) => set({ description: e.target.value })}
            />
          </label>
          <label className="cron-field">
            <span className="cron-field__label">{t("cron.form.agentId")}</span>
            <select
              value={form.clearAgent ? "" : form.agentId}
              disabled={form.clearAgent}
              onChange={(e) => set({ agentId: e.target.value })}
            >
              <option value="">{t("cron.form.agentDefault")}</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.id}
                </option>
              ))}
            </select>
          </label>
          <label className="cron-field cron-field--check">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
            <span>{t("cron.form.enabled")}</span>
          </label>
        </section>

        <section className="cron-form__section">
          <h4 className="cron-form__title">{t("cron.form.scheduleSection")}</h4>
          <label className="cron-field">
            <span className="cron-field__label">{t("cron.form.scheduleKind")}</span>
            <select
              value={form.scheduleKind}
              data-testid="cron-form-schedule-kind"
              onChange={(e) =>
                set({ scheduleKind: e.target.value as CronFormState["scheduleKind"] })
              }
            >
              <option value="every">{t("cron.form.every")}</option>
              <option value="at">{t("cron.form.at")}</option>
              <option value="cron">{t("cron.form.cronExpr")}</option>
            </select>
          </label>
          {form.scheduleKind === "every" ? (
            <div className="cron-inline">
              <input
                value={form.everyAmount}
                className={err("everyAmount")}
                data-testid="cron-form-every"
                onChange={(e) => set({ everyAmount: e.target.value })}
              />
              <select
                value={form.everyUnit}
                onChange={(e) => set({ everyUnit: e.target.value as CronFormState["everyUnit"] })}
              >
                <option value="seconds">{t("cron.form.seconds")}</option>
                <option value="minutes">{t("cron.form.minutes")}</option>
                <option value="hours">{t("cron.form.hours")}</option>
              </select>
            </div>
          ) : null}
          {form.scheduleKind === "at" ? (
            <input
              type="datetime-local"
              value={form.at}
              className={err("at")}
              data-testid="cron-form-at"
              onChange={(e) => set({ at: e.target.value })}
            />
          ) : null}
          {form.scheduleKind === "cron" ? (
            <>
              <input
                value={form.cronExpr}
                placeholder="0 9 * * *"
                className={err("cronExpr")}
                data-testid="cron-form-expr"
                onChange={(e) => set({ cronExpr: e.target.value })}
              />
              <input
                value={form.cronTz}
                placeholder={t("cron.form.tzPlaceholder")}
                onChange={(e) => set({ cronTz: e.target.value })}
              />
            </>
          ) : null}
          {form.scheduleKind === "cron" ? (
            <>
              <label className="cron-field cron-field--check">
                <input
                  type="checkbox"
                  checked={form.scheduleExact}
                  onChange={(e) => set({ scheduleExact: e.target.checked })}
                />
                <span>{t("cron.form.exactTiming")}</span>
              </label>
              {!form.scheduleExact ? (
                <div className="cron-inline">
                  <input
                    value={form.staggerAmount}
                    className={err("staggerAmount")}
                    placeholder={t("cron.form.staggerPlaceholder")}
                    onChange={(e) => set({ staggerAmount: e.target.value })}
                  />
                  <select
                    value={form.staggerUnit}
                    onChange={(e) =>
                      set({ staggerUnit: e.target.value as CronFormState["staggerUnit"] })
                    }
                  >
                    <option value="seconds">{t("cron.form.seconds")}</option>
                    <option value="minutes">{t("cron.form.minutes")}</option>
                  </select>
                </div>
              ) : null}
            </>
          ) : null}
        </section>

        <section className="cron-form__section">
          <h4 className="cron-form__title">{t("cron.form.execution")}</h4>
          <div className="cron-inline">
            <label className="cron-field">
              <span className="cron-field__label">{t("cron.form.session")}</span>
              <select
                value={form.sessionTarget}
                onChange={(e) =>
                  set({ sessionTarget: e.target.value as CronFormState["sessionTarget"] })
                }
              >
                <option value="main">{t("cron.form.main")}</option>
                <option value="isolated">{t("cron.form.isolated")}</option>
                {/* A `session:<key>` target survives the edit round trip (the gateway's union
                    allows it); rendered so the select cannot silently show the wrong value. */}
                {form.sessionTarget.startsWith("session:") ? (
                  <option value={form.sessionTarget}>{form.sessionTarget}</option>
                ) : null}
              </select>
            </label>
            <label className="cron-field">
              <span className="cron-field__label">{t("cron.form.wakeMode")}</span>
              <select
                value={form.wakeMode}
                onChange={(e) => set({ wakeMode: e.target.value as CronFormState["wakeMode"] })}
              >
                <option value="now">{t("cron.form.now")}</option>
                <option value="next-heartbeat">{t("cron.form.nextHeartbeat")}</option>
              </select>
            </label>
          </div>
          <label className="cron-field">
            <span className="cron-field__label">{t("cron.form.payloadKind")}</span>
            <select
              value={form.payloadKind}
              onChange={(e) => set({ payloadKind: e.target.value as CronFormState["payloadKind"] })}
            >
              <option value="agentTurn">{t("cron.form.agentTurn")}</option>
              <option value="systemEvent">{t("cron.form.systemEvent")}</option>
            </select>
          </label>
          <label className="cron-field">
            <span className="cron-field__label">
              {form.payloadKind === "systemEvent"
                ? t("cron.form.systemEventText")
                : t("cron.form.taskPrompt")}{" "}
              *
            </span>
            <textarea
              rows={3}
              value={form.payloadText}
              className={err("payloadText")}
              data-testid="cron-form-payload"
              onChange={(e) => set({ payloadText: e.target.value })}
            />
          </label>
          {form.payloadKind === "agentTurn" ? (
            <div className="cron-inline">
              <label className="cron-field">
                <span className="cron-field__label">{t("cron.form.model")}</span>
                <select
                  value={form.payloadModel}
                  data-testid="cron-form-model"
                  onChange={(e) => set({ payloadModel: e.target.value })}
                >
                  <option value="">{t("cron.form.modelDefault")}</option>
                  {models.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </label>
              <label className="cron-field">
                <span className="cron-field__label">{t("cron.form.thinking")}</span>
                <input
                  value={form.payloadThinking}
                  placeholder="low / medium / high"
                  onChange={(e) => set({ payloadThinking: e.target.value })}
                />
              </label>
              <label className="cron-field">
                <span className="cron-field__label">{t("cron.form.timeout")}</span>
                <input
                  value={form.timeoutSeconds}
                  onChange={(e) => set({ timeoutSeconds: e.target.value })}
                />
              </label>
            </div>
          ) : null}
        </section>

        <section className="cron-form__section">
          <h4 className="cron-form__title">{t("cron.form.delivery")}</h4>
          <label className="cron-field">
            <span className="cron-field__label">{t("cron.form.deliveryMode")}</span>
            <select
              value={form.deliveryMode}
              data-testid="cron-form-delivery-mode"
              onChange={(e) =>
                set({ deliveryMode: e.target.value as CronFormState["deliveryMode"] })
              }
            >
              <option value="none">{t("cron.form.deliveryNone")}</option>
              <option value="announce">{t("cron.form.deliveryAnnounce")}</option>
              <option value="webhook">{t("cron.form.deliveryWebhook")}</option>
            </select>
          </label>
          {form.deliveryMode === "announce" ? (
            <>
              <label className="cron-field">
                <span className="cron-field__label">{t("cron.form.channel")}</span>
                <select
                  value={form.deliveryChannel}
                  onChange={(e) => set({ deliveryChannel: e.target.value })}
                >
                  {channelOptions.map((ch) => (
                    <option key={ch} value={ch}>
                      {ch}
                    </option>
                  ))}
                </select>
              </label>
              <label className="cron-field">
                <span className="cron-field__label">{t("cron.form.to")}</span>
                <input
                  value={form.deliveryTo}
                  onChange={(e) => set({ deliveryTo: e.target.value })}
                />
              </label>
              <label className="cron-field">
                <span className="cron-field__label">{t("cron.form.accountId")}</span>
                <input
                  value={form.deliveryAccountId}
                  onChange={(e) => set({ deliveryAccountId: e.target.value })}
                />
              </label>
            </>
          ) : null}
          {form.deliveryMode === "webhook" ? (
            <label className="cron-field">
              <span className="cron-field__label">{t("cron.form.webhookUrl")} *</span>
              <input
                value={form.deliveryTo}
                onChange={(e) => set({ deliveryTo: e.target.value })}
              />
            </label>
          ) : null}
        </section>

        <section className="cron-form__section">
          <h4 className="cron-form__title">{t("cron.form.advanced")}</h4>
          <label className="cron-field cron-field--check">
            <input
              type="checkbox"
              checked={form.deleteAfterRun}
              onChange={(e) => set({ deleteAfterRun: e.target.checked })}
            />
            <span>{t("cron.form.deleteAfterRun")}</span>
          </label>
          <label className="cron-field cron-field--check">
            <input
              type="checkbox"
              checked={form.clearAgent}
              onChange={(e) => set({ clearAgent: e.target.checked })}
            />
            <span>{t("cron.form.clearAgent")}</span>
          </label>
          <label className="cron-field cron-field--check">
            <input
              type="checkbox"
              checked={form.lightContext}
              disabled={form.payloadKind !== "agentTurn"}
              onChange={(e) => set({ lightContext: e.target.checked })}
            />
            <span>{t("cron.form.lightContext")}</span>
          </label>
          <label className="cron-field">
            <span className="cron-field__label">{t("cron.form.sessionKey")}</span>
            <input
              value={form.sessionKey}
              placeholder="agent:main:main"
              onChange={(e) => set({ sessionKey: e.target.value })}
            />
          </label>
          {form.payloadKind === "agentTurn" ? (
            <>
              <label className="cron-field">
                <span className="cron-field__label">{t("cron.form.failureAlert")}</span>
                <select
                  value={form.failureAlertMode}
                  onChange={(e) =>
                    set({ failureAlertMode: e.target.value as CronFormState["failureAlertMode"] })
                  }
                >
                  <option value="inherit">{t("cron.form.alertInherit")}</option>
                  <option value="disabled">{t("cron.form.alertDisabled")}</option>
                  <option value="custom">{t("cron.form.alertCustom")}</option>
                </select>
              </label>
              {form.failureAlertMode === "custom" ? (
                <div className="cron-inline">
                  <label className="cron-field">
                    <span className="cron-field__label">{t("cron.form.alertAfter")}</span>
                    <input
                      value={form.failureAlertAfter}
                      placeholder="2"
                      onChange={(e) => set({ failureAlertAfter: e.target.value })}
                    />
                  </label>
                  <label className="cron-field">
                    <span className="cron-field__label">{t("cron.form.alertTo")}</span>
                    <input
                      value={form.failureAlertTo}
                      onChange={(e) => set({ failureAlertTo: e.target.value })}
                    />
                  </label>
                </div>
              ) : null}
            </>
          ) : null}
        </section>

        {Object.keys(errors).length > 0 ? (
          <p className="cron-form__error">{t("cron.form.fixFields")}</p>
        ) : null}
        {error ? <p className="cron-form__error">{error}</p> : null}
        <div className="cron-form__actions">
          <Button
            variant="primary"
            disabled={submitting || Object.keys(errors).length > 0}
            data-testid="cron-form-submit"
            onClick={() => onSubmit(form)}
          >
            {submitting ? t("system.loading") : t("cron.form.save")}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
