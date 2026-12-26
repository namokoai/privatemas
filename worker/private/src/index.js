import { RoomHub, RandomMatchmaker } from './durable-objects.js';
import {
  AGE_BANDS, ageBandForYears, canChooseTarget, isValidAgeYears, cookie, errorJson, hmac, json, normalizeAlias,
  normalizeEmail, normalizeText, parseCookies, randomCode, randomId, randomToken,
  readJson, validEmail, hashPassword, verifyPassword,
} from './core.js';

export { RoomHub, RandomMatchmaker };

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const OTP_SECONDS = 10 * 60;
const PUBLIC_MESSAGE_SECONDS = 60 * 60 * 24;
const MAX_BODY_BYTES = 16 * 1024;

function withCookies(response, cookies = []) {
  const headers = new Headers(response.headers);
  for (const item of cookies) headers.append('set-cookie', item);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function safeHeaders(extra = {}) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'cache-control': 'no-store',
    ...extra,
  };
}

function isSameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return request.method === 'GET' || request.method === 'HEAD';
  return origin === new URL(request.url).origin;
}

function csrfValid(request) {
  const cookies = parseCookies(request);
  const header = request.headers.get('x-csrf-token') || '';
  return Boolean(cookies.anon_csrf && header && cookies.anon_csrf.length === header.length && cookies.anon_csrf === header);
}

function responseJson(data, status = 200, headers = {}) {
  return json(data, status, safeHeaders(headers));
}

function failure(message, status = 400, code = 'bad_request') {
  return errorJson(message, status, code);
}

async function bodyOf(request) {
  try { return await readJson(request, MAX_BODY_BYTES); }
  catch (error) { return { __error: error.message || 'Data tidak valid.' }; }
}

function sessionCookie(request, token, maxAge = SESSION_SECONDS) {
  return cookie('anon_session', token, request, { httpOnly: true, maxAge, sameSite: 'Lax' });
}

function getGuestId(request) {
  return parseCookies(request).anon_guest || null;
}

function getAlias(request, body = {}) {
  const user = body.alias || request.headers.get('x-anon-alias') || '';
  return normalizeAlias(user) || 'Anon';
}

async function currentUser(request, env) {
  const token = parseCookies(request).anon_session;
  if (!token || !env.APP_SECRET || env.APP_SECRET.length < 32) return null;
  const tokenHash = await hmac(token, env.APP_SECRET);
  const row = await env.DB.prepare(
    `SELECT u.id,u.email,u.display_name,u.age_band,u.age_years,u.role,u.status
     FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=? AND s.expires_at > datetime('now') LIMIT 1`
  ).bind(tokenHash).first();
  if (!row || row.status !== 'active') return null;
  return row;
}

async function requireUser(request, env) {
  const user = await currentUser(request, env);
  return user || null;
}

function secretReadiness(env) {
  return {
    appSecret: Boolean(env.APP_SECRET && env.APP_SECRET.length >= 32),
    turnstile: Boolean(env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY),
    email: Boolean(env.RESEND_API_KEY && env.MAIL_FROM),
  };
}

async function verifyTurnstile(request, env, token) {
  const readiness = secretReadiness(env);
  if (!readiness.turnstile || !token) return false;
  const form = new FormData();
  form.set('secret', env.TURNSTILE_SECRET);
  form.set('response', token);
  const remoteIp = request.headers.get('CF-Connecting-IP');
  if (remoteIp) form.set('remoteip', remoteIp);
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    const result = await response.json();
    return result.success === true;
  } catch { return false; }
}

async function sendOtpEmail(env, email, code) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error('EMAIL_NOT_CONFIGURED');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [email],
      subject: 'Kode masuk Anonymous',
      text: `Kode masuk lo: ${code}\n\nKode berlaku 10 menit. Jangan bagikan kode ini ke siapa pun.`,
      html: `<div style="font-family:Arial,sans-serif;color:#eafcff;background:#07111c;padding:28px"><h2>Masuk ke Anonymous</h2><p>Kode masuk lo:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;color:#47e8f5">${code}</div><p>Kode ini berlaku 10 menit. Jangan bagikan ke siapa pun.</p></div>`,
    }),
  });
  if (!response.ok) throw new Error('EMAIL_SEND_FAILED');
}

async function createSession(request, env, user) {
  if (!env.APP_SECRET || env.APP_SECRET.length < 32) throw new Error('APP_SECRET_NOT_CONFIGURED');
  const token = randomToken(32);
  const tokenHash = await hmac(token, env.APP_SECRET);
  await env.DB.prepare(
    `INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,datetime('now','+30 days'))`
  ).bind(tokenHash, user.id).run();
  const csrf = parseCookies(request).anon_csrf || randomToken(24);
  return withCookies(responseJson({ ok: true, user: publicUser(user) }), [
    sessionCookie(request, token),
    cookie('anon_csrf', csrf, request, { maxAge: SESSION_SECONDS, sameSite: 'Lax' }),
  ]);
}

