# Tunisian League Transfermarkt Scraper

A Node.js scraper and dataset builder for **Tunisian Ligue Professionnelle 1** (`TUN1`) powered by Transfermarkt's JSON API (`tmapi.transfermarkt.technology`).

It builds structured, validated JSON/CSV datasets covering **1990–2026** (37 seasons across 27 Tunisian clubs):

- **Players** (`data/players.json`) — 3,061 players with aliases (including Arabic passport names), nationalities, birth years, club stints, positions (`GK`/`DF`/`MF`/`FW`), senior national-team status, abroad history, and heuristic fame scores.
- **Season Squad Ratings** (`data/season-squads-ratings.json` & `.json.gz`) — 417 club-seasons and 10,894 stats-based player ratings (40–99) derived from match logs, with a career/national-team prior for sparse 1990s logs.
- **Positions** (`data/positions.csv`) — mapped position export (`GK`, `DF`, `MF`, `FW`) for all 3,061 players.
- **Honours & Managers** (`data/club-honours.json`, `data/managers.json`, `data/player-honours-overrides.json`) — Tunisian League, Tunisian Cup, CAF Champions League winners, manager stints, and manual honour overrides.

---

## Requirements

- **Node.js** 18+ (uses native `fetch` and `AbortSignal.timeout`)
- **npm**

Install dependencies:

```bash
npm install
```

---

## Quick Start

Run the full player scrape + assembly pipeline:

```bash
npm run scrape
```

All API responses are cached under `.cache/`, so runs are **resumable** — re-running picks up where it left off without re-fetching cached pages.

Then enrich positions, build season squad ratings, and validate everything:

```bash
npm run positions
npm run ratings
npm run validate:all
```

---

## Scripts & Usage

### 1. Player Scraper (`scraper.mjs`)

Fetches Ligue 1 tables, season squads, bulk player profiles, transfer histories, and senior national-team caps from `tmapi.transfermarkt.technology`, then outputs `data/players.json`.

```bash
node scraper.mjs [options]
```

| Option | Default | Description |
|---|---|---|
| `--from=YYYY` | `1990` | First season start year to scrape |
| `--to=YYYY` | `2026` | Last season start year to scrape |
| `--concurrency=N` | `6` | Max concurrent API requests |
| `--stage=STAGE` | `all` | `collect` (squads + details + assemble), `assemble` (rebuild from `.cache/`), or `all` |

Examples:

```bash
# Scrape a narrower season window gently
node scraper.mjs --from=2015 --to=2026 --concurrency=4

# Rebuild data/players.json offline from .cache/
npm run assemble
```

### 2. Position Mapping (`apply-positions.mjs`)

Reads cached Transfermarkt player details (`.cache/details/`), maps Transfermarkt positions to `GK`, `DF`, `MF`, or `FW`, updates `data/players.json`, and exports `data/positions.csv`.

```bash
npm run positions
```

### 3. Season Squad Ratings (`scrape-season-ratings.mjs`)

Fetches per-match logs from `/player/{id}/performance-game` for all players in `data/players.json`, filters to appearances for the 27 mapped Tunisian clubs (excluding national-team competitions), and computes stats-based 40–99 ratings per club-season in `data/season-squads-ratings.json`.

```bash
node scrape-season-ratings.mjs [options]
```

| Flag | Description |
|---|---|
| `--scrape` | Fetch missing match logs into `.cache/performance-agg/` without rebuilding JSON |
| `--aggregate` | Rebuild `data/season-squads-ratings.json` offline from cache |
| `--limit N` | Scrape at most `N` uncached players |
| `--concurrency N` | Concurrent API requests (default `8`) |
| `--force` | Ignore cached match aggregates and refetch everything |

Examples:

```bash
# Rebuild ratings from cached performance data
npm run ratings:aggregate

# Refresh match logs with concurrency 8
node scrape-season-ratings.mjs --scrape --concurrency 8
```

### 4. Merging Datasets (`merge-players.mjs`)

Merges a fresh 1990–2026 scrape (`data/players.json`) with an earlier 2010–2026 snapshot (`data/players.backup-2010-2026.json`), preserving existing player IDs and positions while deduplicating by `transfermarktId`.

```bash
npm run merge
```

### 5. Updating Club Honours (`update-club-honours.mjs`)

Populates `data/club-honours.json` with 1990–91 to 2006–07 Tunisian Ligue 1, Tunisian Cup, and CAF Champions League winners while preserving existing rows.

```bash
npm run honours
```

### 6. Validation

```bash
npm run validate           # Validate data/players.json
npm run validate:ratings   # Validate data/season-squads-ratings.json
npm run validate:honours   # Validate data/club-honours.json
npm run validate:all       # Run all three checks
```

