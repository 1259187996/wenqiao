# Safe dispatch lifecycle implementation plan

> **For agentic workers:** Use subagent-driven-development task-by-task with spec and quality review. Do not commit or operate production tasks.

**Goal:** Bound and stop publishing safely, preserve submission uncertainty, display accounts, and persist explicit manual completion.

**Architecture:** Each auto/fill/probe attempt claims a durable UUID with compare-and-set updates and owns a dedicated window sharing only the account partition. Revocable runtime bounds calls and total duration and destroys only its window. Manual handoffs and uncertain outcomes remain non-schedulable until explicit version-matched reconciliation.

**Tech Stack:** Electron, TypeScript, SQLite/Drizzle, Fastify, React, Zod, Node assert/VM fixtures.

## Approved safety constraints
User approved on 2026-11-02. Preserve uncommitted work on the current feature branch: integrations depend on uncommitted schema/routes/UI, so no reset/stash/branch switch. No actual publish/retry/restart or production state changes during implementation. Records #5/#6/#7 require reconciliation, not guessed success. Do not automatically release the old blocked production queue.

States: pending/running/awaiting_manual/needs_review/success/failed/canceled. Modes auto/manual_prepare/probe; submission not_sent/possibly_sent; result automatic/manual_confirmed. Only pending is scheduler eligible. Account-level handoff or uncertain result blocks new automation. Cancel before possible submission becomes canceled; after it becomes needs_review. Retry needs_review requires explicit duplicate-risk acknowledgment. Confirmation requires confirmed:true and matching attemptId.

## Task 1: bounded runtime (agent-owned)
Files: src/main/platform/dispatch-runtime.ts (new), session-manager.ts, executor.ts, csdn-editor.ts if needed; scripts/smoke-dispatch-runtime.cjs.
- [x] Write red deferred-window test: start run, stop, resolve old eval; assert no later input and exact window destroyed.
- [x] Implement `DispatchRuntime(win,{timeoutMs:180000,callTimeoutMs:5000,onPhase,onSubmission})`, guarded `.window`, `.run(work)`, `.stop(reason)`, `.dispose()`, `.assertActive()`, `.phase(value)`, `.markSubmission()`, `.submitted`.
- [x] Implement sessionManager createAttemptWindow(account,attemptId), revealAttemptWindow(attemptId,expected), closeAttemptWindow(attemptId,expected). Never destroy login/replacement windows.
- [x] Bound navigation/eval/input/CDP and diagnostics; check capability before/after awaits; destroy injected scripts on stop. markSubmission persists before potentially publishing click. CSDN exact quota message produces quota_exceeded, not draft success.
- [x] `node scripts/smoke-dispatch-runtime.cjs` passes navigation/title/tag/result/diagnostic hangs, late continuation, exact teardown and quota cases.

## Task 2: migration and coordinator (parent)
Files: src/main/db/schema.ts, index.ts, dispatch-migration.ts (new); src/main/services/dispatch-service.ts; scripts/smoke-dispatch-lifecycle.cjs (new).
- [x] Red old-DB fixture: reopen twice and assert account partition/row IDs/sentinel rows unchanged; lifecycle columns available.
- [x] Add nullable attemptId, mode, phase, startedAt, finishedAt, deadlineAt, resultSource, confirmedAt, handedOffAt, instruction, errorCode, accountNickname/accountNote and not_sent-default submissionDisposition. PRAGMA+ALTER is idempotent; no state rewrite in getDb.
- [x] Red coordinator fixtures: hanging publish cancel before/after submit, old resolve cannot overwrite terminal/new attempt or mark article, late finally cannot clear newer owner.
- [x] Synchronous UUID CAS claim before first await; auto pending-only; fill/probe pending/failed/canceled only and same coordinator. Each attempt owns dedicated runtime window.
- [x] Fill success -> awaiting_manual with token/instruction and retained raw handoff window; scheduler excludes it. Reopen reveals same window without navigation/refill. ConfirmManual validates token/confirmed/outcome, optional safe platform HTTPS URL/actual timestamp; CAS and durable manual_confirmed provenance.
- [x] Retry uncertain requires acknowledgment. Startup recovery only desktop single-instance owner; orphan running -> needs_review, never pending; handoffs preserved. Scan-in-flight gate and accurate executed count.
- [x] `node scripts/smoke-dispatch-lifecycle.cjs` => PASS.

