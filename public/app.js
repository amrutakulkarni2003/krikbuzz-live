const MATCH_ID = 'demo';
let token = localStorage.getItem('kb_token') || '';
let currentUser = JSON.parse(localStorage.getItem('kb_user') || 'null');
let ws = null;
let lastSeq = parseInt(localStorage.getItem('kb_lastSeq_' + MATCH_ID) || '0', 10) || 0;
let reconnectTimer = null;
let ballsCache = [];
let chatLastId = 0;

const $ = (id) => document.getElementById(id);
const feed = $('feed');
const chatList = $('chatList');

function toast(msg, type = 'info') {
  const wrap = $('toastWrap');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 200); }, 3200);
}

function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { ...(opts.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status, data });
  return data;
}

function renderUser() {
  const area = $('userArea');
  if (currentUser) {
    area.innerHTML = `<span class="user-name" title="${esc(currentUser.name)}">${esc(currentUser.name)}</span><span class="role-tag">${esc(currentUser.role)}</span><button class="btn btn-ghost btn-sm" id="logoutBtn" type="button">Logout</button>`;
    $('logoutBtn').onclick = logout;
  } else {
    area.innerHTML = `<button class="btn btn-primary btn-sm" id="loginOpenBtn" type="button">Login to play</button>`;
    $('loginOpenBtn').onclick = () => openAuth('login');
  }
}

function setAuth(user, tok) {
  currentUser = user; token = tok;
  localStorage.setItem('kb_token', token);
  localStorage.setItem('kb_user', JSON.stringify(user));
  renderUser();
}
function logout() {
  token = ''; currentUser = null;
  localStorage.removeItem('kb_token'); localStorage.removeItem('kb_user');
  renderUser();
  toast('Logged out');
}

function openAuth(tab = 'login') {
  $('authModal').hidden = false;
  switchTab(tab);
  $('loginError').textContent = '';
  $('signupError').textContent = '';
}
function closeAuth() { $('authModal').hidden = true; }
function switchTab(tab) {
  const isLogin = tab === 'login';
  $('tabLogin').classList.toggle('active', isLogin);
  $('tabSignup').classList.toggle('active', !isLogin);
  $('tabLogin').setAttribute('aria-selected', String(isLogin));
  $('tabSignup').setAttribute('aria-selected', String(!isLogin));
  $('loginForm').hidden = !isLogin;
  $('signupForm').hidden = isLogin;
}

function setConn(online, text) {
  const el = $('connStatus');
  el.className = 'conn-status ' + (online ? 'online' : 'offline');
  el.textContent = text;
}

function fmtOver(ball) { return `${ball.over}.${ball.ball_in_over}`; }

function badgeClass(ball) {
  if (ball.wicket) return 'wicket';
  if (ball.extra_type) return 'extra';
  if (ball.runs_off_bat === 6) return 'six';
  if (ball.runs_off_bat === 4) return 'four';
  return '';
}
function badgeText(ball) {
  if (ball.wicket) return 'W';
  if (ball.extra_type === 'wide') return 'Wd';
  if (ball.extra_type === 'noball') return 'Nb';
  if (ball.extra_type) return String(ball.extra_type).slice(0,2);
  return String(ball.runs_off_bat);
}

function renderScoreFromBall(ball) {
  if (!ball) return;
  $('scoreRuns').textContent = ball.total_runs;
  $('scoreWkts').textContent = ball.total_wickets;
  $('scoreOvers').textContent = ball.overs_text;
  $('scoreRR').textContent = Number(ball.run_rate).toFixed(2);
  $('scoreInn').textContent = ball.innings;
  updateDerivedStats();
}

function ordinal(n){ const s=['th','st','nd','rd']; const v=n%100; return n+(s[(v-20)%10]||s[v]||s[0]); }

function renderMatchMeta(match) {
  if (!match) return;
  $('teamA').textContent = match.team_a;
  $('teamB').textContent = match.team_b;
  $('venue').textContent = match.venue;
  $('matchSub').innerHTML = `${ordinal(match.current_innings)} Innings ? <span id="battingTeam">${esc(match.batting_team)}</span> batting`;
  if (match.score) {
    $('scoreRuns').textContent = match.score.runs;
    $('scoreWkts').textContent = match.score.wickets;
    $('scoreOvers').textContent = match.score.overs;
    $('scoreRR').textContent = Number(match.score.runRate).toFixed(2);
    $('scoreInn').textContent = match.score.innings;
    updatePredictionUI();
    updateDerivedStats();
  }
}

