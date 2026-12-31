import { useEffect, useState } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { useI18n } from "../../../i18n/index.ts";
import {
  fetchSkillsStatus,
  installSkill,
  searchSkills,
  updateSkill,
  type ClawHubSkillResult,
  type SkillEntry,
} from "../../../rpc/system-data.ts";

// 系统 › 技能 (T5.2, the old skills tab): installed skills grouped by source (eligibility
// pill, status chips, missing deps and reasons, Update for kaijibot-managed skills) plus the
// ClawHub search panel with Install. The old Details button only stashed state without
// rendering it — the summary line takes its place (evidence R24 #22). Since 2027-01-01 (the
// 系统 page review) the skills that can run come first in a group, and a paragraph-long
// description is clamped to three lines until asked for.

/** Past this many characters a description is clamped (about three lines on a phone). */
const LONG_DESCRIPTION = 160;

function groupOf(skill: SkillEntry): string {
  if (skill.source === "kaijibot-managed") {
    return "managed";
  }
  if (skill.source === "clawhub") {
    return "clawhub";
  }
  if (skill.bundled || skill.source === "bundled") {
    return "bundled";
  }
  return "workspace";
}

export function SkillsSection() {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const connected = connection.status === "connected";
  const request = connection.request;
  const [installed, setInstalled] = useState<SkillEntry[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ClawHubSkillResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const loadInstalled = () => {
    setLoading(true);
    setError(null);
    fetchSkillsStatus(request)
      .then(setInstalled)
      .catch((cause: unknown) => setError(String(cause).slice(0, 200)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!connected) {
      return;
    }
    loadInstalled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, request]);

  const search = async () => {
    if (!query.trim()) {
      return;
    }
    setSearched(true);
    setResults([]);
    try {
      setResults(await searchSkills(request, query.trim()));
    } catch (cause) {
      // A failed search must not masquerade as "no results" (review finding).
      setError(String(cause).slice(0, 200));
      setResults([]);
    }
  };

  const act = async (slug: string, action: "install" | "update") => {
    setActing(slug);
    setError(null);
    try {
      if (action === "install") {
        await installSkill(request, slug);
      } else {
        await updateSkill(request, slug);
      }
      loadInstalled();
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setActing(null);
    }
  };

  const groups = new Map<string, SkillEntry[]>();
  for (const skill of installed) {
    const key = groupOf(skill);
    const bucket = groups.get(key) ?? [];
    bucket.push(skill);
    groups.set(key, bucket);
  }
  // Within a group, the skills that can run first; a stopped one no longer heads the list.
  for (const bucket of groups.values()) {
    bucket.sort((a, b) => Number(b.eligible) - Number(a.eligible));
  }
  const groupOrder = ["managed", "clawhub", "workspace", "bundled"];
  const groupLabels: Record<string, string> = {
    managed: t("skills.groupManaged"),
    clawhub: t("skills.groupClawhub"),
    workspace: t("skills.groupWorkspace"),
    bundled: t("skills.groupBundled"),
  };

  return (
    <div className="skills-section" data-testid="system-skills">
      <div className="skills-section__toolbar">
        <div className="skills-section__search">
          <input
            value={query}
            placeholder={t("skills.searchPlaceholder")}
            data-testid="skills-search-input"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void search();
              }
            }}
          />
          <button
            type="button"
            className="btn"
            data-testid="skills-search"
            onClick={() => void search()}
          >
            {t("skills.search")}
          </button>
        </div>
        <button
          type="button"
          className="btn"
          data-testid="skills-refresh"
          disabled={!connected || loading}
          onClick={loadInstalled}
        >
          {t("action.refresh")}
        </button>
      </div>
      {error ? (
        <p className="composer__error" role="alert">
          {error}
        </p>
      ) : null}
      {loading && installed.length === 0 ? (
        <p className="system-empty">{t("action.loading")}</p>
      ) : null}
      {!loading && installed.length === 0 ? (
        <p className="system-empty">{t("skills.empty")}</p>
      ) : null}

      {groupOrder
        .filter((key) => groups.has(key))
        .map((key) => (
          <div key={key} className="skills-group" data-testid={`skills-group-${key}`}>
            <span className="usage-block__title">
              {groupLabels[key]} ({groups.get(key)!.length})
            </span>
            <div className="skills-group__list">
              {groups.get(key)!.map((skill) => (
                <div
                  key={skill.name}
                  className="skills-row"
                  data-testid={`skills-row-${skill.name}`}
                >
                  <span className="skills-row__head">
                    <span className="skills-row__name">
                      {skill.emoji ? `${skill.emoji} ` : ""}
                      {skill.name}
                    </span>
                    <span className={`tasks-pill ${skill.eligible ? "is-done" : "is-blocked"}`}>
                      {t(
                        skill.eligible
                          ? "skills.enabled"
                          : skill.blockedByAllowlist
                            ? "skills.blocked"
                            : "skills.disabled",
                      )}
                    </span>
                  </span>
                  {skill.description ? (
                    <span
                      className={
                        skill.description.length > LONG_DESCRIPTION && !expanded.has(skill.name)
                          ? "skills-row__desc skills-row__desc--clamp"
                          : "skills-row__desc"
                      }
                      data-testid={`skills-desc-${skill.name}`}
                    >
                      {skill.description}
                    </span>
                  ) : null}
                  {skill.description && skill.description.length > LONG_DESCRIPTION ? (
                    <button
                      type="button"
                      className="skills-desc-toggle"
                      data-testid={`skills-desc-toggle-${skill.name}`}
                      aria-expanded={expanded.has(skill.name)}
                      onClick={() =>
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(skill.name)) {
                            next.delete(skill.name);
                          } else {
                            next.add(skill.name);
                          }
                          return next;
                        })
                      }
                    >
                      {t(expanded.has(skill.name) ? "skills.less" : "skills.more")}
                    </button>
                  ) : null}
                  {skill.missing.length ? (
                    <span className="skills-row__warn">
                      {t("skills.missing", { list: skill.missing.join(t("skills.listSep")) })}
                    </span>
                  ) : null}
                  {skill.source === "kaijibot-managed" ? (
                    <button
                      type="button"
                      className="btn"
                      data-testid={`skills-update-${skill.name}`}
                      disabled={acting === skill.name}
                      onClick={() => void act(skill.name, "update")}
                    >
                      {acting === skill.name ? t("skills.updating") : t("skills.update")}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ))}

      <div className="skills-section__results" data-testid="skills-results">
        <span className="usage-block__title">{t("skills.clawhubSearch")}</span>
        {searched && results.length === 0 ? (
          <p className="system-empty">{t("skills.noResults")}</p>
        ) : null}
        {results.map((result) => (
          <div
            key={result.slug}
            className="skills-row"
            data-testid={`skills-result-${result.slug}`}
          >
            <span className="skills-row__head">
              <span className="skills-row__name">{result.displayName ?? result.slug}</span>
              {result.version ? <span className="tasks-pill">{result.version}</span> : null}
            </span>
            {result.summary ? <span className="skills-row__desc">{result.summary}</span> : null}
            {typeof result.score === "number" ? (
              <span className="skills-row__reasons">
                {t("skills.score", { score: result.score.toFixed(2) })}
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn--primary"
              data-testid={`skills-install-${result.slug}`}
              disabled={acting === result.slug}
              onClick={() => void act(result.slug, "install")}
            >
              {acting === result.slug ? t("skills.installing") : t("skills.install")}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
