#!/usr/bin/env node
// מסדר את הפלייליסטים של הרב בערוץ גנזי חיים לפי מספר השיעור שבכותרת.
//   node sort-playlists.mjs --dry-run            רק מדפיס מה יזוז (לא משנה כלום, לא צורך מכסה כתיבה)
//   node sort-playlists.mjs                      מסדר, בתקציב מכסה לריצה (ברירת מחדל 3000 יחידות = 60 הזזות)
//   node sort-playlists.mjs --budget 2000        תקציב אחר
//   node sort-playlists.mjs --desc               מהחדש לישן (ברירת מחדל: 01..N)
//   node sort-playlists.mjs --playlist "חלק מהשם" רק פלייליסטים ששמם מכיל את הטקסט
//
// כללים:
// - רק פלייליסטים שקיימים וששמם מתחיל ב"הרב יואל חקון - ". הכלי לא יוצר ולא מוחק כלום, רק מזיז פריטים.
// - סדר: קודם שיעורים רגילים לפי המספר ("שיעור 12"), אחריהם "חזרה קצרה" לפי המספר שלהם. פריט בלי מספר נשאר בסוף, בסדרו היחסי.
// - מזיז רק את מה שלא במקום (מינימום הזזות: משאיר את תת-הרצף הארוך ביותר שכבר מסודר), 50 יחידות מכסה להזזה.
// - עובד רק בפלייליסט במיון "ידני" (Manual). אחרת יוטיוב מחזירה manualSortRequired והכלי מדלג ומדווח.
// - המכסה היומית משותפת עם הכלי הראשי דרך state.json (שדה quota), ונשמר מרווח ביטחון להעלאות.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const P = (f) => path.resolve(HERE, f);
const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const DESC = argv.includes("--desc");
const argVal = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const BUDGET = Number(argVal("--budget") || 3000);
const ONLY = argVal("--playlist");
const API = "https://www.googleapis.com/youtube/v3";
const DAILY_QUOTA = 9500, RESERVE = 1500, MOVE_COST = 50;
const PREFIX = "הרב יואל חקון";

const readJSON = async (f, d) => { try { return JSON.parse(await readFile(P(f), "utf8")); } catch { return d; } };
const ptDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

// ---------- סדר ----------
export function sortKey(title) {
  const t = String(title || "");
  const m = t.match(/שיעור\s+(\d+)/);
  const retry = /חזרה קצרה/.test(t) ? 1 : 0;
  return { has: !!m, retry, n: m ? Number(m[1]) : 0, title: t };
}
export function targetOrder(items, desc = false) {
  // items: [{id, title}] בסדר הנוכחי. מחזיר את אותם פריטים בסדר היעד (יציב).
  const idx = new Map(items.map((x, i) => [x.id, i]));
  const k = (x) => ({ ...sortKey(x.title), i: idx.get(x.id) });
  const dir = desc ? -1 : 1;
  return [...items].sort((a, b) => {
    const A = k(a), B = k(b);
    if (A.has !== B.has) return A.has ? -1 : 1;           // בלי מספר: בסוף
    if (!A.has) return A.i - B.i;                           // בלי מספר: סדר יחסי קיים
    if (A.retry !== B.retry) return A.retry - B.retry;      // חזרה קצרה אחרי הרגילים
    if (A.n !== B.n) return dir * (A.n - B.n);
    return A.i - B.i;                                       // מספר זהה: שומרים סדר קיים
  });
}
// תת-רצף עולה ארוך ביותר של מיקומים (לא זזים). מחזיר קבוצה של אינדקסים (בתוך seq).
function lisIndexes(seq) {
  const tails = [], prev = new Array(seq.length).fill(-1), tailIdx = [];
  for (let i = 0; i < seq.length; i++) {
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid] < seq[i]) lo = mid + 1; else hi = mid; }
    tails[lo] = seq[i]; tailIdx[lo] = i; prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
  }
  const out = new Set();
  for (let i = tailIdx[tails.length - 1]; i >= 0 && tails.length; i = prev[i]) out.add(i);
  return out;
}
// מחזיר רשימת הזזות [{id, position}] שמביאות את cur ליעד. מדמה על עותק מקומי.
export function planMoves(cur, target) {
  const ids = cur.map((x) => x.id);
  const rank = new Map(target.map((x, i) => [x.id, i]));
  const keep = lisIndexes(ids.map((id) => rank.get(id)));
  const keepIds = new Set([...keep].map((i) => ids[i]));
  const arr = [...ids], moves = [];
  for (const x of target) {
    if (keepIds.has(x.id)) continue;
    const r = rank.get(x.id);
    // היעד: מיד אחרי הפריט הקודם לו ביעד (אם אין: ראשון)
    const pred = r > 0 ? target[r - 1].id : null;
    const from = arr.indexOf(x.id);
    arr.splice(from, 1);
    const at = pred === null ? 0 : arr.indexOf(pred) + 1;
    arr.splice(at, 0, x.id);
    moves.push({ id: x.id, position: at });
  }
  const ok = arr.every((id, i) => id === target[i].id);
  return { moves, ok };
}

