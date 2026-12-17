/**
 * 管理操作事件：admin、captcha、antispam 等插件执行管理操作后，
 * 通过 events.emit(MODERATION_EVENT, payload) 广播，logger 等插件订阅后记录。
 * 第三方插件也可以发出或订阅这个事件。
 */
export const MODERATION_EVENT = 'moderation'

export type ModerationAction =
  | 'ban'
  | 'unban'
  | 'kick'
  | 'mute'
  | 'unmute'
  | 'warn'
  | 'unwarn'
  | 'delete'
  | 'captcha_pass'
  | 'captcha_fail'

export interface ModerationEvent {
  action: ModerationAction
  chatId: number
  chatTitle?: string
  target: { id: number; name: string }
  /** 操作人；自动操作（如反垃圾）为 null */
  by: { id: number; name: string } | null
  /** 发出事件的插件 ID */
  source: string
  reason?: string
  /** 限制时长（毫秒）；null 表示永久 */
  duration?: number | null
}
