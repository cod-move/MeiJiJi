import { escapeHtml as h, truncate } from '@meijiji/sdk'

// biome-ignore lint/suspicious/noExplicitAny: GitHub 的事件结构很多，这里只取用到的字段
type Payload = Record<string, any>

const link = (url: string | undefined, text: string) => (url ? `<a href="${h(url)}">${h(text)}</a>` : h(text))
const firstLine = (text: string) => text.split('\n')[0] ?? ''

/**
 * 把 GitHub Webhook 事件转成 HTML 消息。不关心的事件返回 null（不推送）。
 * 支持：ping、push、pull_request、issues、issue_comment、release、star、workflow_run。
 */
export function formatGithubEvent(event: string, p: Payload): string | null {
  const repo = link(p.repository?.html_url, p.repository?.full_name ?? 'repository')
  const actor = `<b>${h(p.sender?.login ?? p.pusher?.name ?? 'someone')}</b>`

  switch (event) {
    case 'ping':
      return `✅ GitHub webhook connected: ${repo}`

    case 'push': {
      const ref = String(p.ref ?? '')
      const name = h(ref.replace(/^refs\/(heads|tags)\//, ''))
      if (ref.startsWith('refs/tags/')) {
        return p.deleted
          ? `🗑 ${actor} deleted tag <code>${name}</code> in ${repo}`
          : `🏷 ${actor} pushed tag <code>${name}</code> to ${repo}`
      }
      if (p.deleted) return `🗑 ${actor} deleted branch <code>${name}</code> in ${repo}`
      const commits: Payload[] = p.commits ?? []
      if (commits.length === 0) return null
      const lines = commits
        .slice(0, 5)
        .map(
          (c) =>
            `• ${link(c.url, String(c.id ?? '').slice(0, 7))} ${h(truncate(firstLine(c.message ?? ''), 80))}`,
        )
      if (commits.length > 5) lines.push(`… and ${commits.length - 5} more`)
      const count = `${commits.length} commit${commits.length > 1 ? 's' : ''}`
      return `🔨 ${actor} pushed ${link(p.compare, count)} to ${repo}:<code>${name}</code>\n${lines.join('\n')}`
    }

    case 'pull_request': {
      const pr = p.pull_request ?? {}
      const action = p.action === 'closed' ? (pr.merged ? 'merged' : 'closed') : p.action
      if (!['opened', 'closed', 'merged', 'reopened', 'ready_for_review'].includes(action)) return null
      const verb = action === 'ready_for_review' ? 'marked ready for review' : action
      return `🔀 ${actor} ${verb} PR ${link(pr.html_url, `#${pr.number} ${pr.title ?? ''}`)} in ${repo}`
    }

    case 'issues': {
      if (!['opened', 'closed', 'reopened'].includes(p.action)) return null
      const issue = p.issue ?? {}
      return `📌 ${actor} ${p.action} issue ${link(issue.html_url, `#${issue.number} ${issue.title ?? ''}`)} in ${repo}`
    }

    case 'issue_comment': {
      if (p.action !== 'created') return null
      const issue = p.issue ?? {}
      const body = h(truncate(String(p.comment?.body ?? ''), 300))
      return `💬 ${actor} commented on ${link(p.comment?.html_url, `#${issue.number} ${issue.title ?? ''}`)}\n${body}`
    }

    case 'release': {
      if (p.action !== 'published') return null
      const r = p.release ?? {}
      const title = r.name && r.name !== r.tag_name ? `${r.tag_name} ${r.name}` : String(r.tag_name ?? '')
      return `🚀 ${repo} released ${link(r.html_url, title)}`
    }

    case 'star':
      return p.action === 'created'
        ? `⭐ ${actor} starred ${repo} (${p.repository?.stargazers_count ?? '?'})`
        : null

    case 'workflow_run': {
      const run = p.workflow_run ?? {}
      if (p.action !== 'completed' || run.conclusion === 'skipped' || run.conclusion === 'cancelled')
        return null
      const icon = run.conclusion === 'success' ? '✅' : '❌'
      return `${icon} ${link(run.html_url, String(run.name ?? 'workflow'))} ${h(run.conclusion ?? '')} on ${repo}:<code>${h(run.head_branch ?? '')}</code>`
    }

    default:
      return null
  }
}
