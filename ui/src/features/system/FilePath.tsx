import { useI18n } from "../../i18n/index.ts";

// A file's path the way a person reads it (2027-01-01, the 系统 page review): what the file is
// and its name, with the whole path one tap away. 「/prefs/tts.json」 used to stand as a card's
// one line under 更新, 安全 and 语音.

const fileNameOf = (path: string): string => path.split(/[\\/]/).pop() || path;

export function FilePath({ path, labelKey }: { path: string; labelKey: string }) {
  const { t } = useI18n();
  return (
    <details className="path-fold" data-testid="file-path">
      <summary className="path-fold__summary" data-testid="file-path-summary">
        {t(labelKey, { name: fileNameOf(path) })}
      </summary>
      <code className="path-fold__path">{path}</code>
    </details>
  );
}
