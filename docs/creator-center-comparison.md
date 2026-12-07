# Identifying the removed models (Creator Center vs API)

Status as of 2026-12-06. Nothing below is invented; every number has a source.

## What is known

- Creator Center listed **31 models**; the API list (`/user/models`) returns **27** (`total` = 27, pagination verified).
  Source: commit notes of 2026-11-30 (69cda45, 27f42e4). The owner confirms that some models were removed.
- **The 4 models are NOT identified.** No file, commit, CSV, sheet, log or screenshot in this project contains their names, IDs or statistics.
  Every CSV, Drive copy and API snapshot contains exactly the same 27 IDs (verified by ID comparison).
- Date range of the Creator Center view is documented inconsistently:
  commit 69cda45 (30.11 12:51) says 29.10-29.11.2026 (one month); commits f7ac4de/27f42e4 (30.11, later) say 29.11.2025-29.11.2026 (one year).
  It cannot be resolved from the repository. Only the Creator Center export itself can settle it.

## Recovered historical data points (profile counters)

| When | followers | likes | downloads | collections | boosts | Source |
|---|---|---|---|---|---|---|
| 2026-11-30 ~12:13 (local) | 120 | 1,051 | 10,259 | 3,040 | 31 | owner's phone screenshot of the site |
| 2026-12-05 18:49Z | 121 | 1,066 | 10,643 | 3,074 | 32 | `API_History` |
| 2026-12-06 12:46Z | 122 | 1,067 | 10,686 | 3,078 | 32 | `API_History` |

Sums over the 27 current models: 2026-11-30 10:30Z (raw `/models` JSON): likes 650, downloads 1,729, collections 1,336, boosts 25, prints 1,151.
2026-12-06: likes 667, downloads 1,816, collections 1,378, boosts 26, prints 1,208.

| Gap (profile - sum of 27 models) | 2026-11-30 | 2026-12-05 | 2026-12-06 |
|---|---|---|---|
| likes | 401 | 400 | 400 |
| collections | 1,704 | 1,700 | 1,700 |
| boosts | 6 | 6 | 6 |
| downloads | 8,530 | 8,835 | 8,870 |

Reading: likes/collections/boosts gaps are essentially constant over 6 days (consistent with a fixed stock that does not belong to the 27 models, e.g. removed models; not proven).
The downloads gap grows: from 11-30 to 12-06 profile +427, models +87 (ratio about 4.9). Removed models alone cannot explain growth.

Creator Center values quoted in an earlier task note (range uncertain): downloads about 3,100, prints about 2,400. Both exceed the API's lifetime sums for the 27 models (1,729 / 1,151), whatever the range.

## What the Creator Center export must contain

One row per model, **including removed/deleted ones**, for the widest range available (state the exact range and the export date):

| Field | Why |
|---|---|
| model_id (or URL) | the only reliable join key to the API list |
| title | sanity check |
| status (published / removed / hidden, if shown) | identifies the removed models |
| created_at | to place it in the timeline |
| downloads | to compare with API `downloads` and the profile total |
| likes | profile likes gap (about 400) |
| collections | profile collections gap (about 1,700) |
| boosts | profile boosts gap (6) |
| prints | extra reconciliation |
| (profile totals shown on the same screen, with date and range) | to compare with the API profile counters |

## Comparison to run once the export exists (no paid API call needed)

1. Join on model_id with `API_Models`. Models only in the export = the removed models (expected 4).
2. For each removed model record downloads / likes / collections / boosts.
3. Check: sum over removed models of likes, collections, boosts versus the constant gaps (about 400 / 1,700 / 6).
4. Check: downloads of removed models versus the 8,870 gap. If they explain only a small part, the profile downloads counter uses a different definition than model `downloads`.
5. For the 27 shared models, compare export downloads/prints with API values (different definitions show as a constant ratio).
Do not edit `History_Log`, `Models_Data` or `Raw_Backup`; put the export in a new tab or file.

## Update 2026-12-06: first removed model identified (owner's phone screenshot, 19:47 local)