function publicUser(user) {
  return {
    id: user.id,
    alias: user.display_name,
    ageBand: user.age_band,
    ageYears: Number.isInteger(user.age_years) ? user.age_years : null,
    ageLabel: Number.isInteger(user.age_years) ? `${user.age_years} tahun` : (AGE_BANDS[user.age_band] || '—'),
    role: user.role,
  };
}

async function ensureAdmin(user, env) {
  const emails = String(env.ADMIN_EMAILS || '').split(/[;,\s]+/).map(normalizeEmail).filter(Boolean);
  if (!emails.includes(normalizeEmail(user.email)) || user.role === 'admin') return user;
  await env.DB.prepare(`UPDATE users SET role='admin',updated_at=datetime('now') WHERE id=?`).bind(user.id).run();
  return { ...user, role: 'admin' };
}

async function authRegister(request, env) {
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const email = normalizeEmail(body.email);
  const alias = normalizeAlias(body.alias);
  const password = String(body.password || '');
  const ageYears = Number(body.ageYears);
  const ageBand = ageBandForYears(ageYears);
  if (!validEmail(email)) return failure('Email-nya belum bener.');
  if (alias.length < 2) return failure('Nama samaran minimal 2 karakter.');
  if (password.length < 10 || password.length > 128) return failure('Password minimal 10 karakter.');
  if (!ageBand) return failure('Umur harus angka bulat antara 13 dan 120 tahun.');
  if (!secretReadiness(env).appSecret) return failure('APP_SECRET belum dipasang di Worker Secrets.', 503, 'service_not_configured');
  if (!secretReadiness(env).turnstile) return failure('Turnstile belum disetel. Tambahkan TURNSTILE_SECRET dan TURNSTILE_SITE_KEY dulu.', 503, 'anti_bot_not_configured');
  if (!await verifyTurnstile(request, env, body.turnstileToken)) return failure('Verifikasi anti-bot gagal. Coba lagi.', 400, 'turnstile_failed');
  const exists = await env.DB.prepare('SELECT id FROM users WHERE email=? LIMIT 1').bind(email).first();
  if (exists) return failure('Email ini sudah punya akun. Coba masuk.', 409, 'email_exists');
  const id = randomId('usr_');
  const passwordHash = await hashPassword(password);
  const role = String(env.ADMIN_EMAILS || '').split(/[;,\s]+/).map(normalizeEmail).includes(email) ? 'admin' : 'user';
  await env.DB.prepare(
    `INSERT INTO users (id,email,display_name,password_hash,age_band,age_years,role,age_attested_at)
     VALUES (?,?,?,?,?,?,?,datetime('now'))`
  ).bind(id, email, alias, passwordHash, ageBand, ageYears, role).run();
  const user = await env.DB.prepare('SELECT id,email,display_name,age_band,age_years,role,status FROM users WHERE id=?').bind(id).first();
  return createSession(request, env, user);
}

async function authLogin(request, env) {
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');
  if (!validEmail(email) || !password) return failure('Isi email dan password dulu.');
  if (!secretReadiness(env).appSecret) return failure('APP_SECRET belum dipasang di Worker Secrets.', 503, 'service_not_configured');
  if (!secretReadiness(env).turnstile) return failure('Turnstile belum disetel. Tambahkan TURNSTILE_SECRET dan TURNSTILE_SITE_KEY dulu.', 503, 'anti_bot_not_configured');
  if (!await verifyTurnstile(request, env, body.turnstileToken)) return failure('Verifikasi anti-bot gagal. Coba lagi.', 400, 'turnstile_failed');
  const user = await env.DB.prepare('SELECT id,email,display_name,password_hash,age_band,age_years,role,status FROM users WHERE email=? LIMIT 1').bind(email).first();
  if (!user || user.status !== 'active' || !await verifyPassword(password, user.password_hash)) return failure('Email atau password nggak cocok.', 401, 'invalid_credentials');
  const updatedUser = await ensureAdmin(user, env);
  return createSession(request, env, updatedUser);
}

