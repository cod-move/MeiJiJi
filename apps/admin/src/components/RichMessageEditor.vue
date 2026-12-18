<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { api, type MediaType, type RichMessage } from '../api'
import { errorText, type Key, t } from '../i18n'

const props = defineProps<{ bot?: string; modelValue: unknown }>()
const emit = defineEmits<{ 'update:modelValue': [value: RichMessage] }>()

/** 上传大小上限，和服务端一致 */
const MAX_MB = 20
const MEDIA_TYPES: MediaType[] = ['photo', 'video', 'animation', 'document']

/** 旧数据可能是纯文字或缺字段的对象，统一成完整结构 */
const value = computed<RichMessage>(() => {
  const v = props.modelValue
  if (typeof v === 'string') return { text: v, html: false, media: null, buttons: [], preview: true }
  const o = (v && typeof v === 'object' ? v : {}) as Partial<RichMessage>
  return {
    text: typeof o.text === 'string' ? o.text : '',
    html: o.html === true,
    media: o.media && typeof o.media === 'object' ? o.media : null,
    buttons: Array.isArray(o.buttons) ? o.buttons : [],
    preview: o.preview !== false,
  }
})

const update = (patch: Partial<RichMessage>) => emit('update:modelValue', { ...value.value, ...patch })
const clone = () => value.value.buttons.map((row) => row.map((b) => ({ ...b })))

/* ---------- 文字和格式 ---------- */

const textarea = ref<HTMLTextAreaElement>()

/** 给选中的文字加上 HTML 标签，并打开 HTML 格式 */
function wrap(open: string, close: string) {
  const el = textarea.value
  if (!el) return
  const { selectionStart: start, selectionEnd: end } = el
  const text = value.value.text
  const next = text.slice(0, start) + open + text.slice(start, end) + close + text.slice(end)
  update({ text: next, html: true })
  requestAnimationFrame(() => {
    el.focus()
    el.setSelectionRange(start + open.length, end + open.length)
  })
}

function link() {
  const url = window.prompt(t('rich.linkPrompt'), 'https://')
  if (!url || !/^(https?:\/\/|tg:\/\/)\S+$/i.test(url.trim())) return
  wrap(`<a href="${url.trim().replace(/"/g, '&quot;')}">`, '</a>')
}

/* ---------- 媒体 ---------- */

const uploading = ref(false)
const mediaError = ref('')
const fileInput = ref<HTMLInputElement>()

const guessType = (file: File): MediaType => {
  if (file.type === 'image/gif') return 'animation'
  if (file.type.startsWith('image/')) return 'photo'
  if (file.type.startsWith('video/')) return 'video'
  return 'document'
}

const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !props.bot) return
  mediaError.value = ''
  if (file.size > MAX_MB * 1024 * 1024) {
    mediaError.value = t('rich.tooLarge', { max: MAX_MB })
    return
  }
  uploading.value = true
  try {
    const { media } = await api.uploadMedia(props.bot, guessType(file), await readBase64(file), file.name)
    update({ media })
  } catch (err) {
    const code = (err as { code?: string }).code
    mediaError.value = code === 'upload_failed' ? t('rich.uploadFailed') : errorText(err)
  } finally {
    uploading.value = false
  }
}

function setMediaType(type: string) {
  if (!type) return update({ media: null })
  update({ media: { type: type as MediaType, file: value.value.media?.file ?? '' } })
}

