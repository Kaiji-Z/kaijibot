import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// A cost range: explicit `startDate` / `endDate` (YYYY-MM-DD), or the last `days` (a count, or
// the same as text from the CLI). Values that do not parse fall back to the default window, as
// they always did; the shape is what is checked here.

export const UsageStatusParamsSchema = Type.Object({}, { additionalProperties: false });

export const UsageCostParamsSchema = Type.Object(
  {
    startDate: Type.Optional(NonEmptyString),
    endDate: Type.Optional(NonEmptyString),
    days: Type.Optional(Type.Union([Type.Number(), NonEmptyString])),
    mode: Type.Optional(NonEmptyString),
    utcOffset: Type.Optional(NonEmptyString),
  },
  { additionalProperties: false },
);
