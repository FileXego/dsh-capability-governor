import type { Context } from '@deepseek-ai/cordis'
import { settingsNamespace, type SettingsProvider } from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import type { CapabilityPolicyStore } from './policy.js'

const MODE_SCHEMA = z.dict(z.union([
  z.const('off'),
  z.const('ask'),
  z.const('auto'),
  z.const('on'),
]))

/**
 * Persist human intent through the official `ctx.settings` seam when one is
 * mounted. Persistence is an enhancement: without a settings service the
 * governor stays fully functional with in-memory intent only.
 */
export function bindSettings(ctx: Context, policy: CapabilityPolicyStore): void {
  try {
    const settings = ctx.get('settings') as SettingsProvider | undefined
    if (!settings) return

    const scope = settings.register(settingsNamespace('capability-governor'), MODE_SCHEMA)
    policy.load(scope.get() ?? {})
    policy.attach((id, mode) => scope.update({ [id]: mode }))
  } catch {
    // Never let optional persistence break capability governance itself.
  }
}
