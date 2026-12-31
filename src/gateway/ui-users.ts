import { OPERATOR_USER_ID } from "../cognitive/identity.js";
import { createAsyncLock, readJsonFile, writeJsonAtomic } from "../infra/json-files.js";

// The Control UI user registry (U1, .goal/SPEC-needs-you-activity.md §3). When the multi-user
// switch is on (the default — `gateway.controlUi.multiUser`), the Control UI asks who is using
// it and carries that user in the handshake (U2); every name here has its own cognitive profile
// and its own main conversation with each bot.
//
// The first entry is the legacy operator identity: its data is the files the operator always
// had (`operator`), nothing is moved. The rest are new users, each under the slug of the name
// the user chose; a name that slugs to an existing id (or a name already in the list) is
// refused. Deleting a user only removes the registry entry — the profile files stay where they
// are, so creating the same name again picks the data back up.
//
// The registry lives in `users.json` in the state directory and is written only on the first
// change: an install that has only the legacy identity has no file and behaves as before.

export type UiUser = {
  /** `operator` for the legacy identity; the slug of the name for everyone else. */
  id: string;
  name: string;
  /** Present on the legacy operator identity (the first entry), which cannot be removed. */
  legacy?: boolean;
};

export type UiUsersData = { version: 1; users: UiUser[] };

export type UiUsersErrorCode =
  | "INVALID_NAME"
  | "NAME_TAKEN"
  | "NOT_FOUND"
  | "LEGACY_REMOVAL"
  | "UNAVAILABLE";

export type UiUsersResult =
  | { ok: true; user?: UiUser; users: UiUser[] }
  | { ok: false; code: UiUsersErrorCode; message: string };

export type UiUsersStore = {
  list: () => Promise<UiUser[]>;
  create: (name: string) => Promise<UiUsersResult>;
  rename: (id: string, name: string) => Promise<UiUsersResult>;
  remove: (id: string) => Promise<UiUsersResult>;
};

/** The name the legacy identity starts with — the id, capitalized; renamable like any other. */
export const LEGACY_USER_NAME = "Operator";
export const MAX_USER_NAME_LENGTH = 40;

/** The multi-user switch: on unless `gateway.controlUi.multiUser` is explicitly false. */
export function isMultiUserEnabled(cfg: unknown): boolean {
  const controlUi = (
    cfg as { gateway?: { controlUi?: { multiUser?: unknown } } } | null | undefined
  )?.gateway?.controlUi;
  return controlUi?.multiUser !== false;
}

/**
 * The id of a new user: the lowercase slug of the name. Letters and digits of any script stay
 * (so 凯继 is its own id), spaces and punctuation fold to `-`, runs collapse; at most 32 code
 * points. An empty result means the name has nothing an id can keep.
 */
export function userIdForName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return Array.from(slug).slice(0, 32).join("");
}

// U5 (.goal/SPEC-needs-you-activity.md §3): ids that are session-key keywords. A user's main
// conversation key is `agent:<bot>:ui:<id>`, and the cognitive identity resolver reads the key's
// tail: `main` maps to the legacy operator, `topic`/`thread` are stripped as a thread scope, and
// `heartbeat` marks a heartbeat session. A user with such an id would get the wrong profile or
// the wrong delivery target, so the registry refuses the name at creation.
export const RESERVED_USER_IDS: ReadonlySet<string> = new Set([
  "main",
  "topic",
  "thread",
  "heartbeat",
]);

function legacyUser(): UiUser {
  return { id: OPERATOR_USER_ID, name: LEGACY_USER_NAME, legacy: true };
}

/** A name as the registry keeps it: trimmed, runs of whitespace folded to one space. */
function cleanName(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
}

function validName(name: string): boolean {
  return name.length > 0 && Array.from(name).length <= MAX_USER_NAME_LENGTH;
}

function isUiUser(value: unknown): value is UiUser {
  if (!value || typeof value !== "object") {
    return false;
  }
  const user = value as { id?: unknown; name?: unknown; legacy?: unknown };
  return (
    typeof user.id === "string" &&
    user.id.length > 0 &&
    typeof user.name === "string" &&
    user.name.length > 0 &&
    (user.legacy === undefined || typeof user.legacy === "boolean")
  );
}

