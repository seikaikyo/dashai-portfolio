import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { canaryChannel, decoyEnv, readCanary } from "@/lib/canary";
import { recordCanaryEvent } from "@/lib/canary-record";
import { sendCanaryAlert } from "@/lib/canary-alert";
import { actorId, cookieActor, hasMarks, isMarked, mark, markCookie, shouldMark } from "@/lib/canary-follow";

// /.env 回誘餌；/api/* 帶著金絲雀就告警。兩種都寫進紀錄表，每一筆都留。
// 咬到之後 1 小時，同一個雜湊編號的其他請求記成 follow（lib/canary-follow）。
// 告警節流：每個執行個體 15 分鐘最多一則，否則知道值的人能靠連送把信箱灌爆。
// 紀錄不節流，筆數上限在資料庫函式裡。
const ALERT_INTERVAL_MS = 15 * 60 * 1000;
const SITE = "dashai-portfolio";
let lastAlertAt = 0;

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  // 這個站沒有送往後端的真金鑰，比對對象留空
  const canary = readCanary(process.env.SCANNER_CANARY, "");
  const url = request.nextUrl;
  const isDecoy = url.pathname === "/.env";
  const channel = isDecoy ? "" : canaryChannel(canary, request.headers, url.search);

  // 來源位址取平台接上的那段（Vercel 的 x-real-ip），不取客戶端可以自己填的 x-forwarded-for 最左段；
  // 整條轉送鏈另外存，事後對照用
  const ip = request.headers.get("x-real-ip") ?? "";
  const ua = request.headers.get("user-agent") ?? "";
  const base = {
    channel,
    ip,
    chain: request.headers.get("x-forwarded-for") ?? "",
    method: request.method,
    ua,
    country: request.headers.get("x-vercel-ip-country") ?? "",
    headers: request.headers,
  };

  if (!isDecoy && !channel) {
    // 沒被標記的請求：cookie 不對、記憶體也沒有標記，就不算雜湊直接放行
    const fromCookie = await cookieActor(request.headers.get("cookie"));
    if (!fromCookie && !hasMarks()) return NextResponse.next();
    const actor = fromCookie || (await actorId(request.headers, ip));
    if (actor && (fromCookie || isMarked(actor))) {
      // 寫入放到回應之後，不拖慢對方的請求（也不讓他從回應時間看出被記錄）
      event.waitUntil(
        recordCanaryEvent(SITE, { ...base, kind: "follow", path: url.pathname + url.search, actor }, canary),
      );
    }
    return NextResponse.next();
  }

  const actor = await actorId(request.headers, ip);
  await recordCanaryEvent(SITE, { ...base, kind: isDecoy ? "decoy" : "canary", path: url.pathname, actor }, canary);
  const follow = shouldMark(ua) ? actor : "";
  if (follow) mark(follow);
  const cookie = follow ? await markCookie(follow, url.hostname) : "";

  if (isDecoy) {
    const res = new NextResponse(decoyEnv(canary, `${url.origin}/api/v1`), {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
    if (cookie) res.headers.append("set-cookie", cookie);
    return res;
  }

  const now = Date.now();
  if (now - lastAlertAt >= ALERT_INTERVAL_MS) {
    lastAlertAt = now;
    // 直接送 envelope，不經 Sentry SDK：正式站 proxy 裡 SDK 的事件沒有送達（見 lib/canary-alert）
    const mask = (v: string) => v.split(canary).join("[canary]");
    await sendCanaryAlert(process.env.NEXT_PUBLIC_SENTRY_DSN ?? "", {
      site: SITE,
      via: channel,
      path: mask(url.pathname),
      ip,
      method: request.method,
      ua: mask(ua),
    });
  }
  const res = NextResponse.next();
  if (cookie) res.headers.append("set-cookie", cookie);
  return res;
}

// 2026-12-18 起看所有請求（跟著記要用），靜態檔排除：圖片、字型、樣式與打包後的腳本
// 不會是攻擊路徑，排除後每次頁面瀏覽只多一次呼叫
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|css|map)$).*)",
  ],
};
