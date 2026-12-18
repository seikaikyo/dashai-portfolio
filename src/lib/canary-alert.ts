// 金絲雀告警直接送 Sentry 的 envelope 端點，不經 SDK。
// 2026-12-18 正式站實測：proxy 裡呼叫 Sentry SDK 的事件沒有送達（Sentry 收到 0 筆、也沒有被丟棄的紀錄），
// 同一天智慧工廠站用 envelope 直送有收到，所以改走這條。
// 事件只帶標籤與截短的識別字串，不帶請求標頭，金絲雀原值不會進 Sentry。

const ALERT_TIMEOUT_MS = 2000;

export interface CanaryAlert {
  site: string;
  via: string;
  path: string;
  ip: string;
  method: string;
  ua: string;
}

/** 送一則告警。DSN 格式 https://<公開金鑰>@<主機>/<路徑前綴>/<專案編號>。失敗不影響回應。 */
export async function sendCanaryAlert(dsn: string, a: CanaryAlert): Promise<void> {
  try {
    const d = new URL(dsn);
    const segs = d.pathname.split("/").filter(Boolean);
    const projectId = segs.pop();
    if (!d.username || !projectId) return;
    const endpoint = `${d.protocol}//${d.host}${segs.length ? `/${segs.join("/")}` : ""}/api/${projectId}/envelope/`;
    const eventId = crypto.randomUUID().replace(/-/g, "");
    const now = Date.now();
    const cut = (s: string) => s.slice(0, 199);
    // 訊息跟其他站一致，每日巡檢靠 issue 標題裡的「canary-used」認金絲雀告警
    const payload = JSON.stringify({
      event_id: eventId,
      timestamp: now / 1000,
      platform: "node",
      level: "error",
      environment: process.env.VERCEL_ENV ?? "production",
      message: "scanner_watch canary-used",
      tags: { canary: a.site, via: cut(a.via), path: cut(a.path), ip: cut(a.ip) },
      extra: { method: a.method, ua: a.ua.slice(0, 200) },
    });
    const body = [
      JSON.stringify({ event_id: eventId, sent_at: new Date(now).toISOString(), dsn }),
      JSON.stringify({ type: "event", length: new TextEncoder().encode(payload).length, content_type: "application/json" }),
      payload,
    ].join("\n") + "\n";
    await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${d.username}, sentry_client=${a.site}-canary/1.0`,
      },
      body,
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
    });
  } catch {
    // 告警失敗不影響回應
  }
}
