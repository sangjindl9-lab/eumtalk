/**
 * 서버 내장 선정성 판별(NSFWJS MobileNetV2, 오픈소스·무료, 외부 호출 없음).
 * Google Vision 키가 없을 때 공개 사진을 게시 전에 검사한다. 모델은 첫 검사 때 한 번 메모리에 올린다.
 * 분류: Drawing·Neutral·Sexy·Porn·Hentai (확률 합 1)
 */
import sharp from 'sharp';

type Scores = Record<'Drawing' | 'Neutral' | 'Sexy' | 'Porn' | 'Hentai', number>;

let modelPromise: Promise<any> | null = null;

async function model() {
  if (!modelPromise) {
    modelPromise = (async () => {
      const tf = await import('@tensorflow/tfjs');
      await tf.setBackend('cpu');
      tf.enableProdMode();
      const nsfw: any = await import('nsfwjs');
      return { tf, m: await nsfw.load('MobileNetV2') };
    })().catch((e) => {
      modelPromise = null;
      throw e;
    });
  }
  return modelPromise;
}

export async function scoreImage(bytes: Buffer): Promise<Scores> {
  const { tf, m } = await model();
  const { data } = await sharp(bytes).resize(224, 224, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const x = tf.tensor3d(new Uint8Array(data), [224, 224, 3], 'int32');
  try {
    const preds: { className: keyof Scores; probability: number }[] = await m.classify(x, 5);
    const s = { Drawing: 0, Neutral: 0, Sexy: 0, Porn: 0, Hentai: 0 } as Scores;
    for (const p of preds) s[p.className] = p.probability;
    return s;
  } finally {
    x.dispose();
  }
}

/** 판정 기준: 노골적(Porn·Hentai) 0.6 이상, 둘 합 0.7 이상, 또는 선정적(Sexy) 0.95 이상이면 막는다. */
export function verdictFromScores(s: Scores): { ok: boolean; reason?: string } {
  if (s.Porn >= 0.6 || s.Hentai >= 0.6 || s.Porn + s.Hentai >= 0.7 || s.Sexy >= 0.95) return { ok: false, reason: '선정적인 사진은 올릴 수 없습니다.' };
  return { ok: true };
}
