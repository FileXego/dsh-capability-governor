import type { Agent } from '@deepseek-ai/dsh-agent'

export type CapabilityMode = 'off' | 'ask' | 'auto' | 'on'

export type RuntimeState =
  | 'inactive'
  | 'starting'
  | 'active'
  | 'stopping'
  | 'failed'

export type CapabilityRisk = 'read' | 'local-write' | 'external-write'

/** Which provider runtime a capability's lifecycle belongs to. */
export type CapabilityKind = 'dynamic-cordis' | 'profile'

export function isCapabilityMode(value: unknown): value is CapabilityMode {
  return value === 'off' || value === 'ask' || value === 'auto' || value === 'on'
}

export function isCapabilityRisk(value: unknown): value is CapabilityRisk {
  return value === 'read' || value === 'local-write' || value === 'external-write'
}

/**
 * The model-facing description of one capability. `id` is the stable governor
 * handle (a plugin-declared id, or the provider id); `pluginId` names the
 * provider; `kind` selects the runtime adapter.
 */
export interface CapabilityDescriptor {
  id: string
  pluginId: string
  kind: CapabilityKind
  title: string
  description: string
  risk: CapabilityRisk
  tags: readonly string[]
}

/** Explicit capability metadata a plugin may declare (Discovery level 1). */
export interface ExplicitCapability {
  id: string
  title?: string
  description?: string
  risk?: CapabilityRisk
}

export interface CapabilityView extends CapabilityDescriptor {
  mode: CapabilityMode
  state: RuntimeState
}

export type CapabilityActor = 'human' | 'model'

export type CapabilityRequestDecision =
  | {
      status: 'granted'
      capability: CapabilityView
      runtimeStatus: 'already-active' | 'starting' | 'running' | 'awaiting-approval'
    }
  | {
      status: 'approval-required'
      capability: CapabilityView
      message: string
    }
  | {
      status: 'denied'
      capability: CapabilityView
      reason: 'human-policy-off' | 'approval-rejected'
      message: string
    }
  | {
      status: 'unavailable'
      id: string
      message: string
    }
  | {
      status: 'failed'
      capability: CapabilityView
      reason: 'activation-failed' | 'runtime-failed'
      message: string
    }

export type CapabilityReleaseDecision =
  | {
      status: 'released'
      capability: CapabilityView
    }
  | {
      status: 'retained'
      capability: CapabilityView
      reason: 'human-pinned-on'
      message: string
    }
  | {
      status: 'unavailable'
      id: string
      message: string
    }
  | {
      status: 'failed'
      capability: CapabilityView
      reason: 'runtime-failed'
      message: string
    }

/**
 * The runtime seam the governor drives. `DynamicCordisRuntime` and
 * `ProfileRuntime` are the DSH implementations; tests substitute fakes.
 */
export interface CapabilityRuntime {
  list(agent: Agent): Promise<CapabilityDescriptor[]>
  get(agent: Agent, id: string): Promise<CapabilityDescriptor | undefined>
  state(agent: Agent, id: string): Promise<RuntimeState>
  activate(
    agent: Agent,
    id: string,
    signal?: AbortSignal,
  ): Promise<{ status: 'already-active' | 'starting' | 'running' | 'awaiting-approval'; message?: string }>
  deactivate(agent: Agent, id: string): Promise<{ ok: true } | { ok: false; message: string }>
}

export interface CapabilityGovernorConfig {
  dynamicRuntime?: CapabilityRuntime
  profileRuntime?: CapabilityRuntime
}
