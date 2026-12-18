import admin from '@meijiji/plugin-admin'
import aiChat from '@meijiji/plugin-ai-chat'
import antispam from '@meijiji/plugin-antispam'
import captcha from '@meijiji/plugin-captcha'
import channelScheduler from '@meijiji/plugin-channel-scheduler'
import checkin from '@meijiji/plugin-checkin'
import federation from '@meijiji/plugin-federation'
import filters from '@meijiji/plugin-filters'
import giveaway from '@meijiji/plugin-giveaway'
import logger from '@meijiji/plugin-logger'
import notes from '@meijiji/plugin-notes'
import paidGroup from '@meijiji/plugin-paid-group'
import rss from '@meijiji/plugin-rss'
import support from '@meijiji/plugin-support'
import webhookRelay from '@meijiji/plugin-webhook-relay'
import welcome from '@meijiji/plugin-welcome'
import type { AnyPlugin } from '@meijiji/sdk'

/**
 * 要加载的插件列表（处理顺序由各插件的 priority 决定，与这里的顺序无关）。新增插件：
 * 1. 在 plugins/ 下新建插件包（或从 npm 安装第三方插件）
 * 2. 加到 apps/server/package.json 的 dependencies
 * 3. 在这里 import 并加入数组
 */
export const plugins: AnyPlugin[] = [
  captcha,
  antispam,
  admin,
  welcome,
  filters,
  notes,
  logger,
  checkin,
  support,
  webhookRelay,
  rss,
  channelScheduler,
  aiChat,
  giveaway,
  paidGroup,
  federation,
]
