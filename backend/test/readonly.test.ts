// Record Seal Read API — 읽기 전용 가드 테스트 (P4-c)
//
// 프로덕션 소스(backend/src/*.ts)에 쓰기 경로가 물리적으로 없음을 기계적으로 강제한다:
// SQL의 INSERT/UPDATE/DELETE/TRUNCATE/DDL 문이 어디에도 존재하지 않아야 한다
// (계획서 §5.2 "API는 읽기 전용", AGENTS.md "Monitor/API는 읽기 권한 중심").
// 시드/정리 등 쓰기 쿼리는 test/ 하니스에만 존재하며 이 스캔의 대상이 아니다 (D-039).

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";

const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

// 쓰기 DML/DDL 패턴 — 대소문자 무관. (단어 경계로 오탐 방지)
const WRITE_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "INSERT INTO", re: /\bINSERT\s+INTO\b/i },
  { name: "UPDATE ... SET", re: /\bUPDATE\b[\s\S]{0,200}?\bSET\b/i },
  { name: "DELETE FROM", re: /\bDELETE\s+FROM\b/i },
  { name: "TRUNCATE", re: /\bTRUNCATE\b/i },
  { name: "CREATE/DROP/ALTER TABLE", re: /\b(CREATE|DROP|ALTER)\s+TABLE\b/i },
  { name: "GRANT/REVOKE", re: /\b(GRANT|REVOKE)\b/i },
];

describe("읽기 전용 가드 (src 스캔)", () => {
  it("backend/src/*.ts 에 쓰기 SQL 문이 없다", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    assert.ok(files.length > 0, "src 파일이 없다");
    for (const file of files) {
      const text = readFileSync(path.join(SRC_DIR, file), "utf8");
      for (const { name, re } of WRITE_PATTERNS) {
        assert.ok(
          !re.test(text),
          `${file}: 쓰기 패턴 '${name}' 발견 — Read API는 읽기 전용이어야 한다 (계획서 §5.2).`,
        );
      }
    }
  });

  it("backend/src 에 개인키 환경 변수를 읽지 않는다", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    const keyRe = /PRIVATE_KEY/i;
    for (const file of files) {
      const text = readFileSync(path.join(SRC_DIR, file), "utf8");
      // process.env 경유 개인키 읽기 패턴만 확인한다 (주석 언급과 구분하기 위한 최소 가드).
      assert.ok(
        !/env\s*\[\s*["'`][^"'`]*PRIVATE_KEY/i.test(text) && !/env\.[A-Z_]*PRIVATE_KEY/i.test(text),
        `${file}: 개인키 환경 변수 읽기 발견 — Read API에는 개인키가 필요 없다 (AGENTS.md).`,
      );
    }
  });
});
