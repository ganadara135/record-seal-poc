// Record Seal Monitor — 단위 테스트 (P4-b)
//
// 의존성 없는 순수 함수 검증: 지수 백오프(M01 일부), 블록 범위 분할,
// 결정론적 notification_id(M02 기반), 주소 정규화, projection 상태 매핑,
// 테스트 DB 가드(M03 요건).
//
// 실행 (컨테이너): node --test test/unit.test.ts

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { computeBackoffDelay, splitBlockRange } from "../src/backoff.ts";
import { normalizeAddress } from "../src/abi.ts";
import { eventNameToStatus, STATUS_RANK } from "../src/projection.ts";
import { deriveNotificationId } from "../src/notificationId.ts";
import { assertTestDatabase, TEST_DB_NAME } from "./guard.ts";

describe("computeBackoffDelay — 지수 백오프 (M01)", () => {
  it("attempt별 base*2^attempt, max 상한", () => {
    assert.equal(computeBackoffDelay(0), 1000);
    assert.equal(computeBackoffDelay(1), 2000);
    assert.equal(computeBackoffDelay(2), 4000);
    assert.equal(computeBackoffDelay(3), 8000);
    assert.equal(computeBackoffDelay(4), 16000);
    assert.equal(computeBackoffDelay(5), 30000); // 32000 → 상한 30000
    assert.equal(computeBackoffDelay(10), 30000);
  });

  it("커스텀 base/max", () => {
    assert.equal(computeBackoffDelay(0, 500, 1500), 500);
    assert.equal(computeBackoffDelay(1, 500, 1500), 1000);
    assert.equal(computeBackoffDelay(2, 500, 1500), 1500);
  });

  it("음수 attempt는 거부", () => {
    assert.throws(() => computeBackoffDelay(-1), /0 이상/);
  });
});

describe("splitBlockRange — 조회 범위 분할 (M01)", () => {
  it("정확히 나누어떨어지는 경우", () => {
    assert.deepEqual(splitBlockRange(0n, 9n, 5n), [[0n, 4n], [5n, 9n]]);
  });

  it("마지막 청크가 짧은 경우", () => {
    assert.deepEqual(splitBlockRange(10n, 14n, 3n), [[10n, 12n], [13n, 14n]]);
  });

  it("from > to면 빈 배열", () => {
    assert.deepEqual(splitBlockRange(5n, 4n, 10n), []);
  });

  it("단일 블록", () => {
    assert.deepEqual(splitBlockRange(7n, 7n, 5000n), [[7n, 7n]]);
  });

  it("chunkSize < 1은 거부", () => {
    assert.throws(() => splitBlockRange(0n, 1n, 0n), /1 이상/);
  });
});

describe("deriveNotificationId — 결정론적 알림 ID (M02 기반)", () => {
  const base = {
    chainId: 31337,
    contractAddress: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
    blockHash: "0x" + "ab".repeat(32),
    txHash: "0x" + "cd".repeat(32),
    logIndex: 0,
  };

  it("같은 입력 → 같은 ID (결정론)", () => {
    assert.equal(deriveNotificationId(base), deriveNotificationId({ ...base }));
  });

  it("5-tuple 각각이 바뀌면 다른 ID", () => {
    const id = deriveNotificationId(base);
    assert.notEqual(id, deriveNotificationId({ ...base, chainId: 1 }));
    assert.notEqual(id, deriveNotificationId({ ...base, contractAddress: "0x" + "11".repeat(20) }));
    assert.notEqual(id, deriveNotificationId({ ...base, blockHash: "0x" + "01".repeat(32) }));
    assert.notEqual(id, deriveNotificationId({ ...base, txHash: "0x" + "02".repeat(32) }));
    assert.notEqual(id, deriveNotificationId({ ...base, logIndex: 1 }));
  });

  it("0x + 64hex 형식, 대문자 입력도 동일하게 정규화", () => {
    const id = deriveNotificationId(base);
    assert.match(id, /^0x[0-9a-f]{64}$/);
    assert.equal(
      deriveNotificationId({ ...base, contractAddress: base.contractAddress.toUpperCase() }),
      id,
    );
  });
});

describe("normalizeAddress — D-025 소문자 정규화", () => {
  it("대문자 → 소문자", () => {
    const upper = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
    assert.equal(normalizeAddress(upper), upper.toLowerCase());
  });

  it("형식이 잘못되면 throw", () => {
    assert.throws(() => normalizeAddress("5fbd"), /잘못된 주소/);
    assert.throws(() => normalizeAddress("0x1234"), /잘못된 주소/);
  });
});

describe("projection 상태 매핑 (§8.3)", () => {
  it("이벤명 → 상태", () => {
    assert.equal(eventNameToStatus("RequestCreated"), "pending");
    assert.equal(eventNameToStatus("RequestAcknowledged"), "acknowledged");
    assert.equal(eventNameToStatus("RequestVetoed"), "vetoed");
    assert.equal(eventNameToStatus("RequestConsumed"), "executed");
    assert.equal(eventNameToStatus("VaultTransferExecuted"), "executed");
    assert.equal(eventNameToStatus("VaultBound"), undefined);
  });

  it("비가역 rank — vetoed/executed가 pending/acknowledged보다 항상 높음", () => {
    assert.ok(STATUS_RANK.vetoed > STATUS_RANK.pending);
    assert.ok(STATUS_RANK.executed > STATUS_RANK.acknowledged);
    assert.ok(STATUS_RANK.acknowledged > STATUS_RANK.pending);
  });
});

describe("assertTestDatabase — TRUNCATE 가드 (M03 요건)", () => {
  it("record_seal_test만 허용", () => {
    assert.doesNotThrow(() =>
      assertTestDatabase("postgres://record_seal:record_seal@postgres:5432/record_seal_test"),
    );
  });

  it("메인 DB는 거부", () => {
    assert.throws(
      () => assertTestDatabase("postgres://record_seal:record_seal@postgres:5432/record_seal"),
      new RegExp(TEST_DB_NAME),
    );
  });

  it("DB 이름 없으면 거부", () => {
    assert.throws(() => assertTestDatabase("postgres://record_seal:record_seal@postgres:5432/"), /거부|잘못/);
  });

  it("형식 오류는 거부", () => {
    assert.throws(() => assertTestDatabase("not-a-url"), /거부|잘못/);
  });
});
