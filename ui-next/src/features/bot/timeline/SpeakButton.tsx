import { Square, Volume2 } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../../../i18n/index.ts";
import {
  isGatewayAudioSpeaking,
  speakViaGatewayOrBrowser,
  stopGatewayAudio,
} from "../composer/audio-playback.ts";

/** 朗读 (T2.5): gateway tts.convert audio first, browser speech as fallback; click again stops. */
export function SpeakButton({ text }: { text: string }) {
  const { t } = useI18n();
  const [speaking, setSpeaking] = useState(false);
  return (
    <button
      type="button"
      className={`bubble__speak touch-hit${speaking ? " is-speaking" : ""}`}
      aria-label={speaking ? t("timeline.stopSpeaking") : t("timeline.readAloud")}
      data-testid="speak-button"
      onClick={() => {
        if (isGatewayAudioSpeaking()) {
          stopGatewayAudio();
          setSpeaking(false);
          return;
        }
        setSpeaking(true);
        void speakViaGatewayOrBrowser(text, {
          onEnd: () => setSpeaking(false),
          onError: () => setSpeaking(false),
        });
      }}
    >
      {speaking ? (
        <Square aria-hidden="true" fill="currentColor" />
      ) : (
        <Volume2 aria-hidden="true" />
      )}
    </button>
  );
}
