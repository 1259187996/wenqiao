import { useEffect, useState } from 'react'
import { PlatformMark } from './PlatformMark'

/** 主站用户圆形头像（图片加载失败或为空时自动退回首字渐变圆标）。 */
export function UserAvatar({
  src,
  name,
  size = 32,
}: {
  src?: string | null
  name?: string | null
  size?: number
}) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])

  const initial = (name?.trim() || '用').slice(0, 1).toUpperCase()
  const showImg = Boolean(src && !failed)

  return (
    <span
      className="wq-avatar"
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.42)) }}
      title={name ?? undefined}
    >
      {showImg ? (
        <img
          src={src!}
          alt={name || '用户头像'}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>{initial}</span>
      )}
    </span>
  )
}

/** 平台账号头像 + 右下角平台角标（无头像时直接展示平台标志）。 */
export function PlatformAccountAvatar({
  platform,
  avatarUrl,
  name,
  size = 30,
}: {
  platform: string
  avatarUrl?: string | null
  name?: string | null
  size?: number
}) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [avatarUrl])

  if (!avatarUrl || failed) {
    return <PlatformMark platform={platform} size={size} />
  }

  return (
    <span className="wq-platform-avatar-wrap" style={{ width: size, height: size }}>
      <img
        className="wq-platform-avatar-img"
        src={avatarUrl}
        alt={name || platform}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
      <span className="wq-platform-avatar-badge">
        <PlatformMark platform={platform} size={14} />
      </span>
    </span>
  )
}
