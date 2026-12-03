import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const PLAYERS_PATH = path.join(ROOT, "data", "players.json");
const DETAILS_DIR = path.join(ROOT, ".cache", "details");
const CSV_PATH = path.join(ROOT, "data", "positions.csv");

/** Transfermarkt position labels -> template position groups. */
const POSITION_GROUPS = {
  "Goalkeeper": "GK",

  "Centre-Back": "DF",
  "Left-Back": "DF",
  "Right-Back": "DF",
  "Defender": "DF",
  "Sweeper": "DF",

  "Defensive Midfield": "MF",
  "Central Midfield": "MF",
  "Attacking Midfield": "MF",
  "Midfielder": "MF",
  "Left Midfield": "MF",
  "Right Midfield": "MF",

  "Centre-Forward": "FW",
  "Striker": "FW",
  "Second Striker": "FW",
  "Left Winger": "FW",
  "Right Winger": "FW",
};

function loadDetails() {
  const details = new Map();
  if (!fs.existsSync(DETAILS_DIR)) return details;
  for (const file of fs.readdirSync(DETAILS_DIR)) {
    if (!file.endsWith(".json")) continue;
    try {
      const detail = JSON.parse(fs.readFileSync(path.join(DETAILS_DIR, file), "utf-8"));
      if (detail?.id) details.set(String(detail.id), detail);
    } catch {
      // Ignore unreadable cache entries; they will be reported as missing.
    }
  }
  return details;
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const players = JSON.parse(fs.readFileSync(PLAYERS_PATH, "utf-8"));
const details = loadDetails();

const counts = { GK: 0, DF: 0, MF: 0, FW: 0 };
const rawCounts = new Map();
const missing = [];
const unknown = [];
const rows = [];

for (const player of players) {
  const tmId = player.transfermarktId ? String(player.transfermarktId) : null;
  const detail = tmId ? details.get(tmId) : null;
  const raw = detail?.position ?? null;

  if (!raw) {
    missing.push({ id: player.id, name: player.name, transfermarktId: tmId });
    continue;
  }

  const group = POSITION_GROUPS[raw];
  if (!group) {
    unknown.push({ id: player.id, name: player.name, raw });
    continue;
  }

  player.position = group;
  counts[group]++;
  rawCounts.set(raw, (rawCounts.get(raw) ?? 0) + 1);

  rows.push({
    playerId: player.id,
    position: group,
    source: "transfermarkt",
    notes: `Transfermarkt position: ${raw}`,
  });
}

fs.writeFileSync(PLAYERS_PATH, JSON.stringify(players, null, 2) + "\n", "utf-8");

const csvLines = ["playerId,position,source,notes"];
for (const row of rows) {
  csvLines.push(
    [row.playerId, row.position, row.source, row.notes].map(csvEscape).join(",")
  );
}
fs.writeFileSync(CSV_PATH, csvLines.join("\n") + "\n", "utf-8");

console.log(`Players: ${players.length}`);
console.log(`Positions assigned: ${rows.length}`);
console.log(`  GK ${counts.GK}  DF ${counts.DF}  MF ${counts.MF}  FW ${counts.FW}`);
console.log(`Missing position data: ${missing.length}`);
console.log(`Unmapped Transfermarkt labels: ${unknown.length}`);

if (missing.length > 0) {
  console.log("\nMissing (first 20):");
  for (const item of missing.slice(0, 20)) {
    console.log(`  ${item.id} | ${item.name} | tm=${item.transfermarktId}`);
  }
}

if (unknown.length > 0) {
  console.log("\nUnmapped (first 20):");
  for (const item of unknown.slice(0, 20)) {
    console.log(`  ${item.id} | ${item.name} | ${item.raw}`);
  }
}

console.log(`\nWrote ${PLAYERS_PATH}`);
console.log(`Wrote ${CSV_PATH}`);
