// U3 (.goal/SPEC-needs-you-activity.md §3): who is using this Control UI. The gateway resolves
// the connection to a user from the registry (U2); the legacy operator keeps the conversation
// key of before — `agent:<bot>:main` — and a named user's own conversation is
// `agent:<bot>:ui:<id>`, whose tail `resolveCognitiveUserId` reads as that user's id.

export type UiUser = {
  id: string;
  name: string;
  legacy?: boolean;
};

/** The legacy operator identity (U1): the first entry of the registry. */
export const OPERATOR_USER_ID = "operator";

/** The id the entrance remembers — the last user picked in this browser. */
export const UI_USER_STORAGE_KEY = "kaijibot.uiUser";

/** The id a named user speaks under; null for the legacy operator (or no user at all). */
export function namedUserIdOf(user: UiUser | null | undefined): string | null {
  if (!user || user.legacy === true || user.id === OPERATOR_USER_ID) {
    return null;
  }
  return user.id;
}

/** The main conversation of `botId` for the current user: `agent:<bot>:ui:<id>` for a named
 *  user, `agent:<bot>:main` for the legacy operator and when multi-user is off. */
export function mainSessionKeyFor(botId: string, user: UiUser | null | undefined): string {
  const named = namedUserIdOf(user);
  return named ? `agent:${botId}:ui:${named}` : `agent:${botId}:main`;
}

/** The last user picked in this browser, or null. Storage can be unavailable (private mode). */
export function readStoredUiUser(): string | null {
  try {
    const value = window.localStorage.getItem(UI_USER_STORAGE_KEY);
    return value && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export function saveStoredUiUser(id: string): void {
  try {
    window.localStorage.setItem(UI_USER_STORAGE_KEY, id);
  } catch {
    // Storage can be unavailable (private mode); the pick still holds for this visit.
  }
}

/** Forgets the remembered user; true when there was one to forget. */
export function clearStoredUiUser(): boolean {
  try {
    const had = window.localStorage.getItem(UI_USER_STORAGE_KEY) !== null;
    window.localStorage.removeItem(UI_USER_STORAGE_KEY);
    return had;
  } catch {
    return false;
  }
}

/** The one-letter mark of a user: the first code point of the name, upper-cased for Latin. */
export function userInitialOf(name: string): string {
  const first = Array.from(name.trim())[0] ?? "?";
  return first.toUpperCase();
}
