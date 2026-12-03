import fs from "fs";
import path from "path";

const PLAYERS_FILE = path.join(process.cwd(), "data", "players.json");
const SQUADS_FILE = path.join(process.cwd(), "data", "season-squads-ratings.json");
const DEBUG_FILE = path.join(process.cwd(), ".cache", "season-squads-ratings.debug.json");
const DEFAULT_CLUBS = [
  "est", "ca", "ess", "css", "usm", "st", "cab", "usbg", "esm", "asg",
  "asm", "ass", "cshl", "eshs", "esz", "jso", "ob", "pss", "jsk", "ust",
  "ask", "eosb", "stg", "csc", "esbk", "asd", "js", "asoe", "csk", "esr",
  "usb", "uss",
];

function loadAllowedClubs() {
  const clubsPath = process.env.CLUBS_FILE || path.join(process.cwd(), "data", "clubs.json");
  if (fs.existsSync(clubsPath)) {
    return new Set(JSON.parse(fs.readFileSync(clubsPath, "utf8")).map((club) => club.id));
  }
  return new Set(DEFAULT_CLUBS);
}

const players = JSON.parse(fs.readFileSync(PLAYERS_FILE, "utf8"));
const playerById = new Map(players.map((player) => [player.id, player]));
const allowedClubs = loadAllowedClubs();

const raw = JSON.parse(fs.readFileSync(SQUADS_FILE, "utf8"));
const errors = [];
const warnings = [];

if (!Array.isArray(raw)) {
  console.error("season-squads-ratings.json must be an array.");
  process.exit(1);
}

const keys = new Set();
let totalEntries = 0;
const ratings = [];
const squadSizes = [];
const seasons = new Set();
const clubs = new Set();

for (const [index, row] of raw.entries()) {
  const label = `row ${index} (${row?.clubId ?? "?"} ${row?.season ?? "?"})`;
  if (!row || typeof row !== "object") {
    errors.push(`${label}: not an object`);
    continue;
  }
  if (typeof row.clubId !== "string" || !allowedClubs.has(row.clubId)) {
    errors.push(`${label}: unknown clubId "${String(row.clubId)}"`);
  }
  if (typeof row.season !== "string" || !/^(\d{4})-(\d{2})$/.test(row.season)) {
    errors.push(`${label}: malformed season "${String(row.season)}"`);
  } else {
    const start = Number(row.season.slice(0, 4));
    const end = Number(row.season.slice(5, 7));
    if (String(start + 1).slice(-2) !== String(end).padStart(2, "0")) {
      errors.push(`${label}: season end year does not follow start year`);
    }
    if (start < 1990 || start > 2026) {
      errors.push(`${label}: season outside 1990-2026`);
    }
    seasons.add(row.season);
  }
  if (row.mode !== "replace") errors.push(`${label}: mode must be "replace"`);
  if (typeof row.source !== "string" || !row.source.trim()) {
    errors.push(`${label}: missing source`);
  }
  if (!Array.isArray(row.players) || row.players.length === 0) {
    errors.push(`${label}: players must be a non-empty array`);
    continue;
  }

  const key = `${row.clubId}|${row.season}`;
  if (keys.has(key)) errors.push(`${label}: duplicate club-season key`);
  keys.add(key);
  if (row.clubId) clubs.add(row.clubId);

  const seen = new Set();
  squadSizes.push(row.players.length);
  for (const [playerIndex, entry] of row.players.entries()) {
    const playerLabel = `${label} player ${playerIndex}`;
    if (!entry || typeof entry !== "object") {
      errors.push(`${playerLabel}: not an object`);
      continue;
    }
    if (typeof entry.playerId !== "string" || !playerById.has(entry.playerId)) {
      errors.push(`${playerLabel}: unknown playerId "${String(entry.playerId)}"`);
    }
    if (seen.has(entry.playerId)) errors.push(`${playerLabel}: duplicate playerId "${entry.playerId}"`);
    seen.add(entry.playerId);
    if (!Number.isInteger(entry.rating) || entry.rating < 40 || entry.rating > 99) {
      errors.push(`${playerLabel}: rating must be an integer 40-99 (got ${entry.rating})`);
    } else {
      ratings.push(entry.rating);
    }
    totalEntries += 1;
  }
}

// Cross-check against the debug file: every output entry must have >= 1 appearance.
if (fs.existsSync(DEBUG_FILE)) {
  const debug = JSON.parse(fs.readFileSync(DEBUG_FILE, "utf8"));
  const debugByKey = new Map();
  for (const row of debug) {
    debugByKey.set(`${row.clubId}|${row.season}|${row.playerId}`, row);
  }
  for (const row of raw) {
    for (const entry of row.players ?? []) {
      const key = `${row.clubId}|${row.season}|${entry.playerId}`;
      const stat = debugByKey.get(key);
      if (!stat) {
        errors.push(`debug: missing stats for ${key}`);
      } else if (!(stat.apps >= 1) || !(stat.minutes >= 0)) {
        errors.push(`debug: ${key} has no appearance`);
      }
    }
  }
} else {
  warnings.push("debug stats file not found; cannot verify appearances");
}

const sortedRatings = [...ratings].sort((a, b) => a - b);
const median = sortedRatings[Math.floor(sortedRatings.length / 2)];
const mean = ratings.reduce((sum, value) => sum + value, 0) / Math.max(1, ratings.length);
const squadSizeCounts = squadSizes.reduce((acc, size) => {
  const bucket = size >= 14 ? "14+" : size >= 10 ? "10-13" : size >= 5 ? "5-9" : "1-4";
  acc[bucket] = (acc[bucket] ?? 0) + 1;
  return acc;
}, {});

console.log(`Rows: ${raw.length}`);
console.log(`Player entries: ${totalEntries}`);
console.log(`Seasons: ${seasons.size} (${[...seasons].sort()[0]} .. ${[...seasons].sort().slice(-1)[0]})`);
console.log(`Clubs: ${clubs.size}`);
console.log(
  `Ratings: min ${sortedRatings[0]}, median ${median}, max ${sortedRatings.slice(-1)[0]}, mean ${mean.toFixed(1)}`
);
console.log(`Squad sizes: ${JSON.stringify(squadSizeCounts)}`);
console.log(`Smallest squads: ${[...squadSizes].sort((a, b) => a - b).slice(0, 10).join(", ")}`);

if (warnings.length) {
  console.log(`\n${warnings.length} warning(s):`);
  for (const warning of warnings) console.log(`  - ${warning}`);
}

if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  for (const error of errors.slice(0, 50)) console.error(`  - ${error}`);
  if (errors.length > 50) console.error(`  ... and ${errors.length - 50} more`);
  process.exit(1);
}

console.log("\nValidation passed.");
