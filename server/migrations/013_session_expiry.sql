-- 사용자 세션 만료(90일). 기존 세션은 만든 날 + 90일로 채워 지금 로그인한 사용자가 끊기지 않게 한다.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS expires_at timestamptz;
UPDATE sessions SET expires_at = created_at + interval '90 days' WHERE expires_at IS NULL;
UPDATE sessions SET expires_at = now() + interval '30 days' WHERE expires_at IS NOT NULL AND expires_at < now();
ALTER TABLE sessions ALTER COLUMN expires_at SET DEFAULT (now() + interval '90 days');
ALTER TABLE sessions ALTER COLUMN expires_at SET NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