async function otpRequest(request, env) {
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const email = normalizeEmail(body.email);
  if (!validEmail(email)) return failure('Email-nya belum bener.');
  if (!secretReadiness(env).appSecret || !secretReadiness(env).email) return failure('Email OTP belum siap. Isi APP_SECRET, RESEND_API_KEY, dan MAIL_FROM di Worker Secrets.', 503, 'email_not_configured');
  if (!secretReadiness(env).turnstile) return failure('Turnstile belum disetel.', 503, 'anti_bot_not_configured');
  if (!await verifyTurnstile(request, env, body.turnstileToken)) return failure('Verifikasi anti-bot gagal.', 400, 'turnstile_failed');
  const user = await env.DB.prepare('SELECT id FROM users WHERE email=? AND status=\'active\' LIMIT 1').bind(email).first();
  if (!user) return failure('Akun belum ada. Buat akun dulu ya.', 404, 'account_not_found');
  const recent = await env.DB.prepare(`SELECT COUNT(*) AS count FROM otp_tokens WHERE email=? AND created_at > datetime('now','-15 minutes')`).bind(email).first();
  if (Number(recent?.count || 0) >= 3) return failure('Terlalu sering minta kode. Coba lagi 15 menit lagi.', 429, 'otp_rate_limited');
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  const id = randomId('otp_');
  const codeHash = await hmac(`${email}:${code}`, env.APP_SECRET);
  await env.DB.prepare(`INSERT INTO otp_tokens (id,email,code_hash,purpose,expires_at) VALUES (?,?,?,'login',datetime('now','+10 minutes'))`).bind(id, email, codeHash).run();
  try { await sendOtpEmail(env, email, code); }
  catch { return failure('Email OTP gagal dikirim. Cek konfigurasi email Worker.', 502, 'email_send_failed'); }
  return responseJson({ ok: true, message: 'Kode masuk udah dikirim. Cek email lo.' });
}

async function otpVerify(request, env) {
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const email = normalizeEmail(body.email);
  const code = String(body.code || '').replace(/\D/g, '');
  if (!validEmail(email) || !/^\d{6}$/.test(code)) return failure('Email atau kode OTP belum valid.');
  if (!secretReadiness(env).appSecret) return failure('APP_SECRET belum dipasang.', 503, 'service_not_configured');
  const record = await env.DB.prepare(
    `SELECT id,code_hash,attempts FROM otp_tokens WHERE email=? AND purpose='login' AND consumed_at IS NULL AND expires_at > datetime('now') ORDER BY created_at DESC LIMIT 1`
  ).bind(email).first();
  if (!record || Number(record.attempts) >= 5) return failure('Kode udah kedaluwarsa atau terlalu banyak percobaan.', 400, 'otp_expired');
  const expected = await hmac(`${email}:${code}`, env.APP_SECRET);
  if (expected !== record.code_hash) {
    await env.DB.prepare('UPDATE otp_tokens SET attempts=attempts+1 WHERE id=?').bind(record.id).run();
    return failure('Kode OTP nggak cocok.', 400, 'otp_invalid');
  }
  const user = await env.DB.prepare('SELECT id,email,display_name,age_band,age_years,role,status FROM users WHERE email=? AND status=\'active\' LIMIT 1').bind(email).first();
  if (!user) return failure('Akun nggak ditemukan.', 404, 'account_not_found');
  await env.DB.prepare('UPDATE otp_tokens SET consumed_at=datetime(\'now\') WHERE id=?').bind(record.id).run();
  return createSession(request, env, await ensureAdmin(user, env));
}

async function apiSession(request) {
  const cookies = parseCookies(request);
  const csrf = cookies.anon_csrf || randomToken(24);
  const guest = cookies.anon_guest || randomToken(18);
  const headers = [
    cookie('anon_csrf', csrf, request, { maxAge: SESSION_SECONDS }),
    cookie('anon_guest', guest, request, { maxAge: SESSION_SECONDS, httpOnly: true }),
  ];
  return withCookies(responseJson({ ok: true, csrf }), headers);
}

async function roomList(env) {
  return env.DB.prepare(
    `SELECT r.id,r.code,r.name,r.is_public,r.created_at,
      (SELECT COUNT(*) FROM public_messages m WHERE m.room_id=r.id AND m.expires_at > datetime('now')) AS messages
     FROM rooms r WHERE r.is_public=1 ORDER BY CASE WHEN r.code='LOBBY' THEN 0 ELSE 1 END,r.created_at DESC LIMIT 100`
  ).all();
}

async function createRoom(request, env, actor) {
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const name = normalizeText(body.name, 40);
  if (name.length < 3) return failure('Nama ruang minimal 3 karakter.');
  const id = randomId('room_');
  const code = randomCode(8);
  const isPublic = body.isPublic === false ? 0 : 1;
  await env.DB.prepare('INSERT INTO rooms (id,code,name,is_public,created_by) VALUES (?,?,?,?,?)').bind(id, code, name, isPublic, actor.user?.id || null).run();
  return responseJson({ ok: true, room: { id, code, name, isPublic: Boolean(isPublic) } }, 201);
}

async function getRoomByCode(env, code) {
  return env.DB.prepare('SELECT id,code,name,is_public FROM rooms WHERE code=? LIMIT 1').bind(String(code).toUpperCase()).first();
}

async function getRoomMessages(request, env, room, actor) {
  const userId = actor.user?.id || null;
  const result = await env.DB.prepare(
    `SELECT m.id,m.sender_id,m.sender_alias,m.body,m.created_at
     FROM public_messages m
     WHERE m.room_id=? AND m.expires_at > datetime('now')
       AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM blocks b WHERE b.blocker_id=? AND b.blocked_id=m.sender_id))
       AND (? IS NULL OR NOT EXISTS (SELECT 1 FROM mutes u WHERE u.muter_id=? AND u.muted_id=m.sender_id))
     ORDER BY m.created_at DESC LIMIT 80`
  ).bind(room.id, userId, userId, userId, userId).all();
  return responseJson({ ok: true, messages: [...(result.results || [])].reverse() });
}

