// Answers comments on our posts that have no reply yet (frontend/api/_lib/commentsync.js): the apply
// links by DM, a public reply, a row in Comments_Log. Runs in GitHub Actions (instagram-replies.yml),
// not on Vercel, so replies keep going when the Vercel functions are paused.
//   node comments.js            one pass
//   node comments.js --loop 50  a pass every minute for 50 minutes

import { spawnSync } from "node:child_process";
import "./lib/config.js";
import { syncInstagramComments } from "../frontend/api/_lib/commentsync.js";

const argv = process.argv.slice(2);
const minutes = argv.includes("--loop") ? Number(argv[argv.indexOf("--loop") + 1]) || 50 : 0;
const end = Date.now() + minutes * 60_000;
let failures = 0;

// GitHub's cron started the 19:00 IST autopost 6.5 h late on Dec 22 and not at all on Dec 23, so
// this loop (which runs all day) starts it too, once a day from 19:00 to 23:00 IST. autopost.js
// skips a day that already has its post, and its runs queue one at a time (group: publish).
let autopostDay = "";
function startAutopost() {
  if (!process.env.GITHUB_ACTIONS) return;
  const ist = new Date(Date.now() + 5.5 * 3_600_000).toISOString();
  const [day, hour] = [ist.slice(0, 10), Number(ist.slice(11, 13))];
  if (autopostDay === day || hour < 19 || hour >= 23) return;
  autopostDay = day;
  // Same as the scheduled run: the repository variable DRY_RUN decides
  const dry = String(process.env.AUTOPOST_DRY_RUN || "true").toLowerCase() === "true";
  const r = spawnSync("gh", ["workflow", "run", "autopost.yml", "--ref", "main", "-f", `dry_run=${dry}`], { encoding: "utf8" });
  console.log(r.status === 0 ? "Started the daily autopost" : `Couldn't start autopost: ${(r.stderr || r.error?.message || "").trim()}`);
}

do {
  startAutopost();
  try {
    const r = await syncInstagramComments();
    const stamp = new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" });
    console.log(`${stamp} ${r.posts} posts checked, ${r.imported} new comment(s), ${r.replied} replied${r.follow?.errors?.length ? `, follow sweep: ${r.follow.errors[0]}` : ""}`);
    failures = 0;
  } catch (err) {
    failures += 1;
    console.error(`comment sync failed (${failures} in a row): ${err.message.slice(0, 400)}`);
    if (failures >= 10 || !minutes) process.exit(1);
  }
  if (minutes && Date.now() < end) await new Promise((r) => setTimeout(r, 60_000));
} while (minutes && Date.now() < end);
