import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CapabilityPolicyStore, decideRelease, decideRequest } from './policy.js'
import { DynamicCordisRuntime, ProfileRuntime } from './runtime.js'
import { bindSettings } from './settings.js'
import type {
  CapabilityDescriptor,
  CapabilityGovernorConfig,
  CapabilityKind,
  CapabilityMode,
  CapabilityReleaseDecision,
  CapabilityRequestDecision,
  CapabilityRuntime,
  CapabilityView,
} from './types.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    capabilityGovernor: CapabilityGovernorService
  }
}

/** The slice of `ctx.approval` the governor consumes (optional capability). */
interface ApprovalShape {
  request(req: {
    agent: Agent
    toolName: string
    reason?: string
    signal?: AbortSignal
  }): Promise<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The single authoritative decision layer. Human, model, command, and UI all
 * reach the runtime through here; nothing talks to Cordis directly.
 *
 * State uses ordinary (non-`#`) members: Cordis exposes services through a
 * trace proxy, and ECMAScript private fields do not survive proxying.
 */
export class CapabilityGovernorService extends Service {
  private readonly policy = new CapabilityPolicyStore('ask')
  private readonly runtimes: Record<CapabilityKind, CapabilityRuntime>
  private readonly locks = new WeakMap<Agent, Map<string, Promise<unknown>>>()

  constructor(ctx: Context, config: CapabilityGovernorConfig = {}) {
    super(ctx, 'capabilityGovernor')
    this.runtimes = {
      'dynamic-cordis': config.dynamicRuntime ?? new DynamicCordisRuntime(ctx),
      'profile': config.profileRuntime ?? new ProfileRuntime(ctx),
    }
    // Settings is optional and may mount after this service; bind reactively so
    // persisted intent hydrates whenever the settings seam appears.
    ctx.inject(['settings'], (settingsCtx) => {
      bindSettings(settingsCtx, this.policy)
    })
  }

  async list(agent: Agent, query?: string): Promise<CapabilityView[]> {
    const descriptors: CapabilityDescriptor[] = []
    for (const runtime of Object.values(this.runtimes)) {
      descriptors.push(...await runtime.list(agent))
    }

    // One capability per stable id, first provider wins (matches findRuntime).
    const byId = new Map<string, CapabilityDescriptor>()
    for (const descriptor of descriptors) {
      if (!byId.has(descriptor.id)) byId.set(descriptor.id, descriptor)
    }

    const normalizedQuery = query?.trim().toLowerCase()
    const selected = normalizedQuery
      ? [...byId.values()].filter((item) => {
          const haystack = `${item.id} ${item.title} ${item.description}`.toLowerCase()
          return haystack.includes(normalizedQuery)
        })
      : [...byId.values()]

    return Promise.all(
      selected.map(async (item) => ({
        ...item,
        mode: this.policy.get(item.id),
        state: await this.runtimes[item.kind].state(agent, item.id),
      })),
    )
  }

  async get(agent: Agent, id: string): Promise<CapabilityView | undefined> {
    const found = await this.findRuntime(agent, id)
    if (!found) return undefined

    return {
      ...found.descriptor,
      mode: this.policy.get(found.descriptor.id),
      state: await found.runtime.state(agent, id),
    }
  }

  request(agent: Agent, id: string, signal?: AbortSignal): Promise<CapabilityRequestDecision> {
    return this.exclusive(agent, id, () => this.doRequest(agent, id, signal))
  }

  release(agent: Agent, id: string): Promise<CapabilityReleaseDecision> {
    return this.exclusive(agent, id, () => this.doRelease(agent, id))
  }

  setMode(agent: Agent, id: string, mode: CapabilityMode): Promise<CapabilityView> {
    return this.exclusive(agent, id, () => this.doSetMode(agent, id, mode))
  }

  private async findRuntime(
    agent: Agent,
    id: string,
  ): Promise<{ runtime: CapabilityRuntime; descriptor: CapabilityDescriptor } | undefined> {
    for (const runtime of Object.values(this.runtimes)) {
      const descriptor = await runtime.get(agent, id)
      if (descriptor) return { runtime, descriptor }
    }
    return undefined
  }

