// Record Seal Portal — Dashboard (P5, 계획서 §6)
//
// Vault 개요(잔고·요청 요약) + Monitor 상태 + 라이브 이벤트 피드(SSE, 폴링 폴백).
// 새로고침: 30초 폴링 + SSE 스트림(/api/v1/events/stream).

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type LedgerEvent, type MonitorStatus, type ReadyCheck, type VaultInfo } from "../api.ts";
import { describeError } from "../actions.ts";
import { VAULT_ADDRESS } from "../chain.ts";
import { usePolling } from "../hooks.ts";
import { formatIso, formatUnix, shortenAddress, shortenHash, weiToEth } from "../format.ts";
import { navigate } from "../router.ts";

const POLL_MS = 30_000; // 계획서 §9: Portal 반영 목표 30초
const FEED_LIMIT = 25;

function mergeEvents(prev: LedgerEvent[], incoming: LedgerEvent[]): LedgerEvent[] {
  const seen = new Set(prev.map((e) => e.id));
  const merged = [...prev];
  for (const ev of incoming) {
    if (!seen.has(ev.id)) merged.push(ev);
  }
  // 최신 블록 우선, 같은 블록이면 logIndex 역순 (API 정렬 규약과 동일)
  merged.sort((a, b) => {
    const db = Number(BigInt(b.blockNumber) - BigInt(a.blockNumber));
    return db !== 0 ? db : b.logIndex - a.logIndex;
  });
  return merged.slice(0, FEED_LIMIT);
}

