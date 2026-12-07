# Instructions for AI agents working on Kosh

Read `docs/HANDOVER.md` first — it is the full specification, architecture, sync protocol and setup record.

Rules:
- Two clients share one data format: Android (`app/`) and web (`web/`). Any change to tables, columns, business rules (balances, transfers, FY Apr–Mar, statuses) or the sync format must be made on **both** sides; follow the checklist in HANDOVER §7 and run `scripts/cross-test.sh`.
- Money is integer paise; time zone is Asia/Kolkata; only `POSTED` transactions count.
- Never store or request bank passwords, UPI PINs, OTPs or full account/card/policy numbers (last 4 only). AI runs on the device only (no cloud AI, no API keys); the model may only call the read-only tools, and text passes the masker. AI-derived transactions go to Review, never straight to POSTED.
- Never commit `keystore/`, `local.properties`, API keys or passphrases.
- Keep work battery-friendly: no polling; WorkManager constraints as documented.
- Tests: `./gradlew testDebugUnitTest`, `cd web && npx vitest run`, `scripts/cross-test.sh`. Schema changes: prefer new tables (a phone on an older version skips unknown tables); regenerate web schema with `scripts/gen-web-schema.py <version>`. Bump `versionCode`/`versionName` for every APK given to the owner. Pushing `web/**` to `main` redeploys GitHub Pages.
- The owner is non-technical about tooling: explain setup steps in plain words, one step at a time.
