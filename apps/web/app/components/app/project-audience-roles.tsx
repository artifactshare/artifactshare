import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  use,
} from 'react'
import { useT } from '~/hooks/use-t'
import { UserKindBadge } from '~/components/app/user-kind-badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import type { TKey } from '~/lib/i18n'
import {
  PROJECT_SHARE_ROLES,
  projectRoleFor,
  projectRolesFor,
  type ProjectShareRole,
} from '~/lib/shareable-types'
import type { GrantEditorEntry } from './grant-editor-state'

const ROLE_LABEL_KEYS = {
  viewer: 'projectShareDefaults.role.viewer',
  contributor: 'projectShareDefaults.role.contributor',
  manager: 'projectShareDefaults.role.manager',
} as const satisfies Record<ProjectShareRole, TKey>

export function useRoleLabel() {
  const { t } = useT()
  return (role: ProjectShareRole) => t(ROLE_LABEL_KEYS[role])
}

export function RoleSelect({
  value,
  disabled,
  roles = PROJECT_SHARE_ROLES,
  onChange,
}: {
  value: ProjectShareRole
  disabled: boolean
  roles?: ReadonlyArray<ProjectShareRole>
  onChange: (role: ProjectShareRole) => void
}) {
  const { t } = useT()
  const roleLabel = useRoleLabel()
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(role) => onChange(role as ProjectShareRole)}
    >
      <SelectTrigger
        className="shrink-0"
        aria-label={t('projectShareDefaults.role.ariaLabel')}
      >
        <SelectValue>{roleLabel(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {roles.map((role) => (
          <SelectItem key={role} value={role}>
            {roleLabel(role)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export interface AudienceRoleContextValue {
  canEdit: boolean
  saving: boolean
  isExternal: (email: string) => boolean
  isOutside: (email: string) => boolean
  pendingAddEmails: ReadonlyArray<string>
  pendingAddRoles: Record<string, ProjectShareRole>
  roleChanges: Record<string, ProjectShareRole>
  addRole: ProjectShareRole
  setPendingAddRoles: Dispatch<SetStateAction<Record<string, ProjectShareRole>>>
  setRoleChanges: Dispatch<SetStateAction<Record<string, ProjectShareRole>>>
  getDefaultRole: (email: string) => ProjectShareRole
}

const AudienceRoleContext = createContext<AudienceRoleContextValue | null>(null)

export function AudienceRoleProvider({
  value,
  children,
}: {
  value: AudienceRoleContextValue
  children: ReactNode
}) {
  return (
    <AudienceRoleContext.Provider value={value}>
      {children}
    </AudienceRoleContext.Provider>
  )
}

export function AudienceEntryMeta({ entry }: { entry: GrantEditorEntry }) {
  const { t } = useT()
  const roleLabel = useRoleLabel()
  const ctx = use(AudienceRoleContext)
  if (!ctx) return null

  const isPending = ctx.pendingAddEmails.includes(entry.email)
  const outside = ctx.isOutside(entry.email)
  const kind = entry.user?.kind
  const currentRole = outside
    ? 'viewer'
    : projectRoleFor(
        kind,
        isPending
          ? (ctx.pendingAddRoles[entry.email] ?? ctx.addRole)
          : (ctx.roleChanges[entry.email] ?? ctx.getDefaultRole(entry.email)),
      )

  return (
    <>
      <UserKindBadge kind={kind} />
      {ctx.isExternal(entry.email) ? (
        <span className="border-divider text-muted-foreground rounded-[var(--r-sm)] border px-[var(--spacing-1)] text-xs font-medium">
          {t('projectShareDefaults.external')}
        </span>
      ) : null}
      {ctx.canEdit && !outside ? (
        <RoleSelect
          value={currentRole}
          disabled={ctx.saving}
          roles={projectRolesFor(kind)}
          onChange={(role) => {
            if (isPending) {
              ctx.setPendingAddRoles((prev) => ({
                ...prev,
                [entry.email]: role,
              }))
              return
            }
            ctx.setRoleChanges((prev) => {
              const next = { ...prev }
              if (role === ctx.getDefaultRole(entry.email)) {
                delete next[entry.email]
              } else {
                next[entry.email] = role
              }
              return next
            })
          }}
        />
      ) : (
        <span className="text-muted-foreground text-xs">
          {roleLabel(currentRole)}
        </span>
      )}
    </>
  )
}

export function AudienceImpactNotes({
  externalActiveCount,
  artifactCount,
  pendingAddCount,
  pendingRemoveCount,
}: {
  externalActiveCount: number
  artifactCount: number
  pendingAddCount: number
  pendingRemoveCount: number
}) {
  const { t, tPlural } = useT()
  return (
    <>
      {externalActiveCount > 0 ? (
        <p className="bg-warning-soft text-warning rounded-[var(--r-md)] border border-[color-mix(in_srgb,var(--warning)_28%,var(--divider))] p-[var(--spacing-2)] font-medium">
          {tPlural('projectShareDefaults.externalNotice', externalActiveCount)}
        </p>
      ) : null}
      {artifactCount > 0 && pendingAddCount > 0 ? (
        <p className="text-muted-foreground">
          {t('projectShareDefaults.addImpactNote', { count: artifactCount })}
        </p>
      ) : null}
      {artifactCount > 0 && pendingRemoveCount > 0 ? (
        <p className="text-muted-foreground">
          {t('projectShareDefaults.removeImpactNote', { count: artifactCount })}
        </p>
      ) : null}
    </>
  )
}
