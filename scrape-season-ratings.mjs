import fs from "fs";
import path from "path";

/**
 * Season Squad & Ratings builder.
 *
 * Stats source: Transfermarkt `/player/{id}/performance-game` (the same endpoint
 * that powers Transfermarkt's own performance widget). Each payload contains the
 * player's full match log. We keep only matches where the player actually
 * appeared for one of the 27 mapped Tunisian clubs, then aggregate by
 * club-season.
 *
 * Usage:
 *   node scrape-season-ratings.mjs                 # scrape missing players + build JSON
 *   node scrape-season-ratings.mjs --scrape        # only scrape
 *   node scrape-season-ratings.mjs --aggregate      # only build JSON from cache
 *   node scrape-season-ratings.mjs --limit 25       # scrape at most 25 uncached players
 *   node scrape-season-ratings.mjs --concurrency 8
 *   node scrape-season-ratings.mjs --force          # ignore cache and refetch everything
 */

const API = "https://tmapi.transfermarkt.technology";
const CACHE_VERSION = 2;
const FIRST_SEASON = 1990;
const LAST_SEASON = 2026;

// 1990s prior: Transfermarkt club logs are very sparse before ~1996, so a
// legendary player can look weak from 1-2 club matches. For seasons before
// 2000 we blend a career/peak + national-team prior into thin club samples.
// Seasons with a full club log (>= 1200 minutes) keep their pure stats rating.
const LEGACY_SEASON_LIMIT = 2000;
const LEGACY_MIN_CAREER_PRIOR = 65;
const LEGACY_MIN_NATIONAL_CAPS = 10;
const LEGACY_MAX_PRIOR_WEIGHT = 0.85;

const PLAYERS_FILE = path.join(process.cwd(), "data", "players.json");
const OUTPUT_FILE = path.join(process.cwd(), "data", "season-squads-ratings.json");
const DEBUG_FILE = path.join(process.cwd(), ".cache", "season-squads-ratings.debug.json");
const CACHE_DIR = path.join(process.cwd(), ".cache", "performance-agg");
const FAILURES_FILE = path.join(CACHE_DIR, "_failures.json");

