# Remaining Platform Content Metadata Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development or executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Extend the existing per-account read-only cache to 知乎、微信公众号、博客园、搜狐号、小红书、抖音、视频号, synchronizing only title, original URL, publication time, content type and platform status as confirmed by the user.

**Architecture:** Keep the existing three readers stable. Route additional platforms to focused article, social and video adapter modules using an isolated sandboxed BrowserWindow in the owning account partition. Each adapter exports its exact content-list home map and `read…ContentPage(platform: string, cursor: string | undefined, execute: (code: string) => Promise<unknown>): Promise<PublishedPage>`. Adapters must validate observed response/DOM shapes and pagination; failure never returns a fabricated empty page. No body, image downloads, new tables, publishing actions or account-browser viewer.

**Tech Stack:** Electron, TypeScript, existing SQLite/Drizzle content service, React, Node assert/VM smoke scripts.

---

## Scope and acceptance
- Use actual creator-list DOM/network evidence from the existing desktop local diagnostic API only after confirming no queued/running distributions; never run another Electron process against live userData.
- Diagnostics are read-only: navigate list pages, inspect DOM/resource paths and read list responses; do not publish, delete, edit, bypass verification, dump cookies/tokens/signatures, or download bodies/media. Existing worker navigations must not overlap across accounts.
- Existing platform status text stays separate from public access hints. Numeric status is not guessed; unknown means unknown. Missing original links/times remain null, never fake URLs/times. Empty, expired login, malformed response and verification must be distinguished.
- Keep all unrelated dirty workspace changes. No commits, pushes, dependency upgrades or application restart without necessity.

## Task 1: Calibrate article-platform adapters
**Files:** create `src/main/platform/published-content-articles.ts`; create `scripts/smoke-published-articles.cjs`.
- [x] Inspect live metadata-only lists for Zhihu account 1, cnblogs accounts 11/12, Sohu account 13 via `/api/accounts/:id/eval` (dedicated accounts; check active distributions first).
- [x] Record red tests with sanitized observed structures; expect assertions to fail before the module exists.
- [x] Export `ARTICLE_CONTENT_HOMES` and `readArticleContentPage` using bounded reads and native pagination. Export normalization functions for fixtures, strict shape/ID validation and status preservation.
- [x] Run fixture/VM cases covering nonempty/empty, pagination, expired/malformed, unavailable link/time, exact large IDs; report evidence and limitations.

## Task 2: Calibrate video-platform adapters
**Files:** create `src/main/platform/published-content-video.ts`; create `scripts/smoke-published-video.cjs`.
- [x] Inspect creator content management for Douyin accounts 15/16 and Channels account 17 without modifying content.
- [x] Run fail-first sanitized response/DOM fixtures and implement `VIDEO_CONTENT_HOMES` / `readVideoContentPage` with opaque cursor validation where native API requires it; do not reconstruct signed requests.
- [x] Verify bounded waits and pagination, empty/error distinction, mixed image/video types, native statuses, missing original URL and large-ID precision. Read only metadata, not media/content body.

## Task 3: Calibrate social-platform adapters
**Files:** create `src/main/platform/published-content-social.ts`; create `scripts/smoke-published-social.cjs`.
- [x] Inspect WeChat MP accounts 7/8 and Xiaohongshu account 14 list pages. Keep tokens/signatures inside the owning page; do not log them.
- [x] Write/run red response or DOM fixtures for observed structures, then export `SOCIAL_CONTENT_HOMES` / `readSocialContentPage` with strict normalization and pagination.
- [x] Verify empty/invalid/login responses, image/video type labels, unknown statuses, nullable links/times, account session isolation.

## Task 4: Integrate runtime, safe links and UI availability
**Files:** modify `src/main/platform/published-content.ts`, `src/main/services/published-content-service.ts`, `src/renderer/src/pages/PublishedContent.tsx`, `scripts/smoke-published-reader.cjs`, `scripts/smoke-published-content.cjs`, `package.json`; add focused safe-link fixture script/helper if necessary.
- [x] Add fail-first contract cases for seven platform support flags and exact official original-link routes; reject creator edit/delete URLs, credentials, unexpected hosts/ports and dangerous schemes.
- [x] Keep legacy reader behavior stable; new readers share isolated-window timeout, origin/login validation and finally destruction. Adapters own readiness and cursor validation.
- [x] Expand renderer availability using backend support and safe original-link rules. Retain native platform status and cached error retention; per the later user request, remove verbose access banners, per-row hints and tooltips. Remove obsolete phase-one platform copy.
- [x] Register all new regression scripts in `smoke:content`; update legacy VM mocks only to recognize new adapter imports.

## Task 5: Review and verify
- [x] Review scope against user metadata-only request, then independently review parsing/pagination/session isolation and security.
- [x] Run `npm run typecheck`, `npm run build`, `npm run smoke:content`, `npm run smoke`, auth/settings/tags/profile regressions and `git diff --check`.
- [x] Complete final isolated-window runtime acceptance for all six additional usable platforms: MP 7/8, Blog园 11/12, Sohu 13, XHS 14, Douyin 15/16 and Channels 17. Channels final rebuilt sync/cache/terminal checks pass with one video, native status `1`, null original URL and an actual publication timestamp. Zhihu 1 explicitly reports its creator-account restriction and retains its cache. Future scheduled task 3 is preserved; no due/running task was interrupted.
- [x] Record verification evidence and remaining limitations below. Six additional usable platforms have passed actual isolated-window synchronization and local-cache acceptance; the overall seven-platform objective remains incomplete only because a usable Zhihu success path requires an eligible account and calibration.

