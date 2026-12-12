import crypto from 'node:crypto';

/**
 * 会话鉴权：httpOnly cookie + HMAC 签名。
 *
 * 相比旧版的改进：
 * - 页面源码不再下发 sha256(password)，前端拿不到任何可重放的凭证；
 * - 兼容模式「哈希即凭证」被彻底移除；
 * - 登录接口只接受 POST body，不再把明文密码放 query。
 */

export const SESSION_COOKIE = 'ltv_session';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 天

export function getPassword(): string {
  return process.env.PASSWORD || '';
}

export function isPasswordConfigured(): boolean {
  return getPassword().length > 0;
}

function getSecret(): string {
  if (process.env.PROXY_SECRET) return process.env.PROXY_SECRET;
  return crypto.createHash('sha256').update(getPassword() + ':libretv::session-salt').digest('hex');
}

function hmac(payload: string): string {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest('hex');
}

export function normalizeUsername(raw: string | undefined | null): string | null {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  return s.slice(0, 32);
}

/** 生成签名会话 token：`<expiresAtMs>.<hmac>` 或 `<expiresAtMs>:<b64url(username)>.<hmac>` */
export function signSession(username?: string | null): { token: string; expiresAt: number; username: string | null } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const norm = normalizeUsername(username);
  const payload = norm
    ? `${expiresAt}:${Buffer.from(norm, 'utf8').toString('base64url')}`
    : String(expiresAt);
  return { token: `${payload}.${hmac(payload)}`, expiresAt, username: norm };
}

/** 解析并校验会话 token，返回有效性与用户名 */
export function parseSession(token: string | undefined | null): { valid: boolean; username: string | null } {
  if (!token) return { valid: false, username: null };
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return { valid: false, username: null };
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = hmac(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { valid: false, username: null };

  const colon = payload.indexOf(':');
  const expStr = colon === -1 ? payload : payload.slice(0, colon);
  const expiresAt = parseInt(expStr, 10);
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) {
    return { valid: false, username: null };
  }
  if (colon === -1) return { valid: true, username: null };
  try {
    const decoded = Buffer.from(payload.slice(colon + 1), 'base64url').toString('utf8');
    return { valid: true, username: normalizeUsername(decoded) };
  } catch {
    return { valid: true, username: null };
  }
}

/** 校验会话 token 的签名与有效期 */
export function verifySession(token: string | undefined | null): boolean {
  return parseSession(token).valid;
}

/** 恒定时间比较密码（比较 sha256 摘要避免长度泄漏） */
export function checkPassword(input: string): boolean {
  const password = getPassword();
  if (!password) return false;
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(password).digest();
  return crypto.timingSafeEqual(a, b);
}

function rawSessionTokenFromCookieHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(';');
  for (const c of cookies) {
    const eq = c.indexOf('=');
    if (eq === -1) continue;
    const name = c.slice(0, eq).trim();
    if (name === SESSION_COOKIE) {
      return decodeURIComponent(c.slice(eq + 1).trim());
    }
  }
  return null;
}

/** 从请求 Cookie 中解析会话是否有效 */
export function sessionFromCookieHeader(cookieHeader: string | null): boolean {
  return parseSession(rawSessionTokenFromCookieHeader(cookieHeader)).valid;
}

/** 从请求 Cookie 中解析已登录用户名（无效或匿名返回 null） */
export function usernameFromCookieHeader(cookieHeader: string | null): string | null {
  const parsed = parseSession(rawSessionTokenFromCookieHeader(cookieHeader));
  return parsed.valid ? parsed.username : null;
}

// —— 登录速率限制（内存实现，单实例部署足够；多实例可换 Redis） ——

const attemptMap = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 10 * 60 * 1000;

export function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = attemptMap.get(ip);
  if (!entry || now > entry.resetAt) {
    attemptMap.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (entry.count >= MAX_ATTEMPTS) return false;
  entry.count += 1;
  return true;
}

export function clearRateLimit(ip: string): void {
  attemptMap.delete(ip);
}

// 定期清理过期限流记录，避免长期运行下 Map 膨胀
if (typeof setInterval === 'function') {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of attemptMap) {
      if (now > entry.resetAt) attemptMap.delete(ip);
    }
  }, 60 * 1000);
  // 不阻止 Node 进程退出
  if (typeof timer.unref === 'function') timer.unref();
}
