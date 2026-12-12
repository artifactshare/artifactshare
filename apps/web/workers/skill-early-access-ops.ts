import { WorkerEntrypoint } from 'cloudflare:workers'
import { z } from 'zod'
import { withDb } from '../app/services/db.server'
import {
  decideAsOperator,
  loadOpsView,
  OPS_MOVES,
  OPS_TABS,
  type OpsDecision,
  type OpsView,
} from '../app/services/skill-early-access/ops.server'

const ListInput = z.object({
  tab: z.enum(OPS_TABS).catch('pending'),
  id: z.string().min(1).nullish(),
})

const DecideInput = z.object({
  id: z.string().min(1),
  move: z.enum(OPS_MOVES),
  reason: z.string().max(1000).nullish(),
  operatorEmail: z.email(),
})

export class SkillEarlyAccessOps extends WorkerEntrypoint<Cloudflare.Env> {
  async list(input: unknown): Promise<OpsView> {
    const { tab, id } = ListInput.parse(input)
    return await withDb(
      (db) =>
        loadOpsView(
          db,
          { tab, id: id ?? null },
          new Date(),
          this.env.BETTER_AUTH_URL,
        ),
      this.env.DB,
    )
  }

  async decide(input: unknown): Promise<OpsDecision> {
    const { reason, ...rest } = DecideInput.parse(input)
    return await withDb(
      (db) =>
        decideAsOperator(
          db,
          { ...rest, reason: reason ?? '' },
          { email: this.env.EMAIL, origin: this.env.BETTER_AUTH_URL },
          new Date(),
        ),
      this.env.DB,
    )
  }
}
