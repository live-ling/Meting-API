/**
 * CORS 配置（唯一事实来源）
 *
 * 为什么单独成文件：app.js 有启动副作用（监控/续期），测试里不方便直接 import；
 * 把选项抽出来，测试与运行时读的是同一份配置。
 *
 * 依据：`access (3).log`（2026-11-24 ~ 12-04）里有 **1,166 次 OPTIONS（占 3.2%）**，
 * 其中 **584 次来自 Cloudflare AI Search**——它是"每渲染一个页面就重新预检一次"。
 * 原因是 Hono 的 cors 中间件在没有 `maxAge` 时不发 `Access-Control-Max-Age`，
 * 浏览器只能按默认（约 5 秒）反复预检。
 *
 * 注意：`allowHeaders` 故意留空 —— Hono 在为空时会回显 `Access-Control-Request-Headers`，
 * 比写死名单更宽容（客户端带自定义头也不会挂）。
 */

/** 预检结果缓存 24 小时 */
export const CORS_PREFLIGHT_MAX_AGE = 86400

/** 允许跨域读到的响应头：缓存/音质/契约版本都让前端与调试工具能看到 */
export const CORS_EXPOSE_HEADERS = [
    'X-Cache',
    'X-Audio-Quality',
    'X-Audio-Quality-Actual',
    'X-Audio-Bitrate',
    'X-API-Version',
    'X-Limit-Applied',
    'X-Limit-Ignored',
    'ETag',
]

/** 只有 GET/HEAD 有路由，OPTIONS 给预检 */
export const CORS_ALLOW_METHODS = ['GET', 'HEAD', 'OPTIONS']

/**
 * @param {string} corsOrigins 逗号分隔的白名单（config.CORS_ORIGINS）；为空表示允许任意来源
 */
export const buildCorsOptions = (corsOrigins = '') => {
    const allowedOrigins = String(corsOrigins || '').split(',').map(s => s.trim()).filter(Boolean)
    return {
        allowMethods: CORS_ALLOW_METHODS,
        exposeHeaders: CORS_EXPOSE_HEADERS,
        maxAge: CORS_PREFLIGHT_MAX_AGE,
        ...(allowedOrigins.length > 0 ? {
            origin: (origin) => {
                // 不存在 origin 时不设置 CORS 头，依赖浏览器同源策略
                if (!origin) return null
                return allowedOrigins.includes(origin) ? origin : null
            },
        } : {}),
    }
}

export default buildCorsOptions
