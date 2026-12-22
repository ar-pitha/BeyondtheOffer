// WhatsApp community + channel posts (lib/whatsapp.js). publish.js sends one after every Instagram post;
// this is for linking the phone and for posting by hand.
//   node whatsapp.js --login                 link WhatsApp once (QR), session saved in MongoDB
//   node whatsapp.js --pair 91XXXXXXXXXX     link with a code instead of the QR
//   node whatsapp.js --groups                list the groups this number is in, with their JIDs
//   node whatsapp.js --test                  send a short test message to the community and the channel
//   node whatsapp.js --id CQ-12 [--dry-run]  post a Content_Queue row's links (dry run prints them)
//   add --channel (or --community) to post to that one only, --remind for the owner's Story reminder only

import { TABS, hasFlag, isDryRun } from "./lib/config.js";
import { readTab, logRun, updateRow, ensureColumns } from "./lib/sheets.js";
import { login, listGroups, postToWhatsApp, openingsForRow, buildCommunityMessage, storyReminder } from "./lib/whatsapp.js";
import { COMMUNITY_URL, CHANNEL_URL } from "../frontend/api/_lib/replies.js";

const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : "");

function report({ sent, failed, channelLink }) {
  console.log(`Sent to ${sent.join(", ")}${channelLink ? ` (${channelLink})` : ""}`);
  if (failed.length) console.warn(`Failed: ${failed.join("; ")}`);
}

async function main() {
  if (hasFlag("login") || hasFlag("pair")) return login({ pairPhone: arg("pair") });
  if (hasFlag("groups")) return listGroups();
  if (hasFlag("test")) {
    const r = await postToWhatsApp({ text: `BeyondTheOffer bot is connected. Daily openings with apply links will be posted here.\n\nWhatsApp channel: ${CHANNEL_URL}\nInvite your friends: ${COMMUNITY_URL}` });
    return report(r);
  }
  const id = arg("id");
  if (!id) throw new Error("Usage: node whatsapp.js --login | --pair <phone> | --groups | --test | --id <CQ-ID> [--dry-run]");

  const { rows } = await readTab(TABS.queue);
  const row = rows.find((r) => r.ID === id);
  if (!row) throw new Error(`No Content_Queue row ${id}`);
  if (hasFlag("remind")) return report(await postToWhatsApp({ remind: storyReminder(row.IG_Post_Link) }));
  const openings = await openingsForRow(row);
  const text = buildCommunityMessage(row, openings, row.IG_Post_Link);
  const imageUrl = /^https:\/\/\S+\.(jpe?g|png)(\?|$)/i.test(row.Design_Link || "") ? row.Design_Link : "";
  if (isDryRun()) return console.log(`[dry run] ${imageUrl ? `image ${imageUrl}\n` : ""}${text}`);
  const only = hasFlag("channel") ? "channel" : hasFlag("community") ? "community" : undefined;
  const r = await postToWhatsApp({ text, imageUrl, only });
  report(r);
  if (r.channelLink) await updateRow(TABS.queue, await ensureColumns(TABS.queue, ["WA_Channel_Link"]), row._row, { WA_Channel_Link: r.channelLink });
  await logRun(`whatsapp OK ${id}`).catch(() => {});
}

main().catch((err) => {
  console.error(`whatsapp failed: ${err.message}`);
  process.exit(1);
});
