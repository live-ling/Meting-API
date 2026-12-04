/**
 * server 参数别名与错误提示（唯一事实来源）
 *
 * 依据：`access (3).log`（2026-11-24 ~ 12-04）里
 *   - `server=qq` 28 次、`server=qqmusic` 1 次 → 全 400（名字写错，正确是 tencent）
 *   - `server=nete` 1 次 → 400
 *   - `server=qishui` 12 次、`sogou` 12 次、`migu` 3 次、`xiami` 1 次 → 400（本服务没有这些音源）
 *   - `server=Netease`、前后带空格等大小写/空白问题也走同一处兜底
 *
 * 客户端这些写法几乎都来自「别家 Meting 部署的文档」：
 * 与其让它们撞 400 去猜，不如把常用别名映射到我们的规范值，
 * 剩下的确实不支持的名字，就一次性把「支持哪些」说清楚。
 */

/** 别名 → 规范 server 名。键必须是小写、已 trim。 */
export const SERVER_ALIASES = {
    // QQ 音乐：官方 Meting 用 tencent，很多人凭直觉写 qq
    qq: 'tencent',
    qqmusic: 'tencent',
    'qq-music': 'tencent',
    tencentmusic: 'tencent',
    // 网易云：各种缩写
    nete: 'netease',
    neteasecloud: 'netease',
    '163': 'netease',
    '163music': 'netease',
    wyy: 'netease',
    // 酷狗
    kugoumusic: 'kugou',
    kg: 'kugou',
}

/** 规范化 server：小写 + 去空白 + 查别名表。未知名字原样返回，交给上层报错。 */
export const normalizeServerName = (raw) => {
    const key = String(raw ?? '').trim().toLowerCase()
    if (!key) return key
    return SERVER_ALIASES[key] || key
}

/** 「支持哪些」的提示尾巴，错误信息与首页文案共用同一句。 */
export const supportedServerHint = (supported = []) => {
    const list = supported.length ? supported.join(' / ') : 'netease / tencent / kugou / baidu / kuwo'
    return `可选值：${list}（QQ 音乐请用 tencent，不要用 qq）`
}

export const unknownServerMessage = (raw, supported = []) =>
    `server 参数不合法${raw ? `：${raw}` : ''}，${supportedServerHint(supported)}`

/**
 * server 合法但 type 不被该平台支持。
 * 腾讯的 search 是最常见的坑（`server=tencent&type=search` 线上 300 次里必然 400），
 * 所以带上「换哪个平台」的建议，而不是只说"不支持"。
 */
export const unsupportedTypeMessage = ({ server, type, types = [] }) => {
    const hint = type === 'search' && server === 'tencent'
        ? '；搜索请用 server=netease'
        : (type === 'artist' && server === 'tencent' ? '；歌手歌曲请用 server=netease' : '')
    return `server=${server} 不支持 type=${type}，可选：${types.join(' / ')}${hint}`
}
