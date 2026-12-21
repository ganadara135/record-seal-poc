// Record Seal Portal — Audit 목록 (P5, 계획서 §6)
//
// 요청 projection 목록 + 상태 필터 + 30초 폴링. 행 클릭 → 상세(Action) 화면.
// 표시는 오프체인 인덱스이며, 진실은 온체인 상태다 (상세 화면에서 대조).

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ListResponse, type ProjectionRequest } from "../api.ts";
import { describeError } from "../actions.ts";
import { usePolling } from "../hooks.ts";
import { formatCountdown, formatUnix, nowUnix, shortenAddress, shortenHash, statusClass, weiToEth } from "../format.ts";
import { navigate } from "../router.ts";
import { useWallet } from "../walletContext.tsx";

const POLL_MS = 30_000;
const FILTERS = [
  { key: undefined, label: "All" },
  { key: "pending", label: "Pending" },
  { key: "acknowledged", label: "Acknowledged" },
  { key: "vetoed", label: "Vetoed" },
  { key: "executed", label: "Executed" },
] as const;

export default function Audit({ initialStatus }: { initialStatus?: string }) {
  const wallet = useWallet();
  const [status, setStatus] = useState<string | undefined>(initialStatus);
  const [data, setData] = useState<ListResponse<ProjectionRequest> | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 체인 시계 스큐(초) — expiresAt 카운트다운은 체인 시각 기준. 스큐는 새 블록
  // 시점만 재측정 (유휴 체인에서 매 poll 재측정 시 카운트다운이 얼어붙는 버그 — Demo.tsx 참조)
  const [chainSkew, setChainSkew] = useState(0);
  const lastBlockTsRef = useRef<bigint | null>(null);

  useEffect(() => {
    let stopped = false;
    const measure = async (): Promise<void> => {
      try {
        const block = await wallet.publicClient.getBlock();
        if (lastBlockTsRef.current === null || block.timestamp !== lastBlockTsRef.current) {
          lastBlockTsRef.current = block.timestamp;
          if (!stopped) setChainSkew(Number(block.timestamp) - nowUnix());
        }
      } catch {
        /* 스큐 조회 실패는 이전 값 유지 */
      }
    };
    void measure();
    const id = setInterval(() => void measure(), POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [wallet.publicClient]);

  const load = useCallback(async (): Promise<void> => {
    try {
      setData(await api.requests({ status, limit: 100 }));
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  // 30초 폴링 — Monitor 반영 목표 시간(30초) 내 목록 자동 갱신
  usePolling(() => void load(), POLL_MS);

  const changeFilter = (key: string | undefined): void => {
    setStatus(key);
    navigate(key === undefined ? "#/audit" : `#/audit/${key}`);
  };

  return (
    <div>
      <div className="panel">
        <h2>Transfer requests</h2>
        <div className="btn-row" style={{ marginBottom: 14 }}>
          {FILTERS.map((f) => (
            <button
              key={f.label}
              className={status === f.key ? "btn-primary" : undefined}
              onClick={() => changeFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
          <span className="muted small" style={{ marginLeft: "auto" }}>
            {data === null ? "Loading…" : `${data.total} request(s) · refreshes every 30s`}
          </span>
        </div>

        {error !== null && <div className="banner banner-err">{error}</div>}

        {data === null ? (
          <p className="muted">Loading…</p>
        ) : data.items.length === 0 ? (
          <p className="muted">
            No requests{status === undefined ? "" : ` with status "${status}"`}. Use the Demo screen or the requester
            CLI to create one.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Request</th>
                  <th>Status</th>
                  <th>Amount</th>
                  <th>Recipient</th>
                  <th>Nonce</th>
                  <th>Created</th>
                  <th>Expires</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <RequestRow key={r.requestId} request={r} skew={chainSkew} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function RequestRow({ request, skew }: { request: ProjectionRequest; skew: number }) {
  const remaining = Number(request.expiresAt) - (nowUnix() + skew);
  const expired = remaining <= 0 && request.status !== "executed";
  return (
    <tr
      className="clickable"
      onClick={() => navigate(`#/requests/${request.requestId}`)}
      title="Open request detail"
    >
      <td className="mono" title={request.requestId}>
        {shortenHash(request.requestId, 10, 8)}
      </td>
      <td>
        <span className={statusClass(request.status)}>{request.status}</span>
      </td>
      <td className="mono" title={`${request.amount} wei`}>
        {weiToEth(request.amount)} ETH
      </td>
      <td className="mono" title={request.recipient}>
        {shortenAddress(request.recipient)}
      </td>
      <td className="mono">{request.nonce}</td>
      <td className="mono">#{request.createdAtBlock}</td>
      <td className={expired ? "error-text" : undefined} title={formatUnix(request.expiresAt)}>
        {expired ? "expired" : `${formatCountdown(remaining)} left`}
      </td>
    </tr>
  );
}
