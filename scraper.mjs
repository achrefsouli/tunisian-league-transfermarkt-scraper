#!/usr/bin/env node
/**
 * Tunisian Ligue 1 player scraper — Transfermarkt JSON API edition.
 *
 * Builds data/players.json in the same shape as the Foot Tic-Tac-Toe Tunisia
 * dataset, for every player who appeared in a Ligue 1 squad from 1990 to 2026.
 *
 * Data sources (tmapi.transfermarkt.technology):
 *   /competition/TUN1/table?season=YYYY   clubs in the top flight each season
 *   /club/{id}/squad?season=YYYY          squad members for a club-season
 *   /players?ids[]=...                    bulk player details (DOB, nationality)
 *   /transfer/history/player/{id}         club history / loans / countries
 *   /player/{id}/national-career-history  senior & youth national-team caps
 *   /club/{id}                            senior-vs-youth national team lookup
 *   /attributes                           country id -> name / FIFA code
 *
 * Usage:
 *   node scraper.mjs
 *   node scraper.mjs --from=2010 --to=2026 --concurrency=6
 *   node scraper.mjs --stage=collect     # squads + details only
 *   node scraper.mjs --stage=assemble    # rebuild JSON from cache
 *
 * Everything is cached under .cache/ and the run is resumable.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import countries from "i18n-iso-countries";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(__dirname, ".cache");
const DATA_DIR = path.join(__dirname, "data");
const OUT_FILE = path.join(DATA_DIR, "players.json");

const API = "https://tmapi.transfermarkt.technology";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HEADERS = {
  "User-Agent": USER_AGENT,
  "Accept-Language": "en-US,en;q=0.9",
  Accept: "application/json",
  Origin: "https://www.transfermarkt.com",
  Referer: "https://www.transfermarkt.com/",
};

const CURRENT_SEASON = 2026; // 2026/27
const NAT_TEAM_TUNISIA = "3670";
const TUNISIA_COUNTRY_ID = "173";

/**
 * Transfermarkt club id -> id used by data/clubs.json in the game.
 * Only clubs that actually appear in Ligue 1 1990-2026 are needed.
 * Clubs in Transfermarkt data with no equivalent in clubs.json
 * (CO Medenine, EGS Gafsa, AS Rejiche, OC Kerkennah, Sfax Railways,
 * Olympique du Kef, CO Transports, Stade Soussien, EO Goulette et Kram)
 * are skipped.
 */
const TM_CLUB_MAP = {
  "3342": "est", // Espérance Sportive de Tunis
  "819": "ca", // Club Africain
  "250": "ess", // Étoile Sportive du Sahel
  "581": "css", // Club Sportif Sfaxien
  "9890": "usm", // Union Sportive Monastirienne
  "4812": "st", // Stade Tunisien
  "12717": "cab", // Club Athlétique Bizertin
  "30507": "usbg", // Union Sportive de Ben Guerdane
  "39801": "esm", // Étoile Sportive de Métlaoui
  "22812": "asg", // Avenir Sportif de Gabès
  "18792": "asm", // Avenir Sportif de La Marsa
  "52128": "ass", // Avenir Sportif de Soliman
  "22815": "cshl", // Club Sportif de Hammam-Lif
  "22817": "eshs", // Étoile Sportive de Hammam Sousse
  "2205": "esz", // Espérance Sportive de Zarzis
  "88478": "jso", // Jeunesse Sportive d'El Omrane
  "8117": "ob", // Olympique Béja
  "63909": "pss", // Patronage Sportif de Sakiet Eddaïer
  "17534": "jsk", // Jeunesse Sportive Kairouanaise
  "51774": "ust", // Union Sportive de Tataouine
  "22813": "ask", // Avenir Sportif de Kasserine
  "44805": "eosb", // Étoile Olympique de Sidi Bouzid
  "22821": "stg", // Stade Gabèsien
  "50956": "csc", // Club Sportif de Chebba
  "21355": "esbk", // Étoile Sportive de Beni-Khalled
  "24969": "asd", // Association Sportive de Djerba
  "22819": "js", // Jendouba Sport
};

