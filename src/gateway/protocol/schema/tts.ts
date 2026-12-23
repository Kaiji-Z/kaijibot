import { Type } from "typebox";
import { NonEmptyString } from "./primitives.js";

// Text to speech. `tts.enable` / `tts.disable` turn the preference on or off; a provider named
// alongside is accepted (the CLI's generic capability call sends one) and ignored.

const strict = { additionalProperties: false } as const;

export const TtsStatusParamsSchema = Type.Object({}, strict);

export const TtsProvidersParamsSchema = Type.Object({}, strict);

export const TtsEnableParamsSchema = Type.Object(
  { provider: Type.Optional(NonEmptyString) },
  strict,
);

export const TtsDisableParamsSchema = Type.Object(
  { provider: Type.Optional(NonEmptyString) },
  strict,
);

export const TtsConvertParamsSchema = Type.Object(
  {
    text: NonEmptyString,
    channel: Type.Optional(NonEmptyString),
    provider: Type.Optional(NonEmptyString),
    modelId: Type.Optional(NonEmptyString),
    voiceId: Type.Optional(NonEmptyString),
    /** Asks for the audio inline (`audioBase64`), not only the file it was written to. */
    includeAudio: Type.Optional(Type.Boolean()),
  },
  strict,
);

export const TtsSetProviderParamsSchema = Type.Object({ provider: NonEmptyString }, strict);
