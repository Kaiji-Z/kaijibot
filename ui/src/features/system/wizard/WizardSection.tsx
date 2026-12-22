import { useState } from "react";
import { Button } from "../../../components/Button.tsx";
import { useI18n } from "../../../i18n/index.ts";
import { SetupWizard } from "./SetupWizard.tsx";

// 系统 › 向导 (T5.8): the wizard's permanent home. The same overlay the home setup card
// launches — 开始 runs a fresh session, 继续 picks up the interrupted one (wizard.status).

export function WizardSection() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="wizard-section" data-testid="system-wizard">
      <div className="wizard-section__card">
        <p className="wizard-section__title">{t("wizard.sectionTitle")}</p>
        <p className="wizard-section__body">{t("wizard.startBody")}</p>
        <Button variant="primary" data-testid="wizard-section-open" onClick={() => setOpen(true)}>
          {t("wizard.begin")}
        </Button>
      </div>
      <SetupWizard open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
