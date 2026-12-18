import { hmacHex, sameHex } from "./canary-follow";

// 真的咬餌時通知戰情頁。只送站名與時間並簽章；要不要處理由戰情頁決定，不信任這裡送的內容。
// 演練與自我檢測不送。失敗吞掉：通知掛了不能影響誘餌的回應。

export const BITE_ENDPOINT = "https://sec.seikai.dev/api/internal/canary-bite";
const DRILL_UA = "owner-canary-trip-test";
const SELF_CHECK_UA = "trace-demo-security-self-check";
/** 簽章的時間跟收到的時間差超過 2 分鐘就不收，擋重送舊請求 */
export const BITE_MAX_SKEW_MS = 120_000;

function key(): string {
  return (process.env.CANARY_ACTOR_KEY ?? "").trim();
}

export function isRealBite(ua: string): boolean {
  return !ua.startsWith(DRILL_UA) && ua !== SELF_CHECK_UA;
}

export async function biteSignature(site: string, ts: number): Promise<string> {
  const k = key();
  return k ? hmacHex(k, `bite\n${site}\n${ts}`) : "";
}

export async function checkBiteSignature(site: string, ts: number, sig: string, now: number): Promise<boolean> {
  if (!Number.isSafeInteger(ts) || Math.abs(now - ts) > BITE_MAX_SKEW_MS) return false;
  const expected = await biteSignature(site, ts);
  return expected !== "" && sameHex(expected, sig);
}

/** 紀錄寫進資料庫之後才呼叫 */
// 有人連續掃誘餌時不要每一筆都通知
const NOTIFY_GAP_MS = 10_000;
let lastNotify = 0;

export async function notifyBite(site: string, ua: string): Promise<void> {
  if (!isRealBite(ua) || !key()) return;
  const ts = Date.now();
  if (ts - lastNotify < NOTIFY_GAP_MS) return;
  lastNotify = ts;
  try {
    // 本機測試可以改指自己；正式一律送戰情頁
    const local = process.env.NODE_ENV !== "production" ? process.env.CANARY_BITE_URL : undefined;
    await fetch(local || BITE_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Canary-Sig": await biteSignature(site, ts) },
      body: JSON.stringify({ site, ts }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // 通知失敗只少一次雲端分析，紀錄已經寫進去了
  }
}
