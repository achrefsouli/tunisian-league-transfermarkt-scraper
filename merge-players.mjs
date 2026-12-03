import fs from "fs";
import path from "path";

/**
 * Merges the freshly scraped 1990-2026 dataset with the previous 2010-2026
 * dataset, preserving existing player ids and positions and collapsing
 * duplicates by Transfermarkt id.
 */

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, "data");
const PREVIOUS = path.join(DATA_DIR, "players.backup-2010-2026.json");
const FRESH = path.join(DATA_DIR, "players.json");
const RAW_COPY = path.join(DATA_DIR, "players.1990-2026.raw.json");
const OUTPUT = path.join(DATA_DIR, "players.json");

function readPlayers(file) {
  if (!fs.existsSync(file)) throw new Error(`Missing file: ${file}`);
  const value = JSON.parse(fs.readFileSync(file, "utf-8"));
  if (!Array.isArray(value)) throw new Error(`${file} must contain an array`);
  return value;
}

/** Merge two stint lists, using the fresh scrape as the authority per club. */
function mergeStints(previous = [], fresh = []) {
  const byClub = new Map();

  for (const stint of previous) {
    byClub.set(stint.clubId, { clubId: stint.clubId, from: stint.from ?? null, to: stint.to ?? null });
  }

  for (const stint of fresh) {
    const old = byClub.get(stint.clubId);
    if (!old) {
      byClub.set(stint.clubId, { clubId: stint.clubId, from: stint.from ?? null, to: stint.to ?? null });
      continue;
    }
    const fromCandidates = [old.from, stint.from].filter((v) => typeof v === "number");
    byClub.set(stint.clubId, {
      clubId: stint.clubId,
      from: fromCandidates.length ? Math.min(...fromCandidates) : null,
      // Fresh data is authoritative for the end year (including an open stint).
      to: stint.to ?? null,
    });
  }

  return [...byClub.values()].sort((a, b) => {
    if (a.from == null && b.from == null) return a.clubId.localeCompare(b.clubId);
    if (a.from == null) return 1;
    if (b.from == null) return -1;
    return a.from - b.from;
  });
}

function mergeRecord(previous, fresh) {
  const stints = mergeStints(previous.stints, fresh.stints);
  const aliases = [...new Set([...(previous.aliases || []), ...(fresh.aliases || [])])];
  const clubIds = [...new Set([...(previous.clubIds || []), ...(fresh.clubIds || []), ...stints.map((s) => s.clubId)])];

  return {
    ...fresh,
    id: previous.id,
    aliases,
    clubIds,
    stints,
    position: previous.position ?? fresh.position ?? null,
    nationalTeam: Boolean(previous.nationalTeam || fresh.nationalTeam),
    playedAbroad: Boolean(previous.playedAbroad || fresh.playedAbroad),
    fame: Math.max(previous.fame ?? 0, fresh.fame ?? 0) || undefined,
    nationality: previous.nationality || fresh.nationality,
    birthYear: previous.birthYear || fresh.birthYear,
    source: "transfermarkt",
    lastUpdated: fresh.lastUpdated || previous.lastUpdated,
  };
}

const previous = readPlayers(PREVIOUS);
const fresh = readPlayers(FRESH);

fs.copyFileSync(FRESH, RAW_COPY);

const previousByTm = new Map();
for (const player of previous) {
  if (player.transfermarktId) previousByTm.set(String(player.transfermarktId), player);
}

const byTm = new Map();
let matched = 0;
let added = 0;

for (const player of fresh) {
  const tmId = player.transfermarktId ? String(player.transfermarktId) : null;
  if (!tmId) continue;

  const old = previousByTm.get(tmId);
  if (byTm.has(tmId)) {
    // Duplicate row in the fresh scrape: merge it into the existing entry.
    byTm.set(tmId, mergeRecord(byTm.get(tmId), player));
    continue;
  }

  if (old) {
    byTm.set(tmId, mergeRecord(old, player));
    matched += 1;
  } else {
    byTm.set(tmId, { ...player, position: player.position ?? null });
    added += 1;
  }
}

// Keep any previous player that the fresh scrape did not return.
let kept = 0;
for (const player of previous) {
  const tmId = player.transfermarktId ? String(player.transfermarktId) : null;
  if (!tmId || byTm.has(tmId)) continue;
  byTm.set(tmId, player);
  kept += 1;
}

const players = [...byTm.values()];
const usedIds = new Set();

/** True when this record's id is the id the previous dataset already used. */
function ownsPreviousId(player) {
  const tmId = player.transfermarktId ? String(player.transfermarktId) : null;
  if (!tmId) return false;
  const old = previousByTm.get(tmId);
  return Boolean(old && old.id === player.id);
}

// First pass: reserve ids owned by the previous dataset so they never change.
for (const player of players) {
  if (!player.id || !ownsPreviousId(player)) continue;
  if (usedIds.has(player.id)) {
    throw new Error(`Previous dataset has duplicate id "${player.id}"`);
  }
  usedIds.add(player.id);
}

// Second pass: claim remaining ids, renaming only newly added players whose
// slug collides with an id already taken.
for (const player of players) {
  if (ownsPreviousId(player)) continue;
  if (player.id && !usedIds.has(player.id)) {
    usedIds.add(player.id);
    continue;
  }
  const base = player.id || `player-${player.transfermarktId || "unknown"}`;
  let candidate = `${base}-${player.transfermarktId || "player"}`;
  let suffix = 2;
  while (usedIds.has(candidate)) candidate = `${base}-${player.transfermarktId || "player"}-${suffix++}`;
  usedIds.add(candidate);
  player.id = candidate;
}

players.sort((a, b) => a.name.localeCompare(b.name, "en"));

const duplicateIds = players.length - new Set(players.map((p) => p.id)).size;
const duplicateTm = players.filter((p) => p.transfermarktId).length -
  new Set(players.filter((p) => p.transfermarktId).map((p) => String(p.transfermarktId))).size;

if (duplicateIds > 0 || duplicateTm > 0) {
  throw new Error(`Merge produced duplicates: ids=${duplicateIds}, transfermarktIds=${duplicateTm}`);
}

fs.writeFileSync(OUTPUT, JSON.stringify(players, null, 2) + "\n", "utf-8");

const positionCounts = players.reduce((counts, p) => {
  if (p.position) counts[p.position] = (counts[p.position] || 0) + 1;
  return counts;
}, {});

console.log(`Previous players: ${previous.length}`);
console.log(`Fresh players: ${fresh.length}`);
console.log(`Matched by transfermarktId: ${matched}`);
console.log(`New players added: ${added}`);
console.log(`Previous-only players kept: ${kept}`);
console.log(`Merged players: ${players.length}`);
console.log(`Positions available before re-apply: ${JSON.stringify(positionCounts)}`);
console.log(`Wrote ${OUTPUT}`);
console.log(`Raw fresh copy: ${RAW_COPY}`);
