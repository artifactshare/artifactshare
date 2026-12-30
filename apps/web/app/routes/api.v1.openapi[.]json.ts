import { AGENT_SURFACE_HEADERS_JSON } from '~/lib/agent-surface'
import specification from '~/lib/openapi-v1.generated.json'

export const loader = () =>
  Response.json(specification, { headers: AGENT_SURFACE_HEADERS_JSON })
