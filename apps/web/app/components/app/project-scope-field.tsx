import { useState } from 'react'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { FieldLegend, FieldSet } from '@artifactshare/ui/field'
import { Label } from '@artifactshare/ui/label'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { useT } from '~/hooks/use-t'
import type {
  ProjectBaseVisibility,
  ProjectWorkspaceDefaultRole,
} from '~/lib/shareable-types'

const SCOPES: ReadonlyArray<ProjectBaseVisibility> = ['workspace', 'private']

const optionClassName =
  'border-divider cursor-pointer rounded-[var(--r-md)] border p-[var(--spacing-2)] font-normal'

export function ProjectScopeField({
  defaultValue = 'workspace',
  workspaceDefaultRole,
  disabled = false,
}: {
  defaultValue?: ProjectBaseVisibility
  workspaceDefaultRole?: ProjectWorkspaceDefaultRole
  disabled?: boolean
}) {
  const { t } = useT()
  const [scope, setScope] = useState(defaultValue)
  return (
    <FieldSet>
      <FieldLegend variant="label">{t('project.shareScope.label')}</FieldLegend>
      <RadioGroup
        name="base_visibility"
        defaultValue={defaultValue}
        disabled={disabled}
        onValueChange={(value) =>
          setScope(value === 'private' ? 'private' : 'workspace')
        }
        className="gap-[var(--spacing-1)]"
      >
        {SCOPES.map((option) => (
          <Label
            key={option}
            htmlFor={`base_visibility-${option}`}
            className={optionClassName}
          >
            <Inline gap="2" align="start">
              <RadioGroupItem
                value={option}
                id={`base_visibility-${option}`}
                className="mt-0.5"
              />
              <Stack gap="0.5">
                <strong className="text-foreground text-sm">
                  {t(`project.shareScope.${option}`)}
                </strong>
                <small className="text-muted-foreground text-xs">
                  {t(`project.shareScope.${option}.sub`)}
                </small>
              </Stack>
            </Inline>
          </Label>
        ))}
      </RadioGroup>
      {workspaceDefaultRole !== undefined && scope === 'workspace' ? (
        <Label htmlFor="workspace_default_role" className={optionClassName}>
          <Inline gap="2" align="start">
            <Checkbox
              id="workspace_default_role"
              name="workspace_default_role"
              value="viewer"
              defaultChecked={workspaceDefaultRole === 'viewer'}
              disabled={disabled}
              className="mt-0.5"
            />
            <Stack gap="0.5">
              <span className="text-foreground text-sm">
                {t('project.workspaceDefaultRole.viewer')}
              </span>
              <small className="text-muted-foreground text-xs">
                {t('project.workspaceDefaultRole.viewer.sub')}
              </small>
            </Stack>
          </Inline>
        </Label>
      ) : null}
    </FieldSet>
  )
}
