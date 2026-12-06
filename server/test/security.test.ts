/**
 * 보안 패치 시험.
 * - 관리자 기본 비밀번호 제거(ADMIN_PASSWORD 없으면 임의 비밀번호)
 * - 관리자 비밀번호 변경 API
 * - 관리자 로그인 시도 제한
 * - CORS 출처 제한·기본 보안 헤더
 * - 사용자 세션 만료
 *
 *   TEST_DATABASE_URL=postgres://... npm test
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ADMIN, adminLogin, api, BASE, nick, resetDb, signup, sleep, sql, startServer } from './helpers';

let app: any;
let noPasswordApp: any;

// 예전 공개 저장소에 있던 기본 비밀번호. 이제는 어떤 경우에도 통하면 안 된다.
const LEGACY_DEFAULT_PASSWORD = ['ddr3rdmix', '6014!'].join('');

after(async () => {
  await noPasswordApp?.close();
  await app?.close();
});

test('ADMIN_PASSWORD 가 없으면 기본 비밀번호로 로그인되지 않고 임의 비밀번호 소유자가 만들어진다', async () => {
  await resetDb();
  const started = await startServer({ ADMIN_EMAIL: '', ADMIN_PASSWORD: '' }, { primary: false });
  noPasswordApp = started.app;
  const rows = await sql<{ email: string; password_hash: string }>('SELECT email, password_hash FROM admins');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, 'admin');
  assert.ok(rows[0].password_hash.startsWith('scrypt$'), '비밀번호는 해시로만 저장된다');

  const old = await api('POST', '/v1/admin/login', null, { email: 'admin', password: LEGACY_DEFAULT_PASSWORD }, started.base);
  assert.equal(old.status, 401);
  assert.equal(old.body.error.code, 'LOGIN_FAILED');
  const empty = await api('POST', '/v1/admin/login', null, { email: 'admin', password: '' }, started.base);
  assert.equal(empty.status, 401);
  assert.equal((await api('GET', '/v1/admin/setup', null, undefined, started.base)).body.needsSetup, false);
  await noPasswordApp.close();
  noPasswordApp = null;
});

test('CORS 는 허용한 출처만 반영하고 기본 보안 헤더를 붙인다', async () => {
  await resetDb();
  app = (await startServer()).app;

  const evil = await fetch(`${BASE}/health`, { headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 200);
  assert.equal(evil.headers.get('access-control-allow-origin'), null, '허용하지 않은 출처는 반사하지 않는다');

  const adminOrigin = await fetch(`${BASE}/health`, { headers: { origin: 'https://eumtalk-admin.onrender.com' } });
  assert.equal(adminOrigin.headers.get('access-control-allow-origin'), 'https://eumtalk-admin.onrender.com');

  // 네이티브 앱처럼 Origin 이 없는 요청은 그대로 통과한다.
  const plain = await fetch(`${BASE}/health`);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(plain.headers.get('x-frame-options'), 'DENY');
  assert.equal(plain.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(plain.headers.get('x-powered-by'), null);
  assert.equal((await api('GET', '/v1/app-config')).status, 200);
});

test('관리자 로그인은 계정 5회 실패 뒤 15분 동안 차단된다', async () => {
  const owner = await adminLogin();
  const created = await api('POST', '/v1/admin/admins', owner, { email: 'lock@test.local', password: 'lock-target-pass-1', role: 'support', name: '잠금시험' });
  assert.ok([200, 201].includes(created.status), JSON.stringify(created.body));

  for (let i = 1; i <= 5; i++) {
    const r = await api('POST', '/v1/admin/login', null, { email: 'lock@test.local', password: 'wrong-password-00' });
    assert.equal(r.status, 401, `${i}번째 실패는 401`);
  }
  const blocked = await api('POST', '/v1/admin/login', null, { email: 'lock@test.local', password: 'lock-target-pass-1' });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');

  // 다른 계정의 로그인은 영향받지 않는다.
  const other = await api('POST', '/v1/admin/login', null, { email: ADMIN.email, password: ADMIN.password });
  assert.equal(other.status, 200);
});

test('사용자 세션은 90일 만료가 붙고 만료된 세션은 401 로 거부된다', async () => {
  const u = await signup(nick('세션만료'));
  const [row] = await sql<{ expires_at: Date }>('SELECT expires_at FROM sessions WHERE user_id = $1', [u.userId]);
  const days = (new Date(row.expires_at).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 89 && days < 91, `만료까지 ${days.toFixed(2)}일`);
  assert.equal((await api('GET', '/v1/me', u.token)).status, 200);

  await sleep(50);
  await sql(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [u.userId]);
  assert.equal((await api('GET', '/v1/me', u.token)).status, 401);
});

test('관리자 비밀번호 변경: 현재 비밀번호를 확인하고 다른 세션을 끊고 새 비밀번호만 통한다', async () => {
  const t1 = await adminLogin();
  const t2 = await adminLogin();

  const wrongCurrent = await api('PUT', '/v1/admin/me/password', t1, { currentPassword: 'not-my-password', newPassword: 'fresh-owner-pass-1' });
  assert.equal(wrongCurrent.status, 401);
  const tooShort = await api('PUT', '/v1/admin/me/password', t1, { currentPassword: ADMIN.password, newPassword: 'short' });
  assert.equal(tooShort.status, 400);
  const same = await api('PUT', '/v1/admin/me/password', t1, { currentPassword: ADMIN.password, newPassword: ADMIN.password });
  assert.equal(same.status, 400);

  const changed = await api('PUT', '/v1/admin/me/password', t1, { currentPassword: ADMIN.password, newPassword: 'fresh-owner-pass-1' });
  assert.equal(changed.status, 200);
  // 지금 쓰는 세션은 유지, 다른 세션은 끊긴다.
  assert.equal((await api('GET', '/v1/admin/me', t1)).status, 200);
  assert.equal((await api('GET', '/v1/admin/me', t2)).status, 401);

  // 이전 비밀번호로는 로그인되지 않고 새 비밀번호만 된다.
  assert.equal((await api('POST', '/v1/admin/login', null, { email: ADMIN.email, password: ADMIN.password })).status, 401);
  const relogin = await api('POST', '/v1/admin/login', null, { email: ADMIN.email, password: 'fresh-owner-pass-1' });
  assert.equal(relogin.status, 200);

  const actions = (await sql<{ action: string }>('SELECT action FROM admin_audit_log')).map((r) => r.action);
  assert.ok(actions.includes('admin.password.change'));
});