async function postRoomMessage(request, env, room, actor) {
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const message = normalizeText(body.body, 500);
  if (!message) return failure('Pesannya masih kosong.');
  const alias = actor.user?.display_name || getAlias(request, body);
  const senderKey = actor.user ? `user:${actor.user.id}` : `guest:${actor.guestId}`;
  const last = await env.DB.prepare(
    'SELECT created_at FROM public_messages WHERE room_id=? AND sender_key=? ORDER BY created_at DESC LIMIT 1'
  ).bind(room.id, senderKey).first();
  if (last?.created_at) {
    const delta = await env.DB.prepare("SELECT unixepoch('now') - unixepoch(?) AS seconds").bind(last.created_at).first();
    if (Number(delta?.seconds) < 10) return failure(`Tunggu ${Math.max(1, 10 - Number(delta.seconds))} detik dulu.`, 429, 'cooldown');
  }
  const id = randomId('msg_');
  const row = await env.DB.prepare(
    `INSERT INTO public_messages (id,room_id,sender_key,sender_id,sender_alias,body,expires_at)
     VALUES (?,?,?,?,?,?,datetime('now','+24 hours')) RETURNING id,sender_id,sender_alias,body,created_at`
  ).bind(id, room.id, senderKey, actor.user?.id || null, alias, message).first();
  const hub = env.ROOM_HUB.getByName(room.code);
  await hub.fetch('https://room.internal/broadcast', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'message', message: row }),
  });
  return responseJson({ ok: true, message: row });
}

async function connectRoom(request, env, room, actor) {
  const url = new URL(request.url);
  const alias = actor.user?.display_name || normalizeAlias(url.searchParams.get('alias')) || 'Anon';
  const hub = env.ROOM_HUB.getByName(room.code);
  const target = new URL('https://room.internal/connect');
  target.searchParams.set('alias', alias);
  if (actor.user?.id) target.searchParams.set('userId', actor.user.id);
  return hub.fetch(new Request(target, request));
}

async function completeAccountAge(request, env, user) {
  if (!user) return failure('Masuk dulu buat melengkapi profil.', 401, 'login_required');
  if (Number.isInteger(user.age_years)) return failure('Umur akun sudah pernah disetel.', 409, 'age_already_set');
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const ageYears = Number(body.ageYears);
  const ageBand = ageBandForYears(ageYears);
  if (!ageBand) return failure('Umur harus angka bulat antara 13 dan 120 tahun.');
  await env.DB.prepare("UPDATE users SET age_years=?,age_band=?,age_attested_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND age_years IS NULL")
    .bind(ageYears, ageBand, user.id).run();
  const updated = await env.DB.prepare('SELECT id,email,display_name,age_band,age_years,role,status FROM users WHERE id=?').bind(user.id).first();
  return responseJson({ ok: true, user: publicUser(updated) });
}

async function connectRandom(request, env, user) {
  if (String(env.RANDOM_CHAT_ENABLED || 'false') !== 'true') return failure('Random chat lagi dimatiin dulu.', 503, 'random_disabled');
  if (!user) return failure('Random chat cuma buat akun yang udah masuk.', 401, 'login_required');
  if (!isValidAgeYears(user.age_years) || ageBandForYears(user.age_years) !== user.age_band) {
    return failure('Lengkapi umur akun yang tepat sebelum mulai mencari partner.', 409, 'age_setup_required');
  }
  const url = new URL(request.url);
  const minAge = Number(url.searchParams.get('minAge'));
  const maxAge = Number(url.searchParams.get('maxAge'));
  if (!canChooseTarget(user.age_band, minAge, maxAge)) {
    return failure(user.age_band === 'teen_13_17'
      ? 'Akun 13–17 hanya bisa mencari usia 13–17.'
      : 'Filter Adult harus berada di rentang 18–120 tahun.', 403, 'age_filter_blocked');
  }
  const matchmaker = env.MATCHMAKER.getByName('global');
  const endpoint = new URL('https://match.internal/connect');
  endpoint.searchParams.set('userId', user.id);
  endpoint.searchParams.set('alias', user.display_name);
  endpoint.searchParams.set('ageBand', user.age_band);
  endpoint.searchParams.set('cohort', user.age_band);
  endpoint.searchParams.set('ageYears', String(user.age_years));
  endpoint.searchParams.set('minAge', String(minAge));
  endpoint.searchParams.set('maxAge', String(maxAge));
  endpoint.searchParams.set('hobby', String(url.searchParams.get('hobby') || '').trim().slice(0, 32).toLowerCase());
  return matchmaker.fetch(new Request(endpoint, request));
}

