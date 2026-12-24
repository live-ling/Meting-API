/**
 * /api 核心服务
 *
 * 处理链：参数校验 → 缓存查询 → provider 调用 → 结果整形 → 响应 + 日志
 *
 * 相比旧版的改动（都有对应的回归依据）：
 * 1. 增加 TTL 缓存（`src/service/api-cache.js`），命中时打 `X-Cache: HIT`；
 *    日志分析显示 30 天里只有 23 个不同歌单，缓存能砍掉四成以上上游请求。
 * 2. `type=url` 上游拿不到直链时返回 404（对齐原始 Meting-API 的行为），
 *    不再 302 到 CDN 根路径或网易云的外链占位页。
 * 3. 缓存的是 provider 原始数据，绝对地址按当前请求临时拼装，
 *    多域名/反代场景不会串站点。
 */
import Providers from '../providers/index.js'
import { UpstreamError } from '../providers/errors.js'
import { format as lyricFormat, get_public_base } from '../util.js'
import store from '../admin/store.js'
import apiLogger from './api-logger.js'
import cache from './api-cache.js'
import config from '../config.js'
import { DEFAULT_QUALITY, QUALITY_ALIASES, QUALITY_VALUES } from './quality-values.js'
import { normalizeServerName, unknownServerMessage, unsupportedTypeMessage } from './server-aliases.js'
import { API_VERSION, cacheControlFor, etagFor, matchesEtag } from './http-cache.js'
import { applyLimit, normalizeLimit, supportsLimit } from './limit-param.js'
import { normalizeKeyword } from './keyword.js'
import { recordUrlSuccess, getEffectiveAbuseConfig } from '../middleware/abuse-detector.js'

const providers = new Providers()

/** 非 search 场景下 id 只允许这些字符（形如 347230 或 347230,347231） */
const ID_PATTERN = /^[a-zA-Z0-9_,-]+$/
/** search 场景下 id 是关键词，放宽但拒绝控制字符与模板/脚本注入字符 */
const SEARCH_FORBIDDEN = /[\x00-\x1f\x7f<>{}\\]/
const MAX_ID_LENGTH = 256

/** 音质：取值表见 ./quality-values.js（首页与提示词共用同一份），默认 standard 兼容旧行为 */
const normalizeQuality = (raw) => {
    if (raw === undefined || raw === null || raw === '') return DEFAULT_QUALITY
    const key = String(raw).trim().toLowerCase()
    const quality = QUALITY_ALIASES[key]
    if (!quality) {
        throw new ParamError(
            `quality 参数不合法，可选值：${QUALITY_VALUES.join(' / ')}`,
            { quality: String(raw) }
        )
    }
    return quality
}

/**
 * 搜索关键词归一化见 ./keyword.js（独立模块，便于测试与复用）。
 */

const DEFAULT_SERVER = 'tencent'
const DEFAULT_TYPE = 'playlist'
const DEFAULT_ID = '7326220405'

class ParamError extends Error {
    constructor(message, param) {
        super(message)
        this.status = 400
        this.param = param
    }
}

