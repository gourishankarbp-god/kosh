# Kosh 2.0 — audit and implementation plan

**Status (10 Dec 2026; superseded):** these releases were merged into GitHub's 2.0.0 as **2.1.0** (1.2–1.4) and **2.2.0** (1.5.0) — see HANDOVER §2. Original note: all four releases built and tested — **1.2.0** (phases 2–4), **1.3.0** (phase 5, Room v5), **1.4.0** (phases 6–7: agents, orchestrator, reports) and **1.5.0** (phases 8–9: spending calendar, goal simulator, reorderable/hideable Home widgets, final regression: phone 131 tests (129 pass, 2 skipped by design), web 32 (31 pass, 1 skipped by design), parity and phone↔web sync round trip green). The upgrade plan is complete; nothing is committed or pushed yet. See HANDOVER §2.

Phase 1 of the *Personal Financial Intelligence UX & Product Upgrade Specification* (10 Dec 2026). No code has been changed for the upgrade yet. Baseline: `main` with phone **1.1.0** (`teach-messages` merged locally) and the latest web build (loans, debit cards, future-month budgets). Baseline tests: Android 119 passed + 2 skipped by design; web 16 passed.

---

## 1. Screen and navigation inventory

### Android (Compose, `MainActivity.kt`)
Bottom tabs today: **Home · Activity · Review · Plan · More**.

| Area | Routes / screens | File |
| --- | --- | --- |
| Home | `home` DashboardScreen | `ui/screens/HomeScreens.kt` |
| Transactions | `txns`, `add`, `edit/{id}`, `review` | `HomeScreens.kt`, `EditScreen.kt` |
| Money | `accounts`, `account/{id}`, `cash`, `reports` | `MoneyScreens.kt` |
| Plan | `plan`, `budgets`, `upcoming`, `goals`, `insights`, `investments`, `investment/{id}`, `investment-edit/{id}` | `PlanScreens.kt`, `InsightsScreen.kt`, `InvestScreens.kt` |
| AI | `assistant` | `CloudScreens.kt` |
| Rules | `categories`, `merchants`, `keywords`, `ignored`, `taught`, `teach/{raw}`, `recognition` | `MoreScreens.kt`, `TeachScreens.kt` |
| System | `sync`, `archive/{m}`, `backup`, `security`, `appearance`, `capture` | `CloudScreens.kt`, `MoreScreens.kt` |

### Web (React, `web/src/app.tsx` + `pages.tsx`)
Sidebar groups: **Home · Money (Transactions, Review, Accounts, Cash) · Plan (Budgets, Recurring & due, Goals, LIC & deposits, Loans) · Insights (Reports, AI assistant) · Manage (Import, Categories & rules, Archive, Settings)**. Hash routes; page tabs inside each group.

### Gap against spec §4.1 (Home · Insights · Activity · Accounts · AI)
- Phone: Review becomes part of **Activity**; **Insights**, **Accounts** and **AI** become tabs; Plan and More move to a secondary menu (Budgets, Goals, Recurring, Investments, Reports, Categories, Rules, Settings).
- Web: same five groups. Web has **no Insights page** today (the phone does). Loans and debit cards exist only on the web.

---

## 2. Existing metrics and reusable calculation code

| Concept | Android | Web | Notes |
| --- | --- | --- | --- |
| POSTED-only rule | `Daos.kt` `COUNTED = ('POSTED')` | `logic.ts` `counted()` | Matches spec §8.1 |
| Month totals (income, expense, refunds, invested, transfers) | DAO `MonthTypeTotal` queries; `InsightsScreen` | `totals()`, `monthTotals()` | Net expense = expense − refunds on both |
| Split lines | `transaction_splits` + DAO | `expenseLines()` | Reusable for category metrics |
| Balances | Repository / `MoneyScreens` | `flows()`, `balanceOf()`, `moneySummary()` | Card owed = −balance |
| Budgets + rollover | `Metrics.budgetAvailable`, `crossedThresholds`; `PlanOps` | `budgetStatus()`, `budgetImpact()`, `budgetPcts()` | Same rollover rule |
| Burn rate / pace | `Metrics.burnRate` | — | Basis for safe-daily and month-end projection |
| Recurring | `Metrics.nextDue/following`, `recurringExpenseRatio` | `nextDue()` | Ratio is of *expenses* today; spec burden is of *income* |
| Goals | `Metrics.monthlyNeeded`, `monthsCovered` | Goals page | Required-contribution exists on phone |
| FY / dates | `Metrics.fyStartYear/fyLabel/fyMonths`, IST zone | `fyStart/fyLabel/fyMonths`, `IST` | Identical rules |
| Greeting | `Metrics.greeting` | `greeting()` | |
| Archive totals | `archive_index` | `archive_index` | Months beyond 12 keep totals only |

