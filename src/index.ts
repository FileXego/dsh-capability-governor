import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-cordis-host-runner'
import type {} from '@deepseek-ai/dsh-tools'
import { registerCapabilityCommand } from './command.js'
import { CapabilityGovernorService } from './governor.js'
import { registerCapabilityTools } from './tools.js'

export const name = 'dsh-capability-governor'
export const inject = ['dynamicCordisRunner']

export function apply(ctx: Context): void {
  ctx.plugin(CapabilityGovernorService)

  // Model control plane. Reactive injection keeps registration lifecycle-owned.
  ctx.inject(['capabilityGovernor', 'tools'], (toolCtx) => {
    registerCapabilityTools(toolCtx)
  })

  // Human control plane. Commands are optional so headless hosts can still use the governor.
  ctx.inject(['capabilityGovernor', 'commands'], (commandCtx) => {
    registerCapabilityCommand(commandCtx)
  })
}

export * from './discovery.js'
export * from './governor.js'
export * from './policy.js'
export * from './runtime.js'
export * from './settings.js'
export * from './types.js'
