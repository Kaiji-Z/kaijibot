import { ActivityPage } from "../features/activity/ActivityPage.tsx";
import { BotPage } from "../features/bot/BotPage.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { InboxPage } from "../features/inbox/InboxPage.tsx";
import { RoomsPage } from "../features/room/RoomsPage.tsx";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { SystemPage } from "../features/system/SystemPage.tsx";
import { PagePlaceholder } from "./PagePlaceholder.tsx";
import { useRoute } from "./router.ts";

// The route → page switch (spec 5.1, one level).
export function AppPages() {
  const { route } = useRoute();
  if (route === "") {
    return <HomePage />;
  }
  if (route === "bot") {
    return <BotPage />;
  }
  if (route === "inbox") {
    return <InboxPage />;
  }
  if (route === "room") {
    return <RoomsPage />;
  }
  if (route === "activity") {
    return <ActivityPage />;
  }
  if (route === "settings") {
    return <SettingsPage />;
  }
  if (route === "system") {
    return <SystemPage />;
  }
  return <PagePlaceholder />;
}