/** What the file says, with the legacy entry always first (the registry is never legacy-less). */
function usersFromData(data: unknown): UiUser[] {
  const raw = (data as UiUsersData | null)?.users;
  const users = Array.isArray(raw) ? raw.filter(isUiUser).map((user) => ({ ...user })) : [];
  const legacyIndex = users.findIndex(
    (user) => user.id === OPERATOR_USER_ID || user.legacy === true,
  );
  if (legacyIndex < 0) {
    return [legacyUser(), ...users];
  }
  const legacy = users.splice(legacyIndex, 1)[0]!;
  return [{ id: OPERATOR_USER_ID, name: legacy.name, legacy: true }, ...users];
}

export function createUiUsersStore(deps: { filePath: string }): UiUsersStore {
  const withLock = createAsyncLock();
  let cached: UiUser[] | null = null;

  async function load(): Promise<UiUser[]> {
    if (cached === null) {
      cached = usersFromData(await readJsonFile<UiUsersData>(deps.filePath));
    }
    return cached;
  }

  async function save(users: UiUser[]): Promise<void> {
    await writeJsonAtomic(deps.filePath, { version: 1, users } satisfies UiUsersData, {
      ensureDirMode: 0o700,
    });
    cached = users;
  }

  function nameTaken(users: UiUser[], name: string, exceptId?: string): boolean {
    const key = name.toLowerCase();
    return users.some((user) => user.id !== exceptId && user.name.toLowerCase() === key);
  }

  return {
    async list() {
      return withLock(() => load()).then((users) => users.map((user) => ({ ...user })));
    },

    async create(rawName) {
      return withLock(async (): Promise<UiUsersResult> => {
        const name = cleanName(rawName);
        if (!validName(name)) {
          return {
            ok: false,
            code: "INVALID_NAME",
            message: `name must be 1 to ${MAX_USER_NAME_LENGTH} characters`,
          };
        }
        const id = userIdForName(name);
        if (!id) {
          return {
            ok: false,
            code: "INVALID_NAME",
            message: `name "${name}" has no letters or digits`,
          };
        }
        if (RESERVED_USER_IDS.has(id)) {
          return {
            ok: false,
            code: "INVALID_NAME",
            message: `the name "${name}" is reserved (its id "${id}" is a session keyword)`,
          };
        }
        const users = await load();
        if (nameTaken(users, name) || users.some((user) => user.id === id)) {
          return { ok: false, code: "NAME_TAKEN", message: `the name "${name}" is already taken` };
        }
        const user: UiUser = { id, name };
        const next = [...users, user];
        await save(next);
        return { ok: true, user: { ...user }, users: next.map((entry) => ({ ...entry })) };
      });
    },

    async rename(id, rawName) {
      return withLock(async (): Promise<UiUsersResult> => {
        const name = cleanName(rawName);
        if (!validName(name)) {
          return {
            ok: false,
            code: "INVALID_NAME",
            message: `name must be 1 to ${MAX_USER_NAME_LENGTH} characters`,
          };
        }
        if (!userIdForName(name)) {
          return {
            ok: false,
            code: "INVALID_NAME",
            message: `name "${name}" has no letters or digits`,
          };
        }
        const users = await load();
        const index = users.findIndex((user) => user.id === id);
        if (index < 0) {
          return { ok: false, code: "NOT_FOUND", message: `no user "${id}"` };
        }
        if (nameTaken(users, name, id)) {
          return { ok: false, code: "NAME_TAKEN", message: `the name "${name}" is already taken` };
        }
        const user: UiUser = { ...users[index]!, name };
        const next = users.map((entry, at) => (at === index ? user : entry));
        await save(next);
        return { ok: true, user: { ...user }, users: next.map((entry) => ({ ...entry })) };
      });
    },

    async remove(id) {
      return withLock(async (): Promise<UiUsersResult> => {
        const users = await load();
        const target = users.find((user) => user.id === id);
        if (!target) {
          return { ok: false, code: "NOT_FOUND", message: `no user "${id}"` };
        }
        if (target.legacy) {
          return {
            ok: false,
            code: "LEGACY_REMOVAL",
            message: "the legacy operator identity cannot be removed (rename it instead)",
          };
        }
        // The registry entry goes; the user's profile files stay where they are on purpose.
        const next = users.filter((user) => user.id !== id);
        await save(next);
        return { ok: true, users: next.map((entry) => ({ ...entry })) };
      });
    },
  };
}
