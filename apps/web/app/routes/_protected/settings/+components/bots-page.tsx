import { SettingsPage } from '~/components/form/settings-page'
import type { WorkspaceBotRow } from '~/modules/membership'
import { BotSection } from './bot-section'

export interface BotsLoaderData {
  bots: WorkspaceBotRow[]
  botCreationEnabled: boolean
  currentUser: { id: string; name: string | null; email: string }
}

export default function BotsPage({
  loaderData,
}: {
  loaderData: BotsLoaderData
}) {
  return (
    <SettingsPage>
      <BotSection
        bots={loaderData.bots}
        canCreate={loaderData.botCreationEnabled}
        currentUser={loaderData.currentUser}
      />
    </SettingsPage>
  )
}
