import { AboutSection } from "./AboutSection.tsx";

// The 设置 tab's details column (spec §14.3): 关于 — the versions and the docs link, at hand
// wherever on the page the user is.
export function SettingsInspector() {
  return (
    <div className="inspector" data-testid="inspector-settings">
      <AboutSection />
    </div>
  );
}
