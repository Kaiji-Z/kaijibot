import { useState, type Dispatch, type SetStateAction } from "react";
import { useI18n } from "../../../i18n/index.ts";
import {
  attachmentProblem,
  megabytes,
  readAttachmentFile,
  type Attachment,
} from "./attachments.ts";

// The paperclip's file picking (chat-parity C7, 2026-12-28): what the gateway will take goes
// into the strip (up to four images, each within 5 MB as decoded); the rest is said in words,
// with the file's name, before the file is read. Lifted out of Composer.tsx (2026-12-28).

export function useAttachmentPicker(params: {
  setNotice: (message: string | null) => void;
  setError: (message: string | null) => void;
}): {
  attachments: Attachment[];
  setAttachments: Dispatch<SetStateAction<Attachment[]>>;
  pickFiles: (files: FileList | null) => Promise<void>;
} {
  const { t } = useI18n();
  const { setNotice, setError } = params;
  const [attachments, setAttachments] = useState<Attachment[]>([]);

  const pickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) {
      return;
    }
    // What the gateway will not take is said here, with the file's name, before the file is
    // read: an image over 5 MB, or anything that is not an image — the gateway drops that
    // without a word. The good ones of the pick still go in. One line says it: a send's
    // failure makes way for it.
    setNotice(null);
    setError(null);
    const taken: File[] = [];
    for (const file of files) {
      if (taken.length >= 4) {
        break;
      }
      const problem = attachmentProblem(file);
      if (problem === null) {
        taken.push(file);
        continue;
      }
      setNotice(
        problem === "too-large"
          ? t("composer.attachmentTooLarge", {
              name: file.name,
              size: megabytes(file.size),
            })
          : t("composer.attachmentNotImage", { name: file.name }),
      );
    }
    if (taken.length === 0) {
      return;
    }
    try {
      const next = await Promise.all(taken.map(readAttachmentFile));
      setAttachments((current) => [...current, ...next].slice(0, 4));
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    }
  };

  return { attachments, setAttachments, pickFiles };
}