## Evidence and remaining limitations — 2026-10-30

### Implemented scope
- Additional article/social/video readers run inside the existing per-account isolated sandbox window. No remote publishing/edit/delete actions, content bodies or media downloads were introduced.
- Shared backend/frontend support and exact official original-link policy cover the ten registered platform keys. This denotes routed capability, **not successful calibration of every account**: the Zhihu success path is not implemented/verified; the reader reports the actual creator restriction or an explicit unverified-list error, never fake empty success.
- Native statuses, including `仅自己可见` and unknown numeric Channels status `1`, remain unchanged. Missing URL/time stays null. XHS unobserved zero-count lists fail conservatively rather than being accepted as empty.
- Review fixes include guarded MP/XHS continuation boundaries, MP preceding-batch replay, nullable URL/status association with ambiguity rejection, nonempty unknown article statuses, and adjacent Blog园 pagination traversal. Independent bounded re-review confirmed all five original findings resolved.
- Actual Blog园 account 12 article pager is `第\n1\n篇, \n共1篇\n1\n10\n/页`. Its single-index form passes generated-probe tests and the final rebuilt desktop now successfully synchronizes account 12 posts plus articles.
- XHS first-load skeleton `全部 0` previously caused immediate conservative failure. The reader now waits through transient zero counts within its existing 65-probe bound; persistent zero still fails closed. A generated DOM regression observes three skeleton snapshots then actual metadata; real isolated account 14 synchronization now succeeds.
- Channels isolated execution exposed the exact framework error `此报错可以忽略，iframe主动中断主应用代码在子应用运行`. In-page stage probes confirmed the throw at `doc.querySelector('.post-list')` inside `findList` during iframe initialization, including two immediate probes after root navigation with no artificial delay. The final reader catches only this exact sentinel around `findList`, waits the existing 200 ms, and continues within the original 20-second deadline without clicking the menu. Unknown errors propagate. Earlier whole-script 250 ms retries failed runtime acceptance and were removed. Generated DOM regressions prove three interrupted probes followed by real metadata, persistent interruption deadline with no navigation, and unknown errors failing closed; final isolated-window acceptance is recorded below.

### Verification completed
- Final-source `npm run typecheck`, main build, all `smoke:content` regressions and `git diff --check` pass after the scoped Channels fix. Baseline `npm run smoke` also passes with the added CSDN native editor regression. The final video suite has 28 checks covering exact transient iframe query interruption, bounded failure without navigation, unknown exceptions, guarded cursors and metadata validation.
- Baseline `npm run smoke`: 136 checks passed; auth/settings/tags/profile/profile-refresh suites also passed. Expected non-Electron fixtures and existing Vite/Node warnings are not failures.
- Metadata-only live adapter calibration: MP 7 = 8 (two explicit private statuses, one null publication timestamp); MP 8 = 3; Blog园 11 = 2 posts + 5 articles; Sohu 13 = 3; XHS 14 = 5 (one video marked 未通过, four notes with no explicit status; URLs/times null); Douyin 15 = 8 (7 image/text + 1 video), 16 = 4 image/text; Channels 17 = 1 video (raw status `1`, no supplied public URL). Multi-page cases beyond these live snapshots are fixture-tested, not claimed live-tested.
- Actual rebuilt isolated-window API/cache acceptance: MP 7 = 8 (two explicit private labels, one null time), MP 8 = 4; Blog园 11 = 3 posts + 5 articles (8 total), Blog园 12 = 3 posts + 1 article (4 total); Sohu 13 = 3; XHS 14 = 5 (four 未标明状态, one 未通过, all URL/time null); Douyin 15 = 8, 16 = 4. Checks include per-account cache, successful timestamp/error reset, terminal continuation, native status and null-field preservation. Counts differ from earlier calibration because the user published additional content in the interim. Channels 17 final rebuilt isolated-window sync returns one video, raw status `1`, one null original URL and no null publication timestamps; cache and terminal continuation checks pass.
- Zhihu restriction retention was verified via the real isolated sync API: HTTP 502 with `metadata-only article reader: 该账号类型无法开通创作中心`, local total unchanged at 0.
- Zhihu account 1 creator center reports `该账号类型无法开通创作中心`. A successful Zhihu list requires an account with accessible creator content and further calibration; not claimed complete.
- Browser visual acceptance remains unverified because the existing browser extension does not implement cooperation RPC. No workaround/browser-policy bypass was used.

### Next safe action
1. Keep the final verified desktop running. Task 2 was successfully submitted once for the separate CSDN repair; unrelated task 3 remains scheduled for the future and was not modified.
2. Calibrate a successful Zhihu content list only when an eligible account is available. Report the account limitation honestly; do not treat routed support or an explicit error as successful Zhihu synchronization.

No commits/pushes/dependency changes were made for this expansion; unrelated dirty workspace files were preserved.
