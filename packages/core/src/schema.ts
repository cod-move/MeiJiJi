import { type AnyPlugin, describeRich, toRichMessage, z } from '@meijiji/sdk'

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
  /** 后台用的编辑器，例如 rich-message（富内容消息） */
  widget?: string
  /** 可选值的显示文字（enum 字段） */
  labels?: Record<string, string>
}

/** 后台表单里的一个字段 */
export interface FormField extends JsonSchemaProp {
  key: string
}

const schemaCache = new WeakMap<object, Record<string, JsonSchemaProp>>()

/**
 * 把插件的 Zod 配置 Schema 转成 JSON Schema，取出每个配置项的类型、可选值和说明。
 * /config、/settings 菜单和以后的 Web 后台都用这份数据。
 */
export function describeSchema(plugin: AnyPlugin): Record<string, JsonSchemaProp> {
  return plugin.config ? describeObject(plugin.config) : {}
}

/** 任意 Zod 对象 Schema 的字段说明（插件配置、数据视图的表单） */
export function describeObject(schema: z.ZodObject): Record<string, JsonSchemaProp> {
  let props = schemaCache.get(schema)
  if (!props) {
    const json = z.toJSONSchema(schema, { unrepresentable: 'any' }) as {
      properties?: Record<string, JsonSchemaProp>
    }
    props = json.properties ?? {}
    schemaCache.set(schema, props)
  }
  return props
}

/** 给后台用的字段列表 */
export function formFields(props: Record<string, JsonSchemaProp>): FormField[] {
  return Object.entries(props).map(([key, p]) => ({
    key,
    type: p.type,
    enum: p.enum,
    description: p.description,
    default: p.default,
    minimum: p.minimum,
    maximum: p.maximum,
    minLength: p.minLength,
    maxLength: p.maxLength,
    widget: p.widget,
    labels: p.labels,
  }))
}

export const isRichField = (prop: JsonSchemaProp | undefined): boolean => prop?.widget === 'rich-message'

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
export function formatValue(value: unknown, max = 24, prop?: JsonSchemaProp): string {
  if (value === undefined) return '（未设置）'
  if (isRichField(prop)) {
    const text = describeRich(toRichMessage(value)) || '（空）'
    return text.length > max ? `${text.slice(0, max - 1)}…` : text
  }
  if (typeof value === 'boolean') return value ? '✅' : '❌'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
