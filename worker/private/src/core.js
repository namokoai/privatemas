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

export function ageBandForYears(ageYears) {
  const age = Number(ageYears);
  if (!Number.isInteger(age) || age < 13 || age > 120) return null;
  if (age <= 17) return 'teen_13_17';
  if (age <= 25) return 'adult_18_25';
  return 'adult_26_plus';
}

export function isValidAgeYears(ageYears) {
  return ageBandForYears(ageYears) !== null;
}

export function canChooseTarget(ageBand, minAge, maxAge) {
  const min = Number(minAge);
  const max = Number(maxAge);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max || max > 120) return false;
  if (ageBand === 'teen_13_17') return min === 13 && max === 17;
  if (ageBand === 'adult_18_25' || ageBand === 'adult_26_plus') return min >= 18;
  return false;
}

export function isSameSafeCohort(a, b) {
  const teen = value => value === 'teen_13_17';
  const adult = value => value === 'adult_18_25' || value === 'adult_26_plus';
  return (teen(a) && teen(b)) || (adult(a) && adult(b));
}

export function targetAcceptsAge(minAge, maxAge, ageYears) {
  const min = Number(minAge);
  const max = Number(maxAge);
  const age = Number(ageYears);
  return Number.isInteger(min) && Number.isInteger(max) && Number.isInteger(age) &&
    min <= age && age <= max;
}

export function canPairAgeTargets(firstAgeBand, firstMinAge, firstMaxAge, secondAgeBand, secondMinAge, secondMaxAge, firstAgeYears, secondAgeYears) {
  return isSameSafeCohort(firstAgeBand, secondAgeBand) &&
    targetAcceptsAge(firstMinAge, firstMaxAge, secondAgeYears) &&
    targetAcceptsAge(secondMinAge, secondMaxAge, firstAgeYears);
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
