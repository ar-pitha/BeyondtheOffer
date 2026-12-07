// Job posts (tech, govt, events) → a "companies hiring" map Reel, 1080x1920 H.264, about 25-30 s,
// drawn entirely in templates/city.html (no stock footage, no voice, music under it):
//   intro   "5 companies hiring *2026 batch*." over a dark city map, every company's logo pinned  frame 0
//   item    per company the camera tilts and flies to its building as it rises: a counter on top
//           (1 → 5 openings for the batch), cards for the company, who can apply and the pay, and a
//           caption one phrase at a time: "Optum," / "hiring software engineers" / "for 2026 batch," / "pays" / "₹5-45 LPA"
//   wait    after the second company: "WAIT! Apply links for all these jobs", the site typed and tapped
//   outro   "Know someone in *2026 batch* looking for a job?" → "Send them this. Comment *JOB* to get the links."
// Why this shape (Dec 7): copied from a Hyderabad jobs reel the owner picked (hiring.in.hyd, 2.5k
// shares): a list of companies the viewer can place, numbers on every card and a reason to send it on.
// Pay from an aggregator or an estimate says "reportedly", never shown as the company's figure.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT, WEBSITE_URL } from "./config.js";
import { getBrowser } from "./render.js";
import { postDeck, profilePicture } from "./post.js";
import { logoFor } from "./logos.js";
import { pickMusic } from "./music.js";
import { ffmpegPath } from "../reels.js";
import { short, dayMonth, compactPay, rawFact, roleOf } from "./brollReel.js";
import { batchYears, batchLabel } from "../../frontend/api/_lib/queue.js";

const FPS = 30;
const TEMPLATE = path.join(ROOT, "templates", "city.html");
const SECONDS = { intro: 2.8, item: 3.9, wait: 3.2, outro: 4.4 };
const MAX_ITEMS = 5;
// The grid cover: the title with every logo pinned, on screen from the first frame
export const COVER_AT = 0.8;
export const REEL_CATEGORIES = ["tech", "govt", "events"];

const DEADLINE_LABEL = /^(apply by|last date|register by|deadline)$/i;
const value = (card, label) => card.rows?.find((r) => label.test(r.label))?.value;

// "Bengaluru, Hyderabad (Hybrid)" → "BENGALURU"; remote and all-India roles say so
function cityOf(card) {
  const where = String(value(card, /^location$/i) || "").replace(/\s*\(.*?\)/g, "");
  if (!where) return "";
  if (/remote|work from home|wfh/i.test(where)) return "REMOTE";
  if (/pan[- ]?india|across india|all india|multiple|various/i.test(where)) return "PAN INDIA";
  return where.split(/[,/|;]| or | and /i)[0].trim().toUpperCase().slice(0, 14);
}

// The sheet row's full Eligibility_Batch when there is one (the card's row is cut to fit a slide)
function yearsOf(card, item) {
  const stated = batchYears(item?.Eligibility_Batch || value(card, /^eligibility$/i));
  if (stated.length) return stated;
  const text = [card.title, ...(card.rows || []).map((r) => r.value)].join(" ");
  return [...new Set([...text.matchAll(/\b(20[2-3]\d)\s*(?:batch(?:es)?|grads?|graduates?|freshers|pass(?:ing)?[- ]?outs?)\b/gi)].map((m) => +m[1]))].sort();
}

// "₹5,00,000 - 45,00,000 per year" → "₹5-45 LPA"; anything else compacted to fit the amber card
function payOf(card) {
  const raw = rawFact(card);
  if (!raw || !/₹|rs\.?|lpa|lakh|\d/i.test(raw) || /posts$/i.test(raw)) return "";
  // "₹14-22 L" / "3.5L" mean lakh
  const text = compactPay(raw.replace(/(\d)\s*L\b/g, "$1 lakh")).replace(/\s+(?:per annum|p\.a\.?|per year|annually)\b|\s*\/\s*(?:year|yr)\b/gi, " LPA").replace(/\s+lakh\s+LPA/i, " LPA");
  const lakhs = text.match(/₹?\s*([\d.]+)\s*(?:lakh)?\s*(?:[-–]|to)\s*₹?\s*([\d.]+)\s*(?:lakh|lpa)/i);
  if (lakhs) return `₹${lakhs[1]}-${lakhs[2]} LPA`;
  return short(text.replace(/\s*for\s+\d+\s+months?.*$/i, ""), 18);
}

