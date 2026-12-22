// Record Seal — 운영 hardhat 서비스 부트 스크립트 (P7, compose.prod.yaml)
//
// 컨테이너 기동 시 1회 수행 후 노드를 포그라운드로 유지한다:
//   1) hardhat node 기동 (자식 프로세스, 0.0.0.0:8545)
//   2) RPC 준비 대기 + chainId 31337 가드
//   3) 컨트랙트 배포 — 멱등: 결정론적 주소(Registry)에 코드가 있으면 skip.
//      없으면 낡은 로컬 Ignition state를 지우고 재배포 (ignition deploy --network localhost)
//   4) 배포 매니페스트 갱신 — scripts/export-manifest.ts → /app/deployments/local.json
//   5) 입금 시드 — Vault 잔고가 RS_SEED_BALANCE_ETHER(기본 1 ETH) 미만일 때만 보충 (멱등)
//   6) 노드 포그라운드 유지 — SIGTERM/SIGINT 전달, 자식 종료 코드로 종료
//
// 인메모리 체인(D-074): 서버 재시작 = 상태 전소실 → 매 기동마다 위 절차를 반복한다.
// 계정은 Hardhat 공개 테스트 계정(공개 mnemonic)만 사용한다 — 다른 네트워크에서 절대
// 사용하지 않는다(D-048). 실제 개인키는 읽지 않는다.
//
// 실행 (컨테이너): node scripts/boot-prod.ts   (compose.prod.yaml hardhat 서비스 CMD)
// 환경 변수:
//   RS_SEED_BALANCE_ETHER  Vault 시드 잔고 목표 (기본 "1")
//   RS_MANIFEST_OUT        매니페스트 출력 경로 (기본: export-manifest.ts 규칙 = /app/deployments/local.json)

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  parseEther,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

const BLOCKCHAIN_DIR = fileURLToPath(new URL("..", import.meta.url));
// 같은 컨테이너 자체의 노드에 접속한다 — compose 네트워크 이름(hardhat)에 의존하지 않는다.
const RPC_URL = "http://127.0.0.1:8545";
// Ignition 결정론적 주소 — fresh 노드 + 동일 모듈이면 항상 같은 주소
// (deployments/local.example.json, portal/src/chain.ts의 기본값과 동일).
const REGISTRY_ADDRESS = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const DEPLOYED_ADDRESSES_PATH = fileURLToPath(
  new URL("../ignition/deployments/chain-31337/deployed_addresses.json", import.meta.url),
);
// Hardhat 공개 기본 mnemonic — 로컬/데모 전용 (demo-scenario.ts·export-manifest.ts와 동일 관행)
const MNEMONIC = "test test test test test test test test test test test junk";
const SEED_BALANCE = parseEther(process.env.RS_SEED_BALANCE_ETHER ?? "1");
const READY_TIMEOUT_MS = 120_000;

// Vault 최소 표면 — 입금 시드만 사용 (monitor/src/abi.ts의 최소 표면 원칙과 동일)
const vaultAbi = parseAbi(["function deposit() payable"]);

const pub = createPublicClient({ chain: hardhat, transport: http(RPC_URL) });

function log(msg: string): void {
  console.log(`[boot] ${msg}`);
}

// 2) RPC 준비 대기 — chainId가 31337으로 응답할 때까지 폴링 (hardhat 기동 시간 변동 대응)
async function waitForRpc(): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    let chainId: bigint | null = null;
    try {
      chainId = BigInt(await pub.getChainId());
    } catch {
      // 아직 기동 중 — 잠시 후 재시도
    }
    if (chainId !== null) {
      if (chainId !== 31337n) {
        throw new Error(`chainId ${chainId} — 31337이 아니다. 데모 시드를 중단한다.`);
      }
      log(`RPC 준비 완료 (${RPC_URL}, chainId 31337)`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`RPC 준비 시간 초과 (${READY_TIMEOUT_MS}ms): ${RPC_URL}`);
}

