/**
 * 响应头与客户端分类测试（不联网）
 *
 * 固化 2026-12-04 的五项 P0 改动（依据见 reports/迭代路线-2026-12-04.md）：
 *   1. CORS 预检带 Access-Control-Max-Age（否则浏览器约每 5 秒重预检）
 *   2. /api 的 ETag / Cache-Control 语义（列表可缓存、直链 no-store、304 协商）
 *   3. server 别名（qq → tencent）与「400 里必须说清支持哪些」
 *   4. keyword 归一化（去空白/零宽/全角）
 *   5. 客户端分类与 /api/stats 的 aiCrawler 计数
 */
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meting-headers-'))
process.env.DATA_DIR = TEST_DATA_DIR

let app
let apiLogger

beforeAll(async () => {
    const { Hono } = await import('hono')
    const { cors } = await import('hono/cors')
    const { default: api } = await import('../src/service/api.js')
    const { buildCorsOptions } = await import('../src/middleware/cors.js')
    apiLogger = (await import('../src/service/api-logger.js')).default

    app = new Hono()
    app.use('*', cors(buildCorsOptions('')))
    app.get('/api', api)
})

describe('CORS 预检', () => {
    it('预检带 24 小时 max-age，并允许 GET/HEAD', async () => {
        const res = await app.request('/api?server=netease&type=lrc&id=1', {
            method: 'OPTIONS',
            headers: { Origin: 'https://player.example', 'Access-Control-Request-Method': 'GET' },
        })
        expect(res.status).toBe(204)
        expect(res.headers.get('access-control-max-age')).toBe('86400')
        expect(res.headers.get('access-control-allow-methods')).toContain('GET')
        // 未配置白名单时 origin 默认 '*'（生产若要限制，用 CORS_ORIGINS）
        expect(res.headers.get('access-control-allow-origin')).toBe('*')
    })

    it('白名单非空时，未授权来源拿不到 Allow-Origin', async () => {
        const { buildCorsOptions } = await import('../src/middleware/cors.js')
        const options = buildCorsOptions('https://a.example, https://b.example')
        expect(options.origin('https://a.example')).toBe('https://a.example')
        expect(options.origin('https://evil.example')).toBeNull()
        expect(options.origin('')).toBeNull()
    })
})

describe('HTTP 缓存头', () => {
    it('列表/歌词可缓存，直链/封面 no-store', async () => {
        const { cacheControlFor, PUBLIC_CACHE_CONTROL } = await import('../src/service/http-cache.js')
        for (const type of ['playlist', 'lrc', 'song', 'album', 'artist', 'search']) {
            expect(cacheControlFor(type)).toBe(PUBLIC_CACHE_CONTROL)
        }
        for (const type of ['url', 'pic', 'unknown']) {
            expect(cacheControlFor(type)).toBe('no-store')
        }
    })

    it('ETag 稳定、区分键，且能识别 If-None-Match 的常见写法', async () => {
        const { etagFor, matchesEtag } = await import('../src/service/http-cache.js')
        const a = etagFor('netease|playlist|1|standard|dom|')
        const b = etagFor('netease|playlist|2|standard|dom|')
        expect(a).toMatch(/^W\/"/)
        expect(a).toBe(etagFor('netease|playlist|1|standard|dom|'))
        expect(a).not.toBe(b)
        expect(matchesEtag(a, a)).toBe(true)
        // 客户端可能把 W/ 去掉再回传（部分代理会剥）
        expect(matchesEtag(a.slice(2), a)).toBe(true)
        expect(matchesEtag(`"x", ${a}`, a)).toBe(true)
        expect(matchesEtag('*', a)).toBe(true)
        expect(matchesEtag(b, a)).toBe(false)
        expect(matchesEtag(undefined, a)).toBe(false)
    })
})

describe('server 别名与错误提示', () => {
    it('qq/qqmusic 映射到 tencent，nete/163 映射到 netease', async () => {
        const { normalizeServerName } = await import('../src/service/server-aliases.js')
        expect(normalizeServerName('qq')).toBe('tencent')
        expect(normalizeServerName(' QQ ')).toBe('tencent')
        expect(normalizeServerName('qqmusic')).toBe('tencent')
        expect(normalizeServerName('nete')).toBe('netease')
        expect(normalizeServerName('163')).toBe('netease')
        // 未知名字保持原样，由上层报错
        expect(normalizeServerName('qishui')).toBe('qishui')
    })

    it('400 的文案里带出支持列表，而不是只说"不合法"', async () => {
        const res = await app.request('/api?server=qishui&type=song&id=1')
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.message).toContain('server')
        expect(body.message).toContain('netease')
        expect(body.message).toContain('tencent')
        // 序列化后中文不乱码
        expect(body.message).toMatch(/可选值/)
    })

    it('平台不支持的 type 会指出该换成哪个平台', async () => {
        const res = await app.request('/api?server=tencent&type=search&id=' + encodeURIComponent('晴天'))
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.message).toContain('type=search')
        expect(body.message).toContain('server=netease')
    })
})

describe('/api 响应头契约', () => {
    it('400 带 X-API-Version 与 no-store', async () => {
        const res = await app.request('/api?server=bogus&type=song&id=1')
        expect(res.status).toBe(400)
        expect(res.headers.get('x-api-version')).toBe('1')
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(res.headers.get('x-robots-tag')).toBe('noindex')
    })

    it('空关键词 search 直接 400，并给出可复制的示例', async () => {
        const res = await app.request('/api?server=netease&type=search&keyword=%20%20')
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.message).toContain('search 需要关键词')
        expect(body.message).toContain('type=search&id=')
    })
})

