import { CanActivate, createParamDecorator, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { sha256 } from './crypto';
import { AppError } from './errors';
import { Db } from '../db/db';

const lastTouch = new Map<string, number>();
const lastSessionTouch = new Map<string, number>();
const lastAccess = new Map<string, number>();

// 방문자 카운터(eum-visitors)에 '오늘 접속한 회원'을 알린다. 회원 ID 는 해시로만 보내고, 실패해도 무시한다.
const VISITOR_URL = process.env.VISITOR_COUNTER_URL || 'https://eum-visitors-production.up.railway.app/api/app-hit';
const VISITOR_KEY = process.env.VISITOR_COUNTER_KEY || '';
function reportVisit(userId: string, platform: string | null) {
  if (!VISITOR_KEY) return;
  fetch(VISITOR_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-key': VISITOR_KEY },
    body: JSON.stringify({ app: 'eumtalk.app', uid: sha256(`eumtalk|${userId}`), platform }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(Db) private readonly db: Db) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers['authorization'] || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) throw new AppError(401, 'UNAUTHORIZED', '로그인이 필요합니다.');
    const row = await this.db.one<{ id: string; user_id: string; status: string; suspended_until: Date | null }>(
      `SELECT s.id, s.user_id, u.status, u.suspended_until FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [sha256(token)],
    );
    if (!row || row.status === 'deleted') throw new AppError(401, 'UNAUTHORIZED', '로그인이 필요합니다.');
    if (row.status === 'suspended') {
      if (row.suspended_until && new Date(row.suspended_until) <= new Date()) {
        // 정지 기간이 끝났으면 다음 요청에서 바로 풀린다.
        await this.db.query(`UPDATE users SET status = 'active', suspended_until = NULL WHERE id = $1 AND status = 'suspended'`, [row.user_id]);
      } else {
        // 정지 중에도 조치 내용 확인, 이의신청, 문의, 로그아웃, 계정 삭제는 할 수 있다.
        const path: string = (req.originalUrl || req.url || '').split('?')[0];
        const allowed = ['/v1/me', '/v1/notices', '/v1/sanctions', '/v1/appeals', '/v1/inquiries', '/v1/announcements', '/v1/auth/logout'];
        const ok = allowed.includes(path) || path.startsWith('/v1/notices/') || (path === '/v1/me' && ['GET', 'DELETE'].includes(req.method));
        if (!ok || (path === '/v1/me' && !['GET', 'DELETE'].includes(req.method))) {
          const until = row.suspended_until ? new Date(row.suspended_until).toISOString() : null;
          throw new AppError(403, 'SUSPENDED', '이용이 정지된 계정입니다. 내 정보에서 조치 내용을 확인하고 이의신청할 수 있습니다.', { until });
        }
      }
    }
    req.userId = row.user_id;
    req.sessionId = row.id;

    // 접속 기록(통신사실확인자료): 같은 세션·같은 IP 는 10분에 한 번만 남긴다. 90일 뒤 자동 삭제된다.
    const ip = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    const accessKey = `${row.id}|${ip}`;
    const nowMs = Date.now();
    if ((lastAccess.get(accessKey) || 0) < nowMs - 600_000) {
      lastAccess.set(accessKey, nowMs);
      if (lastAccess.size > 200000) lastAccess.clear();
      const platform = ['android', 'ios', 'web'].includes(String(req.headers['x-platform'])) ? String(req.headers['x-platform']) : null;
      this.db
        .query('INSERT INTO access_logs (user_id, session_id, ip, user_agent, platform) VALUES ($1, $2, $3, $4, $5)', [
          row.user_id,
          row.id,
          ip || 'unknown',
          String(req.headers['user-agent'] || '').slice(0, 300),
          platform,
        ])
        .catch(() => undefined);
      reportVisit(row.user_id, platform);
    }

    // 최근 활동 시각(프로필·세션)은 1분에 한 번만 갱신한다.
    const now = Date.now();
    if ((lastTouch.get(row.user_id) || 0) < now - 60_000) {
      lastTouch.set(row.user_id, now);
      if (lastTouch.size > 100000) lastTouch.clear();
      this.db
        .query('UPDATE profiles SET last_active_at = now() WHERE user_id = $1', [row.user_id])
        .catch(() => undefined);
    }
    if ((lastSessionTouch.get(row.id) || 0) < now - 60_000) {
      lastSessionTouch.set(row.id, now);
      if (lastSessionTouch.size > 100000) lastSessionTouch.clear();
      this.db.query('UPDATE sessions SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => undefined);
    }
    return true;
  }
}

export const UserId = createParamDecorator((_d: unknown, ctx: ExecutionContext): string => ctx.switchToHttp().getRequest().userId);
export const SessionId = createParamDecorator((_d: unknown, ctx: ExecutionContext): string => ctx.switchToHttp().getRequest().sessionId);
