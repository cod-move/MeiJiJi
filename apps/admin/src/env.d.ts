/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent<object, object, unknown>
  export default component
}

/** telegram-widget.js 提供的登录接口 */
interface TelegramLoginUser {
  id: number
  first_name: string
  last_name?: string
  username?: string
  photo_url?: string
  auth_date: number
  hash: string
}

interface Window {
  Telegram?: {
    Login: {
      auth(
        options: { bot_id: number; request_access?: boolean; lang?: string },
        callback: (user: TelegramLoginUser | false) => void,
      ): void
    }
  }
}
