/**
 * /llms.txt —— 给 AI 的机器可读契约（llmstxt.org 约定）
 *
 * 为什么放在应用里、而不是写成 nginx 的静态字符串：
 *   1. robots.txt 已经证明「在 nginx 里写死」的代价——那份手工文案里泄露了 `/admin`，
 *      而且和应用的实现各写一套、早晚漂移；
 *   2. 这里的 server × type 矩阵、音质档位、示例 id 全部来自运行时
 *      （`readCapabilities()` / `quality-values.js` / `example.js`），
 *      加一个 provider 或一档音质，本文件自动跟上；
 *   3. 正文直接复用 `buildPrompt()`——首页「让 AI 直接写好接入代码」那段提示词与
 *      /llms.txt 是同一份事实，只是换了个投递方式（人点按钮复制 / AI 直接抓 URL）。
 *
 * 依据（2026-12-04 分析）：Bing AI 引用里 `音乐接口` 占 100%、`meting api` 34.5%，
 * 而 `/llms.txt`、`/openapi.json` 的请求数是 0——AI 只能去爬页面里的裸 URL。
 * 给一条显式的契约入口，比让爬虫去执行播放器便宜得多。
 */
import { get_public_base } from '../util.js'
import { readCapabilities } from '../pages/home/capabilities.js'
import { buildPrompt } from '../pages/home/prompt.js'
import { API_VERSION } from '../service/http-cache.js'
import { QUALITY_VALUES } from '../service/quality-values.js'

const HEADERS = {
    'content-type': 'text/plain; charset=utf-8',
    // 与首页同源，1 小时足够；改了 provider 也会在一个小时内自然刷新
    'cache-control': 'public, max-age=3600',
}

const safe = (value) => String(value || '').replace(/[\r\n]+/g, ' ').trim()

export const buildLlmsTxt = () => {
    const base = get_public_base()
    const capabilities = readCapabilities()
    const prompt = buildPrompt({ base, capabilities })
    const servers = capabilities.servers.join(' / ')
    const upServers = capabilities.columns.filter(c => c.status === 'ok').map(c => c.id).join(' / ')
    const types = capabilities.rows.map(row => row.type).join(' / ')

    return [
        '# Meting-API',
        '',
        `> 一个 GET 请求把音乐接进产品：${base}/api?server={server}&type={type}&id={id}。`,
        '> 返回 JSON 数组 / text/plain 歌词 / 302 音频直链，无需 API Key，支持 CORS（可选 API Token 可免限流）。',
        '',
        '## 入口',
        '',
        `- 唯一入口：GET ${base}/api`,
        `- 契约版本：${API_VERSION}（响应头 \`X-API-Version\`）`,
        `- server：${safe(servers)}（当前可用：${safe(upServers)}）`,
        `- type：${safe(types)}`,
        `- quality：${QUALITY_VALUES.join(' / ')}（只对 \`type=url\` 生效，默认 standard）`,
        '- 其他机器可读入口：/llms.txt（本文件）· /robots.txt · /sitemap.xml',
        '',
        '## 三个可直接验证的例子',
        '',
        '```text',
        `GET ${base}/api?server=netease&type=playlist&id=3778678                 → 200 JSON`,
        `GET ${base}/api?server=netease&type=url&id=347230&quality=lossless      → 302 音频直链`,
        `GET ${base}/api?server=netease&type=search&id=${encodeURIComponent('晴天')}          → 200 JSON（最多 30 条）`,
        '```',
        '',
        '## 调用约束（违反会拿到 4xx，别再重试同样的请求）',
        '',
        '- 只支持 GET / HEAD；参数值必须 `encodeURIComponent`，不要手拼未编码的中文 id。',
        '- `search` 的关键词用 `id=` 或 `keyword=` 传（等价）；`limit=1~50` 可选，默认 30。',
        '- `playlist` / `song` / `album` / `artist` 支持 `limit=1~200` 截断；`url` / `pic` / `lrc` 忽略 `limit`。',
        '- 列表与歌词响应带 `ETag` 与 `Cache-Control`，重复请求请带 `If-None-Match`，命中返回 304。',
        '- 有每日配额，超限返回 429；`type=url` 是 302 跳转，**不要**把 302 当错误。',
        '- 可选 API Token：通过 `Authorization: Bearer <token>` 请求头调用可豁免频率与日配额；Token 属于凭据，不要写进公开前端。',
        '- 上游故障返回 502，参数错误返回 400（message 里会列出可选值）。',
        '',
        '## 完整契约（与首页「让 AI 直接写好接入代码」同一份）',
        '',
        prompt,
        '',
        '<!-- 本文件由 src/routes/llms.js 在运行时生成，不要手改；矩阵与音质来自 providers 与 quality-values.js -->',
        '',
    ].join('\n')
}

export const llmsHandler = (c) => {
    const body = buildLlmsTxt()
    return c.body(body, 200, {
        ...HEADERS,
        'x-api-version': API_VERSION,
        // 让 API 版本可被缓存键区分，改契约时不会喂给上游缓存
        vary: 'Accept-Encoding',
    })
}

export default { llmsHandler, buildLlmsTxt }
