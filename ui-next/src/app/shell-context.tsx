import { createContext, useContext } from "react";

// What the shell tells a page about the panes around it (spec §14). A page rendered outside the
// shell (its own tests) gets the default: no shell, so the page keeps its own info panel.

export type ShellInfo = {
  /** The shell draws the details of what the middle column has open — a standing column on the
   *  wide layout, a sheet on demand from 960 px — so the page leaves its own info panel and its
   *  toggle out (two panels would fetch the same data twice). */
  railManaged: boolean;
  /** Shows those details now. A selector row that stands for something living in the details
   *  (设置 › 关于) calls it; where no details can be shown yet it does nothing. */
  openInspector: () => void;
};

function noop(): void {}

const NO_SHELL: ShellInfo = { railManaged: false, openInspector: noop };

export const ShellContext = createContext(NO_SHELL);

export function useShell(): ShellInfo {
  return useContext(ShellContext);
}