async function createQuestion(request, env, user) {
  if (!user) return failure('Masuk dulu buat bikin pertanyaan.');
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const title = normalizeText(body.title, 120);
  const content = normalizeText(body.body, 4000);
  const category = normalizeText(body.category || 'Umum', 32) || 'Umum';
  if (title.length < 8 || content.length < 15) return failure('Judul minimal 8 karakter dan isi minimal 15 karakter.');
  const id = randomId('q_');
  await env.DB.prepare('INSERT INTO questions (id,owner_id,title,body,category) VALUES (?,?,?,?,?)').bind(id, user.id, title, content, category).run();
  await env.DB.prepare('INSERT INTO notifications (id,user_id,kind,payload_json) VALUES (?,?,?,?)').bind(randomId('ntf_'), user.id, 'question_created', JSON.stringify({ questionId: id, title })).run();
  return responseJson({ ok: true, question: { id, title, body: content, category, createdAt: new Date().toISOString(), answerCount: 0 } }, 201);
}

async function listQuestions(request, env, user) {
  const url = new URL(request.url);
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit') || 30)));
  const rows = await env.DB.prepare(
    `SELECT q.id,q.owner_id,q.title,q.body,q.category,q.created_at,q.updated_at,u.display_name AS alias,
       (SELECT COUNT(*) FROM answers a WHERE a.question_id=q.id AND a.status='published') AS answer_count,
       (SELECT COUNT(*) FROM question_votes v WHERE v.question_id=q.id AND v.value=1) AS upvotes,
       (SELECT COUNT(*) FROM question_votes v WHERE v.question_id=q.id AND v.value=-1) AS downvotes
     FROM questions q JOIN users u ON u.id=q.owner_id WHERE q.status='published'
     ORDER BY q.created_at DESC LIMIT ?`
  ).bind(limit).all();
  return responseJson({ ok: true, questions: rows.results || [] });
}

async function getQuestion(request, env, user, id) {
  const question = await env.DB.prepare(
    `SELECT q.id,q.owner_id,q.title,q.body,q.category,q.created_at,q.updated_at,u.display_name AS alias
     FROM questions q JOIN users u ON u.id=q.owner_id WHERE q.id=? AND q.status='published' LIMIT 1`
  ).bind(id).first();
  if (!question) return failure('Pertanyaan nggak ditemukan.', 404, 'not_found');
  const answers = await env.DB.prepare(
    `SELECT a.id,a.owner_id,a.body,a.created_at,a.updated_at,u.display_name AS alias
     FROM answers a JOIN users u ON u.id=a.owner_id WHERE a.question_id=? AND a.status='published' ORDER BY a.created_at ASC`
  ).bind(id).all();
  return responseJson({ ok: true, question, answers: answers.results || [] });
}

async function answerQuestion(request, env, user, questionId) {
  if (!user) return failure('Masuk dulu buat jawab.');
  const exists = await env.DB.prepare("SELECT id,owner_id,title FROM questions WHERE id=? AND status='published' LIMIT 1").bind(questionId).first();
  if (!exists) return failure('Pertanyaan nggak ditemukan.', 404, 'not_found');
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const content = normalizeText(body.body, 3000);
  if (content.length < 5) return failure('Jawaban minimal 5 karakter.');
  const id = randomId('ans_');
  await env.DB.prepare('INSERT INTO answers (id,question_id,owner_id,body) VALUES (?,?,?,?)').bind(id, questionId, user.id, content).run();
  if (exists.owner_id !== user.id) {
    await env.DB.prepare('INSERT INTO notifications (id,user_id,kind,payload_json) VALUES (?,?,?,?)').bind(randomId('ntf_'), exists.owner_id, 'new_answer', JSON.stringify({ questionId, answerId: id, title: exists.title })).run();
  }
  return responseJson({ ok: true, answer: { id, question_id: questionId, owner_id: user.id, body: content, alias: user.display_name } }, 201);
}

async function editQuestion(request, env, user, questionId) {
  if (!user) return failure('Masuk dulu.');
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const title = normalizeText(body.title, 120);
  const content = normalizeText(body.body, 4000);
  const updated = await env.DB.prepare(
    `UPDATE questions SET title=?,body=?,updated_at=datetime('now') WHERE id=? AND owner_id=? AND status='published'`
  ).bind(title, content, questionId, user.id).run();
  if (!updated.meta?.changes) return failure('Pertanyaan nggak ada atau bukan punya lo.', 404, 'not_found');
  return responseJson({ ok: true });
}

async function deleteQuestion(env, user, questionId) {
  if (!user) return failure('Masuk dulu.');
  const updated = await env.DB.prepare("UPDATE questions SET status='deleted',updated_at=datetime('now') WHERE id=? AND owner_id=? AND status='published'").bind(questionId, user.id).run();
  if (!updated.meta?.changes) return failure('Pertanyaan nggak ada atau bukan punya lo.', 404, 'not_found');
  return responseJson({ ok: true });
}

