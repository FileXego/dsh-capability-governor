import type { CapabilityMode } from './types.js'
import { isCapabilityMode } from './types.js'

export type RequestPolicyDecision = 'deny' | 'ask' | 'activate'
export type ReleasePolicyDecision = 'retain' | 'deactivate'

export function decideRequest(mode: CapabilityMode): RequestPolicyDecision {
  switch (mode) {
    case 'off':
      return 'deny'
    case 'ask':
      return 'ask'
    case 'auto':
    case 'on':
      return 'activate'
  }
}

export function decideRelease(mode: CapabilityMode): ReleasePolicyDecision {
  return mode === 'on' ? 'retain' : 'deactivate'
}

export type CapabilityModePersist = (id: string, mode: CapabilityMode) => Promise<void>

/**
 * Durable human intent (mode), keyed by capability id. It is deliberately
 * independent from runtime state: this Map holds what the human wants, never
 * what the runtime is currently doing.
 */
export class CapabilityPolicyStore {
  readonly #defaultMode: CapabilityMode
  readonly #modes = new Map<string, CapabilityMode>()
  #persist?: CapabilityModePersist

  constructor(defaultMode: CapabilityMode = 'ask') {
    this.#defaultMode = defaultMode
  }

  /** Attach a write-through backend (settings). */
  attach(persist: CapabilityModePersist): void {
    this.#persist = persist
  }

  /** Seed the store from a persisted snapshot, ignoring malformed values. */
  load(snapshot: Record<string, unknown>): void {
    for (const [id, value] of Object.entries(snapshot)) {
      if (isCapabilityMode(value)) this.#modes.set(id, value)
    }
  }

  get(id: string): CapabilityMode {
    return this.#modes.get(id) ?? this.#defaultMode
  }

  async set(id: string, mode: CapabilityMode): Promise<void> {
    this.#modes.set(id, mode)
    try {
      await this.#persist?.(id, mode)
    } catch {
      /* persistence is an enhancement; in-memory intent stands */
    }
  }
}
