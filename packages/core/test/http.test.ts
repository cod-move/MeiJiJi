import { describe, expect, it } from 'vitest'
import { createLogger, HttpRouter } from '../src'

const router = () => new HttpRouter(createLogger({ level: 'silent' }))
const get = (r: HttpRouter, path: string, method = 'GET') =>
  r.handle(new Request(`http://x${path}`, { method }))

describe('HttpRouter', () => {
  it('参数、404、405', async () => {
    const r = router()
    r.add('GET', '/a/:id', (_req, p) => new Response(`a:${p.id}`), 't')
    expect(await (await get(r, '/a/%E4%BD%A0')).text()).toBe('a:你')
    expect((await get(r, '/b')).status).toBe(404)
    expect((await get(r, '/a/1', 'POST')).status).toBe(405)
    expect(() => r.add('GET', '/a/:x', () => new Response(), 'u')).toThrow('路由冲突')
  })

  it('通配路由：精确路由优先，前缀长的优先', async () => {
    const r = router()
    r.add('GET', '/admin/*path', (_req, p) => new Response(`static:${p.path}`), 't')
    r.add('GET', '/admin/api/*rest', (_req, p) => new Response(`api404:${p.rest}`), 't')
    r.add('GET', '/admin/api/me', () => new Response('me'), 't')
    expect(await (await get(r, '/admin/api/me')).text()).toBe('me')
    expect(await (await get(r, '/admin/api/x/y')).text()).toBe('api404:x/y')
    expect(await (await get(r, '/admin/assets/app.js')).text()).toBe('static:assets/app.js')
    expect(await (await get(r, '/admin')).text()).toBe('static:')
    expect(() => r.add('GET', '/x/*a/b', () => new Response(), 't')).toThrow('最后一段')
  })
})
