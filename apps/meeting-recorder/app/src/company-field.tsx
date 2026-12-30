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

export function CompanyField({
  meeting,
  access: { own, known, choices, mustChoose },
  onScreen,
  beforeChange,
  onChanged,
}: {
  meeting: Meeting
  access: Access
  onScreen?: 'shared'
  beforeChange: () => Promise<void>
  onChanged: () => Promise<void>
}) {
  const [asked, setAsked] = useState<Company>()
  const [choosing, setChoosing] = useState<string>()
  const [failed, setFailed] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const toAsk = useRef<Company>(undefined)
  if (known.length < 2 && !mustChoose) return null

  const hasFiles = meeting.upload?.has_files === true
  const inSeries = meeting.series !== null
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
    if (own && (hasFiles || inSeries)) {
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
          会社
        </FieldLabel>
        <Select value={choosing ?? own?.id ?? ''} onValueChange={choose}>
          <SelectTrigger
            ref={trigger}
            id="company"
            className="max-w-full min-w-0"
            aria-describedby={mustChoose ? 'company-hint' : undefined}
          >
            <SelectValue placeholder="選んでください" />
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
                  {companyLabel(company, known)}
                  {isOut && '（ログアウト中）'}
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      </Field>
      {mustChoose && (
        <Facts id="company-hint">
          会社が決まるまで、この PC の中だけに保存します。
          {onScreen === 'shared'
            ? '定例は、そのあとに選べます'
            : '新しい定例は、会社を選ぶと作成できます'}
        </Facts>
      )}
      {failed && (
        <ErrorNote>会社を選べませんでした。もう一度お試しください</ErrorNote>
      )}
      {asked && own && (
        <Confirm
          key={asked.id}
          title={`この会議を ${asked.name} に移しますか？`}
          details={
            <>
              {hasFiles && (
                <p>
                  {own.name} に保存したページは削除し、{asked.name}{' '}
                  に保存し直します。ページの URL
                  は変わり、付いていたコメントは消えます。
                </p>
              )}
              {inSeries && (
                <p>
                  定例と、前回から引き継いだ「やること」を、この会議から外します。
                </p>
              )}
            </>
          }
          action="移す"
          isDestructive={hasFiles}
          failure={`移せませんでした。会議は ${own.name} のままです。${own.name} にログインしているか、ネットワークにつながっているかを確認して、もう一度お試しください`}
          run={() => move(asked)}
          onClose={() => setAsked(undefined)}
          focusAfter={() => trigger.current?.focus()}
        />
      )}
    </div>
  )
}
