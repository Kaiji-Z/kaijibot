/** Agent ids are gateway agent ids (`agents.list[].id`). */
export type AgentId = string;

/** A full session key: `agent:<id>:main`, `agent:<id>:subagent:<uuid>`, rooms, channels. */
export type SessionKey = string;

/** A run id: one lifecycle start…end. */
export type RunId = string;
