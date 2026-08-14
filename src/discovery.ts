import type { CapabilityDescriptor, CapabilityRisk } from './types.js'

export interface DiscoveryInput {
  id: string
  pluginId: string
  title: string
  description: string
}

const WRITE_HINT = /\b(write|update|delete|remove|create|set|push|publish|deploy|install|uninstall|exec|run|stop|start|kill|edit|patch|post|put|send|grant|revoke)\b/
const EXTERNAL_HINT = /\b(github|gitlab|git|remote|http|https|api|web|network|database|db|browser|cloud|publish|deploy|push|fetch|search|email|slack|discord|notion|jira)\b/

/**
 * Structural risk inference. It only feeds the descriptor (future UI and
 * default policy); it never gates a decision by itself.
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
  return {
    id: input.id,
    pluginId: input.pluginId,
    title: input.title,
    description: input.description,
    risk: inferRisk(`${input.id} ${input.title} ${input.description}`),
    tags: inferTags(input.id),
  }
}