// 3) 컨트랙트 배포 — 멱등. 이미 배포된 체인(결정론적 주소에 코드 존재)이면 건너뛴다.
async function deployIfNeeded(): Promise<{ registry: Hex; vault: Hex }> {
  const code = await pub.getCode({ address: REGISTRY_ADDRESS as Hex });
  if (code && code !== "0x") {
    log(`컨트랙트 이미 배포됨 — skip (registry ${REGISTRY_ADDRESS})`);
    return { registry: REGISTRY_ADDRESS as Hex, vault: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512" as Hex };
  }
  log("컨트랙트 배포 시작 (ignition deploy --network localhost)");
  // fresh 체인에는 낡은 로컬 Ignition state가 있으면 안 된다 — 배포 전에 제거한다.
  rmSync(fileURLToPath(new URL("../ignition/deployments/chain-31337", import.meta.url)), {
    recursive: true,
    force: true,
  });
  const result = spawnSync(
    "npx",
    ["hardhat", "ignition", "deploy", "ignition/modules/RecordSeal.ts", "--network", "localhost"],
    {
      cwd: BLOCKCHAIN_DIR,
      stdio: "inherit",
      env: { ...process.env, RS_LOCALHOST_RPC_URL: RPC_URL },
    },
  );
  if (result.status !== 0) {
    throw new Error(`ignition deploy 실패 (exit ${result.status ?? result.signal})`);
  }
  // 배포 주소는 ignition 산출물에서 읽는다 (export-manifest.ts와 동일한 경로 규칙)
  const deployed = JSON.parse(readFileSync(DEPLOYED_ADDRESSES_PATH, "utf8")) as Record<string, string>;
  const registry = deployed["RecordSealModule#RecordSealRegistry"];
  const vault = deployed["RecordSealModule#RecordSealVault"];
  if (!registry || !vault) {
    throw new Error("deployed_addresses.json에 RecordSealModule 주소가 없다");
  }
  log(`배포 완료: registry=${registry} vault=${vault}`);
  return { registry: registry as Hex, vault: vault as Hex };
}

// 4) 매니페스트 갱신 — 기존 스크립트 재사용 (RS_MANIFEST_OUT은 process.env로 상속 전달)
function exportManifest(): void {
  const result = spawnSync("node", ["scripts/export-manifest.ts"], {
    cwd: BLOCKCHAIN_DIR,
    stdio: "inherit",
    env: { ...process.env },
  });
  if (result.status !== 0) {
    throw new Error(`export-manifest 실패 (exit ${result.status ?? result.signal})`);
  }
}

// 5) 입금 시드 — Vault 잔고가 목표 미만일 때만 보충 (멱등). 계정은 공개 테스트 계정 0번.
async function seedDeposit(vault: Hex): Promise<void> {
  const balance = await pub.getBalance({ address: vault });
  if (balance >= SEED_BALANCE) {
    log(`Vault 잔고 충분 — 시드 skip (${balance} wei >= ${SEED_BALANCE} wei)`);
    return;
  }
  log(`Vault 입금 시드: ${SEED_BALANCE - balance} wei 보충 (목표 ${SEED_BALANCE} wei)`);
  const deployer = mnemonicToAccount(MNEMONIC, { addressIndex: 0 });
  const wallet = createWalletClient({ account: deployer, chain: hardhat, transport: http(RPC_URL) });
  const hash = await wallet.writeContract({
    abi: vaultAbi,
    address: vault,
    functionName: "deposit",
    value: SEED_BALANCE - balance,
  });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`입금 시드 실패: ${hash}`);
  log(`입금 시드 완료: ${hash}`);
}

async function main(): Promise<void> {
  // 1) hardhat node 기동 — 포그라운드 유지될 자식 프로세스
  const nodeProc = spawn("npx", ["hardhat", "node", "--hostname", "0.0.0.0", "--port", "8545"], {
    cwd: BLOCKCHAIN_DIR,
    stdio: "inherit",
  });

  let shuttingDown = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      log(`${signal} 수신 — 노드 종료 전달`);
      nodeProc.kill(signal);
    });
  }
  nodeProc.on("exit", (code, signal) => {
    // 자식(노드)이 먼저 끝나면 같은 코드로 종료 — 컨테이너 재시작 정책이 담당한다.
    log(`노드 종료 (code=${code ?? "null"}, signal=${signal ?? "none"})`);
    process.exit(signal ? 0 : (code ?? 1));
  });

  try {
    await waitForRpc();
    const { registry, vault } = await deployIfNeeded();
    exportManifest();
    await seedDeposit(vault);
    log(`부트 완료 — RPC ${RPC_URL} (registry ${registry}, vault ${vault})`);
  } catch (err) {
    console.error("[boot] 부트 실패:", err instanceof Error ? err.message : err);
    shuttingDown = true;
    nodeProc.kill("SIGTERM");
    process.exit(1);
  }
}

main();
