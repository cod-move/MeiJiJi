import { type AnyPlugin, ConfigValidationError, type Role, type TgpContext, z } from '@tgp/sdk'
import { type CommandContext, Composer } from 'grammy'
import { CORE_PLUGIN_ID, type CommandRegistry } from './commands'
import type { ConfigService } from './config'
import { roleKey, type Translate } from './i18n'
import type { PluginStateService } from './plugin-state'
import { RoleResolver } from './roles'

export interface BuiltinDeps {
  botId: string
  plugins: readonly AnyPlugin[]
  commands: CommandRegistry
  config: ConfigService
  pluginState: PluginStateService
  t: Translate
  /** 插件是否在 ctx 所在的聊天中生效 */
  isActive(plugin: AnyPlugin, ctx: TgpContext): Promise<boolean>
}

type Handler = (ctx: CommandContext<TgpContext>) => unknown

/** 平台内置命令：/help /plugins /enable /disable /config /set /setglobal */
export function createBuiltinComposer(deps: BuiltinDeps): Composer<TgpContext> {
  const { botId, plugins, commands, config, pluginState, t } = deps
  const composer = new Composer<TgpContext>()
  const findPlugin = (id: string) => plugins.find((p) => p.id === id)

  const register = (name: string, role: Role, handler: Handler) => {
    commands.add({
      name,
      pluginId: CORE_PLUGIN_ID,
      role,
      description: t(`cmd.${name}` as Parameters<Translate>[0]),
    })
    composer.command(name, async (ctx) => {
      if (!(await ctx.tgp.hasRole(role))) {
        await ctx.reply(t('error.noPermission', { role: t(roleKey(role)) }))
        return
      }
      await handler(ctx)
    })
  }

  register('help', 'user', async (ctx) => {
    const role = await ctx.tgp.getRole()
    const lines: string[] = []
    for (const entry of commands.list()) {
      if (!entry.description || !RoleResolver.atLeast(role, entry.role)) continue
      if (entry.pluginId !== CORE_PLUGIN_ID) {
        const plugin = findPlugin(entry.pluginId)
        if (!plugin || !(await deps.isActive(plugin, ctx))) continue
      }
      lines.push(`/${entry.name} — ${entry.description}`)
    }
    await ctx.reply(lines.length ? `${t('help.title')}\n${lines.join('\n')}` : t('help.empty'))
  })

  register('plugins', 'user', async (ctx) => {
    const lines = await Promise.all(
      plugins.map(async (p) => {
        const inScope = !p.scope || p.scope.includes(ctx.chat.type)
        const icon = !inScope ? '➖' : (await deps.isActive(p, ctx)) ? '✅' : '⛔'
        const title = p.name ? `${p.id}（${p.name}）` : p.id
        return `${icon} ${title} v${p.version}${p.description ? `\n    ${p.description}` : ''}`
      }),
    )
    await ctx.reply(`${t('plugins.title')}\n${lines.join('\n')}`)
  })

  for (const [command, enabled] of [
    ['enable', true],
    ['disable', false],
  ] as const) {
    register(command, 'admin', async (ctx) => {
      const id = ctx.match.trim()
      if (!id) return ctx.reply(t('plugins.usage', { command }))
      const plugin = findPlugin(id)
      if (!plugin) return ctx.reply(t('plugins.unknown', { id }))
      if (plugin.scope && !plugin.scope.includes(ctx.chat.type)) {
        return ctx.reply(t('plugins.notInScope', { id }))
      }
      await pluginState.setEnabled(botId, plugin.id, ctx.chat.id, enabled)
      await ctx.reply(t(enabled ? 'plugins.enabled' : 'plugins.disabled', { id }))
    })
  }

  register('config', 'admin', async (ctx) => {
    const id = ctx.match.trim()
    if (!id) return ctx.reply(t('plugins.usage', { command: 'config' }))
    const plugin = findPlugin(id)
    if (!plugin) return ctx.reply(t('plugins.unknown', { id }))
    if (!plugin.config) return ctx.reply(t('config.none', { id }))
    const values = await config.resolve(botId, plugin, ctx.chat.id)
    const props = describeSchema(plugin)
    const lines = Object.entries(props).map(([key, prop]) => {
      const desc = prop.description ? `\n    ${prop.description}` : ''
      return `${key} = ${JSON.stringify(values[key])}${desc}`
    })
    await ctx.reply(`${t('config.title', { id })}\n${lines.join('\n')}`)
  })

  const setHandler =
    (command: 'set' | 'setglobal'): Handler =>
    async (ctx) => {
      const match = /^(\S+)\s+(\S+)\s+([\s\S]+)$/.exec(ctx.match.trim())
      if (!match) return ctx.reply(t('config.usage', { command }))
      const [, id = '', key = '', rawValue = ''] = match
      const plugin = findPlugin(id)
      if (!plugin) return ctx.reply(t('plugins.unknown', { id }))
      if (!plugin.config) return ctx.reply(t('config.none', { id }))
      const prop = describeSchema(plugin)[key]
      if (!prop) return ctx.reply(t('config.unknownKey', { id, key }))

      const value = coerceValue(rawValue, prop)
      try {
        const chatId = command === 'set' ? ctx.chat.id : null
        const saved = await config.patch(botId, plugin, chatId, { [key]: value })
        await ctx.reply(t('config.saved', { key, value: JSON.stringify(saved[key]) }))
      } catch (err) {
        if (err instanceof ConfigValidationError)
          return ctx.reply(t('config.invalid', { error: err.message }))
        throw err
      }
    }

  register('set', 'admin', setHandler('set'))
  register('setglobal', 'superuser', setHandler('setglobal'))

  return composer
}

interface JsonSchemaProp {
  type?: string | string[]
  description?: string
}

const schemaCache = new WeakMap<object, Record<string, JsonSchemaProp>>()

/** 把 Zod Schema 转成 JSON Schema，取出每个配置项的类型和说明（同一份数据以后也给 Web 后台用） */
export function describeSchema(plugin: AnyPlugin): Record<string, JsonSchemaProp> {
  if (!plugin.config) return {}
  let props = schemaCache.get(plugin.config)
  if (!props) {
    const json = z.toJSONSchema(plugin.config, { unrepresentable: 'any' }) as {
      properties?: Record<string, JsonSchemaProp>
    }
    props = json.properties ?? {}
    schemaCache.set(plugin.config, props)
  }
  return props
}

/** 字符串类型的配置项直接用原文；其他类型先尝试按 JSON 解析（数字、布尔、数组等） */
function coerceValue(raw: string, prop: JsonSchemaProp): unknown {
  const types = Array.isArray(prop.type) ? prop.type : [prop.type]
  if (types.includes('string') && types.length === 1) return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}