function updateDerivedStats() {
  const last = ballsCache[ballsCache.length - 1];
  $('footerSeq').textContent = `seq ${lastSeq || 0}`;
  // top scorer / wicket from cache
  const runsByBat = {};
  const wktsByBowl = {};
  for (const b of ballsCache) {
    runsByBat[b.batsman] = (runsByBat[b.batsman] || 0) + (b.runs_off_bat || 0);
    if (b.wicket) wktsByBowl[b.bowler] = (wktsByBowl[b.bowler] || 0) + 1;
  }
  const topBat = Object.entries(runsByBat).sort((a,b)=>b[1]-a[1])[0];
  const topBowl = Object.entries(wktsByBowl).sort((a,b)=>b[1]-a[1])[0];
  $('pillTopScorer').textContent = topBat ? `${topBat[0].split(' ').slice(-1)[0]} (${topBat[1]})` : '-';
  $('pillTopWicket').textContent = topBowl ? `${topBowl[0].split(' ').slice(-1)[0]} (${topBowl[1]})` : '-';
  // this over
  if (last) {
    const overBalls = ballsCache.filter(b => b.innings === last.innings && b.over === last.over);
    const overRuns = overBalls.reduce((s,b)=>s + (b.runs_off_bat||0) + (b.extras||0), 0);
    $('pillThisOver').textContent = `${overRuns} run${overRuns===1?'':'s'} (${overBalls.length}b)`;
  } else {
    $('pillThisOver').textContent = '-';
  }
}

function upsertBall(ball, {scroll=true} = {}) {
  if (!ball || typeof ball.seq !== 'number') return;
  const idx = ballsCache.findIndex(b => b.seq === ball.seq);
  if (idx >= 0) { ballsCache[idx] = { ...ballsCache[idx], ...ball }; renderFeed(false); return; }
  ballsCache.push(ball);
  ballsCache.sort((a,b)=>a.seq-b.seq);
  if (ballsCache.length > 120) ballsCache = ballsCache.slice(-120);
  lastSeq = Math.max(lastSeq, ball.seq);
  localStorage.setItem('kb_lastSeq_' + MATCH_ID, String(lastSeq));
  renderFeed(scroll);
  renderScoreFromBall(ball);
  updatePredictionUI();
}

function renderFeed(scroll=true) {
  $('ballCount').textContent = `${ballsCache.length} ball${ballsCache.length === 1 ? '' : 's'}`;
  if (ballsCache.length === 0) {
    feed.innerHTML = `<div class="empty-state" id="feedEmpty"><div class="empty-icon" aria-hidden="true"><svg width="44" height="44" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="currentColor" stroke-width="1.5"/><path d="M7 5.5c2 2 3 4.2 3 6.5s-1 4.5-3 6.5M17 5.5c-2 2-3 4.2-3 6.5s1 4.5 3 6.5" stroke="currentColor" stroke-width="1.5"/></svg></div><p class="empty-title">Waiting for the first ball</p><p class="muted small">The live feed will appear here in real time.</p></div>`;
    return;
  }
  const latest = ballsCache[ballsCache.length - 1]?.seq;
  const items = [...ballsCache].reverse().map(ball => {
    const cls = badgeClass(ball);
    const label = ball.wicket ? `Wicket` : ball.extra_type ? (ball.extra_type) : `${ball.runs_off_bat} run${ball.runs_off_bat===1?'':'s'}`;
    const isNew = ball.seq === latest ? ' is-new' : '';
    return `
      <article class="ball-item${isNew}" data-seq="${ball.seq}">
        <div class="ball-over">${esc(fmtOver(ball))}<span>OVER</span></div>
        <div class="ball-badge ${cls}" aria-label="${esc(label)}">${esc(badgeText(ball))}</div>
        <div class="ball-main">
          <div class="ball-headline"><strong>${esc(ball.bowler)}</strong> to <strong>${esc(ball.batsman)}</strong> <span class="muted">? ${esc(ball.summary)}</span></div>
          <div class="ball-comm" id="comm-${ball.seq}">${esc(ball.commentary || '')}</div>
          <div class="ball-meta"><span>Score ${ball.total_runs}/${ball.total_wickets}</span><span>RR ${Number(ball.run_rate).toFixed(2)}</span><span>Seq #${ball.seq}</span></div>
        </div>
      </article>`;
  }).join('');
  feed.innerHTML = items;
  if (scroll) feed.scrollTop = 0;
}

