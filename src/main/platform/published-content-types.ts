/** Normalized, read-only platform snapshot. All timestamps are milliseconds since epoch. */
export interface PublishedItem {
  externalId: string
  title: string
  url: string | null
  coverUrl: string | null
  publishedAt: number | null
  contentType: string
  platformStatus: string
}

export interface PublishedPage {
  items: PublishedItem[]
  nextCursor: string | null
}

export interface CachedPublishedItem extends PublishedItem {
  id: number
  accountId: number
  platform: string
  lastSeenAt: number
}

export interface PublishedContentList {
  supported: boolean
  items: CachedPublishedItem[]
  total: number
  lastSyncedAt: number | null
  lastError: string | null
  nextCursor: string | null
}

export interface PublishedContentSync extends PublishedContentList {
  syncedCount: number
}
