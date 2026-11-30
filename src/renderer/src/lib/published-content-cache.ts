import type { PublishedContentList } from './api'

/** Reload an ordered cache prefix so another client's inserts cannot strand pagination. */
export async function readCachedPrefix(
  readPage: (offset: number) => Promise<PublishedContentList>,
  target: number,
): Promise<PublishedContentList> {
  let result = await readPage(0)
  let offset = result.items.length
  if (offset === 0) return result
  while (offset < Math.min(target, result.total)) {
    const next = await readPage(offset)
    if (next.items.length === 0) break
    offset += next.items.length
    result = { ...next, items: [...new Map([...result.items, ...next.items].map(item => [item.id, item])).values()] }
  }
  return result
}