Model page "Wet Filament Test Stick - 0.5g Moisture Test" (creator Yanai), still viewable in the MakerWorld app, no longer in the API list.
Shown counters: likes 389 (exact), collections about 1.6K (rounded), downloads about 1.3K (rounded), prints about 1.2K (rounded), comments 0. The owner states it also holds 6 boosts (not visible on the page). Model ID and exact collection/download counts are not visible in the screenshot.

Comparison with the constant gaps (profile minus the 27 listed models, 2026-12-06):

| Metric | Gap | This model | Left for the other 3 removed models |
|---|---|---|---|
| likes | 400 | 389 | 11 |
| boosts | 6 | 6 (owner-stated) | 0 |
| collections | 1,700 | about 1,600 (rounded) | roughly 50 to 150 |
| downloads | 8,870 | about 1,300 (rounded) | roughly 7,500 (and the gap is still growing) |

Reading: one removed model accounts for almost all of the likes and boosts gaps, which strongly supports the removed-models explanation for those counters. It does not account for the downloads gap. Its exact ID is still needed (open the model page and copy the URL).

Model ID supplied by the owner: **3302004** (link `makerworld.com/models/3302004`). Verified: this ID is not among the 27 IDs the API returns. The page could not be fetched from the sandbox, so title/counters/status for this ID are not independently confirmed. By ID order it falls between 3269778 (2026-09-06) and 3302947 (2026-09-13); that placement is an inference from ID ordering, not a recorded date.

## Update 2026-12-06 (later): three of the four removed models identified by the owner

| Model ID | Title (as stated by the owner) | In the API list? | Counters |
|---|---|---|---|
| 3302004 | Wet Filament Test Stick - 0.5g Moisture Test | no (verified by ID) | from screenshot, see above |
| 3269748 | IKEA SKADIS Caliper Holder | no (verified by ID) | screenshot 19:53: likes 8, collections 25, downloads 6, prints 11, comments 0 |
| 3291682 | Bambu Lab A1 Silicone Sock Holder for SKADIS | no (verified by ID) | owner-stated (2026-12-07): all counters 0 (earlier message said 1 like; latest statement supersedes) |
| 3291274 | Wet Filament Test Stick – 0.5g Moisture Test (owner-stated duplicate of 3302004, same title; MakerWorld listed it twice); the owner says all its counters are 0, so it cannot contribute to any gap | no (verified by ID) | 0 (owner-stated, not independently checked) |

Titles and the "all zeros" statement come from the owner; the pages could not be fetched from the sandbox. Counters for 3269748 and 3291682 are still needed (likes, collections, downloads, prints, boosts) to see whether they close the remaining gaps (likes 11, collections about 50 to 150, downloads about 7,500).

## Reconciliation with the identified removed models (2026-12-06)

| Metric | Gap | Sum over identified removed models | Left unexplained |
|---|---|---|---|
| likes | 400 | 389 + 8 + 1 = 398 | 2 |
| boosts | 6 | 6 (owner-stated, 3302004) | 0 |
| collections | 1,700 | about 1,600 (rounded, 3302004) + 25 = about 1,625; 3291682 = 0 (owner-stated) | about 25 to 125 (rounding) |
| downloads | 8,870 | about 1,300 (rounded) + 6 = about 1,306; 3291682 = 0 (owner-stated) | about 7,560 |

Reading: likes and boosts gaps are explained to within 2 and 0 by the removed models; collections almost. The downloads gap is NOT: the removed models' visible downloads (about 1.3K) cover roughly 15% of it, and the gap is still growing while these models are removed. So the profile downloads counter measures something other than the sum of model downloads (or counts a population not visible in the app). Which one cannot be determined without MakerWorld/api.sh documentation. Counters shown in the app are rounded for large values (1.2K, 1.3K, 1.6K).

## Fresh snapshot 2026-12-06 17:55Z (`upstream_cached` = FALSE, after the owner pressed refresh)

Profile: likes 1,065, downloads 10,712, collections 3,078, boosts 32. Sum of the 27 models: likes 668, downloads 1,820, collections 1,379, boosts 26.

