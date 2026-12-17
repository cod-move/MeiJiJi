/** 后台接口（/admin/api）的类型和调用 */

export interface SessionUser {
  id: number
  name: string
  superuser: boolean
}

export interface SiteInfo {
  name: string
}
export interface SessionInfo {
  user: SessionUser | null
  site: SiteInfo
  login: { widget: { botId: number; username: string } | null; bots: string[] }
}

export interface BotInfo {
  id: string
  userId?: number
  username?: string
  name: string
}

export interface KnownChat {
  id: number
  type: 'group' | 'supergroup' | 'channel'
  title: string
  username?: string
  seenAt: number
}

export interface PluginItem {
  id: string
  name: string
  description: string
  version: string
  configurable: boolean
  inScope: boolean
  /** 全局时为 null */
  enabled: boolean | null
}

export interface ConfigField {
  key: string
  type?: string | string[]
  enum?: unknown[]
  description?: string
  default?: unknown
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
}

export interface ConfigView {
  fields: ConfigField[]
  values: Record<string, unknown>
  overridden: string[]
  inherited: Record<string, unknown>
}

export interface Overview {
  bot: BotInfo
  mode: 'webhook' | 'polling'
  startedAt: number | null
  chats: number
  plugins: Array<{ id: string; name: string; version: string }>
  ai: { available: boolean; model: string | null }
}

export interface InstalledPlugin {
  id: string
  name: string
  version: string
  description: string
  scope: string[] | null
  /** 从 npm 安装时的包名；仓库自带的插件为 null */
  package: string | null
}

export interface PluginList {
  plugins: InstalledPlugin[]
  /** 是否允许搜索 npm */
  search: boolean
  keyword: string
}

export interface MarketItem {
  name: string
  version: string
  description: string
  keywords: string[]
  date?: string
  publisher?: string
  links: { npm?: string; homepage?: string; repository?: string }
  installed: boolean
}

export interface MarketResult {
  total: number
  items: MarketItem[]
}

export interface DataColumn {
  key: string
  label: string
  type: 'text' | 'number' | 'time'
}
export interface DataViewInfo {
  plugin: string
  pluginName: string
  id: string
  title: string
  columns: DataColumn[]
  removable: boolean
  removeConfirm: string | null
}
export interface DataItem {
  key: string
  values: Record<string, string | number | null>
}
export interface DataPage {
  items: DataItem[]
  total: number
  offset: number
  limit: number
}
export interface AuditEntry {
  id: string
  at: number
  action: string
  source: string
  actor: { id: number; name: string } | null
  target: { id: number; name: string } | null
  detail: Record<string, unknown>
}
export interface AuditPage {
  chat: KnownChat
  /** 存储不支持 SQL 时为 false，不记录日志 */
  enabled: boolean
  entries: AuditEntry[]
  next: string | null
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly data: Record<string, unknown>,
  ) {
    super(code)
  }
}

/** 会话过期时调用（跳转到登录页） */
let onUnauthorized: (() => void) | undefined
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/admin/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    if (res.status === 401) onUnauthorized?.()
    throw new ApiError(res.status, typeof data.error === 'string' ? data.error : 'failed', data)
  }
  return data as T
}

const enc = encodeURIComponent
const scopePath = (bot: string, scope: string) => `/bots/${enc(bot)}/scopes/${enc(scope)}`

export const api = {
  session: () => request<SessionInfo>('GET', '/session'),
  loginWithToken: (token: string) => request<{ user: SessionUser }>('POST', '/login/token', { token }),
  loginWithWidget: (data: TelegramLoginUser) => request<{ user: SessionUser }>('POST', '/login/widget', data),
  logout: () => request<{ ok: true }>('POST', '/logout', {}),
  bots: () => request<{ bots: BotInfo[] }>('GET', '/bots'),
  setSiteName: (name: string) => request<{ site: SiteInfo }>('PUT', '/site', { name }),
  overview: (bot: string) => request<Overview>('GET', `/bots/${enc(bot)}/overview`),
  installedPlugins: () => request<PluginList>('GET', '/plugins'),
  market: (q: string, from = 0) =>
    request<MarketResult>('GET', `/market?${new URLSearchParams({ q, from: String(from) })}`),
  chats: (bot: string) => request<{ chats: KnownChat[] }>('GET', `/bots/${enc(bot)}/chats`),
  plugins: (bot: string, scope: string) =>
    request<{ chat: KnownChat | null; plugins: PluginItem[] }>('GET', `${scopePath(bot, scope)}/plugins`),
  setEnabled: (bot: string, scope: string, plugin: string, enabled: boolean) =>
    request<{ enabled: boolean }>('PUT', `${scopePath(bot, scope)}/plugins/${enc(plugin)}/enabled`, {
      enabled,
    }),
  config: (bot: string, scope: string, plugin: string) =>
    request<ConfigView>('GET', `${scopePath(bot, scope)}/plugins/${enc(plugin)}/config`),
  updateConfig: (bot: string, scope: string, plugin: string, set: Record<string, unknown>, unset: string[]) =>
    request<ConfigView>('PATCH', `${scopePath(bot, scope)}/plugins/${enc(plugin)}/config`, { set, unset }),
  dataViews: (bot: string, scope: string) =>
    request<{ chat: KnownChat; views: DataViewInfo[] }>('GET', `${scopePath(bot, scope)}/data`),
  dataPage: (
    bot: string,
    scope: string,
    plugin: string,
    view: string,
    offset: number,
    limit: number,
    q: string,
  ) =>
    request<DataPage>(
      'GET',
      `${scopePath(bot, scope)}/data/${enc(plugin)}/${enc(view)}?${new URLSearchParams({ offset: String(offset), limit: String(limit), q })}`,
    ),
  removeData: (bot: string, scope: string, plugin: string, view: string, key: string) =>
    request<{ removed: boolean }>(
      'POST',
      `${scopePath(bot, scope)}/data/${enc(plugin)}/${enc(view)}/remove`,
      { key },
    ),
  audit: (bot: string, scope: string, cursor: string | null, action: string) => {
    const params = new URLSearchParams()
    if (cursor) params.set('cursor', cursor)
    if (action) params.set('action', action)
    return request<AuditPage>('GET', `${scopePath(bot, scope)}/audit?${params}`)
  },
}
