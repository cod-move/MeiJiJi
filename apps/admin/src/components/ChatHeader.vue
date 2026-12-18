<script setup lang="ts">
import type { KnownChat } from '../api'
import { t } from '../i18n'
import { session } from '../session'

defineProps<{ bot: string; chat: KnownChat | null }>()
</script>

<template>
  <header class="page-head chat-head">
    <div>
      <RouterLink :to="`/b/${bot}/chats`" class="back">← {{ t('back') }}</RouterLink>
      <h1>{{ chat?.title ?? '…' }}</h1>
      <p v-if="chat" class="muted small">
        {{ t(`type.${chat.type}`) }}<template v-if="chat.username"> · @{{ chat.username }}</template> ·
        <span class="mono">{{ chat.id }}</span>
      </p>
    </div>
    <nav v-if="chat" class="tabs">
      <RouterLink :to="`/b/${bot}/s/${chat.id}`" class="tab" exact-active-class="active">{{ t('tab.plugins') }}</RouterLink>
      <RouterLink :to="`/b/${bot}/s/${chat.id}/data`" class="tab" active-class="active">{{ t('tab.data') }}</RouterLink>
      <RouterLink :to="`/b/${bot}/s/${chat.id}/audit`" class="tab" active-class="active">{{ t('tab.audit') }}</RouterLink>
      <RouterLink v-if="session.saas.enabled" :to="`/b/${bot}/s/${chat.id}/plan`" class="tab" active-class="active">
        {{ t('tab.plan') }}
      </RouterLink>
    </nav>
  </header>
</template>
