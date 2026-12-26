import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import db from './db.js';
import { authRequired, adminOnly, signToken, createUser, findUserByEmail, verifyPassword, publicUser } from './auth.js';
import { computeScore, getBallsSince, getRecentBalls, topScorer, topWicketTaker, bucketForRuns } from './util.js';
import { generateBall } from './simulator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(cors());
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
server.requestTimeout = 15000;
server.headersTimeout = 20000;
const wss = new WebSocketServer({ noServer: true });

// --- WS hub: matchId -> Set of clients ---
const rooms = new Map();
function roomFor(matchId) {
  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  return rooms.get(matchId);
}
function broadcastBall(matchId, ball) {
  const payload = JSON.stringify({ type: 'ball', ...ball });
  const room = rooms.get(matchId);
  if (!room) return;
  for (const ws of room) {
    if (ws.readyState === 1) ws.send(payload);
  }
}
function broadcastEvent(matchId, event) {
  const payload = JSON.stringify(event);
  const room = rooms.get(matchId);
  if (!room) return;
  for (const ws of room) {
    if (ws.readyState === 1) ws.send(payload);
  }
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const matchId = url.searchParams.get('matchId') || 'demo';
  const since = parseInt(url.searchParams.get('since') || '0', 10) || 0;
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.matchId = matchId;
    ws.isAlive = true;
    try {
      const missed = getBallsSince(matchId, since);
      let lastSentSeq = since;
      for (const b of missed) {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'ball', ...b, replay: true }));
          lastSentSeq = Math.max(lastSentSeq, b.seq);
        }
      }
      roomFor(matchId).add(ws);
      const extra = getBallsSince(matchId, lastSentSeq).filter(b => b.seq > lastSentSeq);
      for (const b of extra) {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ball', ...b, replay: true }));
        lastSentSeq = Math.max(lastSentSeq, b.seq);
      }
      ws.send(JSON.stringify({ type: 'replay_done', since, count: missed.length + extra.length, lastSeq: lastSentSeq }));
    } catch (e) {
      roomFor(matchId).add(ws);
      ws.send(JSON.stringify({ type: 'error', message: 'replay_failed' }));
    }
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('close', () => { roomFor(matchId).delete(ws); });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      } catch {}
    });
  });
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false; ws.ping();
  });
}, 30000);

// --- Health ---
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const ct = req.headers['content-type'] || '';
  if (ct.includes('application/json') || req.is('application/json')) return next();
  // allow empty body
  if (!req.headers['content-length'] || req.headers['content-length'] === '0') return next();
  return res.status(415).json({ error: 'Content-Type must be application/json' });
});

// --- Auth ---
app.post('/api/auth/signup', (req, res) => {
  try {
    const { email, password, name } = req.body || {};
    if (!email || !password || !name) return res.status(400).json({ error: 'email, password, name required' });
    if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 chars' });
    const existing = findUserByEmail(email);
    if (existing) return res.status(409).json({ error: 'Email already registered' });
    const adminKey = process.env.ADMIN_KEY || 'krikbuzz-admin';
    const role = (req.body.role === 'admin' && req.body.adminKey === adminKey) ? 'admin' : 'fan';
    const user = createUser({ email, password, name, role });
    const token = signToken(user);
    res.status(201).json({ token, user: publicUser(user) });
  } catch (e) {
    res.status(500).json({ error: 'Signup failed' });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'email and password required' });
    const user = findUserByEmail(email);
    if (!user || !verifyPassword(user, password)) return res.status(401).json({ error: 'Invalid credentials' });
    const token = signToken(user);
    res.json({ token, user: publicUser(user) });
  } catch (e) {
    res.status(500).json({ error: 'Login failed' });
  }
});

