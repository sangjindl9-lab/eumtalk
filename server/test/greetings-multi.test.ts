/**
 * 전체 쪽지: 수락을 기다리지 않고 보내는 즉시 1대1 대화방·첫 메시지가 생기고,
 * 보낸 사람과 받는 사람 모두의 대화 목록에 바로 보이며 실시간·푸시도 도착한다.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { api, Device, nick, resetDb, signup, sql, startServer } from './helpers';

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

test('전체 쪽지: 보내는 즉시 대화방·첫 메시지, 양쪽 목록·실시간·푸시, 실제 발송분만 차감', async () => {
  const me = await signup(nick('쪽지'));
  const t1 = await signup(nick('받는이1'), { gender: 'female', genderPublic: true });
  const t2 = await signup(nick('받는이2'), { gender: 'female', genderPublic: true });
  const other = await signup(nick('남자대상'), { gender: 'male', genderPublic: true });
  await sql(`UPDATE profiles SET show_in_nearby = true, accept_greetings = true`);
  const [{ sido }] = await sql<any>(`SELECT r.sido FROM profiles p JOIN regions r ON r.id = p.region_id WHERE p.user_id = $1`, [me.userId]);
  await give(me.userId, 500);

  const d1 = new Device(t1.token);
  const dMe = new Device(me.token);
  await d1.connect();
  await dMe.connect();

  const send = await api('POST', '/v1/greetings/multi', me.token, { filter: { sido, genders: ['female'] }, max: 10, text: '반가워요! 같이 러닝해요' });
  assert.equal(send.status, 200, JSON.stringify(send.body));
  assert.equal(send.body.sentCount, 2);
  assert.equal(send.body.cost, 20);
  assert.equal(send.body.balance, 480);

  // 보낸 사람의 대화 목록에도 방이 바로 남는다.
  const mine = (await api('GET', '/v1/conversations', me.token)).body.items;
  assert.equal(mine.length, 2);
  assert.ok(mine.every((c: any) => c.lastMessage?.body === '반가워요! 같이 러닝해요' && c.lastMessage.kind === 'greeting'));
  assert.ok(mine.every((c: any) => c.unreadCount === 0));
  assert.deepEqual(mine.map((c: any) => c.peer.userId).sort(), [t1.userId, t2.userId].sort());
  assert.ok(!mine.some((c: any) => c.peer.userId === other.userId));

  // 받는 사람: 수락 없이 대화방이 생기고, 첫 메시지가 쪽지 내용이며 안 읽음 1건이다.
  const got = (await api('GET', '/v1/conversations', t1.token)).body.items;
  assert.equal(got.length, 1);
  assert.equal(got[0].peer.userId, me.userId);
  assert.equal(got[0].unreadCount, 1);
  assert.equal(got[0].lastMessage.body, '반가워요! 같이 러닝해요');
  const msgs = (await api('GET', `/v1/conversations/${got[0].id}/messages`, t1.token)).body.items;
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].kind, 'greeting');
  assert.equal(msgs[0].body, '반가워요! 같이 러닝해요');
  assert.equal(msgs[0].senderId, me.userId);

  // 인사함에는 대기 건이 없고, '보낸 인사'에는 수락된 것으로 남는다.
  assert.equal((await api('GET', '/v1/greetings', t1.token)).body.items.length, 0);
  const sentBox = (await api('GET', '/v1/greetings?box=sent', me.token)).body.items;
  assert.equal(sentBox.length, 2);
  assert.ok(sentBox.every((g: any) => g.status === 'accepted' && g.conversationId));

  // 실시간: 받는 사람과 보낸 사람 모두에게 방 생성·새 메시지가 도착한다.
  const created = await d1.waitFor('conversation.created', (d: any) => d.conversation.id === got[0].id);
  assert.equal(created.conversation.unreadCount, 1);
  const arrived = await d1.waitFor('message.new', (d: any) => d.message.body === '반가워요! 같이 러닝해요');
  assert.equal(arrived.message.kind, 'greeting');
  await dMe.waitFor('conversation.created', (d: any) => d.conversation.peer.userId === t1.userId);
  await dMe.waitFor('conversation.created', (d: any) => d.conversation.peer.userId === t2.userId);
  await dMe.waitFor('message.new', (d: any) => d.message.body === '반가워요! 같이 러닝해요' && d.message.senderId === me.userId);

  // 푸시: 받는 사람에게 대화방을 가리키는 메시지 알림이 한 건 남는다.
  const pushed = await sql<any>(`SELECT body, data, skipped FROM push_log WHERE user_id = $1 AND kind = 'message'`, [t1.userId]);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].body, '반가워요! 같이 러닝해요');
  assert.equal(pushed[0].data.conversationId, got[0].id);

  // 받는 사람은 바로 답장할 수 있다(수락 절차 없이 대화 중).
  const reply = await api('POST', `/v1/conversations/${got[0].id}/messages`, t1.token, { clientMsgId: 'm-reply-0001', text: '저도 반가워요' });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.message.body, '저도 반가워요');

  // 같은 대상에게 다시 보내면 대상이 없어 차감도 없다.
  const again = await api('POST', '/v1/greetings/multi', me.token, { filter: { sido, genders: ['female'] }, max: 10, text: '또 보냄' });
  assert.equal(again.body.sentCount, 0);
  assert.equal(again.body.balance, 480);

  d1.disconnect();
  dMe.disconnect();
});
