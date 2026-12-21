import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { createAsyncLock, readJsonFile, writeJsonAtomic } from "../infra/json-files.js";
import {
  formatHandoffBrief,
  formatRoomBrief,
  roomSessionLabel,
  type CoordinationLocale,
  type RoomBriefMember,
} from "./coordination-text.js";
import type {
  CoordinationData,
  CoordinationChangeKind,
  HandoffRecord,
  Room,
  RoomSendResult,
} from "./protocol/schema/coordination.js";

const QUEUED_HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_HANDOFF_RECORDS = 100;

// Coordination store (spec §8.3): a small persisted JSON file next to the other state-dir
// stores (pairing, session index), guarded by a per-instance async lock. Rooms give each
// member bot its own session (created through the sessions.create path); sends compose the
// §8.5 room brief per recipient. Handoff records arrive with the bots.handoff card (§8.4).

export const MAX_ROOMS = 50;
export const MAX_MEMBERS_PER_ROOM = 12;
export const MIN_MEMBERS_PER_ROOM = 2;

export type CoordinationErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_TOO_SMALL"
  | "ROOM_TOO_LARGE"
  | "ROOM_LIMIT"
  | "INVALID_NAME"
  | "INVALID_AGENTS"
  | "INVALID_MEMBERS";

const ERROR_CODES: ReadonlySet<CoordinationErrorCode> = new Set<CoordinationErrorCode>([
  "ROOM_NOT_FOUND",
  "ROOM_TOO_SMALL",
  "ROOM_TOO_LARGE",
  "ROOM_LIMIT",
  "INVALID_NAME",
  "INVALID_AGENTS",
  "INVALID_MEMBERS",
]);

export class CoordinationStoreError extends Error {
  readonly code: CoordinationErrorCode;

  constructor(code: CoordinationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "CoordinationStoreError";
    this.code = code;
  }
}

export function isCoordinationStoreError(error: unknown): error is CoordinationStoreError {
  return error instanceof CoordinationStoreError && ERROR_CODES.has(error.code);
}

export type CoordinationSessionDeps = {
  /** Creates the member's room session and returns its session key. */
  createRoomSession: (agentId: string, label: string) => Promise<string>;
  /** Best-effort delete of a room session (解散 with deleteSessions). */
  deleteSession?: (sessionKey: string) => Promise<void>;
  /** Sends one message into a session through the sessions.send path. `status: "failed"`
   *  means the sessions path refused the send and nothing was delivered. */
  sendMessage: (
    sessionKey: string,
    message: string,
  ) => Promise<{ runId?: string; status: string; error?: string }>;
};

export type CoordinationStoreDeps = CoordinationSessionDeps & {
  filePath: string;
  now?: () => number;
  /** The configured bots; room members must be in this list. */
  listAgentIds: () => string[];
  /** Display names for briefs; defaults to the raw id. */
  agentName?: (agentId: string) => string;
  logWarn?: (message: string) => void;
};

export type CoordinationStore = ReturnType<typeof createCoordinationStore>;

