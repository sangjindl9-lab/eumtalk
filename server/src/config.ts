import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type AppEnv = 'development' | 'staging' | 'production';
export type IdentityMode = 'dev' | 'live' | 'anonymous' | 'unconfigured';

export interface Brand {
  appName: string;
  appNameEn: string;
  tagline: string;
  seedColor: string;
  accentColor: string;
  operator: Record<string, string>;
}

export interface AppConfig {
  appEnv: AppEnv;
  port: number;
  databaseUrl: string;
  databaseSsl: boolean;
  redisUrl: string | null;
  dataKey: Buffer;
  phonePepper: string;
  identityProvider: string;
  identityMode: IdentityMode;
  adminToken: string | null;
  corsOrigins: string[];
  publicUrl: string;
  storage: {
    driver: 'local' | 's3';
    localDir: string;
    urlTtlSec: number;
    s3: { endpoint: string; region: string; bucket: string; accessKey: string; secretKey: string };
  };
  push: { provider: 'log' | 'fcm'; fcmServiceAccount: string | null };
  /** 가입 축하 포인트(기본 100, SIGNUP_GRANT_POINTS 로 변경, 최대 1만) */
  signupGrantPoints: number;
  iap: {
    mode: 'dev' | 'live';
    googlePackage: string | null;
    googleServiceAccount: string | null;
    appleIssuerId: string | null;
    appleKeyId: string | null;
    applePrivateKey: string | null;
    appleBundleId: string;
    iosPurchases: boolean;
    appleSandbox: boolean;
  };
  portone: { storeId: string; channelKey: string; apiSecret: string; apiBase: string };
  vision: { localModel: boolean; apiKey: string | null; apiBase: string };
  fcm: { tokenUrl: string; apiBase: string };
  /** 비어 있는 서비스를 채우는 시범 회원·모임·동네 글을 넣고 계속 최근처럼 유지할지 */
  demoSeed: boolean;
  adminEmail: string | null;
  adminPassword: string | null;
  blockedWords: string[];
  brand: Brand;
  problems: { key: string; message: string; blocking: boolean }[];
}

const DEV_DATA_KEY = '0'.repeat(64);
const DEV_PEPPER = 'dev-only-pepper';