`validate-honours.mjs` and `validate-season-squads.mjs` check against the built-in Tunisian club list (or a custom `clubs.json` via `CLUBS_FILE=/path/to/clubs.json`).

---

## Output Schemas

### `data/players.json`

```json
{
  "id": "aymen-dahmen",
  "name": "Aymen Dahmen",
  "aliases": ["Aymen Dahmen", "Dahmen", "أيمن دحمان"],
  "nationality": "TN",
  "birthYear": 1997,
  "clubIds": ["css"],
  "nationalTeam": true,
  "playedAbroad": true,
  "fame": 25,
  "source": "transfermarkt",
  "lastUpdated": "2026-11-24",
  "stints": [{ "clubId": "css", "from": 2018, "to": null }],
  "transfermarktId": "569433",
  "position": "GK"
}
```

| Field | Description |
|---|---|
| `id` | Unique URL-safe slug |
| `name` | Display name |
| `aliases` | Full name, surname, accent-free form, and Arabic passport name (when available) |
| `nationality` | ISO 3166-1 alpha-2 country code (`TN`, `DZ`, `CI`, etc.) |
| `birthYear` | Year of birth |
| `clubIds` | Mapped Tunisian club IDs |
| `nationalTeam` | `true` if the player has senior national-team caps (youth teams excluded) |
| `playedAbroad` | `true` if transfer history includes a non-Tunisian club |
| `fame` | Heuristic `1–30` score from market value and senior caps |
| `stints` | Club spells `{ clubId, from, to }` (`null` end = current/unknown) |
| `position` | `GK`, `DF`, `MF`, or `FW` |
| `transfermarktId` | Transfermarkt player ID |

### `data/season-squads-ratings.json`

```json
{
  "clubId": "est",
  "season": "2018-19",
  "mode": "replace",
  "source": "transfermarkt-stats",
  "players": [
    { "playerId": "ghaylen-chaalali", "rating": 78 }
  ]
}
```

### `data/club-honours.json`, `data/managers.json`, `data/player-honours-overrides.json`

- **`data/club-honours.json`** — `{ competition, season, clubId, source }` for `tunisian-league`, `tunisian-cup`, and `caf-champions-league`.
- **`data/managers.json`** — `{ id, name, names: { en, ar, fr }, aliases, source, stints: [{ clubId, from, to }] }`.
- **`data/player-honours-overrides.json`** — `{ playerId, competition, season, action: "add" | "remove", source }`.

---

## Club Mapping

27 Tunisian clubs are mapped from Transfermarkt club IDs to short club IDs:

| Club ID | Club | Club ID | Club |
|---|---|---|---|
| `est` | Espérance Sportive de Tunis | `css` | Club Sportif Sfaxien |
| `ca` | Club Africain | `usm` | Union Sportive Monastirienne |
| `ess` | Étoile Sportive du Sahel | `st` | Stade Tunisien |
| `cab` | Club Athlétique Bizertin | `usbg` | Union Sportive de Ben Guerdane |
| `esm` | Étoile Sportive de Métlaoui | `asg` | Avenir Sportif de Gabès |
| `asm` | Avenir Sportif de La Marsa | `ass` | Avenir Sportif de Soliman |
| `cshl` | Club Sportif de Hammam-Lif | `eshs` | Étoile Sportive de Hammam Sousse |
| `esz` | Espérance Sportive de Zarzis | `jso` | Jeunesse Sportive d'El Omrane |
| `ob` | Olympique Béja | `pss` | PS Sakiet Eddaïer |
| `jsk` | Jeunesse Sportive Kairouanaise | `ust` | Union Sportive de Tataouine |
| `ask` | Avenir Sportif de Kasserine | `eosb` | EO Sidi Bouzid |
| `stg` | Stade Gabèsien | `csc` | Club Sportif de Chebba |
| `esbk` | ES Beni-Khalled | `asd` | AS Djerba |
| `js` | Jendouba Sport | | |

---

## How It Works

1. `GET /competition/TUN1/table?season=YYYY` — discovers clubs in Ligue 1 per season.
2. `GET /club/{id}/squad?season=YYYY` — fetches squad player IDs per club-season.
3. `GET /players?ids[]=...` — fetches bulk profile details (DOB, nationality, market value, position).
4. `GET /transfer/history/player/{id}` — extracts club spells and abroad transfers.
5. `GET /player/{id}/national-career-history` + `GET /club/{id}` — distinguishes senior (`clubTypeId: 1`) from youth national caps.
6. `GET /player/{id}/performance-game` — extracts match logs used to compute per-season squad ratings (with career & national-team priors for thin pre-2000 logs; see [PROGRESS.md](PROGRESS.md)).

---

## Legal / Data Notice

Transfermarkt data is proprietary. Use this scraper responsibly for personal, educational, or research purposes and respect Transfermarkt's rate limits and terms of service.
