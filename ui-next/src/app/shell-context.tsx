import { createContext, useContext } from "react";

// What the shell tells a page about the panes around it (spec §14). A page rendered outside the
// shell (its own tests) gets the default: no shell, so the page keeps its own info panel.

export type ShellInfo = {
  /** The shell draws the details column and puts this page's details in it: the page leaves its
   *  own info panel and its toggle out (two panels would fetch the same data twice). */
  railManaged: boolean;
};

const NO_SHELL: ShellInfo = { railManaged: false };

export const ShellContext = createContext<ShellInfo>(NO_SHELL);

export function useShell(): ShellInfo {
  return useContext(ShellContext);
}
