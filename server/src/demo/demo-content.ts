import { Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { Pool } from 'pg';
import {
  BIOS,
  BOARD_POSTS,
  BUY_ITEMS,
  COMMENT_LINES,
  FOODS,
  FREE_ITEMS,
  GENERIC_CHAT,
  LANDMARKS,
  MEETING_SLOTS,
  NICK_ADJ,
  NICK_NOUN,
  ROOM_THEMES,
  SELL_ITEMS,
  type RoomTheme,
} from './catalog';

/**
 * 서비스가 비어 보이지 않도록 미리 채워 두는 시범 회원·모임·동네 글.
 *
 * - 모든 행은 is_demo=true 로 표시해 실제 회원 데이터와 구분한다(관리자·통계에서 걸러 낼 수 있다).
 * - id 를 문자열 해시로 만들어 내므로 몇 번을 다시 돌려도 같은 행이 되고, ON CONFLICT DO NOTHING 으로
 *   이미 있는 행은 건드리지 않는다(멱등).
 * - 작성 시각·최근 활동 시각은 고정값이 아니라 "지금으로부터 몇 분 전"으로 계속 다시 계산한다.
 *   그래서 배포한 지 며칠이 지나도 목록 위쪽에는 방금 올라온 글과 활동 중인 회원이 보인다.
 */

export interface DemoSummary {
  /** 이미 채워져 있어 새로 넣지 않았는지 */
  skipped: boolean;
  users: number;
  posts: number;
  rooms: number;
}

interface RegionRow {
  id: string;
  sido: string;
  sigungu: string;
  name: string;
}

interface SeedUser {
  id: string;
  regionId: string;
  sido: string;
  nickname: string;
  ageBand: string;
  birthYear: number;
  gender: 'male' | 'female';
  bio: string;
  interests: string[];
  avatarColor: number;
  createdAt: Date;
}

/** 문자열 하나로 항상 같은 값을 내는 난수(재실행해도 같은 데이터가 나오게) */
function prng(seed: string): () => number {
  let a = parseInt(createHash('md5').update(seed).digest('hex').slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function demoUuid(key: string): string {
  const h = createHash('md5').update(`eumtalk-demo:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function pick<T>(rnd: () => number, list: readonly T[]): T {
  return list[Math.floor(rnd() * list.length) % list.length]!;
}

function shuffle<T>(rnd: () => number, list: readonly T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

function between(rnd: () => number, min: number, max: number): number {
  return min + Math.floor(rnd() * (max - min + 1));
}

/** '원주시' → '원주', '중구' → '중구'(한 글자가 되면 그대로) */
function shortName(region: RegionRow): string {
  const trimmed = region.sigungu.replace(/(특별자치시|특별시|광역시|시|군|구)$/, '');
  return trimmed.length >= 2 ? trimmed : region.sigungu;
}

function isUrban(region: RegionRow): boolean {
  return /(구|시)$/.test(region.sigungu);
}

function landmarksOf(region: RegionRow, short: string): string[] {
  const fixed = LANDMARKS[region.id];
  if (fixed && fixed.length) return fixed;
  return [`${short} 중심가`, `${short} 시장`, `${short} 공원`, `${short} 사거리`, `${region.sigungu} 청사 앞`];
}

const AGE_BANDS: { band: string; from: number; to: number }[] = [
  { band: '20대', from: 20, to: 29 },
  { band: '30대', from: 30, to: 39 },
  { band: '40대', from: 40, to: 49 },
  { band: '50대', from: 50, to: 59 },
  { band: '60대 이상', from: 60, to: 69 },
];

function ageOf(rnd: () => number): { band: string; birthYear: number } {
  const r = rnd();
  const slot = r < 0.16 ? 0 : r < 0.44 ? 1 : r < 0.74 ? 2 : r < 0.92 ? 3 : 4;
  const chosen = AGE_BANDS[slot]!;
  const age = between(rnd, chosen.from, chosen.to);
  return { band: chosen.band, birthYear: new Date().getFullYear() - age };
}

function dayAgo(days: number): Date {
  return new Date(Date.now() - days * 86400000);
}

/** 게시글·방 문구의 {r}·{lm}·{m}·{n}·{w} 를 실제 값으로 바꾼다. */
function fill(template: string, region: RegionRow, short: string, rnd: () => number): string {
  const lm = pick(rnd, landmarksOf(region, short));
  return template
    .split('{r}')
    .join(short)
    .split('{rg}')
    .join(region.name)
    .split('{lm}')
    .join(lm)
    .split('{m}')
    .join(pick(rnd, FOODS))
    .split('{n}')
    .join(String(between(rnd, 3, 8)))
    .split('{w}')
    .join(pick(rnd, MEETING_SLOTS));
}

async function insertChunks(pool: Pool, table: string, cols: string[], rows: unknown[][], chunkSize = 300): Promise<void> {
  for (let start = 0; start < rows.length; start += chunkSize) {
    const slice = rows.slice(start, start + chunkSize);
    const placeholders = slice
      .map((_, ri) => `(${cols.map((__, ci) => `$${ri * cols.length + ci + 1}`).join(', ')})`)
      .join(', ');
    // flat() 은 배열 값(text[] 태그 등)까지 펼쳐 버리므로 값을 하나씩 모은다.
    const values: unknown[] = [];
    for (const row of slice) for (const value of row) values.push(value);
    await pool.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES ${placeholders} ON CONFLICT DO NOTHING`, values);
  }
}

/**
 * 시범 회원·모임·동네 글을 채운다. 이미 채워져 있으면 건너뛰고 활동 시각만 새로 고친다.
 * 서버 기동 때 한 번, 그리고 주기적으로 freshenDemoActivity() 를 부른다.
 */
export async function ensureDemoContent(pool: Pool, log: (m: string) => void = () => undefined): Promise<DemoSummary> {
  const regions = (await pool.query<RegionRow>('SELECT id, sido, sigungu, name FROM regions ORDER BY sort')).rows;
  if (!regions.length) return { skipped: true, users: 0, posts: 0, rooms: 0 };

  const existingUsers = Number((await pool.query<{ n: string }>('SELECT count(*) AS n FROM users WHERE is_demo')).rows[0]?.n ?? 0);
  const existingPosts = Number((await pool.query<{ n: string }>('SELECT count(*) AS n FROM posts WHERE is_demo')).rows[0]?.n ?? 0);
  const existingRooms = Number((await pool.query<{ n: string }>('SELECT count(*) AS n FROM rooms WHERE is_demo')).rows[0]?.n ?? 0);
  if (existingUsers > 0 && existingPosts > 0 && existingRooms > 0) {
    await freshenDemoActivity(pool);
    log(`시범 데이터가 이미 있습니다(회원 ${existingUsers}명, 글 ${existingPosts}개, 모임 ${existingRooms}개). 활동 시각만 새로 고쳤습니다.`);
    return { skipped: true, users: existingUsers, posts: existingPosts, rooms: existingRooms };
  }

  // 실제 회원이 쓰고 있는 닉네임과 겹치지 않게 미리 모아 둔다.
  const taken = new Set(
    (await pool.query<{ n: string }>('SELECT lower(nickname) AS n FROM profiles')).rows.map((r) => r.n),
  );
  const nextNickname = (rnd: () => number, short: string): string => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const useRegion = rnd() < 0.55;
      const stem = useRegion ? `${short}${pick(rnd, NICK_NOUN)}` : `${pick(rnd, NICK_ADJ)}${pick(rnd, NICK_NOUN)}`;
      const nick = `${stem}${between(rnd, 11, 98)}`.slice(0, 12);
      if (nick.length >= 2 && !taken.has(nick.toLowerCase())) {
        taken.add(nick.toLowerCase());
        return nick;
      }
    }
    let n = 1;
    let fallback = `${short}이웃`;
    while (taken.has(fallback.toLowerCase())) fallback = `${short}이웃${n++}`.slice(0, 12);
    taken.add(fallback.toLowerCase());
    return fallback;
  };

  const users: SeedUser[] = [];
  const bySido = new Map<string, SeedUser[]>();
  const byRegion = new Map<string, SeedUser[]>();
  const regionShort = new Map<string, string>();

  for (const region of regions) {
    const short = shortName(region);
    regionShort.set(region.id, short);
    const rnd = prng(`users:${region.id}`);
    const count = isUrban(region) ? between(rnd, 26, 29) : between(rnd, 21, 24);
    const list: SeedUser[] = [];
    for (let i = 0; i < count; i++) {
      const age = ageOf(rnd);
      const bio = BIOS[Math.floor(rnd() * BIOS.length) % BIOS.length]!;
      const extra = rnd() < 0.5 ? [pick(rnd, ['i09', 'i10', 'i16', 'i17', 'i12', 'i01'])] : [];
      const interests = [...new Set([...bio.interests, ...extra])].slice(0, 4);
      const user: SeedUser = {
        id: demoUuid(`user:${region.id}:${i}`),
        regionId: region.id,
        sido: region.sido,
        nickname: nextNickname(rnd, short),
        ageBand: age.band,
        birthYear: age.birthYear,
        gender: rnd() < 0.5 ? 'male' : 'female',
        bio: bio.text,
        interests,
        avatarColor: between(rnd, 0, 7),
        createdAt: dayAgo(between(rnd, 2, 200)),
      };
      list.push(user);
      users.push(user);
    }
    byRegion.set(region.id, list);
    const sidoList = bySido.get(region.sido) ?? [];
    sidoList.push(...list);
    bySido.set(region.sido, sidoList);
  }

  const userRows = users.map((u) => [u.id, 'active', u.createdAt, true]);
  const privateRows = users.map((u) => [u.id, u.birthYear, u.createdAt, 'anonymous']);
  const profileRows = users.map((u) => [
    u.id, u.nickname, u.ageBand, u.gender, true, u.regionId, u.bio, u.avatarColor,
    true, true, true, u.createdAt, u.createdAt, u.createdAt,
  ]);
  const historyRows = users.map((u) => [u.id, u.nickname, u.createdAt]);
  const interestRows = users.flatMap((u) => u.interests.map((id) => [u.id, id]));

  const postRows: unknown[][] = [];
  const commentRows: unknown[][] = [];
  const likeRows: unknown[][] = [];
  const convRows: unknown[][] = [];
  const roomRows: unknown[][] = [];
  const participantRows: unknown[][] = [];
  const messageRows: unknown[][] = [];
  let postSeq = 0;

  for (const region of regions) {
    const short = regionShort.get(region.id)!;
    const locals = byRegion.get(region.id)!;
    const rnd = prng(`posts:${region.id}`);
    const urban = isUrban(region);

    // ── 동네 게시판 ────────────────────────────────────────────────
    const boardPlan: { category: 'daily' | 'question' | 'hobby' | 'meetup'; count: number }[] = urban
      ? [
          { category: 'daily', count: 6 },
          { category: 'question', count: 5 },
          { category: 'hobby', count: 5 },
          { category: 'meetup', count: 4 },
        ]
      : [
          { category: 'daily', count: 3 },
          { category: 'question', count: 2 },
          { category: 'hobby', count: 2 },
          { category: 'meetup', count: 1 },
        ];

    for (const step of boardPlan) {
      const templates = shuffle(rnd, BOARD_POSTS.filter((p) => p.category === step.category));
      for (let i = 0; i < Math.min(step.count, templates.length); i++) {
        const tpl = templates[i]!;
        const author = pick(rnd, locals);
        const id = demoUuid(`post:${region.id}:b${postSeq++}`);
        const title = fill(tpl.title, region, short, rnd).slice(0, 60);
        const body = fill(tpl.body, region, short, rnd).slice(0, 1200);
        const createdAt = dayAgo(rnd() * 12);
        const draftComments: unknown[][] = [];
        const commentCount = rnd() < 0.22 ? 0 : between(rnd, 1, 4);
        for (let c = 0; c < commentCount; c++) {
          const commenter = pick(rnd, locals);
          if (commenter.id === author.id) continue;
          draftComments.push([
            demoUuid(`comment:${id}:${c}`), id, commenter.id, pick(rnd, COMMENT_LINES),
            new Date(createdAt.getTime() + between(rnd, 5, 90) * 60000),
          ]);
        }
        const likeCount = rnd() < 0.25 ? 0 : between(rnd, 1, 11);
        const likers = shuffle(rnd, locals).filter((u) => u.id !== author.id).slice(0, likeCount);
        postRows.push([
          id, author.id, 'board', step.category, region.id, title, body, null, null, null,
          likers.length, draftComments.length, createdAt, createdAt, true,
        ]);
        commentRows.push(...draftComments);
        for (const liker of likers) likeRows.push([id, liker.id]);
      }
    }

    // ── 장터 ──────────────────────────────────────────────────────
    const marketPlan: { category: 'sell' | 'buy' | 'free'; count: number }[] = urban
      ? [
          { category: 'sell', count: 5 },
          { category: 'buy', count: 2 },
          { category: 'free', count: 3 },
        ]
      : [
          { category: 'sell', count: 2 },
          { category: 'buy', count: 1 },
          { category: 'free', count: 1 },
        ];

    for (const step of marketPlan) {
      for (let i = 0; i < step.count; i++) {
        const author = pick(rnd, locals);
        const id = demoUuid(`post:${region.id}:m${postSeq++}`);
        const lm = pick(rnd, landmarksOf(region, short));
        let title = '';
        let body = '';
        let price: number | null = null;
        let condition: string | null = null;
        let marketStatus: string | null = null;
        if (step.category === 'sell') {
          const item = pick(rnd, SELL_ITEMS);
          price = Math.round(between(rnd, item.min, item.max) / 1000) * 1000;
          condition = item.condition;
          marketStatus = rnd() < 0.72 ? 'selling' : rnd() < 0.6 ? 'reserved' : 'done';
          title = `${item.item} 팝니다`;
          body = `${lm} 근처에서 직거래 원합니다.\n상태는 ${item.condition} 정도입니다. 사진 필요하시면 보내 드릴게요.\n가격은 조금 조정 가능합니다. 편하게 댓글 주세요.`;
        } else if (step.category === 'buy') {
          const item = pick(rnd, BUY_ITEMS);
          price = Math.round(between(rnd, 1, 15) * 10000);
          title = `${item} 구합니다`;
          body = `${item} 상태 괜찮은 것 있으면 연락 주세요.\n${lm} 근처에서 직접 가져갈 수 있습니다.\n예산은 ${price.toLocaleString('ko-KR')}원 정도 생각하고 있어요.`;
        } else {
          const item = pick(rnd, FREE_ITEMS);
          price = 0;
          title = `나눔합니다: ${item}`;
          body = `정리하다 나온 ${item}입니다. 아직 쓸 만합니다.\n필요하신 분 ${lm} 근처에서 가져가세요. 먼저 댓글 주시는 분께 드립니다.`;
        }
        const createdAt = dayAgo(rnd() * 10);
        const draftComments: unknown[][] = [];
        const commentCount = rnd() < 0.3 ? 0 : between(rnd, 1, 3);
        for (let c = 0; c < commentCount; c++) {
          const commenter = pick(rnd, locals);
          if (commenter.id === author.id) continue;
          draftComments.push([
            demoUuid(`comment:${id}:${c}`), id, commenter.id, pick(rnd, COMMENT_LINES),
            new Date(createdAt.getTime() + between(rnd, 5, 240) * 60000),
          ]);
        }
        const likeCount = rnd() < 0.5 ? 0 : between(rnd, 1, 6);
        const likers = shuffle(rnd, locals).filter((u) => u.id !== author.id).slice(0, likeCount);
        postRows.push([
          id, author.id, 'market', step.category, region.id, title, body, price, condition, marketStatus,
          likers.length, draftComments.length, createdAt, createdAt, true,
        ]);
        commentRows.push(...draftComments);
        for (const liker of likers) likeRows.push([id, liker.id]);
      }
    }

    // ── 모임(지역방 + 관심사방) ───────────────────────────────────
    const themeRnd = prng(`rooms:${region.id}`);
    const themes = shuffle(themeRnd, ROOM_THEMES).slice(0, urban ? 6 : 2);
    const roomSpecs: { key: string; kind: 'region' | 'interest'; title: string; intro: string; tags: string[]; chat: string[]; theme?: RoomTheme }[] = [
      {
        key: 'main',
        kind: 'region',
        title: `${short} 상설 지역방`,
        intro: `${short} 이웃끼리 편하게 이야기 나누는 방입니다. 동네 소식이나 궁금한 점 무엇이든 올려 주세요.`,
        tags: ['지역', '동네', '이웃'],
        chat: [...GENERIC_CHAT, '이번 주 동네 소식 있으신 분 공유해 주세요.', `${short} 쪽에 조용한 카페 생겼다던데 가 보신 분 있나요?`],
      },
      ...themes.map((theme, idx) => ({
        key: `theme:${idx}:${theme.key}`,
        kind: 'interest' as const,
        title: `${short} ${theme.suffix}`.slice(0, 30),
        intro: theme.intro,
        tags: theme.tags,
        chat: [...theme.chat, ...GENERIC_CHAT],
        theme,
      })),
    ];

    const sidoPool = bySido.get(region.sido) ?? locals;
    for (const spec of roomSpecs) {
      const roomRnd = prng(`room:${region.id}:${spec.key}`);
      const convId = demoUuid(`room:${region.id}:${spec.key}`);
      const capacity = spec.kind === 'region' ? 100 : 50;
      const memberTarget = spec.kind === 'region' ? between(roomRnd, 28, Math.min(62, sidoPool.length)) : between(roomRnd, 7, Math.min(26, sidoPool.length));
      const members = shuffle(roomRnd, sidoPool).slice(0, Math.max(2, memberTarget));
      const ownerId = spec.kind === 'interest' ? members[0]!.id : null;
      const messageCount = between(roomRnd, 6, 12);
      const bodies = shuffle(roomRnd, spec.chat).slice(0, messageCount);
      const conversationCreated = dayAgo(between(roomRnd, 20, 300));

      convRows.push([convId, 'group', bodies.length, conversationCreated, conversationCreated]);
      roomRows.push([
        convId, spec.kind, spec.title, spec.intro, spec.tags, region.id, capacity, members.length,
        true, false, ownerId, conversationCreated, true,
      ]);
      members.forEach((m, mi) => {
        participantRows.push([convId, m.id, mi === 0 && ownerId ? 'owner' : 'member', conversationCreated, bodies.length]);
      });
      bodies.forEach((body, bi) => {
        const sender = members[bi % members.length]!;
        messageRows.push([
          demoUuid(`message:${region.id}:${spec.key}:${bi}`), convId, bi + 1, sender.id,
          `demo-${region.id}-${spec.key}-${bi}`, 'text', body, new Date(conversationCreated.getTime() + bi * 3600000),
        ]);
      });
    }
  }

  log(
    `시범 데이터를 채웁니다 — 회원 ${users.length}명, 동네·장터 글 ${postRows.length}개(댓글 ${commentRows.length}, 공감 ${likeRows.length}), 모임 ${roomRows.length}개.`,
  );

  await insertChunks(pool, 'users', ['id', 'status', 'created_at', 'is_demo'], userRows);
  await insertChunks(pool, 'user_private', ['user_id', 'birth_year', 'adult_verified_at', 'identity_provider'], privateRows);
  await insertChunks(pool, 'profiles', [
    'user_id', 'nickname', 'age_band', 'gender', 'gender_public', 'region_id', 'bio', 'avatar_color',
    'show_in_nearby', 'show_last_active', 'accept_greetings', 'last_active_at', 'created_at', 'updated_at',
  ], profileRows);
  await insertChunks(pool, 'nickname_history', ['user_id', 'nickname', 'started_at'], historyRows);
  await insertChunks(pool, 'profile_interests', ['user_id', 'interest_id'], interestRows);
  await insertChunks(pool, 'posts', [
    'id', 'author_id', 'kind', 'category', 'region_id', 'title', 'body', 'price', 'item_condition',
    'market_status', 'like_count', 'comment_count', 'created_at', 'updated_at', 'is_demo',
  ], postRows);
  await insertChunks(pool, 'post_comments', ['id', 'post_id', 'author_id', 'body', 'created_at'], commentRows);
  await insertChunks(pool, 'post_likes', ['post_id', 'user_id'], likeRows);
  await insertChunks(pool, 'conversations', ['id', 'type', 'last_seq', 'created_at', 'last_message_at'], convRows);
  await insertChunks(pool, 'rooms', [
    'conversation_id', 'kind', 'title', 'intro', 'tags', 'region_id', 'capacity', 'member_count',
    'searchable', 'is_private', 'owner_id', 'created_at', 'is_demo',
  ], roomRows);
  await insertChunks(pool, 'conversation_participants', ['conversation_id', 'user_id', 'role', 'joined_at', 'last_read_seq'], participantRows);
  await insertChunks(pool, 'messages', ['id', 'conversation_id', 'seq', 'sender_id', 'client_msg_id', 'kind', 'body', 'created_at'], messageRows);

  await freshenDemoActivity(pool);
  log(`시범 데이터 입력을 마쳤습니다.`);
  return { skipped: false, users: users.length, posts: postRows.length, rooms: roomRows.length };
}