const args = process.argv.slice(2);
const hasFlag = (flag) => args.includes(flag);
const argValue = (flag, fallback) => {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const MODE = hasFlag("--aggregate") ? "aggregate" : hasFlag("--scrape") ? "scrape" : "all";
const CONCURRENCY = Math.max(1, Number(argValue("--concurrency", "8")) || 8);
const LIMIT = Number(argValue("--limit", "0")) || 0;
const FORCE = hasFlag("--force");

// Transfermarkt club id -> game club id. Keep in sync with scraper.mjs.
const TM_CLUB_MAP = {
  "3342": "est",
  "819": "ca",
  "250": "ess",
  "581": "css",
  "9890": "usm",
  "4812": "st",
  "12717": "cab",
  "30507": "usbg",
  "39801": "esm",
  "22812": "asg",
  "18792": "asm",
  "52128": "ass",
  "22815": "cshl",
  "22817": "eshs",
  "2205": "esz",
  "88478": "jso",
  "8117": "ob",
  "63909": "pss",
  "17534": "jsk",
  "51774": "ust",
  "22813": "ask",
  "44805": "eosb",
  "22821": "stg",
  "50956": "csc",
  "21355": "esbk",
  "24969": "asd",
  "22819": "js",
};

// National-team competition types. Club competitions (league, cup, CAF) stay in.
const NATIONAL_TEAM_COMPETITION_TYPES = new Set([11, 17, 19, 20]);

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json",
  "Accept-Language": "en-US,en;q=0.9",
  Origin: "https://www.transfermarkt.com",
  Referer: "https://www.transfermarkt.com/",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatSeason(startYear) {
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function safeNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function isPlayed(statistics) {
  if (!statistics) return false;
  const state = statistics.generalStatistics?.participationState;
  const minutes = safeNumber(statistics.playingTimeStatistics?.playedMinutes, 0);
  return state === "played" || minutes > 0;
}

function positionGroupFromIds(positionIds) {
  const counts = { GK: 0, DF: 0, MF: 0, FW: 0 };
  for (const raw of positionIds) {
    const id = Number(raw);
    if (id === 1) counts.GK += 1;
    else if (id >= 2 && id <= 5) counts.DF += 1;
    else if (id >= 6 && id <= 8) counts.MF += 1;
    else if (id >= 9 && id <= 12) counts.FW += 1;
  }
  let best = null;
  for (const [group, count] of Object.entries(counts)) {
    if (count > 0 && (!best || count > counts[best])) best = group;
  }
  return best;
}

function createCounters() {
  return {
    apps: 0,
    starts: 0,
    minutes: 0,
    goals: 0,
    assists: 0,
    yellow: 0,
    red: 0,
    cleanSheets: 0,
    teamStatsGames: 0,
    points: 0,
    goalsFor: 0,
    goalsAgainst: 0,
  };
}

function addGame(row, statistics, club, trackPosition) {
  const points = safeNumber(club.points, 0);
  const goalsFor = safeNumber(club.goalsTotal, 0);
  const goalsAgainst = safeNumber(club.opponentGoalsTotal, 0);
  const hasTeamStats =
    club.points !== null && club.points !== undefined &&
    club.goalsTotal !== null && club.goalsTotal !== undefined &&
    club.opponentGoalsTotal !== null && club.opponentGoalsTotal !== undefined;

  row.apps += 1;
  row.starts += statistics.playingTimeStatistics?.isStarting ? 1 : 0;
  row.minutes += safeNumber(statistics.playingTimeStatistics?.playedMinutes, 0);
  row.goals += safeNumber(statistics.goalStatistics?.goalsScoredTotal, 0);
  row.assists += safeNumber(statistics.goalStatistics?.assists, 0);
  row.yellow += safeNumber(
    statistics.cardStatistics?.yellowCardNet ?? statistics.cardStatistics?.yellowCard,
    0
  );
  row.red += safeNumber(
    statistics.cardStatistics?.redCards ?? statistics.cardStatistics?.redCard,
    0
  );
  if (trackPosition) {
    row.positionIds.push(safeNumber(statistics.generalStatistics?.positionId, 0));
  }
  if (hasTeamStats) {
    row.teamStatsGames += 1;
    row.points += points;
    row.goalsFor += goalsFor;
    row.goalsAgainst += goalsAgainst;
    if (goalsAgainst === 0) row.cleanSheets += 1;
  }
}

/**
 * Extracts compact aggregates from one performance payload:
 *   seasons     - mapped Tunisian club-seasons (the actual output rows)
 *   allSeasons  - all-competition season totals (club + national team)
 *   career      - all-competition career total
 * The last two feed the 1990s prior for thin club samples.
 */
function aggregatePerformance(data) {
  const performances = data?.performance;
  if (!Array.isArray(performances)) {
    return {
      seasons: {},
      allSeasons: {},
      career: createCounters(),
      totalGames: 0,
      mappedGames: 0,
    };
  }

  const seasons = {};
  const allSeasons = {};
  const career = createCounters();
  const seenGames = new Set();
  let mappedGames = 0;

  for (const game of performances) {
    const info = game?.gameInformation ?? {};
    const seasonId = Number(info.seasonId);
    if (!Number.isInteger(seasonId) || seasonId < FIRST_SEASON || seasonId > LAST_SEASON) continue;
    if (!isPlayed(game.statistics)) continue;

    const gameId = String(info.gameId ?? "");
    if (gameId && seenGames.has(gameId)) continue;
    if (gameId) seenGames.add(gameId);

    const statistics = game.statistics;
    const club = game?.clubsInformation?.club ?? {};
    const tmClubId = String(club.clubId ?? "");
    const competitionTypeId = Number(info.competitionTypeId);
    const isNational = NATIONAL_TEAM_COMPETITION_TYPES.has(competitionTypeId);

    // Every appearance counts toward the all-competition aggregates, regardless
    // of club or national team.
    const allRow = allSeasons[seasonId] ?? (allSeasons[seasonId] = createCounters());
    addGame(allRow, statistics, club, false);
    addGame(career, statistics, club, false);

    if (isNational) continue;
    const clubId = TM_CLUB_MAP[tmClubId];
    if (!clubId) continue;

    const key = `${seasonId}|${clubId}`;
    const row =
      seasons[key] ??
      (seasons[key] = {
        season: formatSeason(seasonId),
        seasonId,
        clubId,
        tmClubId,
        ...createCounters(),
        positionIds: [],
      });
    addGame(row, statistics, club, true);
    mappedGames += 1;
  }

  // Deduplicate position IDs and drop 0 (unknown) when other IDs exist.
  for (const row of Object.values(seasons)) {
    const ids = [...new Set(row.positionIds.filter((id) => Number.isInteger(id) && id > 0))];
    row.positionIds = ids;
  }

  const sortedAllSeasons = Object.fromEntries(
    Object.entries(allSeasons).sort((a, b) => Number(a[0]) - Number(b[0]))
  );

  return {
    seasons,
    allSeasons: sortedAllSeasons,
    career,
    totalGames: performances.length,
    mappedGames,
  };
}

function ratingFor(row, playerPosition) {
  // Transparent stats-based rating:
  //   48 base
  //   + playing time (up to 16), appearances (up to 6), starts (up to 3)
  //   + team points-per-game and goal difference (shrunk for small samples)
  //   + position-specific attack / clean-sheet / goals-conceded contributions
  //   - yellow-card discipline (up to 3)
  // Clamped to 40..99.
  const apps = row.apps;
  const minutes = row.minutes;
  const starts = row.starts;
  const goals = row.goals;
  const assists = row.assists;
  const yellow = row.yellow;
  const teamGames = row.teamStatsGames;

  const ppg = teamGames ? row.points / teamGames : 0;
  const gdpg = teamGames ? (row.goalsFor - row.goalsAgainst) / teamGames : 0;
  const gfpg = teamGames ? row.goalsFor / teamGames : 0;
  const ga90 = minutes ? (row.goalsAgainst / minutes) * 90 : 1.5;
  const csRate = teamGames ? row.cleanSheets / teamGames : 0;
  const goals90 = minutes ? (goals / minutes) * 90 : 0;
  const assists90 = minutes ? (assists / minutes) * 90 : 0;

  // Shrink team metrics for very small samples (a 1-game cameo should not look
  // like a title-winning season).
  const teamWeight = teamGames ? Math.min(1, teamGames / 8) : 0;
  const ppgAdj = 1.4 + (ppg - 1.4) * teamWeight;
  const gdpgAdj = gdpg * teamWeight;
  const gfpgAdj = 1.4 + (gfpg - 1.4) * teamWeight;
  const ga90Adj = 1.5 + (ga90 - 1.5) * teamWeight;

  // Shrink per-90 rates for small minutes so a 90-minute 2-goal cameo does not
  // become the best striker in the league.
  const rateWeight = minutes / (minutes + 600);
  const g90 = goals90 * rateWeight;
  const a90 = assists90 * rateWeight;

  const position =
    playerPosition ??
    positionGroupFromIds(row.positionIds ?? []) ??
    "MF";

  let score = 48;
  score += 16 * Math.min(1, minutes / 2400);
  score += Math.min(6, apps * 0.2);
  score += 3 * (apps ? starts / apps : 0);
  score += clamp((ppgAdj - 1.4) * 5, -5, 8);
  score += clamp(gdpgAdj * 4, -4, 6);

  switch (position) {
    case "GK":
      score += 1;
      score += csRate * 4;
      score += clamp((1.5 - ga90Adj) * 2.5, -3, 3);
      break;
    case "DF":
      score += 2;
      score += csRate * 3;
      score += clamp((1.5 - ga90Adj) * 2.5, -3, 3);
      score += Math.min(5, g90 * 8 + a90 * 6);
      break;
    case "MF":
      score += 2;
      score += csRate * 2;
      score += clamp((1.5 - ga90Adj) * 1.5, -2, 2);
      score += Math.min(10, g90 * 14 + a90 * 9);
      score += clamp((gfpgAdj - 1.4) * 1.5, -2, 3);
      break;
    case "FW":
      score += Math.min(18, g90 * 18 + a90 * 14);
      score += clamp((gfpgAdj - 1.4) * 2, -2, 4);
      break;
    default:
      score += 1;
      break;
  }

  score -= Math.min(3, yellow * 0.1);
  return clamp(Math.round(score), 40, 99);
}

// ---------------------------------------------------------------------------
// 1990s prior
//
// Pre-2000 Tunisian club match logs on Transfermarkt are extremely sparse: a
// legend can show up with a single 90-minute appearance, which yields a weak
// pure stats rating. We therefore blend a stats-based career/peak + national
// team prior into thin pre-2000 club samples. The prior is itself derived only
// from match statistics (all competitions) and national-team caps/goals; fame
// is never used. Full club seasons keep their pure stats rating.
// ---------------------------------------------------------------------------

const nationalStatsCache = new Map();

function readNationalStats(tmId) {
  const key = String(tmId);
  if (nationalStatsCache.has(key)) return nationalStatsCache.get(key);
  let result = { caps: 0, goals: 0 };
  try {
    const file = path.join(process.cwd(), ".cache", "players", `${key}.json`);
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const rows = Array.isArray(parsed?.national) ? parsed.national : [];
      result = {
        caps: rows.reduce((sum, row) => sum + safeNumber(row.matches, 0), 0),
        goals: rows.reduce((sum, row) => sum + safeNumber(row.goals, 0), 0),
      };
    }
  } catch {
    // Missing/unreadable national data: fall back to club stats only.
  }
  nationalStatsCache.set(key, result);
  return result;
}

function peakSeasonRating(cache, position) {
  let qualified = 0;
  let anySeason = 0;
  for (const row of Object.values(cache.allSeasons ?? {})) {
    const value = ratingFor(row, position);
    if (value > anySeason) anySeason = value;
    if ((row.apps >= 8 || row.minutes >= 600) && value > qualified) qualified = value;
  }
  return qualified || anySeason;
}

function legacyPriorFor(cache, player) {
  if (!cache?.career || !cache.career.apps) return null;

  const careerAll = ratingFor(cache.career, player.position);
  const peak = peakSeasonRating(cache, player.position);
  const careerPrior = clamp(Math.round(0.6 * careerAll + 0.4 * peak), 40, 82);

  const { caps, goals } = readNationalStats(player.transfermarktId);
  const nationalPrior =
    player.position === "GK"
      ? clamp(Math.round(60 + Math.min(25, caps / 4)), 40, 82)
      : clamp(Math.round(60 + Math.min(20, caps / 4) + Math.min(8, goals / 5)), 40, 82);

  const legendPrior = Math.max(careerPrior, nationalPrior);
  if (careerPrior < LEGACY_MIN_CAREER_PRIOR && caps < LEGACY_MIN_NATIONAL_CAPS) return null;

  return { careerAll, peak, careerPrior, caps, goals, nationalPrior, legendPrior };
}

/** Returns the base rating plus, for pre-2000 thin seasons, the prior blend. */
function adjustedRating(row, player, cache) {
  const base = ratingFor(row, player.position);
  if (row.seasonId >= LEGACY_SEASON_LIMIT) return { base, rating: base, legacy: null };

  const prior = legacyPriorFor(cache, player);
  if (!prior) return { base, rating: base, legacy: null };

  const seasonRow = cache.allSeasons?.[row.seasonId];
  const seasonRating =
    seasonRow && seasonRow.apps >= 5 && seasonRow.minutes >= 450
      ? ratingFor(seasonRow, player.position)
      : null;

  const target =
    seasonRating !== null
      ? Math.round(0.6 * seasonRating + 0.4 * prior.legendPrior)
      : prior.legendPrior;

  const sampleWeight = Math.min(1, row.minutes / 1200);
  const weight = clamp(Math.min(LEGACY_MAX_PRIOR_WEIGHT, 1 - sampleWeight), 0, LEGACY_MAX_PRIOR_WEIGHT);
  const rating = clamp(Math.round(base * (1 - weight) + target * weight), 40, 99);

  return {
    base,
    rating,
    legacy: {
      target,
      weight,
      seasonRating,
      careerAll: prior.careerAll,
      peak: prior.peak,
      careerPrior: prior.careerPrior,
      caps: prior.caps,
      goals: prior.goals,
      nationalPrior: prior.nationalPrior,
      legendPrior: prior.legendPrior,
    },
  };
}

// ---------------------------------------------------------------------------
// Scraping
// ---------------------------------------------------------------------------

async function fetchPerformance(tmId, attempt = 1) {
  const maxAttempts = 5;
  const url = `${API}/player/${tmId}/performance-game`;
  try {
    const response = await fetch(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(90_000),
    });

    if (response.status === 429 || response.status >= 500) {
      throw new Error(`HTTP ${response.status}`);
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`invalid JSON (${text.length} bytes)`);
    }
    if (!json?.success) throw new Error(`API error: ${json?.message ?? "unknown"}`);
    if (!Array.isArray(json?.data?.performance)) {
      throw new Error("payload has no performance array");
    }
    return json.data;
  } catch (error) {
    if (attempt >= maxAttempts) throw error;
    const backoff = Math.min(30_000, 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 500);
    await sleep(backoff);
    return fetchPerformance(tmId, attempt + 1);
  }
}

