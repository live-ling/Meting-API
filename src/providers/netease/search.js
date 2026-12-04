import { request } from "./util.js"
import { map_song_list } from "./util.js"

export const get_search_songs = async (id, cookie = '', limit = 30) => {

    const data = {
        s: id,
        type: 1,
        // 上游支持 limit：默认 30，调用方可用 &limit= 指定（在 api.js 里已夹到 1~50）
        limit: Number(limit) || 30,
        offset: 0,
        total: true,
    }

    const res = await request('POST', `https://interface.music.163.com/eapi/cloudsearch`, data, {
        crypto: 'eapi',
        cookie: cookie || {},
        url: '/api/cloudsearch/pc'
    })

    if (!res || !res.result) {
        return []
    }

    return map_song_list(res.result)

}