## Task 3: contracts/UI (after service interface stable)
Files: src/main/server/http.ts, src/main/index.ts, src/main/server/standalone.ts, src/renderer/src/lib/api.ts, src/renderer/src/pages/Dispatch.tsx, mcp/server.mjs; package.json.
- [x] Add strict positive IDs, authoritative cancellation response, confirm-manual/reopen actions and retry acknowledgment through shared service in HTTP/IPC/MCP.
- [x] UI account nickname+note+#id fallback, phase/timing/provenance/status, stop and manual-result actions with in-flight disabling/error handling. Preserve existing scope guards.
- [x] Dialog requires explicit result and acknowledgment; fill/window close never success. Needs_review never silently retries. Uncertain/manual statuses are never retried blindly.
- [x] Isolated route/UI tests cover wrong token, double confirm, invalid state/URL, same-platform accounts/deleted fallback.

## Task 4: verification/review
- [x] Run `npm run typecheck && npm run build && npm run smoke && npm run smoke:content && npm run smoke:dispatch && git diff --check` (no production calls/publication).
- [x] Fresh spec review then quality review; resolve all correctness/race findings and re-run.

## Verification evidence (2026-11-02, implementation only)
- Final verification after the last pending-cancel UI fix completed at 19:17, exit 0: `npm run typecheck && npm run build && npm run smoke && npm run smoke:content && npm run smoke:dispatch && git diff --check`. Renderer built 38 modules. All 81 UI/brand-authorization/MCP fixtures plus runtime, owner, migration, service/HTTP and existing smoke suites pass. Node experimental and Vite future-config warnings are nonfatal.
- Initial integrated `npm run typecheck && npm run build && npm run smoke && npm run smoke:content && npm run smoke:dispatch && git diff --check` completed exit 0. Includes the 136 baseline checks, native CSDN fixture, content readers/router/cache, runtime bounds/revocation, additive migration, owner exclusion, service/HTTP, 30 legacy UI/consumer fixtures and 4 MCP fixtures.
- Red-to-green review fixes: login redirect cannot be automatic success; probe issues at most one potential submission; review-stop checks live owner and destroys its exact retained window; all possibly-sent refill/probe/run require explicit-risk retry first; missing legacy-owner proof cannot alter legacy rows or release the queue; guarded Zhihu second click requires a verified draft plus visible publishing-settings evidence and URL revalidation.
- Independent backend safety re-review reports no remaining important finding in runtime/coordinator/ownership scope. Conservative Zhihu markers can require manual review after platform UI changes.
- Actual default BrandDispatch integration is complete alongside the preserved LegacyDispatch surface. Protected brand commands validate fixed owner/sender, task identity, strict payloads and exact attempt tokens. Generated offline suites now cover 28 default-brand UI cases, 19 brand authorization cases, 30 legacy UI/consumer cases and 4 MCP cases (81 total); the last UI-only regression verifies that a frozen-owner pending task remains cancellable after resource unlink while publishing and all other writes stay disabled.
- No production tasks, publication, retry, queue release, desktop restart, commit or push performed during this implementation. In particular records #5/#6/#7 have not been guessed successful or retried. The currently running old desktop does not receive new main-process code until an explicitly planned restart/reconciliation.
- Final consumer review found that unlinking/deleting an article/account during a live task could hide Stop. Cancellation alone will use immutable frozen workspace/brand/task ownership plus unchanged original row IDs, not current resource-link existence. A live brand and exact ownership remain required; legacy, wrong-brand, deleted-brand and tampered rows stay denied. Publishing, retry, fill, reopen and confirmation retain all current-resource checks. A separate stop capability avoids reopening any publishing permission and keeps emergency local teardown reachable.
- No real-browser visual acceptance yet; UI assertions use offline React DOM fixtures. All databases/windows in safety tests are temporary/mocked.
- [x] Record passing evidence, visual/live limits and unchanged production records. No production restart until safe reconciliation prevents old pending manually-filled records from resubmitting.
