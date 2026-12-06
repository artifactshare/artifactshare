import { SettingsPage } from '~/components/form/settings-page'
import type { WorkspaceBotRow } from '~/modules/membership'
import { BotSection } from './bot-section'

export interface BotsLoaderData {
  bots: WorkspaceBotRow[]
  botCreationEnabled: boolean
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
      />
    </SettingsPage>
  )
}
