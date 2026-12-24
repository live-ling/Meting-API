/**
 * API Token 免限流回归测试（不联网，provider 打桩）。
 *
 * 规则：
 *   - 有效 API Token（包括后台上默认创建、permissions 为空的 Token）以
 *     Authorization: Bearer <token> 调用 /api 时豁免频率限制和各类配额；
 *   - 免限流调用不消耗 IP 配额，匿名/无效 Token 的现有行为不变；
 *   - 本地/内网部署的 unknown 来源同样先识别有效 Token；
 *   - 免限流不改变管理接口的权限校验。
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meting-token-limit-'))
process.env.DATA_DIR = TEST_DATA_DIR

vi.mock('../src/providers/index.js', () => {
    const provider = {
        support_type: ['song', 'album', 'playlist', 'artist', 'search', 'url', 'lrc', 'pic'],
        async handle(type, id) {
            if (type === 'url') return `https://example.test/audio/${id}.mp3`
            if (type === 'pic') return 'https://example.test/cover.jpg'
            if (type === 'lrc') return { lyric: '[00:00.00]ok', tlyric: '' }
            if (type === 'search') {
                return [{ title: 'search result', author: 'vitest', url: '', pic: '', lrc: '' }]
            }
            return [{ title: 'song', author: 'vitest', url: '', pic: '', lrc: '[00:00.00]ok' }]
        },
    }
    return {
        default: class {
            get() { return provider }
            get_provider_list() { return ['netease', 'tencent', 'kugou', 'baidu', 'kuwo'] }
        },
    }
})

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36'

let app
let guardApp
let store

const hit = (url, { ip = '203.0.113.201', token, ua = CHROME } = {}) => {
    const headers = { 'User-Agent': ua }
    if (ip) headers['X-Forwarded-For'] = ip
    if (token) headers.Authorization = `Bearer ${token}`
    return app.request(url, { headers })
}

const createToken = async (name, permissions = []) => {
    const result = await store.createApiToken(name, permissions, 'admin')
    expect(result.success).toBe(true)
    return result.data
}

beforeAll(async () => {
    const { Hono } = await import('hono')
    const abuse = await import('../src/middleware/abuse-detector.js')
    const { authMiddleware, adminMiddleware } = await import('../src/middleware/auth.js')
    const apiHandler = (await import('../src/service/api.js')).default
    store = (await import('../src/admin/store.js')).default

    app = new Hono()
    app.use('*', abuse.abuseDetectorMiddleware)
    app.get('/api', apiHandler)

    // 单独验证权限边界，不经过滥用检测中间件
    guardApp = new Hono()
    guardApp.get('/admin/guard', authMiddleware, adminMiddleware, (c) => c.json({ success: true }))
})

beforeEach(async () => {
    await store.setAbuseConfig({
        enabled: true,
        rateLimit: { windowMs: 60000, maxRequests: 120, maxApiRequests: 2 },
        ban: { threshold: 1, duration: 60000, extendOnHit: false },
        quota: { enabled: true, searchDailyLimit: 100, unknownSharedDailyLimit: 100 },
        urlSuccessQuota: { enabled: true, windowMs: 60000, max: 20 },
        whitelist: { paths: ['/health', '/favicon.ico', '/', '/test'], ips: [] },
    }, 'test')
})

afterAll(() => {
    try { fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true }) } catch {}
})

describe('API Token 免限流', () => {
    it('匿名调用仍按 API 频率上限拦截', async () => {
        const ip = '203.0.113.201'
        expect((await hit('/api?server=netease&type=song&id=101', { ip })).status).toBe(200)
        expect((await hit('/api?server=netease&type=song&id=102', { ip })).status).toBe(200)

        const blocked = await hit('/api?server=netease&type=song&id=103', { ip })
        expect(blocked.status).toBe(429)
        expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0)
    })

    it('有效 API Token（permissions 为空）可连续超过频率上限', async () => {
        const token = await createToken('public-unlimited', [])
        const ip = '203.0.113.202'

        for (let i = 0; i < 12; i++) {
            const res = await hit(`/api?server=netease&type=song&id=${200 + i}`, { ip, token: token.token })
            expect(res.status).toBe(200)
        }

        expect(store.getApiToken(token.id).usageCount).toBe(12)
    })

    it('伪造或已删除的 API Token 不享受豁免', async () => {
        const forgedIp = '203.0.113.203'
        for (let i = 0; i < 2; i++) {
            expect((await hit(`/api?server=netease&type=song&id=${301 + i}`, {
                ip: forgedIp,
                token: 'mapi_not-a-real-token',
            })).status).toBe(200)
        }
        expect((await hit('/api?server=netease&type=song&id=303', {
            ip: forgedIp,
            token: 'mapi_not-a-real-token',
        })).status).toBe(429)

        const deleted = await createToken('deleted-token', [])
        const deletedIp = '203.0.113.204'
        await store.deleteApiToken(deleted.id, 'admin')
        for (let i = 0; i < 2; i++) {
            expect((await hit(`/api?server=netease&type=song&id=${401 + i}`, {
                ip: deletedIp,
                token: deleted.token,
            })).status).toBe(200)
        }
        expect((await hit('/api?server=netease&type=song&id=403', {
            ip: deletedIp,
            token: deleted.token,
        })).status).toBe(429)
    })

    it('Token 不能通过查询参数传递，也不能绕过管理接口权限', async () => {
        const token = await createToken('plain-token', [])
        const ip = '203.0.113.205'

        for (let i = 0; i < 2; i++) {
            expect((await hit(`/api?server=netease&type=song&id=${500 + i}&auth=${encodeURIComponent(token.token)}`, {
                ip,
            })).status).toBe(200)
        }
        expect((await hit('/api?server=netease&type=song&id=502&auth=' + encodeURIComponent(token.token), {
            ip,
        })).status).toBe(429)

        const denied = await guardApp.request('/admin/guard', {
            headers: { Authorization: `Bearer ${token.token}` },
        })
        expect(denied.status).toBe(403)

        const adminToken = await createToken('admin-token', ['admin'])
        const allowed = await guardApp.request('/admin/guard', {
            headers: { Authorization: `Bearer ${adminToken.token}` },
        })
        expect(allowed.status).toBe(200)
    })

    it('豁免 search 日配额，且 Token 调用不消耗该 IP 的配额', async () => {
        await store.setAbuseConfig({
            quota: { enabled: true, searchDailyLimit: 1, unknownSharedDailyLimit: 100 },
        }, 'test')
        const token = await createToken('search-unlimited', [])
        const ip = '203.0.113.206'

        for (const keyword of ['token-a', 'token-b', 'token-c']) {
            const res = await hit(`/api?server=netease&type=search&id=${keyword}`, { ip, token: token.token })
            expect(res.status).toBe(200)
        }

        expect((await hit('/api?server=netease&type=search&id=anonymous-a', { ip })).status).toBe(200)
        const blocked = await hit('/api?server=netease&type=search&id=anonymous-b', { ip })
        expect(blocked.status).toBe(429)
        expect((await blocked.json()).message).toContain('search')
    })

    it('豁免 type=url 成功配额，且 Token 调用不占用歌曲额度', async () => {
        await store.setAbuseConfig({
            urlSuccessQuota: { enabled: true, windowMs: 60000, max: 2 },
        }, 'test')
        const token = await createToken('url-unlimited', [])
        const ip = '203.0.113.207'

        expect((await hit('/api?server=netease&type=url&id=601', { ip })).status).toBe(302)
        for (const id of [602, 603, 604]) {
            expect((await hit(`/api?server=netease&type=url&id=${id}`, { ip, token: token.token })).status).toBe(302)
        }

        // 若上面的 Token 调用写进了 IP 配额，这里第二首匿名直链就会 429
        expect((await hit('/api?server=netease&type=url&id=602', { ip })).status).toBe(302)
        expect((await hit('/api?server=netease&type=url&id=605', { ip })).status).toBe(429)
    })

    it('本地/内网 unknown 来源携带 Token 时不消耗共享 search 配额', async () => {
        await store.setAbuseConfig({
            quota: { enabled: true, searchDailyLimit: 100, unknownSharedDailyLimit: 1 },
        }, 'test')
        const token = await createToken('local-unlimited', [])

        for (const keyword of ['local-a', 'local-b']) {
            expect((await hit(`/api?server=netease&type=search&id=${keyword}`, {
                ip: null,
                token: token.token,
            })).status).toBe(200)
        }

        expect((await hit('/api?server=netease&type=search&id=local-anon-a', { ip: null })).status).toBe(200)
        expect((await hit('/api?server=netease&type=search&id=local-anon-b', { ip: null })).status).toBe(429)
    })
})