/** 0 이상 1 미만의 값을 문자열에서 뽑아내는 SQL 식(같은 행이면 항상 같은 값). */
const H01 = (seed: string, column: string) => `demo_rand01('${seed}' || ${column}::text)`;

/**
 * 시범 데이터의 시각을 "지금부터 몇 분 전"으로 다시 계산한다.
 * 고정된 날짜로 두면 며칠 뒤에는 모두 옛날 글이 되어 조용해 보이므로, 주기적으로 부른다.
 */
export async function freshenDemoActivity(pool: Pool): Promise<void> {
  // 회원: 6%는 방금(10분 내), 24%는 2시간 내, 25%는 오늘, 30%는 이번 주, 나머지는 한 달 내.
  const activity = `CASE
      WHEN ${H01('la', 'p.user_id')} < 0.06 THEN ${H01('la', 'p.user_id')} / 0.06 * 600
      WHEN ${H01('la', 'p.user_id')} < 0.30 THEN 600 + (${H01('la', 'p.user_id')} - 0.06) / 0.24 * 6600
      WHEN ${H01('la', 'p.user_id')} < 0.55 THEN 7200 + (${H01('la', 'p.user_id')} - 0.30) / 0.25 * 79200
      WHEN ${H01('la', 'p.user_id')} < 0.85 THEN 86400 + (${H01('la', 'p.user_id')} - 0.55) / 0.30 * 518400
      ELSE 604800 + (${H01('la', 'p.user_id')} - 0.85) / 0.15 * 1987200 END`;
  await pool.query(
    `UPDATE profiles p SET last_active_at = now() - make_interval(secs => (${activity}))
       FROM users u WHERE u.id = p.user_id AND u.is_demo`,
  );

  // 글: 10%는 한 시간 내, 25%는 반나절 내, 30%는 사흘 내, 25%는 일주일 내, 나머지는 2주 내.
  const postAge = `CASE
      WHEN ${H01('post', 'p.id')} < 0.10 THEN ${H01('post', 'p.id')} / 0.10 * 3600
      WHEN ${H01('post', 'p.id')} < 0.35 THEN 3600 + (${H01('post', 'p.id')} - 0.10) / 0.25 * 39600
      WHEN ${H01('post', 'p.id')} < 0.65 THEN 43200 + (${H01('post', 'p.id')} - 0.35) / 0.30 * 216000
      WHEN ${H01('post', 'p.id')} < 0.90 THEN 259200 + (${H01('post', 'p.id')} - 0.65) / 0.25 * 345600
      ELSE 604800 + (${H01('post', 'p.id')} - 0.90) / 0.10 * 604800 END`;
  await pool.query(`UPDATE posts p SET created_at = now() - make_interval(secs => (${postAge})), updated_at = now() - make_interval(secs => (${postAge})) WHERE p.is_demo`);
  await pool.query(
    `UPDATE post_comments c
        SET created_at = p.created_at + make_interval(secs => 300 + ${H01('cmt', 'c.id')} * 5400)
       FROM posts p WHERE p.id = c.post_id AND p.is_demo`,
  );

  // 모임: 방마다 마지막 대화 시각을 최근으로 당기고, 대화도 그 시각에 맞춰 다시 배치한다.
  const roomAge = `CASE
      WHEN ${H01('room', 'c.id')} < 0.15 THEN ${H01('room', 'c.id')} / 0.15 * 1800
      WHEN ${H01('room', 'c.id')} < 0.50 THEN 1800 + (${H01('room', 'c.id')} - 0.15) / 0.35 * 41400
      WHEN ${H01('room', 'c.id')} < 0.85 THEN 43200 + (${H01('room', 'c.id')} - 0.50) / 0.35 * 216000
      ELSE 259200 + (${H01('room', 'c.id')} - 0.85) / 0.15 * 604800 END`;
  await pool.query(
    `UPDATE conversations c SET last_message_at = now() - make_interval(secs => (${roomAge}))
       FROM rooms r WHERE r.conversation_id = c.id AND r.is_demo`,
  );
  await pool.query(
    `UPDATE messages m
        SET created_at = c.last_message_at - make_interval(secs => (x.mx - m.seq) * 150 + 20)
       FROM conversations c
       JOIN rooms r ON r.conversation_id = c.id AND r.is_demo
       JOIN LATERAL (SELECT max(seq) AS mx FROM messages mm WHERE mm.conversation_id = c.id) x ON true
      WHERE m.conversation_id = c.id
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = m.sender_id AND u.is_demo)`,
  );
}

