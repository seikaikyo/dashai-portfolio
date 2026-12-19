import { neon } from "@neondatabase/serverless";
import { notifyBite } from "./canary-bite";

// 誘餌與金絲雀的完整紀錄，寫進 canary-live 資料庫的 canary.events（保存一年）。
// CANARY_DB_URL 是只能呼叫 canary.record() 的帳號：讀不到表，也碰不到其他資料，
// 外洩了最多只能多寫幾列，而且函式裡有每分鐘的筆數上限。
// 紀錄失敗不影響回應：寧可少一筆紀錄，也不讓訪客看到錯誤。

export interface CanaryEvent {
  kind: "decoy" | "canary" | "follow";
  channel: string;
  ip: string;
  chain: string;
  method: string;
  path: string;
  ua: string;
  /** 雜湊編號（lib/canary-follow），follow 一定要有 */
  actor?: string;
  /** 國家兩碼（Vercel 的 x-vercel-ip-country），攻擊路線頁顯示國旗用 */
  country?: string;
  /** 請求標頭：只取白名單（canaryExtra），判斷用戶端類型用；憑證類標頭的值不收 */
  headers?: Headers;
}

// 請求標頭白名單，鍵對應 canary.record() 的 p_extra（openspec/changes/canary-attacker-context.md）。
// Authorization、Cookie、x-api-key 這類帶憑證的不在名單裡。
const EXTRA_HEADERS: Record<string, string> = {
  accept: "accept",
  "accept-language": "accept_language",
  "accept-encoding": "accept_encoding",
  "sec-fetch-site": "sec_fetch_site",
  "sec-fetch-mode": "sec_fetch_mode",
  "sec-fetch-dest": "sec_fetch_dest",
  "sec-ch-ua": "sec_ch_ua",
  "sec-ch-ua-platform": "sec_ch_ua_platform",
  "sec-ch-ua-mobile": "sec_ch_ua_mobile",
  "upgrade-insecure-requests": "upgrade_insecure_requests",
  referer: "referer",
  "signature-agent": "signature_agent",
  // Vercel 依網路出口給的地區與時區，不是對方送的
  "x-vercel-ip-country-region": "region",
  "x-vercel-ip-timezone": "timezone",
};
// 平台自己加的標頭不算對方送的，標頭名稱清單裡拿掉
const PLATFORM_HEADER = /^(x-vercel-|x-forwarded-|x-middleware-|x-invoke-|x-invocation-id$|x-real-ip$|forwarded$|x-matched-path$)/;
const EXTRA_MAX = 120;

/** 從請求標頭取白名單欄位，值先遮掉金絲雀再截長度（資料庫函式還會再過濾一次） */
export function canaryExtra(h: Headers, mask: (v: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, key] of Object.entries(EXTRA_HEADERS)) {
    const v = h.get(name);
    if (v) out[key] = mask(v).slice(0, EXTRA_MAX);
  }
  // Vercel 的城市是網址編碼過的
  const city = h.get("x-vercel-ip-city");
  if (city) {
    let decoded = city;
    try {
      decoded = decodeURIComponent(city);
    } catch {
      // 編碼壞掉就存原樣
    }
    out.city = decoded.slice(0, EXTRA_MAX);
  }
  const names = [...h.keys()].filter((n) => !PLATFORM_HEADER.test(n));
  if (names.length > 0) out.header_names = mask(names.join(",")).slice(0, 300);
  return out;
}

// 資料庫閒置時會暫停，第一筆要等它醒來，所以給 8 秒
const RECORD_TIMEOUT_MS = 8000;

// 資料庫函式擋得住筆數，擋不住連線本身：每個執行個體每分鐘最多送 60 次，超過的不送，
// 免得有人連送把資料庫一直叫醒、吃光免費方案的運算時數
const MAX_PER_MINUTE = 60;

let sql: ReturnType<typeof neon> | null = null;
let windowStart = 0;
let sentInWindow = 0;
// follow 另外算：被跟蹤的人連打再多，也擠不掉咬餌紀錄
let followInWindow = 0;

export async function recordCanaryEvent(site: string, e: CanaryEvent, canary: string): Promise<void> {
  const url = (process.env.CANARY_DB_URL ?? "").trim();
  if (!url) return;
  const now = Date.now();
  if (now - windowStart >= 60_000) {
    windowStart = now;
    sentInWindow = 0;
    followInWindow = 0;
  }
  if (e.kind === "follow") {
    if (followInWindow >= MAX_PER_MINUTE) return;
    followInWindow += 1;
  } else {
    if (sentInWindow >= MAX_PER_MINUTE) return;
    sentInWindow += 1;
  }
  sql ??= neon(url);
  // 金絲雀的值不進紀錄，對方把它塞在識別字串裡也一樣
  const mask = (v: string) => (canary ? v.split(canary).join("[canary]") : v);
  try {
    await sql.query(
      "select canary.record($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)",
      [
        site, e.kind, e.channel, e.ip, e.chain, e.method, mask(e.path), mask(e.ua), e.actor ?? "",
        (e.country ?? "").toUpperCase(),
        JSON.stringify(e.headers ? canaryExtra(e.headers, mask) : {}),
      ],
      { fetchOptions: { signal: AbortSignal.timeout(RECORD_TIMEOUT_MS) } },
    );
  } catch {
    // 不記錯誤內容：連線字串可能出現在錯誤訊息裡
    return;
  }
  if (e.kind !== "follow") await inBackground(notifyBite(site, e.ua));
}

type Background = { waitUntil?: (p: Promise<unknown>) => void };

/** 通知放到回應之後跑（Vercel 的 waitUntil），不讓誘餌回應等它；本機沒有就直接等 */
async function inBackground(p: Promise<void>): Promise<void> {
  const ctx = (globalThis as Record<symbol, { get?: () => Background | undefined } | undefined>)[
    Symbol.for("@vercel/request-context")
  ]?.get?.();
  if (ctx?.waitUntil) ctx.waitUntil(p);
  else await p;
}

