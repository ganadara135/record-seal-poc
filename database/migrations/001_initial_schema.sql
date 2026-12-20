-- ============================================================================
-- Record Seal — 초기 스키마 (계획서 §5.3: chain_configs, vaults, events,
-- requests_projection, indexer_checkpoints, notification_outbox, notification_delivery)
--
-- conventions:
--   - 주소는 0x 소문자 hex로 정규화해 저장한다 (비교·조인 안정성, 표시 시 재계산).
--   - 해시/식별자(bytes32)는 char(66) — "0x" + 64자리 hex.
--   - 금액(wei)은 numeric(78,0) — uint256 최대치(78자리)를 정확히 저장.
--   - status 계열 열은 CHECK 제약으로 값 집단을 고정.
--   - 민감한 값(개인키·토큰·개인정보·알림 시드)은 어떤 테이블에도 저장하지 않는다 (계획서 §5.3).
--   - 이 스키마는 어디까지나 복구 가능한 오프체인 인덱스다 — 진실 공급원은 온체인 상태다.
--
-- 적용: database/migrate.ts 가 파일당 단일 트랜잭션으로 실행한다.
--       schema_migrations 테이블은 러너가 관리하며 이 파일에 포함하지 않는다.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 체인별 구성 — Monitor/API가 참조하는 체인 메타데이터 (계획서 §5.2 /api/v1/networks).
-- mode: 확인(확정성) 정책 모드 — 예: provisional(즉시 표시) / safe / finalized (계획서 §5.1 3항).
-- ----------------------------------------------------------------------------
CREATE TABLE chain_configs (
  chain_id     bigint      PRIMARY KEY,
  name         text        NOT NULL,
  mode         text        NOT NULL,
  explorer_url text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 감시 대상 Vault 등록 — 인덱스 시작 블록(from_block) 포함.
-- 정책 값(review_delay/max_validity/policy_id)은 온체인 읽기로 채운 스냅샷이며
-- 재검증 대상이다 (캐시로 자금 실행을 승인하지 않는다 — 계획서 §5.1 8항).
-- ----------------------------------------------------------------------------
CREATE TABLE vaults (
  chain_id         bigint      NOT NULL,
  address          text        NOT NULL, -- 0x 소문자 hex
  registry_address text        NOT NULL, -- 0x 소문자 hex
  policy_id        char(66)    NOT NULL,
  review_delay     bigint      NOT NULL, -- 초 (uint64)
  max_validity     bigint      NOT NULL, -- 초 (uint64)
  from_block       bigint      NOT NULL, -- 인덱스 시작 블록
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, address)
);

-- ----------------------------------------------------------------------------
-- 온체인 이벤트 원장 — getLogs 수집 결과를 append-only로 기록한다.
-- 중복 제거 키: (chain_id, contract_address, block_hash, tx_hash, log_index)
--   — 계획서 §5.1 5항. 수집은 INSERT ... ON CONFLICT DO NOTHING 을 사용한다.
--   - reorg(체인 재구성)로 같은 log 위치가 다른 block_hash를 가지면 새 행이 된다.
--     canonical 여부는 projection 재계산으로 판단한다 (계획서 §5.1 6항).
-- args: 이벤트 인자 JSON (주의: ABI와 실행 정보에 민감한 값 금지 — 계획서 §5.3.
--       Record Seal 이벤트는 요청 메타데이터만 담아 민감값이 없다).
-- ----------------------------------------------------------------------------
CREATE TABLE events (
  id               bigserial   PRIMARY KEY,
  chain_id         bigint      NOT NULL,
  contract_address text        NOT NULL, -- 0x 소문자 hex
  event_name       text        NOT NULL,
  block_number     bigint      NOT NULL,
  block_hash       char(66)    NOT NULL,
  tx_hash          char(66)    NOT NULL,
  log_index        integer     NOT NULL,
  args             jsonb       NOT NULL,
  indexed_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_events_log_position UNIQUE (chain_id, contract_address, block_hash, tx_hash, log_index)
);

-- 범위 조회(증분 스캔)와 이벤트명 필터용
CREATE INDEX idx_events_chain_contract_block ON events (chain_id, contract_address, block_number);
CREATE INDEX idx_events_event_name ON events (event_name);