async function moderateAnswer(request, env, user, answerId, method) {
  if (!user) return failure('Masuk dulu.');
  if (method === 'DELETE') {
    const result = await env.DB.prepare("UPDATE answers SET status='deleted',updated_at=datetime('now') WHERE id=? AND owner_id=?").bind(answerId, user.id).run();
    if (!result.meta?.changes) return failure('Jawaban nggak ada atau bukan punya lo.', 404, 'not_found');
    return responseJson({ ok: true });
  }
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const content = normalizeText(body.body, 3000);
  if (content.length < 5) return failure('Jawaban minimal 5 karakter.');
  const result = await env.DB.prepare("UPDATE answers SET body=?,updated_at=datetime('now') WHERE id=? AND owner_id=? AND status='published'").bind(content, answerId, user.id).run();
  if (!result.meta?.changes) return failure('Jawaban nggak ada atau bukan punya lo.', 404, 'not_found');
  return responseJson({ ok: true });
}

async function setVote(request, env, user, questionId) {
  if (!user) return failure('Masuk dulu buat vote.');
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const value = Number(body.value);
  if (![1, -1, 0].includes(value)) return failure('Vote nggak valid.');
  if (value === 0) {
    await env.DB.prepare('DELETE FROM question_votes WHERE question_id=? AND user_id=?').bind(questionId, user.id).run();
  } else {
    await env.DB.prepare('INSERT INTO question_votes (question_id,user_id,value) VALUES (?,?,?) ON CONFLICT(question_id,user_id) DO UPDATE SET value=excluded.value').bind(questionId, user.id, value).run();
  }
  return responseJson({ ok: true });
}

async function toggleBookmark(env, user, questionId) {
  if (!user) return failure('Masuk dulu buat simpan pertanyaan.');
  const exists = await env.DB.prepare('SELECT 1 AS yes FROM bookmarks WHERE question_id=? AND user_id=?').bind(questionId, user.id).first();
  if (exists) await env.DB.prepare('DELETE FROM bookmarks WHERE question_id=? AND user_id=?').bind(questionId, user.id).run();
  else await env.DB.prepare('INSERT INTO bookmarks (question_id,user_id) VALUES (?,?)').bind(questionId, user.id).run();
  return responseJson({ ok: true, saved: !exists });
}

async function blockUser(env, user, targetId, table = 'blocks') {
  if (!user) return failure('Masuk dulu buat pakai fitur ini.');
  if (user.id === targetId) return failure('Nggak bisa pakai aksi ke akun sendiri.');
  const [left, right] = table === 'blocks' ? ['blocker_id', 'blocked_id'] : ['muter_id', 'muted_id'];
  await env.DB.prepare(`INSERT OR IGNORE INTO ${table} (${left},${right}) VALUES (?,?)`).bind(user.id, targetId).run();
  return responseJson({ ok: true });
}

async function unblockUser(env, user, targetId, table = 'blocks') {
  if (!user) return failure('Masuk dulu.');
  const [left, right] = table === 'blocks' ? ['blocker_id', 'blocked_id'] : ['muter_id', 'muted_id'];
  await env.DB.prepare(`DELETE FROM ${table} WHERE ${left}=? AND ${right}=?`).bind(user.id, targetId).run();
  return responseJson({ ok: true });
}

async function createReport(request, env, user) {
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const targetType = String(body.targetType || 'user');
  const targetId = normalizeText(body.targetId, 100);
  const targetUserId = normalizeText(body.targetUserId, 100) || null;
  const reason = normalizeText(body.reason, 48);
  const details = normalizeText(body.details, 1000);
  if (!['user', 'message', 'question', 'answer', 'random_session'].includes(targetType) || !targetId || !reason) return failure('Laporan belum lengkap.');
  const id = randomId('rep_');
  await env.DB.prepare('INSERT INTO reports (id,reporter_id,target_type,target_id,target_user_id,reason,details) VALUES (?,?,?,?,?,?,?)').bind(id, user?.id || null, targetType, targetId, targetUserId, reason, details).run();
  return responseJson({ ok: true, message: 'Laporan udah masuk. Makasih udah bantu jaga ruang ini.' }, 201);
}

async function notifications(env, user) {
  if (!user) return failure('Masuk dulu buat lihat aktivitas.');
  const rows = await env.DB.prepare('SELECT id,kind,payload_json,read_at,created_at FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50').bind(user.id).all();
  return responseJson({ ok: true, notifications: (rows.results || []).map(row => ({ ...row, payload: JSON.parse(row.payload_json || '{}') })) });
}

async function adminReports(env, user) {
  if (!user || user.role !== 'admin') return failure('Bagian ini khusus admin.', 403, 'forbidden');
  const rows = await env.DB.prepare(
    `SELECT r.*,u.display_name AS reporter_alias,t.display_name AS target_alias
     FROM reports r LEFT JOIN users u ON u.id=r.reporter_id LEFT JOIN users t ON t.id=r.target_user_id
     ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END,r.created_at DESC LIMIT 100`
  ).all();
  return responseJson({ ok: true, reports: rows.results || [] });
}

