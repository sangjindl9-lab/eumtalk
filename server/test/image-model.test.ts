/** 서버 내장 사진 판별(NSFWJS): 모델이 실제로 돌고, 판정 기준이 맞는지 본다. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { scoreImage, verdictFromScores } from '../src/common/local-image-model';

test('판정 기준: 노골적·선정적 점수가 높으면 막고, 평범하면 통과', () => {
  const base = { Drawing: 0, Neutral: 0, Sexy: 0, Porn: 0, Hentai: 0 };
  assert.equal(verdictFromScores({ ...base, Neutral: 0.9, Sexy: 0.1 }).ok, true);
  assert.equal(verdictFromScores({ ...base, Porn: 0.65 }).ok, false);
  assert.equal(verdictFromScores({ ...base, Porn: 0.4, Hentai: 0.35 }).ok, false);
  assert.equal(verdictFromScores({ ...base, Sexy: 0.8, Neutral: 0.2 }).ok, true);
  assert.equal(verdictFromScores({ ...base, Sexy: 0.96 }).ok, false);
});

test('내장 모델: 평범한 사진은 통과하고 점수 합이 1에 가깝다', { timeout: 120_000 }, async () => {
  const img = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 90, g: 140, b: 200 } } }).jpeg().toBuffer();
  const s = await scoreImage(img);
  const sum = Object.values(s).reduce((a, b) => a + b, 0);
  assert.ok(sum > 0.98 && sum < 1.02, `합 ${sum}`);
  assert.equal(verdictFromScores(s).ok, true);
});
