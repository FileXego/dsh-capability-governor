import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CordisDynamicPluginId } from '@deepseek-ai/dsh-cordis-host-runner'
import type {
  DynamicCordisInventoryPackage,
  DynamicCordisInventoryRow,
} from '@deepseek-ai/dsh-cordis-host-runner/types'
import { buildDescriptor } from './discovery.js'
import type {
  CapabilityDescriptor,
  CapabilityRuntime,
  RuntimeState,
} from './types.js'

function sameId(value: unknown, expected: string): boolean {
  return String(value) === expected
}

function packageFor(row: DynamicCordisInventoryRow): DynamicCordisInventoryPackage | undefined {
  const preferredId = row.activeRun?.packageId ?? row.currentPackageId ?? row.nextPackageId
  if (preferredId) {
    const preferred = row.packages.find((entry) => entry.packageId === preferredId)
    if (preferred) return preferred
  }
  return row.packages.at(-1)
}

function descriptorFrom(row: DynamicCordisInventoryRow): CapabilityDescriptor | undefined {
  const pkg = packageFor(row)
  if (!pkg) return undefined

  const id = String(row.pluginId)
  return buildDescriptor({
    id,
    pluginId: id,
    title: pkg.name || id,
    description: pkg.purpose || 'Dynamic Cordis capability.',
  })
}

function stateFrom(row: DynamicCordisInventoryRow): RuntimeState {
  const latest = row.latestRun
  const transitional = latest?.status === 'awaiting-approval'
    || latest?.status === 'starting-host'
    || latest?.status === 'client-pending'
    || latest?.status === 'waiting'

  // An update can fail while the previous package remains active. Only treat a
  // transition as "starting" when it belongs to the currently active package.
  if (row.activeRun) {
    if (transitional && latest?.packageId === row.activeRun.packageId) return 'starting'
    return 'active'
  }

  if (transitional) return 'starting'
  if (latest?.status === 'failed') return 'failed'
  return 'inactive'
}

/**
 * Thin adapter over the official DynamicCordisRunnerService. It neither
 * installs packages nor reimplements plugin lifecycle semantics.
 */
export class DynamicCordisRuntime implements CapabilityRuntime {
  constructor(private readonly ctx: Context) {}

  #rows(agent: Agent): DynamicCordisInventoryRow[] {
    const agentId = String(agent.session.id)
    return this.ctx.dynamicCordisRunner
      .inventory()
      .filter((row) => String(row.agentId) === agentId)
  }

  #row(agent: Agent, id: string): DynamicCordisInventoryRow | undefined {
    return this.#rows(agent).find((row) => sameId(row.pluginId, id))
  }

  async list(agent: Agent): Promise<CapabilityDescriptor[]> {
    return this.#rows(agent)
      .map(descriptorFrom)
      .filter((value): value is CapabilityDescriptor => value !== undefined)
  }

  async get(agent: Agent, id: string): Promise<CapabilityDescriptor | undefined> {
    const row = this.#row(agent, id)
    return row ? descriptorFrom(row) : undefined
  }

  async state(agent: Agent, id: string): Promise<RuntimeState> {
    const row = this.#row(agent, id)
    return row ? stateFrom(row) : 'inactive'
  }

  async activate(
    agent: Agent,
    id: string,
    signal?: AbortSignal,
  ): Promise<{ status: 'already-active' | 'starting' | 'running' | 'awaiting-approval'; message?: string }> {
    const row = this.#row(agent, id)
    if (!row) throw new Error(`Unknown dynamic Cordis plugin: ${id}`)
    if (row.activeRun) return { status: 'already-active' }

    const pkg = packageFor(row)
    if (!pkg) throw new Error(`Plugin ${id} has no runnable package version.`)

    const result = await this.ctx.dynamicCordisRunner.run(
      agent,
      CordisDynamicPluginId(id),
      pkg.packageId,
      'run',
      signal,
    )

    if (!result.ok) {
      throw new Error(result.message)
    }

    if (result.status === 'awaiting-approval') {
      return {
        status: 'awaiting-approval',
        message: 'DSH runtime approval is still required for this plugin run.',
      }
    }

    return { status: result.status }
  }

  async deactivate(agent: Agent, id: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const result = await this.ctx.dynamicCordisRunner.stop(agent, CordisDynamicPluginId(id))
    return result.ok ? { ok: true } : { ok: false, message: result.message }
  }
}
