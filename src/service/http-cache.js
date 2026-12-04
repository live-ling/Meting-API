/**
 * /api 的 HTTP 缓存头与 ETag
 *
 * 依据：`access (3).log`（2026-11-24 ~ 12-04）
 *   - 16,228 次带 id 的调用只对应 2,150 个唯一键（平均重复 7.55 次）；
 *     playlist 3,809 次只对应 95 个 id（40 倍），song 754/36，lrc 5,050/706，url 5,075/867。
 *   - 但 /api 之前只发了 `X-Robots-Tag: noindex`，**一个缓存头都没有**，
 *     所以 Meta 索引器（2,398 次）和 Cloudflare AI Search（1,398 次）的重复请求全部落到源站。
 *
 * 策略：
 *   - 列表/歌词类（playlist / lrc / song / album / artist / search）：`public` + 短 max-age +
 *     `stale-while-revalidate`，让 CDN 边缘吸收重复抓取；同时发弱 ETag，支持 304。
 *   - 直链/封面（url / pic）：302 的目标会过期，`no-store`，绝不让中间层缓存跳转。
 *   - 响应体不随请求 Host 变化（绝对地址由 PUBLIC_BASE 决定），所以 `public` 是安全的。
 */

/** 可以被中间层缓存的 type */
export const CACHEABLE_API_TYPES = new Set(['lrc', 'playlist', 'song', 'album', 'artist', 'search'])

/** 契约版本：客户端可以据此判断行为变更（见 MEMORY §23 主线 A） */
export const API_VERSION = '1'

export const PUBLIC_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=600'

/** 按 type 给 Cache-Control，未知/直链类一律 no-store */
export const cacheControlFor = (type) => (CACHEABLE_API_TYPES.has(type) ? PUBLIC_CACHE_CONTROL : 'no-store')

/** 无依赖 FNV-1a，只用于生成 ETag，不做安全用途 */
const fnv = (input) => {
    let h1 = 0x811c9dc5
    let h2 = 0x01000193
    for (let i = 0; i < input.length; i++) {
        const code = input.charCodeAt(i)
        h1 = (h1 ^ code) * 0x01000193 >>> 0
        h2 = (h2 + code * 131) >>> 0
    }
    return (h1.toString(36) + h2.toString(36)).toUpperCase()
}

/**
 * 弱 ETag：语义等价即可，不要求逐字节相同
 * @param {string} key 缓存键（server|type|id|quality|overseas|cookie 指纹）
 */
export const etagFor = (key) => `W/"${fnv(String(key))}"`

/** 解析 If-None-Match（支持多值、W/ 前缀、*），返回是否命中 */
export const matchesEtag = (headerValue, etag) => {
    if (!headerValue || !etag) return false
    const raw = String(headerValue).trim()
    if (raw === '*') return true
    const normalize = (value) => String(value).trim().replace(/^W\//i, '')
    const target = normalize(etag)
    return raw.split(',').some(part => normalize(part) === target)
}
