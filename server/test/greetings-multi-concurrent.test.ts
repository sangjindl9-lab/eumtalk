/** 전체 쪽지가 서로에게 동시에 가도 데드락 없이 쌍마다 대화방이 하나만 생기는지 확인한다. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { api, nick, resetDb, signup, sql, startServer } from './helpers';

let app: any;
before(async () => {
  await resetDb();
  app = (await startServer()).app;
});
after(async () => {
  await app?.close();
});

const give = (userId: string, n: number) =>
  sql(`INSERT INTO point_wallets (user_id, balance) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET balance = $2`, [userId, n]);

test('전체 쪽지: 서로에게 동시에 보내도 데드락 없이 쌍마다 방이 하나만 생긴다', async () => {
  const a = await signup(nick('동시A'));
  const b = await signup(nick('동시B'));
  const targets = [await signup(nick('동시대상1')), await signup(nick('동시대상2')), await signup(nick('동시대상3'))];
  await sql(`UPDATE profiles SET show_in_nearby = true, accept_greetings = true`);
  const [{ sido }] = await sql<any>(`SELECT r.sido FROM profiles p JOIN regions r ON r.id = p.region_id WHERE p.user_id = $1`, [a.userId]);
  await give(a.userId, 500);
  await give(b.userId, 500);

  const [ra, rb] = await Promise.all([
    api('POST', '/v1/greetings/multi', a.token, { filter: { sido }, max: 10, text: 'A의 쪽지' }),
    api('POST', '/v1/greetings/multi', b.token, { filter: { sido }, max: 10, text: 'B의 쪽지' }),
  ]);
  assert.equal(ra.status, 200, JSON.stringify(ra.body));
  assert.equal(rb.status, 200, JSON.stringify(rb.body));
  // 둘 중 먼저 끝난 쪽지가 상대와의 방을 먼저 열면 다른 쪽은 그 상대를 대상에서 뺀다(3~4명).
  assert.ok(ra.body.sentCount >= 3 && ra.body.sentCount <= 4, String(ra.body.sentCount));
  assert.ok(rb.body.sentCount >= 3 && rb.body.sentCount <= 4, String(rb.body.sentCount));

  // a·b 각각 상대 1명 + 대상 3명과의 방 4개가 생긴다.
  for (const u of [a, b]) {
    const rooms = (await api('GET', '/v1/conversations', u.token)).body.items;
    assert.equal(rooms.length, 4);
  }
  // a↔b 방은 하나뿐이고, 그 방에 두 쪽지가 차례로(한쪽만 보냈으면 하나만) 남는다.
  const [pairRow] = await sql<any>(
    `SELECT id FROM conversations WHERE type = 'direct' AND user_low = LEAST($1::uuid,$2::uuid) AND user_high = GREATEST($1::uuid,$2::uuid)`,
    [a.userId, b.userId],
  );
  const bodies = (await sql<any>(`SELECT body FROM messages WHERE conversation_id = $1 ORDER BY seq`, [pairRow.id])).map((m: any) => m.body);
  assert.ok(bodies.length >= 1 && bodies.length <= 2, JSON.stringify(bodies));
  assert.ok(bodies.every((b: string) => b === 'A의 쪽지' || b === 'B의 쪽지'));
  // 대상 3명은 두 사람과 각각 방 하나씩만 갖고, 둘 다 안 읽음 1건이다.
  for (const t of targets) {
    const rooms = (await api('GET', '/v1/conversations', t.token)).body.items;
    assert.equal(rooms.length, 2);
    assert.ok(rooms.every((c: any) => c.unreadCount === 1));
  }
  const [dupes] = await sql<any>(
    `SELECT count(*)::int AS n FROM (
       SELECT user_low, user_high FROM conversations WHERE type = 'direct' GROUP BY 1, 2 HAVING count(*) > 1) x`,
  );
  assert.equal(dupes.n, 0);
  const [total] = await sql<any>(`SELECT count(*)::int AS n FROM conversations WHERE type = 'direct'`);
  assert.equal(total.n, 7); // a-b, a-대상3, b-대상3
});