function updatePredictionUI() {
  const oversText = $('scoreOvers').textContent || '0.0';
  const parts = oversText.split('.');
  const legalBalls = parseInt(parts[0]||'0',10)*6 + parseInt(parts[1]||'0',10);
  const innings = parseInt($('scoreInn').textContent||'1',10);
  const overInProgress = Math.floor(legalBalls / 6);
  const ballInOver = legalBalls % 6;
  const targetOver = ballInOver === 0 ? overInProgress : overInProgress + 1;
  $('predOverLabel').textContent = `Over ${targetOver + 1} ? Inn ${innings}`;
  const isCurrentOverStarted = ballInOver !== 0;
  document.querySelectorAll('.pred-btn').forEach(b => { b.disabled = false; b.classList.remove('locked'); });
  $('predHint').textContent = isCurrentOverStarted
    ? `Over ${overInProgress + 1} is in progress. Predict runs for over ${targetOver + 1} before it starts.`
    : `Over ${targetOver + 1} is next. Lock your prediction before the first ball.`;
  window.__predTarget = { innings, over: targetOver };
}

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws?matchId=${encodeURIComponent(MATCH_ID)}&since=${encodeURIComponent(lastSeq)}`;
  setConn(false, 'connecting...');
  try { ws && ws.close(); } catch {}
  ws = new WebSocket(url);
  ws.onopen = () => { setConn(true, 'live'); if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; } };
  ws.onclose = () => {
    setConn(false, 'reconnecting...');
    if (!reconnectTimer) reconnectTimer = setTimeout(() => { reconnectTimer = null; connectWS(); }, 1500);
  };
  ws.onerror = () => { setConn(false, 'connection issue'); };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'ball') {
      upsertBall(msg);
    } else if (msg.type === 'commentary_update') {
      const el = document.getElementById(`comm-${msg.seq}`);
      if (el) el.textContent = msg.commentary;
      const b = ballsCache.find(x => x.seq === msg.seq);
      if (b) b.commentary = msg.commentary;
    } else if (msg.type === 'chat') {
      appendChat(msg.message);
    } else if (msg.type === 'prediction') {
      loadLeaderboard();
    } else if (msg.type === 'replay_done') {
      if (ballsCache.length) renderScoreFromBall(ballsCache[ballsCache.length - 1]);
      updateDerivedStats();
    }
  };
}

async function loadMatch() {
  try {
    const data = await api(`/api/matches/${MATCH_ID}`);
    renderMatchMeta(data.match);
  } catch (e) { /* keep UI usable */ }
}

async function loadBalls() {
  try {
    const data = await api(`/api/matches/${MATCH_ID}/balls?since=0&limit=500`);
    ballsCache = (data.balls || []).sort((a,b)=>a.seq-b.seq).slice(-120);
    if (ballsCache.length) lastSeq = Math.max(lastSeq, ballsCache[ballsCache.length-1].seq);
    localStorage.setItem('kb_lastSeq_' + MATCH_ID, String(lastSeq));
    renderFeed(false);
    if (ballsCache.length) renderScoreFromBall(ballsCache[ballsCache.length-1]);
    updateDerivedStats();
  } catch (e) {
    feed.innerHTML = `<div class="empty-state"><p class="empty-title">Could not load feed</p><p class="muted small">Check connection and refresh.</p></div>`;
  }
}

async function loadLeaderboard() {
  try {
    const data = await api(`/api/matches/${MATCH_ID}/leaderboard`);
    const rows = data.leaderboard || [];
    const el = $('leaderboard');
    if (rows.length === 0) { el.innerHTML = `<div class="empty-state small"><p class="empty-title">No predictions scored yet</p><p class="muted small">Make a prediction and wait for the over to finish.</p></div>`; return; }
    el.innerHTML = `<table class="lb-table"><thead><tr><th class="lb-rank">#</th><th>Fan</th><th>Pts</th><th>Exact</th></tr></thead><tbody>
      ${rows.map((r,i)=>`<tr class="${currentUser && r.user_id===currentUser.id?'me':''}"><td class="lb-rank">${i+1}</td><td class="lb-name">${esc(r.name)}</td><td class="pts">${r.points}</td><td>${r.exact||0}</td></tr>`).join('')}
    </tbody></table>`;
  } catch (e) { /* ignore */ }
}

async function loadChat() {
  try {
    const data = await api(`/api/matches/${MATCH_ID}/chat?sinceId=0&limit=100`);
    const msgs = data.messages || [];
    chatList.innerHTML = '';
    if (msgs.length === 0) {
      chatList.innerHTML = `<div class="empty-state small" id="chatEmpty"><p class="empty-title">No messages yet</p><p class="muted small">Be the first to cheer.</p></div>`;
      $('chatCount').textContent = '0 msgs';
    } else {
      msgs.forEach(m => appendChat(m, false));
      chatList.scrollTop = chatList.scrollHeight;
    }
    if (msgs.length) chatLastId = msgs[msgs.length-1].id;
    $('chatCount').textContent = `${msgs.length} msg${msgs.length === 1 ? '' : 's'}`;
  } catch (e) { /* ignore */ }
}

function appendChat(msg, scroll=true) {
  if (!msg) return;
  if (msg.id && msg.id <= chatLastId) return;
  if (msg.id) chatLastId = Math.max(chatLastId, msg.id);
  const empty = $('chatEmpty'); if (empty) empty.remove();
  if (msg.id && chatList.querySelector(`[data-chat-id="${msg.id}"]`)) return;
  const div = document.createElement('div');
  div.className = 'chat-msg';
  div.dataset.chatId = msg.id || '';
  const t = msg.created_at ? new Date(msg.created_at + (msg.created_at.endsWith('Z') ? '' : 'Z')) : new Date();
  const time = isNaN(t) ? '' : t.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  div.innerHTML = `<div class="chat-meta"><span class="chat-name">${esc(msg.user_name)}</span><span class="chat-time">${esc(time)}</span></div><div class="chat-text">${esc(msg.text)}</div>`;
  chatList.appendChild(div);
  while (chatList.children.length > 120) chatList.removeChild(chatList.firstChild);
  const count = chatList.querySelectorAll('.chat-msg').length;
  $('chatCount').textContent = `${count} msg${count === 1 ? '' : 's'}`;
  if (scroll) chatList.scrollTop = chatList.scrollHeight;
}

async function submitPrediction(bucket) {
  if (!currentUser) { openAuth('login'); toast('Login to predict'); return; }
  const target = window.__predTarget;
  if (!target) { toast('Match not ready yet', 'error'); return; }
  try {
    await api(`/api/matches/${MATCH_ID}/predictions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ innings: target.innings, over: target.over, bucket })
    });
    document.querySelectorAll('.pred-btn').forEach(b => b.classList.toggle('selected', b.dataset.bucket === bucket));
    $('predStatus').textContent = `Locked in: ${bucket} runs for over ${target.over + 1}. Good luck!`;
    toast('Prediction saved!');
    loadLeaderboard();
  } catch (e) {
    $('predStatus').textContent = e.message;
    toast(e.message, 'error');
  }
}

