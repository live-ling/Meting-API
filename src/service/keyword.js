/**
 * 搜索关键词归一化
 *
 * 线上（`access (3).log`，2026-11-24 ~ 12-04）1,476 次 search 只对应 326 个关键词，
 * 但同一个词有多种写法：前后空格、连续空格、零宽字符、全角字母/数字/括号。
 * 归一后：1) 命中同一份缓存；2) 不会把脏关键词原样打到上游。
 *
 * NFKC 会把全角 ASCII 折成半角（ＡＢＣ → ABC，（）→ ()），汉字本身不受影响。
 */
export const normalizeKeyword = (raw) => String(raw ?? '')
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

export default normalizeKeyword
