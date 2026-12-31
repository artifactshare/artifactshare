import { Field, FieldLabel } from '@artifactshare/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { useRef, useState } from 'react'

import { type Company, type Meeting, chooseCompany } from './api'
import { type Access, companyLabel } from './companies'
import { Confirm } from './confirm'
import { ErrorNote, Facts } from './parts'
import { t } from './i18n/text.ts'

export function CompanyField({
  meeting,
  meetings,
  access: { own, known, choices, mustChoose },
  beforeChange,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  access: Access
  beforeChange: () => Promise<void>
  onChanged: () => Promise<void>
}) {
  const [asked, setAsked] = useState<Company>()
  const [choosing, setChoosing] = useState<string>()
  const [failed, setFailed] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const toAsk = useRef<Company>(undefined)
  if (known.length < 2 && !mustChoose) return null

  const text = t().company
  const hasFiles = meeting.upload?.has_files === true
  const isLinked = meetings.some(
    ({ id, follows }) => id === meeting.follows || follows === meeting.id,
  )
  const selectable = new Set(choices.map(({ id }) => id))
  const move = async (company: Company) => {
    await beforeChange()
    await chooseCompany(meeting.id, company.id)
    await onChanged()
  }
  const choose = async (id: string) => {
    const company = choices.find((choice) => choice.id === id)
    if (!company || choosing || id === own?.id) return
    setFailed(false)
    if (own && (hasFiles || isLinked)) {
      toAsk.current = company
      return
    }
    setChoosing(id)
    try {
      await move(company)
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    setChoosing(undefined)
  }
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <Field orientation="horizontal" className="w-auto min-w-0">
        <FieldLabel
          htmlFor="company"
          className="text-muted-foreground flex-none! shrink-0 whitespace-nowrap"
        >
          {text.label}{' '}
        </FieldLabel>
        <Select value={choosing ?? own?.id ?? ''} onValueChange={choose}>
          <SelectTrigger
            ref={trigger}
            id="company"
            className="max-w-full min-w-0"
            aria-describedby={mustChoose ? 'company-hint' : undefined}
          >
            <SelectValue placeholder={t().common.choose} />
          </SelectTrigger>
          <SelectContent
            position="popper"
            align="start"
            onCloseAutoFocus={() => {
              setAsked(toAsk.current)
              toAsk.current = undefined
            }}
          >
            {known.map((company) => {
              const isOut = !selectable.has(company.id)
              return (
                <SelectItem
                  key={company.id}
                  value={company.id}
                  disabled={isOut}
                >
                  {isOut
                    ? t().common.withNote(
                        companyLabel(company, known),
                        text.signedOut,
                      )
                    : companyLabel(company, known)}
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      </Field>
      {mustChoose && <Facts id="company-hint">{text.undecided}</Facts>}
      {failed && <ErrorNote>{text.failed}</ErrorNote>}
      {asked && own && (
        <Confirm
          key={asked.id}
          title={text.moveTitle(asked.name)}
          details={
            <>
              {hasFiles && <p>{text.moveFiles(own.name, asked.name)}</p>}
              {isLinked && <p>{text.moveLinks}</p>}
            </>
          }
          action={text.moveAction}
          isDestructive={hasFiles}
          failure={text.moveFailed(own.name)}
          run={() => move(asked)}
          onClose={() => setAsked(undefined)}
          focusAfter={() => trigger.current?.focus()}
        />
      )}
    </div>
  )
}
