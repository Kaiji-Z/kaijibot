import { useRef, useState } from "react";
import type { GatewayRequest } from "../../../rpc/agents.ts";
import type { ComposerDraft } from "../../../state/draftStore.ts";
import { blobToBase64Content } from "./attachments.ts";
import { VoiceRecorder } from "./recorder.ts";

// The mic key's voice input: record, send the clip to `stt.transcribe`, append the heard words
// to the conversation's draft. Lifted out of Composer.tsx (2026-12-28). The recording belongs
// to the conversation it was started in — its words go back to that one's box even if the page
// moved on while it was speaking.

export function useVoiceInput(params: {
  request: GatewayRequest;
  sessionKey: string;
  /** The words already in the box for a conversation (the draft is read when the clip is back). */
  getText: (key: string) => string;
  setDraft: (key: string, partial: Partial<ComposerDraft>) => void;
  onError: (message: string) => void;
}): { recording: boolean; toggleMic: () => void } {
  const { request, sessionKey, getText, setDraft, onError } = params;
  const [recording, setRecording] = useState(false);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  /** The conversation a recording in progress belongs to; its words go back to that one's box. */
  const recorderKeyRef = useRef<string | null>(null);

  const transcribe = async (blob: Blob, key: string) => {
    try {
      const { audioBase64, mimeType } = await blobToBase64Content(blob);
      const response = await request<{ text?: string }>("stt.transcribe", {
        audioBase64,
        ...(mimeType ? { mimeType } : {}),
      });
      const heard = (response.text ?? "").trim();
      if (heard) {
        const current = getText(key);
        setDraft(key, { text: current ? `${current} ${heard}` : heard });
      }
    } catch (cause) {
      onError(String(cause).slice(0, 200));
    }
  };

  const toggleMic = () => {
    if (recording) {
      const recorder = recorderRef.current;
      const recordedFor = recorderKeyRef.current ?? sessionKey;
      recorderRef.current = null;
      recorderKeyRef.current = null;
      setRecording(false);
      if (recorder) {
        void recorder.stop().then((blob) => {
          if (blob) {
            void transcribe(blob, recordedFor);
          }
        });
      }
      return;
    }
    const recorder = new VoiceRecorder({
      onStart: () => setRecording(true),
      onStop: () => setRecording(false),
      onError: (message) => {
        setRecording(false);
        recorderRef.current = null;
        recorderKeyRef.current = null;
        onError(message);
      },
    });
    recorderRef.current = recorder;
    recorderKeyRef.current = sessionKey;
    void recorder.start().then((started) => {
      if (!started) {
        recorderRef.current = null;
        setRecording(false);
      } else {
        setRecording(true);
      }
    });
  };

  return { recording, toggleMic };
}
