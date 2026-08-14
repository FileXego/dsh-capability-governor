import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CordisDynamicPluginId } from '@deepseek-ai/dsh-cordis-host-runner'
import type {
  DynamicCordisInventoryPackage,
  DynamicCordisInventoryRow,
} from '@deepseek-ai/dsh-cordis-host-runner/types'
import { buildDescriptor, parseExplicitCapabilities } from './discovery.js'
import type {
  CapabilityDescriptor,
  CapabilityRuntime,
  ExplicitCapability,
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
    kind: 'dynamic-cordis',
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

/** The subset of a Loader `Entry` the profile adapter reads. */
interface LoaderEntryShape {
  readonly disabled: boolean
  readonly options: {
    readonly id: string
    readonly name?: string
    readonly group?: boolean | null
    readonly config?: unknown
  }
  readonly fiber?: { readonly state: number }
}

// Cordis Fiber state enum, mirrored from dsh-host-plugin-inventory.
const FIBER_ACTIVE = 2
const FIBER_FAILED = 3

function stateFromEntry(entry: LoaderEntryShape): RuntimeState {
  if (entry.disabled) return 'inactive'
  const fiber = entry.fiber
  if (fiber === undefined) return 'inactive'
  if (fiber.state === FIBER_ACTIVE) return 'active'
  if (fiber.state === FIBER_FAILED) return 'failed'
  return 'starting'
}

function loaderEntries(ctx: Context): LoaderEntryShape[] {
  const loader = ctx.get('loader') as { entries(): Iterable<LoaderEntryShape> } | undefined
  if (!loader) return []

  const result: LoaderEntryShape[] = []
  for (const entry of loader.entries()) {
    if (entry.options.group) continue
    result.push(entry)
  }
  return result
}

function explicitCapabilitiesOf(entry: LoaderEntryShape): ExplicitCapability[] {
  const config = entry.options.config as Record<string, unknown> | undefined
  return parseExplicitCapabilities(config?.capabilities)
}

/**
 * Adapter over composition-managed (profile-installed) plugins. A profile
 * plugin opts into governance by declaring `config.capabilities`; each declared
 * capability gets a stable id. Providers stay loaded for the process lifetime,
 * so release records intent only — it never unloads a profile plugin.
 */
export class ProfileRuntime implements CapabilityRuntime {
  constructor(private readonly ctx: Context) {}

  #entries(): LoaderEntryShape[] {
    return loaderEntries(this.ctx)
  }

  #capabilityOf(id: string): { entry: LoaderEntryShape; capability: ExplicitCapability } | undefined {
    for (const entry of this.#entries()) {
      const capability = explicitCapabilitiesOf(entry).find((item) => item.id === id)
      if (capability) return { entry, capability }
    }
    return undefined
  }

  #descriptorFrom(entry: LoaderEntryShape, capability: ExplicitCapability): CapabilityDescriptor {
    return buildDescriptor({
      id: capability.id,
      pluginId: entry.options.id,
      kind: 'profile',
      title: capability.title ?? entry.options.id,
      description: capability.description ?? `Profile capability provided by ${entry.options.name ?? entry.options.id}.`,
      ...(capability.risk ? { risk: capability.risk } : {}),
    })
  }

  async list(_agent: Agent): Promise<CapabilityDescriptor[]> {
    const descriptors: CapabilityDescriptor[] = []
    for (const entry of this.#entries()) {
      for (const capability of explicitCapabilitiesOf(entry)) {
        descriptors.push(this.#descriptorFrom(entry, capability))
      }
    }
    return descriptors
  }

  async get(_agent: Agent, id: string): Promise<CapabilityDescriptor | undefined> {
    const found = this.#capabilityOf(id)
    return found ? this.#descriptorFrom(found.entry, found.capability) : undefined
  }

  async state(_agent: Agent, id: string): Promise<RuntimeState> {
    const found = this.#capabilityOf(id)
    return found ? stateFromEntry(found.entry) : 'inactive'
  }

  async activate(
    _agent: Agent,
    id: string,
  ): Promise<{ status: 'already-active' | 'starting' | 'running' | 'awaiting-approval'; message?: string }> {
    const found = this.#capabilityOf(id)
    if (!found) throw new Error(`Unknown profile capability: ${id}`)
    if (found.entry.disabled) {
      throw new Error(`Profile plugin ${found.entry.options.id} is disabled in the composition; enable it in the profile patch.`)
    }
    const state = stateFromEntry(found.entry)
    return state === 'active' ? { status: 'already-active' } : { status: 'starting' }
  }

  async deactivate(_agent: Agent, id: string): Promise<{ ok: true } | { ok: false; message: string }> {
    if (!this.#capabilityOf(id)) return { ok: false, message: `Unknown profile capability: ${id}` }
    // Profile providers are composition-managed; release is intent-only.
    return { ok: true }
  }
}
