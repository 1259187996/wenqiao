/**
 * 本机的平台 key ↔ 网页那一侧的平台 id。
 *
 * 两边各自先有了这套名字，改任何一边都要迁移历史数据，所以这里只做翻译：
 * 本机 `gongzhonghao` 就是网页的 `wechat_mp`，本机 `toutiaohao` 就是网页的
 * `toutiao`。翻译表之外的组合一律返回 null，调用方据此拒绝而不是猜。
 *
 * 只列两边都认的：本机的 `cnblogs`、`weixin_channels` 网页没有对应 id，
 * 网页的 `netease`/`sina`/`qq_om`/`ifeng`/`bilibili`/`kuaishou`/`weibo`/
 * `jianshu`/`website` 本机没有适配器。发不出去的平台不该被报成可用。
 */
import type { PlatformKey } from './types'

/** 本机 → 网页。 */
const REMOTE_IDS: Partial<Record<PlatformKey, string>> = {
  zhihu: 'zhihu',
  baijiahao: 'baijiahao',
  toutiaohao: 'toutiao',
  gongzhonghao: 'wechat_mp',
  csdn: 'csdn',
  cnblogs: 'cnblogs',
  juejin: 'juejin',
  sohu: 'sohu',
  netease: 'netease',
  xiaohongshu: 'xiaohongshu',
  douyin: 'douyin',
  weixin_channels: 'weixin_channels',
}

const LOCAL_KEYS = new Map<string, PlatformKey>(
  Object.entries(REMOTE_IDS).map(([local, remote]) => [remote, local as PlatformKey]),
)

/** 本机平台 → 网页平台 id；网页不认识这个平台时返回 null。 */
export function toRemotePlatform(key: string): string | null {
  return REMOTE_IDS[key as PlatformKey] ?? null
}

/** 网页平台 id → 本机平台 key；本机没有适配器时返回 null。 */
export function fromRemotePlatform(id: string): PlatformKey | null {
  return LOCAL_KEYS.get(id) ?? null
}

/** 本机能发布的平台（用于向网页声明能力，与 `toRemotePlatform` 同源）。 */
export function remotePlatformIds(): string[] {
  return Object.values(REMOTE_IDS).filter((id): id is string => typeof id === 'string')
}
