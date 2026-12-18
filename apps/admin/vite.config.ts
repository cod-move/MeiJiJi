import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

/** 开发时把接口请求转给本地运行的平台（pnpm dev 或 pnpm mock:admin） */
const target = process.env.MEIJIJI_ADMIN_API ?? 'http://localhost:8787'

export default defineConfig({
  base: '/admin/',
  plugins: [vue()],
  server: {
    proxy: {
      '/admin/api': {
        target,
        changeOrigin: true,
        // 平台会拒绝 Origin 不是自己公网地址的修改请求；开发代理去掉这个头
        configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
      },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
})
