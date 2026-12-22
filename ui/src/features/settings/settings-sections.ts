import type { LucideIcon } from "lucide-react";
import { Bell, Crown, Info, Languages, Palette, Plug } from "lucide-react";

// The six groups of the settings page (spec §14.3) and the one scroll that moves between them.
// Which group is at the top of the page is the address's (`?section=`): the selector column's
// row and the address follow the page's scroll, and a row's click scrolls the page.

export type SettingsSection = {
  id: string;
  labelKey: string;
  icon: LucideIcon;
};

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "language", labelKey: "settings.language", icon: Languages },
  { id: "appearance", labelKey: "settings.appearance", icon: Palette },
  { id: "notifications", labelKey: "settings.notifications", icon: Bell },
  { id: "coordinator", labelKey: "settings.coordinator", icon: Crown },
  { id: "connection", labelKey: "settings.connection", icon: Plug },
  { id: "about", labelKey: "settings.about", icon: Info },
];

export function settingsSection(id: string | null | undefined): SettingsSection | null {
  return SETTINGS_SECTIONS.find((entry) => entry.id === id) ?? null;
}

/** The element id of a section's block on the page. */
export function settingsSectionDomId(id: string): string {
  return `settings-${id}`;
}

/** The id of the settings page's own root (the details column stands outside it). */
export const SETTINGS_PAGE_ID = "settings-page";

/** The section's block as the page itself carries it, or null. The details column shows 关于
 *  under the same id from 960 px; only what stands on the page counts — a row scrolls to it,
 *  the address follows it. */
function sectionOnPage(id: string): HTMLElement | null {
  const page = document.getElementById(SETTINGS_PAGE_ID);
  const domId = settingsSectionDomId(id);
  if (!page) {
    return null;
  }
  for (const block of page.querySelectorAll(".settings-section")) {
    if (block.id === domId) {
      return block as HTMLElement;
    }
  }
  return null;
}

/** Whether the section's block is on the page now (关于 lives in the details column from 960 px). */
export function hasSettingsSection(id: string): boolean {
  return sectionOnPage(id) !== null;
}

let jumpUntil = 0;

/** Scrolls a section to the top of the page. While that scroll lasts the page does not follow
 *  its own movement — otherwise the sections passing by would each take the address. */
export function scrollToSettingsSection(id: string): boolean {
  const element = sectionOnPage(id);
  if (!element) {
    return false;
  }
  jumpUntil = Date.now() + 900;
  // jsdom has no scrollIntoView; where there is none to call the address alone names the section.
  if (typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  return true;
}

export function settingsJumpInProgress(): boolean {
  return Date.now() < jumpUntil;
}

/** The section at the top of the page: the last one whose top has passed the header; the last
 *  of all when the page is scrolled to its end (it can never reach the top). */
export function settingsSectionAtTop(): string | null {
  const present = SETTINGS_SECTIONS.map((entry) => entry.id).filter(hasSettingsSection);
  const first = present[0];
  if (!first) {
    return null;
  }
  // The shell's scroll container is the page's main element; a page on its own scrolls the window.
  const root = document.getElementById("main");
  const last = present.at(-1) ?? first;
  if (root && root.scrollTop + root.clientHeight >= root.scrollHeight - 4) {
    return last;
  }
  const origin = root ? root.getBoundingClientRect().top : 0;
  let current: string = first;
  for (const id of present) {
    const element = sectionOnPage(id);
    if (element && element.getBoundingClientRect().top - origin <= 96) {
      current = id;
    }
  }
  return current;
}
