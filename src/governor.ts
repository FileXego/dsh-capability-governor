import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CapabilityPolicyStore, decideRelease, decideRequest } from './policy.js'
import { DynamicCordisRuntime } from './runtime.js'
import { bindSettings } from './settings.js'
import type {
  CapabilityGovernorConfig,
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
  private readonly runtime: CapabilityRuntime
  private readonly locks = new WeakMap<Agent, Map<string, Promise<unknown>>>()

  constructor(ctx: Context, config: CapabilityGovernorConfig = {}) {
    super(ctx, 'capabilityGovernor')
    this.runtime = config.runtime ?? new DynamicCordisRuntime(ctx)
    // Settings is optional and may mount after this service; bind reactively so
    // persisted intent hydrates whenever the settings seam appears.
    ctx.inject(['settings'], (settingsCtx) => {
      bindSettings(settingsCtx, this.policy)
    })
  }

  async list(agent: Agent, query?: string): Promise<CapabilityView[]> {
    const descriptors = await this.runtime.list(agent)
    const normalizedQuery = query?.trim().toLowerCase()

    const selected = normalizedQuery
      ? descriptors.filter((item) => {
          const haystack = `${item.id} ${item.title} ${item.description}`.toLowerCase()
          return haystack.includes(normalizedQuery)
        })
      : descriptors

    return Promise.all(
      selected.map(async (item) => ({
        ...item,
        mode: this.policy.get(item.id),
        state: await this.runtime.state(agent, item.id),
      })),
    )
  }

  async get(agent: Agent, id: string): Promise<CapabilityView | undefined> {
    const descriptor = await this.runtime.get(agent, id)
    if (!descriptor) return undefined

    return {
      ...descriptor,
      mode: this.policy.get(id),
      state: await this.runtime.state(agent, id),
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

  private async doRequest(agent: Agent, id: string, signal?: AbortSignal): Promise<CapabilityRequestDecision> {
    const capability = await this.get(agent, id)
    if (!capability) {
      return {
        status: 'unavailable',
        id,
        message: `Capability ${id} is not defined in this DSH agent session.`,
      }
    }

    switch (decideRequest(capability.mode)) {
      case 'deny':
        return {
          status: 'denied',
          capability,
          reason: 'human-policy-off',
          message: `Capability ${id} is disabled by human policy.`,
        }

      case 'ask':
        return {
          status: 'approval-required',
          capability,
          message: `Human approval is required. Run /capability ${id} auto for model-managed use, or /capability ${id} on to pin it on.`,
        }

      case 'activate':
        try {
          const result = await this.runtime.activate(agent, id, signal)
          const next = (await this.get(agent, id)) ?? capability
          return {
            status: 'granted',
            capability: next,
            runtimeStatus: result.status,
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

    const result = await this.runtime.deactivate(agent, id)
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
      await this.runtime.deactivate(agent, id)
    } else if (mode === 'on') {
      await this.runtime.activate(agent, id)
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
    const run = previous.then(fn, fn)
    const tail = run.catch(() => {})
    byId.set(id, tail)
    tail.finally(() => {
      if (byId!.get(id) === tail) byId!.delete(id)
    })

    return run
  }
}