const resolveParams = (query) => {
    // server 名先过别名表：qq/qqmusic → tencent、nete/163 → netease（依据见 server-aliases.js）
    const server = normalizeServerName(query.server || DEFAULT_SERVER)
    const type = String(query.type || DEFAULT_TYPE).trim().toLowerCase()
    // keyword= 是 id= 的别名（线上 100 次调用来自其他音乐 API 的文档习惯）：
    // 两者同时出现时 id 优先（显式优于隐式）。limit 见 limit-param.js。
    const rawId = query.id || query.keyword || ''
    // search 的关键词做归一化：去首尾空白、折叠内部空白、剔除零宽字符、全角转半角。
    // 归一后同意图的关键词会命中同一份缓存（线上 1,476 次 search 只对应 326 个关键词）。
    const id = type === 'search' ? normalizeKeyword(rawId) : (rawId || DEFAULT_ID)
    const quality = normalizeQuality(query.quality)
    const param = { server, type, id }
    if (query.quality !== undefined) param.quality = quality

    // limit：search 透传给上游（真上限），列表类在返回时截断；单对象类型忽略（带 X-Limit-Ignored）
    let limit = null
    try {
        limit = normalizeLimit(query.limit, type)
    } catch (e) {
        throw new ParamError(e.message, param)
    }
    if (limit) param.limit = limit

    const provider = providers.get(server)
    if (!provider) {
        throw new ParamError(unknownServerMessage(server, providers.get_provider_list()), param)
    }
    if (!provider.support_type.includes(type)) {
        throw new ParamError(unsupportedTypeMessage({ server, type, types: provider.support_type }), param)
    }

    if (type === 'search') {
        // search 必须有关键词：缺省/空串时 id 会落默认值（一个歌单号），
        // 空关键词打到上游会返回一堆无关结果。id= 或 keyword= 均可。
        if (!id) {
            throw new ParamError(
                `search 需要关键词：用 id= 或 keyword= 传，例如 /api?server=netease&type=search&id=${encodeURIComponent('晴天')}`,
                param
            )
        }
        if (id.length > MAX_ID_LENGTH) throw new ParamError('id 参数过长')
        if (SEARCH_FORBIDDEN.test(id)) throw new ParamError('id 参数包含非法字符')
    } else {
        if (!ID_PATTERN.test(id)) throw new ParamError('id 参数包含非法字符', param)
        if (id.length > MAX_ID_LENGTH) throw new ParamError('id 参数过长')
        // 逗号多 id 只对列表型（song）是合法的；playlist/album/artist/lrc/url/pic
        // 只能取单个对象，多 id 会在 provider 内炸成 500（线上 4 次实测）。
        // 在校验层拦下，别让坏请求到达 provider。
        if (id.includes(',') && type !== 'song') {
            throw new ParamError(`type=${type} 不支持逗号批量 id（仅 type=song 支持）`, param)
        }
    }

    return { server, type, id, quality, limit, provider, param }
}

/** 把 provider 返回的相对线索（歌曲 id）拼成可请求的绝对地址（统一用唯一入口地址） */
const absolutize = (list, server, quality = DEFAULT_QUALITY) => list.map(item => {
    const next = { ...item }
    for (const key of ['url', 'pic', 'lrc']) {
        const raw = next[key]
        if (raw === undefined || raw === null) continue
        const value = String(raw)
        if (!value || value.startsWith('@') || value.startsWith('http')) {
            next[key] = value
            continue
        }
        const qualityQuery = key === 'url' && quality !== DEFAULT_QUALITY
            ? `&quality=${encodeURIComponent(quality)}`
            : ''
        next[key] = `${get_public_base()}/api?server=${server}&type=${key}&id=${encodeURIComponent(value)}${qualityQuery}`
    }
    return next
})

const mediaUrl = (value) => {
    try {
        const parsed = new URL(String(value))
        return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : ''
    } catch {
        return ''
    }
}

