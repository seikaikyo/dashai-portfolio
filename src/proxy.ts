import * as Sentry from "@sentry/nextjs";
import { NextResponse, type NextRequest } from "next/server";
import { canaryChannel, decoyEnv, readCanary } from "@/lib/canary";
import { recordCanaryEvent } from "@/lib/canary-record";

// /.env 回誘餌；/api/* 帶著金絲雀就告警。兩種都寫進紀錄表，每一筆都留。
// 告警節流：每個執行個體 15 分鐘最多一則，否則知道值的人能靠連送把信箱灌爆。
// 紀錄不節流，筆數上限在資料庫函式裡。
const ALERT_INTERVAL_MS = 15 * 60 * 1000;
const SITE = "dashai-portfolio";
let lastAlertAt = 0;

export async function proxy(request: NextRequest) {
  // 這個站沒有送往後端的真金鑰，比對對象留空
  const canary = readCanary(process.env.SCANNER_CANARY, "");
  const url = request.nextUrl;
  const isDecoy = url.pathname === "/.env";
  const channel = isDecoy ? "" : canaryChannel(canary, request.headers, url.search);
  if (!isDecoy && !channel) return NextResponse.next();

  // 來源位址取平台接上的那段（Vercel 的 x-real-ip），不取客戶端可以自己填的 x-forwarded-for 最左段；
  // 整條轉送鏈另外存，事後對照用
  const ip = request.headers.get("x-real-ip") ?? "";
  const ua = request.headers.get("user-agent") ?? "";
  await recordCanaryEvent(
    SITE,
    {
      kind: isDecoy ? "decoy" : "canary",
      channel,
      ip,
      chain: request.headers.get("x-forwarded-for") ?? "",
      method: request.method,
      path: url.pathname,
      ua,
    },
    canary,
  );

  if (isDecoy) {
    return new NextResponse(decoyEnv(canary, `${url.origin}/api/v1`), {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const now = Date.now();
  if (now - lastAlertAt >= ALERT_INTERVAL_MS) {
    lastAlertAt = now;
    // 訊息跟三個後端一致，每日巡檢靠 issue 標題裡的這個字串認金絲雀告警。
    // 用 captureException 不用 captureMessage：後者在正式站被轉成帶堆疊的例外，標題變成「Object.?」
    const err = new Error("scanner_watch canary-used");
    err.name = "CanaryUsed";
    Sentry.captureException(err, {
      level: "error",
      tags: { canary: SITE, via: channel, path: url.pathname, ip },
      extra: { method: request.method, ua: ua.slice(0, 200) },
    });
    await Sentry.flush(2000);
  }
  return NextResponse.next();
}

// 只攔誘餌與 API，不用全站 matcher：每次頁面瀏覽都會變成一次計費呼叫
export const config = {
  matcher: ["/.env", "/api/:path*"],
};