// ---------- API ----------
let accessToken = "";
async function authorize() {
  const cs = process.env.YT_CLIENT_ID
    ? { installed: { client_id: process.env.YT_CLIENT_ID, client_secret: process.env.YT_CLIENT_SECRET } }
    : await readJSON("client_secret.json", null);
  const c = (cs || {}).installed || (cs || {}).web;
  const t = process.env.YT_REFRESH_TOKEN ? { refresh_token: process.env.YT_REFRESH_TOKEN } : await readJSON("token.json", {});
  if (!c || !t.refresh_token) throw new Error("אין הרשאה תקפה (token.json ריק). צריך להתחבר מחדש עם ginzei-youtube.mjs --login.");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: t.refresh_token, grant_type: "refresh_token" }) });
  const j = await r.json();
  if (!r.ok) throw new Error("התחברות נכשלה: " + (j.error_description || j.error));
  accessToken = j.access_token;
}
async function api(method, ep, q, body) {
  const r = await fetch(`${API}/${ep}?` + new URLSearchParams(q), { method, headers: { authorization: "Bearer " + accessToken, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  if (!r.ok) { let reason = ""; try { reason = JSON.parse(txt).error.errors[0].reason; } catch {} throw Object.assign(new Error(`${method} ${ep} ${r.status} ${reason}`), { reason }); }
  return txt ? JSON.parse(txt) : {};
}
async function listAll(ep, q) {
  const out = []; let pageToken;
  do { const j = await api("GET", ep, { ...q, maxResults: 50, ...(pageToken ? { pageToken } : {}) }); out.push(...j.items); pageToken = j.nextPageToken; } while (pageToken);
  return out;
}

async function main() {
  await authorize();
  const state = await readJSON("state.json", {});
  state.quota ||= { day: "", used: 0 };
  if (state.quota.day !== ptDay()) state.quota = { day: ptDay(), used: 0 };
  let budget = Math.min(BUDGET, DAILY_QUOTA - RESERVE - state.quota.used);
  console.log(`תקציב הזזות לריצה: ${Math.max(0, budget)} יחידות (${Math.max(0, Math.floor(budget / MOVE_COST))} הזזות), ${DRY ? "בדיקה בלבד" : "ביצוע"}`);
  const pls = (await listAll("playlists", { part: "snippet", mine: "true" })).filter((p) => p.snippet.title.startsWith(PREFIX) && (!ONLY || p.snippet.title.includes(ONLY)));
  let moved = 0, pending = 0, skipped = 0;
  for (const pl of pls) {
    const raw = await listAll("playlistItems", { part: "snippet", playlistId: pl.id });
    const cur = raw.map((i) => ({ id: i.id, title: i.snippet.title, videoId: i.snippet.resourceId.videoId, playlistId: pl.id }));
    const target = targetOrder(cur, DESC);
    const { moves, ok } = planMoves(cur, target);
    if (!ok) { console.log(`✗ ${pl.snippet.title}: תכנון ההזזות לא הגיע ליעד, מדלג`); skipped++; continue; }
    console.log(`${moves.length ? "↕" : "✓"} ${pl.snippet.title}: ${cur.length} פריטים, ${moves.length} להזיז`);
    if (DRY || !moves.length) { pending += DRY ? moves.length : 0; continue; }
    for (const mv of moves) {
      if (budget < MOVE_COST) { pending++; continue; }
      const it = cur.find((x) => x.id === mv.id);
      try {
        await api("PUT", "playlistItems", { part: "snippet" }, { id: it.id, snippet: { playlistId: pl.id, resourceId: { kind: "youtube#video", videoId: it.videoId }, position: mv.position } });
        state.quota.used += MOVE_COST; budget -= MOVE_COST; moved++;
      } catch (e) {
        if (e.reason === "manualSortRequired") { console.log(`  ✗ ${pl.snippet.title}: המיון בפלייליסט לא "ידני". ב-Studio: פלייליסט, מיון, ידני. מדלג.`); skipped++; break; }
        if (/quota/i.test(e.reason)) { console.log("  ✗ נגמרה המכסה, ממשיכים בריצה הבאה"); budget = 0; pending++; break; }
        throw e;
      }
    }
    await writeFile(P("state.json"), JSON.stringify(state, null, 1));
  }
  console.log(`סיום: הוזזו ${moved}, נשארו להזזה ${pending}, פלייליסטים שדולגו ${skipped}.`);
  if (skipped) process.exitCode = 3;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error("שגיאה: " + e.message); process.exitCode = 1; });
}
