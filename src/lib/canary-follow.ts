// 咬餌後跟著記錄 1 小時（openspec/changes/canary-follow.md）。
//
// 用雜湊編號認人：HMAC(CANARY_ACTOR_KEY, TLS 指紋 + 瀏覽器識別 + 語言設定 + 來源位址)。
// 同一個網路後面換一台電腦或換一個瀏覽器，編號就不同。密鑰只在伺服器，
// 原始碼公開也推不回特徵。七個前端站共用同一把密鑰，跨站才對得起來。
//
// 標記不進資料庫：每個請求都查資料庫會一直叫醒它，吃光免費方案的運算時數。
// 標記放兩個地方：
// 1. 這個執行個體的記憶體（同一區域的連續請求多半落在同一個執行個體，但不保證）
// 2. 咬餌回應帶的 cookie（網域 .seikai.dev），留 cookie 的工具到別站也認得出來
// 沒被標記的請求不算雜湊、不碰資料庫，只多一次 Map 查詢。

const FOLLOW_MS = 60 * 60 * 1000;
const MAX_MARKS = 5000;
// 名稱避開各站自己的登入 cookie
const COOKIE = "_cv";
// 戰情頁即時檢測會故意去拿誘餌，標記它只會記到自己，不標
const NO_MARK_UAS = new Set(["trace-demo-security-self-check"]);

const marks = new Map<string, number>();
const encoder = new TextEncoder();
let keyCache: { raw: string; key: CryptoKey } | null = null;

function secret(): string {
  return (process.env.CANARY_ACTOR_KEY ?? "").trim();
}

export async function hmacHex(raw: string, message: string): Promise<string> {
  if (keyCache?.raw !== raw) {
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(raw),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    keyCache = { raw, key };
  }
  const sig = await crypto.subtle.sign("HMAC", keyCache.key, encoder.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 雜湊編號，16 個十六進位字元。沒有密鑰回空字串（不跟著記）。 */
export async function actorId(headers: Headers, ip: string): Promise<string> {
  const raw = secret();
  if (!raw) return "";
  const material = [
    headers.get("x-vercel-ja4-digest") ?? "",
    headers.get("user-agent") ?? "",
    headers.get("accept-language") ?? "",
    ip,
  ].join("\n");
  return (await hmacHex(raw, `actor\n${material}`)).slice(0, 16);
}

export function shouldMark(ua: string): boolean {
  return !NO_MARK_UAS.has(ua);
}

export function mark(actor: string): void {
  if (!actor) return;
  const now = Date.now();
  if (marks.size >= MAX_MARKS) {
    for (const [k, until] of marks) if (until <= now) marks.delete(k);
    if (marks.size >= MAX_MARKS) marks.delete(marks.keys().next().value as string);
  }
  marks.set(actor, now + FOLLOW_MS);
}

export function hasMarks(): boolean {
  return marks.size > 0;
}

export function isMarked(actor: string): boolean {
  const until = marks.get(actor);
  if (until === undefined) return false;
  if (until <= Date.now()) {
    marks.delete(actor);
    return false;
  }
  return true;
}

/** 咬餌回應要帶的 Set-Cookie。網域是 seikai.dev 底下才設成整個網域共用。 */
export async function markCookie(actor: string, host: string): Promise<string> {
  const raw = secret();
  if (!raw || !actor) return "";
  const exp = (Date.now() + FOLLOW_MS).toString(36);
  const sig = (await hmacHex(raw, `cookie\n${actor}\n${exp}`)).slice(0, 16);
  const domain = host === "seikai.dev" || host.endsWith(".seikai.dev") ? "; Domain=.seikai.dev" : "";
  return `${COOKIE}=${actor}.${exp}.${sig}; Max-Age=3600; Path=/${domain}; HttpOnly; Secure; SameSite=Lax`;
}

/** 讀 cookie 裡的編號，簽章不對或過期回空字串。 */
export async function cookieActor(cookieHeader: string | null): Promise<string> {
  const raw = secret();
  if (!raw || !cookieHeader) return "";
  const m = cookieHeader.match(/(?:^|;\s*)_cv=([0-9a-f]{16})\.([0-9a-z]{1,12})\.([0-9a-f]{16})(?:;|$)/);
  if (!m) return "";
  const [, actor, exp, sig] = m;
  if (parseInt(exp, 36) <= Date.now()) return "";
  const want = (await hmacHex(raw, `cookie\n${actor}\n${exp}`)).slice(0, 16);
  return sameHex(want, sig) ? actor : "";
}

/** 固定時間比對：逐字比完才回答，不讓人從回應時間一碼一碼猜出簽章 */
export function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
