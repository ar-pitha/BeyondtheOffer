// Approved Content_Queue rows → Instagram as a white carousel with company logos (lib/post.js).
// Job posts (tech, govt, events) whose Format is Reel (picked in /admin/feed) go out as a faceless
// "batch line" metro Reel instead (lib/metroReel.js): the exact video approved in the preview. Preview one
// locally with jobreel.js. News and AI always go out as carousels.
//   Runs only when "Publish to Instagram" is pressed in the admin (publish.yml has no timer).
//   node publish.js              publish one due row (only inside POST_SLOTS_IST unless scheduled)
//   node publish.js --dry-run    render + upload, no publish; ignores time slots
//   node publish.js --sample     use fixtures/content-queue.sample.json instead of the sheet
//   node publish.js --now        ignore posting slots
//   node publish.js --id CQ-12   pick a specific row
//   node publish.js --check      only report whether anything is due (used by the workflow)
//   node publish.js --over-limit  post even when DAILY_POST_LIMIT (2) posts already went out today
//   node publish.js --youtube --id CQ-12   upload an older reel's approved video to YouTube; never touches Instagram
//
// One row per run. Failures keep Status=Approved and are written to Run_Log;
// after 3 failed runs a row is skipped until someone fixes it.

import fs from "node:fs";
import path from "node:path";
import { ROOT, TABS, WEBSITE_URL, hasFlag, isDryRun } from "./lib/config.js";
import { readTab, updateRow, ensureColumns, nowInZone, logRun } from "./lib/sheets.js";
import { closeBrowser } from "./lib/render.js";
import { hasCloudinary, uploadSlides, uploadVideo, uploadImage } from "./lib/cloudinary.js";
import { renderPost, renderStoryFrame, EMOJI } from "./lib/post.js";
import { categoryForRow } from "./lib/category.js";
import { buildJobReel, REEL_CATEGORIES, COVER_AT } from "./lib/metroReel.js";
import { whatsappOn } from "./lib/whatsapp.js";

const dryRun = isDryRun();
const sample = hasFlag("sample");
const checkOnly = hasFlag("check");
const argv = process.argv.slice(2);
// --dry-run (CLI) and --now publish outside the posting slots; DRY_RUN=true alone keeps the slots,
// so scheduled dry runs behave like real ones.
const ignoreSlots = hasFlag("dry-run") || hasFlag("now");
const forcedId = argv.includes("--id") ? argv[argv.indexOf("--id") + 1] : null;

const FORMATS = ["carousel", "story", "reel"];
// The day's posts are used up: the row stays Approved for tomorrow and isn't counted as a failure
class DailyLimit extends Error {}
const MAX_FAILURES = 3;
const SLOT_WINDOW_MIN = 20;
const ROTATION = (process.env.CONTENT_ROTATION_IST || "tech,news,govt,events,ai")
  .split(",")
  .map((value) => value.trim().toLowerCase())
  .filter(Boolean);

// Instagram allows 5 hashtags per post (Dec 2025). They label the topic; reach comes from
// the words in the caption, which Instagram search reads.
const MAX_HASHTAGS = 5;
const CATEGORY_HASHTAGS = {
  tech: "#jobsforfreshers #offcampusdrive #freshersjobs #internship #placements",
  news: "#technews #engineeringstudents #techupdates #developers #coding",
  govt: "#governmentjobs #sarkarinaukri #govtjobs #sscexam #freshers",
  events: "#hackathon #codingcontest #engineeringstudents #hackathonindia #students",
  ai: "#ainews #artificialintelligence #engineeringstudents #techupdates #learnai",
};
// The phrases students type into Instagram search, added when the caption has none of them
const CATEGORY_SEARCH = {
  tech: ["jobs for freshers", "Jobs for freshers and off campus drives in India, with verified apply links."],
  news: ["tech news", "Tech news for engineering students in India, in under a minute."],
  govt: ["government jobs", "Government jobs for graduates in India, with verified notification links."],
  events: ["hackathon", "Hackathons and coding contests for college students in India, with the registration deadlines."],
  ai: ["ai news", "AI news for engineering students in India, in under a minute."],
};

