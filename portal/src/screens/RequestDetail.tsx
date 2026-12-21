// Record Seal Portal — 요청 상세 + Action (P5, 계획서 §6)
//
// projection(API) 상태와 온체인 상태(getRequest/canExecute/verifyActionHash)를 나란히
// 표시하고, 감사 확인·거부·실행을 지갑에서 직접 서명해 제출한다.
// 모든 쓰기 전 체인 가드(guardWriteChain) 통과 — E02.

import { useCallback, useEffect, useRef, useState } from "react";
import type { Address, Hash } from "viem";
import { acknowledgeRequest, describeError, executeRequest, vetoRequest, type TxResult } from "../actions.ts";
import { api, type DetailResponse } from "../api.ts";
import { REASON_NAMES, REGISTRY_ADDRESS, STATUS_NAMES, registryAbi, vaultAbi } from "../chain.ts";
import { WrongChainError } from "../chainGuard.ts";
import {
  formatCountdown,
  formatIso,
  formatUnix,
  nowUnix,
  shortenAddress,
  shortenHash,
  statusClass,
  weiToEth,
} from "../format.ts";
import { usePolling } from "../hooks.ts";
import { navigate } from "../router.ts";
import { useWallet } from "../walletContext.tsx";

const POLL_MS = 10_000; // 동작 직후 상태 동기화가 빨라야 하므로 목록(30s)보다 빡빡하게

interface OnchainView {
  status: number;
  canExec: boolean;
  reason: number;
  verified: boolean;
  auditor: Address;
  reviewDelay: bigint;
  ackAt: bigint;
  expiresAt: bigint;
}

type ActionKind = "ack" | "veto" | "execute";

