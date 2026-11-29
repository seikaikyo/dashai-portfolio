// Sentry 11 拿掉 sendDefaultPii，沒設定 dataCollection 時預設會收 cookie、
// 請求與回應內容、使用者 IP。這裡照官方升級說明寫出 v10 sendDefaultPii: false
// 的等效設定，維持升級前不收這些資料的行為。
// 出處：getsentry/sentry-javascript MIGRATION.md「If you want to keep the v10 default behavior」
import type * as Sentry from "@sentry/nextjs";

type DataCollection = NonNullable<
  NonNullable<Parameters<typeof Sentry.init>[0]>["dataCollection"]
>;

const piiDeny = ["forwarded", "-ip", "remote-", "via", "-user"];

export const sentryDataCollection: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { deny: piiDeny },
    response: { deny: piiDeny },
  },
  httpBodies: [],
  urlQueryParams: { deny: piiDeny },
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  graphQL: { document: false, variables: false },
};
