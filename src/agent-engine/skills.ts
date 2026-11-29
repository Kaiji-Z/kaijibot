/**
 * A skill as the agent's prompt lists it.
 *
 * The shape is pi-coding-agent's (`dist/core/skills.d.ts` and
 * `dist/core/source-info.d.ts`, MIT License, Copyright Mario Zechner,
 * https://github.com/earendil-works/pi); KaijiBot's own skill loader
 * (`src/agents/skills/local-loader.ts`) fills it in, and `source` is the one
 * member this repo adds to pi's type.
 */

/** Where a skill file lives relative to the project. */
export type SourceScope = "user" | "project" | "temporary";

/** How the skill's directory was produced. */
export type SourceOrigin = "package" | "top-level";

/** Where a skill was loaded from. */
export interface SourceInfo {
  path: string;
  source: string;
  scope: SourceScope;
  origin: SourceOrigin;
  baseDir?: string;
}

/** A skill available to the agent. */
export interface Skill {
  name: string;
  description: string;
  /** Absolute path of the skill's `SKILL.md`. */
  filePath: string;
  baseDir: string;
  sourceInfo: SourceInfo;
  disableModelInvocation: boolean;
  /**
   * Where the skill came from, as the loader was told (`resolveSkillSource`
   * reads it, then `sourceInfo.source`).
   */
  source: string;
}
