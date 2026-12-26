import { DurableObject } from 'cloudflare:workers';
import { normalizeText, isSameSafeCohort, canChooseTarget, canPairAgeTargets, ageBandForYears, isValidAgeYears } from './core.js';

function wsJson(socket, payload) {
  try { socket.send(JSON.stringify(payload)); } catch { /* socket already closed */ }
}

function pairSockets(state, matchId) {
  return state.getWebSockets().filter(socket => {
    try { return socket.deserializeAttachment()?.matchId === matchId; } catch { return false; }
  });
}

export class RoomHub extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/broadcast' && request.method === 'POST') {
      const event = await request.json();
      await this.broadcast(event);
      return Response.json({ ok: true });
    }
    if (url.pathname !== '/connect' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Not found', { status: 404 });
    }

    if (this.ctx.getWebSockets('room').length >= 500) return new Response('Room lagi penuh. Coba ruang lain.', { status: 429 });

    const alias = String(url.searchParams.get('alias') || 'Guest').slice(0, 24);
    const userId = url.searchParams.get('userId') || null;
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, ['room']);
    server.serializeAttachment({ alias, userId, connectedAt: Date.now() });
    wsJson(server, { type: 'ready', online: this.ctx.getWebSockets('room').length });
    this.broadcast({ type: 'presence', online: this.ctx.getWebSockets('room').length });
    return new Response(null, { status: 101, webSocket: client });
  }

  async broadcast(event) {
    const payload = JSON.stringify(event);
    const senderId = event?.message?.sender_id || null;
    const sockets = this.ctx.getWebSockets('room');
    let hiddenRecipients = new Set();
    if (senderId) {
      // One indexed D1 lookup per message, rather than one query per connected user.
      const rows = await this.env.DB.prepare(
        'SELECT blocker_id AS user_id FROM blocks WHERE blocked_id=? UNION SELECT muter_id AS user_id FROM mutes WHERE muted_id=?'
      ).bind(senderId, senderId).all();
      hiddenRecipients = new Set((rows.results || []).map(row => row.user_id));
    }
    for (const socket of sockets) {
      try {
        const recipient = socket.deserializeAttachment()?.userId || null;
        if (senderId && recipient && recipient !== senderId && hiddenRecipients.has(recipient)) continue;
        socket.send(payload);
      } catch { /* closed socket */ }
    }
  }

  async webSocketMessage(socket, message) {
    if (message === 'ping') wsJson(socket, { type: 'pong', at: Date.now() });
  }

  async webSocketClose() {
    await this.broadcast({ type: 'presence', online: Math.max(0, this.ctx.getWebSockets('room').length) });
  }

  async webSocketError() {
    await this.broadcast({ type: 'presence', online: Math.max(0, this.ctx.getWebSockets('room').length) });
  }
}

