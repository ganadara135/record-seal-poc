// Record Seal Portal — Read API 클라이언트 (P5)
//
// 모든 요청은 same-origin 상대 경로(/api/...)로 보낸다 — Vite dev 서버가 컨테이너
// 네트워크의 backend로 프록시한다(D-045, CORS 불필요). 응답 규약은 backend/src/app.ts
// head 주석과 동일: 금액(wei)·bigint는 10진 문자열, 오류는 { error: { code, message } }.

export class ApiError extends Error {
  code: string;
  statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

async function getJson<T>(path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { headers: { Accept: "application/json" } });
  } catch {
    throw new ApiError("network_error", "Cannot reach the Record Seal API. Is the backend running?", 0);
  }
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!res.ok) {
    throw new ApiError(body?.error?.code ?? `http_${res.status}`, body?.error?.message ?? `HTTP ${res.status}`, res.status);
  }
  return body as T;
}

// --- 응답 타입 (backend mapRequestRow/mapEventRow와 1:1) ---

export interface ProjectionRequest {
  requestId: string;
  chainId: string;
  vault: string;
  requester: string;
  recipient: string;
  amount: string; // wei 10진 문자열
  nonce: string;
  policyId: string;
  status: "pending" | "acknowledged" | "vetoed" | "executed" | string;
  createdAtBlock: string;
  ackAt: string | null;
  expiresAt: string;
  actionHash: string;
  lastEventBlock: string;
  updatedAt: string;
}

export interface LedgerEvent {
  id: string;
  chainId: string;
  contractAddress: string;
  eventName: string;
  blockNumber: string;
  blockHash: string;
  txHash: string;
  logIndex: number;
  args: Record<string, unknown>;
  indexedAt: string;
}

export interface VaultInfo {
  chainId: string;
  address: string;
  registryAddress: string;
  policy: { policyId: string; reviewDelay: string; maxValidity: string };
  fromBlock: string;
  createdAt: string;
  balanceWei: string | null;
  requestSummary: Record<string, number>;
}

export interface MonitorStatus {
  checkpoints: Array<{
    chainId: string;
    contractAddress: string | null;
    lastBlock: string;
    updatedAt: string;
    lag: string | null;
  }>;
  outbox: Record<string, number>;
  recentDeliveries: Array<{
    id: string;
    notificationId: string;
    channel: string;
    status: string;
    attemptedAt: string;
  }>;
}

export interface ReadyCheck {
  status: string;
  checks: Record<string, { status: string; error?: string }>;
}

export interface ListResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface DetailResponse {
  request: ProjectionRequest;
  events: LedgerEvent[];
}

function toQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) qs.set(k, String(v));
  }
  const s = qs.toString();
  return s.length > 0 ? `?${s}` : "";
}

export const api = {
  healthReady: (): Promise<ReadyCheck> => getJson<ReadyCheck>("/health/ready"),

  vault: (address: string): Promise<VaultInfo> => getJson<VaultInfo>(`/api/v1/vaults/${address}`),

  requests: (params: { chainId?: number; vault?: string; status?: string; limit?: number; offset?: number } = {}): Promise<ListResponse<ProjectionRequest>> =>
    getJson<ListResponse<ProjectionRequest>>(`/api/v1/requests${toQuery(params)}`),

  request: (id: string): Promise<DetailResponse> => getJson<DetailResponse>(`/api/v1/requests/${id}`),

  events: (params: { chainId?: number; vault?: string; limit?: number; offset?: number } = {}): Promise<ListResponse<LedgerEvent>> =>
    getJson<ListResponse<LedgerEvent>>(`/api/v1/events${toQuery(params)}`),

  monitorStatus: (): Promise<MonitorStatus> => getJson<MonitorStatus>("/api/v1/monitor/status"),
};