function cachePath(tmId) {
  return path.join(CACHE_DIR, `${tmId}.json`);
}

function readCache(tmId) {
  const file = cachePath(tmId);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed?.version !== CACHE_VERSION || parsed?.tmId !== String(tmId)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(tmId, player, data) {
  const payload = {
    version: CACHE_VERSION,
    tmId: String(tmId),
    playerId: player.id,
    playerName: player.name,
    fetchedAt: new Date().toISOString(),
    totalGames: data.totalGames,
    mappedGames: data.mappedGames,
    seasons: data.seasons,
    allSeasons: data.allSeasons,
    career: data.career,
  };
  fs.writeFileSync(cachePath(tmId), JSON.stringify(payload), "utf8");
  return payload;
}

async function scrape(players) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const queue = [];
  let cached = 0;
  for (const player of players) {
    if (!FORCE && readCache(player.transfermarktId)) {
      cached += 1;
      continue;
    }
    queue.push(player);
  }

  if (LIMIT > 0) queue.splice(LIMIT);
  if (!queue.length) {
    console.log(`Scrape: ${cached} cached, nothing to fetch.`);
    return { fetched: 0, failed: 0 };
  }

  console.log(
    `Scrape: ${players.length} players, ${cached} cached, ${queue.length} to fetch, concurrency ${CONCURRENCY}.`
  );

  let nextIndex = 0;
  let done = 0;
  let fetched = 0;
  const failures = [];
  const started = Date.now();

  async function worker(workerId) {
    while (true) {
      const index = nextIndex++;
      if (index >= queue.length) return;
      const player = queue[index];
      try {
        const data = await fetchPerformance(player.transfermarktId);
        writeCache(player.transfermarktId, player, aggregatePerformance(data));
        fetched += 1;
      } catch (error) {
        failures.push({
          playerId: player.id,
          tmId: String(player.transfermarktId),
          name: player.name,
          error: error?.message ?? String(error),
          at: new Date().toISOString(),
        });
      } finally {
        done += 1;
        if (done % 25 === 0 || done === queue.length) {
          const elapsed = (Date.now() - started) / 1000;
          const rate = done / Math.max(1, elapsed);
          const remaining = queue.length - done;
          const eta = rate > 0 ? remaining / rate : 0;
          console.log(
            `  ${done}/${queue.length} | ok ${fetched} | fail ${failures.length} | ` +
              `${rate.toFixed(2)}/s | ETA ${Math.ceil(eta)}s`
          );
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, (_, i) => worker(i)));

  if (failures.length) {
    fs.writeFileSync(FAILURES_FILE, JSON.stringify(failures, null, 2) + "\n", "utf8");
    console.log(`\n${failures.length} failure(s) written to ${FAILURES_FILE}`);
    for (const failure of failures.slice(0, 10)) {
      console.log(`  - ${failure.playerId} (${failure.tmId}): ${failure.error}`);
    }
  } else if (fs.existsSync(FAILURES_FILE)) {
    fs.rmSync(FAILURES_FILE, { force: true });
  }

  console.log(`Scrape finished: ${fetched} fetched, ${failures.length} failed.`);
  return { fetched, failed: failures.length };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

function readAllCaches(playersById) {
  if (!fs.existsSync(CACHE_DIR)) return [];
  const rows = [];
  for (const file of fs.readdirSync(CACHE_DIR)) {
    if (!file.endsWith(".json") || file.startsWith("_")) continue;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, file), "utf8"));
    } catch {
      continue;
    }
    if (parsed?.version !== CACHE_VERSION || !parsed?.seasons) continue;
    const player = playersById.get(parsed.playerId);
    if (!player) continue;
    rows.push({ cache: parsed, player });
  }
  return rows;
}

