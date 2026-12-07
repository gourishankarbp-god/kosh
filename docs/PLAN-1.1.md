# Kosh 1.1 — upgrade plan

**Status: done (7 Dec 2026, Android 1.1.0 / versionCode 9).** All items below are built on both clients and tested; details are in HANDOVER.md.

Agreed scope (owner answers, 7 Dec 2026):
- Investments: **no change** (no MF/NAV, XIRR, capital-gains export).
- Local on-device AI (LiteRT-LM / WebLLM): **postponed** to a later round. Gemini stays as it is.
- Recovery phrase: **24-word BIP-39 phrase of the existing 256-bit sync key** (no sync-format change).
- Work on both the phone app and the website.

Rules kept: money in paise, Asia/Kolkata, only POSTED counts, last-4 only, no servers, no paid APIs, battery-friendly, schema parity phone ↔ web.

## What already exists (so we extend rather than rebuild)
| Request | Today in 1.0.2 | Gap |
| --- | --- | --- |
| Biometric/PIN lock | `MainActivity` BiometricPrompt (biometric or device PIN), relocks after 2 min | Choose relock delay (immediately / 30 s / 2 min / 5 min); hide content in recents (FLAG_SECURE option) |
| Budget rollover | Carries only **unspent** amount of last month | Carry **overspent** too (negative carry) — both clients |
| Receipt OCR | ML Kit used for payment screenshots | Paper receipts: extract merchant/date/total, pre-fill entry, attach image to the transaction |
| Duplicate detection | `DuplicateDetector` → `SUSPECTED_DUPLICATE` in Review | Side-by-side compare screen with Keep both / Merge / Discard |

## Schema v4 (Room 3 → 4, regenerate `web/src/schema.ts`)
- New `attachments` table (transactionId, kind, name, mime, sizeBytes, fileKey, addedAt) for receipts. *(Changed during the work: making `documents.investmentId` nullable would have broken 1.0.2 phones, which require it; a new table is simply skipped by them.)*
- New synced tables for shared expenses (Splitwise-style):
  - `people` (id, name, note, archived)
  - `shared_bills` (id, title, groupName, dateMillis, totalPaise, paidById → people|null = me, transactionId → transactions|null, note, createdAt)
  - `shared_bill_shares` (id, billId → shared_bills, personId → people|null = me, sharePaise)
  - `settlements` (id, fromPersonId, toPersonId (null = me), amountPaise, dateMillis, transactionId, note)
- REFS, SYNCED_TABLES, TABLE_ORDER, change-capture triggers, `MigrationTest` 3→4.

## Work items (one commit each, tests with each)
1. **Web refactor** — split `pages.tsx` into `web/src/pages/{home,money,plan,invest,insights,cloud,more}.tsx` + `ui.tsx` (shared bits); `React.lazy` routes; keyboard shortcuts (`g h` home, `g t` transactions, `g r` review, `n` new, `/` search, `p` privacy, `?` help). Styles & PWA unchanged.
2. **Privacy mode** — one-tap eye toggle in the top bar; every money figure renders `₹ ••••`. Phone: `Settings.privacyMode` + `LocalPrivacy` in the money formatter path; web: context + `fmt` wrapper.
3. **App lock options** (phone) — relock delay setting, secure-window option.
4. **Recovery phrase** — BIP-39 English wordlist, 256-bit key ↔ 24 words + checksum; export (after biometric/passphrase) and "connect with recovery phrase" import. Kotlin + TS, cross-checked against the official BIP-39 test vectors on both sides.
5. **Schema v4 + migration** (above), both sides.
6. **Receipt OCR** (phone) — camera/gallery → ML Kit → `ReceiptParser` (pure Kotlin: TOTAL/Grand total/Amount payable, dates, merchant = first strong line) → pre-filled manual entry → image attached as document. Web: same parser in TS via existing tesseract.js path.
7. **CSV/Excel column-mapping wizard** — web: preview first rows, pick Date / Description / Debit / Credit / Amount+Dr/Cr / Reference columns, date format, account; mapping remembered per file header. Phone: same flow for CSV through `StatementParser` with an explicit `ColumnMap`.
8. **Duplicate resolution UI** — both clients: side-by-side card (amount, date, account, merchant, sources, reference, raw SMS) for a SUSPECTED_DUPLICATE and its `linkedTxnId`; actions Merge (keep original, add sources/reference, reject dup), Keep both (post), Discard.
9. **Rollover** — negative carry, both clients + tests.
10. **Bills & EMI calendar** — month grid of upcoming recurring due dates (+ EMI/bill types already in recurring rules); phone keeps `ReminderWorker` notifications (add "due today" + per-rule reminder days); web shows browser notifications while open (opt-in).
11. **Cashflow runway** — pure function both sides: start = bank+wallet+cash − card dues; add recurring income/bills on their due dates; subtract average daily discretionary spend (last 90 days, excluding recurring); project 30/90/365 days, lowest point and date; chart on Insights.
12. **Shared expenses** — People, add bill (equal / exact / percent split, paid by me or someone), settle up, net balances "who owes whom" with debt simplification; optionally create my own expense from my share.
13. **Docs & versions** — HANDOVER updated (schema 4, new features), versionCode 9 / 1.1.0.

## Verification
- `./gradlew testDebugUnitTest` — 134 tests pass.
- `cd web && npx vitest run test/web.test.ts test/features.test.ts` — 31 tests pass; `npm run build`; Playwright run over `?demo`.
- `scripts/cross-test.sh` phone → web → phone with the v4 tables and a recovery-phrase join — passes.

## Delivery
- Website: push to `main` of github.com/gourishankarbp-god/kosh (redeploys Pages) — needs repo access granted to this session.
- Phone: debug build here; a release APK that installs over 1.0.2 needs the owner's `keystore/` (or the owner builds it).
- Updated source zip.
