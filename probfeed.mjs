/* 확률 미리계산 서버: 캔들 확률판을 헤드리스 크롬에 ?probfeed=1 로 열어 두면 사이트 코드가 모든 종목 × 시간대 확률을 계산함 →
   1분마다 꺼내 Supabase hlgrid_settings 의 cp_probfeed_<시간대> 줄에 저장 → 화면은 그 줄만 받아 바로 보여 줌. 계산식은 사이트 하나만(여기엔 없음).
   · 이 크롬이 Supabase 에 쓰는 요청은 전부 막음(새 브라우저의 기본 설정이 사용자 저장값을 덮지 않게) — 저장은 이 파일만, cp_probfeed_ 줄에만
   환경변수: PF_URL(시험 주소) · PF_DRY=1(저장 안 함) · PF_MAX_MIN(실행 분, 기본 335) · CHROME_PATH */
import puppeteer from "puppeteer-core";
import { SBU, SBK, sbGet } from "./sb.mjs";
const URL0 = process.env.PF_URL || "https://candle-prob.vercel.app/?probfeed=1", DRY = process.env.PF_DRY === "1", MAXMIN = +process.env.PF_MAX_MIN || 335, T0 = Date.now();
const IVMS = { "30m": 18e5, "1h": 36e5, "2h": 72e5, "4h": 144e5, "6h": 216e5, "8h": 288e5, "10h": 36e6, "12h": 432e5, "1d": 864e5, "3d": 2592e5, "1w": 6048e5 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: true, defaultViewport: { width: 1920, height: 1080 },
  args: ["--no-sandbox", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--mute-audio"] });
const page = await browser.newPage();
await page.setRequestInterception(true);
/* 시작 때 한 번만 사용자의 저장 설정(관심종목 구성)을 받음 — 이후에도 받으면 설정이 바뀔 때마다 화면이 새로고침돼 계산이 처음부터 다시 시작됨 */
let locked = false;
page.on("request", (q) => { const u = q.url(); if (/supabase\.co/.test(u) && (!["GET", "HEAD", "OPTIONS"].includes(q.method()) || (locked && u.includes("chartscan_state_v1")))) q.abort(); else q.continue(); });
page.on("pageerror", (e) => log("화면 오류:", String(e.message || e).slice(0, 150)));
let misses = 0, lastMiss = ""; page.on("console", (m) => { const t = m.text(); if (t.startsWith("미리계산 실패")) { misses++; lastMiss = t.slice(0, 120); } });
await page.goto(URL0, { waitUntil: "domcontentloaded", timeout: 90000 });
/* 목록이 화면에 있어야 계산 대상이 됨: 관심종목 창을 열고 하이퍼 탭으로(화면이 새로고침돼도 매번 다시 맞춤) */
async function ready() {
  await page.waitForFunction(() => window.CP && window.CP.A && window.CP.A.B && window.app && window.app.watch && window.app.watch.body.querySelector(".wl-row"), { timeout: 120000 });
  return page.evaluate(() => { const a = window.app, w = a.watch; if (!w.el.offsetWidth) a.togglePanel("watch"); if (w.mode !== "hl") w.setTab("hl"); return w.body.querySelectorAll(".wl-row").length; });
}
await sleep(30000); locked = true;   /* 처음 30초: 저장 설정을 받고 한 번 새로고침되는 시간 */
log("목록", await ready(), "줄", DRY ? "(저장 안 함)" : "");

const rows = {};   /* 시간대 → 저장 중인 items (이전 실행 것부터 이어받음) */
let fails = 0;
while (Date.now() - T0 < MAXMIN * 60000) {
  await sleep(60000);
  let d; try { await ready(); d = await page.evaluate(() => window.CP.feedDump()); } catch (e) { log("화면 응답 없음:", e.message); if (++fails >= 3) break; continue; }
  if (!d.live) { log("실시간 연결 끊김 — 이번엔 저장 안 함"); if (++fails >= 10) break; continue; }
  fails = 0; const now = Date.now(), body = [];
  for (const [iv, items] of Object.entries(d.out)) {
    if (!rows[iv]) { try { rows[iv] = ((await sbGet("cp_probfeed_" + iv)) || {}).items || {}; } catch (e) { rows[iv] = {}; } }
    Object.assign(rows[iv], items);
    for (const [src, v] of Object.entries(rows[iv])) if (now - v[0] > IVMS[iv] * 1.5 + 36e5) delete rows[iv][src];   /* 한참 지난 봉의 값은 버림 */
    body.push({ key: "cp_probfeed_" + iv, value: { at: now, items: rows[iv] }, updated_at: new Date(now).toISOString() });
  }
  log("계산", Object.entries(d.out).map(([iv, o]) => iv + ":" + Object.keys(o).length).join(" "), misses ? "· 못 받음 " + misses + " (" + lastMiss + ")" : "");
  if (!DRY && body.length) {
    const r = await fetch(SBU + "/rest/v1/hlgrid_settings?on_conflict=key", { method: "POST", headers: { apikey: SBK, Authorization: "Bearer " + SBK, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }).catch((e) => ({ ok: false, status: e.message }));
    if (!r.ok) log("저장 실패", r.status);
  }
}
await browser.close().catch(() => {});
log("종료(다음 실행이 이어받음)"); process.exit(fails ? 1 : 0);