describe('客户端分类', () => {
    it('AI 索引器优先于 crawler 判定', async () => {
        const { classifyClient } = await import('../src/service/client-kind.js')
        expect(classifyClient('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36 (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))')).toBe('ai')
        expect(classifyClient('Cloudflare-AI-Search-External (https://developers.cloudflare.com/ai-search)')).toBe('ai')
        expect(classifyClient('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.4; +https://openai.com/gptbot)')).toBe('ai')
    })

    it('监控 / 硬件 / 脚本 / 爬虫 / 浏览器各归各位', async () => {
        const { classifyClient } = await import('../src/service/client-kind.js')
        expect(classifyClient('UptimeFlare/1.0 (+https://github.com/lyc8503/UptimeFlare)')).toBe('monitor')
        expect(classifyClient('Mozilla/5.0 (ESP32-S3; xiaozhi music)')).toBe('hardware')
        expect(classifyClient('node')).toBe('script')
        expect(classifyClient('python-requests/2.34.2')).toBe('script')
        expect(classifyClient('YisouSpider')).toBe('crawler')
        expect(classifyClient('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36')).toBe('browser')
        expect(classifyClient('')).toBe('unknown')
        expect(classifyClient('-')).toBe('unknown')
    })

    it('/api/stats 暴露 aiCrawler 计数，老日志按 UA 补算', async () => {
        apiLogger.addLog({
            ip: '203.0.113.9',
            server: 'netease',
            type: 'lrc',
            status: 'success',
            statusCode: 200,
            durationMs: 3,
            userAgent: 'Mozilla/5.0 (compatible; meta-webindexer/1.1; +https://developers.facebook.com)',
        })
        // 模拟老日志：没有 client 字段
        apiLogger.addLog({
            ip: '203.0.113.10',
            server: 'netease',
            type: 'lrc',
            status: 'success',
            statusCode: 200,
            durationMs: 3,
            userAgent: 'curl/8.14.1',
        })
        const stats = apiLogger.getStats()
        expect(stats.aiCrawler).toBeGreaterThanOrEqual(1)
        expect(stats.byClient.ai).toBeGreaterThanOrEqual(1)
        expect(stats.byClient.script).toBeGreaterThanOrEqual(1)
        expect(stats.aiCrawlerShare).toBeGreaterThan(0)
    })
})

describe('keyword 归一化', () => {
    it('全角/空白/零宽归一后落到同一个缓存键', async () => {
        const cache = (await import('../src/service/api-cache.js')).default
        const { normalizeKeyword } = await import('../src/service/keyword.js')
        const variants = ['周杰伦', ' 周杰伦 ', '周杰伦\u200b', '周杰伦  ']
        const keys = new Set(variants.map(v => cache.key({
            server: 'netease', type: 'search', id: normalizeKeyword(v), cookie: '', overseas: false,
        })))
        expect(keys.size).toBe(1)
        // 全角 → 半角，连续空白折叠
        expect(normalizeKeyword('ＡＢＣ　１２３')).toBe('ABC 123')
        expect(normalizeKeyword('  两  只 老虎 ')).toBe('两 只 老虎')
        expect(normalizeKeyword(undefined)).toBe('')
    })
})

describe('limit 参数', () => {
    it('search 1~50 默认 30；列表类 1~200 默认全量；单对象类型不支持', async () => {
        const { normalizeLimit, supportsLimit, applyLimit, LIMIT_RULES } = await import('../src/service/limit-param.js')
        expect(normalizeLimit(undefined, 'search')).toBe(30)
        expect(normalizeLimit('5', 'search')).toBe(5)
        expect(normalizeLimit('50', 'search')).toBe(50)
        expect(() => normalizeLimit('51', 'search')).toThrow(/超出范围/)
        expect(() => normalizeLimit('0', 'search')).toThrow()
        expect(() => normalizeLimit('abc', 'search')).toThrow(/正整数/)
        expect(normalizeLimit(undefined, 'playlist')).toBe(null)
        expect(normalizeLimit('10', 'playlist')).toBe(10)
        expect(() => normalizeLimit('201', 'playlist')).toThrow()
        expect(supportsLimit('lrc')).toBe(false)
        expect(supportsLimit('url')).toBe(false)
        expect(supportsLimit('playlist')).toBe(true)
        expect(Object.keys(LIMIT_RULES).sort()).toEqual(['album', 'artist', 'playlist', 'search', 'song'])
    })

    it('截断不修改原数组，未超限时原样返回（同一引用）', async () => {
        const { applyLimit } = await import('../src/service/limit-param.js')
        const list = [{ id: 1 }, { id: 2 }, { id: 3 }]
        const sliced = applyLimit(list, 2)
        expect(sliced).toHaveLength(2)
        expect(list).toHaveLength(3)
        expect(applyLimit(list, null)).toBe(list)
        expect(applyLimit(list, 10)).toBe(list)
        expect(applyLimit('not-an-array', 2)).toBe('not-an-array')
    })

    it('search 的 limit 进缓存键（上游请求不同），列表类的 limit 不进键', async () => {
        const { cache } = await import('../src/service/api-cache.js')
        const search = { server: 'netease', type: 'search', id: '晴天', cookie: '', overseas: false }
        const withLimit = cache.key({ ...search, limit: 10 })
        expect(withLimit).not.toBe(cache.key({ ...search, limit: 20 }))
        expect(withLimit.endsWith('|l10')).toBe(true)
        const playlist = { server: 'netease', type: 'playlist', id: '1', cookie: '', overseas: false }
        // 列表类不传 limit → 键与改动前一致（缓存里存全量）
        expect(cache.key(playlist)).not.toContain('|l')
        expect(cache.key(playlist)).toBe('netease|playlist|1|standard|dom|')
    })
})
