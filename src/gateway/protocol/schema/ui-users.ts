import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// The Control UI user registry (U1, .goal/SPEC-needs-you-activity.md §3): who can be picked at
// the Control UI entrance (U3) and whose cognitive profile the handshake names (U2). The first
// entry is the legacy operator identity (`legacy: true`), which cannot be removed.

export const UiUserSchema = Type.Object(
  {
    id: NonEmptyString,
    name: NonEmptyString,
    legacy: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export type UiUser = {
  id: string;
  name: string;
  legacy?: boolean;
};

export const UiUsersListParamsSchema = Type.Object({}, { additionalProperties: false });

export type UiUsersListParams = Record<string, never>;

export const UiUsersListResultSchema = Type.Object(
  { users: Type.Array(UiUserSchema) },
  { additionalProperties: false },
);

export type UiUsersListResult = { users: UiUser[] };

export const UiUsersCreateParamsSchema = Type.Object(
  { name: NonEmptyString },
  { additionalProperties: false },
);

export type UiUsersCreateParams = { name: string };

export const UiUsersRenameParamsSchema = Type.Object(
  { id: NonEmptyString, name: NonEmptyString },
  { additionalProperties: false },
);

export type UiUsersRenameParams = { id: string; name: string };

export const UiUsersRemoveParamsSchema = Type.Object(
  { id: NonEmptyString },
  { additionalProperties: false },
);

export type UiUsersRemoveParams = { id: string };

export const UiUserChangeResultSchema = Type.Object(
  { user: UiUserSchema, users: Type.Array(UiUserSchema) },
  { additionalProperties: false },
);

export type UiUserChangeResult = { user: UiUser; users: UiUser[] };

export const UiUsersRemoveResultSchema = Type.Object(
  { users: Type.Array(UiUserSchema) },
  { additionalProperties: false },
);

export type UiUsersRemoveResult = { users: UiUser[] };
