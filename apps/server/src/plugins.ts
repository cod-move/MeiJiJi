import welcome from '@tgp/plugin-welcome'
import type { AnyPlugin } from '@tgp/sdk'

/**
 * 要加载的插件列表。新增插件：
 * 1. 在 plugins/ 下新建插件包（或从 npm 安装第三方插件）
 * 2. 加到 apps/server/package.json 的 dependencies
 * 3. 在这里 import 并加入数组
 */
export const plugins: AnyPlugin[] = [welcome]
