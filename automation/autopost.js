// One carousel a day with nobody opening the admin (autopost.yml), 7 to 10 openings or stories,
// the topic turning day by day: tech jobs, then tech news, then govt jobs (TOPIC_ROTATION). Reels
// are the owner's own clips now, posted by hand. One run:
//   1. stop if DAILY_POST_LIMIT (1) posts already went out today, counting reels posted by hand,
//      or if today already has a post of this kind
//   2. an admin-approved carousel goes first; otherwise today's topic is grouped: no company
//      posted in the last 14 days, none closing within a day. A topic with fewer than 7 free
//      items hands the day to the next one that has them
//   3. preview.js renders it, it is approved, publish.js posts it (which checks the limit again)
//      and shares the links in the WhatsApp community
//   node autopost.js --slot carousel [--topic tech|news|govt]
//   node autopost.js --slot carousel --dry-run    pick and render locally; writes nothing, posts nothing
//   node autopost.js --slot carousel --again      post even though a carousel already went out today (limit still holds)
//   node autopost.js --slot carousel --over-limit post even past DAILY_POST_LIMIT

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
// 7+ slides of content: people swipe longer, and Instagram shows a carousel again (on its next
// slide) to those who didn't swipe, which is where a carousel's extra reach comes from
const CAROUSEL_SIZE = { min: 7, max: 10, fallback: 4 };
const TOPICS = (process.env.TOPIC_ROTATION || "tech,news,govt").split(",").map((t) => t.trim()).filter(Boolean);
const forcedTopic = argv.includes("--topic") ? argv[argv.indexOf("--topic") + 1] : "";
const overLimit = argv.includes("--over-limit");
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
    if (cfg.news) {
      // Stories from the last 3 days, newest first, one per headline
      const fresh = Date.now() - 3 * DAY;
      out[category] = (tabRows[cfg.tab] || [])
        .filter((s) => s.ID && s.Headline && !alreadyPosted(s) && !igRejected(s) && !held.has(s.ID) && (parseSheetDate(s.Date)?.getTime() ?? 0) >= fresh)
        .sort((a, b) => (parseSheetDate(b.Date)?.getTime() ?? 0) - (parseSheetDate(a.Date)?.getTime() ?? 0));
      continue;
    }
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
// Today's topic: day number since 1970 (IST) through TOPIC_ROTATION
const topicFor = (date) => TOPICS[Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY) % TOPICS.length];

// Carousel: 7-10 items of today's topic, big names first (they're what people search for and
// share). Too few: the next topic in the rotation with 7+, then the first one with 4+.
function pickCarousel(free, today) {
  const first = forcedTopic || topicFor(today);
  const order = [first, ...TOPICS.filter((t) => t !== first)];
  const big = (r) => (isBigBrand(companyOf(r)) ? 0 : 1);
  const ranked = (category) => (category === "news" ? free.news || [] : [...(free[category] || [])].sort((a, b) => big(a) - big(b)));
  for (const category of forcedTopic ? [first] : order) {
    const items = ranked(category).slice(0, CAROUSEL_SIZE.max);
    if (items.length >= CAROUSEL_SIZE.min) return { category, items, note: category === first ? "" : `${first} had under ${CAROUSEL_SIZE.min}` };
  }
  // Dec 23: today's topic had under 4 while tech had 6, and nothing went out
  for (const category of forcedTopic ? [first] : order) {
    const items = ranked(category).slice(0, CAROUSEL_SIZE.max);
    if (items.length >= CAROUSEL_SIZE.fallback) return { category, items, note: `only ${items.length} free${category === first ? "" : `, ${first} had fewer`}` };
  }
  return null;
}

function pick(free, today) {
  if (slot === "carousel") return pickCarousel(free, today);
  if (slot === "reel") {
    for (const category of ["tech", "govt", "events"]) {
      const big = (r) => (isBigBrand(companyOf(r)) ? 0 : 1);
      const items = [...free[category]].sort((a, b) => big(a) - big(b)).slice(0, REEL_SIZE.max);
      if (items.length >= REEL_SIZE.min) return { category, items };
    }
    for (const category of ["tech", "events", "govt"]) if (free[category][0]) return { category, items: free[category].slice(0, REEL_SIZE.max) };
    return null;
  }
}

async function main() {
  const { date: today } = nowInZone();
  const ig = await import("./lib/instagram.js");
  const posted = await ig.postsToday();
  // A dry run only says so and goes on to pick and render, so a preview works any time of day
  const stop = (why) => (dryRun ? console.log(`[dry run] ${why} (a real run would stop here)`) : console.log(why) || true);
  if (posted.length >= ig.DAILY_POST_LIMIT && !overLimit && stop(`Done for today: ${posted.length} post(s) already (${posted.map((m) => m.kind).join(", ")}), limit ${ig.DAILY_POST_LIMIT}.`)) return;
  // --again: a second post of this kind today, asked for by hand (the daily limit above still holds)
  if (posted.some((m) => m.kind === slot) && !argv.includes("--again") && stop(`A ${slot} already went out today; the ${slot} slot is done.`)) return;

  const [queue, ...read] = await Promise.all([TABS.queue, ...Object.values(CATEGORIES).map((c) => c.tab)].map((t) => readTab(t)));
  const tabRows = Object.fromEntries(Object.values(CATEGORIES).map((c, i) => [c.tab, read[i].rows]));

  // Approved in the admin (preview checked) goes before anything grouped here
  let row = queue.rows.find((r) => r.Status === "Approved" && r.Publish_Confirmed === "Y" && r.Preview_Link && String(r.Format).toLowerCase() === slot);
  let reason = row && "approved in the admin";
  if (!row) {
    const picked = pick(freeOpenings(queue.rows, tabRows, today), today);
    if (!picked) return console.log(`Nothing to post in the ${slot} slot: not enough free trusted openings or fresh stories. Is the daily research task running?`);
    row = { ID: nextGroupId(queue.rows, today), Date: today, Format: FORMAT, Status: "Draft", ...carouselFields(picked.category, picked.items) };
    reason = `grouped from ${picked.items.length} ${picked.category} item(s)${picked.note ? ` (${picked.note})` : ""}: ${picked.items.map((i) => companyOf(i) || i.ID).join(", ")}`;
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
  node("publish.js", "--id", row.ID, "--now", ...(overLimit ? ["--over-limit"] : []));
}

main().catch(async (err) => {
  console.error(`autopost ${slot} failed: ${err.message}`);
  await logRun(`autopost ${slot} FAILED: ${err.message.slice(0, 300)}`).catch(() => {});
  process.exit(1);
});