app.get('/api/me', authRequired, (req, res) => {
  const user = db.prepare('SELECT id,email,name,role FROM users WHERE id=?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'Not found' });
  res.json({ user });
});
// --- Matches ---
app.get('/api/matches', (req, res) => {
  const matches = db.prepare('SELECT * FROM matches ORDER BY created_at DESC').all();
  const enriched = matches.map(m => ({ ...m, score: computeScore(m.id) }));
  res.json({ matches: enriched });
});

app.get('/api/matches/:id', (req, res) => {
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(req.params.id);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  res.json({ match: { ...m, score: computeScore(m.id) } });
});

app.get('/api/matches/:id/balls', (req, res) => {
  const matchId = req.params.id;
  const since = parseInt(req.query.since || '0', 10) || 0;
  const limit = Math.min(parseInt(req.query.limit || '500', 10) || 500, 1000);
  const m = db.prepare('SELECT id FROM matches WHERE id=?').get(matchId);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  const balls = db.prepare('SELECT * FROM balls WHERE match_id=? AND seq>? ORDER BY seq ASC LIMIT ?').all(matchId, since, limit);
  res.json({ balls });
});

app.get('/api/matches/:id/score', (req, res) => {
  const score = computeScore(req.params.id);
  if (!score) return res.status(404).json({ error: 'Match not found' });
  res.json({ score });
});

// --- Predictions ---
function currentOver(matchId) {
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
  if (!m) return null;
  const legal = db.prepare('SELECT COALESCE(SUM(legal_ball),0) as c FROM balls WHERE match_id=? AND innings=?').get(matchId, m.current_innings).c;
  // over that is "up next" for prediction if mid-over? spec: "before each over, predict runs bucket for next over. Locked when the over starts"
  // So for over N (0-based) you can predict while over N has not started. Once a legal ball of over N is bowled, locked.
  // currentOverInProgress = Math.floor(legal/6) (the over being bowled now, or next if just completed)
  const overInProgress = Math.floor(legal / 6);
  const ballInOver = legal % 6;
  return { innings: m.current_innings, overInProgress, ballInOver, legal };
}

app.post('/api/matches/:id/predictions', authRequired, (req, res) => {
  const matchId = req.params.id;
  const { innings, over, bucket } = req.body || {};
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  const allowed = ['0-5', '6-10', '11+'];
  if (!allowed.includes(bucket)) return res.status(400).json({ error: 'bucket must be 0-5, 6-10, or 11+' });
  const inn = Number.isInteger(innings) ? innings : m.current_innings;
  const ovr = Number.isInteger(over) ? over : null;
  if (ovr === null || ovr < 0) return res.status(400).json({ error: 'innings and over (integer) required' });
  const bowled = db.prepare('SELECT COUNT(*) as c FROM balls WHERE match_id=? AND innings=? AND over=? AND legal_ball=1').get(matchId, inn, ovr).c;
  if (bowled > 0) return res.status(409).json({ error: 'Prediction locked: over already started' });
  const cur = currentOver(matchId);
  if (inn < cur.innings || (inn === cur.innings && ovr < cur.overInProgress)) {
    return res.status(409).json({ error: 'Cannot predict a past over' });
  }
  if (inn > cur.innings + 1 || ovr > 200) return res.status(400).json({ error: 'Invalid over' });
  try {
    db.prepare('INSERT INTO predictions (match_id,user_id,innings,over,bucket) VALUES (?,?,?,?,?)')
      .run(matchId, req.user.id, inn, ovr, bucket);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Prediction already exists for this over' });
    throw e;
  }
  const pred = db.prepare('SELECT * FROM predictions WHERE match_id=? AND user_id=? AND innings=? AND over=?')
    .get(matchId, req.user.id, inn, ovr);
  broadcastEvent(matchId, { type: 'prediction', prediction: { ...pred, user_name: req.user.name } });
  res.status(201).json({ prediction: pred });
});

app.get('/api/matches/:id/predictions', authRequired, (req, res) => {
  const rows = db.prepare('SELECT * FROM predictions WHERE match_id=? AND user_id=? ORDER BY innings DESC, over DESC').all(req.params.id, req.user.id);
  res.json({ predictions: rows });
});

app.get('/api/matches/:id/leaderboard', (req, res) => {
  const matchId = req.params.id;
  const m = db.prepare('SELECT id FROM matches WHERE id=?').get(matchId);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  const rows = db.prepare(`
    SELECT u.id as user_id, u.name, COALESCE(SUM(p.points),0) as points,
           COUNT(p.id) as predictions,
           SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END) as exact,
           SUM(CASE WHEN p.points = 3 THEN 1 ELSE 0 END) as near
    FROM predictions p JOIN users u ON u.id = p.user_id
    WHERE p.match_id=? AND p.scored=1
    GROUP BY u.id, u.name
    ORDER BY points DESC, exact DESC, predictions DESC
    LIMIT 50
  `).all(matchId);
  res.json({ leaderboard: rows });
});

app.get('/api/matches/:id/summary', (req, res) => {
  const matchId = req.params.id;
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  const score = computeScore(matchId);
  const balls = db.prepare('SELECT * FROM balls WHERE match_id=? ORDER BY seq ASC').all(matchId);
  const wickets = balls.filter(b => b.wicket).slice(-5).map(b => ({ seq: b.seq, over: b.over, ball: b.ball_in_over, batsman: b.batsman, bowler: b.bowler, type: b.wicket_type }));
  const bigHits = balls.filter(b => b.runs_off_bat >= 6 || b.runs_off_bat === 4).slice(-5).map(b => ({ seq: b.seq, over: b.over, ball: b.ball_in_over, batsman: b.batsman, bowler: b.bowler, runs: b.runs_off_bat }));
  res.json({ match: m, score, topScorer: topScorer(matchId), topWicketTaker: topWicketTaker(matchId), recentWickets: wickets, recentBigHits: bigHits, totalBalls: balls.length });
});
// --- Chat ---
const rateMap = new Map(); // key: matchId:userId -> [timestamps]
function checkRateLimit(matchId, userId) {
  const key = `${matchId}:${userId}`;
  const now = Date.now();
  const windowMs = 10_000;
  const max = 5;
  const arr = (rateMap.get(key) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { rateMap.set(key, arr); return false; }
  arr.push(now);
  rateMap.set(key, arr);
  return true;
}

async function moderateText(text) {
  // AI moderation via OpenAI-compatible endpoint if configured; else heuristic fallback
  const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY;
  const base = process.env.LLM_BASE_URL || (process.env.GROQ_API_KEY ? 'https://api.groq.com/openai/v1' : process.env.GEMINI_API_KEY ? 'https://generativelanguage.googleapis.com/v1beta/openai' : 'https://api.openai.com/v1');
  const model = process.env.LLM_MODEL || (process.env.GROQ_API_KEY ? 'llama-3.1-8b-instant' : process.env.GEMINI_API_KEY ? 'gemini-2.0-flash' : 'gpt-4o-mini');
  if (apiKey) {
    try {
      const r = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 20,
          messages: [
            { role: 'system', content: 'You are a chat moderator for a live cricket app. Reply with ONLY "ALLOW" or "BLOCK". BLOCK if the message contains hate speech, harassment, sexual content, threats, severe profanity, or spam. ALLOW otherwise, including normal cricket banter.' },
            { role: 'user', content: text }
          ]
        })
      });
      if (r.ok) {
        const j = await r.json();
        const ans = (j.choices?.[0]?.message?.content || '').trim().toUpperCase();
        if (ans.includes('BLOCK')) return { allowed: false, reason: 'blocked_by_ai' };
        if (ans.includes('ALLOW')) return { allowed: true, reason: 'ai' };
      }
    } catch (e) {
      // fall through to heuristic
    }
  }
  // heuristic fallback
  const bad = /\b(fuck|shit|bitch|asshole|cunt|nigger|faggot|slut|whore|kill you|die|terrorist|rape)\b/i;
  if (bad.test(text)) return { allowed: false, reason: 'blocked_by_filter' };
  if (text.length > 500) return { allowed: false, reason: 'too_long' };
  return { allowed: true, reason: 'heuristic' };
}

