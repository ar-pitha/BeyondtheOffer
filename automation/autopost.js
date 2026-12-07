// Two posts a day with nobody opening the admin: a carousel in the morning and a reel in the
// evening (autopost.yml), built from the openings the website shows (trusted, open, not yet on
// Instagram). One run = one slot:
//   1. stop if DAILY_POST_LIMIT (2) posts already went out today, counting reels posted by hand,
//      or if today already has a post of this kind
//   2. an admin-approved post of this kind goes first; otherwise a new one is grouped: no company
//      posted in the last 14 days, none closing within a day
//   3. preview.js renders it, it is approved, publish.js posts it (which checks the limit again)
//   node autopost.js --slot carousel|reel
//   node autopost.js --slot reel --dry-run   pick and render locally; writes nothing, posts nothing
//   node autopost.js --slot reel --again     post even though a reel already went out today (limit still holds)

import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, TABS, isDryRun } from "./lib/config.js";
import { readTab, appendRow, updateRow, ensureColumns, nowInZone, logRun } from "./lib/sheets.js";
import { CATEGORIES, carouselFields, nextGroupId, takenBy } from "../frontend/api/_lib/carousel.js";
import { TRUSTED, isOpen, alreadyPosted, igRejected, parseSheetDate, recentlyPosted, repostKey } from "../frontend/api/_lib/queue.js";
import { isBigBrand, companyOf } from "../frontend/api/_lib/brands.js";

const argv = process.argv.slice(2);
const slot = argv.includes("--slot") ? argv[argv.indexOf("--slot") + 1] : "";
if (!["carousel", "reel"].includes(slot)) throw new Error("Usage: node autopost.js --slot carousel|reel [--dry-run]");
const dryRun = isDryRun();
const FORMAT = slot === "reel" ? "Reel" : "Carousel";
const CAROUSEL_SIZE = { min: 3, max: 6 };
const REEL_SIZE = { min: 3, max: 5 };
const DAY = 86_400_000;

const node = (...args) => {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit", env: process.env });
  if (r.status !== 0) throw new Error(`node ${args.join(" ")} exited with ${r.status}`);
};

// Openings a new post may carry, per category, most urgent first. Pay and a named batch count
// for more than urgency: they're what the posts that travelled had on the cover.
function freeOpenings(queue, tabRows, today) {
  const itemsById = new Map(Object.values(tabRows).flat().filter((r) => r.ID).map((r) => [r.ID, r]));
  const recent = recentlyPosted(queue, itemsById, today);
  // Only approved posts hold their openings: the old drafts on the board are free to take from
  const held = new Set([...takenBy(queue.filter((r) => r.Status === "Approved" || r.Status === "Published"), itemsById).keys()]);
  const soonest = Date.now() + DAY;
  const out = {};
  for (const [category, cfg] of Object.entries(CATEGORIES)) {
    if (cfg.news) continue;
    const closes = (r) => parseSheetDate(r[cfg.date])?.getTime() ?? Infinity;
    const score = (r) => (/(₹|rs\.?\s*)\s*\d|lpa|lakh/i.test(r.Salary_Stipend || "") ? 2 : 0) + (/\b20[2-3]\d\b/.test(r.Eligibility_Batch || "") ? 1 : 0);
    const seen = new Set();
    out[category] = (tabRows[cfg.tab] || [])
      .filter((r) => r.ID && TRUSTED.includes(r.Verified) && isOpen(r) && closes(r) > soonest && !alreadyPosted(r) && !igRejected(r) && !held.has(r.ID))
      .filter((r) => !recent.has(repostKey(r)))
      .sort((a, b) => score(b) - score(a) || closes(a) - closes(b) || String(b.Date_Added || "").localeCompare(String(a.Date_Added || "")))
      // One opening per company in a post
      .filter((r) => !seen.has(repostKey(r)) && seen.add(repostKey(r)));
  }
  return out;
}

// Reel: 3-5 openings of one kind for the "batch line" metro reel (lib/metroReel.js), names
// students search for first (tech, then govt, then hackathons)
// Carousel: 3-6 openings of one kind, tech first, smaller companies (big names are kept for reels)
function pick(free) {
  if (slot === "reel") {
    for (const category of ["tech", "govt", "events"]) {
      const big = (r) => (isBigBrand(companyOf(r)) ? 0 : 1);
      const items = [...free[category]].sort((a, b) => big(a) - big(b)).slice(0, REEL_SIZE.max);
      if (items.length >= REEL_SIZE.min) return { category, items };
    }
    for (const category of ["tech", "events", "govt"]) if (free[category][0]) return { category, items: free[category].slice(0, REEL_SIZE.max) };
    return null;
  }
  for (const category of ["tech", "govt", "events"]) {
    const small = free[category].filter((r) => !isBigBrand(companyOf(r)));
    const items = (small.length >= CAROUSEL_SIZE.min ? small : free[category]).slice(0, CAROUSEL_SIZE.max);
    if (items.length >= CAROUSEL_SIZE.min) return { category, items };
  }
  return null;
}

