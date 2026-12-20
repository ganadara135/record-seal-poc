// Record Seal Monitor — 데모 시나리오 하니스 (P4-b)
//
// ⚠️ 테스트/데모 하니스다 — 프로덕션 Monitor 코드(src/)가 아니다.
// Hardhat 기본 테스트 계정(공개 mnemonic)을 사용하고 chain ID 31337이 아니면
// 즉시 중단한다. 실제 자산 키는 어떤 경우에도 사용하지 않는다.
//
// 이미 배포된 registry/vault(매니페스트 참조)에 감사 흐름 트랜잭션을 생성한다:
//   A: 요청 → ACK                      (projection: acknowledged)
//   B: 요청 → 거부                     (projection: vetoed)
//   C: 요청 → ACK → 검토시간 경과 → 실행 (projection: executed + VaultTransferExecuted)
//
// 실행 (컨테이너):
//   node scripts/demo-scenario.ts [매니페스트경로]   — 기본 /app/deployments/local.json

import { readFileSync } from "node:fs";

import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  parseEventLogs,
  type Abi,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

const rpcUrl = process.env.RS_RPC_URL ?? "http://127.0.0.1:8545";
const artifactsDir = process.env.RS_ARTIFACTS_DIR ?? "/app/blockchain/artifacts";
const MNEMONIC = "test test test test test test test test test test test junk";
const DEPOSIT = parseEther("1");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function loadArtifact(name: string): { abi: Abi } {
  const parsed = JSON.parse(readFileSync(`${artifactsDir}/contracts/RecordSeal${name}.sol/RecordSeal${name}.json`, "utf8"));
  if (!Array.isArray(parsed.abi)) throw new Error(`아티팩트 형식이 잘못됐다: ${name}`);
  return { abi: parsed.abi as Abi };
}

async function main(): Promise<void> {
  // 체인 가드 — 데모 계정은 로컬 Hardhat(31337)에서만 사용한다
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
  });
  const body = (await res.json()) as { result?: string };
  if (BigInt(body.result ?? "0") !== 31337n) {
    throw new Error(`chainId ${body.result} — 31337이 아니다. 데모 하니스를 중단한다.`);
  }

  const manifestPath = process.argv[2] ?? "/app/deployments/local.json";
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    contracts: { registry: string; vault: string };
  };
  const registry = manifest.contracts.registry as `0x${string}`;
  const vault = manifest.contracts.vault as `0x${string}`;

  const registryAbi = loadArtifact("Registry").abi;
  const vaultAbi = loadArtifact("Vault").abi;

  // 역할 — 매니페스트 roles와 동일한 Hardhat 기본 계정 (0=실행자, 1=감사자, 2=요청자, 3=수취인)
  const deployer = mnemonicToAccount(MNEMONIC, { addressIndex: 0 });
  const auditor = mnemonicToAccount(MNEMONIC, { addressIndex: 1 });
  const requester = mnemonicToAccount(MNEMONIC, { addressIndex: 2 });
  const recipient = mnemonicToAccount(MNEMONIC, { addressIndex: 3 });
  const dep = createWalletClient({ account: deployer, chain: hardhat, transport: http(rpcUrl) });
  const aud = createWalletClient({ account: auditor, chain: hardhat, transport: http(rpcUrl) });
  const req = createWalletClient({ account: requester, chain: hardhat, transport: http(rpcUrl) });
  const pub = createPublicClient({ chain: hardhat, transport: http(rpcUrl) });

  // 예치 (감사 흐름에 필요한 잔고 확보)
  const bal = await pub.getBalance({ address: vault });
  if (bal < DEPOSIT) {
    const h = await dep.writeContract({ abi: vaultAbi, address: vault, functionName: "deposit", value: DEPOSIT - bal });
    await pub.waitForTransactionReceipt({ hash: h });
    console.log(`예치: ${DEPOSIT - bal} wei → vault ${vault}`);
  }

  const reviewDelay = (await pub.readContract({ address: registry, abi: registryAbi, functionName: "reviewDelay" })) as bigint;

  const requestOf = async (amount: bigint): Promise<Hex> => {
    const h = await req.writeContract({
      abi: vaultAbi, address: vault, functionName: "requestTransfer",
      args: [recipient.address, amount, 600n],
    });
    const receipt = await pub.waitForTransactionReceipt({ hash: h });
    const created = (parseEventLogs({ abi: registryAbi, logs: receipt.logs, strict: false }) as unknown as
      Array<{ eventName: string; args: Record<string, unknown> }>).find((e) => e.eventName === "RequestCreated");
    if (!created) throw new Error("RequestCreated 이벤트 없음");
    return created.args.requestId as Hex;
  };

  const ackOf = async (requestId: Hex): Promise<void> => {
    const h = await aud.writeContract({ abi: registryAbi, address: registry, functionName: "acknowledge", args: [requestId] });
    await pub.waitForTransactionReceipt({ hash: h });
  };

  // A: 정상 경로 (요청 → ACK)
  const a = await requestOf(parseEther("0.5"));
  await ackOf(a);
  console.log(`A 요청+ACK: ${a}`);

  // B: 거부 경로 (요청 → veto)
  const b = await requestOf(parseEther("0.25"));
  {
    const h = await aud.writeContract({ abi: registryAbi, address: registry, functionName: "veto", args: [b] });
    await pub.waitForTransactionReceipt({ hash: h });
  }
  console.log(`B 요청+veto: ${b}`);

  // C: 실행 경로 (요청 → ACK → 검토시간 경과 → 실행)
  const c = await requestOf(parseEther("0.1"));
  await ackOf(c);
  console.log(`C 요청+ACK: ${c} — 검토시간 ${reviewDelay}s 대기...`);
  await sleep(Number(reviewDelay) * 1000 + 2000);
  // 노드는 tx가 있을 때만 블록을 생성하므로 더미 tx로 체인 시계를 진행시킨다 (sdk scenario.ts와 동일 기법)
  await dep.sendTransaction({ to: deployer.address, value: 0n });
  {
    const h = await dep.writeContract({ abi: vaultAbi, address: vault, functionName: "execute", args: [c] });
    const receipt = await pub.waitForTransactionReceipt({ hash: h });
    if (receipt.status !== "success") throw new Error("C execute 실패");
  }
  console.log(`C 실행 완료: ${c}`);
  console.log(`\n데모 시나리오 완료 — 이제 Monitor 수집(run-once)을 실행한다.`);
}

main().catch((err) => {
  console.error("데모 시나리오 실패:", err instanceof Error ? err.message : err);
  process.exit(1);
});
