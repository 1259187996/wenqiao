# List First Navigation and Platform Login Profile Implementation Plan

**Goal:** Article and publishing navigation starts with lists; creating opens a separate view. Platform login saves the current account name/avatar and closes its login window after a complete profile is freshly detected.

**Architecture:** Preserve existing article/distribution operations and queue behavior. Use local list/editor and records/composer view states, returning after successful saves/submissions. Backend profile extraction belongs to platform adapters; account service persists nullable avatarUrl and nickname before closing the matching login window. Existing stored profile must never count as fresh login evidence.

**Tech Stack:** Electron, React, TypeScript, Drizzle SQLite, existing Node smoke scripts.

- [x] Article UI: default list with count, empty state, edit/delete actions; new/edit enters editor; back prompts for unsaved changes; save returns to refreshed list; retain form on errors.
- [x] Publishing UI: default records with existing actions; 发布新文章 opens account/article composer; cancel returns; successful queue creation refreshes records; missing article disables submission.
- [x] Profile backend: nullable avatar migration, platform-specific extraction/normalization, login session completion guards, cookie flush and persistence before close; partial evidence must not close the window.
- [x] Account UI: declare avatarUrl on renderer Account, display loaded avatar with text fallback; retain existing login feedback and refresh behavior.
- [x] Verification: focused profile regression fixtures/mocks, typecheck, production build, original smoke suite and account tag smoke; browser list/create/back/save/submit flows using isolated data and no real publications. Restart desktop on verified build.

No commits or live publication are part of this task. Selectors without live account evidence must be reported as requiring platform calibration.