app.get('/api/matches/:id/chat', (req, res) => {
  const matchId = req.params.id;
  const sinceId = parseInt(req.query.sinceId || '0', 10) || 0;
  const limit = Math.min(parseInt(req.query.limit || '100', 10) || 100, 200);
  const msgs = db.prepare('SELECT * FROM chat_messages WHERE match_id=? AND id>? ORDER BY id ASC LIMIT ?').all(matchId, sinceId, limit);
  res.json({ messages: msgs });
});

app.post('/api/matches/:id/chat', authRequired, async (req, res) => {
  const matchId = req.params.id;
  const m = db.prepare('SELECT id FROM matches WHERE id=?').get(matchId);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  const text = String((req.body || {}).text || '').trim();
  if (!text) return res.status(400).json({ error: 'text required' });
  if (text.length > 500) return res.status(400).json({ error: 'Message too long' });
  if (!checkRateLimit(matchId, req.user.id)) {
    return res.status(429).json({ error: 'Rate limit exceeded. Max 5 messages per 10 seconds.' });
  }
  const mod = await moderateText(text);
  if (!mod.allowed) {
    return res.status(422).json({ error: 'Message blocked by moderation', reason: mod.reason });
  }
  const info = db.prepare('INSERT INTO chat_messages (match_id,user_id,user_name,text) VALUES (?,?,?,?)')
    .run(matchId, req.user.id, req.user.name, text);
  const msg = db.prepare('SELECT * FROM chat_messages WHERE id=?').get(Number(info.lastInsertRowid));
  broadcastEvent(matchId, { type: 'chat', message: msg });
  res.status(201).json({ message: msg });
});
// --- Ask the match (grounded) ---
function answerFromData(matchId, question) {
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
  if (!m) return { answer: "I don't have data for that match.", grounded: true };
  const score = computeScore(matchId);
  const q = question.toLowerCase();
  const balls = db.prepare('SELECT * FROM balls WHERE match_id=? ORDER BY seq ASC').all(matchId);
  if (balls.length === 0) return { answer: "No balls have been bowled yet, so I can't answer from match data.", grounded: true };

  const top = topScorer(matchId);
  const topW = topWicketTaker(matchId);
  const last = balls[balls.length - 1];

  // simple intent routing based on keywords
  if (/top scorer|highest scorer|most runs|leading run/.test(q)) {
    if (!top) return { answer: "No batting data available yet.", grounded: true };
    return { answer: `Top scorer so far: ${top.batsman} with ${top.runs} run(s) (from recorded ball data).`, grounded: true, data: top };
  }
  if (/top wicket|most wicket|leading wicket|highest wicket/.test(q)) {
    if (!topW || topW.wickets === 0) return { answer: "No wickets have fallen yet based on recorded data.", grounded: true };
    return { answer: `Top wicket-taker so far: ${topW.bowler} with ${topW.wickets} wicket(s).`, grounded: true, data: topW };
  }
  if (/score|runs|total|how many/.test(q) && /run|score|total/.test(q)) {
    return { answer: `Current score (${score.battingTeam}, innings ${score.innings}): ${score.runs}/${score.wickets} in ${score.overs} overs (RR ${score.runRate}).`, grounded: true, data: { runs: score.runs, wickets: score.wickets, overs: score.overs, runRate: score.runRate } };
  }
  if (/wicket|how many wicket/.test(q)) {
    return { answer: `Wickets fallen: ${score.wickets} (innings ${score.innings}).`, grounded: true, data: { wickets: score.wickets } };
  }
  if (/run rate|rr\b|runrate/.test(q)) {
    return { answer: `Current run rate: ${score.runRate} (${score.runs} runs in ${score.overs} overs).`, grounded: true, data: { runRate: score.runRate } };
  }
  if (/over/.test(q) && /how many|what|current/.test(q)) {
    return { answer: `Overs bowled: ${score.overs} (legal balls: ${score.legalBalls}) in innings ${score.innings}.`, grounded: true, data: { overs: score.overs, legalBalls: score.legalBalls } };
  }
  if (/last ball|previous ball|what happened/.test(q)) {
    return { answer: `Last ball (seq ${last.seq}, over ${last.over}.${last.ball_in_over}): ${last.bowler} to ${last.batsman} — ${last.summary}. ${last.commentary} Score: ${last.total_runs}/${last.total_wickets}.`, grounded: true, data: { seq: last.seq, summary: last.summary } };
  }
  if (/who.*batting|batting team/.test(q)) {
    return { answer: `Batting team: ${score.battingTeam}. Bowling team: ${score.bowlingTeam} (innings ${score.innings}).`, grounded: true };
  }
  if (/six|6s|how many six/.test(q)) {
    const sixes = db.prepare("SELECT COUNT(*) as c FROM balls WHERE match_id=? AND runs_off_bat=6").get(matchId).c;
    return { answer: `Total sixes in recorded data: ${sixes}.`, grounded: true, data: { sixes } };
  }
  if (/four|4s|how many four/.test(q)) {
    const fours = db.prepare("SELECT COUNT(*) as c FROM balls WHERE match_id=? AND runs_off_bat=4").get(matchId).c;
    return { answer: `Total fours in recorded data: ${fours}.`, grounded: true, data: { fours } };
  }

  // Try LLM-grounded answer if configured
  return null; // signal to use LLM with context
}

