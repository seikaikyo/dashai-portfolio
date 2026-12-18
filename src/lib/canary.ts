// 前端金絲雀。值在 Vercel 環境變數 SCANNER_CANARY，各站各一組，不寫進原始碼：
// 寫死等於公開的告警按鈕，讀得到原始碼的人就能隨時觸發。
// 誘餌 /.env 把它放進 API_KEY，有人撿走並拿來打本站時，比對命中就告警。

const CANARY_HEADERS = ["authorization", "x-api-key", "x-origin-key"] as const;

/** 讀金絲雀。太短或跟真的 origin key 一樣就當成沒設，誘餌絕不能外露真金鑰。 */
export function readCanary(raw: string | undefined, realKey: string): string {
  const value = (raw ?? "").trim();
  if (value.length < 32) return "";
  if (realKey && value === realKey.trim()) return "";
  return value;
}

/** 誘餌內容。沒有金絲雀就不給 API_KEY 那一行，不放預設值。 */
export function decoyEnv(canary: string, apiBase: string): string {
  const lines = ["APP_ENV=production", "LOG_LEVEL=info", `API_BASE_URL=${apiBase}`];
  if (canary) lines.push(`API_KEY=${canary}`);
  return `${lines.join("\n")}\n`;
}

/** 金絲雀出現在哪個管道，沒出現回空字串。 */
export function canaryChannel(canary: string, headers: Headers, search: string): string {
  if (!canary) return "";
  for (const name of CANARY_HEADERS) {
    if ((headers.get(name) ?? "").includes(canary)) return name;
  }
  return search.includes(canary) ? "query" : "";
}