function loadBrand(): Brand {
  const candidates = [
    process.env.BRAND_FILE,
    path.resolve(process.cwd(), '../brand/brand.json'),
    path.resolve(process.cwd(), 'brand/brand.json'),
    path.resolve(__dirname, '../../brand/brand.json'),
  ].filter(Boolean) as string[];
  for (const file of candidates) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as Brand;
    } catch {
      /* 다음 후보 확인 */
    }
  }
  return {
    appName: '이음톡',
    appNameEn: 'EUM TALK',
    tagline: '',
    seedColor: '#2F6B5E',
    accentColor: '#E8A33D',
    operator: {},
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const raw = (env.APP_ENV || (env.NODE_ENV === 'production' ? 'production' : 'development')) as AppEnv;
  const appEnv: AppEnv = ['development', 'staging', 'production'].includes(raw) ? raw : 'development';
  const problems: AppConfig['problems'] = [];

  const identityProvider = (env.IDENTITY_PROVIDER || (appEnv === 'production' ? 'none' : 'dev')).toLowerCase();
  let identityMode: IdentityMode = 'unconfigured';
  if (identityProvider === 'dev') {
    if (appEnv === 'production') {
      problems.push({
        key: 'IDENTITY_PROVIDER',
        message: '운영 환경에서는 개발용 테스트 인증을 사용할 수 없습니다. 본인확인 사업자 연동 설정이 필요합니다.',
        blocking: true,
      });
    } else {
      identityMode = 'dev';
    }
  } else if (identityProvider === 'anonymous') {
    // 본인인증 없이 익명으로 가입한다. 출생 연도와 '성인입니다' 확인은 회원 자기 신고다.
    identityMode = 'anonymous';
  } else if (identityProvider === 'none' || identityProvider === '') {
    problems.push({
      key: 'IDENTITY_PROVIDER',
      message: '본인확인(휴대폰·성인 인증) 사업자 설정이 없어 신규 가입이 중단된 상태입니다.',
      blocking: true,
    });
  } else if (identityProvider === 'portone') {
    const missing = ['PORTONE_STORE_ID', 'PORTONE_IDV_CHANNEL_KEY', 'PORTONE_API_SECRET'].filter((k) => !env[k]);
    if (missing.length) {
      problems.push({ key: 'IDENTITY_PROVIDER', message: `포트원 본인인증 설정(${missing.join(', ')})이 없어 신규 가입이 중단된 상태입니다.`, blocking: true });
    } else {
      identityMode = 'live';
    }
  } else {
    problems.push({
      key: 'IDENTITY_PROVIDER',
      message: `본인확인 사업자 "${identityProvider}"는 지원하지 않습니다(사용 가능: portone, anonymous). 신규 가입이 중단된 상태입니다.`,
      blocking: true,
    });
  }

  let dataKeyHex = env.DATA_KEY || '';
  let phonePepper = env.PHONE_PEPPER || '';
  if (dataKeyHex.length >= 32 && !/^[0-9a-fA-F]{64}$/.test(dataKeyHex)) {
    dataKeyHex = createHash('sha256').update(dataKeyHex).digest('hex');
  }
  if (!/^[0-9a-fA-F]{64}$/.test(dataKeyHex)) {
    if (appEnv === 'production') throw new Error('DATA_KEY(64자리 16진수 또는 32자 이상 문자열)가 필요합니다.');
    if (appEnv === 'staging') problems.push({ key: 'DATA_KEY', message: 'DATA_KEY가 없어 개발용 기본 키를 사용 중입니다.', blocking: false });
    dataKeyHex = DEV_DATA_KEY;
  }
  if (!phonePepper) {
    if (appEnv === 'production') throw new Error('PHONE_PEPPER가 필요합니다.');
    if (appEnv === 'staging') problems.push({ key: 'PHONE_PEPPER', message: 'PHONE_PEPPER가 없어 개발용 기본값을 사용 중입니다.', blocking: false });
    phonePepper = DEV_PEPPER;
  }
  if (!env.REDIS_URL) {
    problems.push({
      key: 'REDIS_URL',
      message: 'Redis가 연결되지 않아 서버 1대 기준 메모리 방식으로 동작합니다. 서버를 2대 이상 운영하려면 필요합니다.',
      blocking: false,
    });
  }
  if (!env.ADMIN_TOKEN) {
    problems.push({ key: 'ADMIN_TOKEN', message: 'ADMIN_TOKEN이 없어 관리자 상태 API가 비활성화되어 있습니다.', blocking: false });
  }

  const storageDriver = env.STORAGE_DRIVER === 's3' ? 's3' : 'local';
  if (storageDriver === 'local' && appEnv !== 'development') {
    problems.push({
      key: 'STORAGE_DRIVER',
      message: '사진을 서버 디스크에 저장 중입니다. 재배포하면 사라질 수 있으니 S3 호환 저장소(STORAGE_DRIVER=s3)를 설정하세요.',
      blocking: false,
    });
  }
  // FCM 서비스 계정을 따로 주지 않으면 Play 결제 확인용 서비스 계정(같은 Google Cloud 프로젝트)을 쓴다.
  const fcmAccount = env.FCM_SERVICE_ACCOUNT || env.GOOGLE_SERVICE_ACCOUNT || '';
  const pushProvider = env.PUSH_PROVIDER === 'fcm' && fcmAccount ? 'fcm' : 'log';
  if (pushProvider === 'log') {
    problems.push({ key: 'PUSH_PROVIDER', message: '푸시 발송기가 설정되지 않아 발송 기록만 남깁니다(FCM 서비스 계정 필요).', blocking: false });
  }
  const iapMode = env.IAP_MODE === 'live' ? 'live' : 'dev';
  if (iapMode === 'dev' && appEnv === 'production') {
    problems.push({ key: 'IAP_MODE', message: '스토어 결제 검증 설정이 없어 운영 환경에서 구매 처리가 중단된 상태입니다.', blocking: true });
  }
  const localImageModel = env.IMAGE_FILTER_LOCAL !== 'off';
  if (!env.GOOGLE_VISION_API_KEY && !localImageModel) {
    problems.push({
      key: 'IMAGE_FILTER',
      message: '사진 유해 콘텐츠 자동 판별이 꺼져 있습니다(GOOGLE_VISION_API_KEY 없음, IMAGE_FILTER_LOCAL=off). 현재는 형식·크기 검사와 신고 후 숨김으로만 대응합니다.',
      blocking: appEnv === 'production',
    });
  }

  return {
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ''),
    storage: {
      driver: storageDriver,
      localDir: env.MEDIA_DIR || path.resolve(process.cwd(), '.media'),
      urlTtlSec: Number(env.MEDIA_URL_TTL || 300),
      s3: {
        endpoint: (env.S3_ENDPOINT || '').replace(/\/$/, ''),
        region: env.S3_REGION || 'auto',
        bucket: env.S3_BUCKET || '',
        accessKey: env.S3_ACCESS_KEY || '',
        secretKey: env.S3_SECRET_KEY || '',
      },
    },
    push: { provider: pushProvider, fcmServiceAccount: fcmAccount || null },
    signupGrantPoints: Math.max(0, Math.min(10_000, env.SIGNUP_GRANT_POINTS === undefined || env.SIGNUP_GRANT_POINTS === '' ? 100 : Number(env.SIGNUP_GRANT_POINTS) || 0)),
    iap: {
      mode: iapMode,
      googlePackage: env.GOOGLE_PLAY_PACKAGE || null,
      googleServiceAccount: env.GOOGLE_SERVICE_ACCOUNT || null,
      appleIssuerId: env.APPLE_ISSUER_ID || null,
      appleKeyId: env.APPLE_KEY_ID || null,
      applePrivateKey: env.APPLE_PRIVATE_KEY || null,
      appleBundleId: env.APPLE_BUNDLE_ID || env.GOOGLE_PLAY_PACKAGE || 'kr.eumsoft.eumtalk',
      iosPurchases: env.IOS_PURCHASES === 'on',
      appleSandbox: env.APPLE_SANDBOX !== 'false',
    },
    portone: {
      storeId: env.PORTONE_STORE_ID || '',
      channelKey: env.PORTONE_IDV_CHANNEL_KEY || '',
      apiSecret: env.PORTONE_API_SECRET || '',
      apiBase: (env.PORTONE_API_BASE || 'https://api.portone.io').replace(/\/$/, ''),
    },
    vision: { localModel: localImageModel, apiKey: env.GOOGLE_VISION_API_KEY || null, apiBase: (env.GOOGLE_VISION_API_BASE || 'https://vision.googleapis.com').replace(/\/$/, '') },
    fcm: { tokenUrl: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', apiBase: (env.FCM_API_BASE || 'https://fcm.googleapis.com').replace(/\/$/, '') },
    // 시범 데이터: 개발 환경은 기본 꺼짐(통합 시험이 빈 DB를 전제로 한다), 그 외에는 기본 켜짐.
    demoSeed: ['on', 'true', '1'].includes((env.DEMO_SEED || '').toLowerCase())
      ? true
      : ['off', 'false', '0'].includes((env.DEMO_SEED || '').toLowerCase())
        ? false
        : appEnv !== 'development',
    adminEmail: env.ADMIN_EMAIL || null,
    adminPassword: env.ADMIN_PASSWORD || null,
    blockedWords: (env.BLOCKED_WORDS || '').split(',').map((w) => w.trim()).filter(Boolean),
    appEnv,
    port: Number(env.PORT || 3000),
    databaseUrl: env.DATABASE_URL || 'postgres://eumtalk:eumtalk@localhost:5432/eumtalk',
    databaseSsl: env.DATABASE_SSL === 'true',
    redisUrl: env.REDIS_URL || null,
    dataKey: Buffer.from(dataKeyHex, 'hex'),
    phonePepper,
    identityProvider,
    identityMode,
    adminToken: env.ADMIN_TOKEN || null,
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    brand: loadBrand(),
    problems,
  };
}

export const CONFIG = 'APP_CONFIG';
