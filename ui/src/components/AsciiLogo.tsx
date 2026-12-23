import { useI18n } from "../i18n/index.ts";
import {
  asciiLogoGeometry,
  KAIJIBOT_ASCII,
  KAIJIBOT_MARK_COLUMNS,
  LOGO_EDGE_WIDTH,
} from "./ascii-logo.ts";
import { cn } from "./cn.ts";

// The art is a constant, so its shapes are drawn once.
const NAME = asciiLogoGeometry(KAIJIBOT_ASCII);
const MARK = asciiLogoGeometry(KAIJIBOT_ASCII, KAIJIBOT_MARK_COLUMNS);

type AsciiLogoProps = {
  /** Only the first letter: the icon rail is too narrow for the name. */
  mark?: boolean;
  className?: string;
};

/** The KaijiBot name in ASCII art, as shapes that take the text color (see ascii-logo.ts). */
export function AsciiLogo({ mark = false, className }: AsciiLogoProps) {
  const { t } = useI18n();
  const geometry = mark ? MARK : NAME;
  return (
    <svg
      className={cn("ascii-logo", className)}
      viewBox={`0 0 ${geometry.width} ${geometry.height}`}
      role="img"
      aria-label={t("shell.brand")}
      data-testid="ascii-logo"
      fill="currentColor"
    >
      {geometry.shapes.map((shape, index) =>
        shape.kind === "block" ? (
          <rect key={index} x={shape.x} y={shape.y} width={shape.width} height={shape.height} />
        ) : (
          <path
            key={index}
            d={shape.d}
            stroke="currentColor"
            strokeWidth={LOGO_EDGE_WIDTH}
            fill="none"
          />
        ),
      )}
    </svg>
  );
}