export default function RequestDetail({ id }: { id: string }) {
  const wallet = useWallet();
  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [onchain, setOnchain] = useState<OnchainView | null>(null);
  const [onchainError, setOnchainError] = useState<string | null>(null);
  // 체인 시계 스큐(초) — 카운트다운은 체인 시각 기준. 스큐는 새 블록 시점만
  // 재측정 (유휴 체인에서 매 poll 재측정 시 카운트다운이 얼어붙는 버그 — Demo.tsx 참조)
  const [chainSkew, setChainSkew] = useState(0);
  const lastBlockTsRef = useRef<bigint | null>(null);

  const [pendingAction, setPendingAction] = useState<ActionKind | null>(null);
  const [txResult, setTxResult] = useState<(TxResult & { kind: ActionKind }) | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [wrongNetwork, setWrongNetwork] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setDetail(await api.request(id));
      setDetailError(null);
    } catch (err) {
      setDetailError(describeError(err));
    }
    try {
      const [getRequest, canExecute, verified, auditor, reviewDelay, latestBlock] = await Promise.all([
        wallet.publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: registryAbi,
          functionName: "getRequest",
          args: [id as Hash],
        }),
        wallet.publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: registryAbi,
          functionName: "canExecute",
          args: [id as Hash],
        }),
        wallet.publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: registryAbi,
          functionName: "verifyActionHash",
          args: [id as Hash],
        }),
        wallet.publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: registryAbi,
          functionName: "auditor",
        }),
        wallet.publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: registryAbi,
          functionName: "reviewDelay",
        }),
        wallet.publicClient.getBlock(),
      ]);
      if (lastBlockTsRef.current === null || latestBlock.timestamp !== lastBlockTsRef.current) {
        lastBlockTsRef.current = latestBlock.timestamp;
        setChainSkew(Number(latestBlock.timestamp) - nowUnix());
      }
      const rec = getRequest as { ackAt: bigint; expiresAt: bigint; status: number };
      const [canExec, reason] = canExecute as [boolean, number];
      setOnchain({
        status: rec.status,
        canExec,
        reason,
        verified,
        auditor: auditor as Address,
        reviewDelay,
        ackAt: rec.ackAt,
        expiresAt: rec.expiresAt,
      });
      setOnchainError(null);
    } catch {
      setOnchain(null);
      setOnchainError("On-chain request not found on this Registry (wrong chain or deployment?).");
    }
  }, [id, wallet.publicClient]);

  useEffect(() => {
    void load();
  }, [load]);

  usePolling(() => void load(), POLL_MS);

  const connected = wallet.account !== null && wallet.walletClient !== null;
  const isPendingStatus = onchain !== null && onchain.status === 0;
  // veto는 컨트랙트가 Pending·Acknowledged 모두 허용 (RecordSealRegistry.veto — 실행 전까지
  // 거부권, D-072). ACK는 Pending에서만 가능하므로 ackEnabled는 좁게 유지한다.
  const isVetoableStatus = onchain !== null && (onchain.status === 0 || onchain.status === 1);
  const ackEnabled = connected && wallet.isAuditor === true && isPendingStatus && pendingAction === null;
  const vetoEnabled = connected && wallet.isAuditor === true && isVetoableStatus && pendingAction === null;
  const executeEnabled = connected && onchain !== null && onchain.canExec && pendingAction === null;

  async function run(kind: ActionKind): Promise<void> {
    if (wallet.account === null || wallet.walletClient === null) return;
    setActionError(null);
    setTxResult(null);
    setWrongNetwork(false);
    setPendingAction(kind);
    try {
      const rid = id as Hash;
      const result =
        kind === "ack"
          ? await acknowledgeRequest(wallet.publicClient, wallet.walletClient, wallet.account, rid)
          : kind === "veto"
            ? await vetoRequest(wallet.publicClient, wallet.walletClient, wallet.account, rid)
            : await executeRequest(wallet.publicClient, wallet.walletClient, wallet.account, rid);
      setTxResult({ ...result, kind });
      await load();
    } catch (err) {
      if (err instanceof WrongChainError) setWrongNetwork(true);
      setActionError(describeError(err));
    } finally {
      setPendingAction(null);
    }
  }

  const request = detail?.request;
  const onchainStatusName = onchain === null ? null : (STATUS_NAMES[onchain.status] ?? `Unknown(${onchain.status})`);
  const mismatch =
    request !== undefined && onchainStatusName !== null && onchainStatusName.toLowerCase() !== request.status;

  // 검토시간 카운트다운 (ACK 후 reviewDelay초가 지나야 실행 가능) — 체인 시각 기준
  let reviewRemaining: number | null = null;
  let reviewTotal = 0;
  if (onchain !== null && onchain.status === 1 && onchain.ackAt > 0n) {
    reviewTotal = Number(onchain.reviewDelay);
    reviewRemaining = Number(onchain.ackAt) + reviewTotal - (nowUnix() + chainSkew);
  }
  const expiryRemaining = onchain === null ? null : Number(onchain.expiresAt) - (nowUnix() + chainSkew);

  return (
    <div>
      <p>
        <a
          href="#/audit"
          onClick={(e) => {
            e.preventDefault();
            navigate("#/audit");
          }}
        >
          ← Back to Audit list
        </a>
      </p>

      {detailError !== null && <div className="banner banner-err">{detailError}</div>}
      {onchainError !== null && <div className="banner banner-warn">{onchainError}</div>}
      {mismatch && (
        <div className="banner banner-info">
          Projection status "{request?.status}" differs from on-chain "{onchainStatusName}" — the Monitor may still be
          catching up. On-chain state is authoritative.
        </div>
      )}

      <div className="grid grid-2">
        <div className="panel">
          <h2>Request</h2>
          {request === undefined ? (
            <p className="muted">Loading…</p>
          ) : (
            <dl className="kv">
              <dt>Request ID</dt>
              <dd className="mono" title={request.requestId}>{request.requestId}</dd>
              <dt>Status (index)</dt>
              <dd><span className={statusClass(request.status)}>{request.status}</span></dd>
              <dt>Status (on-chain)</dt>
              <dd>
                {onchainStatusName === null ? (
                  <span className="muted">—</span>
                ) : (
                  <span className={statusClass(onchainStatusName.toLowerCase())}>{onchainStatusName}</span>
                )}
              </dd>
              <dt>Amount</dt>
              <dd className="mono" title={`${request.amount} wei`}>{weiToEth(request.amount)} ETH</dd>
              <dt>Requester</dt>
              <dd className="mono" title={request.requester}>{shortenAddress(request.requester, 12, 10)}</dd>
              <dt>Recipient</dt>
              <dd className="mono" title={request.recipient}>{shortenAddress(request.recipient, 12, 10)}</dd>
              <dt>Nonce</dt>
              <dd className="mono">{request.nonce}</dd>
              <dt>Policy ID</dt>
              <dd className="mono" title={request.policyId}>{shortenHash(request.policyId, 12, 10)}</dd>
              <dt>Action hash</dt>
              <dd className="mono" title={request.actionHash}>
                {shortenHash(request.actionHash, 12, 10)}{" "}
                {onchain !== null && (
                  <span className={onchain.verified ? "pill pill-ok" : "pill pill-err"} title="Registry.verifyActionHash">
                    hash {onchain.verified ? "verified" : "MISMATCH"}
                  </span>
                )}
              </dd>
              <dt>Created</dt>
              <dd>block #{request.createdAtBlock}</dd>
              <dt>ACK at</dt>
              <dd>{request.ackAt === null ? <span className="muted">not acknowledged</span> : formatUnix(request.ackAt)}</dd>
              <dt>Expires</dt>
              <dd title={formatUnix(request.expiresAt)}>
                {expiryRemaining !== null && expiryRemaining <= 0 ? (
                  <span className="error-text">{formatUnix(request.expiresAt)} — expired</span>
                ) : (
                  <>
                    {formatUnix(request.expiresAt)}
                    {expiryRemaining !== null && ` (${formatCountdown(expiryRemaining)} left)`}
                  </>
                )}
              </dd>
            </dl>
          )}
        </div>

        <div className="panel">
          <h2>Actions</h2>
          {!connected && (
            <p className="muted">
              Connect a wallet (header) to sign actions. Acknowledge/Veto require the Registry auditor account;
              Execute is permissionless once conditions hold.
            </p>
          )}

          {connected && wallet.isAuditor === false && (
            <div className="banner banner-warn">
              Connected account is not the Registry auditor — Acknowledge/Veto are disabled.{" "}
              <span className="mono">auditor()</span> on-chain decides.
            </div>
          )}

          {onchain !== null && !onchain.canExec && onchain.status === 1 && (
            <div className="banner banner-info">
              Not executable yet: {REASON_NAMES[onchain.reason] ?? onchain.reason}
              {reviewRemaining !== null && reviewRemaining > 0 && (
                <>
                  {" "}— review window ends in <strong className="countdown-time-inline">{formatCountdown(reviewRemaining)}</strong>
                  {reviewTotal > 0 && (
                    <div className="progress">
                      <div
                        style={{
                          width: `${Math.min(100, Math.max(0, ((reviewTotal - reviewRemaining) / reviewTotal) * 100))}%`,
                        }}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {wrongNetwork && (
            <div className="banner banner-err">
              WRONG NETWORK — submission blocked: the active chain is not 31337 (Hardhat local).
            </div>
          )}
          {actionError !== null && <div className="banner banner-err">{actionError}</div>}

          {txResult !== null && (
            <div className="banner banner-ok">
              <strong>{txResult.kind === "ack" ? "Acknowledged" : txResult.kind === "veto" ? "Vetoed" : "Executed"}</strong>{" "}
              — tx <span className="mono" title={txResult.hash}>{shortenHash(txResult.hash, 12, 10)}</span>, block #
              {txResult.blockNumber}, gas {txResult.gasUsed}. The index catches up via the Monitor (≤30s).
            </div>
          )}

          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn-ok" disabled={!ackEnabled} onClick={() => void run("ack")} title={ackEnabled ? "Sign RequestAcknowledged in your wallet" : "Requires: connected auditor account + on-chain status Pending"}>
              {pendingAction === "ack" ? "Acknowledge…" : "Acknowledge"}
            </button>
            <button className="btn-danger" disabled={!vetoEnabled} onClick={() => void run("veto")} title={vetoEnabled ? "Sign RequestVetoed in your wallet — irreversible" : "Requires: connected auditor account + on-chain status Pending or Acknowledged (until executed)"}>
              {pendingAction === "veto" ? "Veto…" : "Veto"}
            </button>
            <button
              className="btn-primary"
              disabled={!executeEnabled}
              onClick={() => void run("execute")}
              title={executeEnabled ? "Sign the transfer execution in your wallet" : onchain === null ? "On-chain state unavailable" : `Not executable: ${REASON_NAMES[onchain.reason] ?? onchain.reason}`}
            >
              {pendingAction === "execute" ? "Execute…" : "Execute transfer"}
            </button>
          </div>

          {onchain !== null && (
            <p className="muted small" style={{ marginTop: 12 }}>
              canExecute: {onchain.canExec ? "yes" : `no (${REASON_NAMES[onchain.reason] ?? onchain.reason})`} · auditor{" "}
              <span className="mono" title={onchain.auditor}>{shortenAddress(onchain.auditor, 10, 8)}</span> · review
              delay {onchain.reviewDelay}s · expires {formatUnix(onchain.expiresAt.toString())}
            </p>
          )}
        </div>
      </div>

      <div className="panel">
        <h2>Event ledger (this request)</h2>
        {detail === undefined || detail === null ? (
          <p className="muted">Loading…</p>
        ) : detail.events.length === 0 ? (
          <p className="muted">No indexed events yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Block</th>
                  <th>Tx</th>
                  <th>Log index</th>
                  <th>Indexed at</th>
                  <th>Args</th>
                </tr>
              </thead>
              <tbody>
                {detail.events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="mono">{ev.eventName}</td>
                    <td className="mono">#{ev.blockNumber}</td>
                    <td className="mono" title={ev.txHash}>{shortenHash(ev.txHash, 8, 6)}</td>
                    <td className="mono">{ev.logIndex}</td>
                    <td>{formatIso(ev.indexedAt)}</td>
                    <td className="mono small">
                      {typeof ev.args.auditor === "string" && <span title="auditor">auditor {shortenAddress(ev.args.auditor)} </span>}
                      {typeof ev.args.recipient === "string" && <span title="recipient">recipient {shortenAddress(ev.args.recipient)} </span>}
                      {typeof ev.args.amount === "string" && <span title={`${ev.args.amount} wei`}>{weiToEth(ev.args.amount)} ETH</span>}
                      {typeof ev.args.ackAt === "string" && <span title="ackAt">{formatUnix(ev.args.ackAt)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="muted small">
        Vault <span className="mono">{request === undefined ? "—" : shortenAddress(request.vault, 12, 10)}</span> ·
        Registry <span className="mono">{shortenAddress(REGISTRY_ADDRESS, 12, 10)}</span> · ABI surface:{" "}
        <span className="mono">{registryAbi.length + vaultAbi.length}</span> entries (minimal portal ABI)
      </p>
    </div>
  );
}
