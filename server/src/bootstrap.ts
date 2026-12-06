import 'reflect-metadata';
import { INestApplication, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as express from 'express';
import { AdminService } from './admin/admin.service';
import { AppModule } from './app.module';
import { AllErrorsFilter } from './common/errors';
import { AppConfig } from './config';
import { Db } from './db/db';
import { migrate } from './db/migrate';
import { startDemoContent } from './demo/demo-content';
import { Realtime } from './realtime/realtime';

/** 관리자 웹·API·로컬 개발 화면. CORS_ORIGINS 가 없을 때 허용하는 기본 출처다. */
const DEFAULT_CORS_ORIGINS = [
  'https://eumtalk-admin.onrender.com',
  'https://eumtalk-api.onrender.com',
  'http://localhost:3100',
  'http://127.0.0.1:3100',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:8081',
  'http://127.0.0.1:8081',
];

function allowedOrigins(cfg: AppConfig): string[] {
  const list = cfg.corsOrigins.length ? [...cfg.corsOrigins] : [...DEFAULT_CORS_ORIGINS];
  if (cfg.appEnv !== 'production') {
    for (const o of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3100', 'http://127.0.0.1:3100']) {
      if (!list.includes(o)) list.push(o);
    }
  }
  return list;
}

export async function createServer(cfg: AppConfig, opts: { logger?: boolean; autoMigrate?: boolean } = {}): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forConfig(cfg), { logger: opts.logger === false ? false : ['log', 'warn', 'error'] });
  // 사진 업로드는 본문에 이미지 바이트를 그대로 받는다.
  app.use('/v1/media', express.raw({ type: ['image/*', 'application/octet-stream'], limit: '12mb' }));

  // 기본 보안 헤더. 프록시(Render) 뒤에서도 동작하도록 요청마다 붙인다.
  app.use((_req: any, res: any, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (cfg.publicUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    next();
  });
  (app.getHttpAdapter().getInstance() as any).disable('x-powered-by');

  // 출처를 제한한다. 네이티브 앱처럼 Origin 이 없는 요청은 그대로 허용한다.
  const origins = allowedOrigins(cfg);
  app.enableCors({
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => {
      if (!origin) return cb(null, true);
      cb(null, origins.includes(origin));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['authorization', 'content-type', 'x-platform', 'x-admin-token'],
    maxAge: 600,
  });
  app.useGlobalFilters(new AllErrorsFilter());
  (app.getHttpAdapter().getInstance() as any).set('trust proxy', 1);
  if (opts.autoMigrate !== false) {
    const log = new Logger('Migrate');
    await migrate(app.get(Db).pool, (m) => log.log(m));
  }
  await app.get(AdminService).ensureOwner().catch((e) => new Logger('Admin').error(`최초 소유자 계정 준비 실패: ${(e as Error).message}`));
  await app.listen(cfg.port, '0.0.0.0');
  app.get(Realtime).attach(app.getHttpServer());
  // 비어 보이지 않도록 시범 회원·모임·동네 글을 채우고 활동 시각을 계속 최근으로 유지한다.
  // 응답이 늦어지지 않게 서버를 띄운 뒤 백그라운드에서 진행한다.
  if (cfg.demoSeed) startDemoContent(app.get(Db).pool);
  return app;
}
