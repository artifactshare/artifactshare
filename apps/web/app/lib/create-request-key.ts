import { z } from 'zod'

export const createRequestKeySchema = z.uuid().optional().catch(undefined)
