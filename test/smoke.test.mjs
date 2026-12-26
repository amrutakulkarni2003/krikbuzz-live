import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const PORT = 3199;
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await delay(250);
  }
  throw new Error('server did not start');
}

test.before(async () => {
  proc = spawn(process.execPath, ['server/index.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(PORT), JWT_SECRET: 'test-secret', ADMIN_KEY: 'test-admin' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await waitForHealth();
});

test.after(() => { if (proc) proc.kill(); });

test('health contract', async () => {
  const r = await fetch(`${BASE}/api/health`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j, { status: 'ok' });
});

test('signup/login contract', async () => {
  const email = `fan${Date.now()}@test.com`;
  const s = await fetch(`${BASE}/api/auth/signup`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ email, password:'secret1', name:'Fan' }) });
  assert.equal(s.status, 201);
  const sj = await s.json();
  assert.ok(sj.token);
  assert.equal(sj.user.email, email);
  const l = await fetch(`${BASE}/api/auth/login`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ email, password:'secret1' }) });
  assert.equal(l.status, 200);
  const lj = await l.json();
  assert.ok(lj.token);
});

test('matches and balls contract', async () => {
  const m = await fetch(`${BASE}/api/matches`);
  assert.equal(m.status, 200);
  const mj = await m.json();
  assert.ok(Array.isArray(mj.matches));
  const demo = mj.matches.find(x => x.id === 'demo');
  assert.ok(demo);
  const b = await fetch(`${BASE}/api/matches/demo/balls?since=0`);
  assert.equal(b.status, 200);
  const bj = await b.json();
  assert.ok(Array.isArray(bj.balls));
  if (bj.balls.length > 1) assert.ok(bj.balls[1].seq > bj.balls[0].seq);
});

test('ask contract', async () => {
  const r = await fetch(`${BASE}/api/matches/demo/ask`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ question:'What is the current score?' }) });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(typeof j.answer, 'string');
  assert.ok(j.answer.length > 0);
});

test('roles enforced on server', async () => {
  const email = `fanrole${Date.now()}@test.com`;
  const s = await fetch(`${BASE}/api/auth/signup`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ email, password:'secret1', name:'Fan' }) });
  const fan = await s.json();
  assert.equal(fan.user.role, 'fan');
  const denied = await fetch(`${BASE}/api/matches/demo/simulate`, { method:'POST', headers:{ Authorization:`Bearer ${fan.token}` } });
  assert.equal(denied.status, 403);
  const adminEmail = `adminrole${Date.now()}@test.com`;
  const a = await fetch(`${BASE}/api/auth/signup`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ email:adminEmail, password:'secret1', name:'Admin', role:'admin', adminKey:'test-admin' }) });
  const admin = await a.json();
  assert.equal(admin.user.role, 'admin');
  const allowed = await fetch(`${BASE}/api/matches/demo/simulate`, { method:'POST', headers:{ Authorization:`Bearer ${admin.token}` } });
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).ok, true);
});
