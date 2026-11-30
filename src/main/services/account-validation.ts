import { z } from 'zod'
import { PLATFORM_KEYS } from '../platform/specs'
import type { PlatformKey } from '../platform/types'

/** Shared by HTTP and the service (including IPC callers). */
export const accountCreate = z.object({
  platform: z.enum(PLATFORM_KEYS as [PlatformKey, ...PlatformKey[]]),
  note: z.string().nullable().optional(),
  tags: z.string().nullable().optional(),
})

/** Account identity and session partition cannot be changed by metadata edits. */
export const accountPatch = z.object({
  nickname: z.string().nullable().optional(),
  avatarUrl: z.url().refine((url) => /^https?:\/\//i.test(url), 'Avatar must use HTTP(S)').nullable().optional(),
  note: z.string().nullable().optional(),
  tags: z.string().nullable().optional(),
  status: z.enum(['online', 'offline', 'expired', 'checking']).optional(),
  lastCheckedAt: z.number().int().nullable().optional(),
  /**
   * 网页那侧的账号 id。允许写入是因为「网页先建行、客户端再建号」这个顺序
   * 无法倒过来：uuid 只有服务端能生成。分区名与本地 id 不受影响。
   */
  platformAccountId: z.string().min(1).max(64).nullable().optional(),
}).strict().refine((patch) => Object.values(patch).some((value) => value !== undefined), {
  message: 'At least one account field must be provided',
})

export type AccountPatch = z.infer<typeof accountPatch>