const NATIONALITY_OVERRIDES = {
  "czech republic": "CZ",
  czechia: "CZ",
  turkey: "TR",
  "türkiye": "TR",
  "ivory coast": "CI",
  "cote d'ivoire": "CI",
  "côte d'ivoire": "CI",
  "dr congo": "CD",
  "congo dr": "CD",
  "democratic republic of the congo": "CD",
  congo: "CG",
  "congo-brazzaville": "CG",
  "cape verde": "CV",
  "cabo verde": "CV",
  kosovo: "XK",
  "united states": "US",
  usa: "US",
  "south korea": "KR",
  "korea republic": "KR",
  "north korea": "KP",
  iran: "IR",
  "ir iran": "IR",
  uae: "AE",
  "united arab emirates": "AE",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  "northern ireland": "GB",
  "bosnia-herzegovina": "BA",
  "bosnia and herzegovina": "BA",
  "north macedonia": "MK",
  macedonia: "MK",
  "trinidad & tobago": "TT",
  "trinidad and tobago": "TT",
  "st. kitts & nevis": "KN",
  "st. lucia": "LC",
  "sao tome and principe": "ST",
  "são tomé and príncipe": "ST",
  "guinea-bissau": "GW",
  "equatorial guinea": "GQ",
  "central african republic": "CF",
  "south sudan": "SS",
  curacao: "CW",
  "curaçao": "CW",
  "chinese taipei": "TW",
  "st. vincent & grenadines": "VC",
  "antigua & barbuda": "AG",
};

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
function arg(name, fallback) {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const [, value] = hit.split("=");
  return value === undefined ? true : value;
}
const STAGE = String(arg("stage", "all"));
const FROM_SEASON = Number(arg("from", 1990));
const TO_SEASON = Number(arg("to", CURRENT_SEASON));
const CONCURRENCY = Math.max(1, Number(arg("concurrency", 6)));

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value), "utf8");
}

function createLimiter(concurrency, minIntervalMs) {
  let active = 0;
  let nextStart = 0;
  const queue = [];
  const pump = () => {
    if (active >= concurrency) return;
    const now = Date.now();
    if (now < nextStart) {
      setTimeout(pump, nextStart - now);
      return;
    }
    const job = queue.shift();
    if (!job) return;
    active += 1;
    nextStart = Date.now() + minIntervalMs;
    Promise.resolve()
      .then(job.fn)
      .then(job.resolve, job.reject)
      .finally(() => {
        active -= 1;
        pump();
      });
    pump();
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      pump();
    });
}

const limit = createLimiter(CONCURRENCY, 90);
let consecutiveFailures = 0;

