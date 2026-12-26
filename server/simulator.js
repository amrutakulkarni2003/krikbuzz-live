import db, { nextSeq } from './db.js';
import { computeScore, bucketForRuns } from './util.js';

const BATSMEN = ['Rohit Sharma','Yashasvi Jaiswal','Virat Kohli','Rishabh Pant','Hardik Pandya','Ravindra Jadeja'];
const BOWLERS = ['Mitchell Starc','Pat Cummins','Josh Hazlewood','Adam Zampa','Glenn Maxwell'];
let bIdx = 0, boIdx = 0, striker = 0, nonStriker = 1;

function pickBatsman() { return BATSMEN[Math.min(striker, BATSMEN.length - 1)]; }
function pickBowler(over) { return BOWLERS[over % BOWLERS.length]; }

function rollBall() {
  // weighted outcomes
  const r = Math.random();
  if (r < 0.04) return { runs: 0, extras: 0, legal: true, wicket: true, wicketType: ['caught','bowled','lbw'][Math.floor(Math.random()*3)], extraType: null };
  if (r < 0.08) return { runs: 0, extras: 1, legal: false, wicket: false, wicketType: null, extraType: 'wide' };
  if (r < 0.10) return { runs: 0, extras: 1, legal: false, wicket: false, wicketType: null, extraType: 'noball' };
  if (r < 0.38) return { runs: 0, extras: 0, legal: true, wicket: false, wicketType: null, extraType: null };
  if (r < 0.66) return { runs: 1, extras: 0, legal: true, wicket: false, wicketType: null, extraType: null };
  if (r < 0.78) return { runs: 2, extras: 0, legal: true, wicket: false, wicketType: null, extraType: null };
  if (r < 0.84) return { runs: 3, extras: 0, legal: true, wicket: false, wicketType: null, extraType: null };
  if (r < 0.93) return { runs: 4, extras: 0, legal: true, wicket: false, wicketType: null, extraType: null };
  return { runs: 6, extras: 0, legal: true, wicket: false, wicketType: null, extraType: null };
}

function commentaryFor(ball) {
  if (ball.wicket) return `${ball.bowler} strikes! ${ball.batsman} is ${ball.wicket_type}. Big moment in the game.`;
  if (ball.extra_type === 'wide') return `Wide from ${ball.bowler}. Extra run to the total.`;
  if (ball.extra_type === 'noball') return `No ball! Free hit coming up. Pressure on ${ball.bowler}.`;
  if (ball.runs_off_bat === 6) return `SIX! ${ball.batsman} launches ${ball.bowler} into the stands!`;
  if (ball.runs_off_bat === 4) return `FOUR! ${ball.batsman} finds the gap beautifully.`;
  if (ball.runs_off_bat === 0) return `Dot ball. Good discipline from ${ball.bowler}.`;
  return `${ball.runs_off_bat} run(s). ${ball.batsman} rotates the strike.`;
}

function summaryFor(ball) {
  if (ball.wicket) return `W (${ball.wicket_type})`;
  if (ball.extra_type === 'wide') return 'Wd';
  if (ball.extra_type === 'noball') return 'Nb';
  return String(ball.runs_off_bat);
}

export function scorePredictionsForOver(matchId, innings, overNumber) {
  const overBalls = db.prepare('SELECT * FROM balls WHERE match_id=? AND innings=? AND over=?').all(matchId, innings, overNumber);
  if (overBalls.length === 0) return;
  const runs = overBalls.reduce((s, b) => s + b.runs_off_bat + b.extras, 0);
  const actual = bucketForRuns(runs);
  const preds = db.prepare('SELECT * FROM predictions WHERE match_id=? AND innings=? AND over=? AND scored=0').all(matchId, innings, overNumber);
  const upd = db.prepare('UPDATE predictions SET runs_actual=?, points=?, scored=1 WHERE id=?');
  for (const p of preds) {
    let points = 0;
    if (p.bucket === actual) points = 10;
    else {
      const order = ['0-5','6-10','11+'];
      const dist = Math.abs(order.indexOf(p.bucket) - order.indexOf(actual));
      if (dist === 1) points = 3;
    }
    upd.run(runs, points, p.id);
  }
}

