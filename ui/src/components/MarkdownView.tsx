import { memo, useMemo, useState } from "react";
import {
  markdownFeatures,
  renderMarkdownBlockHtml,
  splitMarkdownBlocks,
  splitReply,
  toSanitizedMarkdownHtml,
  toSanitizedPlainTextHtml,
  type MarkdownBlock,
} from "../gateway/markdown.ts";
import { useI18n } from "../i18n/index.ts";

// What a bot says, on the page (2026-12-27). A reply is typeset a block at a time: while it
// streams only the block being written is set again, and the blocks before it keep their nodes —
// a fold the reader opened stays open, a word they selected stays selected. Before, every frame
// of the stream wrote the whole bubble again. One block is one element (`.md-block`); the prose
// rules in design.css read through it.

const Block = memo(function Block({ block, live }: { block: MarkdownBlock; live: boolean }) {
  const html = useMemo(() => renderMarkdownBlockHtml(block, { live }), [block, live]);
  return <div className="md-block" dangerouslySetInnerHTML={{ __html: html }} />;
});

/** The part of a long reply the reader asked to have typeset after all. */
const Rest = memo(function Rest({ text }: { text: string }) {
  const { blocks } = useMemo(() => splitMarkdownBlocks(text), [text]);
  return (
    <>
      {blocks.map((block, index) => (
        <Block key={`rest-${index}`} block={block} live={false} />
      ))}
    </>
  );
});

export function MarkdownView({
  text,
  /** The reply is still streaming into this view: its last block may be unfinished. */
  live = false,
  className = "bubble__markdown",
}: {
  text: string;
  live?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const plan = useMemo(() => splitReply(text), [text]);
  const [restWanted, setRestWanted] = useState(false);

  if (!markdownFeatures.blocks) {
    // The switch off: the whole text at once, as before 2026-12-27.
    return (
      <div
        className={className}
        dangerouslySetInnerHTML={{ __html: toSanitizedMarkdownHtml(text) }}
      />
    );
  }

  const last = plan.blocks.length - 1;
  const tailLive = live && plan.rest === null && plan.tailOpen;
  const rest = plan.rest !== null && restWanted ? plan.rest : null;
  return (
    <div className={className}>
      {plan.blocks.map((block, index) => (
        <Block key={index} block={block} live={tailLive && index === last} />
      ))}
      {plan.rest !== null && !restWanted ? (
        <>
          <div
            className="markdown-plain-text-fallback"
            dangerouslySetInnerHTML={{ __html: toSanitizedPlainTextHtml(plan.rest) }}
          />
          {/* Too long to typeset whole without a pause: the rest is the reply as written, and
              the reader can ask for it. */}
          <div className="markdown-long-tail" data-testid="markdown-long-tail" role="status">
            <span>{t("markdown.longTail", { chars: String(plan.rest.length) })}</span>{" "}
            <button
              type="button"
              className="markdown-long-tail__button"
              data-testid="markdown-format-rest"
              onClick={() => setRestWanted(true)}
            >
              {t("markdown.formatRest")}
            </button>
          </div>
        </>
      ) : null}
      {rest !== null ? <Rest text={rest} /> : null}
      {plan.truncated ? (
        <div className="markdown-truncated" data-testid="markdown-truncated" role="status">
          {t("markdown.truncated", {
            total: String(plan.truncated.total),
            shown: String(plan.truncated.shown),
          })}
        </div>
      ) : null}
    </div>
  );
}