async function getJson(url, { retries = 4 } = {}) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await limit(() =>
        fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(45_000) })
      );
      if (res.status === 429 || res.status === 503 || res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} ${url}`);
        err.status = res.status;
        throw err;
      }
      const payload = await res.json();
      if (payload && payload.success === false) {
        const err = new Error(`API error: ${payload.message} (${url})`);
        err.status = 400;
        throw err;
      }
      consecutiveFailures = 0;
      await sleep(20 + Math.floor(Math.random() * 50));
      return payload;
    } catch (err) {
      if (err.status === 404 || err.status === 400) throw err;
      if (attempt === retries) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= 40) {
          throw new Error(`Circuit breaker after ${consecutiveFailures} failures: ${err.message}`);
        }
        throw err;
      }
      await sleep(500 * 2 ** attempt + Math.floor(Math.random() * 400));
    }
  }
}

function parseDob(value) {
  if (!value) return null;
  const year = Number(String(value).slice(0, 4));
  return Number.isFinite(year) ? year : null;
}

function slugify(text) {
  return String(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[øØ]/g, "o")
    .replace(/[đĐ]/g, "d")
    .replace(/[łŁ]/g, "l")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function makeAliases(name, passportName) {
  const aliases = new Set();
  const clean = String(name || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  aliases.add(clean);
  const parts = clean.split(" ");
  if (parts.length > 1) aliases.add(parts[parts.length - 1]);
  if (parts.length > 2) aliases.add(`${parts[0]} ${parts[parts.length - 1]}`);
  const stripped = clean.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (stripped !== clean) aliases.add(stripped);
  if (passportName && /[\u0600-\u06FF]/.test(passportName) && passportName !== clean) {
    aliases.add(passportName.trim());
  }
  return [...aliases].filter((a) => a.length >= 2);
}

function fameFor(marketValue, nationalTeam, caps) {
  let base;
  if (!marketValue || marketValue <= 0) base = 1;
  else if (marketValue < 10_000) base = 2;
  else if (marketValue < 25_000) base = 4;
  else if (marketValue < 50_000) base = 6;
  else if (marketValue < 100_000) base = 9;
  else if (marketValue < 200_000) base = 12;
  else if (marketValue < 350_000) base = 15;
  else if (marketValue < 600_000) base = 18;
  else if (marketValue < 1_000_000) base = 21;
  else if (marketValue < 2_000_000) base = 24;
  else if (marketValue < 4_000_000) base = 27;
  else base = 30;
  if (nationalTeam) base += 2;
  base += Math.min(4, Math.floor((caps || 0) / 15));
  return Math.max(1, Math.min(30, base));
}

// ---------------------------------------------------------------------------
// reference data
// ---------------------------------------------------------------------------
let countryById = new Map();
const clubInfoCache = new Map();
const nationalTeamType = new Map();

async function loadCountries() {
  const file = path.join(CACHE_DIR, "countries.json");
  let payload = readJson(file);
  if (!payload) {
    payload = await getJson(`${API}/attributes`);
    writeJson(file, payload);
  }
  const list = payload?.data?.countries || [];
  countryById = new Map(list.map((c) => [String(c.id), c]));
  console.log(`  countries: ${countryById.size}`);
}

function countryIso(id) {
  const country = countryById.get(String(id));
  if (!country) return null;
  const name = country.name || "";
  const override = NATIONALITY_OVERRIDES[name.toLowerCase()];
  if (override) return override;
  return countries.getAlpha2Code(name, "en") || null;
}

async function clubInfo(clubId) {
  const id = String(clubId);
  if (clubInfoCache.has(id)) return clubInfoCache.get(id);
  const file = path.join(CACHE_DIR, "clubs", `${id}.json`);
  let info = readJson(file);
  if (!info) {
    try {
      const payload = await getJson(`${API}/club/${id}`);
      const data = payload?.data || {};
      info = {
        id,
        name: data.name || null,
        isNationalTeam: Boolean(data.baseDetails?.isNationalTeam),
        clubTypeId: data.baseDetails?.clubTypeId ?? null,
        countryId: data.baseDetails?.countryId ?? null,
      };
      writeJson(file, info);
    } catch {
      info = { id, name: null, isNationalTeam: false, clubTypeId: null, countryId: null };
    }
  }
  clubInfoCache.set(id, info);
  return info;
}

// ---------------------------------------------------------------------------
// stage 1: clubs per season
// ---------------------------------------------------------------------------
async function seasonClubs(season) {
  const file = path.join(CACHE_DIR, `api-competition-${season}.json`);
  const cached = readJson(file);
  if (cached) return cached;

  const payload = await getJson(`${API}/competition/TUN1/table?season=${season}`);
  const ids = new Set();
  for (const table of payload?.data?.tables || []) {
    for (const row of table.clubs || []) {
      if (row.clubId) ids.add(String(row.clubId));
    }
  }
  const result = [...ids];
  if (result.length < 8) throw new Error(`Season ${season}: only ${result.length} clubs returned`);
  writeJson(file, result);
  console.log(`  ${season}: ${result.length} clubs`);
  return result;
}

// ---------------------------------------------------------------------------
// stage 2: squads
// ---------------------------------------------------------------------------
async function fetchSquad(clubId, season) {
  const file = path.join(CACHE_DIR, "squads-api", `${season}-${clubId}.json`);
  const cached = readJson(file);
  if (cached) return cached;
  const payload = await getJson(`${API}/club/${clubId}/squad?season=${season}`);
  const playerIds = [
    ...new Set((payload?.data?.squad || []).map((p) => String(p.playerId)).filter(Boolean)),
  ];
  const result = { clubId: String(clubId), season, playerIds };
  writeJson(file, result);
  return result;
}

// ---------------------------------------------------------------------------
// stage 3: bulk player details
// ---------------------------------------------------------------------------
function parsePlayerDetail(p) {
  const mvCurrent = p.marketValueDetails?.current?.value;
  const mvPrevious = p.marketValueDetails?.previous?.value;
  const mvHighest = p.marketValueDetails?.highest?.value;
  const marketValue =
    [mvCurrent, mvPrevious, mvHighest].find((v) => typeof v === "number" && v > 0) ?? null;

  const nationalityIds = [
    p.nationalityDetails?.nationalities?.nationalityId,
    p.nationalityDetails?.nationalities?.secondNationalityId,
  ]
    .map((v) => (v == null ? null : String(v)))
    .filter((v) => v && v !== "0");

  const currentAssignment = (p.clubAssignments || []).find((a) => a.type === "current");
  return {
    id: String(p.id),
    name: (p.name || `${p.firstName || ""} ${p.lastName || ""}`.trim()).trim(),
    passportName: p.nationalityDetails?.passportName || "",
    birthYear: parseDob(p.lifeDates?.dateOfBirth),
    dateOfBirth: p.lifeDates?.dateOfBirth || null,
    nationalityIds: [...new Set(nationalityIds)],
    countryOfBirthId:
      p.birthPlaceDetails?.countryOfBirthId == null
        ? null
        : String(p.birthPlaceDetails.countryOfBirthId),
    marketValue,
    position: p.attributes?.position?.name || p.attributes?.positionGroupName || null,
    foot: p.attributes?.preferredFoot?.name || null,
    currentClubId: currentAssignment ? String(currentAssignment.clubId) : null,
  };
}

async function fetchDetails(playerIds) {
  const missing = playerIds.filter(
    (id) => !fs.existsSync(path.join(CACHE_DIR, "details", `${id}.json`))
  );
  if (!missing.length) return 0;

  const BATCH = 300;
  let fetched = 0;
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const url = `${API}/players?${batch.map((id) => `ids[]=${encodeURIComponent(id)}`).join("&")}`;
    const payload = await getJson(url);
    const found = new Set();
    for (const raw of payload?.data || []) {
      const detail = parsePlayerDetail(raw);
      writeJson(path.join(CACHE_DIR, "details", `${detail.id}.json`), detail);
      found.add(detail.id);
    }
    for (const id of batch) {
      if (!found.has(id)) {
        writeJson(path.join(CACHE_DIR, "details", `${id}.json`), { id, missing: true });
      }
    }
    fetched += batch.length;
    process.stdout.write(`  details ${fetched}/${missing.length}\r`);
  }
  process.stdout.write("\n");
  return fetched;
}

// ---------------------------------------------------------------------------
// stage 4: transfers + national career
// ---------------------------------------------------------------------------
function parseTransferHistory(payload) {
  const data = payload?.data || {};
  const history = data.history || {};
  const events = [];
  for (const entry of [...(history.terminated || []), ...(history.pending || [])]) {
    const date = entry.details?.date || null;
    if (!date) continue;
    events.push({
      date,
      year: Number(date.slice(0, 4)),
      from: entry.transferSource?.clubId ? String(entry.transferSource.clubId) : null,
      to: entry.transferDestination?.clubId ? String(entry.transferDestination.clubId) : null,
      fromCountry: entry.transferSource?.countryId
        ? String(entry.transferSource.countryId)
        : null,
      toCountry: entry.transferDestination?.countryId
        ? String(entry.transferDestination.countryId)
        : null,
      kind: entry.typeDetails?.type || null,
    });
  }
  events.sort((a, b) => a.date.localeCompare(b.date));
  return events;
}

async function fetchTransferHistory(playerId) {
  const payload = await getJson(`${API}/transfer/history/player/${playerId}`);
  return parseTransferHistory(payload);
}

async function fetchNationalCareer(playerId) {
  const payload = await getJson(`${API}/player/${playerId}/national-career-history`);
  const history = payload?.data?.history || [];
  return history
    .filter((row) => Number(row.gamesPlayed) > 0)
    .map((row) => ({
      teamId: String(row.clubId),
      matches: Number(row.gamesPlayed) || 0,
      goals: Number(row.goalsScored) || 0,
    }));
}

async function enrichPlayer(playerId) {
  const file = path.join(CACHE_DIR, "players", `${playerId}.json`);
  const cached = readJson(file);
  const retryable = (message) => message && !String(message).startsWith("HTTP 404");
  if (
    cached &&
    Array.isArray(cached.transfers) &&
    Array.isArray(cached.national) &&
    !retryable(cached.failed?.transfers) &&
    !retryable(cached.failed?.national)
  ) {
    return cached;
  }

  const [transfers, national] = await Promise.allSettled([
    fetchTransferHistory(playerId),
    fetchNationalCareer(playerId),
  ]);

  const result = {
    id: playerId,
    transfers: transfers.status === "fulfilled" ? transfers.value : [],
    national: national.status === "fulfilled" ? national.value : [],
    failed: {
      transfers:
        transfers.status === "rejected" && transfers.reason?.status !== 404
          ? String(transfers.reason?.message || transfers.reason)
          : null,
      national:
        national.status === "rejected" && national.reason?.status !== 404
          ? String(national.reason?.message || national.reason)
          : null,
    },
  };
  writeJson(file, result);
  return result;
}

async function resolveNationalTeams(enriched) {
  const ids = new Set();
  for (const entry of enriched.values()) {
    for (const cap of entry.national) ids.add(cap.teamId);
  }
  let done = 0;
  for (const id of ids) {
    const info = await clubInfo(id);
    nationalTeamType.set(id, info);
    done += 1;
    if (done % 20 === 0) process.stdout.write(`  national teams ${done}/${ids.size}\r`);
  }
  process.stdout.write(`  national teams ${done}/${ids.size}\n`);
}

// ---------------------------------------------------------------------------
// stage 5: stints + assembly
// ---------------------------------------------------------------------------
function squadStints(memberships, currentTmClub) {
  const stints = [];
  for (const [clubId, seasonSet] of memberships) {
    const seasons = [...seasonSet].sort((a, b) => a - b);
    let runStart = seasons[0];
    let previous = seasons[0];
    const push = (start, end) => {
      const open = end >= CURRENT_SEASON || clubId === currentTmClub;
      stints.push({ clubId, from: start, to: open ? null : end + 1, open });
    };
    for (let i = 1; i < seasons.length; i++) {
      const season = seasons[i];
      if (season === previous + 1) {
        previous = season;
        continue;
      }
      push(runStart, previous);
      runStart = season;
      previous = season;
    }
    push(runStart, previous);
  }
  return stints;
}

function transferStints(events, currentTmClub) {
  const starts = new Map();
  const ends = new Map();
  for (const event of events) {
    if (!event.year) continue;
    if (event.to && event.from !== event.to) {
      starts.set(event.to, Math.min(starts.get(event.to) ?? event.year, event.year));
    }
    if (event.from && event.from !== event.to) {
      ends.set(event.from, Math.max(ends.get(event.from) ?? event.year, event.year));
    }
  }
  const stints = [];
  for (const [tmClubId, clubId] of Object.entries(TM_CLUB_MAP)) {
    if (!starts.has(tmClubId) && !ends.has(tmClubId)) continue;
    const open = currentTmClub === tmClubId;
    stints.push({
      clubId,
      from: starts.get(tmClubId) ?? null,
      to: open ? null : ends.get(tmClubId) ?? null,
      open,
    });
  }
  return stints;
}

function mergeStints(stints) {
  const byClub = new Map();
  for (const stint of stints) {
    const entry = byClub.get(stint.clubId) || {
      clubId: stint.clubId,
      froms: [],
      tos: [],
      open: false,
    };
    if (stint.from != null) entry.froms.push(stint.from);
    if (stint.to != null) entry.tos.push(stint.to);
    if (stint.open) entry.open = true;
    byClub.set(stint.clubId, entry);
  }
  const merged = [];
  for (const entry of byClub.values()) {
    const from = entry.froms.length ? Math.min(...entry.froms) : null;
    let to = entry.open ? null : entry.tos.length ? Math.max(...entry.tos) : null;
    if (from != null && to != null && to < from) to = from;
    merged.push({ clubId: entry.clubId, from, to });
  }
  merged.sort((a, b) => {
    if (a.from == null && b.from == null) return a.clubId.localeCompare(b.clubId);
    if (a.from == null) return 1;
    if (b.from == null) return -1;
    return a.from - b.from;
  });
  return merged;
}

async function assemble() {
  console.log("\nAssembling dataset...");
  await loadCountries();

  const squadDir = path.join(CACHE_DIR, "squads-api");
  const squadFiles = fs.existsSync(squadDir)
    ? fs.readdirSync(squadDir).filter((f) => f.endsWith(".json"))
    : [];
  if (!squadFiles.length) throw new Error("No squad cache. Run --stage=collect first.");

  const membershipsById = new Map();
  for (const file of squadFiles) {
    const squad = readJson(path.join(squadDir, file));
    if (!squad) continue;
    const appClubId = TM_CLUB_MAP[squad.clubId];
    if (!appClubId) continue;
    for (const playerId of squad.playerIds) {
      if (!membershipsById.has(playerId)) membershipsById.set(playerId, new Map());
      const memberships = membershipsById.get(playerId);
      if (!memberships.has(appClubId)) memberships.set(appClubId, new Set());
      memberships.get(appClubId).add(squad.season);
    }
  }

  const playerIds = [...membershipsById.keys()];
  console.log(`  unique players in squads: ${playerIds.length}`);

  const details = new Map();
  for (const id of playerIds) {
    const detail = readJson(path.join(CACHE_DIR, "details", `${id}.json`));
    if (detail && !detail.missing) details.set(id, detail);
  }
  console.log(`  player details available: ${details.size}`);

  const enriched = new Map();
  let done = 0;
  for (const id of playerIds) {
    const entry = await enrichPlayer(id);
    enriched.set(id, entry);
    done += 1;
    if (done % 50 === 0 || done === playerIds.length) {
      process.stdout.write(`  enrichment ${done}/${playerIds.length}\r`);
    }
  }
  process.stdout.write("\n");

  await resolveNationalTeams(enriched);

  const players = [];
  const usedSlugs = new Map();
  const today = new Date().toISOString().slice(0, 10);

  for (const playerId of playerIds) {
    const detail = details.get(playerId);
    if (!detail || !detail.birthYear) continue;
    if (!detail.name) continue;

    const memberships = membershipsById.get(playerId);
    if (!memberships || !memberships.size) continue;

    const currentTmClub = detail.currentClubId;
    const transfers = enriched.get(playerId)?.transfers || [];
    const national = enriched.get(playerId)?.national || [];

    const stints = mergeStints([
      ...squadStints(memberships, currentTmClub),
      ...transferStints(transfers, currentTmClub),
    ]);
    if (!stints.length) continue;

    const seniorCaps = national.filter((cap) => {
      const info = nationalTeamType.get(cap.teamId);
      return info && info.isNationalTeam && info.clubTypeId === 1;
    });
    const nationalTeam = seniorCaps.length > 0;
    const caps = seniorCaps.reduce((sum, cap) => sum + cap.matches, 0);
    const playedForTunisia = seniorCaps.some((cap) => cap.teamId === NAT_TEAM_TUNISIA);

    let nationality = null;
    if (playedForTunisia) {
      nationality = "TN";
    } else {
      for (const nationalityId of detail.nationalityIds) {
        const iso = countryIso(nationalityId);
        if (iso) {
          nationality = iso;
          break;
        }
      }
      if (!nationality && detail.nationalityIds.length) {
        nationality = countryById.get(detail.nationalityIds[0])?.name || "TN";
      }
      if (!nationality) nationality = "TN";
    }

    const playedAbroad = transfers.some((event) => {
      const from = event.fromCountry == null ? null : String(event.fromCountry);
      const to = event.toCountry == null ? null : String(event.toCountry);
      const foreign = (country) => country && country !== "0" && country !== TUNISIA_COUNTRY_ID;
      return foreign(from) || foreign(to);
    });

    let slug = slugify(detail.name) || `player-${playerId}`;
    if (usedSlugs.has(slug)) slug = `${slug}-${playerId}`;
    usedSlugs.set(slug, playerId);

    players.push({
      id: slug,
      name: detail.name,
      aliases: makeAliases(detail.name, detail.passportName),
      nationality,
      birthYear: detail.birthYear,
      clubIds: stints.map((s) => s.clubId),
      nationalTeam,
      playedAbroad,
      fame: fameFor(detail.marketValue, nationalTeam, caps),
      source: "transfermarkt",
      lastUpdated: today,
      stints: stints.map((s) => ({ clubId: s.clubId, from: s.from, to: s.to })),
      transfermarktId: playerId,
    });
  }

  players.sort((a, b) => a.name.localeCompare(b.name, "en"));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(players, null, 2), "utf8");

  const clubTally = new Map();
  for (const player of players) {
    for (const clubId of player.clubIds) clubTally.set(clubId, (clubTally.get(clubId) || 0) + 1);
  }
  const multiClub = players.filter((p) => p.clubIds.length > 1).length;
  const withYears = players.filter((p) => p.stints.some((s) => s.from != null)).length;
  const bornAfter2000 = players.filter((p) => p.birthYear >= 2000).length;
  const bornBefore1990 = players.filter((p) => p.birthYear < 1990).length;

  console.log(`\nSaved ${players.length} players to ${OUT_FILE}`);
  console.log(`  multi-club players: ${multiClub}`);
  console.log(`  players with stint years: ${withYears}`);
  console.log(`  national-team players: ${players.filter((p) => p.nationalTeam).length}`);
  console.log(`  players who played abroad: ${players.filter((p) => p.playedAbroad).length}`);
  console.log(`  born >= 2000: ${bornAfter2000}, born < 1990: ${bornBefore1990}`);
  console.log(`  clubs represented: ${clubTally.size}`);
  console.log(
    "  top clubs: " +
      [...clubTally.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([club, count]) => `${club}=${count}`)
        .join(", ")
  );
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(path.join(CACHE_DIR, "squads-api"), { recursive: true });
  fs.mkdirSync(path.join(CACHE_DIR, "details"), { recursive: true });
  fs.mkdirSync(path.join(CACHE_DIR, "players"), { recursive: true });
  fs.mkdirSync(path.join(CACHE_DIR, "clubs"), { recursive: true });

  if (STAGE === "all" || STAGE === "collect") {
    console.log(`Collecting Ligue 1 seasons ${FROM_SEASON}-${TO_SEASON}...`);
    const pairs = [];
    for (let season = FROM_SEASON; season <= TO_SEASON; season++) {
      const clubIds = await seasonClubs(season);
      for (const clubId of clubIds) {
        if (!TM_CLUB_MAP[clubId]) continue;
        pairs.push({ clubId, season });
      }
    }

    console.log(`Fetching ${pairs.length} club-season squads...`);
    let done = 0;
    for (const { clubId, season } of pairs) {
      await fetchSquad(clubId, season);
      done += 1;
      if (done % 20 === 0 || done === pairs.length) {
        process.stdout.write(`  squads ${done}/${pairs.length}\r`);
      }
    }
    process.stdout.write("\n");

    const ids = new Set();
    for (const { clubId, season } of pairs) {
      const squad = readJson(path.join(CACHE_DIR, "squads-api", `${season}-${clubId}.json`));
      for (const id of squad?.playerIds || []) ids.add(id);
    }
    console.log(`  unique players: ${ids.size}`);
    console.log("Fetching player details in bulk...");
    await fetchDetails([...ids]);
  }

  if (STAGE === "all" || STAGE === "assemble" || STAGE === "collect") {
    await assemble();
  }
}

main().catch((err) => {
  console.error("\nScraper failed:", err);
  process.exit(1);
});
