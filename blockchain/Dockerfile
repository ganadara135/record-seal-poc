# Record Seal — blockchain 개발/빌드 이미지
# Node 24 LTS (Linux/amd64). 호스트: Windows 11 + Docker Desktop (WSL 없음).
#
# 빌드: docker compose -f compose.yaml -f compose.dev.yaml build hardhat
#   - 이미지 빌드에는 외부 네트워크(npm 레지스트리, solc 다운로드)가 필요하다.
#   - 빌드 단계에서 샘플 컨트랙트를 컴파일해 solc 바이너리를 이미지에 사전 캐싱한다
#     (캐시 위치: /root/.cache/hardhat-nodejs). 런타임에는 solc 재다운로드가 필요 없다.
#
# 런타임: compose.yaml이 소스를 /app에 bind mount하고 node_modules는 named volume으로 분리한다.
#   - package-lock.json을 변경한 경우: 이미지 재빌드 + `docker compose down -v` 후 up
#     (named volume은 이미지에서 최초 1회만 시드된다).

FROM node:24-bookworm-slim

# git: github 의존성(forge-std) 설치에 필요
# ca-certificates: solc 다운로드에 필요
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 1) 워크스페이스 의존성 설치 — lockfile이 바뀌기 전까지 레이어 캐시 재사용
COPY package.json package-lock.json ./
COPY blockchain/package.json ./blockchain/
COPY packages/sdk/package.json ./packages/sdk/
COPY database/package.json ./database/
COPY monitor/package.json ./monitor/
COPY backend/package.json ./backend/
COPY portal/package.json ./portal/
RUN npm ci

# 2) 샘플 컨트랙트 사전 컴파일 — solc 바이너리를 이미지 레이어에 캐싱
#    런타임 산출물(artifacts/cache/types)은 bind mount 위에서 다시 생성되므로 제거한다.
COPY blockchain/hardhat.config.ts blockchain/tsconfig.json ./blockchain/
COPY blockchain/contracts ./blockchain/contracts
RUN cd blockchain \
  && npx hardhat build \
  && rm -rf artifacts cache types

WORKDIR /app/blockchain

# 기본 명령: 로컬 RPC 노드 (compose.yaml command와 동일 의도)
CMD ["npx", "hardhat", "node", "--hostname", "0.0.0.0", "--port", "8545"]