const SHARE_ASK = {
  tech: "Send this to your batchmates who are applying.",
  govt: "Send this to a friend preparing for govt exams.",
  events: "Send this to your hackathon team.",
};

const GENERIC_OPENER = /^[^\n]*\b(in (60|sixty) seconds|in (a|one|1) minute|this week in)\b[^\n]*$/i;

function rotationForDate(date) {
  const day = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86400000;
  return ROTATION[Math.abs(Math.floor(day)) % ROTATION.length];
}

const tagsIn = (text) => String(text || "").match(/#[\p{L}\p{N}_]+/gu) || [];

// The row's own (specific) tags first, then category defaults; the brand tag is dropped
// because nobody searches for it.
function withCategoryHashtags(row, category) {
  const seen = new Set();
  return [...tagsIn(row.Hashtags), ...tagsIn(CATEGORY_HASHTAGS[category])]
    .filter((tag) => {
      const key = tag.toLowerCase();
      if (key === "#beyondtheoffer" || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_HASHTAGS)
    .join(" ");
}

export function buildCaption(row, category) {
  // Hashtags typed into the caption body would count towards the limit too ("#1" stays)
  const body = String(row.Caption || "")
    .replace(EMOJI, "")
    .replace(/(^|\s)#\p{L}[\p{L}\p{N}_]*/gu, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t]+|[ \t]+$/gm, "")
    .trim();
  const paragraphs = body.split(/\n\s*\n/).filter(Boolean);
  // The first line is all that shows under a post. A series title ("Tech in 60 seconds") says
  // nothing there, so the caption opens on the first real item instead.
  if (paragraphs.length > 1 && GENERIC_OPENER.test(paragraphs[0])) paragraphs.shift();
  const [phrase, line] = CATEGORY_SEARCH[category] || CATEGORY_SEARCH.tech;
  // The search line goes before the closing ask, so the caption still ends on it
  if (!body.toLowerCase().includes(phrase)) paragraphs.splice(Math.max(1, paragraphs.length - 1), 0, line);
  // Shares carry a post past the followers (the Nov 11 post: 15 shares, 887 reached). Job posts ask for one.
  // Caption links aren't clickable: the community invite sits in the bio (lib/whatsapp.js posts the links there)
  if (SHARE_ASK[category] && whatsappOn() && !/whatsapp/i.test(body)) paragraphs.push("Every apply link is in our WhatsApp community too, link in bio.");
  if (SHARE_ASK[category] && !/\b(share|send this)\b/i.test(body)) paragraphs.push(SHARE_ASK[category]);
  return [...paragraphs, withCategoryHashtags(row, category)].filter(Boolean).join("\n\n");
}

// "@a, b" → ["a", "b"]; Instagram takes up to 3 collaborators on feed posts and reels
const collaboratorsFor = (row) =>
  String(row.Collaborators || "")
    .split(/[,\s]+/)
    .map((u) => u.replace(/^@/, "").trim())
    .filter(Boolean)
    .slice(0, 3);

const slotMinutes = (process.env.POST_SLOTS_IST || "19:00")
  .split(",")
  .map((s) => s.trim().match(/^(\d{1,2}):(\d{2})$/))
  .filter(Boolean)
  .map((m) => Number(m[1]) * 60 + Number(m[2]));

// "2026-11-02 09:00", "02/11/2026 9:00" or "09:00" (today) → "YYYY-MM-DD HH:MM" in IST
function scheduleKey(value, today) {
  const s = String(value || "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4].padStart(2, "0")}:${m[5]}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s+(\d{1,2}):(\d{2})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")} ${m[4].padStart(2, "0")}:${m[5]}`;
  m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m) return `${today} ${m[1].padStart(2, "0")}:${m[2]}`;
  return null;
}

const isVideoPreview = (r) => /\.mp4(\?|\s|$)/i.test(r.Preview_Link || "");
const isReelRow = (r) => String(r.Format || "").toLowerCase() === "reel" && REEL_CATEGORIES.includes(categoryForRow(r));
// preview.js uploads a job reel's preview as .../jobreel.mp4; older voiced reels used other names
// The approved reel: the b-roll job reel (jobreel.mp4) or the official-page reel (officialreel.mp4,
// lib/officialReel.js), with its designed cover (cover.jpg) when there is one
const reelPreview = (r) => String(r.Preview_Link || "").split(/\s+/).find((u) => /\/(jobreel|officialreel)\.mp4(\?|$)/i.test(u)) || "";
const coverPreview = (r) => String(r.Preview_Link || "").split(/\s+/).find((u) => /\/cover\.jpg(\?|$)/i.test(u)) || "";

function failureCounts(runLogRows) {
  const counts = {};
  for (const r of runLogRows) {
    const m = (r.Notes || "").match(/^publish FAILED (\S+?):/);
    if (m) counts[m[1]] = (counts[m[1]] || 0) + 1;
  }
  return counts;
}

function pickRow(rows, failures) {
  const now = nowInZone();
  const nowKey = `${now.date} ${now.time}`;
  const rotation = rotationForDate(now.date);
  const inSlot = slotMinutes.some((slot) => Math.abs(now.minutes - slot) <= SLOT_WINDOW_MIN);

  const approved = rows.filter(
    (r) =>
      r.Status === "Approved" &&
      // Fixture rows have no admin preview step
      (sample || (r.Publish_Confirmed === "Y" && r.Preview_Link)) &&
      // A video preview was approved for the old reel renderer; Regenerate gives it carousel slides
      (isReelRow(r) ? sample || reelPreview(r) : !isVideoPreview(r)) &&
      FORMATS.includes((r.Format || "").toLowerCase()) &&
      r.Slides_or_Script
  );
  if (forcedId) return { row: approved.find((r) => r.ID === forcedId), reason: `--id ${forcedId}` };

  const usable = approved.filter((r) => (failures[r.ID] || 0) < MAX_FAILURES);
  const blocked = approved.length - usable.length;
  if (blocked) console.log(`${blocked} approved row(s) skipped after ${MAX_FAILURES} failed runs; check Run_Log.`);

  const scheduled = usable
    .map((r) => ({ r, key: scheduleKey(r.Scheduled_Time_IST, now.date) }))
    .filter((x) => x.key && x.key <= nowKey)
    .sort((a, b) => a.key.localeCompare(b.key));
  if (scheduled.length) return { row: scheduled[0].r, reason: `scheduled for ${scheduled[0].key} IST` };

  // Today's rotation goes first, but a day without a matching row still posts something:
  // a slot left empty costs more reach than an off-theme post.
  const rank = (r) => (categoryForRow(r) === rotation ? 0 : 1);
  const unscheduled = usable.filter((r) => !r.Scheduled_Time_IST).sort((a, b) => rank(a) - rank(b));
  const pick = unscheduled[0];
  const why = pick && categoryForRow(pick) !== rotation ? `no ${rotation} row approved, using ${categoryForRow(pick)}` : `${rotation} rotation`;
  if (ignoreSlots) return { row: pick, reason: `time slots ignored (--dry-run / --now), ${why}` };
  if (!inSlot) return { row: null, reason: `outside posting slots (${process.env.POST_SLOTS_IST || "19:00"} IST ±${SLOT_WINDOW_MIN} min)` };
  return { row: pick, reason: `${why} at posting slot` };
}

async function loadRows() {
  if (sample) {
    const rows = JSON.parse(fs.readFileSync(path.join(ROOT, "fixtures", "content-queue.sample.json"), "utf8"));
    const format = argv.includes("--format") ? argv[argv.indexOf("--format") + 1].toLowerCase() : null;
    return { rows: format ? rows.filter((r) => r.Format.toLowerCase() === format) : rows, headers: null, failures: {} };
  }
  const [{ rows, headers }, runLog] = await Promise.all([
    readTab(TABS.queue),
    readTab(TABS.runLog).catch(() => ({ rows: [] })),
  ]);
  return { rows, headers, failures: failureCounts(runLog.rows) };
}

async function renderRow(row, outDir) {
  const category = categoryForRow(row);
  // A reel goes out exactly as approved; only sample and local runs render one here
  const approved = !sample && isReelRow(row) ? reelPreview(row) : "";
  if (approved) return { images: [], reel: { url: approved, cover: coverPreview(row), left: [] }, left: [], note: "the approved reel preview" };
  const reel = isReelRow(row) ? await buildJobReel(row, outDir, { category }) : null;
  const images = reel ? [] : await renderPost(row, outDir, { category });
  const left = (reel || images).left || [];
  // Openings already posted elsewhere (or closed) were left off the slides; their caption lines go too
  const names = left
    .flatMap((i) => [String(i.Company || i.Organisation || i.Name || i.Headline || "").replace(/\s*\([^)]*\)/g, ""), (String(i.Organisation || "").match(/\(([^)]+)\)/) || [])[1]])
    .filter((n) => n && n.length > 2)
    .map((n) => n.toLowerCase());
  if (names.length) {
    row.Caption = String(row.Caption || "")
      .split("\n")
      .filter((line, k) => k === 0 || !names.some((n) => line.toLowerCase().includes(n)))
      .join("\n");
  }
  const note = left.length ? `, left out ${left.map((i) => i.ID).join(", ")}` : "";
  const what = reel ? `reel ${reel.seconds.toFixed(1)}s, ${reel.scenes.length} scenes, music: ${reel.track}` : `${images.length} slide(s)`;
  return { images, reel, left, note: `${what}${note}` };
}

async function publishToInstagram(row, imageUrls, { videoUrl, coverUrl, storyUrl } = {}) {
  const ig = await import("./lib/instagram.js");
  // No URL in the caption: it isn't clickable there. The comment keyword DMs the
  // /links/<ID> page instead (frontend/api/_lib/replies.js).
  const caption = buildCaption(row, categoryForRow(row));
  const collaborators = collaboratorsFor(row);

  const { used, total } = await ig.getPublishingLimit();
  if (used + 1 > total) throw new Error(`Publishing limit reached (${used}/${total} in 24 h)`);
  // No more than DAILY_POST_LIMIT posts a day, counting the ones posted by hand in the app
  const today = await ig.postsToday();
  if (today.length >= ig.DAILY_POST_LIMIT && !hasFlag("over-limit")) {
    throw new DailyLimit(`${today.length} post(s) already today (limit ${ig.DAILY_POST_LIMIT}): ${today.map((m) => m.kind).join(", ")}`);
  }

  let creationId;
  if (videoUrl) {
    // The grid cover is the hook once its words are on screen. REEL_TRIAL=auto|manual posts trial
    // reels (non-followers first). On Nov 19 Instagram refused them for this app (code 10, subcode
    // 2207081, no permission), so a refused trial still goes out as a normal reel.
    const options = { collaborators, thumbOffsetMs: COVER_AT * 1000, coverUrl: coverUrl || undefined };
    const trial = process.env.REEL_TRIAL;
    try {
      creationId = await ig.createReelContainerFromUrl(videoUrl, caption, { ...options, trial });
    } catch (e) {
      if (!trial || trial === "off") throw e;
      console.warn(`Trial reel refused (${e.message}); posting as a normal reel`);
      creationId = await ig.createReelContainerFromUrl(videoUrl, caption, options);
    }
  } else if (imageUrls.length === 1) {
    creationId = await ig.createImageContainer(imageUrls[0], { caption, collaborators });
  } else {
    const children = [];
    const alts = altTexts(row, imageUrls.length);
    for (const [i, url] of imageUrls.entries()) children.push(await ig.createImageContainer(url, { isCarouselItem: true, altText: alts[i] }));
    creationId = await ig.createCarouselContainer(children, caption, { collaborators });
  }
  await ig.waitUntilFinished(creationId);
  const mediaId = await ig.publish(creationId);
  if (!videoUrl && imageUrls[0]) await shareCoverToStory(ig, storyUrl || imageUrls[0]);
  return { mediaId, permalink: await ig.getPermalink(mediaId) };
}

// One line per slide (cover, one per item, the profile slide), as the slides read
function altTexts(row, count) {
  const lines = String(row.Slides_or_Script || "").split("\n").map((l) => l.replace(/\*/g, "").split("|").map((x) => x.trim()).filter(Boolean).join(". ")).filter(Boolean);
  const items = lines.slice(1, -1);
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? lines[0] || row.Title : i === count - 1 ? "Follow @beyond_the.offer for verified openings and tech news for students in India, every day." : items[i - 1] || row.Title
  );
}

// The cover goes to the Story too: followers who see it open the post in its first hour, and
// that early engagement is what Instagram reads before showing a post to non-followers. The API
// has no link or post sticker, so the 9:16 frame (renderStoryFrame) points to the profile instead.
// STORY_SHARE=off stops it.
async function shareCoverToStory(ig, coverUrl) {
  if (/^(off|false|0|no)$/i.test(String(process.env.STORY_SHARE || "").trim())) return;
  try {
    const id = await ig.createStoryContainer(coverUrl, { mention: "beyond_the.offer" });
    await ig.waitUntilFinished(id);
    await ig.publish(id);
    console.log("Cover shared to the Story");
  } catch (err) {
    console.warn(`Story share failed: ${err.message}`);
  }
}

// Reels also go to YouTube as Shorts. Unlike Instagram, description links are clickable there,
// so the post's links page goes in as a full URL.
export function youtubeFields(row) {
  const category = categoryForRow(row);
  const caption = buildCaption(row, category);
  // "Comment JOB…" only works on Instagram (the webhook DMs the links); the link below replaces it
  const body = caption
    .replace(/\n\n[^\n]*$/, "")
    .replace(/[^\n.!]*\bcomment\s+"?[A-Z]{2,}\b[^\n.!]*[.!]?/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    title: row.YT_Title || row.Title,
    description: [body, `Apply links: ${WEBSITE_URL}/links/${row.ID}`, tagsIn(caption).slice(0, 3).join(" ")].filter(Boolean).join("\n\n"),
    tags: [...tagsIn(row.Hashtags), ...tagsIn(CATEGORY_HASHTAGS[category])],
  };
}

// Only runs from the admin panel's "Publish to YouTube" button; failures fail the run so the panel shows them.
async function publishToYouTube(row, video, { ctaAt, outDir }) {
  const yt = await import("./lib/youtube.js");
  if (!yt.hasYouTube()) throw new Error("YouTube isn't set up: YT_CLIENT_ID, YT_CLIENT_SECRET or YT_REFRESH_TOKEN is missing");
  try {
    let file = video;
    if (ctaAt) {
      // Without the Instagram ending the Short finishes on the last opening and loops to the hook
      const { trimBeforeCta } = await import("./reels.js");
      fs.mkdirSync(outDir, { recursive: true });
      const source = /^https:\/\//i.test(video) ? path.join(outDir, "approved.mp4") : video;
      if (source !== video) fs.writeFileSync(source, await yt.videoBytes(video));
      file = await trimBeforeCta(source, path.join(outDir, "short.mp4"), ctaAt);
    }
    const { url, privacy } = await yt.uploadShort(file, yt.shortsMetadata(youtubeFields(row)));
    console.log(`YouTube Short uploaded (${privacy}): ${url}`);
    if (!sample) {
      const headers = await ensureColumns(TABS.queue, ["YT_Video_Link"]);
      await updateRow(TABS.queue, headers, row._row, { YT_Video_Link: url });
      await logRun(`youtube OK ${row.ID}: ${url} (${privacy})`);
    }
  } catch (err) {
    if (!sample) await logRun(`youtube FAILED ${row.ID}: ${err.message.slice(0, 300)}`).catch(() => {});
    throw err;
  }
}

// Posted_On_IG=Y on every item in Item_IDs (Used_In_Post=Y for news).
async function markItemsPosted(itemIds) {
  const remaining = new Set(itemIds);
  for (const tab of [TABS.tech, TABS.govt, TABS.events, TABS.news]) {
    if (!remaining.size) break;
    const { headers, rows } = await readTab(tab);
    const column = tab === TABS.news ? "Used_In_Post" : "Posted_On_IG";
    for (const r of rows) {
      if (remaining.has(r.ID)) {
        await updateRow(tab, headers, r._row, { [column]: "Y" });
        remaining.delete(r.ID);
      }
    }
  }
  if (remaining.size) console.log(`Item IDs not found in any tab: ${[...remaining].join(", ")}`);
}

// The post's apply links go to the WhatsApp community too. Instagram has already posted, so a
// failure here is only written to Run_Log (repost with `node whatsapp.js --id <ID>`).
async function shareOnWhatsApp(row, permalink, imageUrl) {
  if (!whatsappOn()) return;
  try {
    const { postToWhatsApp, openingsForRow, buildCommunityMessage, storyReminder } = await import("./lib/whatsapp.js");
    const openings = await openingsForRow(row);
    if (!openings.length) console.log("WhatsApp: no apply links on this post, only the Story reminder goes out");
    const text = openings.length ? buildCommunityMessage(row, openings, permalink) : "";
    const { sent, failed, channelLink } = await postToWhatsApp({ text, imageUrl, remind: storyReminder(permalink) });
    console.log(`Posted to WhatsApp: ${sent.join(", ")}${channelLink ? ` (${channelLink})` : ""}`);
    // The comment DM sends this link (frontend/api/_lib/followgate.js)
    if (channelLink) await updateRow(TABS.queue, await ensureColumns(TABS.queue, ["WA_Channel_Link"]), row._row, { WA_Channel_Link: channelLink });
    if (failed.length) console.warn(`WhatsApp partly failed: ${failed.join("; ")}`);
    await logRun(`whatsapp OK ${row.ID} (${sent.map((x) => x.split(" ")[0]).join("+")})${failed.length ? ` FAILED ${failed.join("; ").slice(0, 250)}` : ""}`).catch(() => {});
  } catch (err) {
    console.warn(`WhatsApp post failed: ${err.message}`);
    await logRun(`whatsapp FAILED ${row.ID}: ${err.message.slice(0, 300)}`).catch(() => {});
  }
}

// Same approved video as Instagram, with the Instagram ending cut off
async function youtubeOnly(rows) {
  const row = rows.find((r) => r.ID === forcedId);
  if (!row) throw new Error(`No Content_Queue row ${forcedId}`);
  if (row.Format.toLowerCase() !== "reel") throw new Error(`${row.ID} is a ${row.Format}; only reels go to YouTube`);
  if (row.YT_Video_Link) return console.log(`${row.ID} is already on YouTube: ${row.YT_Video_Link}`);
  const video = (row.Preview_Link || "").split(/\s+/).find((u) => /^https:\/\/\S+\.mp4(\?|$)/i.test(u));
  if (!video) throw new Error(`${row.ID} has no approved preview video`);
  if (dryRun) {
    const { shortsMetadata } = await import("./lib/youtube.js");
    return console.log(`[dry run] ${row.ID} would upload to YouTube:`, JSON.stringify(shortsMetadata(youtubeFields(row)), null, 2));
  }
  await publishToYouTube(row, video, { ctaAt: Number(row.Video_CTA_At) || null, outDir: path.join(ROOT, "renders", row.ID) });
}

const reportDue = (due) => {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `due=${due}\n`);
};

async function main() {
  const { rows, headers, failures } = await loadRows();
  if (hasFlag("youtube")) {
    if (!forcedId) throw new Error("--youtube needs --id <Content_Queue ID>");
    if (checkOnly) return reportDue(true);
    return youtubeOnly(rows);
  }
  const { row, reason } = pickRow(rows, failures);

  if (checkOnly) {
    console.log(row ? `Due: ${row.ID} (${reason})` : `Nothing due: ${reason}`);
    reportDue(Boolean(row));
    return;
  }
  if (!row) {
    console.log(`Nothing to publish: ${reason || "no approved rows"}.`);
    return;
  }

  console.log(`${dryRun ? "[dry run] " : ""}${row.ID} · ${row.Format} · "${row.Title}" (${reason})`);
  if (!dryRun) {
    const { refreshToken } = await import("./lib/instagram.js");
    await refreshToken();
  }

  const outDir = path.join(ROOT, "renders", row.ID);
  try {
    const { images, reel, left, note } = await renderRow(row, outDir);
    const storyFile = !reel && images.length ? await renderStoryFrame(images[0], outDir).catch((e) => console.warn(`Story frame failed: ${e.message}`)) : null;
    await closeBrowser();
    console.log(`Rendered ${note}${storyFile ? " + story frame" : ""} → ${path.relative(process.cwd(), outDir) || outDir}`);

    let urls = [];
    let videoUrl = null;
    let storyUrl = null;
    if (reel?.url) {
      videoUrl = reel.url;
    } else if (reel && hasCloudinary()) {
      videoUrl = await uploadVideo(reel.file, { folder: `beyondtheoffer/${row.ID}`, publicId: "reel" });
      console.log(`Uploaded to Cloudinary:
  ${videoUrl}`);
    } else if (reel) {
      if (!dryRun) throw new Error("Cloudinary credentials missing; Instagram needs a public video URL");
      console.log("Cloudinary not configured: skipped upload.");
    } else if (images.length && hasCloudinary()) {
      urls = await uploadSlides(images, row.ID);
      console.log(`Uploaded to Cloudinary:\n  ${urls.join("\n  ")}`);
      if (storyFile) storyUrl = await uploadImage(storyFile, { folder: `beyondtheoffer/${row.ID}`, publicId: "story" }).catch(() => null);
    } else if (images.length) {
      if (!dryRun) throw new Error("Cloudinary credentials missing; Instagram needs public image URLs");
      console.log("Cloudinary not configured: skipped upload.");
    }

    if (dryRun) {
      console.log("Dry run: nothing published. Set DRY_RUN=false to post.");
      return;
    }

    const { permalink } = await publishToInstagram(row, urls, { videoUrl, coverUrl: reel?.cover, storyUrl });
    console.log(`Published: ${permalink}`);

    if (!sample) {
      await updateRow(TABS.queue, headers, row._row, {
        Status: "Published",
        IG_Post_Link: permalink,
        Design_Link: videoUrl || urls[0] || "",
      });
      // Only what went out: an opening left off the slides may still be another post's to carry
      const leftOff = new Set(left.map((i) => i.ID));
      await markItemsPosted((row.Item_IDs || "").split(/[,\s]+/).filter((id) => id && !leftOff.has(id)));
      await logRun(`publish OK ${row.ID}: ${permalink}`);
      await shareOnWhatsApp(row, permalink, reel?.cover || urls[0]);
    }
  } catch (err) {
    await closeBrowser();
    if (err instanceof DailyLimit) {
      console.log(`Not posted, ${err.message}. ${row.ID} stays Approved.`);
      if (!sample) await logRun(`publish SKIPPED ${row.ID}: ${err.message}`).catch(() => {});
      return;
    }
    console.error(`publish failed for ${row.ID}: ${err.message}`);
    if (!sample && !dryRun) {
      const failuresSoFar = (failures[row.ID] || 0) + 1;
      await logRun(`publish FAILED ${row.ID}: ${err.message.slice(0, 300)} (attempt ${failuresSoFar}/${MAX_FAILURES})`).catch(
        (e) => console.error(`could not write Run_Log: ${e.message}`)
      );
    }
    process.exitCode = 1;
  }
}

main()
  // The WhatsApp socket can leave timers behind; nothing is pending once main is done
  .then(() => process.exit())
  .catch((err) => {
    console.error(`publish failed: ${err.message}`);
    process.exit(1);
  });
