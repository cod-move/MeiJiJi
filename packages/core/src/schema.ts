import { type AnyPlugin, z } from '@tgp/sdk'

/** JSON Schema 中平台用到的字段 */
export interface JsonSchemaProp {
  type?: string | string[]
  enum?: unknown[]
  description?: string
  default?: unknown
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
}

const schemaCache = new WeakMap<object, Record<string, JsonSchemaProp>>()

/**
 * 把插件的 Zod 配置 Schema 转成 JSON Schema，取出每个配置项的类型、可选值和说明。
 * /config、/settings 菜单和以后的 Web 后台都用这份数据。
 */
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
export function coerceValue(raw: string, prop: JsonSchemaProp): unknown {
  const types = Array.isArray(prop.type) ? prop.type : [prop.type]
  if (types.includes('string') && types.length === 1) return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** 配置值的简短显示形式，用在按钮上 */
export function formatValue(value: unknown, max = 24): string {
  if (value === undefined) return '（未设置）'
  if (typeof value === 'boolean') return value ? '✅' : '❌'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
