import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import {
  applyConfigRaw,
  fetchConfigFormSnapshot,
  fetchConfigSchema,
  runGatewayUpdate,
  setConfigRaw,
  type ConfigFormSnapshot,
  type ConfigIssue,
} from "../../../rpc/config.ts";
import { fetchModelsCatalog } from "../../../rpc/system-data.ts";
import { coerceFormValues } from "../../config-form/form-coerce.ts";
import {
  cloneConfigObject,
  getValueAtPath,
  removePathValue,
  serializeConfigForm,
  setPathValue,
} from "../../config-form/form-value.ts";
import { QUICK_FIELDS } from "../../config-form/quick-fields.ts";
import { analyzeConfigSchema } from "../../config-form/schema-analyze.ts";
import {
  fieldMeta as resolveFieldMeta,
  hasSearchCriteria,
  matchesNodeSearch,
  parseConfigSearchQuery,
} from "../../config-form/schema-search.ts";
import {
  countSensitiveConfigValues,
  defaultValue as schemaDefaultValue,
  hasSensitiveConfigData,
  REDACTED_PLACEHOLDER,
  schemaType,
  type ConfigUiHint,
  type ConfigUiHints,
  type JsonSchema,
} from "../../config-form/schema-shared.ts";

// 系统 › 配置 (T5.5, the old settings config tab): the JSON-Schema driven form with masking,
// quick fields, search (text + tag:), the analyze panel (unsupported paths) and the
// 保存/应用 writes (config.set / config.apply under the baseHash guard). The pure logic lives
// in ../config-form/* (copied from the old app); this component is only the React skin.
//
// Since 2027-01-01 (the 系统 page review) each top-level property is a group that stands
// folded: the real form is about 11,000 nodes and 1,600 inputs, all rendered at once before.
// A group's fields render when it opens; a search opens every group it finds.

type FormState = {
  form: Record<string, unknown>;
  dirty: boolean;
};

function hintListOf(uiHints: Record<string, unknown>): ConfigUiHints {
  const hints: ConfigUiHints = {};
  for (const [key, value] of Object.entries(uiHints)) {
    if (value && typeof value === "object") {
      hints[key] = value as ConfigUiHint;
    }
  }
  return hints;
}

function isLongText(schema: JsonSchema): boolean {
  return (schema.description?.length ?? 0) > 200;
}

