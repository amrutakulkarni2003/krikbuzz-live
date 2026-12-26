import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const dataDir = path.join(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'krikbuzz.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan'
);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  team_a TEXT NOT NULL,
  team_b TEXT NOT NULL,
  venue TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  current_innings INTEGER NOT NULL DEFAULT 1,
  batting_team TEXT NOT NULL,
  bowling_team TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS balls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES matches(id),
  seq INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  over INTEGER NOT NULL,
  ball_in_over INTEGER NOT NULL,
  legal_ball INTEGER NOT NULL,
  batsman TEXT NOT NULL,
  bowler TEXT NOT NULL,
  runs_off_bat INTEGER NOT NULL,
  extras INTEGER NOT NULL,
  extra_type TEXT,
  wicket INTEGER NOT NULL DEFAULT 0,
  wicket_type TEXT,
  dismissal TEXT,
  total_runs INTEGER NOT NULL,
  total_wickets INTEGER NOT NULL,
  overs_text TEXT NOT NULL,
  run_rate REAL NOT NULL,
  summary TEXT NOT NULL,
  commentary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(match_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
CREATE TABLE IF NOT EXISTS predictions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  innings INTEGER NOT NULL,
  over INTEGER NOT NULL,
  bucket TEXT NOT NULL,
  runs_actual INTEGER,
  points INTEGER,
  scored INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(match_id, user_id, innings, over)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  user_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_match ON chat_messages(match_id, id);
`);

const match = db.prepare('SELECT id FROM matches WHERE id=?').get('demo');
if (!match) {
  db.prepare(`INSERT INTO matches (id,team_a,team_b,venue,status,current_innings,batting_team,bowling_team)
    VALUES ('demo','India','Australia','Wankhede Stadium, Mumbai','live',1,'India','Australia')`).run();
}

export default db;
export function nextSeq(matchId) {
  const row = db.prepare('SELECT MAX(seq) as m FROM balls WHERE match_id=?').get(matchId);
  return (row?.m || 0) + 1;
}
