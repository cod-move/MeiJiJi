import { createRouter, createWebHashHistory } from 'vue-router'
import { setUnauthorizedHandler } from './api'
import { clearSession, loadSession, session } from './session'

// 用 # 路由：登录链接里的令牌在 # 后面，不会出现在服务器日志和 Referer 里
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', component: () => import('./views/HomeView.vue') },
    { path: '/b/:bot/chats', component: () => import('./views/ChatsView.vue') },
    { path: '/b/:bot/overview', component: () => import('./views/OverviewView.vue') },
    { path: '/b/:bot/plugins', component: () => import('./views/PluginsView.vue') },
    { path: '/b/:bot/s/:scope', component: () => import('./views/ScopeView.vue') },
    { path: '/b/:bot/s/:scope/data', component: () => import('./views/ChatDataView.vue') },
    { path: '/b/:bot/s/:scope/audit', component: () => import('./views/AuditView.vue') },
    { path: '/b/:bot/s/:scope/plan', component: () => import('./views/ChatPlanView.vue') },
    { path: '/b/:bot/saas', component: () => import('./views/SaasView.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

router.beforeEach(async (to) => {
  if (!session.loaded) await loadSession().catch(() => {})
  if (!to.meta.public && !session.user) return { path: '/login', query: { next: to.fullPath } }
  return true
})

setUnauthorizedHandler(() => {
  clearSession()
  const current = router.currentRoute.value
  if (!current.meta.public) void router.replace({ path: '/login', query: { next: current.fullPath } })
})
