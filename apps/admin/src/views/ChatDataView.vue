<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { api, type DataColumn, type DataItem, type DataViewInfo, type KnownChat } from '../api'
import ChatHeader from '../components/ChatHeader.vue'
import { errorText, locale, t } from '../i18n'

const PAGE_SIZE = 20

const route = useRoute()
const router = useRouter()
const bot = computed(() => String(route.params.bot))
const scope = computed(() => String(route.params.scope))

const chat = ref<KnownChat | null>(null)
const views = ref<DataViewInfo[]>()
const error = ref('')

async function loadViews() {
  views.value = undefined
  error.value = ''
  try {
    const result = await api.dataViews(bot.value, scope.value)
    chat.value = result.chat
    views.value = result.views
  } catch (err) {
    error.value = errorText(err)
  }
}
watch([bot, scope], loadViews, { immediate: true })

const viewKey = (v: DataViewInfo) => `${v.plugin}/${v.id}`
const selected = computed(() => {
  const list = views.value ?? []
  return list.find((v) => viewKey(v) === route.query.view) ?? list[0]
})

const items = ref<DataItem[]>()
const total = ref(0)
const offset = ref(0)
const query = ref('')
const appliedQuery = ref('')
const pageError = ref('')
const removing = ref<string | null>(null)

async function loadPage() {
  const view = selected.value
  if (!view) return
  pageError.value = ''
  items.value = undefined
  try {
    const page = await api.dataPage(
      bot.value,
      scope.value,
      view.plugin,
      view.id,
      offset.value,
      PAGE_SIZE,
      appliedQuery.value,
    )
    items.value = page.items
    total.value = page.total
  } catch (err) {
    pageError.value = errorText(err)
  }
}
watch(selected, () => {
  offset.value = 0
  query.value = ''
  appliedQuery.value = ''
  void loadPage()
})

function pick(view: DataViewInfo) {
  void router.replace({ query: { view: viewKey(view) } })
}

function search() {
  appliedQuery.value = query.value.trim()
  offset.value = 0
  void loadPage()
}

function go(delta: number) {
  offset.value = Math.max(0, offset.value + delta * PAGE_SIZE)
  void loadPage()
}

const timeFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
)
function cell(column: DataColumn, value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '') return '—'
  if (column.type === 'time' && typeof value === 'number') return timeFormat.value.format(value)
  return String(value)
}

async function remove(item: DataItem) {
  const view = selected.value
  if (!view) return
  const first = view.columns[0]
  const name = first ? cell(first, item.values[first.key]) : item.key
  const message = [view.removeConfirm, t('data.confirm', { name })].filter(Boolean).join('\n\n')
  if (!window.confirm(message)) return
  removing.value = item.key
  pageError.value = ''
  try {
    const { removed } = await api.removeData(bot.value, scope.value, view.plugin, view.id, item.key)
    if (!removed) pageError.value = t('data.gone')
    // 删掉一页里的最后一条时回到上一页
    if (items.value?.length === 1 && offset.value > 0) offset.value -= PAGE_SIZE
    await loadPage()
  } catch (err) {
    pageError.value = errorText(err)
  } finally {
    removing.value = null
  }
}
</script>

<template>
  <div class="page">
    <ChatHeader :bot="bot" :chat="chat" />

    <p v-if="error" class="alert">{{ error }} <button class="btn small" @click="loadViews">{{ t('retry') }}</button></p>
    <p v-else-if="!views" class="muted">{{ t('loading') }}</p>
    <div v-else-if="views.length === 0" class="panel empty">{{ t('data.empty') }}</div>

    <div v-else class="scope-layout">
      <section class="panel plugin-list">
        <ul>
          <li
            v-for="view in views"
            :key="viewKey(view)"
            class="plugin-row clickable"
            :class="{ active: selected && viewKey(selected) === viewKey(view) }"
            @click="pick(view)"
          >
            <div class="plugin-text">
              <strong>{{ view.title }}</strong>
              <span class="muted small">{{ view.pluginName }}</span>
            </div>
            <span class="chevron" aria-hidden="true">›</span>
          </li>
        </ul>
      </section>

      <section v-if="selected" class="panel data-panel">
        <div class="data-toolbar">
          <h2>
            {{ selected.title }}
            <span v-if="!selected.removable" class="tag">{{ t('data.readOnly') }}</span>
          </h2>
          <form class="data-search" @submit.prevent="search">
            <input v-model="query" class="input data-query" type="search" :placeholder="t('data.search')" />
            <button class="btn" type="submit">{{ t('data.search') }}</button>
          </form>
        </div>

        <p v-if="pageError" class="alert">{{ pageError }}</p>
        <p v-if="!items" class="muted">{{ t('loading') }}</p>
        <p v-else-if="items.length === 0" class="muted empty">{{ t('data.noItems') }}</p>
        <div v-else class="data-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th v-for="column in selected.columns" :key="column.key" :class="{ num: column.type === 'number' }">
                  {{ column.label }}
                </th>
                <th v-if="selected.removable" />
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in items" :key="item.key">
                <td
                  v-for="column in selected.columns"
                  :key="column.key"
                  :class="{ num: column.type === 'number', nowrap: column.type === 'time' }"
                >
                  {{ cell(column, item.values[column.key]) }}
                </td>
                <td v-if="selected.removable" class="actions">
                  <button class="btn small danger" :disabled="removing === item.key" @click="remove(item)">
                    {{ t('data.remove') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <footer v-if="items && total > 0" class="data-footer">
          <span class="muted small">{{ t('data.total', { n: total }) }}</span>
          <span v-if="total > PAGE_SIZE" class="pager">
            <button class="btn small" :disabled="offset === 0" @click="go(-1)">{{ t('data.prev') }}</button>
            <span class="muted small">{{ Math.floor(offset / PAGE_SIZE) + 1 }} / {{ Math.ceil(total / PAGE_SIZE) }}</span>
            <button class="btn small" :disabled="offset + PAGE_SIZE >= total" @click="go(1)">{{ t('data.next') }}</button>
          </span>
        </footer>
      </section>
    </div>
  </div>
</template>
