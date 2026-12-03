import fs from "fs";
import path from "path";

const HONOURS = path.join(process.cwd(), "data", "club-honours.json");
const DEFAULT_CLUBS = [
  "est", "ca", "ess", "css", "usm", "st", "cab", "usbg", "esm", "asg",
  "asm", "ass", "cshl", "eshs", "esz", "jso", "ob", "pss", "jsk", "ust",
  "ask", "eosb", "stg", "csc", "esbk", "asd", "js", "asoe", "csk", "esr",
  "usb", "uss",
];

function loadAllowedClubs() {
  const clubsPath = process.env.CLUBS_FILE || path.join(process.cwd(), "data", "clubs.json");
  if (fs.existsSync(clubsPath)) {
    return new Set(JSON.parse(fs.readFileSync(clubsPath, "utf-8")).map((club) => club.id));
  }
  return new Set(DEFAULT_CLUBS);
}

const allowedCompetitions = new Set(["tunisian-league", "tunisian-cup", "caf-champions-league"]);
const clubIds = loadAllowedClubs();
const rows = JSON.parse(fs.readFileSync(HONOURS, "utf-8"));

const errors = [];
const keys = new Set();

for (const [index, row] of rows.entries()) {
  const label = `row ${index} (${row.competition} ${row.season} ${row.clubId})`;
  if (!allowedCompetitions.has(row.competition)) errors.push(`${label}: unknown competition`);
  if (!/^\d{4}-\d{2}$/.test(String(row.season))) errors.push(`${label}: malformed season`);
  if (!clubIds.has(row.clubId)) errors.push(`${label}: unknown clubId`);
  if (!row.source) errors.push(`${label}: missing source`);
  const key = `${row.competition}|${row.season}|${row.clubId}`;
  if (keys.has(key)) errors.push(`${label}: duplicate row`);
  keys.add(key);
}

const order = ["tunisian-league", "tunisian-cup", "caf-champions-league"];
for (const competition of order) {
  const seasons = rows.filter((row) => row.competition === competition)
    .map((row) => row.season).sort();
  console.log(`${competition}: ${seasons.length} rows, ${seasons[0]} .. ${seasons[seasons.length - 1]}`);
}

console.log("\n1990-91 .. 2006-07:");
for (const competition of order) {
  const list = rows.filter((row) => row.competition === competition &&
    row.season >= "1990-91" && row.season <= "2006-07")
    .sort((a, b) => a.season.localeCompare(b.season));
  console.log(`  ${competition}:`);
  console.log("    " + list.map((row) => `${row.season}=${row.clubId}`).join(", "));
}

if (errors.length) {
  console.error(`\n${errors.length} error(s):`);
  for (const error of errors) console.error(" -", error);
  process.exit(1);
}
console.log(`\nValidation passed: ${rows.length} rows.`);
