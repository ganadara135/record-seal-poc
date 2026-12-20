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
});
