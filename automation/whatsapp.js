// WhatsApp community posts (lib/whatsapp.js). publish.js sends one after every Instagram post;
// this is for linking the phone and for posting by hand.
//   node whatsapp.js --login                 link WhatsApp once (QR), session saved in MongoDB
//   node whatsapp.js --pair 91XXXXXXXXXX     link with a code instead of the QR
//   node whatsapp.js --groups                list the groups this number is in, with their JIDs
//   node whatsapp.js --test                  send a short test message to the community
//   node whatsapp.js --id CQ-12 [--dry-run]  post a Content_Queue row's links (dry run prints them)

import { TABS, hasFlag, isDryRun } from "./lib/config.js";
import { readTab, logRun } from "./lib/sheets.js";
import { login, listGroups, postToCommunity, openingsForRow, buildCommunityMessage } from "./lib/whatsapp.js";
import { COMMUNITY_URL } from "../frontend/api/_lib/replies.js";

const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : "");

async function main() {
  if (hasFlag("login") || hasFlag("pair")) return login({ pairPhone: arg("pair") });
  if (hasFlag("groups")) return listGroups();
  if (hasFlag("test")) {
    const r = await postToCommunity({ text: `BeyondTheOffer bot is connected. Daily openings with apply links will be posted here.\n\nInvite your friends: ${COMMUNITY_URL}` });
    return console.log(`Sent to ${r.jid}`);
  }
  const id = arg("id");
  if (!id) throw new Error("Usage: node whatsapp.js --login | --pair <phone> | --groups | --test | --id <CQ-ID> [--dry-run]");

  const { rows } = await readTab(TABS.queue);
  const row = rows.find((r) => r.ID === id);
  if (!row) throw new Error(`No Content_Queue row ${id}`);
  const openings = await openingsForRow(row);
  const text = buildCommunityMessage(row, openings, row.IG_Post_Link);
  const imageUrl = /^https:\/\/\S+\.(jpe?g|png)(\?|$)/i.test(row.Design_Link || "") ? row.Design_Link : "";
  if (isDryRun()) return console.log(`[dry run] ${imageUrl ? `image ${imageUrl}\n` : ""}${text}`);
  const r = await postToCommunity({ text, imageUrl });
  console.log(`Posted ${id} to WhatsApp ${r.jid}`);
  await logRun(`whatsapp OK ${id}`).catch(() => {});
}

main().catch((err) => {
  console.error(`whatsapp failed: ${err.message}`);
  process.exit(1);
});
