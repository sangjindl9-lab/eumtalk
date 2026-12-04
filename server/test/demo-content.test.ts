import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { ensureDemoContent } from '../src/demo/demo-content';
import { api, DB_URL, resetDb, signup, startServer } from './helpers';

/**
 * 시범 데이터(가상 회원·모임·동네 글) 검증.
 * 목표: 어느 지역에서 봐도 주변인 20~30명, 동네·장터 글 수백 개, 모임 수백 개가 최근 글처럼 보인다.
 */
test('시범 데이터: 지역마다 주변인 20~30명, 동네·장터·모임이 수백 개, 최근 활동으로 채워진다', async () => {
  await resetDb();
  // 서버 기동 시 자동 채우기는 끄고, 시험이 직접 채운다(다른 시험과 시간이 겹치지 않게).
  const started = await startServer({ DEMO_SEED: 'off' });
  const pool = new Pool({ connectionString: DB_URL });
  try {
    const summary = await ensureDemoContent(pool);
    assert.equal(summary.skipped, false);
    assert.ok(summary.users > 4000, `회원 수 ${summary.users}`);
    assert.ok(summary.posts > 3000, `글 수 ${summary.posts}`);
    assert.ok(summary.rooms > 500, `모임 수 ${summary.rooms}`);

    const count = async (sql: string) => Number((await pool.query<{ n: string }>(sql)).rows[0]?.n ?? 0);
    assert.ok((await count(`SELECT count(*) AS n FROM posts WHERE is_demo AND kind = 'board'`)) >= 2500);
    assert.ok((await count(`SELECT count(*) AS n FROM posts WHERE is_demo AND kind = 'market'`)) >= 1000);
    assert.ok((await count(`SELECT count(*) AS n FROM messages m JOIN rooms r ON r.conversation_id = m.conversation_id AND r.is_demo`)) > 5000);
    assert.ok((await count(`SELECT count(*) AS n FROM post_comments c JOIN posts p ON p.id = c.post_id AND p.is_demo`)) > 2000);

    // 두 번 돌려도 데이터가 늘지 않는다(멱등).
    const again = await ensureDemoContent(pool);
    assert.equal(again.skipped, true);
    assert.equal(await count(`SELECT count(*) AS n FROM users WHERE is_demo`), summary.users);

    // 같은 닉네임이 두 번 나오지 않고, 실제 회원과도 겹치지 않는다.
    assert.equal(await count(`SELECT count(*) AS n FROM (SELECT lower(nickname) n FROM profiles GROUP BY 1 HAVING count(*) > 1) d`), 0);

    // 활동 시각: 방금 활동한 회원과 오늘 올라온 글이 실제로 있어야 한다.
    assert.ok((await count(`SELECT count(*) AS n FROM profiles p JOIN users u ON u.id = p.user_id AND u.is_demo WHERE p.last_active_at > now() - interval '10 minutes'`)) > 50);
    assert.ok((await count(`SELECT count(*) AS n FROM posts WHERE is_demo AND created_at > now() - interval '1 hour'`)) > 100);
    assert.equal(await count(`SELECT count(*) AS n FROM posts WHERE is_demo AND created_at > now() + interval '1 minute'`), 0);

    // 강원 지역 어디를 골라도 주변인 20~30명이 보인다.
    const viewer = await signup('시범보기');
    const gangwon = (await pool.query<{ id: string }>(`SELECT id FROM regions WHERE sido = '강원특별자치도' ORDER BY sort`)).rows;
    assert.equal(gangwon.length, 18);
    for (const region of gangwon) {
      const res = await api('GET', `/v1/nearby?regionId=${region.id}&limit=50`, viewer.token);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const items = res.body.items as any[];
      assert.ok(items.length >= 20 && items.length <= 30, `${region.id} 주변인 ${items.length}명`);
      assert.ok(items.every((p) => p.nickname && p.regionName), '프로필 필수 항목');
    }
    const nearby = await api('GET', '/v1/nearby?limit=30', viewer.token);
    assert.ok((nearby.body.items as any[]).length >= 20, '내 지역 기본 목록도 채워진다');
    assert.ok((nearby.body.items as any[]).some((p) => p.activity === 'now' || p.activity === 'today'), '최근 활동 표시');

    // 동네 게시판·장터: 전국 범위에서 30개씩 최신순으로 돌려주고, 첫 화면부터 최근 글이 보인다.
    for (const kind of ['board', 'market']) {
      const list = await api('GET', `/v1/posts?kind=${kind}&scope=all`, viewer.token);
      assert.equal(list.status, 200, JSON.stringify(list.body));
      const items = list.body.items as any[];
      assert.equal(items.length, 30);
      const first = new Date(items[0].createdAt).getTime();
      assert.ok(Date.now() - first < 3 * 3600 * 1000, `${kind} 첫 글 시각 ${items[0].createdAt}`);
      assert.ok(items.every((p) => p.title && p.body && p.author?.nickname));
    }
    const boardRegion = await api('GET', '/v1/posts?kind=board', viewer.token);
    assert.ok((boardRegion.body.items as any[]).length >= 8, '내 지역 게시판도 채워진다');

    // 모임: 최대 300개까지 한 번에, 내 지역 방이 목록 위쪽에 온다.
    const rooms = await api('GET', '/v1/rooms?limit=300', viewer.token);
    assert.equal(rooms.status, 200, JSON.stringify(rooms.body));
    const roomItems = rooms.body.items as any[];
    assert.ok(roomItems.length >= 300, `모임 ${roomItems.length}개`);
    assert.equal(roomItems[0].regionId, 'gangwon-02');
    assert.ok(roomItems.every((r) => r.memberCount > 0 && r.memberCount <= r.capacity));
    const myRooms = await api('GET', '/v1/rooms?regionId=gangwon-02', viewer.token);
    assert.ok((myRooms.body.items as any[]).length >= 5, '내 지역 모임도 여러 개');

    // 방에 들어가면 지난 대화가 남아 있다.
    const roomId = (myRooms.body.items as any[])[0].id as string;
    const joined = await api('POST', `/v1/rooms/${roomId}/join`, viewer.token);
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    const messages = await api('GET', `/v1/conversations/${roomId}/messages?limit=50`, viewer.token);
    assert.equal(messages.status, 200, JSON.stringify(messages.body).slice(0, 200));
    assert.ok((messages.body.items as any[]).length >= 5, '지난 대화가 남아 있다');
  } finally {
    await pool.end();
    await started.app.close();
  }
});
