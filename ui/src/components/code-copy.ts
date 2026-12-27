// The copy button of a code block: gateway/markdown.ts writes one into every fenced block. A
// single delegated listener serves every markdown surface, on every page. `copied` is the state
// class the old UI's handler sets (ui/src), so both apps read the same contract.

import { copyText } from "./clipboard.ts";

const COPIED_MS = 1600;

export function installCodeCopyHandler(root: ParentNode): () => void {
  // A copy that is showing its done state keeps its own timer; an older one is replaced.
  const timers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();
  const onClick = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const button = target.closest<HTMLButtonElement>(".code-block-copy");
    if (!button || !root.contains(button) || button.classList.contains("copied")) {
      return;
    }
    // The button of a folded JSON block sits in its `<summary>`: without this the click that
    // copies would fold the block as well.
    event.preventDefault();
    void copyText(button.dataset.code ?? "").then((written) => {
      if (!written) {
        // A blocked clipboard leaves the button as it was; the code stays selectable.
        return;
      }
      button.classList.add("copied");
      clearTimeout(timers.get(button));
      // Only the class is touched later, so the timer outlives nothing that matters.
      timers.set(
        button,
        setTimeout(() => button.classList.remove("copied"), COPIED_MS),
      );
    });
  };
  root.addEventListener("click", onClick);
  return () => root.removeEventListener("click", onClick);
}
