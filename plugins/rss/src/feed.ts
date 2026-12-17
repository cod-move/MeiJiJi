import { XMLParser } from 'fast-xml-parser'

export interface FeedItem {
  /** 用来判断是否推送过：guid / id，没有时用链接或标题 */
  id: string
  title: string
  link?: string
}

export interface Feed {
  title: string
  /** 按文档顺序（大多数源是最新的在前） */
  items: FeedItem[]
}

export class FeedParseError extends Error {
  override name = 'FeedParseError'
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  parseTagValue: false,
  htmlEntities: true,
  isArray: (name) => name === 'item' || name === 'entry' || name === 'link',
})

// biome-ignore lint/suspicious/noExplicitAny: XML 解析结果没有固定结构
type Node = any

/** 节点的文本：字符串，或者带属性节点的 #text；去掉 HTML 标签并合并空白 */
function text(node: Node): string {
  const raw = typeof node === 'string' ? node : typeof node?.['#text'] === 'string' ? node['#text'] : ''
  return raw
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const isWebUrl = (url: string) => /^https?:\/\//i.test(url)

/** RSS 的 <link>文本</link>，或 Atom 的 <link rel="alternate" href="..."/>；只接受 http/https 链接 */
function pickLink(links: Node): string | undefined {
  for (const link of Array.isArray(links) ? links : links ? [links] : []) {
    if (typeof link === 'string' && isWebUrl(link.trim())) return link.trim()
    const rel = link?.['@_rel']
    const href = String(link?.['@_href'] ?? '')
    if (isWebUrl(href) && (!rel || rel === 'alternate')) return href
  }
  return undefined
}

function toItem(node: Node): FeedItem | null {
  const title = text(node?.title)
  const link = pickLink(node?.link)
  const id = text(node?.guid) || text(node?.id) || link || title
  return id ? { id, title: title || link || id, link } : null
}

/** 解析 RSS 2.0、RSS 1.0（RDF）和 Atom */
export function parseFeed(xml: string): Feed {
  let doc: Node
  try {
    doc = parser.parse(xml)
  } catch (err) {
    throw new FeedParseError(`不是有效的 XML：${err instanceof Error ? err.message : String(err)}`)
  }

  const channel = doc?.rss?.channel ?? doc?.['rdf:RDF']?.channel
  const rawItems: Node[] | undefined = doc?.rss?.channel?.item ?? doc?.['rdf:RDF']?.item ?? doc?.feed?.entry
  const title = text(channel?.title ?? doc?.feed?.title)
  if (!rawItems && !channel && !doc?.feed) throw new FeedParseError('不是 RSS 或 Atom 格式')

  const items = (rawItems ?? []).map(toItem).filter((i): i is FeedItem => i !== null)
  return { title, items }
}
