# Persistent local sign-in implementation plan

**Goal:** Normal login/register wording, persistent local entry session and explicit logout; reference the user's account-menu screenshot without inventing cloud identity, teams or API quota.
**Architecture:** Renderer-only versioned local session stores normalized email and signedInAt, never password/token. App restores it before brand hooks run; explicit logout removes it before leaving workspace. This is a local entry preference, not server authorization. Preserve navigation guards and all production queues.
**Tech:** React, TypeScript, browser localStorage, offline React DOM/VM fixtures.

## Scope and interfaces
- `src/renderer/src/lib/local-session.ts`: `LocalSession={version:1,email:string,signedInAt:number}`; read validates exact safe shape and ignores corrupt/unsupported data; save constructs allowlisted record; clear removes only its own key. Storage errors surfaced on writes so persistence is never silently promised.
- `src/renderer/src/pages/AuthScreen.tsx`: callback `(email:string)=>void`; validate existing email/password/confirmation; submit enters directly (no ready/demo screen), visible write failures; normal autocomplete and registration wording. No backend requests, password persistence or invented legal/remote recovery claims.
- `src/renderer/src/components/UserMenu.tsx`: props email,onLogout,onSettings,onOpenLogs. Account trigger, identity, account center, settings, open logs, logout. Escape/outside-click close and focus handling. No nonfunctional team/theme/quota items.
- `src/renderer/src/App.tsx`: lazy read local session; `authenticated=Boolean(session)`; login writes session then updates state; logout inside navigation.request clears session before state reset. Show menu in sidebar for desktop and browser preview. Clear toast on logout, preserve navigation confirmation.
- `src/renderer/src/index.css`: scoped account menu and auth refinements only, matching existing neutral desktop.

## Steps
- [x] Write fail-first local-session and real AuthScreen interaction fixtures in `scripts/smoke-auth-session.cjs`; expand `scripts/smoke-auth-ui.cjs` obsolete demo assertions to current boundaries. Cases: fresh, restore/new instance, malformed/unsupported, allowed keys only, failed writes, explicit logout, login validation, register confirmation, no demo visible.
- [x] Implement minimal session module and App wiring. Never write password or affect main/database/API.
- [x] Update AuthScreen and add user menu with scoped CSS and DOM tests; login direct callback only after validation, error stays in form.
- [x] Run auth fixtures, existing brand/dispatch UI and full build/typecheck; independent read-only review. Document no real-browser visual acceptance if browser bridge unavailable.
- [x] Record results, no commit/push or production restart.

## Final verification (2026-11-03)
- Auth gate: 14 boundary assertions plus 25 passing behavioral tests (session 6, AuthScreen/UserMenu 13, App 6). Includes new-instance restore, explicit logout in desktop/preview, guard veto, corrupt/blocked storage and write/remove failure handling.
- Project typecheck and full production build passed; renderer built 42 modules. The existing TypeScript configuration checks main/preload; Vite transforms renderer code rather than performing a full renderer typecheck.
- Baseline smoke passed (136 checks plus CSDN editor regression); navigation and adjacent brand state 22 / workspace 6 / settings 4 / dispatch 38 tests passed. Updated isolated desktop QA's login/logout selectors; syntax check passed, but the desktop QA script was not executed this round.
- Final aggregate run reached only a trailing blank line failure in the stylesheet diff check. Removed that blank line; fresh auth gate, renderer build and diff check all exited 0 afterward.
- Independent read-only review found no concrete important issues within the agreed local-entry-preference scope. Offline DOM tests are not real-browser acceptance: popup geometry, responsive rendering and native focus still require visual verification.
- The running production desktop and real accounts/queues/tasks were not restarted or modified. No commit/push. This local entry record is not server authentication; no passwords or authorization tokens are persisted.
