import { BotPage } from "../features/bot/BotPage.tsx";
import { HomePage } from "../features/home/HomePage.tsx";
import { PagePlaceholder } from "./PagePlaceholder.tsx";
import { useRoute } from "./router.ts";

// The route → page switch (spec 5.1, one level). Pages the later cards build stay on the
// placeholder until their card lands: inbox (T3.2), room (T4), activity (T5), system (T5),
// settings (already the shell's own route — placeholder until then).
export function AppPages() {
  const { route } = useRoute();
  if (route === "") {
    return <HomePage />;
  }
  if (route === "bot") {
    return <BotPage />;
  }
  return <PagePlaceholder />;
}
