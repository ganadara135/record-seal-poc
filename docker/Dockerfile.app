# Record Seal — 운영 런타임 이미지 (P7, compose.prod.yaml)
# Node 24 LTS (Linux/amd64). hardhat·monitor·backend 세 서비스가 이 이미지를 공유한다
# (역할은 compose의 working_dir/command로 구분 — 동일 소스·의존성이므로 이미지도 하나로 둔다).
#
# 빌드 (로컬/CI): docker build -f docker/Dockerfile.app -t record-seal-poc-app:local .
#   - CI(.github/workflows/ci.yml «images» 잡)가 GHCR에 push한다:
#     ghcr.io/ganadara135/record-seal-poc-app:sha-<short> / :latest
#   - 서버에서는 빌드하지 않고 이 이미지 pull만 한다 (docs/P7-DEPLOY-PLAN.md §4).
#
# dev 이미지(blockchain/Dockerfile)와의 차이:
#   - 소스·컴파일 산출물(artifacts)을 이미지 안에 포함한다 — bind mount 없음.
#   - 빌드 단계부터 non-root(node)로 실행한다 — solc/npm 캐시가 /home/node에 쌓여
#     런타임(node 사용자)과 캐시를 공유한다. 부트 스크립트는 기동 시 배포 state를
#     /app/blockchain/ignition에 쓴다 — 이미지 레이어는 쓰기가 가능해야 한다(read_only 미사용).

FROM node:24-bookworm-slim

# git: github 의존성(forge-std) 설치에 필요 / ca-certificates: solc 다운로드에 필요
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# WORKDIR가 root 소유로 생성된다 — node 사용자가 /app에 설치·쓰기할 수 있도록 소유권을 준다
RUN chown node:node /app

# 1) 워크스페이스 의존성 설치 — lockfile이 바뀌기 전까지 레이어 캐시 재사용.
#    portal/package.json도 복사한다 — npm workspaces는 모든 워크스페이스 매니페스트가
#    있어야 lockfile 기준으로 설치한다 (portal 이미지는 별도로 빌드한다).
COPY package.json package-lock.json ./
COPY blockchain/package.json ./blockchain/
COPY packages/sdk/package.json ./packages/sdk/
COPY database/package.json ./database/
COPY monitor/package.json ./monitor/
COPY backend/package.json ./backend/
COPY portal/package.json ./portal/

# 2) non-root 전환 후 설치·빌드 — 캐시(/home/node/.npm, /home/node/.cache/hardhat-nodejs)를
#    런타임 사용자와 공유한다.
USER node

RUN npm ci

# 3) 런타임 소스 복사 — .dockerignore가 node_modules/artifacts/cache/types/dist를 제외하므로
#    컨텍스트는 깨끗하다. artifacts는 이미지에서 다시 생성한다(다음 단계).
COPY --chown=node:node blockchain ./blockchain
COPY --chown=node:node packages ./packages
COPY --chown=node:node database ./database
COPY --chown=node:node monitor ./monitor
COPY --chown=node:node backend ./backend

# 워크스페이스 디렉터리 자체는 앞선 root COPY(package.json)가 생성했다 — node에게 양도한다.
# (--chown은 복사된 파일에만 적용되고 기존 디렉터리 소유권은 바뀌지 않는다. chown은 root 전용.)
USER root
RUN chown node:node /app/blockchain /app/packages /app/database /app/monitor /app/backend
USER node

# 4) 컨트랙트 컴파일 — solc 바이너리를 이미지 레이어에 캐싱하고 artifacts를 남긴다.
#    dev 이미지와 달리 산출물을 제거하지 않는다 — 기동 시 부트 스크립트(scripts/boot-prod.ts)가
#    ignition 배포·매니페스트 생성에 사용한다.
RUN cd blockchain && npx hardhat build

# 5) 배포 매니페스트 공유 지점 — compose.prod.yaml이 named volume(deployments)을 마운트한다.
#    hardhat 부트 스크립트가 local.json을 쓰고 monitor의 register-vault가 읽는다.
#    named volume은 최초 마운트 시 이 디렉터리의 소유권을 이미지로 물려받는다(node).
RUN mkdir -p /app/deployments

WORKDIR /app/blockchain

# 기본 명령: 운영 부트 스크립트 — 노드 기동 → 컨트랙트 배포(멱등) → 매니페스트 → 입금 시드 → 노드 유지.
# monitor/backend는 compose에서 command·working_dir를 오버라이드한다.
CMD ["node", "scripts/boot-prod.ts"]