// Pure: deck (lib/post.js) → what the template draws and when
export function planCityReel(row, category, deck, { sheetItems = [], reported = [], picture = null, seed = row.ID } = {}) {
  const cards = deck.map((d) => d.slide).filter((s) => s.type === "item" && (s.company || s.title)).slice(0, MAX_ITEMS);
  if (!cards.length) throw new Error("no openings to put in a reel");
  const keyword = deck.find((d) => d.slide.type === "profile")?.slide.keyword || "JOB";
  const n = cards.length;
  const sheet = (i) => (sheetItems.length === cards.length ? sheetItems[i] : null);
  const allYears = [...new Set(cards.flatMap((c, i) => yearsOf(c, sheet(i))))].sort();
  const batch = batchLabel(allYears);
  const anyIntern = cards.every((c) => /intern|apprentice/i.test(c.title));
  const forWho = batch ? `*${batch} batch*` : anyIntern ? "*students*" : "*freshers*";
  const noun = category === "govt" ? "departments" : category === "events" ? "companies" : "companies";

  const items = cards.map((c, i) => {
    const company = short(c.company || c.title, 22);
    const role = roleOf(c) || (category === "events" ? "teams" : "freshers");
    const years = yearsOf(c, sheet(i));
    const pay = payOf(c);
    const said = reported[i] && pay ? "reportedly pays" : "pays";
    const deadline = c.rows?.find((r) => DEADLINE_LABEL.test(r.label) && r.value !== "Open until filled");
    const when = deadline ? `${/register/i.test(deadline.label) ? "register" : "apply"} by ${dayMonth(deadline.value)}` : "";
    const who = years.length ? (years.length > 3 ? `${years[0]}-${String(years.at(-1)).slice(2)}` : years.join(" · ")) : /intern/i.test(c.title) ? "Students" : "Freshers";
    return {
      company,
      logo: c.logo || null,
      city: cityOf(c),
      who,
      whoLabel: years.length ? ["BATCH", "CAN APPLY"] : ["CAN", "APPLY"],
      big: pay || (deadline ? `By ${dayMonth(deadline.value)}` : "Open now"),
      small: `${short(role, 34)}${pay && reported[i] ? " · reported" : ""}`.toUpperCase(),
      // One phrase at a time, the way the caption of a voiced reel reads
      phrases: [
        `${company},`,
        category === "events" ? "open for teams," : `hiring ${short(role, 26)}`,
        years.length ? `for *${batchLabel(years)} batch*,` : `for *${/intern/i.test(c.title) ? "students" : "freshers"}*,`,
        ...(pay ? [said, pay] : when ? [when] : ["apply early"]),
      ],
    };
  });

  const segments = [];
  let start = 0;
  const add = (kind, extra = {}) => {
    segments.push({ kind, start: Number(start.toFixed(3)), dur: SECONDS[kind], ...extra });
    start += SECONDS[kind];
  };
  add("intro");
  items.forEach((_, i) => {
    add("item", { i });
    // the site plug after the second company, while people are still watching
    if (i === 1 && n >= 3) add("wait");
  });
  add("outro");

  const cities = [...new Set(items.map((x) => x.city).filter(Boolean))];
  return {
    seed,
    title: `${n} ${n === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun} hiring ${forWho}`,
    hudLabel: "OPENINGS FOUND FOR",
    hudBig: batch ? `${batch} batch` : anyIntern ? "students" : "freshers",
    items,
    roads: [...cities, "TECH PARK", "IT CORRIDOR", "OUTER RING"].slice(0, 5),
    site: WEBSITE_URL.replace(/^https?:\/\//, "").replace(/\/$/, ""),
    picture,
    ask: `Know someone in ${forWho} looking for a job?`,
    close: `Send them this. Comment “*${keyword}*” to get the links`,
    segments,
    total: Number(start.toFixed(3)),
  };
}

function run(cmd, args) {
  const p = spawn(cmd, args, { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  p.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
  const done = new Promise((resolve, reject) => {
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-1500)}`))));
  });
  return { proc: p, done };
}

export async function buildJobReel(row, outDir, { category = "tech", items, variant = 0 } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const { deck, items: kept, left } = await postDeck(row, { category, items });
  const cards = deck.map((d) => d.slide).filter((s) => s.type === "item");
  for (const c of cards) c.logo = c.lookup ? await logoFor(c.lookup).catch(() => null) : null;
  const reported = cards.length === kept.length ? kept.map((it) => /unofficial|aggregator|expected|estimate|glassdoor|ambitionbox|\bper [a-z]/i.test(`${it.Salary_Stipend || ""} ${it.Prizes_Perks || ""}`)) : [];
  const seed = `${row.ID}|${variant}`;
  const plan = planCityReel(row, category, deck, { sheetItems: kept, reported, picture: await profilePicture().catch(() => null), seed });
  const ffmpeg = await ffmpegPath();
  const music = await pickMusic(seed, ffmpeg);
  const total = plan.total;

  const file = path.join(outDir, "reel.mp4");
  const { proc, done } = run(ffmpeg, [
    "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
    "-ss", music.start.toFixed(2), "-i", music.file,
    "-filter_complex", `[0:v]noise=alls=3:allf=t,format=yuv420p[v];[1:a]atrim=0:${total},asetpts=PTS-STARTPTS,afade=t=in:d=0.15,afade=t=out:st=${(total - 1).toFixed(2)}:d=1,volume=0.9[a]`,
    "-map", "[v]", "-map", "[a]", "-t", total.toFixed(2),
    "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-maxrate", "9M", "-bufsize", "18M", "-profile:v", "high",
    "-r", String(FPS), "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-movflags", "+faststart",
    file,
  ]);
  const browser = await getBrowser();
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  const cdp = await page.context().newCDPSession(page);
  try {
    await page.goto(pathToFileURL(TEMPLATE).href, { waitUntil: "networkidle" }).catch(() => page.goto(pathToFileURL(TEMPLATE).href));
    // Each font face loads on first use; load them all now, or the first frames miss a line
    await page.evaluate(() =>
      Promise.all(["500 100px", "600 100px", "italic 500 100px"].map((f) => document.fonts.load(`${f} "EB Garamond"`)).concat(
        ["400 30px", "500 30px"].map((f) => document.fonts.load(`${f} "DM Mono"`))))
    );
    await page.evaluate((d) => window.setup(d), plan);
    await page.evaluate(() => window.seek(0));
    await page.waitForTimeout(200);
    const frames = Math.ceil(total * FPS);
    for (let f = 0; f < frames; f++) {
      await page.evaluate((t) => window.seek(t), f / FPS);
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
      if (!proc.stdin.write(Buffer.from(data, "base64"))) await new Promise((r) => proc.stdin.once("drain", r));
    }
  } finally {
    proc.stdin.end();
    await cdp.detach().catch(() => {});
    await page.close();
  }
  await done;

  const cover = path.join(outDir, "cover.jpg");
  const shot = run(ffmpeg, ["-y", "-ss", String(COVER_AT), "-i", file, "-frames:v", "1", "-q:v", "2", cover]);
  shot.proc.stdin.end();
  await shot.done;

  // scenes/clips keep the shape the callers log
  const scenes = plan.segments.map((s) => ({ ...s, items: s.kind === "item" ? plan.items[s.i].phrases.map((text) => ({ text })) : [{ text: s.kind }] }));
  return { file, cover, seconds: total, scenes, clips: scenes.map(() => ({ about: "drawn map", id: "-" })), track: music.title, left };
}