export default async (ctx) => {
    const startTime = Date.now()
    const userAgent = ctx.req.header('User-Agent') || ''
    // /api 是数据接口，不需要被搜索引擎收录
    ctx.header('X-Robots-Tag', 'noindex')
    // 契约版本：客户端与 AI 生成代码可以据此判断行为是否变化（不要静默改语义）
    ctx.header('X-API-Version', API_VERSION)
    const referer = (ctx.req.header('Referer') || '').slice(0, 512)
    const host = (ctx.req.header('Host') || '').slice(0, 128)
    const ip = apiLogger.getClientIP(ctx)
    const query = ctx.req.query()

    let server = query.server || DEFAULT_SERVER
    let type = query.type || DEFAULT_TYPE
    let id = query.id || DEFAULT_ID
    let quality = DEFAULT_QUALITY
    let logStatus = 'success'
    let logStatusCode = 200
    let logError = ''
    let songName = ''
    let songArtist = ''
    let logged = false

    const log = ({ status = 'success', statusCode = 200, error = '' } = {}) => {
        apiLogger.addLog({
            ip, server, type, requestId: id, status, statusCode,
            durationMs: Date.now() - startTime, songName, songArtist, error, userAgent,
            referer, host,
        })
        logged = true
    }

    try {
        let resolved
        try {
            resolved = resolveParams(query)
        } catch (e) {
            ctx.status(e.status || 400)
            // 错误响应一律不让中间层缓存
            ctx.header('Cache-Control', 'no-store')
            logStatus = 'error'
            logStatusCode = e.status || 400
            logError = e.message || 'invalid request'
            return ctx.json({ status: e.status || 400, message: e.message, ...(e.param ? { param: e.param } : {}) })
        }

        server = resolved.server
        type = resolved.type
        id = resolved.id
        quality = resolved.quality
        const limit = resolved.limit
        const { provider } = resolved

        // limit 的回执：生效时说清条数，不适用时明确"已忽略"，都不做静默
        if (limit) ctx.header('X-Limit-Applied', String(limit))
        else if (ctx.req.query('limit') !== undefined && !supportsLimit(type)) ctx.header('X-Limit-Ignored', 'n/a')

        const storedCookie = store.getActiveCookie(server)
        // 与原始项目一致的兜底来源：METING_COOKIE_<SERVER>。
        // 酷狗直链（type=url）必须带 Cookie，后台暂未提供该平台的录入入口。
        const envCookie = globalThis.process?.env?.[`METING_COOKIE_${server.toUpperCase()}`] || ''
        const cookie = storedCookie?.cookie || envCookie

        // 只有 url 的 provider 结果会随音质变化；列表类结果缓存可共享。
        // search 的 limit 会改变上游请求，必须进缓存键；列表类的 limit 只影响返回切片，不进键。
        const cacheQuality = type === 'url' ? quality : DEFAULT_QUALITY
        const upstreamLimit = type === 'search' ? limit : undefined
        const cacheKey = cache.key({
            server, type, id, cookie,
            quality: cacheQuality, overseas: config.OVERSEAS, limit: upstreamLimit,
        })
        let data = cache.get(cacheKey)
        const cacheHit = data !== undefined
        ctx.header('X-Cache', cacheHit ? 'HIT' : 'MISS')

        if (!cacheHit) {
            data = await provider.handle(type, id, cookie, { quality, limit: upstreamLimit })
            // 只缓存成功结果；空结果也缓存，避免对不存在的 id 反复打上游
            if (data !== undefined && data !== null && data !== -1) {
                cache.set(cacheKey, data, type)
            }
        }

        // HTTP 缓存：列表/歌词允许边缘缓存（键空间极小：95 个歌单撑起 3,809 次请求），
        // 直链/封面是 302，目标会过期，必须 no-store。
        // 响应体不随请求 Host 变化（绝对地址取自 PUBLIC_BASE），所以 public 是安全的。
        const cacheControl = cacheControlFor(type)
        // ETag 的输入要包含「影响响应体形状」的全部参数，limit 也在内
        const apiEtag = etagFor(limit ? `${cacheKey}|r${limit}` : cacheKey)
        ctx.header('Cache-Control', cacheControl)
        const revalidatable = cacheControl !== 'no-store'
        if (revalidatable) ctx.header('ETag', apiEtag)
        // 只有「本条请求注定返回 200」时才走 304；url/pic 走 302，不参与协商
        const notModified = revalidatable
            && (Array.isArray(data) || type === 'lrc')
            && matchesEtag(ctx.req.header('If-None-Match'), apiEtag)

        if (type === 'url') {
            ctx.header('X-Audio-Quality', quality)
            // netease 会返回 { url, level, bitrate, format }，用于回显实际命中的音质；
            // 其他 provider 仍返回字符串。
            const info = data && typeof data === 'object' && !Array.isArray(data) ? data : null
            const raw = String(info ? (info.url ?? '') : (data ?? ''))
            if (info?.level) ctx.header('X-Audio-Quality-Actual', info.level)
            if (info?.bitrate) ctx.header('X-Audio-Bitrate', String(info.bitrate))
            // @ 开头是 provider 约定的特殊值（如腾讯海外 JSONP 描述符），原样返回文本
            if (raw.startsWith('@')) {
                log({ statusCode: 200 })
                return ctx.text(raw)
            }
            const url = mediaUrl(raw)
            if (!url) {
                // 原始 Meting-API 在拿不到直链时返回 404；旧版这里会 302 到 CDN 根路径
                ctx.status(404)
                logStatus = 'error'
                logStatusCode = 404
                logError = 'no url'
                return ctx.json({ error: 'no url' })
            }
            log({ statusCode: 302 })
            // url 成功配额计数：只有真正解析出直链（302）才消耗配额。
            // 键 = ip + server + id，同一首歌重复播放/重试不重复扣；
            // 预检在 abuse-detector 中间件，超限时那里直接 429，请求到不了这里。
            if (!ctx.get('rateLimitExempt')) {
                try {
                    recordUrlSuccess(ip, server, id, getEffectiveAbuseConfig())
                } catch { /* 配额失败不影响正常响应 */ }
            }
            return ctx.redirect(url)
        }

        if (type === 'pic') {
            const url = mediaUrl(data)
            if (!url) {
                ctx.status(404)
                logStatus = 'error'
                logStatusCode = 404
                logError = 'no pic'
                return ctx.json({ error: 'no pic' })
            }
            log({ statusCode: 302 })
            return ctx.redirect(url)
        }

        // 歌词：两个 provider 都返回 { lyric, tlyric } 对象（历史上还有包成数组的写法）
        if (type === 'lrc') {
            if (notModified) {
                log({ statusCode: 304 })
                return ctx.body(null, 304)
            }
            const lyricData = Array.isArray(data) ? (data[0] || {}) : (data || {})
            log({ statusCode: 200 })
            return ctx.text(lyricFormat(lyricData.lyric || '', lyricData.tlyric || ''))
        }

        if (!Array.isArray(data)) {
            // provider 返回 -1 / 非列表，说明该组合实际不支持（防御性兜底）
            ctx.status(400)
            logStatus = 'error'
            logStatusCode = 400
            logError = 'unsupported type'
            return ctx.json({ status: 400, message: '不支持的请求类型', param: { server, type, id } })
        }

        // 列表类：缓存里存全量，按 limit 截断后再拼绝对地址（不复制未超限的数组）
        const rows = applyLimit(data, limit)
        const info = apiLogger.extractSongInfo(rows, type)
        songName = info.name
        songArtist = info.artist

        if (notModified) {
            log({ statusCode: 304 })
            return ctx.body(null, 304)
        }
        log({ statusCode: 200 })
        return ctx.json(absolutize(rows, server, quality))
    } catch (e) {
        // 只有 provider 主动抛出的 UpstreamError 才把原因告诉调用方，
        // 其余异常一律收敛成通用 500，避免把内部细节透出去。
        const isUpstream = e instanceof UpstreamError
        const status = isUpstream ? (Number(e.status) || 502) : 500
        if (status >= 500) console.error('[api]', e?.message || e)

        logStatus = 'error'
        logStatusCode = status
        logError = e?.message || 'unknown error'
        ctx.status(status)

        const body = {
            error: status === 404 ? 'not found' : status === 400 ? 'bad request' : status === 500 ? 'internal server error' : 'upstream unavailable',
        }
        if (isUpstream) body.message = e.message
        return ctx.json(body)
    } finally {
        if (!logged) {
            apiLogger.addLog({
                ip, server, type, requestId: id, status: logStatus, statusCode: logStatusCode,
                durationMs: Date.now() - startTime, songName, songArtist, error: logError, userAgent,
                referer, host,
            })
        }
    }
}
