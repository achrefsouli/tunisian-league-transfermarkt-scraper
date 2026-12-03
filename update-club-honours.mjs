import fs from "fs";
import path from "path";

/**
 * Adds the 1990-91 .. 2006-07 Tunisian league/cup champions and the two
 * Tunisian CAF Champions League (African Cup of Champions Clubs) titles from
 * that period to data/club-honours.json, keeping the existing rows.
 *
 * Sources: Wikipedia "List of Tunisian football champions" and "Tunisian Cup".
 */

const FILE = path.join(process.cwd(), "data", "club-honours.json");
const SOURCE = "manual";

const league = {
  "1990-91": "est",
  "1991-92": "ca",
  "1992-93": "est",
  "1993-94": "est",
  "1994-95": "css",
  "1995-96": "ca",
  "1996-97": "ess",
  "1997-98": "est",
  "1998-99": "est",
  "1999-00": "est",
  "2000-01": "est",
  "2001-02": "est",
  "2002-03": "est",
  "2003-04": "est",
  "2004-05": "css",
  "2005-06": "est",
  "2006-07": "ess",
};

const cup = {
  "1990-91": "est",
  "1991-92": "ca",
  "1992-93": "ob",
  "1993-94": "asm",
  "1994-95": "css",
  "1995-96": "ess",
  "1996-97": "est",
  "1997-98": "ca",
  "1998-99": "est",
  "1999-00": "ca",
  "2000-01": "cshl",
  // 2001-02 cup was abandoned, so there is no winner.
  "2002-03": "st",
  "2003-04": "css",
  "2004-05": "esz",
  "2005-06": "est",
  "2006-07": "est",
};

// CAF Champions League era labels follow the domestic season of the final:
// Club Africain won the 1991 African Cup of Champions Clubs, Espérance the 1994 edition.
const caf = {
  "1990-91": "ca",
  "1993-94": "est",
};

const existing = JSON.parse(fs.readFileSync(FILE, "utf-8"));
const byKey = new Map(existing.map((row) => [`${row.competition}|${row.season}|${row.clubId}`, row]));

let added = 0;
function add(competition, season, clubId) {
  const key = `${competition}|${season}|${clubId}`;
  if (byKey.has(key)) return;
  byKey.set(key, { competition, season, clubId, source: SOURCE });
  added += 1;
}

for (const [season, clubId] of Object.entries(league)) add("tunisian-league", season, clubId);
for (const [season, clubId] of Object.entries(cup)) add("tunisian-cup", season, clubId);
for (const [season, clubId] of Object.entries(caf)) add("caf-champions-league", season, clubId);

const competitionOrder = ["tunisian-league", "tunisian-cup", "caf-champions-league"];
const rows = [...byKey.values()].sort((a, b) => {
  const comp = competitionOrder.indexOf(a.competition) - competitionOrder.indexOf(b.competition);
  if (comp !== 0) return comp;
  const season = a.season.localeCompare(b.season);
  if (season !== 0) return season;
  return a.clubId.localeCompare(b.clubId);
});

fs.writeFileSync(FILE, JSON.stringify(rows, null, 2) + "\n", "utf-8");

const summary = rows.reduce((acc, row) => {
  acc[row.competition] = (acc[row.competition] || 0) + 1;
  return acc;
}, {});

console.log(`Existing rows: ${existing.length}`);
console.log(`New rows added: ${added}`);
console.log(`Total rows: ${rows.length}`);
console.log("By competition:", summary);
console.log(`Wrote ${FILE}`);
