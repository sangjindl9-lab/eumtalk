/**
 * App Store(StoreKit 2) 거래 서명 확인: 키 없이 x5c 인증서 사슬과 ES256 서명을 검사한다.
 * fixtures/ 의 인증서·키는 시험 전용으로 만든 가짜 사슬이다(Apple 것이 아님).
 */
import assert from 'node:assert/strict';
import { createSign, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { appleTransactionFromPayload, verifyAppleJws } from '../src/points/store';

const fx = (f: string) => readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const der = (pem: string) => new X509Certificate(pem).raw.toString('base64');
const root = new X509Certificate(fx('root.pem'));

function signJws(payload: unknown, chain = [fx('leaf.pem'), fx('inter.pem'), fx('root.pem')]) {
  const h = Buffer.from(JSON.stringify({ alg: 'ES256', x5c: chain.map(der) })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createSign('SHA256').update(`${h}.${p}`).sign({ key: fx('leaf.key'), dsaEncoding: 'ieee-p1363' });
  return `${h}.${p}.${sig.toString('base64url')}`;
}

const tx = { bundleId: 'kr.eumsoft.eumtalk', productId: 'eumtalk.points.100', transactionId: '2000000123', originalTransactionId: '2000000123', environment: 'Sandbox' };
const cfg: any = { iap: { appleBundleId: 'kr.eumsoft.eumtalk' } };

test('올바른 사슬과 서명이면 본문을 돌려준다', () => {
  const out = verifyAppleJws(signJws(tx), root.fingerprint256);
  assert.equal(out.transactionId, '2000000123');
  const t = appleTransactionFromPayload(cfg, out);
  assert.equal(t.store, 'apple');
  assert.equal(t.productId, 'eumtalk.points.100');
  assert.equal(t.expiresAt, null);
});

test('Apple 루트 인증서가 아니면 거부한다(기본 지문)', () => {
  assert.throws(() => verifyAppleJws(signJws(tx)), /Apple/);
});

test('본문을 바꾸면 서명 확인에 실패한다', () => {
  const [h, , s] = signJws(tx).split('.');
  const forged = Buffer.from(JSON.stringify({ ...tx, productId: 'eumtalk.points.1200' })).toString('base64url');
  assert.throws(() => verifyAppleJws(`${h}.${forged}.${s}`, root.fingerprint256));
});

test('사슬 순서가 틀리면 거부한다', () => {
  assert.throws(() => verifyAppleJws(signJws(tx, [fx('leaf.pem'), fx('root.pem'), fx('inter.pem')]), root.fingerprint256));
});

test('다른 앱의 거래는 거부한다', () => {
  assert.throws(() => appleTransactionFromPayload(cfg, { ...tx, bundleId: 'com.other.app' }), /다른 앱/);
});

test('구독 만료 시각을 읽는다', () => {
  const exp = Date.now() + 30 * 86400_000;
  const t = appleTransactionFromPayload(cfg, verifyAppleJws(signJws({ ...tx, productId: 'eumtalk.premium.monthly', expiresDate: exp }), root.fingerprint256));
  assert.equal(t.expiresAt?.getTime(), exp);
});
