// Record Seal Monitor — vault 등록 스크립트 (P4-b)
//
// deployments 매니페스트(예: deployments/local.json)를 읽어
//   1) chain_configs UPSERT (체인 메타)
//   2) vaults UPSERT (감시 대상 + 정책 스냅샷)
// 를 수행한다. 정책 값은 매니페스트를 신뢰하지 않고 온체인 읽기로 채운다
// (registry.policyId/reviewDelay/maxValidity/vault — 스냅샷일 뿐, 승인 근거 아님).
//
// 실행 (컨테이너):
//   node scripts/register-vault.ts [매니페스트경로]
//   기본값: /app/deployments/local.json
// 환경 변수: DATABASE_URL, RS_RPC_URL (config.ts 참조)

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Pool } from "pg";
import { createPublicClient, http } from "viem";

import { normalizeAddress, registryAbi } from "../src/abi.ts";
import { loadConfig } from "../src/config.ts";

interface ManifestContract {
  registry: string;
  vault: string;
}

interface Manifest {
  network?: string;
  chainId?: number;
  contracts?: ManifestContract;
  // deployments/local.json 형식 — contracts 중 하나에서 주소 추출
  [key: string]: unknown;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const manifestPath = resolve(process.argv[2] ?? "/app/deployments/local.json");
  const manifest: Manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  // 매니페스트는 { contracts: { registry, vault } } 또는 평면 { registry, vault } 형태 허용
  const flat = (manifest.contracts ?? manifest) as Partial<ManifestContract>;
  if (!flat.registry || !flat.vault) {
    throw new Error(`매니페스트에서 registry/vault 주소를 찾을 수 없다: ${manifestPath}`);
  }
  const registry = normalizeAddress(flat.registry);
  const vault = normalizeAddress(flat.vault);
  const chainId = manifest.chainId !== undefined ? BigInt(manifest.chainId) : config.chainId;

  const publicClient = createPublicClient({ transport: http(config.rpcUrl) });
  const pool = new Pool({ connectionString: config.databaseUrl, max: 2 });

  try {
    // 컨트랙트 실재 확인 + 정책 온체인 읽기 (스냅샷)
    const onchainVault = (await publicClient.readContract({
      address: registry as `0x${string}`,
      abi: registryAbi,
      functionName: "vault",
    })) as string;
    if (normalizeAddress(onchainVault) !== vault) {
      throw new Error(`온체인 registry.vault()=${onchainVault} — 매니페스트 vault ${vault}와 불일치`);
    }
    const [policyId, reviewDelay, maxValidity] = await Promise.all([
      publicClient.readContract({ address: registry as `0x${string}`, abi: registryAbi, functionName: "policyId" }),
      publicClient.readContract({ address: registry as `0x${string}`, abi: registryAbi, functionName: "reviewDelay" }),
      publicClient.readContract({ address: registry as `0x${string}`, abi: registryAbi, functionName: "maxValidity" }),
    ]);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // 체인 메타 — mode는 provisional(즉시 표시). confirmations 정책은 RS_CONFIRMATIONS로 조정.
      await client.query(
        `INSERT INTO chain_configs (chain_id, name, mode)
         VALUES ($1, $2, 'provisional')
         ON CONFLICT (chain_id) DO UPDATE SET name = EXCLUDED.name`,
        [chainId, manifest.network ? String(manifest.network) : `chain-${chainId}`],
      );
      // 감시 대상 vault UPSERT — 이미 있으면 정책 스냅샷/시작 블록 갱신, from_block은 더 앞당기지 않는다
      await client.query(
        `INSERT INTO vaults (chain_id, address, registry_address, policy_id, review_delay, max_validity, from_block)
         VALUES ($1, $2, $3, $4, $5, $6, 0)
         ON CONFLICT (chain_id, address) DO UPDATE SET
           registry_address = EXCLUDED.registry_address,
           policy_id = EXCLUDED.policy_id,
           review_delay = EXCLUDED.review_delay,
           max_validity = EXCLUDED.max_validity`,
        [chainId, vault, registry, policyId, reviewDelay, maxValidity],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    console.log(`vault 등록 완료: chain=${chainId} registry=${registry} vault=${vault}`);
    console.log(`정책 스냅샷: policyId=${policyId} reviewDelay=${reviewDelay}s maxValidity=${maxValidity}s`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("vault 등록 실패:", err instanceof Error ? err.message : err);
  process.exit(1);
});
