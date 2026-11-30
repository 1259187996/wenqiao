/**
 * 从文章标题里拆出「话题候选词」。
 *
 * 为什么需要（2026-11-26 用户反馈「知乎经常发布失败」）：
 * 知乎没有文章话题时「发布」按钮是**禁用**态，而网页端下发发布任务时根本不带
 * `tags`（实测：`articles.tags` 为空，hub 的 payload 里也没有 tags 字段），
 * 于是自动发布必然卡在「发布按钮不可点」上。
 *
 * 这里只做「拆候选」，能不能真的选中由平台的话题搜索决定：`addTopic` 会逐个
 * 拿去搜，选中哪个会写进日志。所以宁可多给几个候选，也不要在这一步就放弃。
 */
export interface TopicKeywordSource {
  title?: string | null
  tags?: string[] | string | null
}

/** 候选词的字符上限：平台话题名很少有超过 16 个字的，太长的句子搜不出东西。 */
const MAX_LENGTH = 16

function splitTags(tags: TopicKeywordSource['tags']): string[] {
  if (!tags) return []
  if (Array.isArray(tags)) return tags.map((t) => String(t ?? ''))
  return String(tags).split(/[,，\s]+/)
}

export function topicKeywords(article: TopicKeywordSource): string[] {
  const out: string[] = []
  const push = (raw: string | undefined | null) => {
    const value = String(raw ?? '')
      .trim()
      .replace(/^[\s"'「『(（【]+/, '')
      .replace(/[\s"'」』)）】]+$/, '')
    if (!value || value.length > MAX_LENGTH || out.includes(value)) return
    out.push(value)
  }

  // 任务自带的话题永远优先：那是人明确选的，别用猜的覆盖它
  for (const tag of splitTags(article.tags)) push(tag)

  const title = String(article.title ?? '').trim()
  if (title) {
    const head = title.split(/[，。？！,?!；;：:|｜、]/)[0] ?? ''
    // 「X是什么」这类问句去掉疑问尾巴，最接近平台上的话题名，先试它
    push(head.replace(/(是什么|是什么意思|有哪些|怎么做|怎么样)$/, ''))
    // 英文/数字串多是产品名或领域名（GEO、AI、ChatGPT）
    for (const token of title.match(/[A-Za-z][A-Za-z0-9+.#-]{1,19}/g) ?? []) push(token)
    // 最后才用没去尾巴的整句：它通常不是真实话题名，但聊胜于无
    push(head)
  }

  return out.slice(0, 3)
}
