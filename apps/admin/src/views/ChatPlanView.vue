<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api, type ChatPlanPage, type Plan } from '../api'
import ChatHeader from '../components/ChatHeader.vue'
import { errorText, locale, t } from '../i18n'
import { isSuperuser } from '../session'

const route = useRoute()
const bot = computed(() => String(route.params.bot))
const scope = computed(() => String(route.params.scope))

const page = ref<ChatPlanPage>()
const error = ref('')
const notice = ref('')
const busy = ref(false)
/** 超管开通时每个套餐填的天数；0 表示永久 */
const grantDays = reactive<Record<string, number>>({})

async function load() {
  error.value = ''
  try {
    page.value = await api.chatPlan(bot.value, scope.value)
    for (const plan of page.value.plans) grantDays[plan.id] ??= plan.days
  } catch (err) {
    error.value = errorText(err)
  }
}
watch([bot, scope], load, { immediate: true })

const dateFormat = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
)
const until = (ms: number | null) => (ms === null ? t('plan.forever') : dateFormat.value.format(ms))

const pluginNames = computed(() => new Map((page.value?.plugins ?? []).map((p) => [p.id, p.name])))
const includes = (plan: Plan) =>
  plan.plugins === 'all'
    ? t('plan.allPlugins')
    : plan.plugins.map((id) => pluginNames.value.get(id) ?? id).join('、') || t('plan.noPlugins')

async function run(action: () => Promise<unknown>, done: string) {
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
    notice.value = done
    await load()
  } catch (err) {
    // 自己抛出的提示（没有 HTTP 状态）直接显示
    error.value = err instanceof Error && !('status' in err) ? err.message : errorText(err)
  } finally {
    busy.value = false
  }
}

const trial = () => run(() => api.startTrial(bot.value, scope.value), t('plan.trialDone'))
const request = (plan: Plan) =>
  run(async () => {
    const { notified } = await api.requestPlan(bot.value, scope.value, plan.id)
    if (notified === 0) throw new Error(t('plan.requestNoAdmin'))
  }, t('plan.requestDone'))
const grant = (plan: Plan) => {
  const days = grantDays[plan.id] ?? plan.days
  return run(
    () => api.grantPlan(bot.value, scope.value, plan.id, days > 0 ? days : null),
    t('plan.grantDone'),
  )
}
const cancel = () => {
  if (!window.confirm(t('plan.cancelConfirm'))) return
  return run(() => api.cancelPlan(bot.value, scope.value), t('plan.cancelDone'))
}

const statusText = computed(() => {
  const p = page.value
  if (!p?.enabled) return ''
  if (p.source === 'subscription' && p.plan) return t('plan.statusSubscribed', { plan: p.plan.name })
  if (p.source === 'free' && p.plan) return t('plan.statusFree', { plan: p.plan.name })
  return t('plan.statusNone')
})
</script>

<template>
  <div class="page">
    <ChatHeader :bot="bot" :chat="page?.chat ?? null" />

    <p v-if="error" class="alert">{{ error }}</p>
    <p v-if="notice" class="notice">{{ notice }}</p>
    <p v-if="!page && !error" class="muted">{{ t('loading') }}</p>

    <template v-if="page">
      <div v-if="!page.enabled" class="panel empty">{{ t('plan.disabled') }}</div>
      <template v-else>
        <section class="panel plan-current">
          <div>
            <h2>{{ statusText }}</h2>
            <p v-if="page.plan" class="muted small">{{ t('plan.includesLabel') }}{{ includes(page.plan) }}</p>
            <p v-if="page.subscription" class="small">
              {{ t('plan.expiresLabel') }}{{ until(page.subscription.expiresAt) }}
              <span v-if="!page.active" class="tag">{{ t('saas.expired') }}</span>
              <span v-if="page.subscription.source === 'trial'" class="tag">{{ t('saas.trial') }}</span>
            </p>
            <p v-if="page.contact" class="small">{{ t('plan.contactLabel') }}{{ page.contact }}</p>
          </div>
          <div class="plan-actions">
            <button v-if="page.trialAvailable && (page.isCreator || isSuperuser)" class="btn primary" :disabled="busy" @click="trial">
              {{ t('plan.trialAction', { days: page.trialDays }) }}
            </button>
            <button v-if="isSuperuser && page.subscription" class="btn danger" :disabled="busy" @click="cancel">
              {{ t('plan.cancelAction') }}
            </button>
          </div>
          <p v-if="!page.isCreator && !isSuperuser" class="field-hint">{{ t('plan.creatorHint') }}</p>
        </section>

        <div class="plan-cards">
          <article v-for="plan in page.plans" :key="plan.id" class="plan-card" :class="{ current: page.plan?.id === plan.id }">
            <header>
              <strong>{{ plan.name }}</strong>
              <span v-if="plan.price" class="tag accent">{{ plan.price }}</span>
              <span v-if="plan.id === page.freePlan" class="tag">{{ t('plan.freeLabel') }}</span>
            </header>
            <p class="muted small">{{ t('plan.daysLabel', { days: plan.days }) }}</p>
            <p v-if="plan.description" class="small">{{ plan.description }}</p>
            <p class="small">{{ t('plan.includesLabel') }}{{ includes(plan) }}</p>
            <div class="plan-actions">
              <button
                v-if="page.isCreator && plan.id !== page.freePlan"
                class="btn"
                :disabled="busy"
                @click="request(plan)"
              >
                {{ t('plan.requestAction') }}
              </button>
              <template v-if="isSuperuser">
                <input v-model.number="grantDays[plan.id]" class="input narrow" type="number" min="0" max="3650" :title="t('plan.daysHint')" />
                <button class="btn primary" :disabled="busy" @click="grant(plan)">{{ t('plan.grantAction') }}</button>
              </template>
            </div>
          </article>
        </div>
        <p v-if="isSuperuser" class="field-hint">{{ t('plan.daysHint') }}</p>
      </template>
    </template>
  </div>
</template>
