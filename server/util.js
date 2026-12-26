import db from './db.js';

export function computeScore(matchId) {
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
  if (!m) return null;
  const balls = db.prepare('SELECT * FROM balls WHERE match_id=? AND innings=? ORDER BY seq ASC').all(matchId, m.current_innings);
  let runs = 0, wickets = 0, legal = 0;
  const batsmanRuns = {};
  const bowlerWickets = {};
  for (const b of balls) {
    runs += b.runs_off_bat + b.extras;
    if (b.legal_ball) legal++;
    if (b.wicket) { wickets++; bowlerWickets[b.bowler] = (bowlerWickets[b.bowler] || 0) + 1; }
    batsmanRuns[b.batsman] = (batsmanRuns[b.batsman] || 0) + b.runs_off_bat;
  }
  const overs = `${Math.floor(legal / 6)}.${legal % 6}`;
  const rr = legal > 0 ? +(runs / (legal / 6)).toFixed(2) : 0;
  return { matchId, innings: m.current_innings, battingTeam: m.batting_team, bowlingTeam: m.bowling_team, runs, wickets, legalBalls: legal, overs, runRate: rr, batsmanRuns, bowlerWickets, ballsCount: balls.length };
}

export function getBallsSince(matchId, sinceSeq) {
  return db.prepare('SELECT * FROM balls WHERE match_id=? AND seq>? ORDER BY seq ASC').all(matchId, sinceSeq);
}

export function getRecentBalls(matchId, limit = 24) {
  return db.prepare('SELECT * FROM balls WHERE match_id=? ORDER BY seq DESC LIMIT ?').all(matchId, limit).reverse();
}

export function topScorer(matchId) {
  const rows = db.prepare('SELECT batsman, SUM(runs_off_bat) as runs FROM balls WHERE match_id=? GROUP BY batsman ORDER BY runs DESC LIMIT 1').all(matchId);
  return rows[0] || null;
}

export function topWicketTaker(matchId) {
  const rows = db.prepare("SELECT bowler, SUM(wicket) as wickets FROM balls WHERE match_id=? AND wicket=1 GROUP BY bowler ORDER BY wickets DESC LIMIT 1").all(matchId);
  return rows[0] || null;
}

export function bucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function bucketDistance(a, b) {
  const order = ['0-5', '6-10', '11+'];
  return Math.abs(order.indexOf(a) - order.indexOf(b));
}
