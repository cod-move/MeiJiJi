import admin from '@tgp/plugin-admin'
import aiChat from '@tgp/plugin-ai-chat'
import antispam from '@tgp/plugin-antispam'
import captcha from '@tgp/plugin-captcha'
import channelScheduler from '@tgp/plugin-channel-scheduler'
import checkin from '@tgp/plugin-checkin'
import federation from '@tgp/plugin-federation'
import filters from '@tgp/plugin-filters'
import giveaway from '@tgp/plugin-giveaway'
import logger from '@tgp/plugin-logger'
import notes from '@tgp/plugin-notes'
import paidGroup from '@tgp/plugin-paid-group'
import rss from '@tgp/plugin-rss'
import support from '@tgp/plugin-support'
import webhookRelay from '@tgp/plugin-webhook-relay'
import welcome from '@tgp/plugin-welcome'
import type { AnyPlugin } from '@tgp/sdk'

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
