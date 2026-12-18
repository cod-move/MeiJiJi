import { definePlugin } from '@meijiji/sdk'
import { describe, expect, it } from 'vitest'
import {
  fetchPackageInfo,
  isValidPackageName,
  loadPluginPackages,
  packageUrl,
  parsePackageSpec,
  parsePluginManifest,
} from '../src/marketplace'

const plugin = definePlugin({ id: 'weather', version: '1.0.0', setup() {} })

describe('插件市场工具函数', () => {
  it('包名和版本校验', () => {
    expect(isValidPackageName('meijiji-plugin-x')).toBe(true)
    expect(isValidPackageName('@me/meijiji-plugin-x')).toBe(true)
    expect(isValidPackageName('Bad')).toBe(false)
    expect(isValidPackageName('a b')).toBe(false)
    expect(isValidPackageName('x;rm -rf /')).toBe(false)
    expect(parsePackageSpec('@me/x@^1.2.0')).toEqual({ name: '@me/x', version: '^1.2.0' })
    expect(parsePackageSpec('@me/x')).toEqual({ name: '@me/x' })
    expect(parsePackageSpec('x@latest')).toEqual({ name: 'x', version: 'latest' })
    expect(parsePackageSpec('x@1 || 2')).toBeNull()
    expect(parsePackageSpec('x@$(whoami)')).toBeNull()
    expect(packageUrl('https://r.example/', '@me/x')).toBe('https://r.example/@me%2fx')
  })

  it('读取 npm 包信息', async () => {
    const fakeFetch = (async (url: string) => {
      if (url.endsWith('/missing')) return new Response('', { status: 404 })
      return Response.json({
        'dist-tags': { latest: '2.0.0', beta: '3.0.0-beta.1' },
        versions: {
          '2.0.0': {
            description: '天气',
            keywords: ['meijiji-plugin'],
            license: 'MIT',
            meijiji: { id: 'weather' },
          },
          '3.0.0-beta.1': { description: 'beta' },
        },
      })
    }) as never
    expect(await fetchPackageInfo('meijiji-plugin-weather', { fetch: fakeFetch })).toEqual({
      name: 'meijiji-plugin-weather',
      version: '2.0.0',
      description: '天气',
      keywords: ['meijiji-plugin'],
      license: 'MIT',
      homepage: undefined,
      pluginId: 'weather',
    })
    expect((await fetchPackageInfo('x', { version: 'beta', fetch: fakeFetch }))?.version).toBe('3.0.0-beta.1')
    expect(await fetchPackageInfo('x', { version: '9.9.9', fetch: fakeFetch })).toBeUndefined()
    expect(await fetchPackageInfo('missing', { fetch: fakeFetch })).toBeUndefined()
    await expect(fetchPackageInfo('Bad Name', { fetch: fakeFetch })).rejects.toThrow('包名不合法')
  })

  it('解析 plugins.json', () => {
    expect(parsePluginManifest({ plugins: ['a', { name: '@b/c', version: '1.0.0' }] })).toEqual([
      { name: 'a' },
      { name: '@b/c', version: '1.0.0' },
    ])
    expect(parsePluginManifest({})).toEqual([])
    expect(() => parsePluginManifest({ plugins: 'a' })).toThrow('应该是数组')
    expect(() => parsePluginManifest({ plugins: ['../evil'] })).toThrow('包名不合法')
  })

  it('加载插件包：支持 default 导出和 CommonJS 包装，校验导出内容', async () => {
    const modules: Record<string, unknown> = {
      esm: { default: plugin },
      cjs: { default: { default: plugin } },
      empty: { default: {} },
    }
    const importer = async (name: string) => {
      if (!(name in modules)) throw new Error(`Cannot find package '${name}'`)
      return modules[name]
    }
    const loaded = await loadPluginPackages([{ name: 'esm', version: '1.0.0' }, { name: 'cjs' }], importer)
    expect(loaded.map((l) => [l.name, l.plugin.id])).toEqual([
      ['esm', 'weather'],
      ['cjs', 'weather'],
    ])
    await expect(loadPluginPackages([{ name: 'empty' }], importer)).rejects.toThrow('没有导出插件')
    await expect(loadPluginPackages([{ name: 'nope' }], importer)).rejects.toThrow('pnpm meijiji add nope')
  })
})
