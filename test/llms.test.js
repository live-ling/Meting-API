/**
 * /llms.txt 测试（不联网）
 *
 * 这份文件是给 AI 的契约入口，容易被当成"随便一段文案"改坏：
 *   - 必须是 text/plain 且可被缓存（抓一次就够，别每回都打 Node 上游）
 *   - 必须来自运行时：矩阵里出现的 server/type 要和 providers 一致
 *   - 必须不泄露后台路径（robots.txt 在这上面栽过一次）
 *   - 必须把容易踩的契约点写清（302 不是错误、limit 规则、keyword 别名）
 */
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meting-llms-'))
process.env.DATA_DIR = TEST_DATA_DIR

let app
let body

beforeAll(async () => {
    const { Hono } = await import('hono')
    const { llmsHandler } = await import('../src/routes/llms.js')
    const { robotsHandler } = await import('../src/routes/meta.js')

    app = new Hono()
    app.get('/llms.txt', llmsHandler)
    app.get('/robots.txt', robotsHandler)

    const res = await app.request('/llms.txt')
    expect(res.status).toBe(200)
    body = await res.text()
})

describe('/llms.txt', () => {
    it('是 text/plain 且允许缓存', async () => {
        const res = await app.request('/llms.txt')
        expect(res.headers.get('content-type')).toContain('text/plain')
        expect(res.headers.get('cache-control')).toContain('public')
        expect(res.headers.get('x-api-version')).toBe('1')
    })

    it('以 H1 + 摘要开头（llms.txt 约定）', () => {
        expect(body.startsWith('# Meting-API')).toBe(true)
        expect(body).toContain('> 一个 GET 请求把音乐接进产品')
    })

    it('入口地址与契约版本来自运行时', async () => {
        const { get_public_base } = await import('../src/util.js')
        const base = get_public_base()
        expect(body).toContain(`${base}/api`)
        expect(body).toContain('X-API-Version')
    })

    it('能力和 providers 对齐，且列出全部音质档位', async () => {
        const { readCapabilities } = await import('../src/pages/home/capabilities.js')
        const { QUALITY_VALUES } = await import('../src/service/quality-values.js')
        const capabilities = readCapabilities()
        for (const server of capabilities.servers) {
            expect(body).toContain(server)
        }
        const types = capabilities.rows.map(row => row.type)
        for (const type of types) {
            expect(body).toContain(type)
        }
        for (const quality of QUALITY_VALUES) {
            expect(body).toContain(quality)
        }
    })

    it('写清了三件最容易踩的事：302 不是错误、keyword 别名、limit 规则', () => {
        expect(body).toMatch(/302/)
        expect(body).toContain('keyword=')
        expect(body).toMatch(/limit=1~50/)
        expect(body).toMatch(/limit=1~200/)
    })

    it('不泄露后台路径，也不出现 ADMIN_PATH 的值', () => {
        expect(body).not.toContain('/admin')
        const adminPath = process.env.ADMIN_PATH || 'admin'
        expect(body.toLowerCase()).not.toContain(`/${String(adminPath).toLowerCase()}`)
    })

    it('robots.txt 指向 /llms.txt，便于被发现', async () => {
        const res = await app.request('/robots.txt')
        const text = await res.text()
        expect(text).toContain('/llms.txt')
        expect(text).toContain('Disallow: /api')
        expect(text).not.toContain('Disallow: /admin')
    })
})
