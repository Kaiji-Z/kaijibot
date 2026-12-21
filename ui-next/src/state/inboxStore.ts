import { create, type StoreApi, type UseBoundStore } from "zustand";

// The inbox's one piece of view state (spec §14.3): whether 「已处理」 is unfolded. The selector
// column (from 960 px) and the page's own toggle (the phone and the narrow layout) are two
// controls for one fold — whichever is on screen moves it, and both read the same store.

export type InboxState = {
  doneOpen: boolean;
};

export type InboxActions = {
  setDoneOpen: (open: boolean) => void;
};

export type InboxStore = InboxState & InboxActions;

export const EMPTY_INBOX_STATE: InboxState = {
  doneOpen: false,
};

export function createInboxStore(): UseBoundStore<StoreApi<InboxStore>> {
  return create<InboxStore>()((set) => ({
    ...EMPTY_INBOX_STATE,
    setDoneOpen: (open) => set({ doneOpen: open }),
  }));
}
