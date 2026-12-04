/**
 * `limit` 参数（2026-12-04 补上，之前是"静默忽略"）
 *
 * 依据：`access (3).log` 里 **184 次调用带了 `limit=`**（85 次来自同一个 Android WebView，
 * 68 次来自通用 `Mozilla/5.0`），全部被无视——调用方以为生效了，实际固定 30 条。
 * 这类"文档说没有、客户端一直在用"的参数，要么实现，要么明确拒绝，不要静默。
 *
 * 语义（按 type 分三种）：
 *   - search：真正的条数上限，透传给上游（网易云 cloudsearch 支持 limit），1~50，默认 30。
 *   - playlist / song / album / artist：列表类，缓存里存全量，返回时截断，1~200，默认全量。
 *   - url / pic / lrc：单对象，limit 无意义 → 打 `X-Limit-Ignored`，不报错（兼容老客户端）。
 *
 * 注意：search 的 limit 会改变上游请求，必须进缓存键；列表类的 limit 只影响响应切片，
 * 所以缓存键不变（同一份全量数据服务所有 limit），只影响 ETag。
 */

/** 每个 type 的 limit 上限 + 默认值；不在表里的 type 视为不支持 */
export const LIMIT_RULES = {
    search: { max: 50, defaultValue: 30 },
    playlist: { max: 200, defaultValue: null },
    song: { max: 200, defaultValue: null },
    album: { max: 200, defaultValue: null },
    artist: { max: 200, defaultValue: null },
}

/** 该 type 是否接受 limit */
export const supportsLimit = (type) => Object.hasOwn(LIMIT_RULES, type)

/**
 * 归一化 limit。
 * @returns {number|null} null = 未指定（用默认行为）；调用方用 supportsLimit 先判断是否支持
 * @throws {RangeError} 传了非整数或越界时，由调用方转成 400
 */
export const normalizeLimit = (raw, type) => {
    const rule = LIMIT_RULES[type]
    if (!rule) return null
    if (raw === undefined || raw === null || raw === '') return rule.defaultValue
    const text = String(raw).trim()
    if (!/^\d+$/.test(text)) throw new RangeError(`limit 必须是正整数（1~${rule.max}）`)
    const value = Number(text)
    if (value < 1 || value > rule.max) throw new RangeError(`limit 超出范围：${value}（可选 1~${rule.max}）`)
    return value
}

/** 列表类按 limit 截断；limit 为空或 >= 长度时原样返回（不复制，省内存） */
export const applyLimit = (list, limit) => {
    if (!Array.isArray(list) || !limit || limit <= 0) return list
    return list.length > limit ? list.slice(0, limit) : list
}
