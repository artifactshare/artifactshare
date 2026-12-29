import { useFetcher } from 'react-router'
import { DotsThreeIcon } from '@phosphor-icons/react'
import { AuthorAvatar } from '~/components/app/author-avatar'
import { IconButton } from '@artifactshare/ui/icon-button'
import { Button } from '@artifactshare/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import { useT } from '~/hooks/use-t'

export type ParticipantsSummaryData = {
  count: number
  top: {
    id: string
    name: string | null
    email: string
    image: string | null
  }[]
}

export function ProjectParticipantsSummary({
  participants,
}: {
  participants: ParticipantsSummaryData
}) {
  const { t } = useT()
  if (participants.count === 0) return null
  return (
    <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
      <span className="inline-flex items-center -space-x-1.5">
        {participants.top.map((member) => (
          <AuthorAvatar
            key={member.id}
            id={member.email}
            image={member.image}
            initial={(member.name ?? member.email).charAt(0)}
            size="xs"
          />
        ))}
      </span>
      {t('project.membersJoined', { count: participants.count })}
    </span>
  )
}

export function ProjectMembershipControls({
  joined,
  showMenuWhenJoined = true,
}: {
  joined: boolean
  showMenuWhenJoined?: boolean
}) {
  const { t } = useT()
  const fetcher = useFetcher()
  if (!joined) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        pending={fetcher.state !== 'idle'}
        pendingLabel={t('project.joinPending')}
        onClick={() =>
          void fetcher.submit({ intent: 'join-project' }, { method: 'post' })
        }
      >
        {t('project.join')}
      </Button>
    )
  }
  if (!showMenuWhenJoined) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          type="button"
          icon={DotsThreeIcon}
          size="md"
          aria-label={t('project.membershipMenu')}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max">
        <DropdownMenuItem
          onSelect={() =>
            fetcher.submit({ intent: 'leave-project' }, { method: 'post' })
          }
        >
          {t('project.leave')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