function aggregate(players) {
  const playersById = new Map(players.map((player) => [player.id, player]));
  const caches = readAllCaches(playersById);

  const squads = new Map(); // "clubId|season" -> { clubId, season, players: [] }
  const debug = [];
  let skippedEmpty = 0;
  let legacyAdjusted = 0;

  for (const { cache, player } of caches) {
    for (const row of Object.values(cache.seasons)) {
      if (!row || !row.apps) {
        skippedEmpty += 1;
        continue;
      }
      const outcome = adjustedRating(row, player, cache);
      const rating = outcome.rating;
      if (outcome.legacy) legacyAdjusted += 1;
      const key = `${row.clubId}|${row.season}`;
      let squad = squads.get(key);
      if (!squad) {
        squad = { clubId: row.clubId, season: row.season, players: [] };
        squads.set(key, squad);
      }
      squad.players.push({
        playerId: player.id,
        name: player.name,
        position: player.position ?? positionGroupFromIds(row.positionIds) ?? "MF",
        rating,
        stats: {
          apps: row.apps,
          starts: row.starts,
          minutes: row.minutes,
          goals: row.goals,
          assists: row.assists,
          yellow: row.yellow,
          red: row.red,
          cleanSheets: row.cleanSheets,
          teamStatsGames: row.teamStatsGames,
          points: row.points,
          goalsFor: row.goalsFor,
          goalsAgainst: row.goalsAgainst,
        },
      });
      debug.push({
        clubId: row.clubId,
        season: row.season,
        playerId: player.id,
        position: player.position ?? null,
        rating,
        baseRating: outcome.base,
        legacy: outcome.legacy,
        ...row,
      });
    }
  }

  const rows = [...squads.values()]
    .map((squad) => {
      squad.players.sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));
      return {
        clubId: squad.clubId,
        season: squad.season,
        mode: "replace",
        source: "manual",
        players: squad.players.map((entry) => ({
          playerId: entry.playerId,
          rating: entry.rating,
        })),
      };
    })
    .sort((a, b) => a.season.localeCompare(b.season) || a.clubId.localeCompare(b.clubId));

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(rows, null, 2) + "\n", "utf8");
  fs.mkdirSync(path.dirname(DEBUG_FILE), { recursive: true });
  fs.writeFileSync(
    DEBUG_FILE,
    JSON.stringify(
      debug.sort(
        (a, b) =>
          a.season.localeCompare(b.season) ||
          a.clubId.localeCompare(b.clubId) ||
          b.rating - a.rating
      ),
      null,
      2
    ) + "\n",
    "utf8"
  );

  const totalPlayers = rows.reduce((sum, row) => sum + row.players.length, 0);
  const ratings = debug.map((row) => row.rating);
  const seasons = [...new Set(rows.map((row) => row.season))].sort();
  const clubs = [...new Set(rows.map((row) => row.clubId))].sort();

  console.log(`\nAggregate: ${rows.length} club-seasons, ${totalPlayers} player entries.`);
  console.log(`  players cached: ${caches.length}/${players.length}`);
  console.log(`  1990s prior applied to ${legacyAdjusted} entries.`);
  console.log(`  seasons: ${seasons.length} (${seasons[0] ?? "-"} .. ${seasons[seasons.length - 1] ?? "-"})`);
  console.log(`  clubs: ${clubs.length} (${clubs.join(", ")})`);
  if (ratings.length) {
    const sorted = [...ratings].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const mean = ratings.reduce((sum, value) => sum + value, 0) / ratings.length;
    console.log(
      `  ratings: min ${sorted[0]}, p25 ${sorted[Math.floor(sorted.length * 0.25)]}, ` +
        `median ${median}, p75 ${sorted[Math.floor(sorted.length * 0.75)]}, max ${sorted[sorted.length - 1]}, ` +
        `mean ${mean.toFixed(1)}`
    );
  }
  if (skippedEmpty) console.log(`  skipped empty aggregate rows: ${skippedEmpty}`);

  // Coverage report: which seasons have how many club-seasons.
  const bySeason = new Map();
  for (const row of rows) bySeason.set(row.season, (bySeason.get(row.season) ?? 0) + 1);
  console.log("  club-seasons per season:");
  for (let year = FIRST_SEASON; year <= LAST_SEASON; year += 1) {
    const season = formatSeason(year);
    const count = bySeason.get(season) ?? 0;
    console.log(`    ${season}: ${count}`);
  }

  console.log(`\nWrote ${OUTPUT_FILE}`);
  console.log(`Wrote ${DEBUG_FILE}`);
  return rows;
}

// ---------------------------------------------------------------------------

const players = JSON.parse(fs.readFileSync(PLAYERS_FILE, "utf8"));
if (!Array.isArray(players)) {
  console.error("data/players.json must be an array.");
  process.exit(1);
}

if (MODE === "scrape" || MODE === "all") {
  const result = await scrape(players);
  if (MODE === "scrape") {
    process.exit(result.failed > 0 ? 1 : 0);
  }
}

if (MODE === "aggregate" || MODE === "all") {
  aggregate(players);
}
