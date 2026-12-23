# Napkin runbook

Rules that keep coming up here. Reprioritise on every read, keep at most 10 per category, and drop what no longer matters.

## Domain behaviour guardrails
1. **[2026-12-23] Slots aren't times**
   Do instead: place, order and compare sessions by the day's times (`RP.bySchedule`), never by slot number.
2. **[2026-12-23] The database may be behind the code**
   Do instead: keep the site working before staff run a new SQL update (`withV2` in `js/api.js`).
3. **[2026-12-23] No personal information**
   Do instead: use codes only, and ask before storing any new free text.

## Execution & validation
1. **[2026-12-23] Nothing here may touch the real database**
   Do instead: test with `?demo=1` and block outside requests.
2. **[2026-12-23] Browsers hold on to old files**
   Do instead: bump `?v=` in both HTML files with every change.