async function askWithLLM(matchId, question) {
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
  const score = computeScore(matchId);
  const top = topScorer(matchId);
  const topW = topWicketTaker(matchId);
  const lastBalls = db.prepare('SELECT seq,innings,over,ball_in_over,batsman,bowler,runs_off_bat,extras,wicket,wicket_type,total_runs,total_wickets,overs_text FROM balls WHERE match_id=? ORDER BY seq DESC LIMIT 12').all(matchId).reverse();
  const context = JSON.stringify({ match: { id: m.id, teams: [m.team_a, m.team_b], venue: m.venue, battingTeam: m.batting_team, bowlingTeam: m.bowling_team, innings: m.current_innings }, score: { runs: score.runs, wickets: score.wickets, overs: score.overs, runRate: score.runRate, legalBalls: score.legalBalls }, topScorer: top, topWicketTaker: topW, recentBalls: lastBalls });

  const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY;
  const base = process.env.LLM_BASE_URL || (process.env.GROQ_API_KEY ? 'https://api.groq.com/openai/v1' : process.env.GEMINI_API_KEY ? 'https://generativelanguage.googleapis.com/v1beta/openai' : 'https://api.openai.com/v1');
  const model = process.env.LLM_MODEL || (process.env.GROQ_API_KEY ? 'llama-3.1-8b-instant' : process.env.GEMINI_API_KEY ? 'gemini-2.0-flash' : 'gpt-4o-mini');
  if (!apiKey) {
    return { answer: `I can't answer that from the stored match data. I can answer grounded questions like: current score (${score.runs}/${score.wickets} in ${score.overs} overs), run rate (${score.runRate}), top scorer (${top ? top.batsman + ' - ' + top.runs + ' runs' : 'N/A'}), top wicket-taker (${topW && topW.wickets ? topW.bowler + ' - ' + topW.wickets : 'none'}), wickets, last ball, sixes, or fours.`, grounded: true };
  }
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({
        model, temperature: 0.1, max_tokens: 200,
        messages: [
          { role: 'system', content: `You answer questions about a live cricket match using ONLY the provided JSON data. Never invent numbers, names, or events not present in the data. If the data cannot answer the question, say so clearly and state what data is available. Keep answers short and factual.` },
          { role: 'user', content: `MATCH DATA:\n${context}\n\nQUESTION: ${question}` }
        ]
      })
    });
    if (!r.ok) throw new Error('llm_failed');
    const j = await r.json();
    const answer = (j.choices?.[0]?.message?.content || '').trim() || "I couldn't generate an answer from the available data.";
    return { answer, grounded: true, source: 'llm' };
  } catch (e) {
    return { answer: `I couldn't reach the AI service. From stored data: ${score.runs}/${score.wickets} in ${score.overs} overs, RR ${score.runRate}. Top scorer: ${top ? top.batsman + ' (' + top.runs + ')' : 'N/A'}.`, grounded: true, source: 'fallback' };
  }
}