| Gap | 12-06 12:46Z | 12-06 17:55Z | Change |
|---|---|---|---|
| likes | 400 | 397 | -3 |
| collections | 1,700 | 1,699 | -1 |
| boosts | 6 | 6 | 0 |
| downloads | 8,870 | 8,892 | +22 |

Correction to the earlier reading: the profile likes counter went DOWN (1,067 to 1,065) while the 27 models gained a like, so the removed models' counters are not frozen (they can lose likes). Therefore removed models can still change the profile totals, and the growth of the downloads gap can come from them. This does not explain the size of the downloads gap: identified removed models show about 1,306 downloads versus a gap of 8,892 (about 7,586 unexplained).

## Screenshots of the live MakerWorld profile and Creator Center (owner, 2026-12-06 20:02 and 20:04)

Profile page (all-time): 122 followers, 18 following, boosts 32, likes 1.1k, downloads 3.2k, prints 2.5k; tab "3D Models (31)"; pinned models show likes/boosts/downloads/prints: 78/3/237/108, 63/7/463/214, 72/5/321/174.
Creator Center, Model Data, range 2025/12/05-2026/12/05 (one year, UTC): boosts 32, followers 122, likes 1.1k, collects 3.1k, prints 2.5k, downloads 3.1k, views 58.2k, impressions 1.5M.

Reconciliation (API 17:55Z sums for the 27 models + identified removed models, rounded values marked ~):

| Metric | 27 models (API) | identified removed models | Total | MakerWorld shows |
|---|---|---|---|---|
| downloads | 1,820 | ~1,306 | ~3,126 | 3.2k profile, 3.1k Creator Center |
| prints | 1,211 | ~1,200 + 11 | ~2,420 | 2.5k |
| likes | 668 | 398 | 1,066 | 1.1k (API profile: 1,065) |
| boosts | 26 | 6 | 32 | 32 |
| collections | 1,379 | ~1,625 | ~3,004 | 3.1k (API profile: 3,078) |

Findings:
- MakerWorld itself shows 31 models (27 in the API + 4 removed), and its totals agree with API per-model sums plus the removed models, within rounding.
- The API profile fields likes_received (1,065), collections_received (3,078), boosts_received (32), followers (122) match what MakerWorld shows.
- The API profile field **downloads_received (10,712) does NOT match** the MakerWorld downloads counter (3.2k profile / 3.1k Creator Center). It is the outlier; what it counts is unknown. The earlier "unexplained 7.5k downloads" came from this field, not from the models.
- Date range: the Creator Center screenshot shows a one-year range ending on the capture date, so a one-year selection exists. The range used in the old 2026-11-30 notes (month vs year) remains unverifiable and no longer matters for the reconciliation.

## Final reconciliation (owner's Creator Center screenshots, 2026-12-07)

All 31 models transcribed from the Creator Center list (likes / collects / downloads / prints / boosts).

| metric | all 31 | minus 4 removed | API sheet sum (27) | note |
|---|---|---|---|---|
| likes | 1,065 | 668 | 667 | profile shows 1,065: exact match |
| collects | 3,081 | 1,384 | n/a | profile showed 3,078 (3 apart, timing) |
| downloads | 3,155 | 1,823 | 1,817 | profile shows about 3.1-3.2k |
| prints | 2,465 | 1,214 | 1,209 | |

- Removed models: Wet Filament Test Stick (389 likes, 1,672 collects, 1,326 downloads, 1,240 prints, 6 boosts), its same-title duplicate (all 0), Sock Holder (all 0), Caliper Holder (8, 25, 6, 11).
- Per-model comparison, 27 API models vs screenshots: likes match in 26 of 27; the differences are small and in the live direction (screenshot higher): Hanukkiah likes +1, downloads +3, prints +2; 2x2 downloads +1; 5 New Shekels downloads +1, prints +1; Keychain v2 downloads +1, prints +1; Keyboard Keychain prints +1. This fits a counter refresh after the last sync, not a data error.
- The profile `downloads_received` (10,712) matches none of these totals.
