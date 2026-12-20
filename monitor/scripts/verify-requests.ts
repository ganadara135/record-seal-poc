// Record Seal Monitor — projection 검증 스크립트 (P4-b)
//
// 오프체인 projection이 온체인 진실과 일치하는지 대조한다 (계획서 §5.1 8항).
// 대조 항목 (projection 행마다):
//   - getRequest(requestId): status·vault·requester·recipient·amount·nonce·expiresAt·actionHash 일치
//   - verifyActionHash(requestId): true
//
// 실행 (컨테이너):
//   node scripts/verify-requests.ts [requestId ...]   — 인자 없으면 projection 전체
// 환경 변수: DATABASE_URL, RS_RPC_URL

import { Pool } from "pg";
import { createPublicClient, http, type PublicClient } from "viem";

import { normalizeAddress, registryAbi } from "../src/abi.ts";
import { loadConfig } from "../src/config.ts";

interface ProjectionRow {
  requestId: string;
  chainId: bigint;
  vault: string;
  registryAddress: string;
  requester: string;
  recipient: string;
  amount: string; // numeric — pg는 문자열로 반환
  nonce: string;
  status: string;
  expiresAt: string;
  actionHash: string;
}

interface CheckResult {
  requestId: string;
  ok: boolean;
  problems: string[];
}

// projection 상태(text) → 온체인 Status enum(uint8), RecordSealRegistry.sol 선언 순서
const STATUS_TO_ONCHAIN: Record<string, number> = {
  pending: 0,
  acknowledged: 1,
  vetoed: 2,
  executed: 3,
};

const SELECT_JOIN = `SELECT rp.request_id, rp.chain_id, rp.vault, rp.requester, rp.recipient,
       rp.amount::text AS amount, rp.nonce::text AS nonce, rp.status,
       rp.expires_at::text AS expires_at, rp.action_hash, v.registry_address
  FROM requests_projection rp
  JOIN vaults v ON v.chain_id = rp.chain_id AND v.address = rp.vault`;

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = new Pool({ connectionString: config.databaseUrl, max: 2 });
  const publicClient = createPublicClient({ transport: http(config.rpcUrl) });
  const requestedIds = process.argv.slice(2).map((a) => a.toLowerCase());

  try {
    let rows: ProjectionRow[];
    if (requestedIds.length > 0) {
      const res = await pool.query(`${SELECT_JOIN} WHERE rp.request_id = ANY($1)`, [requestedIds]);
      rows = res.rows.map(toRow);
      const found = new Set(rows.map((r) => r.requestId));
      for (const id of requestedIds) {
        if (!found.has(id)) console.log(`FAIL ${id} — projection에 없음`);
      }
    } else {
      const res = await pool.query(`${SELECT_JOIN} ORDER BY rp.created_at_block ASC`);
      rows = res.rows.map(toRow);
    }

    if (rows.length === 0 && requestedIds.length === 0) {
      console.log("검증할 projection 행이 없다.");
      return;
    }

    const results: CheckResult[] = [];
    for (const row of rows) {
      results.push(await verifyOne(publicClient, row));
    }

    // 요약 리포트
    let failures = 0;
    for (const r of results) {
      if (r.ok) {
        console.log(`PASS ${r.requestId}`);
      } else {
        failures += 1;
        console.log(`FAIL ${r.requestId}`);
        for (const p of r.problems) console.log(`  - ${p}`);
      }
    }
    console.log(`\n검증 요약: 전체 ${results.length}건, 통과 ${results.length - failures}건, 실패 ${failures}건`);
    if (failures > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

function toRow(r: any): ProjectionRow {
  return {
    requestId: String(r.request_id),
    chainId: BigInt(r.chain_id),
    vault: String(r.vault),
    registryAddress: String(r.registry_address),
    requester: String(r.requester),
    recipient: String(r.recipient),
    amount: String(r.amount),
    nonce: String(r.nonce),
    status: String(r.status),
    expiresAt: String(r.expires_at),
    actionHash: String(r.action_hash),
  };
}

async function verifyOne(publicClient: PublicClient, row: ProjectionRow): Promise<CheckResult> {
  const problems: string[] = [];
  const registry = row.registryAddress as `0x${string}`;
  const requestId = row.requestId as `0x${string}`;

  const req = (await publicClient.readContract({
    address: registry,
    abi: registryAbi,
    functionName: "getRequest",
    args: [requestId],
  })) as any;

  const expectedStatus = STATUS_TO_ONCHAIN[row.status];
  if (expectedStatus === undefined) {
    problems.push(`알 수 없는 projection 상태: ${row.status}`);
  } else if (Number(req.status) !== expectedStatus) {
    problems.push(`status 불일치: projection=${row.status} vs 온체인=${req.status}`);
  }
  if (normalizeAddress(String(req.vault)) !== row.vault) {
    problems.push(`vault 불일치: 온체인=${req.vault} projection=${row.vault}`);
  }
  if (normalizeAddress(String(req.requester)) !== row.requester) {
    problems.push(`requester 불일치: 온체인=${req.requester} projection=${row.requester}`);
  }
  if (normalizeAddress(String(req.recipient)) !== row.recipient) {
    problems.push(`recipient 불일치: 온체인=${req.recipient} projection=${row.recipient}`);
  }
  if (req.amount.toString() !== row.amount) {
    problems.push(`amount 불일치: 온체인=${req.amount} projection=${row.amount}`);
  }
  if (req.nonce.toString() !== row.nonce) {
    problems.push(`nonce 불일치: 온체인=${req.nonce} projection=${row.nonce}`);
  }
  if (req.expiresAt.toString() !== row.expiresAt) {
    problems.push(`expiresAt 불일치: 온체인=${req.expiresAt} projection=${row.expiresAt}`);
  }
  if (String(req.actionHash).toLowerCase() !== row.actionHash) {
    problems.push(`actionHash 불일치: 온체인=${req.actionHash} projection=${row.actionHash}`);
  }

  const hashOk = (await publicClient.readContract({
    address: registry,
    abi: registryAbi,
    functionName: "verifyActionHash",
    args: [requestId],
  })) as boolean;
  if (!hashOk) problems.push("verifyActionHash = false (actionHash 재계산 불일치)");

  return { requestId: row.requestId, ok: problems.length === 0, problems };
}

main().catch((err) => {
  console.error("검증 실패:", err instanceof Error ? err.message : err);
  process.exit(1);
});