function SchemaNodeView({
  schema,
  value,
  path,
  formValue,
  hints,
  criteria,
  showAdvanced,
  revealedPaths,
  openGroups,
  searchActive,
  onToggleGroup,
  bare = false,
  onToggleReveal,
  onPatch,
  onRemove,
}: {
  schema: JsonSchema;
  value: unknown;
  path: Array<string | number>;
  formValue: Record<string, unknown>;
  hints: ConfigUiHints;
  criteria: ReturnType<typeof parseConfigSearchQuery>;
  showAdvanced: boolean;
  revealedPaths: Set<string>;
  /** The top-level groups opened by hand (only the root reads them). */
  openGroups?: ReadonlySet<string>;
  /** A search is on: every group it finds opens. */
  searchActive?: boolean;
  onToggleGroup?: (key: string) => void;
  /** An object drawn without its own fieldset and legend — a group's body. */
  bare?: boolean;
  onToggleReveal: (path: Array<string | number>) => void;
  onPatch: (path: Array<string | number>, value: unknown) => void;
  onRemove: (path: Array<string | number>) => void;
}) {
  const { t } = useI18n();
  const meta = resolveFieldMeta(path, schema, hints);
  const hint = hints[path.filter((p) => typeof p === "string").join(".")];
  if (hint?.advanced && !showAdvanced) {
    return null;
  }
  if (!matchesNodeSearch({ schema, value, path, hints, criteria })) {
    return null;
  }
  const type = schemaType(schema);
  const keyPath = path.filter((p) => typeof p === "string").join(".");
  const testId = `cfg-${keyPath || "root"}`;
  const isSensitive = hasSensitiveConfigData(value, path, hints);
  const revealed = revealedPaths.has(keyPath);

  if (type === "object") {
    const props = schema.properties ?? {};
    const entries = Object.entries(props);
    const childValue = (
      value && typeof value === "object" && !Array.isArray(value) ? value : {}
    ) as Record<string, unknown>;
    const childProps = {
      formValue: formValue,
      hints: hints,
      criteria: criteria,
      showAdvanced: showAdvanced,
      revealedPaths: revealedPaths,
      openGroups: openGroups,
      searchActive: searchActive,
      onToggleGroup: onToggleGroup,
      onToggleReveal: onToggleReveal,
      onPatch: onPatch,
      onRemove: onRemove,
    };
    if (path.length === 0) {
      // The root: each top-level object property is a group under a header, its fields
      // rendered only while open. A property that is not an object stands as it is.
      // No legend of its own: the root's title is the schema's name (「KaijiBotConfig」), and
      // the page already says 配置.
      return (
        <div className="cfg-object cfg-object--bare" data-testid={testId}>
          {entries.map(([childKey, childSchema]) => {
            if (schemaType(childSchema) !== "object") {
              return (
                <SchemaNodeView
                  key={childKey}
                  schema={childSchema}
                  value={childValue[childKey]}
                  path={[childKey]}
                  {...childProps}
                />
              );
            }
            // While a search is on, a group it finds nothing in does not stand: with every head
            // standing over the matches, the overview's 「配置 Embedding 模型」 landed 6,700 px
            // above the embedding fields (36 empty heads, lab at 320 px, 2027-01-02).
            if (
              searchActive === true &&
              !matchesNodeSearch({
                schema: childSchema,
                value: childValue[childKey],
                path: [childKey],
                hints,
                criteria,
              })
            ) {
              return null;
            }
            const open = searchActive === true || openGroups?.has(childKey) === true;
            const groupMeta = resolveFieldMeta([childKey], childSchema, hints);
            return (
              <section key={childKey} className="cfg-group">
                <button
                  type="button"
                  className="cfg-group__head"
                  data-testid={`cfg-group-${childKey}`}
                  aria-expanded={open}
                  onClick={() => onToggleGroup?.(childKey)}
                >
                  <span
                    className="cfg-group__chevron"
                    data-open={open ? "true" : undefined}
                    aria-hidden
                  >
                    ▸
                  </span>
                  <span className="cfg-group__label">{groupMeta.label}</span>
                </button>
                {open ? (
                  <div className="cfg-group__body">
                    {groupMeta.help ? <p className="cfg-help">{groupMeta.help}</p> : null}
                    <SchemaNodeView
                      schema={childSchema}
                      value={childValue[childKey]}
                      path={[childKey]}
                      bare
                      {...childProps}
                    />
                  </div>
                ) : null}
              </section>
            );
          })}
          {schema.additionalProperties && typeof schema.additionalProperties === "object" ? (
            <DynamicMapEditor
              schema={schema.additionalProperties}
              value={childValue}
              path={path}
              {...childProps}
            />
          ) : null}
        </div>
      );
    }
    if (bare) {
      return (
        <div className="cfg-object cfg-object--bare" data-testid={testId}>
          {entries.map(([childKey, childSchema]) => (
            <SchemaNodeView
              key={childKey}
              schema={childSchema}
              value={childValue[childKey]}
              path={[...path, childKey]}
              {...childProps}
            />
          ))}
          {schema.additionalProperties && typeof schema.additionalProperties === "object" ? (
            <DynamicMapEditor
              schema={schema.additionalProperties}
              value={childValue}
              path={path}
              {...childProps}
            />
          ) : null}
        </div>
      );
    }
    return (
      <fieldset className="cfg-object" data-testid={testId}>
        <legend>{meta.label}</legend>
        {meta.help ? <p className="cfg-help">{meta.help}</p> : null}
        {entries.map(([childKey, childSchema]) => (
          <SchemaNodeView
            key={childKey}
            schema={childSchema}
            value={childValue[childKey]}
            path={[...path, childKey]}
            formValue={formValue}
            hints={hints}
            criteria={criteria}
            showAdvanced={showAdvanced}
            revealedPaths={revealedPaths}
            onToggleReveal={onToggleReveal}
            onPatch={onPatch}
            onRemove={onRemove}
          />
        ))}
        {schema.additionalProperties && typeof schema.additionalProperties === "object" ? (
          <DynamicMapEditor
            schema={schema.additionalProperties}
            value={childValue}
            path={path}
            formValue={formValue}
            hints={hints}
            criteria={criteria}
            showAdvanced={showAdvanced}
            revealedPaths={revealedPaths}
            onToggleReveal={onToggleReveal}
            onPatch={onPatch}
            onRemove={onRemove}
          />
        ) : null}
      </fieldset>
    );
  }

  if (type === "array") {
    const itemsSchema = Array.isArray(schema.items) ? schema.items[0] : schema.items;
    const arr = Array.isArray(value) ? value : [];
    return (
      <div className="cfg-field" data-testid={testId}>
        <span className="cfg-field__label">{meta.label}</span>
        {meta.help ? <p className="cfg-help">{meta.help}</p> : null}
        {arr.map((item, index) => (
          <div key={index} className="cfg-array-row">
            {itemsSchema ? (
              <SchemaNodeView
                schema={itemsSchema}
                value={item}
                path={[...path, index]}
                formValue={formValue}
                hints={hints}
                criteria={parseConfigSearchQuery("")}
                showAdvanced={showAdvanced}
                revealedPaths={revealedPaths}
                onToggleReveal={onToggleReveal}
                onPatch={onPatch}
                onRemove={onRemove}
              />
            ) : (
              <code className="cfg-json">{JSON.stringify(item)}</code>
            )}
            <Button
              size="sm"
              variant="danger"
              aria-label={t("ops.remove")}
              data-testid={`cfg-remove-${keyPath}-${index}`}
              onClick={() => onRemove([...path, index])}
            >
              <X size={14} aria-hidden />
            </Button>
          </div>
        ))}
        {itemsSchema ? (
          <Button
            size="sm"
            data-testid={`cfg-add-${keyPath}`}
            onClick={() => onPatch([...path, arr.length], schemaDefaultValue(itemsSchema))}
          >
            + {t("config.form.addItem")}
          </Button>
        ) : null}
      </div>
    );
  }

  if (schema.enum && schema.enum.length > 0) {
    return (
      <label className="cfg-field" data-testid={testId}>
        <span className="cfg-field__label">{meta.label}</span>
        {meta.help ? <p className="cfg-help">{meta.help}</p> : null}
        <select
          value={value === undefined || value === null ? "" : String(value)}
          onChange={(event) =>
            onPatch(path, event.target.value === "" ? undefined : event.target.value)
          }
        >
          <option value="">—</option>
          {schema.enum.map((option) => (
            <option key={String(option)} value={String(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (type === "boolean") {
    const checked = value === true || (value === undefined && schema.default === true);
    return (
      <div className="cfg-field cfg-field--check" data-testid={testId}>
        <input
          id={testId}
          type="checkbox"
          checked={checked}
          onChange={(event) => onPatch(path, event.target.checked)}
        />
        <label htmlFor={testId}>
          <span className="cfg-field__label">{meta.label}</span>
          {meta.help ? <span className="cfg-help">{meta.help}</span> : null}
        </label>
      </div>
    );
  }

  if (type === "number" || type === "integer") {
    return (
      <label className="cfg-field" data-testid={testId}>
        <span className="cfg-field__label">{meta.label}</span>
        {meta.help ? <p className="cfg-help">{meta.help}</p> : null}
        <input
          type="number"
          step={type === "integer" ? 1 : "any"}
          value={value === undefined || value === null ? "" : String(value)}
          onChange={(event) =>
            onPatch(path, event.target.value === "" ? undefined : Number(event.target.value))
          }
        />
      </label>
    );
  }

  // string (the default leaf)
  const text = typeof value === "string" ? value : value === undefined ? "" : String(value);
  const long = isLongText(schema) || (meta.help?.length ?? 0) > 160;
  return (
    <label className="cfg-field" data-testid={testId}>
      <span className="cfg-field__label">
        {meta.label}
        {isSensitive ? (
          <button
            type="button"
            className="cfg-reveal"
            data-testid={`cfg-reveal-${keyPath}`}
            onClick={() => onToggleReveal(path)}
          >
            {revealed ? t("config.form.hide") : t("config.form.reveal")}
          </button>
        ) : null}
      </span>
      {meta.help ? <p className="cfg-help">{meta.help}</p> : null}
      {isSensitive && !revealed ? (
        <input type="password" value={text ? REDACTED_PLACEHOLDER : ""} readOnly />
      ) : long ? (
        <textarea rows={4} value={text} onChange={(event) => onPatch(path, event.target.value)} />
      ) : (
        <input
          value={text}
          placeholder={hint?.placeholder ?? ""}
          onChange={(event) => onPatch(path, event.target.value)}
        />
      )}
    </label>
  );
}

function DynamicMapEditor({
  schema,
  value,
  path,
  formValue,
  hints,
  criteria: _criteria,
  showAdvanced,
  revealedPaths,
  onToggleReveal,
  onPatch,
  onRemove,
}: {
  schema: JsonSchema;
  value: Record<string, unknown>;
  path: Array<string | number>;
  formValue: Record<string, unknown>;
  hints: ConfigUiHints;
  criteria: ReturnType<typeof parseConfigSearchQuery>;
  showAdvanced: boolean;
  revealedPaths: Set<string>;
  onToggleReveal: (path: Array<string | number>) => void;
  onPatch: (path: Array<string | number>, value: unknown) => void;
  onRemove: (path: Array<string | number>) => void;
}) {
  const { t } = useI18n();
  const [newKey, setNewKey] = useState("");
  const reserved = new Set(Object.keys(schema.properties ?? {}));
  const dynamic = Object.entries(value).filter(([key]) => !reserved.has(key));
  const add = () => {
    const key = newKey.trim();
    if (!key || reserved.has(key)) {
      return;
    }
    onPatch([...path, key], schemaDefaultValue(schema));
    setNewKey("");
  };
  return (
    <div className="cfg-map" data-testid={`cfg-map-${path.join(".")}`}>
      {dynamic.map(([key, item]) => (
        <div key={key} className="cfg-array-row">
          <SchemaNodeView
            schema={schema}
            value={item}
            path={[...path, key]}
            formValue={formValue}
            hints={hints}
            criteria={parseConfigSearchQuery("")}
            showAdvanced={showAdvanced}
            revealedPaths={revealedPaths}
            onToggleReveal={onToggleReveal}
            onPatch={onPatch}
            onRemove={onRemove}
          />
          <Button
            size="sm"
            variant="danger"
            aria-label={t("ops.remove")}
            onClick={() => onRemove([...path, key])}
          >
            <X size={14} aria-hidden />
          </Button>
        </div>
      ))}
      <div className="cfg-map__add">
        <input
          value={newKey}
          placeholder={t("config.form.newKey")}
          onChange={(event) => setNewKey(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              add();
            }
          }}
        />
        <Button size="sm" onClick={add}>
          + {t("config.form.addItem")}
        </Button>
      </div>
    </div>
  );
}

export function ConfigSection({ initialQuery }: { initialQuery?: string } = {}) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [snapshot, setSnapshot] = useState<ConfigFormSnapshot | null>(null);
  const [schema, setSchema] = useState<JsonSchema | null>(null);
  const [hints, setHints] = useState<ConfigUiHints>({});
  const [unsupported, setUnsupported] = useState<string[]>([]);
  const [showAnalyze, setShowAnalyze] = useState(false);
  const [form, setForm] = useState<FormState>({ form: {}, dirty: false });
  // A search carried in by the page's address (`?q=`) starts the form on what it finds.
  const [query, setQuery] = useState(initialQuery ?? "");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [revealedPaths, setRevealedPaths] = useState(new Set<string>());
  const [openGroups, setOpenGroups] = useState(new Set<string>());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateConfirm, setUpdateConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [showQuick, setShowQuick] = useState(true);

  const shortError = (cause: unknown) =>
    String(cause)
      .replace(/^Error:\s*/, "")
      .slice(0, 300);

  /** Set when the last write asks the gateway to restart; cleared by the next one. */
  const [restartNote, setRestartNote] = useState(false);
  /** The gateway answers a config file it cannot parse with an EMPTY config (`config: {}`,
   *  `raw: null`, `valid: false`, src/config/redact-snapshot.ts). Loaded as editable state, that
   *  emptiness saved fine — `config.set` guards the incoming text, not the file it replaces — and
   *  one click wrote a minimal config over the user's whole file (review 2026-12-23). */
  const fileBroken = snapshot?.valid === false;

  /** `resync` replaces the form with what the gateway holds — after a write. Without it a dirty
   *  form is left alone (a refresh must not wipe what the user is typing); called right after a
   *  save from the render that had it dirty, the load kept the typed values instead of the
   *  stored ones (review 2026-12-23). The reload button goes through `load`: a click handler
   *  would hand this the event, and any event reads as 「resync」. */
  const loadFrom = (resync: boolean) => {
    setLoading(true);
    setError(null);
    Promise.all([fetchConfigFormSnapshot(request), fetchConfigSchema(request)])
      .then(([nextSnapshot, nextSchema]) => {
        setSnapshot(nextSnapshot);
        setSchema((nextSchema.schema ?? null) as JsonSchema | null);
        setHints(hintListOf(nextSchema.uiHints));
        const analysis = analyzeConfigSchema(nextSchema.schema);
        setUnsupported(analysis.unsupportedPaths);
        if (resync || !form.dirty) {
          setForm({ form: cloneConfigObject(nextSnapshot.config), dirty: false });
        }
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setLoading(false));
  };
  const load = () => loadFrom(false);

  useEffect(() => {
    if (!connected) {
      return;
    }
    load();
    fetchModelsCatalog(request)
      .then((catalog) => setModels(catalog.map((model) => `${model.provider}/${model.id}`)))
      .catch(() => undefined);
  }, [connected, request]);

  // Arriving with a search in the address (the overview's 「配置 Embedding 模型」), the first
  // field it finds is brought into view — once: over it stand the ancestor groups' help texts,
  // 1,600 px of them on a phone (lab, 320 px, 2027-01-02), and a way out that lands off-screen is
  // not one. A later reload of the form does not move the page under the person.
  const treeRef = useRef<HTMLDivElement | null>(null);
  const broughtFirstFieldIntoView = useRef(false);
  useEffect(() => {
    if (!initialQuery || !schema || broughtFirstFieldIntoView.current) {
      return;
    }
    broughtFirstFieldIntoView.current = true;
    treeRef.current
      ?.querySelector<HTMLElement>("input, select, textarea")
      ?.scrollIntoView?.({ block: "center" });
  }, [initialQuery, schema]);

  const criteria = useMemo(() => parseConfigSearchQuery(query), [query]);
  const sensitiveCount = useMemo(
    () => (snapshot ? countSensitiveConfigValues(form.form, [], hints) : 0),
    [snapshot, form.form, hints],
  );

  const patch = (path: Array<string | number>, value: unknown) => {
    setForm((prev) => {
      const next = cloneConfigObject(prev.form);
      if (value === undefined) {
        removePathValue(next, path);
      } else {
        setPathValue(next, path, value);
      }
      return { form: next, dirty: true };
    });
  };

  const remove = (path: Array<string | number>) => {
    setForm((prev) => {
      const next = cloneConfigObject(prev.form);
      removePathValue(next, path);
      return { form: next, dirty: true };
    });
  };

  const serialized = useMemo(() => {
    if (!schema) {
      return serializeConfigForm(form.form);
    }
    return serializeConfigForm(coerceFormValues(form.form, schema) as Record<string, unknown>);
  }, [form.form, schema]);

  const save = () => {
    if (fileBroken) {
      return;
    }
    if (!snapshot?.hash) {
      setError(t("config.form.noHash"));
      return;
    }
    setSaving(true);
    setError(null);
    setRestartNote(false);
    setConfigRaw(request, { raw: serialized, baseHash: snapshot.hash })
      .then((result) => {
        setForm((prev) => ({ ...prev, dirty: false }));
        loadFrom(true);
        setRestartNote(result.restart !== null);
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setSaving(false));
  };

  const apply = () => {
    if (fileBroken) {
      return;
    }
    if (!snapshot?.hash) {
      setError(t("config.form.noHash"));
      return;
    }
    setApplying(true);
    setError(null);
    setRestartNote(false);
    applyConfigRaw(request, { raw: serialized, baseHash: snapshot.hash })
      .then((result) => {
        setForm((prev) => ({ ...prev, dirty: false }));
        loadFrom(true);
        setRestartNote(result.restart !== null);
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setApplying(false));
  };

  const runUpdate = () => {
    setUpdating(true);
    setError(null);
    runGatewayUpdate(request, {})
      .then((res) => {
        const record = res as { ok?: boolean; result?: { status?: string; reason?: string } };
        if (record && record.ok === false) {
          setError(`update ${record.result?.status ?? "error"}: ${record.result?.reason ?? ""}`);
        }
      })
      .catch((cause: unknown) => setError(shortError(cause)))
      .finally(() => setUpdating(false));
  };

  const toggleReveal = (path: Array<string | number>) => {
    const key = path.filter((p) => typeof p === "string").join(".");
    setRevealedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const issues: ConfigIssue[] = snapshot?.issues ?? [];
  const searchActive = hasSearchCriteria(criteria);

  const toggleGroup = (key: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  return (
    <div className="config-section" data-testid="system-config">
      <div className="cfg-toolbar">
        <input
          className="cfg-search"
          placeholder={t("config.form.searchPlaceholder")}
          value={query}
          data-testid="cfg-search"
          onChange={(event) => setQuery(event.target.value)}
        />
        <label className="cfg-field--check">
          <input
            type="checkbox"
            checked={showAdvanced}
            data-testid="cfg-advanced"
            onChange={(event) => setShowAdvanced(event.target.checked)}
          />
          <span>{t("config.form.advanced")}</span>
        </label>
        <label className="cfg-field--check">
          <input
            type="checkbox"
            checked={showQuick}
            data-testid="cfg-quick-toggle"
            onChange={(event) => setShowQuick(event.target.checked)}
          />
          <span>{t("config.form.quickFields")}</span>
        </label>
        <Button size="sm" data-testid="cfg-analyze" onClick={() => setShowAnalyze((prev) => !prev)}>
          {t("config.form.analyze")}
          {unsupported.length > 0 ? ` (${unsupported.length})` : ""}
        </Button>
        <Button size="sm" data-testid="cfg-reload" onClick={load} disabled={loading}>
          {t("system.refresh")}
        </Button>
      </div>

      {/* The quick fields read an empty config while the file is broken (their ticks would be
          defaults, not what the user set), so they wait with the tree until the file is fixed.
          They are a browsing aid: while a search is on, the matches come first. */}
      {showQuick && !searchActive && !fileBroken ? (
        <div className="cfg-quick" data-testid="cfg-quick">
          {QUICK_FIELDS.map((entry) => {
            const raw = getValueAtPath(form.form, entry.path);
            const key = entry.path.join(".");
            if (entry.kind === "toggle") {
              const enabled = raw === true || (raw === undefined && entry.defaultOn);
              return (
                <label key={key} className="cfg-quick__item" data-testid={`cfg-quick-${key}`}>
                  <span className="cfg-quick__label" title={t(entry.descKey)}>
                    {t(entry.labelKey)}
                  </span>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(event) => patch(entry.path, event.target.checked)}
                  />
                </label>
              );
            }
            if (entry.kind === "select" && entry.options) {
              return (
                <label key={key} className="cfg-quick__item" data-testid={`cfg-quick-${key}`}>
                  <span className="cfg-quick__label" title={t(entry.descKey)}>
                    {t(entry.labelKey)}
                  </span>
                  <select
                    value={typeof raw === "string" ? raw : entry.options[0].value}
                    onChange={(event) => patch(entry.path, event.target.value)}
                  >
                    {entry.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {t(option.labelKey)}
                      </option>
                    ))}
                  </select>
                </label>
              );
            }
            return (
              <label key={key} className="cfg-quick__item" data-testid={`cfg-quick-${key}`}>
                <span className="cfg-quick__label" title={t(entry.descKey)}>
                  {t(entry.labelKey)}
                </span>
                <select
                  value={typeof raw === "string" ? raw : ""}
                  onChange={(event) =>
                    patch(entry.path, event.target.value === "" ? undefined : event.target.value)
                  }
                >
                  <option value="">—</option>
                  {models.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </label>
            );
          })}
        </div>
      ) : null}

      {showAnalyze && !fileBroken ? (
        <div className="cfg-analyze" data-testid="cfg-analyze-panel">
          <p className="cfg-analyze__title">
            {t("config.form.analyzeTitle")}
            {snapshot ? ` · v${snapshot.hash?.slice(0, 8) ?? "?"}` : ""}
          </p>
          {unsupported.length === 0 ? (
            <p className="cfg-help">{t("config.form.analyzeClean")}</p>
          ) : (
            <ul className="cfg-analyze__list">
              {unsupported.map((path) => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {issues.length > 0 ? (
        <div className="cfg-issues" data-testid="cfg-issues">
          {issues.map((issue, index) => (
            <p key={index}>
              <code>{issue.path}</code> {issue.message}
            </p>
          ))}
        </div>
      ) : null}

      {fileBroken ? (
        <div className="cfg-issues" data-testid="cfg-file-broken" role="alert">
          <p className="cfg-analyze__title">{t("config.form.fileBrokenTitle")}</p>
          <p className="cfg-help">{t("config.form.fileBrokenHint")}</p>
          <p className="cfg-help">
            {snapshot?.path
              ? t("config.form.fileBrokenPath", { path: snapshot.path })
              : t("config.form.fileBrokenNoPath")}
          </p>
        </div>
      ) : null}

      {error ? (
        <p className="cfg-error" data-testid="cfg-error">
          {error}
        </p>
      ) : null}

      {restartNote ? (
        <p className="cfg-help" data-testid="cfg-restart-note" role="status">
          {t("config.form.restartScheduled")}
        </p>
      ) : null}

      {loading && !snapshot ? <p className="cfg-loading">{t("system.loading")}</p> : null}

      {schema && !fileBroken ? (
        <div className="cfg-tree" data-testid="cfg-tree" ref={treeRef}>
          <SchemaNodeView
            schema={schema}
            value={form.form}
            path={[]}
            formValue={form.form}
            hints={hints}
            criteria={criteria}
            showAdvanced={showAdvanced}
            revealedPaths={revealedPaths}
            openGroups={openGroups}
            searchActive={searchActive}
            onToggleGroup={toggleGroup}
            onToggleReveal={toggleReveal}
            onPatch={patch}
            onRemove={remove}
          />
        </div>
      ) : null}

      <div className="cfg-actions">
        <span className="cfg-dirty" data-testid="cfg-dirty-strip">
          {form.dirty ? t("config.form.dirty") : t("config.form.clean")}
          {sensitiveCount > 0
            ? ` · ${t("config.form.sensitiveCount", { count: String(sensitiveCount) })}`
            : ""}
        </span>
        {updateConfirm ? (
          // One tap must not restart the gateway (the button here is easy to hit while
          // editing): two taps, the second confirms — same as the update section.
          <span className="ops-confirm" data-testid="cfg-update-confirm">
            {t("config.form.updateConfirm")}
            <Button
              size="sm"
              variant="danger"
              data-testid="cfg-update"
              onClick={runUpdate}
              disabled={updating}
            >
              {t("ops.confirmYes")}
            </Button>
            <Button size="sm" onClick={() => setUpdateConfirm(false)}>
              {t("ops.confirmNo")}
            </Button>
          </span>
        ) : (
          <Button
            size="sm"
            data-testid="cfg-update"
            onClick={() => setUpdateConfirm(true)}
            disabled={updating}
          >
            {updating ? t("config.form.updating") : t("config.form.checkUpdate")}
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          data-testid="cfg-save"
          onClick={save}
          disabled={saving || !form.dirty || fileBroken}
        >
          {t("config.form.save")}
        </Button>
        <Button
          size="sm"
          data-testid="cfg-apply"
          onClick={apply}
          disabled={applying || !form.dirty || fileBroken}
        >
          {t("config.form.apply")}
        </Button>
      </div>
    </div>
  );
}