async function adminUpdateReport(request, env, user, reportId) {
  if (!user || user.role !== 'admin') return failure('Bagian ini khusus admin.', 403, 'forbidden');
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const status = String(body.status || '');
  if (!['reviewing', 'actioned', 'dismissed'].includes(status)) return failure('Status laporan nggak valid.');
  await env.DB.prepare("UPDATE reports SET status=?,reviewed_by=?,reviewed_at=datetime('now') WHERE id=?").bind(status, user.id, reportId).run();
  await env.DB.prepare('INSERT INTO audit_logs (id,actor_id,action,target_type,target_id,metadata_json) VALUES (?,?,?,?,?,?)').bind(randomId('aud_'), user.id, 'report.update', 'report', reportId, JSON.stringify({ status })).run();
  return responseJson({ ok: true });
}

async function adminSuspend(request, env, user, targetId) {
  if (!user || user.role !== 'admin') return failure('Bagian ini khusus admin.', 403, 'forbidden');
  if (targetId === user.id) return failure('Admin nggak bisa suspend akun sendiri.');
  const body = await bodyOf(request);
  if (body.__error) return failure(body.__error);
  const status = body.suspended === false ? 'active' : 'suspended';
  await env.DB.prepare('UPDATE users SET status=?,updated_at=datetime(\'now\') WHERE id=?').bind(status, targetId).run();
  await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(targetId).run();
  await env.DB.prepare('INSERT INTO audit_logs (id,actor_id,action,target_type,target_id,metadata_json) VALUES (?,?,?,?,?,?)').bind(randomId('aud_'), user.id, 'user.status', 'user', targetId, JSON.stringify({ status })).run();
  return responseJson({ ok: true, status });
}

