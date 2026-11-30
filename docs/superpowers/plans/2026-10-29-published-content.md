# Published Content Phase One Implementation Plan

**Goal:** Read and cache published content for Toutiao, Baijiahao, and CSDN accounts, with manual incremental sync, pagination, and original links.

**Architecture:** Platform readers use a dedicated temporary BrowserWindow sharing the account partition. Published snapshots and sync state live separately from local articles. The UI opens from an account row. Existing profile, login, publishing and account data remain intact.

**Tech Stack:** Electron, TypeScript, SQLite/Drizzle, Fastify, React.

## Contract

Platform module `src/main/platform/published-content.ts` exports `SUPPORTED_CONTENT_PLATFORMS`, `readPublishedPage(account: Account, cursor?: string): Promise<PublishedPage>`. Page shape `{ items: PublishedItem[], nextCursor: string | null }`; item `{ externalId: string, title: string, url: string | null, coverUrl: string | null, publishedAt: number | null, contentType: string, platformStatus: string }`. Readers use current-account content-management data only and must reject login/unknown shapes rather than report an empty success. No write actions, publications, or deletions. Observe actual platform pages before finalizing parsers.

Service `publishedContentService.list(accountId, offset=0)` returns `{items,total,lastSyncedAt,lastError,nextCursor,supported}` with cached item IDs/account/platform/lastSeenAt and `sync(accountId, more=false)` returns the same plus `syncedCount`. Fetch a bounded page (20–50 items) per request; upsert by account+externalId, never delete merely absent items. Refresh uses first page, more uses persisted cursor. Single in-flight sync/account; deletion during sync must not write orphan rows. Preserve prior data and cursor on failure, persist error and return an actionable error.

IPC channels `content:list(accountId,offset?)`, `content:sync(accountId,more?)`; HTTP GET `/api/accounts/:id/content?offset=N`, POST `/api/accounts/:id/content/sync` body `{more:boolean}`. List pages up to50 cached records; fetching next remote page follows explicit more action. IPC `content:open(url)` and POST `/api/content/open` use checked HTTPS platform article URLs and system browser; preview UI can use ordinary external anchor.

## Tasks

- [x] Inspect DB, HTTP/IPC bridge, account UI, and live creator-list evidence for three platforms.
- [x] Add isolated migration/store/service tests covering upsert, two accounts with same external ID, pagination, partial failure, genuine empty list, unsupported platform, stale deletion and malformed responses.
- [x] Add `published_contents` and `content_sync_states` tables and safe additive DDL; implement service and routes with bounded validated arguments.
- [x] Build platform-specific readers and pure parser tests from sanitized observed shapes; reject unrecognized payloads, preserve actual status and nullable original URL/time.
- [x] Add account-row entry and separate published-content panel with title, type, platform status, publication time, refresh/load-more, original link, loading/error/empty/unsupported states and last sync time.
- [x] Run main typecheck, renderer build, new isolated smoke tests and existing smoke suites; read real accounts without publishing, validate returned list identity and links.
- [x] Restart exact managed desktop process with final build, check health and content endpoints, report platform support and any remaining limits.

## Verification evidence

- Final main typecheck/full production build and `npm run smoke:content` passed. Strict renderer component graph typecheck passed with TypeScript 7 `--ignoreConfig`.
- Existing 136 smoke checks, auth/settings, account tags, profile extraction and refresh regressions passed. Known Vite config-loader and Node type-stripping advisory messages are nonfatal.
- Real read-only acceptance: Toutiao account 5 cached 10 platform entries and accepted a terminal continuation; Baijiahao account 3 cached 1 article; CSDN accounts 9/10 cached 3/2 articles. Final restarted build re-synced CSDN account 9 successfully (HTTP 200, 3 items), and cache/account isolation survived restart.
- Browser acceptance covered account entry/back navigation, supported cached list, actual CSDN refresh, correct titles/times/statuses/original links and unsupported Zhihu explanation. The temporary browser session and preview server were closed.
- Review regressions fixed: page mismatch validation, unconfirmed empty authentication responses, final login redirect check, CSDN published-tab request completion and concurrent cache pagination stall. CSDN delay/timeout scenarios use an isolated BrowserWindow/DOM fixture; large multi-page CSDN histories remain dependent on the platform's current pagination controls.
- Original links are opened only for supported official HTTPS article routes. Unsupported links (for example some Toutiao micro-post share domains) remain unavailable; no URL is fabricated.
- One platform identity is expected per local account row; changing to another identity requires a new local account row. Full stable remote-identity migration is outside phase one.
- No platform publication/deletion and no local article-state change were performed for acceptance. This work is not committed or pushed.

## Implementation boundaries

No full article body import, metrics, all-history batch crawl, automatic scheduled polling, or changes to local article status. No commits/push unless specifically requested for this work. Preserve pre-existing README/profile work and untracked user files. If a platform requires manual verification, report that state and leave existing cache intact.
