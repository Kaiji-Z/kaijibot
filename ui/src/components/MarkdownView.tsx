import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { typesetMathIn } from "./math.ts";
import { markTableBoxes } from "./table-boxes.ts";

// What a bot says, on the page (2026-12-27). A reply is typeset a block at a time: while it
// streams only the block being written is set again, and the blocks before it keep their nodes —
// a fold the reader opened stays open, a word they selected stays selected. Before, every frame
// of the stream wrote the whole bubble again. One block is one element (`.md-block`); the prose
// rules in design.css read through it.

/** HTML as it comes from the renderer, on the page. The formulas in it are typeset once it is
 *  there (math.ts); written again, they are typeset again. */
const Typeset = memo(function Typeset({ html, className }: { html: string; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return undefined;
    }
    // A picture the gateway was to serve and did not (no avatar set, a plugin gone): the words
    // it was given stay where it stood, not the browser's broken icon. An image's `error` does
    // not bubble, so the block listens for it on the way down.
    const onImageError = (event: Event) => {
      const image = event.target;
      if (
        !(image instanceof HTMLImageElement) ||
        !image.classList.contains("markdown-inline-image")
      ) {
        return;
      }
      const words = document.createElement("span");
      words.className = "markdown-image-missing";
      words.textContent = image.alt;
      image.replaceWith(words);
    };
    element.addEventListener("error", onImageError, true);
    const untypeMath = typesetMathIn(element);
    // Each table's box says which way more of the table lies (table-boxes.ts).
    const unmarkTables = markTableBoxes(element);
    return () => {
      element.removeEventListener("error", onImageError, true);
      untypeMath();
      unmarkTables();
    };
  }, [html]);
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
});

const Block = memo(function Block({
  block,
  live,
  locale,
}: {
  block: MarkdownBlock;
  live: boolean;
  locale: string;
}) {
  // The block's own words (a fold's line count, a copy button) are said in the page's language,
  // so the language is part of what the block is: it is set again when the page changes tongue
  // under it. The page opens in English while the saved Chinese is still loading — rows that
  // land meanwhile used to keep their English chrome for good (browser 2026-12-27).
  const html = useMemo(() => renderMarkdownBlockHtml(block, { live }), [block, live, locale]);
  return <Typeset html={html} className="md-block" />;
});

/** The part of a long reply the reader asked to have typeset after all. */
const Rest = memo(function Rest({ text, locale }: { text: string; locale: string }) {
  const { blocks } = useMemo(() => splitMarkdownBlocks(text), [text]);
  return (
    <>
      {blocks.map((block, index) => (
        <Block key={`rest-${index}`} block={block} live={false} locale={locale} />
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
  const { t, locale } = useI18n();
  const plan = useMemo(() => splitReply(text), [text]);
  const [restWanted, setRestWanted] = useState(false);

  if (!markdownFeatures.blocks) {
    // The switch off: the whole text at once, as before 2026-12-27.
    return <Typeset html={toSanitizedMarkdownHtml(text)} className={className} />;
  }

  const last = plan.blocks.length - 1;
  const tailLive = live && plan.rest === null && plan.tailOpen;
  const rest = plan.rest !== null && restWanted ? plan.rest : null;
  // What is left is on the page as written until the reader asks for it.
  const restPending = plan.rest !== null && !restWanted;
  // One notice, not two (2026-12-27): a reply cut at the character limit used to stand two
  // boxes one over the other — 「后面的 N 字按原文显示」 and 「这条回复太长…」. Cut is cut: the
  // box says that, and still offers the rest while the rest is unformatted.
  const notice = plan.truncated
    ? t("markdown.truncated", {
        total: String(plan.truncated.total),
        shown: String(plan.truncated.shown),
      })
    : plan.rest !== null && restPending
      ? t("markdown.longTail", { chars: String(plan.rest.length) })
      : null;
  const cut = plan.truncated !== null;
  return (
    <div className={className}>
      {plan.blocks.map((block, index) => (
        <Block key={index} block={block} live={tailLive && index === last} locale={locale} />
      ))}
      {restPending ? (
        <div
          className="markdown-plain-text-fallback"
          dangerouslySetInnerHTML={{ __html: toSanitizedPlainTextHtml(plan.rest ?? "") }}
        />
      ) : null}
      {rest !== null ? <Rest text={rest} locale={locale} /> : null}
      {notice !== null && (cut || restPending) ? (
        <div
          className={cut ? "markdown-truncated" : "markdown-long-tail"}
          data-testid={cut ? "markdown-truncated" : "markdown-long-tail"}
          role="status"
        >
          <span>{notice}</span>{" "}
          {restPending ? (
            <button
              type="button"
              className="markdown-long-tail__button"
              data-testid="markdown-format-rest"
              onClick={() => setRestWanted(true)}
            >
              {t("markdown.formatRest")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
