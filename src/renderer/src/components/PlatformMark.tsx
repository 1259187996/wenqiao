import { IconWorld } from '@tabler/icons-react'

/** 本地平台 key → 主站同款彩色平台 favicon（位于 src/renderer/public/platform-icons/）。 */
const PLATFORM_ICON_FILE: Record<string, string> = {
  zhihu: 'zhihu.ico',
  baijiahao: 'baijiahao.ico',
  toutiaohao: 'toutiao.ico',
  toutiao: 'toutiao.ico',
  gongzhonghao: 'wechat_mp.ico',
  wechat_mp: 'wechat_mp.ico',
  csdn: 'csdn.ico',
  cnblogs: 'cnblogs.ico',
  juejin: 'juejin.ico',
  sohu: 'sohu.ico',
  netease: 'netease.ico',
  xiaohongshu: 'xiaohongshu.ico',
  douyin: 'douyin.ico',
  weixin_channels: 'weixin_channels.ico',
}

export function PlatformMark({
  platform,
  size = 18,
  className = '',
}: {
  platform: string
  size?: number
  className?: string
}) {
  const file = PLATFORM_ICON_FILE[platform]
  if (!file) {
    return (
      <span
        className={`wq-platform-fallback ${className}`}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <IconWorld size={Math.max(12, size - 2)} stroke={1.8} />
      </span>
    )
  }
  return (
    <img
      src={`./platform-icons/${file}`}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className={`wq-platform-mark ${className}`}
      style={{ width: size, height: size }}
    />
  )
}