const REFRESH_MS = 10 * 60 * 1000;

/**
 * 서버가 뜨 뒤에 시범 데이터를 채우고, 10분마다 활동 시각만 새로 고친다.
 * 여러 인스턴스가 동시에 떠도 한 곳만 작업하도록 세션 잠금을 잡는다. 반환값을 부르면 멈춘다.
 */
export function startDemoContent(pool: Pool): () => void {
  const log = new Logger('Demo');
  let stopped = false;
  let busy = false;

  const seed = async (): Promise<void> => {
    if (busy || stopped) return;
    busy = true;
    const client = await pool.connect().catch(() => null);
    try {
      if (client) {
        const lock = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(727002) AS ok");
        if (!lock.rows[0]?.ok) {
          log.log('다른 인스턴스가 시범 데이터를 채우는 중이라 이번에는 건너뜁니다.');
          return;
        }
      }
      try {
        await ensureDemoContent(pool, (m) => log.log(m));
      } catch (e) {
        log.warn(`시범 데이터를 채우지 못했습니다: ${(e as Error).message}`);
      }
    } finally {
      if (client) {
        await client.query('SELECT pg_advisory_unlock(727002)').catch(() => undefined);
        client.release();
      }
      busy = false;
    }
  };

  void seed();
  const timer = setInterval(() => {
    if (busy || stopped) return;
    busy = true;
    freshenDemoActivity(pool)
      .catch((e: unknown) => log.warn(`활동 시각 갱신 실패: ${(e as Error).message}`))
      .finally(() => {
        busy = false;
      });
  }, REFRESH_MS);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