function emptyData(): CoordinationData {
  return { version: 1, orchestratorAgentId: null, rooms: [], handoffs: [] };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function asData(value: unknown, logWarn?: (message: string) => void): CoordinationData {
  if (
    value &&
    typeof value === "object" &&
    (value as { version?: unknown }).version === 1 &&
    Array.isArray((value as { rooms?: unknown }).rooms)
  ) {
    const raw = value as Partial<CoordinationData>;
    return {
      version: 1,
      orchestratorAgentId:
        typeof raw.orchestratorAgentId === "string" ? raw.orchestratorAgentId : null,
      rooms: raw.rooms as Room[],
      handoffs: Array.isArray(raw.handoffs) ? (raw.handoffs as HandoffRecord[]) : [],
    };
  }
  logWarn?.("coordination store file is unreadable; starting from an empty store");
  return emptyData();
}

function sanitizeRoomName(input: string): string {
  // The name sits on the first line of the room brief (【房间：…】): a line break inside it
  // would let it forge the rest of the header, so control characters collapse into spaces.
  // Matching control characters is the whole point here (oxlint otherwise flags them as a
  // likely typo — this is not one).
  // oxlint-disable-next-line no-control-regex
  const name = input.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (name.length < 1 || name.length > 60) {
    throw new CoordinationStoreError("INVALID_NAME", "room name must be 1-60 characters");
  }
  return name;
}

export function createCoordinationStore(deps: CoordinationStoreDeps) {
  const now = deps.now ?? Date.now;
  const withLock = createAsyncLock();
  const changeCbs = new Set<(kind: CoordinationChangeKind) => void>();
  const agentName = deps.agentName ?? ((agentId: string) => agentId);
  const logWarn = deps.logWarn;

  let cached: CoordinationData | null = null;

  const memberName = (agentId: string): RoomBriefMember => ({ agentId, name: agentName(agentId) });

  function assertKnownAgents(agentIds: string[]): void {
    const known = new Set(deps.listAgentIds());
    const unknown = agentIds.filter((agentId) => !known.has(agentId));
    if (unknown.length > 0) {
      throw new CoordinationStoreError(
        "INVALID_AGENTS",
        `unknown agent id(s): ${unknown.join(", ")}`,
      );
    }
  }

  async function load(): Promise<CoordinationData> {
    if (!cached) {
      const stored = await readJsonFile<unknown>(deps.filePath);
      // A file that does not exist yet is a fresh install, not a damaged store: start empty
      // without the "unreadable" warning (it used to be logged on every first pairing).
      cached =
        stored === null && !(await fileExists(deps.filePath))
          ? emptyData()
          : asData(stored, logWarn);
    }
    // The queued-24h sweep runs on every access, not just a cold cache (spec §8.4).
    const swept = sweepQueued(cached);
    if (swept) {
      await persist(swept);
      emit("handoff");
    }
    return cached;
  }

  async function persist(data: CoordinationData): Promise<void> {
    await writeJsonAtomic(deps.filePath, data, { ensureDirMode: 0o700 });
    cached = data;
  }

  function emit(kind: CoordinationChangeKind): void {
    for (const cb of changeCbs) {
      try {
        cb(kind);
      } catch {
        /* listener errors never break the store */
      }
    }
  }

  function roomById(data: CoordinationData, roomId: string): Room {
    const room = data.rooms.find((entry) => entry.id === roomId);
    if (!room) {
      throw new CoordinationStoreError("ROOM_NOT_FOUND", `unknown room: ${roomId}`);
    }
    return room;
  }

  /** Flips queued handoffs older than 24h to aborted (spec §8.4). Returns the swept copy, or
   *  null when nothing changed: the cache only moves once that copy is on disk, so a failed
   *  write never leaves the cache claiming a sweep the file does not have. */
  function sweepQueued(data: CoordinationData): CoordinationData | null {
    const deadline = now() - QUEUED_HANDOFF_TTL_MS;
    let changed = false;
    const handoffs = data.handoffs.map((record) => {
      if (record.status === "queued" && record.createdAtMs < deadline) {
        changed = true;
        return { ...record, status: "aborted" as const, endedAtMs: now() };
      }
      return record;
    });
    return changed ? { ...data, handoffs } : null;
  }

  return {
    get(): Promise<CoordinationData> {
      return withLock(() => load());
    },

    async setOrchestrator(agentId: string | null): Promise<CoordinationData> {
      return withLock(async () => {
        const data = await load();
        if (agentId !== null) {
          assertKnownAgents([agentId]);
        }
        const next: CoordinationData = { ...data, orchestratorAgentId: agentId };
        await persist(next);
        emit("orchestrator");
        return next;
      });
    },

    async createRoom(input: {
      name: string;
      memberAgentIds: string[];
      defaultAgentId?: string;
      locale?: CoordinationLocale;
    }): Promise<Room> {
      return withLock(async () => {
        const data = await load();
        if (data.rooms.length >= MAX_ROOMS) {
          throw new CoordinationStoreError("ROOM_LIMIT", `at most ${MAX_ROOMS} rooms`);
        }
        const name = sanitizeRoomName(input.name);
        const members = [...new Set(input.memberAgentIds)];
        if (
          members.length < MIN_MEMBERS_PER_ROOM ||
          members.length > MAX_MEMBERS_PER_ROOM ||
          members.some((agentId) => !agentId)
        ) {
          throw new CoordinationStoreError(
            "INVALID_MEMBERS",
            `a room needs ${MIN_MEMBERS_PER_ROOM}-${MAX_MEMBERS_PER_ROOM} distinct members`,
          );
        }
        assertKnownAgents(members);
        const defaultAgentId =
          input.defaultAgentId !== undefined ? input.defaultAgentId : members[0];
        if (!members.includes(defaultAgentId)) {
          throw new CoordinationStoreError(
            "INVALID_MEMBERS",
            "the default bot must be a room member",
          );
        }
        const locale = input.locale;
        const ts = now();
        const room: Room = {
          id: `room:${randomUUID()}`,
          name,
          memberAgentIds: members,
          defaultAgentId,
          sessionKeys: {},
          createdAtMs: ts,
          updatedAtMs: ts,
        };
        for (const agentId of members) {
          room.sessionKeys[agentId] = await deps.createRoomSession(
            agentId,
            roomSessionLabel(name, locale),
          );
        }
        const next: CoordinationData = { ...data, rooms: [...data.rooms, room] };
        await persist(next);
        emit("rooms");
        return room;
      });
    },

    async patchRoom(input: {
      roomId: string;
      name?: string;
      defaultAgentId?: string;
      addAgentIds?: string[];
      removeAgentIds?: string[];
      locale?: CoordinationLocale;
    }): Promise<Room> {
      return withLock(async () => {
        const data = await load();
        const room = roomById(data, input.roomId);
        const nextMembers = [...room.memberAgentIds];
        const nextSessionKeys = { ...room.sessionKeys };
        const adds = [...new Set(input.addAgentIds ?? [])];
        const removes = [...new Set(input.removeAgentIds ?? [])];

        const unknownRemoves = removes.filter((agentId) => !nextMembers.includes(agentId));
        if (unknownRemoves.length > 0) {
          throw new CoordinationStoreError(
            "INVALID_MEMBERS",
            `not a member: ${unknownRemoves.join(", ")}`,
          );
        }
        const duplicateRemoves = removes.filter((agentId) => adds.includes(agentId));
        if (duplicateRemoves.length > 0) {
          throw new CoordinationStoreError(
            "INVALID_MEMBERS",
            `cannot add and remove the same bot: ${duplicateRemoves.join(", ")}`,
          );
        }
        for (const agentId of adds) {
          if (nextMembers.includes(agentId)) {
            throw new CoordinationStoreError("INVALID_MEMBERS", `already a member: ${agentId}`);
          }
        }
        const merged = [...nextMembers, ...adds];
        assertKnownAgents(merged);
        const kept = merged.filter((agentId) => !removes.includes(agentId));
        if (kept.length < MIN_MEMBERS_PER_ROOM) {
          throw new CoordinationStoreError(
            "ROOM_TOO_SMALL",
            `a room keeps at least ${MIN_MEMBERS_PER_ROOM} members`,
          );
        }
        if (kept.length > MAX_MEMBERS_PER_ROOM) {
          throw new CoordinationStoreError(
            "ROOM_TOO_LARGE",
            `a room keeps at most ${MAX_MEMBERS_PER_ROOM} members`,
          );
        }
        // Both the default bot and the name are validated before any room session is created:
        // a rejected patch must not leave sessions behind for members who never joined.
        let defaultAgentId = input.defaultAgentId ?? room.defaultAgentId;
        if (!kept.includes(defaultAgentId)) {
          if (input.defaultAgentId !== undefined) {
            throw new CoordinationStoreError(
              "INVALID_MEMBERS",
              "the default bot must be a room member",
            );
          }
          defaultAgentId = kept[0];
        }
        const name = input.name !== undefined ? sanitizeRoomName(input.name) : room.name;
        for (const agentId of adds) {
          if (removes.includes(agentId)) {
            continue;
          }
          nextSessionKeys[agentId] = await deps.createRoomSession(
            agentId,
            roomSessionLabel(name, input.locale),
          );
        }
        for (const agentId of removes) {
          delete nextSessionKeys[agentId];
        }

        const nextRoom: Room = {
          ...room,
          name,
          memberAgentIds: kept,
          defaultAgentId,
          sessionKeys: nextSessionKeys,
          updatedAtMs: now(),
        };
        const next: CoordinationData = {
          ...data,
          rooms: data.rooms.map((entry) => (entry.id === room.id ? nextRoom : entry)),
        };
        await persist(next);
        emit("rooms");
        return nextRoom;
      });
    },

    async deleteRoom(roomId: string, deleteSessions: boolean): Promise<void> {
      return withLock(async () => {
        const data = await load();
        const room = roomById(data, roomId);
        if (deleteSessions && deps.deleteSession) {
          for (const sessionKey of Object.values(room.sessionKeys)) {
            try {
              await deps.deleteSession(sessionKey);
            } catch {
              /* best effort: the record still goes away */
            }
          }
        }
        const next: CoordinationData = {
          ...data,
          rooms: data.rooms.filter((entry) => entry.id !== roomId),
        };
        await persist(next);
        emit("rooms");
      });
    },

    async sendToRoom(
      roomId: string,
      message: string,
      toAgentIds?: string[],
    ): Promise<RoomSendResult[]> {
      return withLock(async () => {
        const data = await load();
        const room = roomById(data, roomId);
        const requested = [...new Set(toAgentIds ?? [])];
        assertKnownAgents(requested);
        const outside = requested.filter((agentId) => !room.memberAgentIds.includes(agentId));
        if (outside.length > 0) {
          throw new CoordinationStoreError(
            "INVALID_MEMBERS",
            `not a member: ${outside.join(", ")}`,
          );
        }
        const targets = requested.length > 0 ? requested : [room.defaultAgentId];
        const results: RoomSendResult[] = [];
        for (const agentId of targets) {
          const sessionKey = room.sessionKeys[agentId];
          if (!sessionKey) {
            results.push({ agentId, sessionKey: "", status: "no_session" });
            continue;
          }
          const others = room.memberAgentIds
            .filter((memberId) => memberId !== agentId)
            .map((memberId) => ({
              name: agentName(memberId),
              sessionKey: room.sessionKeys[memberId] ?? "",
            }))
            .filter((entry) => entry.sessionKey);
          const brief = formatRoomBrief({
            roomName: room.name,
            members: room.memberAgentIds.map(memberName),
            targets: targets.map(memberName),
            others,
            message,
            locale: "zh-CN",
          });
          try {
            const sent = await deps.sendMessage(sessionKey, brief);
            results.push({
              agentId,
              sessionKey,
              ...(sent.runId ? { runId: sent.runId } : {}),
              status: sent.status,
            });
          } catch (error) {
            results.push({
              agentId,
              sessionKey,
              status: `failed: ${String(error).slice(0, 160)}`,
            });
          }
        }
        return results;
      });
    },

    /** Hands a conversation to another bot (spec §8.4): sends the §8.5 brief to
     * `agent:<toAgentId>:main`; a runId means the run started (running), a refusal is a
     *  terminal failure, otherwise queued. */
    async handoff(input: {
      fromAgentId?: string;
      toAgentId: string;
      message: string;
      quote?: string;
      locale?: CoordinationLocale;
      /** 交给总管：prepend the coordinator dispatch line. */
      coordinator?: boolean;
    }): Promise<HandoffRecord> {
      return withLock(async () => {
        const data = await load();
        const known = [input.toAgentId, ...(input.fromAgentId ? [input.fromAgentId] : [])];
        assertKnownAgents(known);
        if (input.fromAgentId && input.fromAgentId === input.toAgentId) {
          throw new CoordinationStoreError("INVALID_AGENTS", "cannot hand off to the same bot");
        }
        if (!input.message.trim()) {
          throw new CoordinationStoreError("INVALID_NAME", "handoff message must not be empty");
        }
        const brief = formatHandoffBrief({
          fromName: agentName(input.fromAgentId ?? "gateway"),
          ...(input.quote !== undefined ? { quote: input.quote } : {}),
          message: input.message,
          ...(input.coordinator ? { coordinator: true } : {}),
          locale: input.locale,
        });
        const targetKey = `agent:${input.toAgentId}:main`;
        const sent = await deps.sendMessage(targetKey, brief);
        const ts = now();
        const record: HandoffRecord = {
          id: `handoff:${randomUUID()}`,
          ...(input.fromAgentId ? { fromAgentId: input.fromAgentId } : {}),
          toAgentId: input.toAgentId,
          message: input.message,
          ...(input.quote !== undefined ? { quote: input.quote } : {}),
          ...(input.locale !== undefined ? { locale: input.locale } : {}),
          sessionKey: targetKey,
          createdAtMs: ts,
          // A send the sessions path refused delivered nothing: that is a terminal failure,
          // not a queue entry — a queued record would attach the next unrelated run instead.
          ...(sent.status === "failed"
            ? { status: "failed" as const, endedAtMs: ts }
            : sent.runId
              ? { status: "running" as const, runId: sent.runId, startedAtMs: ts }
              : { status: "queued" as const }),
        };
        if (sent.status === "failed") {
          logWarn?.(
            `bots.handoff to ${input.toAgentId} was not delivered: ${sent.error ?? "sessions.send refused the send"}`,
          );
        }
        const next: CoordinationData = {
          ...data,
          handoffs: [record, ...data.handoffs].slice(0, MAX_HANDOFF_RECORDS),
        };
        await persist(next);
        emit("handoff");
        return record;
      });
    },

    /** Run started (spec §8.4): attaches a queued handoff waiting on this session. */
    async noteRunStarted(runId: string, sessionKey: string): Promise<HandoffRecord | null> {
      return withLock(async () => {
        // load() already ran the queued-24h sweep on this access.
        const data = await load();
        // Records are newest first, so the one that has waited the longest sits last.
        const record = data.handoffs.findLast(
          (entry) => entry.status === "queued" && entry.sessionKey === sessionKey,
        );
        if (!record) {
          return null;
        }
        const updated: HandoffRecord = {
          ...record,
          status: "running",
          runId,
          startedAtMs: now(),
        };
        const next: CoordinationData = {
          ...data,
          handoffs: data.handoffs.map((entry) => (entry.id === record.id ? updated : entry)),
        };
        await persist(next);
        emit("handoff");
        return updated;
      });
    },

    /** Run ended (spec §8.4): settles the handoff; the caller surfaces handoff.done. */
    async noteRunEnded(
      runId: string,
      outcome: "done" | "failed" | "aborted",
      endedAt: number,
    ): Promise<HandoffRecord | null> {
      return withLock(async () => {
        const data = await load();
        const record = data.handoffs.find((entry) => entry.runId === runId);
        if (
          !record ||
          record.status === "done" ||
          record.status === "failed" ||
          record.status === "aborted"
        ) {
          return null;
        }
        const updated: HandoffRecord = { ...record, status: outcome, endedAtMs: endedAt };
        const next: CoordinationData = {
          ...data,
          handoffs: data.handoffs.map((entry) => (entry.id === record.id ? updated : entry)),
        };
        await persist(next);
        emit("handoff");
        return updated;
      });
    },

    onChange(cb: (kind: CoordinationChangeKind) => void): () => void {
      changeCbs.add(cb);
      return () => changeCbs.delete(cb);
    },

    dispose(): void {
      changeCbs.clear();
      cached = null;
    },
  };
}