export class RandomMatchmaker extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/connect' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Not found', { status: 404 });
    }
    if (this.ctx.getWebSockets('waiting').length >= 1000) return new Response('Antrean lagi penuh. Coba lagi sebentar.', { status: 429 });
    const profile = {
      userId: url.searchParams.get('userId'),
      alias: String(url.searchParams.get('alias') || 'Anon').slice(0, 24),
      ageBand: url.searchParams.get('ageBand'),
      ageYears: Number(url.searchParams.get('ageYears')),
      minAge: Number(url.searchParams.get('minAge')),
      maxAge: Number(url.searchParams.get('maxAge')),
      genderPreference: url.searchParams.get('gender') || '',
      hobby: String(url.searchParams.get('hobby') || '').slice(0, 32).toLowerCase(),
      joinedAt: Date.now(),
      status: 'waiting',
      matchId: null,
      partnerId: null,
      lastSentAt: 0,
    };
    if (!profile.userId || !isValidAgeYears(profile.ageYears) ||
        ageBandForYears(profile.ageYears) !== profile.ageBand ||
        !isSameSafeCohort(profile.ageBand, url.searchParams.get('cohort')) ||
        !canChooseTarget(profile.ageBand, profile.minAge, profile.maxAge)) {
      return new Response('Invalid match profile', { status: 403 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server, ['waiting']);
    server.serializeAttachment(profile);
    wsJson(server, { type: 'searching', message: 'Lagi nyari partner...' });
    await this.tryMatch(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async tryMatch(socket) {
    const mine = socket.deserializeAttachment();
    if (!mine || mine.status !== 'waiting') return;
    const candidates = this.ctx.getWebSockets('waiting');
    for (const candidate of candidates) {
      if (candidate === socket) continue;
      let other;
      try { other = candidate.deserializeAttachment(); } catch { continue; }
      if (!other || other.status !== 'waiting' || other.userId === mine.userId) continue;
      // Reserve both sockets before awaiting D1 so two concurrent arrivals cannot claim them.
      if (!canPairAgeTargets(
        mine.ageBand, mine.minAge, mine.maxAge,
        other.ageBand, other.minAge, other.maxAge,
        mine.ageYears, other.ageYears
      )) continue;
      if (mine.hobby !== other.hobby) continue;
      const reservedMine = { ...mine, status: 'matching' };
      const reservedOther = { ...other, status: 'matching' };
      socket.serializeAttachment(reservedMine);
      candidate.serializeAttachment(reservedOther);
      let blocked = true;
      try { blocked = await this.isBlocked(mine.userId, other.userId); }
      catch {
        socket.serializeAttachment(mine);
        candidate.serializeAttachment(other);
        wsJson(socket, { type: 'error', message: 'Server matchmaking lagi bermasalah. Coba lagi.' });
        continue;
      }
      if (blocked) {
        socket.serializeAttachment(mine);
        candidate.serializeAttachment(other);
        continue;
      }

      const matchId = crypto.randomUUID();
      const mineNext = { ...mine, status: 'matched', matchId, partnerId: other.userId };
      const otherNext = { ...other, status: 'matched', matchId, partnerId: mine.userId };
      socket.serializeAttachment(mineNext);
      candidate.serializeAttachment(otherNext);
      wsJson(socket, { type: 'matched', matchId, partnerId: other.userId, partnerAlias: other.alias, partnerAge: `${other.ageYears} tahun` });
      wsJson(candidate, { type: 'matched', matchId, partnerId: mine.userId, partnerAlias: mine.alias, partnerAge: `${mine.ageYears} tahun` });
      return;
    }
  }

  async isBlocked(a, b) {
    if (!this.env.DB) return true;
    const row = await this.env.DB.prepare(
      'SELECT 1 AS blocked FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1'
    ).bind(a, b, b, a).first();
    return Boolean(row);
  }

  async webSocketMessage(socket, raw) {
    let payload;
    try { payload = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); }
    catch { wsJson(socket, { type: 'error', message: 'Pesan nggak kebaca.' }); return; }

    const profile = socket.deserializeAttachment();
    if (!profile) return;
    if (payload.type === 'cancel' || payload.type === 'stop') {
      await this.endMatch(socket, 'cancelled');
      return;
    }
    if (payload.type === 'skip') {
      await this.endMatch(socket, 'skipped');
      return;
    }
    if (payload.type !== 'message' || profile.status !== 'matched') return;

    const body = normalizeText(payload.body, 500);
    if (!body) return;
    if (Date.now() - Number(profile.lastSentAt || 0) < 800) {
      wsJson(socket, { type: 'cooldown', retryAfter: 800 - (Date.now() - Number(profile.lastSentAt || 0)) });
      return;
    }
    profile.lastSentAt = Date.now();
    socket.serializeAttachment(profile);
    const peers = pairSockets(this.ctx, profile.matchId);
    const partner = peers.find(item => item !== socket);
    if (!partner) { wsJson(socket, { type: 'partner_left' }); return; }
    wsJson(partner, { type: 'message', body, senderAlias: profile.alias, at: Date.now() });
    wsJson(socket, { type: 'sent', at: Date.now() });
  }

  async endMatch(socket, reason) {
    const profile = socket.deserializeAttachment();
    if (profile?.matchId) {
      const peers = pairSockets(this.ctx, profile.matchId);
      for (const peer of peers) {
        if (peer !== socket) {
          wsJson(peer, { type: 'partner_left', reason });
          try { peer.close(4001, 'Partner left'); } catch { /* closed */ }
        }
      }
    }
    wsJson(socket, { type: 'ended', reason });
    try { socket.close(4000, 'Session ended'); } catch { /* closed */ }
  }

  async webSocketClose(socket) {
    const profile = socket.deserializeAttachment();
    if (!profile?.matchId) return;
    const peers = pairSockets(this.ctx, profile.matchId);
    for (const peer of peers) {
      if (peer !== socket) {
        wsJson(peer, { type: 'partner_left' });
        try { peer.close(4001, 'Partner left'); } catch { /* closed */ }
      }
    }
  }

  async webSocketError(socket) {
    await this.webSocketClose(socket);
  }
}