export function generateBall(matchId) {
  const m = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
  if (!m) throw new Error('Match not found');
  const seq = nextSeq(matchId);
  // determine current over/ball from last legal count
  const last = db.prepare('SELECT * FROM balls WHERE match_id=? AND innings=? ORDER BY seq DESC LIMIT 1').get(matchId, m.current_innings);
  let over = 0, ballInOver = 1, legalCountInOver = 0;
  if (last) {
    // reconstruct from previous
    const legalBalls = db.prepare('SELECT COUNT(*) as c FROM balls WHERE match_id=? AND innings=? AND legal_ball=1').get(matchId, m.current_innings).c;
    over = Math.floor(legalBalls / 6);
    legalCountInOver = legalBalls % 6;
    ballInOver = legalCountInOver + 1;
  }
  // if new over just started (legalCountInOver == 0 and there was a previous over), score predictions for previous over
  if (last) {
    const prevLegal = db.prepare('SELECT COUNT(*) as c FROM balls WHERE match_id=? AND innings=? AND legal_ball=1').get(matchId, m.current_innings).c;
    if (prevLegal > 0 && prevLegal % 6 === 0) {
      // previous over completed; score it
      const completedOver = Math.floor((prevLegal - 1) / 6);
      scorePredictionsForOver(matchId, m.current_innings, completedOver);
    }
  }

  const outcome = rollBall();
  const batsman = pickBatsman();
  const bowler = pickBowler(over);
  // compute totals before insert
  const prevTotals = db.prepare('SELECT COALESCE(SUM(runs_off_bat+extras),0) as r, COALESCE(SUM(wicket),0) as w, COALESCE(SUM(legal_ball),0) as lb FROM balls WHERE match_id=? AND innings=?')
    .get(matchId, m.current_innings);
  const totalRuns = prevTotals.r + outcome.runs + outcome.extras;
  const totalWickets = prevTotals.w + (outcome.wicket ? 1 : 0);
  const legalBalls = prevTotals.lb + (outcome.legal ? 1 : 0);
  const oversText = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  const rr = legalBalls > 0 ? +(totalRuns / (legalBalls / 6)).toFixed(2) : 0;

  const ball = {
    match_id: matchId,
    seq,
    innings: m.current_innings,
    over,
    ball_in_over: (prevTotals.lb % 6) + 1,
    legal_ball: outcome.legal ? 1 : 0,
    batsman,
    bowler,
    runs_off_bat: outcome.runs,
    extras: outcome.extras,
    extra_type: outcome.extraType,
    wicket: outcome.wicket ? 1 : 0,
    wicket_type: outcome.wicketType,
    dismissal: outcome.wicket ? `${batsman} ${outcome.wicketType} b ${bowler}` : null,
    total_runs: totalRuns,
    total_wickets: totalWickets,
    overs_text: oversText,
    run_rate: rr,
    summary: null,
    commentary: null,
  };
  ball.summary = summaryFor(ball);
  ball.commentary = commentaryFor(ball);

  db.prepare(`INSERT INTO balls (match_id,seq,innings,over,ball_in_over,legal_ball,batsman,bowler,runs_off_bat,extras,extra_type,wicket,wicket_type,dismissal,total_runs,total_wickets,overs_text,run_rate,summary,commentary)
    VALUES (@match_id,@seq,@innings,@over,@ball_in_over,@legal_ball,@batsman,@bowler,@runs_off_bat,@extras,@extra_type,@wicket,@wicket_type,@dismissal,@total_runs,@total_wickets,@overs_text,@run_rate,@summary,@commentary)`).run(ball);

  // rotate strike / wicket
  if (outcome.wicket) {
    striker = Math.max(striker, nonStriker) + 1;
    if (striker >= BATSMEN.length) { striker = 0; nonStriker = 1; } // loop demo
  } else if (outcome.runs % 2 === 1) {
    [striker, nonStriker] = [nonStriker, striker];
  }
  if (outcome.legal && legalBalls % 6 === 0) {
    // end of over: score it and swap strike
    scorePredictionsForOver(matchId, m.current_innings, over);
    [striker, nonStriker] = [nonStriker, striker];
  }
  // reset innings after 20 overs for endless demo
  if (legalBalls >= 120) {
    db.prepare('UPDATE matches SET current_innings = current_innings + 1 WHERE id=?').run(matchId);
    // swap teams
    const mm = db.prepare('SELECT * FROM matches WHERE id=?').get(matchId);
    db.prepare('UPDATE matches SET batting_team=?, bowling_team=? WHERE id=?').run(mm.bowling_team, mm.batting_team, matchId);
    striker = 0; nonStriker = 1;
  }

  return db.prepare('SELECT * FROM balls WHERE match_id=? AND seq=?').get(matchId, seq);
}