export default function Dashboard() {
  const [vault, setVault] = useState<VaultInfo | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [monitor, setMonitor] = useState<MonitorStatus | null>(null);
  const [ready, setReady] = useState<ReadyCheck | null>(null);
  const [events, setEvents] = useState<LedgerEvent[]>([]);
  const [sseLive, setSseLive] = useState<boolean | null>(null); // null=초기화 중
  const sseFailedRef = useRef(false);

  const loadVault = useCallback(async (): Promise<void> => {
    try {
      setVault(await api.vault(VAULT_ADDRESS));
      setVaultError(null);
    } catch (err) {
      setVaultError(describeError(err));
    }
  }, []);

  const loadMonitor = useCallback(async (): Promise<void> => {
    try {
      setMonitor(await api.monitorStatus());
    } catch {
      /* Monitor 상태 조회 실패는 대시보드 전체를 막지 않는다 */
    }
  }, []);

  const loadReady = useCallback(async (): Promise<void> => {
    try {
      setReady(await api.healthReady());
    } catch {
      setReady(null);
    }
  }, []);

  const loadEvents = useCallback(async (): Promise<void> => {
    try {
      const res = await api.events({ vault: VAULT_ADDRESS, limit: 10 });
      setEvents((prev) => mergeEvents(prev, res.items));
    } catch {
      /* 피드 조회 실패는 무시 — 다음 tick에 재시도 */
    }
  }, []);

  useEffect(() => {
    void loadVault();
    void loadMonitor();
    void loadReady();
    void loadEvents();
  }, [loadVault, loadMonitor, loadReady, loadEvents]);

  // 30초 폴링 (SSE와 병행 — SSE 유실 보전)
  usePolling(() => {
    void loadVault();
    void loadMonitor();
    void loadReady();
    void loadEvents();
  }, POLL_MS);

  // SSE 라이브 피드 — 연결 실패 시 폴링으로 폴백 (EventSource는 자동 재연결 시도)
  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource("/api/v1/events/stream");
      es.onopen = () => {
        sseFailedRef.current = false;
        setSseLive(true);
      };
      es.addEventListener("event", (msg: MessageEvent<string>) => {
        try {
          const ev = JSON.parse(msg.data) as LedgerEvent;
          setEvents((prev) => mergeEvents(prev, [ev]));
          setSseLive(true);
        } catch {
          /* 잘못된 청크는 무시 */
        }
      });
      es.onerror = () => {
        setSseLive(false);
        sseFailedRef.current = true;
        // 폴백: SSE가 살아나기라도 하면 중복은 mergeEvents가 id로 걸러준다
        void loadEvents();
      };
    } catch {
      sseFailedRef.current = true;
      setSseLive(false);
    }
    return () => es?.close();
  }, [loadEvents]);

  const summary = vault?.requestSummary;

  return (
    <div>
      {vaultError !== null && (
        <div className="banner banner-warn">
          Vault <code>{shortenAddress(VAULT_ADDRESS)}</code> not indexed yet — {vaultError}. The Monitor registers
          watched vaults from its configuration.
        </div>
      )}

      <div className="grid grid-4">
        <div className="stat" title={vault?.balanceWei !== null && vault?.balanceWei !== undefined ? `${vault.balanceWei} wei` : undefined}>
          <div className="stat-label">Vault balance</div>
          <div className="stat-value" title={vault?.balanceWei !== null && vault?.balanceWei !== undefined ? `${vault.balanceWei} wei` : undefined}>
            {vault?.balanceWei !== null && vault?.balanceWei !== undefined ? `${weiToEth(vault.balanceWei)} ETH` : "—"}
          </div>
        </div>
        <StatusStat label="Pending" count={summary?.pending} href="#/audit/pending" />
        <StatusStat label="Acknowledged" count={summary?.acknowledged} href="#/audit/acknowledged" />
        <StatusStat label="Vetoed / Executed" count={summary ? `${summary.vetoed} / ${summary.executed}` : undefined} href="#/audit" />
      </div>

      <div className="grid grid-2">
        <div className="panel">
          <h2>Vault & Policy</h2>
          {vault === null ? (
            <p className="muted">Loading…</p>
          ) : (
            <dl className="kv">
              <dt>Vault</dt>
              <dd className="mono" title={vault.address}>{shortenAddress(vault.address, 10, 8)}</dd>
              <dt>Registry</dt>
              <dd className="mono" title={vault.registryAddress}>{shortenAddress(vault.registryAddress, 10, 8)}</dd>
              <dt>Policy ID</dt>
              <dd className="mono" title={vault.policy.policyId}>{shortenHash(vault.policy.policyId, 10, 8)}</dd>
              <dt>Review delay</dt>
              <dd>{vault.policy.reviewDelay} s (minimum audit window after ACK)</dd>
              <dt>Max validity</dt>
              <dd>{vault.policy.maxValidity} s</dd>
              <dt>Indexed from block</dt>
              <dd className="mono">{vault.fromBlock}</dd>
              <dt>API health</dt>
              <dd>
                {ready === null ? (
                  <span className="muted">unreachable</span>
                ) : (
                  <>
                    <span className={ready.status === "ready" ? "pill pill-ok" : "pill pill-err"}>{ready.status}</span>{" "}
                    {Object.entries(ready.checks).map(([name, check]) => (
                      <span key={name} className={check.status === "ok" || check.status === "skipped" ? "pill" : "pill pill-err"} style={{ marginLeft: 6 }}>
                        {name}: {check.status}
                      </span>
                    ))}
                  </>
                )}
              </dd>
            </dl>
          )}
        </div>

        <div className="panel">
          <h2>Monitor</h2>
          {monitor === null ? (
            <p className="muted">Loading…</p>
          ) : (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Contract</th>
                      <th>Last block</th>
                      <th>Lag</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monitor.checkpoints.map((c) => (
                      <tr key={`${c.chainId}:${c.contractAddress ?? "none"}`}>
                        <td className="mono">{c.contractAddress === null ? "—" : shortenAddress(c.contractAddress)}</td>
                        <td className="mono">{c.lastBlock}</td>
                        <td>{c.lag === null ? "—" : c.lag}</td>
                        <td>{formatIso(c.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="muted small">
                Notification outbox — pending: {monitor.outbox.pending ?? 0}, delivered: {monitor.outbox.delivered ?? 0}, failed:{" "}
                {monitor.outbox.failed ?? 0}
              </p>
            </>
          )}
        </div>
      </div>

      <div className="panel">
        <h2>
          Live event feed{" "}
          {sseLive === true ? (
            <span className="pill pill-ok">SSE live</span>
          ) : sseLive === false ? (
            <span className="pill" title="Server-Sent Events unavailable — falling back to 30s polling">
              polling fallback
            </span>
          ) : (
            <span className="pill">connecting…</span>
          )}
        </h2>
        {events.length === 0 ? (
          <p className="muted">No events indexed yet. Create a request from the Demo screen or the requester CLI.</p>
        ) : (
          <ul className="feed">
            {events.map((ev) => (
              <li key={ev.id}>
                <span className="event-name">{ev.eventName}</span>
                <span className="muted mono">block {ev.blockNumber}</span>
                {typeof ev.args.requestId === "string" && (
                  <a
                    href={`#/requests/${ev.args.requestId}`}
                    className="mono"
                    title={ev.args.requestId}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(`#/requests/${ev.args.requestId}`);
                    }}
                  >
                    {shortenHash(ev.args.requestId, 8, 6)}
                  </a>
                )}
                {typeof ev.args.amount === "string" && (
                  <span title={`${ev.args.amount} wei`}>{weiToEth(ev.args.amount)} ETH</span>
                )}
                <span className="muted" title={ev.txHash}>
                  tx {shortenHash(ev.txHash, 8, 6)}
                </span>
                <span className="muted small">{formatUnix(Math.floor(new Date(ev.indexedAt).getTime() / 1000))}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function StatusStat({ label, count, href }: { label: string; count?: number | string; href: string }) {
  return (
    <a
      className="stat"
      href={href}
      onClick={(e) => {
        e.preventDefault();
        navigate(href);
      }}
      style={{ color: "inherit" }}
    >
      <div className="stat-label">{label}</div>
      <div className="stat-value">{count === undefined ? "—" : count}</div>
    </a>
  );
}
