import type { Clock } from '../kv.ts'
import type { Storage } from '../storage/types.ts'

/** 没有设置过时显示的平台名称 */
export const DEFAULT_SITE_NAME = 'MeiJiJi'
export const SITE_NAME_MAX_LENGTH = 32

export interface SiteInfo {
  /** 平台名称：后台页头、浏览器标题、登录页都用它 */
  name: string
}

const NS = 'platform'
const KEY = 'site'

/** 平台级的显示设置，存在数据库里，由超管在 Web 后台修改；多实例共享 */
export class SiteSettings {
  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly defaultName = DEFAULT_SITE_NAME,
  ) {}

  async get(): Promise<SiteInfo> {
    const stored = (await this.storage.kvGet(NS, KEY, this.clock())) as Partial<SiteInfo> | undefined
    return { name: typeof stored?.name === 'string' && stored.name ? stored.name : this.defaultName }
  }

  /** 修改名称；空字符串恢复默认。名称不合法时抛出 RangeError */
  async setName(input: string): Promise<SiteInfo> {
    const name = normalizeSiteName(input)
    if (name === '') await this.storage.kvDelete(NS, KEY)
    else await this.storage.kvSet(NS, KEY, { name }, null)
    return this.get()
  }
}

/** 去掉首尾空白，把连续空白合成一个空格；检查长度和控制字符 */
export function normalizeSiteName(input: string): string {
  const name = input.trim().replace(/\s+/g, ' ')
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 就是要拒绝控制字符
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new RangeError('名称不能包含控制字符')
  if ([...name].length > SITE_NAME_MAX_LENGTH) throw new RangeError(`名称最多 ${SITE_NAME_MAX_LENGTH} 个字符`)
  return name
}
