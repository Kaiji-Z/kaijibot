import { useEffect, useMemo, useRef, useState } from "react";
import { appRouter, useRoute } from "../../../app/router.ts";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { Button } from "../../../components/Button.tsx";
import { isDangerousMethod, METHOD_NOTES } from "../../../gateway/method-notes.ts";
import { useI18n, type I18n } from "../../../i18n/index.ts";

// 系统 › 控制台 (§9.13, T5.7): every gateway method has a home here. The list comes from
// hello's features.methods (new gateway methods appear automatically), grouped by prefix with
// a search box and the per-method note; the call area edits JSON params (parse errors inline,
// 空参数 escape hatch), dangerous methods confirm first, results render as copyable JSON and
// errors show verbatim. The local history keeps the last 20 calls' method/params/time — never
// results, never persisted.

type CallRecord = { method: string; params: string; at: number };

const MAX_HISTORY = 20;
/** The rendered result is capped — a huge payload froze the tab, not just the DOM. */
const MAX_RESULT_CHARS = 20_000;

/** `secrets.resolve` answers with the RESOLVED secret values; the console must not paint them
 *  on screen (review finding). Every assignment's `value` is masked before render. */
function redactConsoleResult(method: string, res: unknown): unknown {
  if (method !== "secrets.resolve" || !res || typeof res !== "object") {
    return res;
  }
  const record = res as Record<string, unknown>;
  if (!Array.isArray(record.assignments)) {
    return res;
  }
  return {
    ...record,
    assignments: record.assignments.map((entry) => {
      if (!entry || typeof entry !== "object") {
        return entry;
      }
      const assignment = entry as Record<string, unknown>;
      return assignment.value === undefined ? assignment : { ...assignment, value: "＊＊＊＊＊＊" };
    }),
  };
}

function resultTextOf(method: string, res: unknown, t: I18n["t"]): string {
  const text = JSON.stringify(redactConsoleResult(method, res), null, 2);
  if (text.length <= MAX_RESULT_CHARS) {
    return text;
  }
  return `${text.slice(0, MAX_RESULT_CHARS)}\n${t("console.truncated", { n: String(text.length) })}`;
}

const MASK = "＊＊＊＊＊＊";
/** The names a key-bearing field goes by, as a JSON key… */
const SECRET_KEY_RE = /key|token|secret|password|authorization/i;
/** …and as an assignment inside a text (`apiKey: "…"`, `'token': '…'`, also the JSON5 a
 *  config.patch carries as its `raw`). */
const KEY_ASSIGNMENT_RE =
  /((?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*)(["'])[^"']*\2/gi;

function maskText(text: string): string {
  return text.replace(KEY_ASSIGNMENT_RE, `$1$2${MASK}$2`);
}

function maskValue(value: unknown): unknown {
  if (typeof value === "string") {
    return maskText(value);
  }
  if (Array.isArray(value)) {
    return value.map(maskValue);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        SECRET_KEY_RE.test(key) && typeof inner === "string" ? MASK : maskValue(inner),
      ]),
    );
  }
  return value;
}

/** The parameter text as the history line may show it: every key-bearing value masked, wherever
 *  it sits. The history used to keep the text verbatim, and calling `auth.storeApiKey` with a
 *  real key — or patching a config carrying one — put the key on screen (review 2026-12-23). */
export function maskParams(text: string): string {
  try {
    return JSON.stringify(maskValue(JSON.parse(text)));
  } catch {
    return maskText(text);
  }
}

function groupKey(method: string): string {
  const dot = method.indexOf(".");
  return dot > 0 ? method.slice(0, dot) : method;
}