  private async doRequest(agent: Agent, id: string, signal?: AbortSignal): Promise<CapabilityRequestDecision> {
    const capability = await this.get(agent, id)
    if (!capability) {
      return {
        status: 'unavailable',
        id,
        message: `Capability ${id} is not defined in this DSH agent session.`,
      }
    }

    const decision = decideRequest(capability.mode)

    if (decision === 'deny') {
      return {
        status: 'denied',
        capability,
        reason: 'human-policy-off',
        message: `Capability ${id} is disabled by human policy.`,
      }
    }

    if (decision === 'ask') {
      const approval = this.ctx.get('approval') as ApprovalShape | undefined
      if (!approval) {
        return {
          status: 'approval-required',
          capability,
          message: `Human approval is required for ${id}, but no approval service is mounted.`,
        }
      }

      let outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
      try {
        outcome = await approval.request({
          agent,
          toolName: 'capability_request',
          reason: `Model requests capability ${id}.`,
          ...(signal ? { signal } : {}),
        })
      } catch (error) {
        return {
          status: 'failed',
          capability,
          reason: 'runtime-failed',
          message: messageOf(error),
        }
      }

      if (outcome === 'unavailable') {
        return {
          status: 'approval-required',
          capability,
          message: `Human approval is required for ${id}, but no approval answerer is available.`,
        }
      }

      if (outcome !== 'allowed-once') {
        return {
          status: 'denied',
          capability,
          reason: outcome === 'cancelled' ? 'approval-cancelled' : 'approval-rejected',
          message: outcome === 'rejected'
            ? `Human approval was rejected for capability ${id}.`
            : `Approval for capability ${id} was cancelled.`,
        }
      }
      // approved once → fall through to activation
    }

    try {
      const runtime = this.runtimes[capability.kind]
      const result = await runtime.activate(agent, id, signal)
      const next = (await this.get(agent, id)) ?? capability
      return {
        status: 'granted',
        capability: next,
        runtimeStatus: result.status,
        ...(result.message ? { message: result.message } : {}),
      }
    } catch (error) {
      return {
        status: 'failed',
        capability,
        reason: 'activation-failed',
        message: messageOf(error),
      }
    }
  }

  private async doRelease(agent: Agent, id: string): Promise<CapabilityReleaseDecision> {
    const capability = await this.get(agent, id)
    if (!capability) {
      return {
        status: 'unavailable',
        id,
        message: `Capability ${id} is not defined in this DSH agent session.`,
      }
    }

    if (decideRelease(capability.mode) === 'retain') {
      return {
        status: 'retained',
        capability,
        reason: 'human-pinned-on',
        message: `Capability ${id} is pinned on by human policy and cannot be released by the model.`,
      }
    }

    let result: Awaited<ReturnType<CapabilityRuntime['deactivate']>>
    try {
      result = await this.runtimes[capability.kind].deactivate(agent, id)
    } catch (error) {
      const next = (await this.get(agent, id)) ?? capability
      return { status: 'failed', capability: next, reason: 'runtime-failed', message: messageOf(error) }
    }
    if (!result.ok) {
      const next = (await this.get(agent, id)) ?? capability
      // Stopping an already-stopped capability is idempotent from the governor's perspective.
      if (next.state === 'inactive') {
        return { status: 'released', capability: next }
      }
      return { status: 'failed', capability: next, reason: 'runtime-failed', message: result.message }
    }

    return {
      status: 'released',
      capability: (await this.get(agent, id)) ?? { ...capability, state: 'inactive' },
    }
  }

  private async doSetMode(agent: Agent, id: string, mode: CapabilityMode): Promise<CapabilityView> {
    const capability = await this.get(agent, id)
    if (!capability) throw new Error(`Unknown capability: ${id}`)

    await this.policy.set(id, mode)

    // Human intent reconciles immediately at the hard edges.
    if (mode === 'off') {
      await this.runtimes[capability.kind].deactivate(agent, id)
    } else if (mode === 'on') {
      await this.runtimes[capability.kind].activate(agent, id)
    }

    const next = await this.get(agent, id)
    if (!next) throw new Error(`Capability disappeared while applying mode: ${id}`)
    return next
  }

  /**
   * Serialize same-capability operations (one chain per agent). Different
   * capabilities proceed independently; there is no global mutex.
   */
  private exclusive<T>(agent: Agent, id: string, fn: () => Promise<T>): Promise<T> {
    let byId = this.locks.get(agent)
    if (!byId) {
      byId = new Map()
      this.locks.set(agent, byId)
    }

    const previous = byId.get(id) ?? Promise.resolve()
    const run = previous.then(fn)
    const tail = run.catch(() => {})
    byId.set(id, tail)
    tail.finally(() => {
      if (byId!.get(id) === tail) byId!.delete(id)
    })

    return run
  }
}
