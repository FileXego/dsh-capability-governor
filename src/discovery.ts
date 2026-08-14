import type {
  CapabilityDescriptor,
  CapabilityKind,
  CapabilityRisk,
  ExplicitCapability,
} from './types.js'
import { isCapabilityRisk } from './types.js'

export interface DiscoveryInput {
  id: string
  pluginId: string
  kind: CapabilityKind
  title: string
  description: string
  /** Declared risk (Discovery level 1); omitted falls back to inference. */
  risk?: CapabilityRisk
}

const WRITE_HINT = /\b(write|update|delete|remove|create|set|push|publish|deploy|install|uninstall|exec|run|stop|start|kill|edit|patch|post|put|send|grant|revoke)\b/
const EXTERNAL_HINT = /\b(github|gitlab|git|remote|http|https|api|web|network|database|db|browser|cloud|publish|deploy|push|fetch|search|email|slack|discord|notion|jira)\b/

/**
 * Structural risk inference (Discovery level 2). It only feeds the descriptor;
 * explicit metadata always wins.
 */
export function inferRisk(text: string): CapabilityRisk {
  const haystack = text.toLowerCase()
  if (!WRITE_HINT.test(haystack)) return 'read'
  return EXTERNAL_HINT.test(haystack) ? 'external-write' : 'local-write'
}

export function inferTags(id: string): string[] {
  return [...new Set(id.toLowerCase().split(/[._\-\s/]+/).filter(Boolean))]
}

export function buildDescriptor(input: DiscoveryInput): CapabilityDescriptor {
  const description = input.description || `${input.title} capability.`
  const text = `${input.id} ${input.title} ${description}`
  return {
    id: input.id,
    pluginId: input.pluginId,
    kind: input.kind,
    title: input.title,
    description,
    risk: input.risk ?? inferRisk(text),
    tags: inferTags(input.id),
  }
}

/**
 * Parse a plugin's `config.capabilities` array (Discovery level 1). Invalid
 * entries are dropped rather than failing discovery.
 */
export function parseExplicitCapabilities(config: unknown): ExplicitCapability[] {
  if (!Array.isArray(config)) return []

  const result: ExplicitCapability[] = []
  for (const entry of config) {
    if (typeof entry !== 'object' || entry === null) continue
    const raw = entry as Record<string, unknown>
    if (typeof raw.id !== 'string' || raw.id.trim() === '') continue

    const capability: ExplicitCapability = { id: raw.id.trim() }
    if (typeof raw.title === 'string' && raw.title.trim() !== '') capability.title = raw.title.trim()
    if (typeof raw.description === 'string' && raw.description.trim() !== '') capability.description = raw.description.trim()
    if (isCapabilityRisk(raw.risk)) capability.risk = raw.risk
    result.push(capability)
  }
  return result
}