async function sendChat(text) {
  if (!currentUser) { openAuth('login'); toast('Login to chat'); return; }
  const btn = $('chatForm').querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    const data = await api(`/api/matches/${MATCH_ID}/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    });
    appendChat(data.message);
    $('chatInput').value = '';
    $('chatNote').textContent = '5 msgs / 10s limit. AI moderation is on.';
  } catch (e) {
    toast(e.message, 'error');
    if (e.status === 422) $('chatNote').textContent = 'Message blocked by moderation. Keep it respectful.';
    if (e.status === 429) $('chatNote').textContent = 'Rate limit hit: max 5 messages per 10 seconds.';
  } finally {
    btn.disabled = false;
    $('chatInput').focus();
  }
}

async function askQuestion(question) {
  const box = $('askAnswer');
  const btn = $('askBtn');
  box.innerHTML = `<span class="muted">Thinking from match data...</span>`;
  btn.disabled = true;
  try {
    const data = await api(`/api/matches/${MATCH_ID}/ask`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question })
    });
    box.innerHTML = `<div class="answer-text">${esc(data.answer)}</div>`;
  } catch (e) {
    box.innerHTML = `<div class="answer-text error">${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
}

function bindUI() {
  $('authClose').onclick = closeAuth;
  $('authBackdrop').onclick = closeAuth;
  $('tabLogin').onclick = () => switchTab('login');
  $('tabSignup').onclick = () => switchTab('signup');

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    $('loginError').textContent = '';
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const data = await api('/api/auth/login', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }) });
      setAuth(data.user, data.token);
      closeAuth(); toast(`Welcome back, ${data.user.name}`);
      loadLeaderboard();
    } catch (err) { $('loginError').textContent = err.message; }
    finally { btn.disabled = false; }
  });

  $('signupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    $('signupError').textContent = '';
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const data = await api('/api/auth/signup', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ name: fd.get('name'), email: fd.get('email'), password: fd.get('password') }) });
      setAuth(data.user, data.token);
      closeAuth(); toast(`Welcome, ${data.user.name}!`);
      loadLeaderboard();
    } catch (err) { $('signupError').textContent = err.message; }
    finally { btn.disabled = false; }
  });

  document.querySelectorAll('.pred-btn').forEach(btn => {
    btn.addEventListener('click', () => submitPrediction(btn.dataset.bucket));
  });

  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('chatInput').value.trim();
    if (text) sendChat(text);
  });

  $('askForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('askInput').value.trim();
    if (q) askQuestion(q);
  });
  document.querySelectorAll('.chip[data-q]').forEach(chip => {
    chip.addEventListener('click', () => { $('askInput').value = chip.dataset.q; askQuestion(chip.dataset.q); });
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAuth(); });
}

async function init() {
  renderUser();
  bindUI();
  await Promise.all([loadMatch(), loadBalls(), loadLeaderboard(), loadChat()]);
  connectWS();
  setInterval(loadLeaderboard, 15000);
  setInterval(loadMatch, 20000);
}

init();
