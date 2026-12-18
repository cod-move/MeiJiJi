import type { Role } from '@meijiji/sdk'
import type { CoreLogger } from './logger.ts'

export interface CommandEntry {
  name: string
  pluginId: string
  description?: string
  role: Role
}

export const CORE_PLUGIN_ID = 'core'

/** 记录所有命令，用于 /help 和 setMyCommands */
export class CommandRegistry {
  private readonly entries = new Map<string, CommandEntry>()

  constructor(private readonly logger: CoreLogger) {}

  add(entry: CommandEntry): void {
    const name = entry.name.toLowerCase()
    const existing = this.entries.get(name)
    if (existing) {
      this.logger.warn(
        `命令 /${name} 被插件 ${existing.pluginId} 和 ${entry.pluginId} 重复注册，先处理到的插件生效`,
      )
      return
    }
    this.entries.set(name, { ...entry, name })
  }

  list(): CommandEntry[] {
    return [...this.entries.values()]
  }
}
