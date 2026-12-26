(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = {
    csrf: '', user: null, config: null, room: null, roomSocket: null,
    randomSocket: null, randomState: 'idle', partnerId: null,
    cooldownUntil: 0, cooldownTimer: null, cooldownTick: null,
    renderedMessages: new Set(), qnaCurrent: null, captcha: {}, captchaReady: false,
  };

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const fmtTime = value => {
    const d = new Date(String(value || '').replace(' ', 'T') + (String(value || '').includes('Z') ? '' : 'Z'));
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('id-ID', {hour:'2-digit',minute:'2-digit'});
  };
  const toast = (message, type = '') => {
    const node = document.createElement('div');
    node.className = `toast ${type}`.trim();
    node.textContent = message;
    $('#toastRegion').append(node);
    setTimeout(() => node.remove(), 3800);
  };
  const api = async (path, options = {}) => {
    const headers = new Headers(options.headers || {});
    headers.set('accept', 'application/json');
    if (options.body !== undefined) headers.set('content-type', 'application/json');
    if (!['GET','HEAD'].includes((options.method || 'GET').toUpperCase()) && state.csrf) headers.set('x-csrf-token', state.csrf);
    const response = await fetch(path, {...options, headers, credentials:'same-origin', body: options.body === undefined ? undefined : JSON.stringify(options.body)});
    const data = await response.json().catch(() => ({ok:false,error:{message:'Balasan server nggak kebaca.'}}));
    if (!response.ok || data.ok === false) {
      const error = new Error(data.error?.message || data.message || `Request gagal (${response.status})`);
      error.status = response.status; error.code = data.error?.code;
      throw error;
    }
    return data;
  };
  const wsUrl = path => `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${path}`;
  const setView = name => {
    const allowed = ['public','random','qna','activity','account'];
    const view = allowed.includes(name) ? name : 'public';
    $$('.view').forEach(el => el.classList.toggle('active', el.id === `view-${view}`));
    $$('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === view));
    if (view === 'qna') loadQuestions();
    if (view === 'activity') loadActivity();
    if (view === 'account') updateAccountPanel();
    if (view === 'public') setTimeout(() => scrollMessages($('#roomMessages')), 60);
    history.replaceState(null, '', `#${view}`);
  };
  const scrollMessages = node => { if (node) node.scrollTop = node.scrollHeight; };
  const switchAuth = name => {
    $$('.auth-tab').forEach(el => el.classList.toggle('active', el.dataset.auth === name));
    ['login','register','otp'].forEach(key => { $(`#${key}Form`).hidden = key !== name; });
    $('#authFeedback').textContent = '';
    $('#authFeedback').className = 'auth-feedback';
  };
  const authFeedback = (message, type = '') => {
    $('#authFeedback').textContent = message;
    $('#authFeedback').className = `auth-feedback ${type}`.trim();
  };
  const setUser = user => {
    state.user = user || null;
    $('#profileLabel').textContent = user?.alias || 'Guest';
    $('#avatarInitial').textContent = (user?.alias || 'A').slice(0,1).toUpperCase();
    $('#accountGreeting').textContent = user ? user.alias : 'Masih jadi Guest';
    $('#accountDescription').textContent = user ? `Akun ${user.ageLabel || ''}. Email tetap privat dan nggak ditampilin ke pengguna lain.` : 'Masuk atau bikin akun buat nyimpen QnA, blokir lintas perangkat, dan pakai random chat.';
    $('#logoutButton').hidden = !user;
    $('#randomLoginHint').textContent = user ? `Masuk sebagai ${user.alias}. Tinggal atur umur yang mau ditemui.` : 'Masuk akun dulu buat mulai cari partner.';
    updateAgeOptions();
    updateAccountPanel();
  };
  const updateAccountPanel = () => {
    $('#accountForms').hidden = Boolean(state.user);
    $('#logoutButton').hidden = !state.user;
    $('#completeAgeForm').hidden = !state.user || Number.isInteger(state.user.ageYears);
    if (state.user) $('#accountDescription').textContent = `Email tetap privat. Umur akun: ${state.user.ageLabel || 'belum diisi'}.`;
  };

  // Turnstile widgets are rendered only after the public site key is available.
  const turnstileToken = form => {
    const id = state.captcha[form];
    try { return id && window.turnstile ? window.turnstile.getResponse(id) : ''; } catch { return ''; }
  };
  const renderCaptcha = () => {
    const siteKey = state.config?.turnstileSiteKey;
    if (!siteKey || !window.turnstile || state.captchaReady) return;
    ['login','register','otp'].forEach(key => {
      const host = $(`#${key}Captcha`);
      if (!host || state.captcha[key]) return;
      host.innerHTML = '';
      state.captcha[key] = window.turnstile.render(host, {sitekey:siteKey, theme:'dark', callback:() => {}, 'expired-callback':() => {}});
    });
    state.captchaReady = true;
  };

  const ageRangeLabel = (min, max) => min === max ? `${min} tahun` : `${min}–${max} tahun`;
  const updateAgeOptions = () => {
    const minInput = $('#targetMinAge');
    const maxInput = $('#targetMaxAge');
    if (!minInput || !maxInput) return;
    const teen = state.user?.ageBand === 'teen_13_17';
    minInput.disabled = teen;
    maxInput.disabled = teen;
    if (teen) {
      minInput.value = '13';
      maxInput.value = '17';
      minInput.min = '13';
      maxInput.min = '17';
      minInput.max = '17';
      maxInput.max = '17';
      $('#ageFilterHelp').textContent = 'Akun Juvenile hanya mencari partner usia 13–17. Start Match tetap tersedia.';
    } else {
      minInput.min = '18';
      maxInput.min = '18';
      minInput.max = '120';
      maxInput.max = '120';
      if (Number(minInput.value) < 18) minInput.value = '18';
      if (Number(maxInput.value) < 18) maxInput.value = '120';
      $('#ageFilterHelp').textContent = state.user?.ageBand?.startsWith('adult_')
        ? 'Adult bisa mengatur umur sendiri, misalnya 40–40 atau 40–66. Target hanya 18+.'
        : 'Masuk dulu untuk mulai mencari. Filter Adult 18+ dan Juvenile 13–17 selalu dipisah.';
    }
  };

  // Global rooms and the fixed composer.
  const renderRoomList = rooms => {
    const host = $('#roomList');
    host.innerHTML = rooms.map(room => `<button class="room-item ${state.room?.code === room.code ? 'active' : ''}" data-room="${escapeHtml(room.code)}"><span class="room-symbol">⌁</span><span class="room-info"><b>${escapeHtml(room.name)}</b><small>Kode ${escapeHtml(room.code)}</small></span><span class="room-arrow">↗</span></button>`).join('') || '<p class="muted-copy">Belum ada ruang publik.</p>';
  };
  const loadRooms = async () => {
    try { const data = await api('/api/rooms'); renderRoomList(data.rooms || []); }
    catch (err) { $('#roomList').innerHTML = `<p class="muted-copy">${escapeHtml(err.message)}</p>`; }
  };
  const showMessage = (host, message, mine = false, random = false) => {
    if (!message) return;
    const id = message.id || `${message.at || Date.now()}-${message.senderAlias || ''}-${message.body || ''}`;
    const key = `${random ? 'r' : 'p'}:${id}`;
    if (state.renderedMessages.has(key)) return;
    state.renderedMessages.add(key);
    if (state.renderedMessages.size > 500) state.renderedMessages.clear();
    const row = document.createElement('div'); row.className = `message-row ${mine ? 'mine' : ''}`;
    const alias = message.sender_alias || message.senderAlias || (mine ? state.user?.alias : 'Anon') || 'Anon';
    const body = document.createElement('div'); body.className = 'message-content';
    const meta = document.createElement('div'); meta.className = 'message-meta';
    const strong = document.createElement('b'); strong.textContent = mine ? 'Lo' : alias;
    const time = document.createElement('span'); time.textContent = fmtTime(message.created_at || message.at) || 'baru';
    meta.append(strong,time);
    const bubble = document.createElement('div'); bubble.className='message-bubble'; bubble.textContent = message.body || '';
    body.append(meta,bubble);
    const avatar = document.createElement('span'); avatar.className='message-avatar'; avatar.textContent=(alias || 'A').slice(0,1).toUpperCase();
    if (mine) row.append(body,avatar); else row.append(avatar,body);
    const senderId = message.sender_id || message.senderId || '';
    if (!mine && (senderId || message.id) && !random) {
      const tools = document.createElement('div'); tools.className = 'message-tools';
      if (senderId && state.user?.id !== senderId) {
        const block = document.createElement('button'); block.type='button'; block.textContent='Block'; block.dataset.messageBlock=senderId; tools.append(block);
        const mute = document.createElement('button'); mute.type='button'; mute.textContent='Bisu'; mute.dataset.messageMute=senderId; tools.append(mute);
      }
      if (message.id) { const report=document.createElement('button'); report.type='button'; report.textContent='Report'; report.dataset.messageReport=message.id; report.dataset.messageUser=senderId; tools.append(report); }
      if (tools.childElementCount) body.append(tools);
    }
    host.append(row); scrollMessages(host);
  };
  const roomSocketClose = () => { try { state.roomSocket?.close(); } catch {} state.roomSocket = null; };
  const joinRoom = async code => {
    const target = String(code || 'LOBBY').trim().toUpperCase();
    if (!target) return;
    roomSocketClose(); state.renderedMessages.clear();
    try {
      const roomData = await api(`/api/rooms/${encodeURIComponent(target)}`);
      state.room = roomData.room;
      $('#roomTitle').textContent = state.room.name;
      $('#roomCode').textContent = state.room.code;
      $('#roomStatus').textContent = 'Nyambungin...';
      $('#roomOnline').textContent = '— online';
      $('#roomStatusLed').classList.remove('live');
      $('#roomMessages').innerHTML = '<div class="empty-state"><b>Lagi buka ruang...</b><p>Sebentar ya.</p></div>';
      const historyData = await api(`/api/rooms/${encodeURIComponent(target)}/messages`);
      $('#roomMessages').innerHTML = '';
      (historyData.messages || []).forEach(item => showMessage($('#roomMessages'), item, (item.sender_id && item.sender_id === state.user?.id) || (!item.sender_id && item.sender_alias === localStorage.getItem('anon_alias'))));
      if (!(historyData.messages || []).length) $('#roomMessages').innerHTML = '<div class="empty-state"><span class="empty-orbit">◌</span><b>Belum ada yang ngobrol.</b><p>Sapa duluan, siapa tahu nyambung.</p></div>';
      const alias = localStorage.getItem('anon_alias') || `Anon-${Math.floor(1000 + Math.random()*9000)}`;
      localStorage.setItem('anon_alias', alias);
      const socket = new WebSocket(wsUrl(`/api/rooms/${encodeURIComponent(target)}/socket?alias=${encodeURIComponent(alias)}`));
      state.roomSocket = socket;
      socket.addEventListener('open', () => { $('#roomStatus').textContent='Terhubung'; $('#roomStatusLed').classList.add('live'); $('#globalStatus').textContent='Terhubung'; });
      socket.addEventListener('message', event => {
        let data; try { data = JSON.parse(event.data); } catch { return; }
        if (data.type === 'ready') $('#roomOnline').textContent = `${data.online || 1} online`;
        if (data.type === 'presence') $('#roomOnline').textContent = `${data.online || 0} online`;
        if (data.type === 'message') showMessage($('#roomMessages'), data.message, data.message?.sender_id && data.message.sender_id === state.user?.id);
      });
      socket.addEventListener('close', () => { if (state.roomSocket === socket) { $('#roomStatus').textContent='Terputus'; $('#roomStatusLed').classList.remove('live'); $('#globalStatus').textContent='Koneksi putus'; } });
      socket.addEventListener('error', () => { $('#roomStatus').textContent='Koneksi bermasalah'; });
      renderActiveRoom();
    } catch (err) { toast(err.message,'error'); }
  };
  const renderActiveRoom = () => $$('.room-item').forEach(el => el.classList.toggle('active',el.dataset.room === state.room?.code));
  const startCooldown = seconds => {
    clearInterval(state.cooldownTimer); clearInterval(state.cooldownTick);
    state.cooldownUntil = Date.now() + Math.max(0, seconds) * 1000;
    const label = $('#roomCooldown'); const button = $('#roomSend');
    const tick = () => {
      const remain = Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
      label.textContent = remain > 0 ? `Cooldown ${remain} detik` : 'Siap kirim';
      if (remain > 0) button.disabled = true;
      else { button.disabled = false; clearInterval(state.cooldownTick); }
    };
    tick(); state.cooldownTick = setInterval(tick, 150);
  };
  const sendRoomMessage = async () => {
    const input = $('#roomInput'); const body = input.value.trim();
    if (!body || !state.room) return;
    if (Date.now() < state.cooldownUntil) return;
    $('#roomSend').disabled = true;
    try {
      const result = await api(`/api/rooms/${encodeURIComponent(state.room.code)}/messages`, {method:'POST',body:{body,alias:localStorage.getItem('anon_alias') || 'Anon'}});
      input.value=''; $('#roomCharCount').textContent='0 / 500';
      showMessage($('#roomMessages'),result.message,(result.message?.sender_id && result.message.sender_id === state.user?.id) || (!result.message?.sender_id && result.message?.sender_alias === (localStorage.getItem('anon_alias') || 'Anon')));
      startCooldown(10);
    } catch (err) {
      const match = err.message.match(/Tunggu\s+(\d+)\s+detik/i);
      if (match) startCooldown(Number(match[1])); else $('#roomSend').disabled=false;
      toast(err.message,'error');
    }
  };

  // Random chat has three screens: settings -> searching -> matched chat.
  const setRandomState = mode => {
    state.randomState = mode;
    $('#randomIdle').hidden = mode !== 'idle';
    $('#randomSearching').hidden = mode !== 'searching';
    $('#randomMatched').hidden = mode !== 'matched';
    if (mode === 'matched') setTimeout(() => scrollMessages($('#randomMessages')),70);
  };
  const closeRandomSocket = () => { try { state.randomSocket?.close(); } catch {} state.randomSocket=null; };
  const startRandom = () => {
    if (!state.user) { toast('Masuk akun dulu buat random chat.','error'); setView('account'); switchAuth('login'); return; }
    if (state.config?.randomChatEnabled !== true) { toast('Random chat lagi dimatiin.','error'); return; }
    if (!Number.isInteger(state.user.ageYears)) { toast('Lengkapi umur akun dulu di halaman Account.','error'); setView('account'); return; }
    const teen = state.user.ageBand === 'teen_13_17';
    const minAge = teen ? 13 : Number($('#targetMinAge').value);
    const maxAge = teen ? 17 : Number($('#targetMaxAge').value);
    if (!Number.isInteger(minAge) || !Number.isInteger(maxAge) || minAge > maxAge ||
        (teen ? (minAge !== 13 || maxAge !== 17) : (minAge < 18 || maxAge > 120))) {
      toast(teen ? 'Filter Juvenile tetap 13–17.' : 'Masukkan rentang Adult 18–120 yang valid.','error');
      return;
    }
    closeRandomSocket(); state.partnerId=null;
    $('#searchingAge').textContent=ageRangeLabel(minAge,maxAge);
    $('#searchingCopy').textContent='Lagi nyari orang yang cocok sama filter lo.';
    setRandomState('searching');
    const topic = $('#prefHobby').value.trim().toLowerCase();
    const socket = new WebSocket(wsUrl(`/api/random/socket?minAge=${minAge}&maxAge=${maxAge}&hobby=${encodeURIComponent(topic)}`));
    state.randomSocket=socket;
    socket.addEventListener('open',()=> { $('#searchingCopy').textContent='Koneksi matchmaking aktif. Nunggu partner...'; });
    socket.addEventListener('message',event=>{
      let data; try { data=JSON.parse(event.data); } catch { return; }
      if (data.type==='searching') { $('#searchingCopy').textContent=data.message || 'Lagi nyari partner...'; }
      if (data.type==='matched') {
        state.partnerId=data.partnerId; $('#randomPartner').textContent=data.partnerAlias || 'Partner';
        $('#randomPartnerAge').textContent=data.partnerAge || ageLabel(target);
        $('#randomMessages').innerHTML='<div class="empty-state"><span class="empty-orbit">◌</span><b>Partner udah masuk.</b><p>Mulai dari halo juga boleh.</p></div>';
        state.renderedMessages.clear(); setRandomState('matched');
        toast('Ketemu partner! Gas sapa.');
      }
      if (data.type==='message') showMessage($('#randomMessages'),{body:data.body,senderAlias:data.senderAlias,at:data.at},false,true);
      if (data.type==='sent') { /* server accepted the outgoing message */ }
      if (data.type==='cooldown') toast('Tunggu sebentar sebelum kirim lagi.');
      if (data.type==='partner_left' || data.type==='ended') {
        closeRandomSocket(); state.partnerId=null; setRandomState('idle');
        const restart = state.restartAfterSkip === true; state.restartAfterSkip = false;
        toast(data.type==='partner_left'?'Partner keluar. Cari lagi aja.':'Sesi selesai.');
        if (restart) setTimeout(startRandom,180);
      }
      if (data.type==='error') toast(data.message || 'Ada kendala di matchmaking.','error');
    });
    socket.addEventListener('close',()=>{
      if (state.randomSocket===socket && state.randomState!=='idle') { state.randomSocket=null; state.partnerId=null; setRandomState('idle'); }
    });
    socket.addEventListener('error',()=>toast('Koneksi random chat gagal. Coba lagi.','error'));
  };
  const randomAction = type => {
    if (!state.randomSocket) return;
    try { state.randomSocket.send(JSON.stringify({type})); } catch {}
    if (type==='cancel' || type==='stop') { closeRandomSocket(); setRandomState('idle'); }
    if (type==='skip') { setRandomState('searching'); $('#searchingAge').textContent=ageRangeLabel(state.user?.ageBand === 'teen_13_17' ? 13 : Number($('#targetMinAge').value), state.user?.ageBand === 'teen_13_17' ? 17 : Number($('#targetMaxAge').value)); $('#searchingCopy').textContent='Nyari partner berikutnya...'; state.restartAfterSkip=true; }
  };
  const sendRandomMessage = event => {
    event.preventDefault(); const input=$('#randomInput'); const body=input.value.trim();
    if (!body || state.randomState!=='matched' || state.randomSocket?.readyState!==WebSocket.OPEN) return;
    state.randomSocket.send(JSON.stringify({type:'message',body}));
    const alias=state.user?.alias || 'Lo';
    showMessage($('#randomMessages'),{id:`local-${Date.now()}`,body,senderAlias:alias,at:Date.now()},true,true);
    input.value=''; $('#randomCharCount').textContent='0 / 500';
  };

  // QnA feed and ownership controls.
  const loadQuestions = async () => {
    try {
      const data=await api('/api/questions?limit=30'); const list=data.questions || [];
      $('#qnaCount').textContent=list.length;
      $('#qnaFeed').innerHTML=list.map(q=>`<article class="question-card" data-question="${escapeHtml(q.id)}"><div class="question-topline"><span class="question-category">${escapeHtml(q.category)}</span><small>${escapeHtml(fmtTime(q.created_at))}</small></div><h3>${escapeHtml(q.title)}</h3><p>${escapeHtml(q.body)}</p><div class="question-meta"><span>@${escapeHtml(q.alias)}</span><span>${Number(q.answer_count)||0} jawaban</span><span>▲ ${Number(q.upvotes)||0}</span></div></article>`).join('') || '<div class="empty-state"><b>Belum ada pertanyaan.</b><p>Jadi yang pertama nanya.</p></div>';
    } catch(err) { $('#qnaFeed').innerHTML=`<div class="loading-card">${escapeHtml(err.message)}</div>`; }
  };
  const openQuestion = async id => {
    try {
      const data=await api(`/api/questions/${encodeURIComponent(id)}`); state.qnaCurrent=data;
      const q=data.question; const own=state.user?.id===q.owner_id;
      $('#questionDetail').hidden=false;
      $('#questionDetail').innerHTML=`<button class="text-link" id="backToQna">← Balik ke feed</button><span class="question-category">${escapeHtml(q.category)}</span><h2>${escapeHtml(q.title)}</h2><p>${escapeHtml(q.body)}</p><div class="question-meta"><span>@${escapeHtml(q.alias)}</span><span>${escapeHtml(fmtTime(q.created_at))}</span></div><div class="detail-actions"><button class="button button-quiet" id="voteQuestion">▲ Suka</button><button class="button button-quiet" id="bookmarkQuestion">Simpan</button>${own?'<button class="button button-quiet" id="editQuestion">Edit</button><button class="button button-quiet danger-text" id="deleteQuestion">Hapus</button>':''}</div><h3>Jawaban (${data.answers.length})</h3><div class="answer-list">${data.answers.map(a=>`<div class="answer-item"><b>@${escapeHtml(a.alias)}</b><p>${escapeHtml(a.body)}</p><small>${escapeHtml(fmtTime(a.created_at))}</small>${state.user?.id===a.owner_id?`<button class="text-link" data-delete-answer="${escapeHtml(a.id)}">Hapus</button>`:''}</div>`).join('') || '<p class="muted-copy">Belum ada jawaban. Isi duluan, yuk.</p>'}</div><form id="answerForm" class="answer-form"><label for="answerBody">Jawaban lo</label><textarea class="input textarea" id="answerBody" maxlength="3000" required placeholder="Tulis jawaban..." ${!state.user?'disabled':''}></textarea><button class="button button-primary" ${!state.user?'disabled':''}>Kirim jawaban ↗</button>${!state.user?'<small>Masuk akun dulu buat jawab.</small>':''}</form>`;
    } catch(err) { toast(err.message,'error'); }
  };

  const loadActivity = async () => {
    if (!state.user) {
      $('#activityList').innerHTML='<div class="empty-state compact-empty"><b>Belum masuk.</b><p>Masuk buat lihat notifikasi dan daftar blokir lo.</p><button class="button button-primary" id="activityLogin">Masuk akun</button></div>';
      $('#blockList').innerHTML='<p class="muted-copy">Masuk akun buat lihat daftar blokir.</p>'; $('#adminPanel').hidden=true; return;
    }
    try {
      const data=await api('/api/notifications');
      $('#activityList').innerHTML=(data.notifications||[]).map(n=>`<div class="notification-item"><span class="notification-icon">✳</span><div><b>${escapeHtml(n.kind==='new_answer'?'Ada jawaban baru':n.kind==='question_created'?'Pertanyaan lo dibuat':'Update')}</b><p>${escapeHtml(n.payload?.title || 'Ada aktivitas baru di akun lo.')}</p><small>${escapeHtml(fmtTime(n.created_at))}</small></div></div>`).join('') || '<p class="muted-copy">Belum ada notif. Aman, belum ada yang nyolek.</p>';
    } catch(err) { $('#activityList').textContent=err.message; }
    try {
      const data=await api('/api/blocks');
      $('#blockList').innerHTML=(data.blocks||[]).map(item=>`<div class="block-item"><div><b>${escapeHtml(item.alias)}</b><p>Diblokir ${escapeHtml(fmtTime(item.created_at))}</p></div><button class="button button-quiet" data-unblock="${escapeHtml(item.userId)}">Buka blokir</button></div>`).join('') || '<p class="muted-copy">Belum ada akun yang diblokir.</p>';
    } catch(err) { $('#blockList').textContent=err.message; }
    if (state.user.role==='admin') {
      $('#adminPanel').hidden=false;
      try {
        const data=await api('/api/admin/reports');
        $('#adminReports').innerHTML=(data.reports||[]).map(r=>`<div class="report-item"><div><b>${escapeHtml(r.reason)} · ${escapeHtml(r.target_type)}</b><p>${escapeHtml(r.details || 'Tanpa detail')} · ${escapeHtml(r.reporter_alias || 'Guest')}</p><small>${escapeHtml(r.status)}</small></div><div class="report-actions"><button class="button button-quiet" data-report-status="reviewing" data-id="${escapeHtml(r.id)}">Review</button><button class="button button-quiet" data-report-status="dismissed" data-id="${escapeHtml(r.id)}">Abaikan</button><button class="button button-quiet" data-report-status="actioned" data-id="${escapeHtml(r.id)}">Tindak</button></div></div>`).join('') || '<p class="muted-copy">Belum ada laporan masuk.</p>';
      } catch(err) { $('#adminReports').textContent=err.message; }
    } else $('#adminPanel').hidden=true;
  };

  // Auth actions.
  const formObject = form => Object.fromEntries(new FormData(form).entries());
  const handleAuth = async (form, endpoint, extra={}) => {
    const body={...formObject(form),...extra};
    if (['register','login','otp'].includes(form.id.replace('Form',''))) body.turnstileToken=turnstileToken(form.id.replace('Form',''));
    try {
      const result=await api(endpoint,{method:'POST',body});
      if (result.user) { setUser(result.user); authFeedback('Berhasil masuk. Gas lanjut.','success'); toast('Berhasil masuk!'); setView('public'); await loadRooms(); }
      return result;
    } catch(err) { authFeedback(err.message,'error'); throw err; }
  };

  // Event wiring.
  $$('.nav-item').forEach(el=>el.addEventListener('click',()=>setView(el.dataset.view)));
  $('#profileShortcut').addEventListener('click',()=>setView('account'));
  $('#refreshRooms').addEventListener('click',loadRooms);
  $('#roomList').addEventListener('click',event=>{ const button=event.target.closest('[data-room]'); if(button) joinRoom(button.dataset.room); });
  $('#joinRoom').addEventListener('click',()=>joinRoom($('#joinCode').value));
  $('#joinCode').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();joinRoom($('#joinCode').value);}});
  $('#copyRoomCode').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(state.room?.code||'LOBBY');toast('Kode ruang disalin.')}catch{toast('Clipboard nggak tersedia.','error')}});
  $('#leaveRoom').addEventListener('click',()=>{roomSocketClose();toast('Lo keluar dari koneksi ruang.');$('#roomStatus').textContent='Nggak terhubung';});
  $('#roomComposer').addEventListener('submit',event=>{event.preventDefault();sendRoomMessage();});
  $('#roomInput').addEventListener('input',()=>{$('#roomCharCount').textContent=`${$('#roomInput').value.length} / 500`;});
  $('#roomInput').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();sendRoomMessage();}});
  $('#roomMessages').addEventListener('click',async event=>{
    const block=event.target.closest('[data-message-block]'); const mute=event.target.closest('[data-message-mute]'); const report=event.target.closest('[data-message-report]');
    try {
      if(block){if(!confirm('Blokir akun ini?'))return;await api(`/api/blocks/${encodeURIComponent(block.dataset.messageBlock)}`,{method:'POST',body:{}});toast('Akun diblokir.');}
      if(mute){await api(`/api/mutes/${encodeURIComponent(mute.dataset.messageMute)}`,{method:'POST',body:{}});toast('Akun dibisukan. Pesannya nggak bakal muncul di daftar berikutnya.');}
      if(report){const reason=prompt('Kenapa pesan ini mau dilaporin?','spam');if(!reason)return;await api('/api/reports',{method:'POST',body:{targetType:'message',targetId:report.dataset.messageReport,targetUserId:report.dataset.messageUser || null,reason,details:'Dilaporkan dari Global Chat.'}});toast('Laporan terkirim.');}
    } catch(err){toast(err.message,'error');}
  });
  $('#openRoomCreate').addEventListener('click',()=>$('#createRoomDialog').showModal());
  $('#createRoomForm').addEventListener('submit',async event=>{
    if(event.submitter?.value==='cancel') return;
    event.preventDefault(); const name=$('#newRoomName').value.trim(); if(!name) return;
    try {const data=await api('/api/rooms',{method:'POST',body:{name,isPublic:$('#newRoomPublic').checked}});$('#createRoomDialog').close();$('#newRoomName').value='';await loadRooms();await joinRoom(data.room.code);toast(`Ruang ${data.room.name} dibuat!`);}
    catch(err){toast(err.message,'error');}
  });

  $('#startRandom').addEventListener('click',startRandom);
  $('#cancelRandom').addEventListener('click',()=>randomAction('cancel'));
  $('#stopRandom').addEventListener('click',()=>randomAction('stop'));
  $('#skipRandom').addEventListener('click',()=>randomAction('skip'));
  $('#randomComposer').addEventListener('submit',sendRandomMessage);
  $('#randomInput').addEventListener('input',()=>{$('#randomCharCount').textContent=`${$('#randomInput').value.length} / 500`;});
  $('#randomInput').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();$('#randomComposer').requestSubmit();}});
  $('#reportRandom').addEventListener('click',async()=>{if(!state.partnerId)return;const reason=prompt('Kenapa mau laporin partner? (spam / pelecehan / ancaman / lainnya)','spam');if(!reason)return;try{await api('/api/reports',{method:'POST',body:{targetType:'user',targetId:state.partnerId,targetUserId:state.partnerId,reason,details:'Dilaporkan dari random chat.'}});toast('Laporan masuk. Makasih udah bantu jaga ruang.');}catch(err){toast(err.message,'error');}});
  $('#blockRandom').addEventListener('click',async()=>{if(!state.partnerId)return;if(!confirm('Blokir partner ini? Lo nggak bakal dipasangkan lagi.'))return;try{await api(`/api/blocks/${encodeURIComponent(state.partnerId)}`,{method:'POST',body:{}});randomAction('stop');toast('Partner diblokir.');}catch(err){toast(err.message,'error');}});

  $$('.auth-tab').forEach(el=>el.addEventListener('click',()=>switchAuth(el.dataset.auth)));
  $('#loginForm').addEventListener('submit',async event=>{event.preventDefault();try{await handleAuth(event.currentTarget,'/api/auth/login');}catch{}});
  $('#registerForm').addEventListener('submit',async event=>{event.preventDefault();try{await handleAuth(event.currentTarget,'/api/auth/register');}catch{}});
  $('#requestOtp').addEventListener('click',async()=>{const email=$('#otpForm [name=email]').value.trim();try{await api('/api/auth/otp/request',{method:'POST',body:{email,turnstileToken:turnstileToken('otp')}});authFeedback('Kode dikirim. Cek inbox atau folder spam.','success');}catch(err){authFeedback(err.message,'error');}});
  $('#otpForm').addEventListener('submit',async event=>{event.preventDefault();try{await handleAuth(event.currentTarget,'/api/auth/otp/verify');}catch{}});
  $('#completeAgeForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const ageYears=Number($('#completeAgeInput').value);
    if(!Number.isInteger(ageYears)||ageYears<13||ageYears>120){toast('Umur harus angka bulat 13–120.','error');return;}
    try {
      const result=await api('/api/me/age',{method:'POST',body:{ageYears}});
      setUser(result.user);
      $('#completeAgeInput').value='';
      toast('Umur akun disimpan.');
    } catch(err) { toast(err.message,'error'); }
  });
  $('#logoutButton').addEventListener('click',async()=>{try{await api('/api/auth/logout',{method:'POST',body:{}});setUser(null);toast('Udah keluar akun.');setView('public');}catch(err){toast(err.message,'error');}});
  $('#activityList').addEventListener('click',event=>{if(event.target.id==='activityLogin'){setView('account');switchAuth('login');}});

  $('#newQuestion').addEventListener('click',()=>{if(!state.user){toast('Masuk dulu buat bikin pertanyaan.','error');setView('account');return;}$('#questionDialog').showModal();});
  $('#questionForm').addEventListener('submit',async event=>{if(event.submitter?.value==='cancel')return;event.preventDefault();const body=formObject(event.currentTarget);try{const data=await api('/api/questions',{method:'POST',body});$('#questionDialog').close();event.currentTarget.reset();await loadQuestions();await openQuestion(data.question.id);toast('Pertanyaan lo udah tayang.');}catch(err){toast(err.message,'error');}});
  $('#qnaFeed').addEventListener('click',event=>{const card=event.target.closest('[data-question]');if(card)openQuestion(card.dataset.question);});
  $('#questionDetail').addEventListener('click',async event=>{
    if(event.target.id==='backToQna'){$('#questionDetail').hidden=true;return;}
    const id=state.qnaCurrent?.question?.id;if(!id)return;
    try {
      if(event.target.id==='voteQuestion') {await api(`/api/questions/${id}/vote`,{method:'POST',body:{value:1}});toast('Vote masuk!');}
      if(event.target.id==='bookmarkQuestion') {await api(`/api/questions/${id}/bookmark`,{method:'POST',body:{}});toast('Status simpan diperbarui.');}
      if(event.target.id==='deleteQuestion') {if(!confirm('Hapus pertanyaan ini?'))return;await api(`/api/questions/${id}`,{method:'DELETE',body:{}});$('#questionDetail').hidden=true;await loadQuestions();toast('Pertanyaan dihapus.');}
      if(event.target.id==='editQuestion') {const title=prompt('Judul baru',state.qnaCurrent.question.title);if(title===null)return;const body=prompt('Isi pertanyaan baru',state.qnaCurrent.question.body);if(body===null)return;await api(`/api/questions/${id}`,{method:'PATCH',body:{title,body}});await openQuestion(id);toast('Pertanyaan diperbarui.');}
      const deleteAnswer=event.target.closest('[data-delete-answer]');if(deleteAnswer){await api(`/api/answers/${deleteAnswer.dataset.deleteAnswer}`,{method:'DELETE',body:{}});await openQuestion(id);}
    } catch(err){toast(err.message,'error');}
  });
  $('#questionDetail').addEventListener('submit',async event=>{if(event.target.id!=='answerForm')return;event.preventDefault();try{await api(`/api/questions/${state.qnaCurrent.question.id}/answers`,{method:'POST',body:{body:$('#answerBody').value}});await openQuestion(state.qnaCurrent.question.id);toast('Jawaban terkirim!');}catch(err){toast(err.message,'error');}});

  $('#refreshActivity').addEventListener('click',loadActivity); $('#refreshBlocks').addEventListener('click',loadActivity);
  $('#blockList').addEventListener('click',async event=>{const button=event.target.closest('[data-unblock]');if(!button)return;try{await api(`/api/blocks/${button.dataset.unblock}`,{method:'DELETE',body:{}});await loadActivity();toast('Blokir dibuka.');}catch(err){toast(err.message,'error');}});
  $('#adminReports').addEventListener('click',async event=>{const button=event.target.closest('[data-report-status]');if(!button)return;try{await api(`/api/admin/reports/${button.dataset.id}`,{method:'PATCH',body:{status:button.dataset.reportStatus}});await loadActivity();toast('Status laporan diperbarui.');}catch(err){toast(err.message,'error');}});

  // Keyboard/viewport resizing: keep the composer visible when the mobile keyboard opens.
  if (window.visualViewport) {
    const adjust = () => document.documentElement.style.setProperty('--visible-height',`${window.visualViewport.height}px`);
    window.visualViewport.addEventListener('resize',adjust); window.visualViewport.addEventListener('scroll',adjust); adjust();
  }
  window.addEventListener('hashchange',()=>setView(location.hash.slice(1)));
  window.addEventListener('online',()=>toast('Koneksi balik lagi.'));
  window.addEventListener('offline',()=>toast('Koneksi internet putus.','error'));
  window.addEventListener('beforeunload',()=>{roomSocketClose();closeRandomSocket();});

  const boot = async () => {
    try { const session=await api('/api/session');state.csrf=session.csrf||''; } catch {}
    try { state.config=await api('/api/config'); } catch { state.config={randomChatEnabled:false,turnstileSiteKey:null}; }
    try { const me=await api('/api/me');setUser(me.user); } catch { setUser(null); }
    await loadRooms(); await joinRoom('LOBBY');
    if (location.hash) setView(location.hash.slice(1));
    const watchCaptcha=()=>{if(window.turnstile)renderCaptcha();else setTimeout(watchCaptcha,300);}; watchCaptcha();
    if ('serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('/sw.js').catch(()=>{});
  };
  boot();
})();
