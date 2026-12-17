// Answers comments on our posts that have no reply yet (frontend/api/_lib/commentsync.js): the apply
// links by DM, a public reply, a row in Comments_Log. Runs in GitHub Actions (instagram-replies.yml),
// not on Vercel, so replies keep going when the Vercel functions are paused.
//   node comments.js            one pass
//   node comments.js --loop 50  a pass every minute for 50 minutes

import "./lib/config.js";
import { syncInstagramComments } from "../frontend/api/_lib/commentsync.js";

const argv = process.argv.slice(2);
const minutes = argv.includes("--loop") ? Number(argv[argv.indexOf("--loop") + 1]) || 50 : 0;
const end = Date.now() + minutes * 60_000;
let failures = 0;

do {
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
