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

export async function createServer(cfg: AppConfig, opts: { logger?: boolean; autoMigrate?: boolean } = {}): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forConfig(cfg), { logger: opts.logger === false ? false : ['log', 'warn', 'error'] });
  // 사진 업로드는 본문에 이미지 바이트를 그대로 받는다.
  app.use('/v1/media', express.raw({ type: ['image/*', 'application/octet-stream'], limit: '12mb' }));
  app.useGlobalFilters(new AllErrorsFilter());
  app.enableCors({ origin: cfg.corsOrigins.length ? cfg.corsOrigins : true });
  (app.getHttpAdapter().getInstance() as any).set('trust proxy', 1);
  if (opts.autoMigrate !== false) {
    const log = new Logger('Migrate');
    await migrate(app.get(Db).pool, (m) => log.log(m));
  }
  await app.get(AdminService).ensureOwner().catch(() => undefined);
  await app.listen(cfg.port, '0.0.0.0');
  app.get(Realtime).attach(app.getHttpServer());
  // 비어 보이지 않도록 시범 회원·모임·동네 글을 채우고 활동 시각을 계속 최근으로 유지한다.
  // 응답이 늦어지지 않게 서버를 띄운 뒤 백그라운드에서 진행한다.
  if (cfg.demoSeed) startDemoContent(app.get(Db).pool);
  return app;
}
