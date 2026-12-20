import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { configVariable, defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    profiles: {
      default: {
        version: "0.8.39",
      },
      production: {
        version: "0.8.39",
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    // 로컬 시뮬레이션 네트워크 — 테스트와 `hardhat node`의 기본 네트워크 (chain ID 31337)
    hardhatMainnet: {
      type: "edr-simulated",
      chainType: "l1",
    },
    // 로컬 상주 노드(compose의 hardhat 서비스)에 대한 HTTP 네트워크.
    // Ignition 배포 산출물(ignition/deployments/chain-<chainId>/)은 상주 네트워크에만
    // 생성된다 — hardhatMainnet 같은 in-memory(edr) 네트워크에는 생성되지 않는다.
    // 컨테이너 네트워크 내부 주소가 기본값. 호스트에서 실행할 때는
    // RS_LOCALHOST_RPC_URL=http://127.0.0.1:8545 로 오버라이드한다.
    // 노드의 계정은 서버에서 이미 열려 있으므로(unlocked) 키 설정 없이 계정0으로 배포된다.
    localhost: {
      type: "http",
      chainType: "l1",
      url: process.env.RS_LOCALHOST_RPC_URL ?? "http://hardhat:8545",
    },
    // OP 스택 시뮬레이션 네트워크 — 이후 멀티체인 검증(P3+/v0.2)용, P1에서는 미사용
    hardhatOp: {
      type: "edr-simulated",
      chainType: "op",
    },
    // Sepolia — P6(배포/검증)에서만 사용. 그 전에는 실행하지 않는다.
    // 환경 변수 SEPOLIA_RPC_URL, SEPOLIA_PRIVATE_KEY 필요 (.env.example 참조).
    // 테스트 지갑 전용 키를 사용하며, 실제 자산 키는 어떤 경우에도 금지한다.
    sepolia: {
      type: "http",
      chainType: "l1",
      url: configVariable("SEPOLIA_RPC_URL"),
      accounts: [configVariable("SEPOLIA_PRIVATE_KEY")],
    },
  },
  // 소스 검증 (P6 — docs/SEPOLIA.md §6). hardhat-verify는 toolbox-viem에 내장돼 있다
  // (peer dependency, 이미 설치됨 — 추가 플러그인/패키지 변경 없음).
  // Etherscan apiKey는 configVariable로 지연 로딩: ETHERSCAN_API_KEY가 없어도
  // 설정 로딩(로컬 build/test 포함)은 성공하고, `verify` 작업 실행 시에만 오류가 난다.
  verify: {
    etherscan: {
      apiKey: configVariable("ETHERSCAN_API_KEY"),
    },
    // Sourcify(API 키 불필요한 대안)·Blockscout는 기본 비활성 — Etherscan 검증이 실패하면
    // sourcify: { enabled: true }로 폴백한다 (docs/SEPOLIA.md §6).
    sourcify: { enabled: false },
    blockscout: { enabled: false },
  },
});
