#!/usr/bin/env node
/** Sanity checks for data/players.json before importing it into the game. */
import fs from "node:fs";

const PLAYERS_FILE = "data/players.json";
const CLUBS = new Set([
  "est", "ca", "ess", "css", "usm", "st", "cab", "usbg", "esm", "asg",
  "asm", "ass", "cshl", "eshs", "esz", "jso", "ob", "pss", "jsk", "ust",
  "ask", "eosb", "stg", "csc", "esbk", "asd", "js",
]);

const players = JSON.parse(fs.readFileSync(PLAYERS_FILE, "utf8"));
if (!Array.isArray(players)) throw new Error("players.json must be an array");

const errors = [];
const ids = new Set();
const tmIds = new Set();
const clubTally = new Map();

for (const p of players) {
  const label = p.id || p.name || "<unnamed>";
  if (!p.id || !p.name || !Array.isArray(p.aliases) || !p.nationality ||
      typeof p.birthYear !== "number" || !Array.isArray(p.clubIds) ||
      typeof p.nationalTeam !== "boolean") {
    errors.push(`${label}: missing required fields`);
  }
  if (ids.has(p.id)) errors.push(`${label}: duplicate id`);
  ids.add(p.id);
  if (p.transfermarktId) {
    if (tmIds.has(p.transfermarktId)) errors.push(`${label}: duplicate transfermarktId`);
    tmIds.add(p.transfermarktId);
  }
  if (p.birthYear < 1940 || p.birthYear > 2013) errors.push(`${label}: implausible birthYear ${p.birthYear}`);
  if (!p.clubIds.length) errors.push(`${label}: no clubs`);
  if (new Set(p.clubIds).size !== p.clubIds.length) errors.push(`${label}: duplicate clubIds`);
  for (const clubId of p.clubIds) {
    if (!CLUBS.has(clubId)) errors.push(`${label}: unknown club ${clubId}`);
    clubTally.set(clubId, (clubTally.get(clubId) || 0) + 1);
  }
  if (!p.stints?.length) errors.push(`${label}: no stints`);
  for (const stint of p.stints || []) {
    if (!p.clubIds.includes(stint.clubId)) errors.push(`${label}: stint club ${stint.clubId} not in clubIds`);
    if (stint.from != null && stint.to != null && stint.from > stint.to) {
      errors.push(`${label}: stint ${stint.clubId} from > to`);
    }
  }
  if (p.source !== "transfermarkt") errors.push(`${label}: unexpected source ${p.source}`);
  if (p.position != null && !["GK", "DF", "MF", "FW"].includes(p.position)) {
    errors.push(`${label}: invalid position ${p.position}`);
  }
}

const nationalTeam = players.filter((p) => p.nationalTeam).length;
const abroad = players.filter((p) => p.playedAbroad).length;
const multiClub = players.filter((p) => p.clubIds.length > 1).length;
const arabic = players.filter((p) => p.aliases.some((a) => /[\u0600-\u06FF]/.test(a))).length;
const withPosition = players.filter((p) => p.position).length;
const positionTally = players.reduce((tally, p) => {
  if (p.position) tally[p.position] = (tally[p.position] || 0) + 1;
  return tally;
}, {});

console.log(`Players: ${players.length}`);
console.log(`Clubs represented: ${clubTally.size}`);
console.log(`Multi-club players: ${multiClub}`);
console.log(`National-team players: ${nationalTeam}`);
console.log(`Played abroad: ${abroad}`);
console.log(`With Arabic alias: ${arabic}`);
console.log(`With position: ${withPosition}/${players.length}`, positionTally);
console.log(`Born >= 2000: ${players.filter((p) => p.birthYear >= 2000).length}`);
console.log(`Born < 1990: ${players.filter((p) => p.birthYear < 1990).length}`);

const birthDecades = new Map();
for (const p of players) {
  const decade = Math.floor(p.birthYear / 10) * 10;
  birthDecades.set(decade, (birthDecades.get(decade) || 0) + 1);
}
console.log("By birth decade:", [...birthDecades.entries()].sort((a, b) => a[0] - b[0])
  .map(([decade, n]) => `${decade}s=${n}`).join(", "));

const firstStints = new Map();
let earliest = null;
let latest = null;
for (const p of players) {
  const froms = (p.stints || []).map((s) => s.from).filter((v) => typeof v === "number");
  const tos = (p.stints || []).map((s) => s.to).filter((v) => typeof v === "number");
  if (froms.length) {
    const first = Math.min(...froms);
    const decade = Math.floor(first / 10) * 10;
    firstStints.set(decade, (firstStints.get(decade) || 0) + 1);
    if (earliest == null || first < earliest) earliest = first;
  }
  for (const to of tos) if (latest == null || to > latest) latest = to;
}
console.log("First stint by decade:", [...firstStints.entries()].sort((a, b) => a[0] - b[0])
  .map(([decade, n]) => `${decade}s=${n}`).join(", "));
console.log(`Stint year span: ${earliest ?? "?"}-${latest ?? "?"}`);

const positionByDecade = new Map();
for (const p of players) {
  if (!p.position) continue;
  const decade = Math.floor(p.birthYear / 10) * 10;
  if (!positionByDecade.has(decade)) positionByDecade.set(decade, { GK: 0, DF: 0, MF: 0, FW: 0 });
  positionByDecade.get(decade)[p.position] += 1;
}
for (const [decade, counts] of [...positionByDecade.entries()].sort((a, b) => a[0] - b[0])) {
  console.log(`  ${decade}s positions: GK ${counts.GK}, DF ${counts.DF}, MF ${counts.MF}, FW ${counts.FW}`);
}
console.log("Top clubs:", [...clubTally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
  .map(([club, n]) => `${club}=${n}`).join(", "));

if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  for (const error of errors.slice(0, 40)) console.error(" -", error);
  process.exit(1);
}
console.log("\nValidation passed.");