Two inconsistencies to fix first:
1. **"Left over"** on web Home = income + refunds − expense − invested. The spec's *net savings* is income − net expenses, with investments shown separately. One definition is needed on both clients.
2. **Loans and debit cards** are stored by the web as `WALLET` accounts (`bank = 'Lent' | 'Borrowed' | 'debit:<uid>'`). The phone does not know this, so it counts them as ordinary wallets. That would make **available liquidity** differ between phone and web. The phone must learn the same convention (no schema change).

None of the spec's behaviour metrics exist yet: weekday/weekend, time-of-day, small-ticket, median, concentration, volatility, health score, 30-day forecast, card utilisation, data quality.

---

## 3. Database / schema changes

### What the sync code allows (most important finding)
- Both clients **skip tables they don't know** (`SyncEngine.apply`: `if (tbl !in TABLES) continue`; web `apply`: `if (!tbl) continue`). **New tables are forward-compatible.**
- They do **not** tolerate new **columns** on known tables. An older phone writes every incoming field as a column (`toValues` → `sql.update/insert`), so an unknown column makes SQLite throw and sync fails. The web's `complete()` drops unknown fields when it edits a record, so the value would be lost.
- **Rule for this upgrade: add new tables only; never add columns to existing synced tables.**

### Proposed Room v5 (Phase 5, not needed for Phases 2–4)
| New table | Synced | Purpose |
| --- | --- | --- |
| `card_profiles` (accountId → accounts, creditLimitPaise?, statementDay?, dueDay?, updatedAt, source) | yes | Limit and due-day intelligence (§3.5). Missing = unknown, never inferred |
| `card_statements` (accountId, statementDate, statementBalancePaise?, totalDuePaise?, minDuePaise?, dueDate?, source) | yes | Keeps outstanding, statement balance, total due and minimum due separate |
| `category_profiles` (categoryId PK, spendClass ESSENTIAL/DISCRETIONARY/UNSET) | yes, string-keyed | Essential/discretionary split. `isFixed` already exists for fixed/variable |
| `user_prefs` (key PK, value) | yes, string-keyed | Shared settings both clients must agree on: small-ticket threshold, night window, essential monthly expense, alert thresholds |
| `insight_cache` (kind, period, dataVersion, json, createdAt) | **no** (phone only; IndexedDB on web) | AI/agent output cache (§7.4) |

The emergency-fund target reuses the existing `savings_goals.kind = EMERGENCY`.

Also needed: a migration V4→V5 plus a migration test, `SYNCED_TABLES`/`REFS`/`TABLE_ORDER` entries on both clients, and a regenerated `web/src/schema.ts`. **One catch:** a device on the old version skips the new tables but still moves its read cursor past them. After upgrading it would never receive card or prefs data entered earlier on the other device. **Fix:** after the v5 migration (phone) or the first load of the new web build, reset cursors once and re-read the snapshot and op files. This is safe because applying is idempotent by version.

---

## 4. Files likely to change

**Android**
- Design system: `ui/theme/Theme.kt`, `ui/components/Components.kt`, `PlanComponents.kt`; new `ui/components/Charts.kt` and `Motion.kt`.
- Navigation: `MainActivity.kt`.
- Screens: `HomeScreens.kt` (dashboard, Activity with Review inside), `InsightsScreen.kt` (rebuilt), `MoneyScreens.kt` (Accounts tab, card details), `PlanScreens.kt`, `CloudScreens.kt` (AI tab).
- Logic: `engine/Metrics.kt` plus new pure `engine/Analytics.kt` (all new formulas, no Android deps). `data/Daos.kt` (period queries, indices). `ui/ViewModels.kt`.
- Phase 5: `data/Entities.kt`, `AppDatabase.kt`, `Migrations.kt`, `app/schemas/.../5.json`, `sync/SyncEngine.kt` (cursor reset).
- Phase 6: `ai/AiAgents.kt` gets split into an orchestrator plus agents, keeping `Masker` and the Gemini retry/fallback.

