# Season Squad & Ratings — progress notes

## What this is
Stats-based per-club-season ratings for Tunisian Ligue 1, 1990–2026, in the
format `{ clubId, season, mode: "replace", source, players: [{ playerId, rating }] }`.

## Output
- `data/season-squads-ratings.json` — the deliverable
- `data/season-squads-ratings.json.gz` — same file gzipped (~91 KB)

Current build: **417 club-seasons, 10,894 player entries, 2,835 unique players,
37 seasons (1990-91..2026-27), 27 clubs**.
Ratings: min 40, median 59, max 96, mean 60.7.

## Data source
Transfermarkt `/player/{id}/performance-game` for the 3,061 players in
`data/players.json`. Only matches actually played are counted. Mapped Tunisian
clubs only for output rows; national-team competition types `11,17,19,20` are
excluded from club aggregates.

## Rating formula
Stats-based, base 48, clamped 40–99:
- playing time, appearances, starts
- team points-per-game and goal difference (shrunk by `min(1, games/8)`)
- position-specific attack / defence / clean-sheet terms
- yellow-card discipline
- per-90 rates shrunk by `minutes/(minutes+600)`

## 1990s prior (thin club logs)
Applied only to `seasonId < 2000`, stats-based (no fame):
- `careerPrior = clamp(round(0.6*careerAll + 0.4*peak), 40, 82)`
- `nationalPrior = 60 + min(20, caps/4) + min(8, goals/5)` (GK: `60 + min(25, caps/4)`), cap 82
- `legendPrior = max(careerPrior, nationalPrior)`
- applies only if `careerPrior >= 65` or `caps >= 10`
- blend weight `min(0.85, 1 - clubMinutes/1200)`; full samples (>=1200 min) unchanged
- both `allSeasons` and `career` aggregates are cached per player.

Result: 144 pre-2000 entries adjusted (0 decreased), 0 changes to 2000-01+.
1990s median 54 → 68, max 71 → 79.

## Rebuild
```
node scrape-season-ratings.mjs --aggregate   # from .cache
node scrape-season-ratings.mjs --scrape --concurrency 8   # refresh cache (network)
node validate-season-squads.mjs
node compare-ratings.mjs
```

Cache version is **2** in `.cache/performance-agg/` (one JSON per player, with
`seasons`, `allSeasons`, `career`). `.cache/players/` supplies national caps/goals.

## Known gaps
- 71 older club-seasons (1990-91..2002-03) have no match-log data for dataset
  players and are absent from the output; coverage is complete from 2003-04.
- Transfermarkt club logs before ~1996 are very sparse; the prior covers that.
