-- 비어 있는 서비스를 채우는 시범(가상) 회원·게시글·모임을 실제 데이터와 구분해 표시한다.
-- 관리자 화면·통계에서 is_demo 로 걸러 낼 수 있고, 실제 회원 데이터에는 영향이 없다.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS users_is_demo_idx ON users (id) WHERE is_demo;
CREATE INDEX IF NOT EXISTS posts_is_demo_idx ON posts (id) WHERE is_demo;
CREATE INDEX IF NOT EXISTS rooms_is_demo_idx ON rooms (conversation_id) WHERE is_demo;

-- 문자열 하나로 0 이상 1 미만의 값을 만드는 함수. 같은 행이면 언제 계산해도 같은 값이 나온다.
-- 시범 데이터의 "몇 분 전 활동"·"몇 분 전 글"을 주기적으로 다시 계산할 때 쓴다.
CREATE OR REPLACE FUNCTION demo_rand01(seed text) RETURNS double precision
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ((('x' || substr(md5(seed), 1, 8))::bit(32)::int & 2147483647)::numeric / 2147483647.0)::double precision
$$;
