import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JsonValue } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'

function requireAgent(exec: ToolExecution): Agent {
  if (exec.agent === undefined) {
    throw new Error('Capability governor tools require an Agent-backed session.')
  }
  return exec.agent
}

function jsonOutput() {
  return {
    schema: { type: 'json' as const },
    render: (_args: unknown, value: unknown) => [
      { type: 'text' as const, text: JSON.stringify(value, null, 2) },
    ],
  }
}

export function registerCapabilityTools(ctx: Context): void {
  ctx.tools.register(
    defineTool({
      name: 'capability_list',
      description:
        'List trusted, already-defined DSH capabilities available to this agent session. Use this when the task may benefit from a capability that is not currently active.',
      parameters: {
        query: {
          type: 'string',
          description: 'Optional plain-text filter over capability id, title, and purpose.',
        },
      },
      output: jsonOutput(),
      async execute(args, exec) {
        return await ctx.capabilityGovernor.list(requireAgent(exec), args.query) as unknown as JsonValue
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'capability_request',
      description:
        'Request an already-defined DSH capability for the current task. Human policy may deny it, require approval, or allow automatic activation.',
      parameters: {
        id: {
          type: 'string',
          required: true,
          description: 'Capability id returned by capability_list.',
        },
      },
      output: jsonOutput(),
      async execute(args, exec) {
        return await ctx.capabilityGovernor.request(requireAgent(exec), args.id, exec.signal) as unknown as JsonValue
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'capability_release',
      description:
        'Release a dynamically activated capability when it is no longer needed. A capability pinned on by the human will be retained.',
      parameters: {
        id: {
          type: 'string',
          required: true,
          description: 'Capability id returned by capability_list.',
        },
      },
      output: jsonOutput(),
      async execute(args, exec) {
        return await ctx.capabilityGovernor.release(requireAgent(exec), args.id) as unknown as JsonValue
      },
    }),
  )
}
