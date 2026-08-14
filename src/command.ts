import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityMode } from './types.js'

const MODES = new Set<CapabilityMode>(['off', 'ask', 'auto', 'on'])

function formatCapability(item: {
  id: string
  title: string
  description: string
  risk: string
  mode: string
  state: string
}): string {
  return `${item.id}  [${item.mode}/${item.state}/${item.risk}]  ${item.title}\n  ${item.description}`
}

export function registerCapabilityCommand(ctx: Context): void {
  ctx.commands.register({
    name: 'capability',
    description: 'List capabilities or set human policy: /capability <id> <off|ask|auto|on>',
    input: { hint: '[id] [off|ask|auto|on]' },
    async handler({ agent, rawInput }) {
      const tokens = rawInput.trim().split(/\s+/).filter(Boolean)

      if (tokens.length === 0 || tokens[0] === 'list') {
        const items = await ctx.capabilityGovernor.list(agent)
        if (items.length === 0) {
          return { kind: 'success', text: 'No dynamic Cordis capabilities are currently defined for this agent session.' }
        }
        return {
          kind: 'success',
          text: items.map(formatCapability).join('\n\n'),
        }
      }

      const id = tokens[0]!
      const requestedMode = tokens[1]

      if (!requestedMode) {
        const item = await ctx.capabilityGovernor.get(agent, id)
        if (!item) return { kind: 'error', text: `Unknown capability: ${id}` }
        return { kind: 'success', text: formatCapability(item) }
      }

      if (!MODES.has(requestedMode as CapabilityMode)) {
        return {
          kind: 'error',
          text: `Invalid mode: ${requestedMode}. Use one of: off, ask, auto, on.`,
        }
      }

      try {
        const next = await ctx.capabilityGovernor.setMode(agent, id, requestedMode as CapabilityMode)
        return {
          kind: 'success',
          text: `${id}: mode=${next.mode}, runtime=${next.state}`,
        }
      } catch (error) {
        return {
          kind: 'error',
          text: error instanceof Error ? error.message : String(error),
        }
      }
    },
  })
}