/** 预览图片：链接直接显示；file_id 通过后台转发 */
const imageUrl = computed(() => {
  const media = value.value.media
  if (!media?.file || media.type !== 'photo') return ''
  if (/^https:\/\//i.test(media.file)) return media.file
  return props.bot && /^[\w-]{10,200}$/.test(media.file) ? api.mediaPreviewUrl(props.bot, media.file) : ''
})
const imageBroken = ref(false)
watch(imageUrl, () => {
  imageBroken.value = false
})
const typeLabel = (type: MediaType) => t(`rich.type.${type}` as Key)

/* ---------- 按钮 ---------- */

function editButton(row: number, col: number, patch: Partial<{ text: string; url: string }>) {
  const buttons = clone()
  const target = buttons[row]?.[col]
  if (!target) return
  Object.assign(target, patch)
  update({ buttons })
}

function addButton(row: number) {
  const buttons = clone()
  buttons[row]?.push({ text: '', url: '' })
  update({ buttons })
}

function addRow() {
  update({ buttons: [...clone(), [{ text: '', url: '' }]] })
}

function removeButton(row: number, col: number) {
  const buttons = clone()
  buttons[row]?.splice(col, 1)
  update({ buttons: buttons.filter((r) => r.length > 0) })
}

/** 预览里的文字：HTML 格式时去掉标签（不在页面里渲染用户写的 HTML） */
const previewText = computed(() => {
  const text = value.value.html
    ? value.value.text
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
    : value.value.text
  return text.trim()
})
</script>

<template>
  <div class="rich">
    <div class="rich-editor">
      <div class="rich-toolbar">
        <span class="small muted">{{ t('rich.text') }}</span>
        <span class="spacer" />
        <button type="button" class="btn small" :title="t('rich.bold')" @click="wrap('<b>', '</b>')"><b>B</b></button>
        <button type="button" class="btn small" :title="t('rich.italic')" @click="wrap('<i>', '</i>')"><i>I</i></button>
        <button type="button" class="btn small" :title="t('rich.link')" @click="link">🔗</button>
      </div>
      <textarea
        ref="textarea"
        class="input"
        rows="5"
        maxlength="4096"
        :placeholder="t('rich.textPlaceholder')"
        :value="value.text"
        @input="update({ text: ($event.target as HTMLTextAreaElement).value })"
      />
      <div class="rich-options">
        <label class="check">
          <input type="checkbox" :checked="value.html" @change="update({ html: ($event.target as HTMLInputElement).checked })" />
          {{ t('rich.html') }}
        </label>
        <label class="check">
          <input
            type="checkbox"
            :checked="value.preview"
            @change="update({ preview: ($event.target as HTMLInputElement).checked })"
          />
          {{ t('rich.preview') }}
        </label>
      </div>
      <p v-if="value.html" class="field-hint">{{ t('rich.htmlHint') }}</p>

      <div class="rich-section">
        <span class="small muted">{{ t('rich.media') }}</span>
        <div class="rich-media-row">
          <select
            class="input narrow"
            :value="value.media?.type ?? ''"
            @change="setMediaType(($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ t('rich.mediaNone') }}</option>
            <option v-for="type in MEDIA_TYPES" :key="type" :value="type">{{ typeLabel(type) }}</option>
          </select>
          <input
            v-if="value.media"
            class="input mono"
            type="text"
            :placeholder="t('rich.mediaFile')"
            :value="value.media.file"
            @input="update({ media: { type: value.media?.type ?? 'photo', file: ($event.target as HTMLInputElement).value.trim() } })"
          />
          <template v-if="bot">
            <input ref="fileInput" type="file" hidden accept="image/*,video/*,.pdf,.zip" @change="upload" />
            <button type="button" class="btn" :disabled="uploading" @click="fileInput?.click()">
              {{ uploading ? t('rich.uploading') : t('rich.upload') }}
            </button>
          </template>
          <button v-if="value.media" type="button" class="btn ghost" @click="update({ media: null })">
            {{ t('rich.removeMedia') }}
          </button>
        </div>
        <p v-if="mediaError" class="field-error">{{ mediaError }}</p>
      </div>

      <div class="rich-section">
        <span class="small muted">{{ t('rich.buttons') }}</span>
        <div v-for="(row, r) in value.buttons" :key="r" class="rich-button-row">
          <div v-for="(button, c) in row" :key="c" class="rich-button">
            <input
              class="input"
              type="text"
              maxlength="64"
              :placeholder="t('rich.buttonText')"
              :value="button.text"
              @input="editButton(r, c, { text: ($event.target as HTMLInputElement).value })"
            />
            <input
              class="input mono"
              type="url"
              maxlength="512"
              :placeholder="t('rich.buttonUrl')"
              :value="button.url"
              @input="editButton(r, c, { url: ($event.target as HTMLInputElement).value.trim() })"
            />
            <button type="button" class="btn small ghost" :title="t('rich.removeButton')" @click="removeButton(r, c)">
              ×
            </button>
          </div>
          <button v-if="row.length < 8" type="button" class="btn small" @click="addButton(r)">{{ t('rich.addButton') }}</button>
        </div>
        <button v-if="value.buttons.length < 12" type="button" class="btn small" @click="addRow">{{ t('rich.addRow') }}</button>
      </div>
    </div>

    <aside class="rich-preview" :aria-label="t('rich.previewTitle')">
      <span class="small muted">{{ t('rich.previewTitle') }}</span>
      <div class="bubble">
        <img v-if="imageUrl && !imageBroken" :src="imageUrl" alt="" @error="imageBroken = true" />
        <div v-else-if="value.media" class="bubble-media">{{ typeLabel(value.media.type) }}</div>
        <p v-if="previewText" class="bubble-text">{{ previewText }}</p>
        <p v-else-if="!value.media" class="bubble-text muted">{{ t('rich.empty') }}</p>
      </div>
      <div v-for="(row, r) in value.buttons" :key="r" class="bubble-buttons">
        <span v-for="(button, c) in row" :key="c" class="bubble-button">{{ button.text || '…' }}</span>
      </div>
    </aside>
  </div>
</template>
