import { handleApiV1 } from '~/services/api-v1/server.server'
import type { Route } from './+types/api.v1.$'

export const loader = ({ request }: Route.LoaderArgs) => handleApiV1(request)

export const action = ({ request }: Route.ActionArgs) => handleApiV1(request)