async function main() {
  const { date: today } = nowInZone();
  const ig = await import("./lib/instagram.js");
  const posted = await ig.postsToday();
  // A dry run only says so and goes on to pick and render, so a preview works any time of day
  const stop = (why) => (dryRun ? console.log(`[dry run] ${why} (a real run would stop here)`) : console.log(why) || true);
  if (posted.length >= ig.DAILY_POST_LIMIT && stop(`Done for today: ${posted.length} post(s) already (${posted.map((m) => m.kind).join(", ")}), limit ${ig.DAILY_POST_LIMIT}.`)) return;
  // --again: a second post of this kind today, asked for by hand (the daily limit above still holds)
  if (posted.some((m) => m.kind === slot) && !argv.includes("--again") && stop(`A ${slot} already went out today; the ${slot} slot is done.`)) return;

  const [queue, ...read] = await Promise.all([TABS.queue, ...Object.values(CATEGORIES).map((c) => c.tab)].map((t) => readTab(t)));
  const tabRows = Object.fromEntries(Object.values(CATEGORIES).map((c, i) => [c.tab, read[i].rows]));

  // Approved in the admin (preview checked) goes before anything grouped here
  let row = queue.rows.find((r) => r.Status === "Approved" && r.Publish_Confirmed === "Y" && r.Preview_Link && String(r.Format).toLowerCase() === slot);
  let reason = row && "approved in the admin";
  if (!row) {
    const picked = pick(freeOpenings(queue.rows, tabRows, today));
    if (!picked) return console.log(`Nothing to post in the ${slot} slot: not enough free trusted openings. Is the daily research task running?`);
    row = { ID: nextGroupId(queue.rows, today), Date: today, Format: FORMAT, Status: "Draft", ...carouselFields(picked.category, picked.items) };
    reason = `grouped from ${picked.items.length} ${picked.category} opening(s): ${picked.items.map((i) => companyOf(i) || i.ID).join(", ")}`;
  }
  console.log(`${dryRun ? "[dry run] " : ""}${slot} slot → ${row.ID} "${row.Title}" (${reason})`);

  if (dryRun) {
    const outDir = path.join(ROOT, "renders", "autopost", row.ID);
    const { categoryForRow } = await import("./lib/category.js");
    const { closeBrowser } = await import("./lib/render.js");
    if (slot === "reel") {
      const { buildJobReel } = await import("./lib/metroReel.js");
      const reel = await buildJobReel(row, outDir, { category: categoryForRow(row) });
      console.log(`[dry run] reel ${reel.seconds.toFixed(1)}s → ${reel.file}`);
    } else {
      const { renderPost } = await import("./lib/post.js");
      console.log(`[dry run] ${(await renderPost(row, outDir, { category: categoryForRow(row) })).length} slide(s) → ${outDir}`);
    }
    await closeBrowser();
    console.log(`[dry run] cover: ${String(row.Slides_or_Script).split("\n")[0]}\n[dry run] caption:\n${row.Caption}`);
    return;
  }

  if (row.Status === "Draft") {
    const headers = await ensureColumns(TABS.queue, ["Preview_Link", "Publish_Confirmed"]);
    await appendRow(TABS.queue, headers, row);
    node("preview.js", "--id", row.ID);
    const { rows, headers: h } = await readTab(TABS.queue);
    const fresh = rows.find((r) => r.ID === row.ID);
    if (!fresh?.Preview_Link) throw new Error(`${row.ID}: the preview didn't build, so nothing was posted`);
    await updateRow(TABS.queue, h, fresh._row, { Status: "Approved", Publish_Confirmed: "Y" });
    await logRun(`autopost ${slot} ${row.ID}: ${reason}`).catch(() => {});
  }
  node("publish.js", "--id", row.ID, "--now");
}

main().catch(async (err) => {
  console.error(`autopost ${slot} failed: ${err.message}`);
  await logRun(`autopost ${slot} FAILED: ${err.message.slice(0, 300)}`).catch(() => {});
  process.exit(1);
});
