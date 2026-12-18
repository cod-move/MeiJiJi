import { computed, reactive } from 'vue'
import { api, type BotInfo, type SessionInfo, type SiteInfo } from './api'

/** 全局状态：当前登录的用户、可以登录的方式、Bot 列表 */
export const session = reactive({
  loaded: false,
  user: null as SessionInfo['user'],
  login: { widget: null, bots: [] } as SessionInfo['login'],
  bots: [] as BotInfo[],
  /** 平台名称，由超管在概览页修改 */
  site: { name: 'MeiJiJi' } as SiteInfo,
  /** 是否开启了套餐（SaaS 模式） */
  saas: { enabled: false },
})

export const isSuperuser = computed(() => session.user?.superuser ?? false)

export async function loadSession(): Promise<void> {
  const info = await api.session()
  session.user = info.user
  session.login = info.login
  session.site = info.site
  session.saas = info.saas ?? { enabled: false }
  session.bots = info.user ? (await api.bots()).bots : []
  session.loaded = true
}

export function clearSession(): void {
  session.user = null
  session.bots = []
}

export const botLabel = (bot: BotInfo) => (bot.username ? `@${bot.username}` : bot.name)
