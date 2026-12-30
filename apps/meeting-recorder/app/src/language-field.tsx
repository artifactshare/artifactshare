import { Field, FieldDescription, FieldLabel } from '@artifactshare/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { useState } from 'react'

import { chooseLanguage } from './api'
import { LANGUAGES, useLanguage } from './i18n/language.ts'
import { showLanguage } from './i18n/show-language.ts'
import { t } from './i18n/text.ts'
import { ErrorNote } from './parts'

export function LanguageField() {
  const language = useLanguage()
  const [failed, setFailed] = useState(false)
  const choose = async (id: string) => {
    const next = LANGUAGES.find((other) => other.id === id)?.id
    if (!next) return
    setFailed(false)
    try {
      await chooseLanguage(next)
      showLanguage(next)
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
  }
  return (
    <Field className="gap-2">
      <FieldLabel
        htmlFor="language"
        className="text-lg leading-(--lh-snug) font-semibold"
      >
        {t().settings.language}
      </FieldLabel>
      <Select value={language} onValueChange={choose}>
        <SelectTrigger
          id="language"
          className="w-40!"
          aria-describedby="language-hint"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start">
          {LANGUAGES.map(({ id, name }) => (
            <SelectItem key={id} value={id} lang={id}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldDescription id="language-hint">
        {t().settings.languageHint}
      </FieldDescription>
      {failed && <ErrorNote>{t().settings.languageFailed}</ErrorNote>}
    </Field>
  )
}
