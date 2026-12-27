import type { EditableVisibility } from '~/lib/shareable-types'
import type { UserInfo } from '~/lib/user'
import { MAX_GRANT_EMAILS, parseGrantEmails } from '~/lib/grant-emails'
import { assertNever } from '~/lib/assert-never'
import type { PastedImage } from '~/lib/pasted-images'

export interface UploadDialogState {
  files: File[] | null
  markdown: string
  images: PastedImage[]
  dragOver: boolean
  visibility: EditableVisibility
  grantInput: string
  grantEmails: string[]
  defaultVisibility: EditableVisibility
  open: boolean
}

export type UploadDialogAction =
  | {
      type: 'props-changed'
      defaultVisibility: EditableVisibility
      open: boolean
    }
  | { type: 'drag-over-changed'; dragOver: boolean }
  | { type: 'visibility-selected'; visibility: EditableVisibility }
  | { type: 'grant-input-changed'; value: string }
  | { type: 'grant-input-committed'; user: UserInfo; value?: string }
  | { type: 'grant-email-removed'; email: string }
  | { type: 'files-picked'; files: File[] }
  | { type: 'files-cleared' }
  | { type: 'markdown-changed'; markdown: string }
  | { type: 'images-added'; images: PastedImage[] }
  | { type: 'uploaded' }

export function createUploadDialogState({
  defaultVisibility,
  open,
}: {
  defaultVisibility: EditableVisibility
  open: boolean
}): UploadDialogState {
  return {
    files: null,
    markdown: '',
    images: [],
    dragOver: false,
    visibility: defaultVisibility,
    grantInput: '',
    grantEmails: [],
    defaultVisibility,
    open,
  }
}

export function uploadDialogReducer(
  state: UploadDialogState,
  action: UploadDialogAction,
): UploadDialogState {
  switch (action.type) {
    case 'props-changed':
      return resolveUploadDialogState(state, action)
    case 'drag-over-changed':
      return { ...state, dragOver: action.dragOver }
    case 'visibility-selected':
      return { ...state, visibility: action.visibility }
    case 'grant-input-changed':
      return { ...state, grantInput: action.value }
    case 'grant-input-committed': {
      const emails = inputGrantEmails(
        action.value ?? state.grantInput,
        action.user,
      )
      return {
        ...state,
        grantInput: '',
        grantEmails:
          emails.length === 0
            ? state.grantEmails
            : mergeGrantEmails(state.grantEmails, emails),
      }
    }
    case 'grant-email-removed':
      return {
        ...state,
        grantEmails: state.grantEmails.filter((item) => item !== action.email),
      }
    case 'files-picked':
      return { ...state, files: action.files }
    case 'files-cleared':
      return { ...state, files: null }
    case 'markdown-changed':
      return { ...state, markdown: action.markdown }
    case 'images-added':
      return {
        ...state,
        files: null,
        images: [...state.images, ...action.images],
      }
    case 'uploaded':
      return {
        ...state,
        files: null,
        markdown: '',
        images: [],
        grantInput: '',
        grantEmails: [],
      }
    default: {
      return assertNever(action)
    }
  }
}

export function resolveUploadDialogState(
  state: UploadDialogState,
  props: {
    defaultVisibility: EditableVisibility
    open: boolean
  },
): UploadDialogState {
  const defaultChanged = state.defaultVisibility !== props.defaultVisibility
  const opened = !state.open && props.open
  if (!defaultChanged && state.open === props.open) return state
  return {
    ...state,
    defaultVisibility: props.defaultVisibility,
    open: props.open,
    visibility:
      defaultChanged || opened ? props.defaultVisibility : state.visibility,
    grantInput: opened ? '' : state.grantInput,
    grantEmails: opened ? [] : state.grantEmails,
  }
}

export function resolveGrantEmailsForUpload(
  grantEmails: ReadonlyArray<string>,
  grantInput: string,
  user: UserInfo,
): string[] {
  return mergeGrantEmails(grantEmails, inputGrantEmails(grantInput, user))
}

function mergeGrantEmails(
  current: ReadonlyArray<string>,
  next: ReadonlyArray<string>,
): string[] {
  const seen = new Set(current)
  const merged = [...current]
  for (const email of next) {
    if (merged.length >= MAX_GRANT_EMAILS) break
    if (seen.has(email)) continue
    merged.push(email)
    seen.add(email)
  }
  return merged
}

function inputGrantEmails(value: string, user: UserInfo): string[] {
  return parseGrantEmails(value, user.email)
}
