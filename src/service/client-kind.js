/**
 * 客户端分类（UA → 类别）
 *
 * 依据：`access (3).log`（2026-11-24 ~ 12-04）的 UA 分布：
 *   - Meta 网页索引 2,398 次 / 103 IP、Cloudflare AI Search 1,398 次 / 129 IP
 *     = 业务调用的 23%，且都是成对抓 `url`+`lrc`；
 *   - UptimeFlare 14,191 次（39.2%）每 60 秒探一次 `/health`；
 *   - 小智音箱（ESP32）138 次、node/undici 647 次、curl/python/httpx 等脚本若干。
 *
 * 现有 api-logger 只存了原始 UA 字符串，统计时没法按「AI / 爬虫 / 监控 / 脚本」聚合。
 * 这里给一条稳定的分类，日志落库时带上，后台与 /api/stats 就能直接按类看量。
 *
 * 判定顺序即优先级：AI → 监控 → 硬件 → 脚本 → 爬虫 → 浏览器。
 */

export const CLIENT_KIND_LABELS = {
    ai: 'AI 索引/代理',
    monitor: '监控探活',
    hardware: '硬件固件',
    script: '脚本/CLI',
    crawler: '搜索引擎爬虫',
    browser: '浏览器',
    unknown: '未知',
}

/** AI 侧：索引器、AI 搜索、AI 抓取代理。注意多数 UA 里也含 bot，必须排在 crawler 之前 */
const AI_PATTERNS = [
    'meta-webindexer', 'meta-externalagent', 'facebookexternalhit',
    'cloudflare-ai-search', 'gptbot', 'oai-searchbot', 'chatgpt-user',
    'claudebot', 'claude-web', 'anthropic', 'perplexity', 'youbot',
    'bytespider', 'exasearchbot', 'timpibot', 'cohere-ai', 'ai2bot',
    'amazonbot', 'applebot', 'google-extended', 'ccbot', 'duckassistbot',
    'notebooklm', 'webindexer',
]

const MONITOR_PATTERNS = ['uptimeflare', 'uptime-kuma', 'uptimekuma', 'better-stack', 'betteruptime', 'pingdom', 'statuscake', 'hetrixtools']

/** 硬件固件：小智 AI 音箱（ESP32-S3）等，UA 保留 "Mozilla/5.0" 前缀但带芯片标识 */
const HARDWARE_PATTERNS = ['esp32', 'xiaozhi', 'espressif']

const SCRIPT_PATTERNS = [
    'curl/', 'wget', 'python', 'node', 'undici', 'go-http-client', 'okhttp',
    'axios', 'java/', 'libwww', 'scrapy', 'httpx', 'postmanruntime', 'insomnia',
    'apifox', 'dart/', 'restsharp',
]

const CRAWLER_PATTERNS = ['bot', 'crawl', 'spider', 'slurp', 'mediapartners', 'yisouspider']

const hit = (ua, patterns) => patterns.some(pattern => ua.includes(pattern))

/**
 * @param {string} userAgent 原始 UA
 * @returns {'ai'|'monitor'|'hardware'|'script'|'crawler'|'browser'|'unknown'}
 */
export const classifyClient = (userAgent) => {
    const ua = String(userAgent || '').trim().toLowerCase()
    if (!ua || ua === '-') return 'unknown'
    if (hit(ua, AI_PATTERNS)) return 'ai'
    if (hit(ua, MONITOR_PATTERNS)) return 'monitor'
    if (hit(ua, HARDWARE_PATTERNS)) return 'hardware'
    if (hit(ua, SCRIPT_PATTERNS)) return 'script'
    if (hit(ua, CRAWLER_PATTERNS)) return 'crawler'
    // 只有浏览器 UA 走到这里：mozilla/ 开头且带渲染引擎特征
    if (ua.includes('mozilla/') || ua.includes('applewebkit/')) return 'browser'
    return 'unknown'
}

export const clientKindLabel = (kind) => CLIENT_KIND_LABELS[kind] || CLIENT_KIND_LABELS.unknown

export default classifyClient
