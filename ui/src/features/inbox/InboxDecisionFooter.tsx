import type { Location } from "../../app/router.ts";
import type { AttentionItem } from "../../domain/types.ts";
import { useStores } from "../../state/stores-context.tsx";
import { AttentionActions } from "./AttentionActions.tsx";

// N3 (.goal/SPEC-needs-you-activity.md §3): the phone's drawer decides. Its footer is the
// open item's own buttons — the same component the card draws — pinned under the details, and
// the drawer closes on a decision. With no open item named in the address there is no footer.

/** The open item the address names on the inbox tab, or null: what the drawer decides. */
export function useOpenInboxItem(route: Location): AttentionItem | null {
  const items = useStores().attention((state) => state.items);
  const id = route.route === "inbox" ? route.params.item : undefined;
  if (!id) {
    return null;
  }
  return items.find((item) => item.id === id && item.status === "open") ?? null;
}

export function InboxDecisionFooter({
  item,
  onResolved,
}: {
  item: AttentionItem;
  /** The drawer closes on it. */
  onResolved: () => void;
}) {
  // The full width: a question's options and input line up in rows here, not beside a button.
  return (
    <div className="w-full">
      <AttentionActions item={item} idPrefix="drawer" onResolved={onResolved} />
    </div>
  );
}