async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  if (method === 'GET' && path === '/api/health') {
    const readiness = secretReadiness(env);
    let database = false;
    try { await env.DB.prepare('SELECT 1 AS ok').first(); database = true; } catch { database = false; }
    return responseJson({ ok: true, service: 'private', database, configured: readiness, now: new Date().toISOString() });
  }
  if (method === 'GET' && path === '/api/config') {
    return responseJson({ ok: true, turnstileSiteKey: env.TURNSTILE_SITE_KEY || null, randomChatEnabled: String(env.RANDOM_CHAT_ENABLED || 'false') === 'true' });
  }
  if (method === 'GET' && path === '/api/session') return apiSession(request);

  const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (mutation && (!isSameOrigin(request) || !csrfValid(request))) return failure('Permintaan ditolak. Refresh halaman lalu coba lagi.', 403, 'csrf_failed');

  if (method === 'POST' && path === '/api/auth/register') return authRegister(request, env);
  if (method === 'POST' && path === '/api/auth/login') return authLogin(request, env);
  if (method === 'POST' && path === '/api/auth/otp/request') return otpRequest(request, env);
  if (method === 'POST' && path === '/api/auth/otp/verify') return otpVerify(request, env);
  if (method === 'POST' && path === '/api/auth/logout') {
    const token = parseCookies(request).anon_session;
    if (token && env.APP_SECRET) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await hmac(token, env.APP_SECRET)).run();
    return withCookies(responseJson({ ok: true }), [sessionCookie(request, '', 0)]);
  }

  const user = await currentUser(request, env);
  const guestId = getGuestId(request);
  const actor = { user, guestId };
  if (user && user.role === 'admin') await ensureAdmin(user, env);
  if (method === 'GET' && path === '/api/me') {
    return responseJson({ ok: true, user: user ? publicUser(user) : null, guest: !user, randomChatEnabled: String(env.RANDOM_CHAT_ENABLED || 'false') === 'true' });
  }
  if (method === 'POST' && path === '/api/me/age') return completeAccountAge(request, env, user);

  if (path === '/api/rooms' && method === 'GET') return roomList(env).then(result => responseJson({ ok: true, rooms: result.results || [] }));
  if (path === '/api/rooms' && method === 'POST') return createRoom(request, env, actor);
  const roomPath = path.match(/^\/api\/rooms\/([A-Z0-9_-]+)(?:\/(messages|socket))?$/i);
  if (roomPath) {
    const room = await getRoomByCode(env, roomPath[1]);
    if (!room) return failure('Ruang nggak ditemukan.', 404, 'room_not_found');
    if (!room.is_public && !user) return failure('Ruang ini butuh akun.', 401, 'login_required');
    if (roomPath[2] === 'socket' && method === 'GET') {
      if (request.headers.get('origin') !== new URL(request.url).origin) return failure('Origin WebSocket nggak valid.', 403, 'origin_rejected');
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return failure('WebSocket dibutuhkan.', 426, 'upgrade_required');
      return connectRoom(request, env, room, actor);
    }
    if (roomPath[2] === 'messages' && method === 'GET') return getRoomMessages(request, env, room, actor);
    if (roomPath[2] === 'messages' && method === 'POST') return postRoomMessage(request, env, room, actor);
    if (!roomPath[2] && method === 'GET') return responseJson({ ok: true, room });
  }

  if (path === '/api/random/socket' && method === 'GET') {
    if (request.headers.get('origin') !== new URL(request.url).origin) return failure('Origin WebSocket nggak valid.', 403, 'origin_rejected');
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return failure('WebSocket dibutuhkan.', 426, 'upgrade_required');
    return connectRandom(request, env, user);
  }

  if (path === '/api/questions' && method === 'GET') return listQuestions(request, env, user);
  if (path === '/api/questions' && method === 'POST') return createQuestion(request, env, user);
  const questionPath = path.match(/^\/api\/questions\/([\w-]+)(?:\/(answers|vote|bookmark))?$/);
  if (questionPath) {
    const [, questionId, action] = questionPath;
    if (!action && method === 'GET') return getQuestion(request, env, user, questionId);
    if (!action && method === 'PATCH') return editQuestion(request, env, user, questionId);
    if (!action && method === 'DELETE') return deleteQuestion(env, user, questionId);
    if (action === 'answers' && method === 'POST') return answerQuestion(request, env, user, questionId);
    if (action === 'vote' && method === 'POST') return setVote(request, env, user, questionId);
    if (action === 'bookmark' && method === 'POST') return toggleBookmark(env, user, questionId);
  }
  const answerPath = path.match(/^\/api\/answers\/([\w-]+)$/);
  if (answerPath && ['PATCH', 'DELETE'].includes(method)) return moderateAnswer(request, env, user, answerPath[1], method);

  const blockPath = path.match(/^\/api\/(blocks|mutes)\/([\w-]+)$/);
  if (blockPath) {
    const table = blockPath[1] === 'blocks' ? 'blocks' : 'mutes';
    if (method === 'POST') return blockUser(env, user, blockPath[2], table);
    if (method === 'DELETE') return unblockUser(env, user, blockPath[2], table);
  }
  if (path === '/api/blocks' && method === 'GET') {
    if (!user) return failure('Masuk dulu.');
    const rows = await env.DB.prepare('SELECT b.blocked_id AS userId,u.display_name AS alias,b.created_at FROM blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=? ORDER BY b.created_at DESC').bind(user.id).all();
    return responseJson({ ok: true, blocks: rows.results || [] });
  }
  if (path === '/api/reports' && method === 'POST') return createReport(request, env, user);
  if (path === '/api/notifications' && method === 'GET') return notifications(env, user);
  const notifRead = path.match(/^\/api\/notifications\/([\w-]+)\/read$/);
  if (notifRead && method === 'POST' && user) {
    await env.DB.prepare("UPDATE notifications SET read_at=datetime('now') WHERE id=? AND user_id=?").bind(notifRead[1], user.id).run();
    return responseJson({ ok: true });
  }
  if (path === '/api/admin/reports' && method === 'GET') return adminReports(env, user);
  const reportAdminPath = path.match(/^\/api\/admin\/reports\/([\w-]+)$/);
  if (reportAdminPath && method === 'PATCH') return adminUpdateReport(request, env, user, reportAdminPath[1]);
  const suspendPath = path.match(/^\/api\/admin\/users\/([\w-]+)\/suspend$/);
  if (suspendPath && method === 'POST') return adminSuspend(request, env, user, suspendPath[1]);

  return failure('Route API nggak ditemukan.', 404, 'not_found');
}

function securityHeaders(response, pathname) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(safeHeaders())) headers.set(key, value);
  if (pathname === '/' || pathname.endsWith('.html')) {
    headers.set('content-security-policy', "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; connect-src 'self' wss: https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/api/')) {
        const response = await handleApi(request, env, ctx);
        return securityHeaders(response, url.pathname);
      }
      if (url.pathname === '/ws' || url.pathname === '/api') return failure('Route nggak ditemukan.', 404, 'not_found');
      const assets = await env.ASSETS.fetch(request);
      if (assets.status !== 404) return securityHeaders(assets, url.pathname);
      const fallback = await env.ASSETS.fetch(new Request(new URL('/', request.url), request));
      return securityHeaders(fallback, '/');
    } catch (error) {
      const message = String(error?.message || 'Unexpected error');
      const safeMessage = env.APP_ENV === 'development' ? message : 'Ada error di server. Coba lagi sebentar.';
      return securityHeaders(failure(safeMessage, 500, 'internal_error'), new URL(request.url).pathname);
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(Promise.all([
      env.DB.prepare("DELETE FROM public_messages WHERE expires_at <= datetime('now')").run(),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run(),
      env.DB.prepare("DELETE FROM otp_tokens WHERE expires_at <= datetime('now') OR consumed_at IS NOT NULL").run(),
      env.DB.prepare("DELETE FROM notifications WHERE created_at < datetime('now','-90 days')").run(),
    ]));
  },
};