-- ----------------------------------------------------------------------------
-- 요청 상태 projection — 온체인 이벤트에서 재구축 가능한 오프체인 뷰.
-- 규칙 초안 (P4-b Monitor가 구현):
--   - RequestCreated  → 행 생성 (status='pending', action_hash·expires_at 등은 이벤트 args 기준)
--   - RequestAcknowledged → status='acknowledged', ack_at 기록
--   - RequestVetoed   → status='vetoed' (비가역)
--   - RequestConsumed / VaultTransferExecuted → status='executed' (비가역)
--   - last_event_block: 이 요청에 반영된 마지막 이벤트 블록 — 재시작/재스캔 경계.
--   - Expired는 저장하지 않는 파생 상태다 (컨트랙트와 동일 — now >= expires_at).
--   - 불일치 감지 시 온체인 getRequest/canExecute 재읽기로 재계산 (계획서 §5.1 8항).
-- ----------------------------------------------------------------------------
CREATE TABLE requests_projection (
  request_id       char(66)      PRIMARY KEY, -- 0x + 64hex (bytes32)
  chain_id         bigint        NOT NULL,
  vault            text          NOT NULL, -- 0x 소문자 hex
  requester        text          NOT NULL, -- 0x 소문자 hex
  recipient        text          NOT NULL, -- 0x 소문자 hex — 실행 시 변경 불가
  amount           numeric(78,0) NOT NULL, -- wei
  nonce            bigint        NOT NULL,
  policy_id        char(66)      NOT NULL,
  status           text          NOT NULL,
  created_at_block bigint        NOT NULL,
  ack_at           bigint, -- 미확인 NULL (초, uint64)
  expires_at       bigint        NOT NULL, -- 초, 생성 시 고정
  action_hash      char(66)      NOT NULL,
  last_event_block bigint        NOT NULL,
  updated_at       timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT ck_requests_projection_status CHECK (status IN ('pending', 'acknowledged', 'vetoed', 'executed'))
);

CREATE INDEX idx_requests_projection_chain_vault ON requests_projection (chain_id, vault);
CREATE INDEX idx_requests_projection_status ON requests_projection (status);

-- ----------------------------------------------------------------------------
-- 인덱싱 체크포인트 — 재시작·복구 시 이어서 스캔하기 위한 지점 (계획서 §5.1 2·6항).
-- contract_address NULL = 체인 전역 체크포인트.
-- UNIQUE NULLS NOT DISTINCT: NULL(전역) 행도 체인당 1개로 제한 (PostgreSQL 15+).
-- ----------------------------------------------------------------------------
CREATE TABLE indexer_checkpoints (
  chain_id         bigint      NOT NULL,
  contract_address text, -- 0x 소문자 hex, NULL = 전역
  last_block       bigint      NOT NULL,
  last_block_hash  char(66)    NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_indexer_checkpoints UNIQUE NULLS NOT DISTINCT (chain_id, contract_address)
);

-- ----------------------------------------------------------------------------
-- 알림 outbox — 이벤트 처리 트랜잭션과 함께 기록되는 발송 대기열 (계획서 §5.1 4·7항).
-- notification_id: 이벤트 키에서 결정론적으로 파생된 논리적 알림 ID —
--   네트워크 상황의 중복 전달에도 Sent 한 번으로 보장하기 위한 식별자 (계획서 §5.1 7항).
-- channel: 'log'(첫 구현 — Portal 이벤트 목록/SSE) — 이후 이메일 또는 Telegram 중 하나.
-- status: pending → delivered / failed. 반복 발송 방지와 시도 이력은 delivery 테이블이 담당.
-- ----------------------------------------------------------------------------
CREATE TABLE notification_outbox (
  id              bigserial   PRIMARY KEY,
  notification_id char(66)    NOT NULL UNIQUE, -- 결정론적 파생 알림 ID
  event_id        bigint      NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  channel         text        NOT NULL DEFAULT 'log',
  status          text        NOT NULL DEFAULT 'pending',
  attempts        integer     NOT NULL DEFAULT 0,
  available_at    timestamptz NOT NULL DEFAULT now(), -- 재시도 가능 시각 (지수 백오프)
  created_at      timestamptz NOT NULL DEFAULT now(),
  delivered_at    timestamptz,
  last_error      text,
  CONSTRAINT ck_notification_outbox_status CHECK (status IN ('pending', 'delivered', 'failed'))
);

-- 만료(재시도 대상) 스캔용: 대기 중이면서 available_at이 지난 행
CREATE INDEX idx_notification_outbox_due ON notification_outbox (status, available_at);

-- ----------------------------------------------------------------------------
-- 알림 발송 시도 이력 — 성공/실패/지연 로그 (계획서 §5.1 7항).
-- ----------------------------------------------------------------------------
CREATE TABLE notification_delivery (
  id           bigserial   PRIMARY KEY,
  outbox_id    bigint      NOT NULL REFERENCES notification_outbox (id) ON DELETE CASCADE,
  channel      text        NOT NULL,
  status       text        NOT NULL,
  detail       text,
  attempted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_notification_delivery_outbox ON notification_delivery (outbox_id);
