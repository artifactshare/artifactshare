import { useRef, useState } from 'react'

import {
  type Company,
  cancelSignIn,
  chooseCompany,
  finishSignIn,
  startSignIn,
} from './api'
import type { Access } from './companies'
import { useOnLeave } from './hooks'

type Sharing =
  | {
      step:
        | 'idle'
        | 'opening'
        | 'saving'
        | 'sign-in-failed'
        | 'save-failed'
        | 'edited'
    }
  | { step: 'signing-in'; code: string }
  | { step: 'confirm' | 'wrong-account'; company: Company }

type Answer = 'save' | 'sign-in' | 'stop'

export function useSignIn() {
  const [state, setState] = useState<Sharing>({ step: 'idle' })
  const turn = useRef(0)
  useOnLeave(() => {
    turn.current += 1
    void cancelSignIn()
  })

  const signIn = async (own: Company | null): Promise<Company | undefined> => {
    const mine = ++turn.current
    const givenUp = () => turn.current !== mine
    setState({ step: 'opening' })
    try {
      const code = await startSignIn(own?.id)
      if (givenUp()) return
      setState({ step: 'signing-in', code })
      const company = await finishSignIn()
      if (givenUp()) return
      const isOther = own !== null && company.id !== own.id
      setState(isOther ? { step: 'wrong-account', company } : { step: 'idle' })
      return isOther ? undefined : company
    } catch (e) {
      console.error(e)
      if (!givenUp()) setState({ step: 'sign-in-failed' })
    }
  }
  const giveUp = () => {
    turn.current += 1
    void cancelSignIn()
    setState({ step: 'idle' })
  }
  return { state, setState, turn, signIn, giveUp }
}

export function useSharing(id: number, access: Access) {
  const { own } = access
  const { state, setState, turn, signIn, giveUp } = useSignIn()
  const answer = useRef<(answer: Answer) => void>(undefined)

  const askWhere = async (first: Company): Promise<Company | undefined> => {
    let company = first
    for (;;) {
      setState({ step: 'confirm', company })
      const given = await new Promise<Answer>((resolve) => {
        answer.current = resolve
      })
      if (given === 'save') return company
      if (given === 'stop') {
        setState({ step: 'idle' })
        return
      }
      const other = await signIn(null)
      if (!other) return
      company = other
    }
  }
  const share = async <T>(
    save: () => Promise<T>,
    needsSignIn = !access.signedIn,
  ): Promise<T | undefined> => {
    const account = needsSignIn ? await signIn(own) : access.account
    if (!account) return
    const owner = own ?? (await askWhere(account))
    if (!owner) return
    const mine = ++turn.current
    const givenUp = () => turn.current !== mine
    setState({ step: 'saving' })
    try {
      if (!own) await chooseCompany(id, owner.id)
      const saved = await save()
      if (givenUp()) return
      setState({ step: 'idle' })
      return saved
    } catch (e) {
      console.error(e)
      if (!givenUp()) setState({ step: 'save-failed' })
    }
  }
  const confirm = (given: Answer) => answer.current?.(given)
  const tellEdited = () => setState({ step: 'edited' })
  return { access, own, state, share, confirm, giveUp, tellEdited }
}

export type SharingWork = ReturnType<typeof useSharing>
export type SignInWork = Pick<SharingWork, 'own' | 'state' | 'giveUp'> &
  Partial<Pick<SharingWork, 'confirm'>>

export const isBusy = ({ state }: Pick<SharingWork, 'state'>) =>
  ['opening', 'signing-in', 'confirm', 'saving'].includes(state.step)

export function sharingLabel(
  { state }: Pick<SharingWork, 'state'>,
  label: string,
): string {
  return state.step === 'saving'
    ? '保存しています'
    : state.step === 'opening'
      ? 'ブラウザを開いています'
      : label
}
