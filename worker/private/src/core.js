export const AGE_BANDS = Object.freeze({
  teen_13_17: '13–17',
  adult_18_25: '18–25',
  adult_26_plus: '26+',
});

export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

export function normalizeAlias(value) {
  const alias = String(value || '').trim().replace(/[<>\u0000-\u001f]/g, '').replace(/\s+/g, ' ');
  return alias.slice(0, 24);
}

export function normalizeText(value, max = 500) {
  return String(value || '').replace(/\u0000/g, '').trim().slice(0, max);
}

export function isValidAgeBand(value) {
  return Object.hasOwn(AGE_BANDS, value);
}

export function canChooseTarget(ageBand, target) {
  if (ageBand === 'teen_13_17') return target === 'teen_13_17';
  if (ageBand === 'adult_18_25' || ageBand === 'adult_26_plus') {
    return ['adult_all', 'adult_18_25', 'adult_26_plus'].includes(target);
  }
  return false;
}

export function isSameSafeCohort(a, b) {
  if (!a || !b) return false;
  const aTeen = a === 'teen_13_17';
  const bTeen = b === 'teen_13_17';
  return aTeen === bTeen;
}

export function targetAcceptsAge(target, ageBand) {
  if (target === 'teen_13_17') return ageBand === 'teen_13_17';
  if (target === 'adult_all') return ageBand === 'adult_18_25' || ageBand === 'adult_26_plus';
  if (target === 'adult_18_25') return ageBand === 'adult_18_25';
  if (target === 'adult_26_plus') return ageBand === 'adult_26_plus';
  return false;
}

export function canPairAgeTargets(firstAge, firstTarget, secondAge, secondTarget) {
  return isSameSafeCohort(firstAge, secondAge) &&
    targetAcceptsAge(firstTarget, secondAge) &&
    targetAcceptsAge(secondTarget, firstAge);
}

export function randomId(prefix = '') {
  return `${prefix}${crypto.randomUUID()}`;
}

export function randomToken(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function randomCode(length = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

export function errorJson(message, status = 400, code = 'bad_request') {
  return json({ ok: false, error: { code, message } }, status);
}

export function parseCookies(request) {
  const raw = request.headers.get('Cookie') || '';
  return Object.fromEntries(raw.split(';').map(part => {
    const i = part.indexOf('=');
    if (i < 0) return ['', ''];
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    try { return [key, decodeURIComponent(value)]; } catch { return [key, value]; }
  }).filter(([key]) => key));
}

export function cookie(name, value, request, options = {}) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  const httpOnly = options.httpOnly ? '; HttpOnly' : '';
  const maxAge = options.maxAge === undefined ? '' : `; Max-Age=${options.maxAge}`;
  const sameSite = options.sameSite || 'Lax';
  return `${name}=${encodeURIComponent(value)}; Path=/; SameSite=${sameSite}${secure}${httpOnly}${maxAge}`;
}

export async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function hmac(value, secret) {
  if (!secret || secret.length < 32) throw new Error('APP_SECRET must contain at least 32 characters');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, '0')).join('');
}

export async function hashPassword(password, salt = randomToken(16)) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 210000, hash: 'SHA-256' }, material, 256);
  const digest = Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join('');
  return `pbkdf2_sha256$210000$${salt}$${digest}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iterations, salt, expected] = String(stored || '').split('$');
  if (scheme !== 'pbkdf2_sha256' || iterations !== '210000' || !salt || !expected) return false;
  const actual = await hashPassword(password, salt);
  return timingSafeEqual(actual.split('$').at(-1), expected);
}

export function timingSafeEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export async function readJson(request, limit = 16384) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > limit) throw new Error('Ukuran data terlalu besar.');
  const text = await request.text();
  if (text.length > limit) throw new Error('Ukuran data terlalu besar.');
  try { return JSON.parse(text || '{}'); } catch { throw new Error('Format data tidak valid.'); }
}

export function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

export function parseDate(value) {
  const timestamp = Date.parse(`${value}Z`);
  return Number.isFinite(timestamp) ? timestamp : 0;
}
