<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { type AuditEntry, api, type KnownChat } from '../api'
import ChatHeader from '../components/ChatHeader.vue'
import { actionLabel, duration, errorText, locale, t } from '../i18n'

/** 筛选下拉框里的动作；插件自定义的动作也能显示，只是不能单独筛选 */
const FILTERS = [
  'ban',
  'unban',
  'mute',
  'unmute',
  'kick',
  'warn',
  'unwarn',
  'delete',
  'plugin.enable',
  'plugin.disable',
  'config.update',
  'data.remove',
]

const route = useRoute()
const bot = computed(() => String(route.params.bot))
const scope = computed(() => String(route.params.scope))

const chat = ref<KnownChat | null>(null)
const entries = ref<AuditEntry[]>()
const enabled = ref(true)
const next = ref<string | null>(null)
const action = ref('')
const error = ref('')
const loadingMore = ref(false)

async function load(more = false) {
  error.value = ''
  if (more) loadingMore.value = true
  else entries.value = undefined
  try {
    const page = await api.audit(bot.value, scope.value, more ? next.value : null, action.value)
    chat.value = page.chat
    enabled.value = page.enabled
    entries.value = more ? [...(entries.value ?? []), ...page.entries] : page.entries
    next.value = page.next
  } catch (err) {
    error.value = errorText(err)
  } finally {
    loadingMore.value = false
  }
}
watch([bot, scope, action], () => load(), { immediate: true })

const timeFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'medium' }),
)

function actor(e: AuditEntry) {
  if (e.actor) return e.actor.name || String(e.actor.id)
  return t('audit.auto')
}

function details(e: AuditEntry): string[] {
  const d = e.detail
  const lines: string[] = []
  if (typeof d.plugin === 'string') lines.push(t('detail.plugin', { v: d.plugin }))
  if (typeof d.reason === 'string') lines.push(t('detail.reason', { v: d.reason }))
  if ('duration' in d) {
    lines.push(
      t('detail.duration', {
        v: typeof d.duration === 'number' ? duration(d.duration) : t('detail.forever'),
      }),
    )
  }
  if (Array.isArray(d.set) && d.set.length) lines.push(d.set.join(', '))
  if (Array.isArray(d.unset) && d.unset.length) lines.push(`↺ ${d.unset.join(', ')}`)
  if (typeof d.key === 'string') lines.push(`${String(d.view ?? '')}: ${d.key}`)
  return lines
}
</script>

<template>
  <div class="page">
    <ChatHeader :bot="bot" :chat="chat" />

    <section class="panel">
      <div class="data-toolbar">
        <h2>{{ t('tab.audit') }}</h2>
        <select v-model="action" class="input audit-filter">
          <option value="">{{ t('audit.allActions') }}</option>
          <option v-for="a in FILTERS" :key="a" :value="a">{{ actionLabel(a) }}</option>
        </select>
      </div>

      <p v-if="error" class="alert">{{ error }} <button class="btn small" @click="load()">{{ t('retry') }}</button></p>
      <p v-else-if="!entries" class="muted">{{ t('loading') }}</p>
      <p v-else-if="!enabled" class="muted empty">{{ t('audit.disabled') }}</p>
      <p v-else-if="entries.length === 0" class="muted empty">{{ t('audit.empty') }}</p>
      <div v-else class="data-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>{{ t('audit.time') }}</th>
              <th>{{ t('audit.action') }}</th>
              <th>{{ t('audit.target') }}</th>
              <th>{{ t('audit.actor') }}</th>
              <th>{{ t('audit.detail') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in entries" :key="e.id">
              <td class="nowrap muted">{{ timeFormat.format(e.at) }}</td>
              <td class="nowrap">
                {{ actionLabel(e.action) }}
                <span class="tag" :class="{ accent: e.source === 'web' }">{{ e.source === 'web' ? t('audit.web') : e.source }}</span>
              </td>
              <td>
                <template v-if="e.target">{{ e.target.name }} <span class="muted small mono">{{ e.target.id }}</span></template>
                <span v-else class="muted">—</span>
              </td>
              <td>{{ actor(e) }}</td>
              <td class="small">
                <div v-for="line in details(e)" :key="line">{{ line }}</div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <footer v-if="next" class="data-footer">
        <button class="btn small" :disabled="loadingMore" @click="load(true)">{{ t('audit.more') }}</button>
      </footer>
    </section>
  </div>
</template>