app.post('/api/matches/:id/ask', async (req, res) => {
  const matchId = req.params.id;
  const m = db.prepare('SELECT id FROM matches WHERE id=?').get(matchId);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  const question = String((req.body || {}).question || '').trim();
  if (!question) return res.status(400).json({ error: 'question required' });
  if (question.length > 500) return res.status(400).json({ error: 'Question too long' });

  const deterministic = answerFromData(matchId, question);
  if (deterministic) return res.json({ answer: deterministic.answer });
  const llm = await askWithLLM(matchId, question);
  return res.json({ answer: llm.answer });
});
// --- Admin simulate (also used internally) ---
app.post('/api/matches/:id/simulate', authRequired, adminOnly, (req, res) => {
  const matchId = req.params.id;
  const m = db.prepare('SELECT id FROM matches WHERE id=?').get(matchId);
  if (!m) return res.status(404).json({ error: 'Match not found' });
  const ball = generateBall(matchId);
  broadcastBall(matchId, ball);
  res.json({ ok: true, ball });
});

// --- AI commentary generation (async, never blocks feed) ---
async function enrichCommentary(ball) {
  const apiKey = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY;
  if (!apiKey) return; // keep rule-based commentary
  const base = process.env.LLM_BASE_URL || (process.env.GROQ_API_KEY ? 'https://api.groq.com/openai/v1' : process.env.GEMINI_API_KEY ? 'https://generativelanguage.googleapis.com/v1beta/openai' : 'https://api.openai.com/v1');
  const model = process.env.LLM_MODEL || (process.env.GROQ_API_KEY ? 'llama-3.1-8b-instant' : process.env.GEMINI_API_KEY ? 'gemini-2.0-flash' : 'gpt-4o-mini');
  const prompt = `Ball data: ${JSON.stringify({ over: ball.over, ball: ball.ball_in_over, batsman: ball.batsman, bowler: ball.bowler, runs: ball.runs_off_bat, extras: ball.extras, extraType: ball.extra_type, wicket: !!ball.wicket, wicketType: ball.wicket_type, totalRuns: ball.total_runs, totalWickets: ball.total_wickets, overs: ball.overs_text })}. Write ONE short lively cricket commentary line (max 18 words). Use only the numbers/facts given. No invented stats.`;
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({ model, temperature: 0.7, max_tokens: 40, messages: [{ role: 'user', content: prompt }] })
    });
    if (!r.ok) return;
    const j = await r.json();
    const line = (j.choices?.[0]?.message?.content || '').trim().replace(/^"|"$/g, '');
    if (line && line.length < 200) {
      db.prepare('UPDATE balls SET commentary=? WHERE match_id=? AND seq=?').run(line, ball.match_id, ball.seq);
      broadcastEvent(ball.match_id, { type: 'commentary_update', seq: ball.seq, commentary: line });
    }
  } catch {}
}

// --- Simulator loop: 1 ball every 3s for demo match ---
let simTimer = null;
function startSimulator() {
  if (simTimer) return;
  const tick = () => {
    try {
      const m = db.prepare('SELECT id FROM matches WHERE id=?').get('demo');
      if (!m) return;
      const ball = generateBall('demo');
      broadcastBall('demo', ball);
      // async AI commentary enrichment (does not block)
      enrichCommentary(ball).catch(() => {});
    } catch (e) {
      console.error('sim error', e.message);
    }
  };
  // seed a few balls if empty so UI isn't blank
  const count = db.prepare('SELECT COUNT(*) as c FROM balls WHERE match_id=?').get('demo').c;
  if (count === 0) {
    for (let i = 0; i < 6; i++) {
      try { generateBall('demo'); } catch {}
    }
  }
  tick();
  simTimer = setInterval(tick, 3000);
  console.log('Simulator started: 1 ball / 3s for match demo');
}


app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  console.error('Unhandled error:', err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});
// --- SPA fallback ---
app.get('/{*splat}', (req, res) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return res.status(404).json({ error: 'Not found' });
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Krikbuzz Live running on http://localhost:${PORT}`);
  startSimulator();
});
