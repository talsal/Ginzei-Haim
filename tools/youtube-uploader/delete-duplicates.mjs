// מוחק מהערוץ של הרב (@ginzei-haim) העלאות כפולות וחלקי שיעור שיש מהם הקלטה ארוכה יותר.
// קורא את delete-list.json. לפני כל מחיקה בודק: (1) הסרטון למחיקה נמצא בערוץ של הרב ולא בשום ערוץ אחר,
// (2) הסרטון שנשאר קיים, ציבורי, ובאותו ערוץ, (3) הסרטון שנשאר אינו קצר מהנמחק (או שווה לו בכפילות).
// עם --dry-run רק בודק ומדווח. סודות: YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN.
import { readFileSync } from "node:fs";
const DRY = process.argv.includes("--dry-run");
const RABBI_CHANNEL = "UCvrueqpp5TJdrfW6M0zdg7Q";
const secs = d => d.split(":").reduce((a, x) => a * 60 + Number(x), 0);
const iso = d => { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || ""); return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0; };
const tok = await (await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
  client_id: process.env.YT_CLIENT_ID, client_secret: process.env.YT_CLIENT_SECRET, refresh_token: process.env.YT_REFRESH_TOKEN, grant_type: "refresh_token" }) })).json();
if (!tok.access_token) { console.error("אין access token", tok.error); process.exit(2); }
const H = { Authorization: "Bearer " + tok.access_token };
const list = JSON.parse(readFileSync(new URL("./delete-list.json", import.meta.url), "utf8"));
const info = async ids => {
  const r = await (await fetch("https://www.googleapis.com/youtube/v3/videos?part=status,snippet,contentDetails&id=" + ids.join(","), { headers: H })).json();
  if (r.error) throw new Error(JSON.stringify(r.error));
  return Object.fromEntries((r.items || []).map(v => [v.id, v]));
};
let deleted = 0, skipped = 0, gone = 0;
for (const it of list) {
  const v = await info([it.delete, it.keep]);
  const d = v[it.delete], k = v[it.keep];
  if (!d) { console.log("כבר לא קיים:", it.delete, it.title); gone++; continue; }
  const why = !k ? "הסרטון שנשאר לא נמצא"
    : d.snippet.channelId !== RABBI_CHANNEL ? "הסרטון למחיקה לא בערוץ של הרב"
    : k.snippet.channelId !== RABBI_CHANNEL ? "הסרטון שנשאר לא בערוץ של הרב"
    : k.status.privacyStatus !== "public" ? "הסרטון שנשאר לא ציבורי"
    : k.status.uploadStatus !== "processed" ? "הסרטון שנשאר עדיין בעיבוד"
    : iso(k.contentDetails.duration) + 10 < iso(d.contentDetails.duration) ? "הסרטון שנשאר קצר מהנמחק" : "";
  if (why) { console.log("מדלג:", it.delete, it.title, "|", why); skipped++; continue; }
  if (DRY) { console.log("היה נמחק:", it.delete, "|", it.title, "| נשאר", it.keep); continue; }
  const res = await fetch("https://www.googleapis.com/youtube/v3/videos?id=" + it.delete, { method: "DELETE", headers: H });
  if (res.status === 204) { console.log("נמחק:", it.delete, "|", it.title); deleted++; }
  else { console.log("נכשל:", it.delete, res.status, await res.text()); skipped++; }
}
console.log(`סיכום: נמחקו ${deleted}, דולגו ${skipped}, כבר לא קיימים ${gone}, מתוך ${list.length}${DRY ? " (בדיקה בלבד)" : ""}`);
