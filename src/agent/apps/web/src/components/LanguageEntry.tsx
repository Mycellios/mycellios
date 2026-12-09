import { Trans, useLingui } from "@lingui/react/macro";
import { Field, FieldLabel, OptionSelect } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { getActiveUiLocale, setUiLocale } from "../lib/i18n";
import { confirmLanguage } from "../lib/language-entry";
import { UI_LOCALES, UI_LOCALE_LABELS } from "../lib/ui-locale";
import type { UiLocale } from "../lib/ui-locale";

export function LanguageEntry({ children }: { children?: ReactNode }) {
  const { t } = useLingui();
  const id = useId();
  const [locale, setLocale] = useState<UiLocale>(getActiveUiLocale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function choose(nextLocale: UiLocale) {
    if (busy) return;
    setBusy(true); setError(false);
    try {
      const activated = await setUiLocale(nextLocale);
      if (activated !== nextLocale) { setError(true); return; }
      setLocale(activated); confirmLanguage(activated);
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <>{children}<footer className="mt-8 w-full max-w-sm text-sm text-muted-foreground" data-testid="language-entry">
      <Field>
        <FieldLabel htmlFor={id}><Trans>Language</Trans></FieldLabel>
        <OptionSelect id={id} value={locale} disabled={busy} className="w-full"
          onValueChange={value => { void choose(value); }}
          options={UI_LOCALES.map(value => ({value, label: UI_LOCALE_LABELS[value]}))} />
      </Field>
      {error ? <p role="alert" className="text-sm text-destructive">{t`Could not load this language. Try again.`}</p> : null}
  </footer></>;
}