**Web**
- `styles.css` (tokens, motion, reduced-motion), `app.tsx` (five-section nav), `pages.tsx` (split into `pages/*.tsx` as it grows).
- New `analytics.ts` (mirrors `Analytics.kt`) and `charts.tsx` (lightweight SVG, no new chart library).
- `logic.ts`, `ai.ts`; Phase 5: `schema.ts`, `db.ts`.

**Shared**
- New `parity/` fixture dataset plus expected outputs, read by both test suites.
- `docs/HANDOVER.md`.

---

## 5. Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| New columns on synced tables | Older phone fails to sync | New tables only (§3) |
| Old device skips new tables and loses data after upgrade | Card/prefs data missing | One-time cursor reset and re-read |
| Phone and web metrics drift | Different numbers on each device | One parity fixture with expected values, tested in Kotlin and Vitest |
| Loans/debit cards counted as wallets on phone | Liquidity mismatch | Teach the phone the web's account convention in Phase 4 |
| Room migration bug | Data loss on the encrypted DB | Migration test 4→5; keep backups; no destructive migrations |
| AI changing records | Silent edits | AI output stays suggestions; existing Review routing and approval gates; schema validation |
| Theme change breaks screenshots/tests | Test failures | Update `ScreenshotTour` baselines deliberately; never weaken assertions |
| Signing key missing on this PC | Phone APK cannot update the installed app | Owner must supply `keystore/` before any phone release |
| OneDrive locking `build/` | Flaky local builds | Delete the locked folder and rerun; consider moving the repo out of OneDrive |

Unchanged: SQLCipher, WebCrypto, KSY1 format version, Drive appDataFolder scope, masking rules, POSTED-only totals, transfer handling, paise, IST, FY April–March, the investment scope (LIC, insurance, bonds; FD/RD), no server.

---

## 6. Phased plan and test strategy

Each release ships **phone and web together**, keeps the app buildable, and ends with a report of changed files, features, tests and remaining work.

| Release | Spec phases | Contents |
| --- | --- | --- |
| **1.2.0** | 2, 3, 4 | Light electric-blue tokens (#2785F5 and the rest) and components on both clients; motion at 250–350 ms with reduced-motion support; five-tab navigation; new Home (greeting, privacy toggle, liquidity with card owed shown separately, period selector, income/expense/net savings/savings rate with comparison, category spending, budget utilisation plus safe daily spend, upcoming commitments, recent activity, goals); core metrics in `Analytics.kt`/`analytics.ts` (§3.1, §3.2, §3.3); parity fixtures; loans/debit-card parity fix; one net-savings definition. **No schema change.** |
| **1.3.0** | 5 | Room v5 tables; credit-card intelligence; recurring burden, amount changes and duplicate candidates; cash-flow history and 30-day forecast; goal projections; data-quality metrics; full Insights screen on the web too; health score (shown only when its inputs exist). |
| **1.4.0** | 6, 7 | AI orchestrator plus the 10 agents (local numbers first, Gemini only for wording, cached by period and data version, with "last refreshed" shown); evidence-backed insight cards; weekly/monthly/FY reports with data coverage and archive awareness. |
| **1.5.0** | 8, 9 | Spending heatmap, goal simulator, reorderable and hideable widgets, then the full regression, parity, migration and sync release gate. |

### Tests per release
- **Unit:** every new formula, with zero/missing-data cases (savings rate N/A at zero income, safe daily spend with today counted as a remaining day, median, concentration, utilisation without a limit = unavailable, FY and IST midnight boundaries, splits, refunds, ATM and card-bill transfers).
- **Parity:** `parity/dataset.json` gives the same answers in `AnalyticsParityTest.kt` and `web/test/parity.test.ts`.
- **Existing suites:** `./gradlew testDebugUnitTest`, `npx vitest run`, `scripts/cross-test.sh`. From 1.3.0: migration 4→5, two-device sync with the new tables, and the old-client-ignores-new-table test.
- **AI (1.4.0):** masking, schema validation, no-mutation guarantees, and fallback to local summaries.

### Decisions defined here (change them if you prefer)
- Net expenses = gross expenses − linked and unlinked refunds in the same period (the current behaviour on both clients).
- Net savings = income − net expenses; investments and premiums are shown as their own line.
- Safe daily spend counts today as a remaining day.
- Daily average uses calendar days in the selected period (up to today for the current month).
- Spending volatility = coefficient of variation of daily net spend, over days elapsed.
- Dark mode is kept as a blue-tinted dark variant; light is the default.
