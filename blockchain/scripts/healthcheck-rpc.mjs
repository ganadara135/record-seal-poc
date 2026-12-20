// RPC healthcheck — eth_blockNumber 호출이 성공하면 종료 코드 0.
// compose.yaml의 hardhat 서비스 healthcheck에서 사용한다.
// RPC_URL 환경 변수로 대상 주소를 바꿀 수 있다 (기본: 컨테이너 내부 127.0.0.1:8545).

const url = process.env.RPC_URL ?? "http://127.0.0.1:8545";

try {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_blockNumber",
      params: [],
    }),
  });
  const json = await res.json();
  process.exit(json.result ? 0 : 1);
} catch {
  process.exit(1);
}