export function ConsoleSection() {
  const { t, locale } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const methods = useMemo(() => [...connection.methods].toSorted(), [connection.methods]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [params, setParams] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<CallRecord[]>([]);
  /** The call whose answer may still land: picking another method moves it on. */
  const callTokenRef = useRef(0);

  // A section's details column opens the console with a method's name in the address
  // (`/system?section=console&method=<name>`). It is picked once — when the gateway's list has
  // it, or this build knows the name — and the parameter is dropped, so a refresh does not
  // pick it again.
  const route = useRoute();
  const preselect = route.route === "system" ? route.params.method : undefined;
  useEffect(() => {
    if (!preselect || (!methods.includes(preselect) && !(preselect in METHOD_NOTES))) {
      return;
    }
    setSelected(preselect);
    setResult(null);
    setError(null);
    setConfirming(false);
    setParams(METHOD_NOTES[preselect]?.exampleParams ?? "");
    appRouter.navigate("system", { section: route.params.section ?? "console" }, { replace: true });
  }, [preselect, methods, route.params.section]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return methods;
    }
    return methods.filter((name) => name.toLowerCase().includes(q));
  }, [methods, query]);

  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const name of filtered) {
      const key = groupKey(name);
      const list = map.get(key) ?? [];
      list.push(name);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [filtered]);

  const note = selected !== null ? METHOD_NOTES[selected] : undefined;
  const dangerous = selected !== null && isDangerousMethod(selected);

  const pick = (method: string) => {
    // Another method picked: whatever is still in flight for the old one is dropped when it
    // lands — it used to render under the new selection's title (review 2026-12-23).
    callTokenRef.current += 1;
    setSelected(method);
    setResult(null);
    setError(null);
    setConfirming(false);
    setParams(METHOD_NOTES[method]?.exampleParams ?? "");
  };

  const call = () => {
    if (!selected) {
      return;
    }
    setConfirming(false);
    let parsed: unknown = {};
    if (params.trim()) {
      try {
        parsed = JSON.parse(params);
      } catch (cause) {
        setError(t("console.badJson", { error: String(cause).slice(0, 120) }));
        return;
      }
    }
    const method = selected;
    const sent = params.trim();
    const token = ++callTokenRef.current;
    setBusy(true);
    setError(null);
    request(method, parsed)
      .then((res) => {
        if (callTokenRef.current !== token) {
          return;
        }
        setResult(resultTextOf(method, res, t));
        setHistory((prev) =>
          [{ method, params: maskParams(sent), at: Date.now() }, ...prev].slice(0, MAX_HISTORY),
        );
      })
      .catch((cause: unknown) => {
        if (callTokenRef.current !== token) {
          return;
        }
        setError(String(cause).replace(/^Error:\s*/, ""));
        setHistory((prev) =>
          [{ method, params: maskParams(sent), at: Date.now() }, ...prev].slice(0, MAX_HISTORY),
        );
      })
      // Unconditional: a call dropped because another method was picked still ends the wait.
      .finally(() => setBusy(false));
  };

  return (
    <div className="console-section" data-testid="system-console">
      <div className="console-layout" data-layout={connected ? "live" : "idle"}>
        <div className="console-list">
          <input
            className="console-search"
            placeholder={t("console.search")}
            value={query}
            data-testid="console-search"
            onChange={(event) => setQuery(event.target.value)}
          />
          <p className="console-count" data-testid="console-count">
            {t("console.count", { count: String(filtered.length) })}
          </p>
          <div className="console-groups">
            {groups.map(([group, names]) => (
              <div key={group} className="console-group">
                <p className="console-group__title">{group}</p>
                {names.map((name) => (
                  <button
                    key={name}
                    type="button"
                    className={`console-method${name === selected ? " console-method--on" : ""}${
                      isDangerousMethod(name) ? " console-method--danger" : ""
                    }`}
                    data-testid={`console-method-${name}`}
                    onClick={() => pick(name)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            ))}
            {groups.length === 0 ? <p className="console-empty">{t("console.noMatch")}</p> : null}
          </div>
        </div>

        <div className="console-call">
          {selected === null ? (
            <p className="console-empty">{t("console.pickOne")}</p>
          ) : (
            <>
              <p className="console-call__title">
                <span data-testid="console-selected">{selected}</span>
                {dangerous ? (
                  <span className="console-danger-tag">{t("console.dangerTag")}</span>
                ) : null}
              </p>
              {note ? (
                <p className="console-call__note" data-testid="console-note">
                  {locale === "zh-CN" ? note.zh : note.en}
                </p>
              ) : (
                <p className="console-call__note">{t("console.noNote")}</p>
              )}
              <a
                className="console-docs"
                href="https://gitee.com/kaiji1126/kaijibot/blob/main/docs/gateway/protocol.md"
                target="_blank"
                rel="noreferrer"
              >
                {t("console.docs")}
              </a>
              <textarea
                className="console-params"
                rows={5}
                value={params}
                placeholder={t("console.paramsPlaceholder")}
                data-testid="console-params"
                spellCheck={false}
                onChange={(event) => setParams(event.target.value)}
              />
              <div className="console-actions">
                <Button
                  size="sm"
                  data-testid="console-empty-params"
                  onClick={() => setParams("{}")}
                >
                  {t("console.emptyParams")}
                </Button>
                {confirming ? (
                  <span className="ops-confirm">
                    {t("console.confirmDanger", { method: selected })}
                    <Button
                      size="sm"
                      variant="danger"
                      data-testid="console-call-yes"
                      onClick={call}
                      disabled={busy}
                    >
                      {t("ops.confirmYes")}
                    </Button>
                    <Button size="sm" onClick={() => setConfirming(false)}>
                      {t("ops.confirmNo")}
                    </Button>
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant={dangerous ? "danger" : "primary"}
                    data-testid="console-call"
                    disabled={busy || !connected}
                    onClick={() => (dangerous ? setConfirming(true) : call())}
                  >
                    {busy ? t("system.loading") : t("console.call")}
                  </Button>
                )}
              </div>
              {error ? (
                <pre className="console-error" data-testid="console-error">
                  {error}
                </pre>
              ) : null}
              {result !== null ? (
                <pre className="console-result" data-testid="console-result">
                  {result}
                </pre>
              ) : null}
            </>
          )}
        </div>
      </div>

      {history.length > 0 ? (
        <div className="console-history" data-testid="console-history">
          <p className="console-group__title">{t("console.history")}</p>
          {history.map((record, index) => (
            <p key={index} className="console-history__row">
              {new Date(record.at).toLocaleTimeString()} · {record.method}
              {record.params ? ` · ${record.params.slice(0, 60)}` : ""}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
