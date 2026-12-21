// Record Seal Portal — Interactive Demo (P5, 계획서 §6)
//
// 로컬 Hardhat 체인(31337)에서 전체 라이프사이클을 안내형으로 진행한다:
//   요청 생성 → Monitor 인덱싱 대기 → 감사 확인(ACK) → 검토시간 카운트다운 → 실행 → 영수증.
//
// SIMULATION 배지: 이 화면의 모든 동작은 로컬 테스트 체인의 테스트 ETH 대상이다.
// 실제 자산/메인넷이 아니며, 데모 지갑은 Hardhat 공개 기본 mnemonic 파생 계정이다.
// 쓰기 경로는 다른 화면과 동일한 체인 가드(guardWriteChain)를 통과한다 (E02).

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Hash } from "viem";
import { acknowledgeRequest, createTransferRequest, describeError, executeRequest, mineLocalBlock, vetoRequest, type TxResult } from "../actions.ts";
import { api, type DetailResponse } from "../api.ts";
import { DEMO_ROLES, REGISTRY_ADDRESS, REASON_NAMES, VAULT_ADDRESS, localChain, registryAbi, vaultAbi } from "../chain.ts";
import { WrongChainError } from "../chainGuard.ts";
import { ethToWei, formatCountdown, nowUnix, shortenAddress, shortenHash, weiToEth } from "../format.ts";
import { navigate } from "../router.ts";
import { deriveDemoAccount, isDemoEnabled } from "../wallet.ts";
import { useWallet } from "../walletContext.tsx";

const POLL_MS = 3_000; // 데모는 즉각 반영이 중요 — 3초 주기로 온체인/API 갱신
const DEFAULT_AMOUNT_ETH = "0.001";
const DEFAULT_VALIDITY = 600;
const FUND_AMOUNT_ETH = "0.01";

type Phase = "create" | "indexing" | "ack" | "review" | "execute" | "done" | "vetoed" | "unknown";
const PHASE_ORDER: Phase[] = ["create", "indexing", "ack", "review", "execute", "done"];

// 라이프사이클 진행 바 라벨 — «지금 몇 단계인지» 한눈에 확인 (사용자 요청)
const PHASE_LABELS: Record<Phase, string> = {
  create: "Requester creates a transfer request",
  indexing: "Monitor indexes the request",
  ack: "Auditor acknowledges",
  review: "Review window (forced delay)",
  execute: "Execute the transfer",
  done: "Executed — done",
  vetoed: "Vetoed — permanently blocked",
  unknown: "On-chain state unavailable",
};

export default function Demo() {
  const wallet = useWallet();

  const [actAs, setActAs] = useState(2); // 데모 기본 역할: Requester (account index 2)
  const [amountEth, setAmountEth] = useState(DEFAULT_AMOUNT_ETH);
  const [validity, setValidity] = useState(DEFAULT_VALIDITY);
  // 수취인 기본값 = Recipient 역할 계정 (index 3, 데모 지갑일 때만)
  const [recipient, setRecipient] = useState(() => (isDemoEnabled() ? deriveDemoAccount(3).address : ""));

  const [requestId, setRequestId] = useState<Hash | null>(null);
  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [indexed, setIndexed] = useState(false);
  const [onchain, setOnchain] = useState<{ status: number; canExec: boolean; reason: number; ackAt: bigint } | null>(null);
  const [policy, setPolicy] = useState<{ reviewDelay: bigint; maxValidity: bigint } | null>(null);
  // 온체인 Vault.requester() — 요청 생성은 이 계정만 가능 (다른 키로 생성하면
  // NotRequester 리버트, D-073). null = 아직 조회 전/실패 → 게이트 보류.
  const [vaultRequester, setVaultRequester] = useState<string | null>(null);
  const [vaultBalance, setVaultBalance] = useState<bigint | null>(null);
  // 체인 시계 스큐(초) = 최근 블록 타임스탬프 − wall clock. EVM 시계는 evm_increaseTime
  // (시간여행 테스트)으로 wall clock보다 앞당겨질 수 있어, 체인 타임스탬프(ackAt 등)와
  // wall clock 기준 카운트다운은 과대 표시된다 — 카운트다운은 체인 시각 기준으로 계산한다.
  // 스큐는 «새 블록이 채굴된 시점»만 재측정한다: 유휴 체인에서는 마지막 블록
  // 타임스탬프가 고정되어 매 폴링마다 재측정하면 wall 경과분이 스큐에 흡수되고
  // 카운트다운(= ackAt + delay − blockTs)이 얼어붙기 때문이다.
  const [chainSkew, setChainSkew] = useState(0);
  const lastBlockTsRef = useRef<bigint | null>(null);

  const [createTx, setCreateTx] = useState<TxResult | null>(null);
  const [ackTx, setAckTx] = useState<TxResult | null>(null);
  const [vetoTx, setVetoTx] = useState<TxResult | null>(null);
  const [execTx, setExecTx] = useState<TxResult | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrongNetwork, setWrongNetwork] = useState(false);

  const demoMode = wallet.mode === "demo";
  const signingAccount = wallet.account;
  const signingClient = wallet.walletClient;
  // 요청 생성 게이트 (D-073): 컨트랙트는 Vault.requester()만 requestTransfer 허용 —
  // 다른 역할(예: veto 시연 후 남아 있는 Auditor)로 생성하면 NotRequester 리버트.
  // 조회 전(vaultRequester null)에는 게이트를 보류한다.
  const isRequesterAccount =
    signingAccount !== null && (vaultRequester === null || signingAccount.toLowerCase() === vaultRequester.toLowerCase());

  // 정책 파라미터 1회 조회 (검토시간 카운트다운·유효기간 범위 표시)
  useEffect(() => {
    let stopped = false;
    const load = async (): Promise<void> => {
      try {
        const [reviewDelay, maxValidity, requester] = await Promise.all([
          wallet.publicClient.readContract({ address: REGISTRY_ADDRESS, abi: registryAbi, functionName: "reviewDelay" }),
          wallet.publicClient.readContract({ address: REGISTRY_ADDRESS, abi: registryAbi, functionName: "maxValidity" }),
          wallet.publicClient.readContract({ address: VAULT_ADDRESS, abi: vaultAbi, functionName: "requester" }),
        ]);
        if (!stopped) {
          setPolicy({ reviewDelay: reviewDelay as bigint, maxValidity: maxValidity as bigint });
          setVaultRequester(requester as string);
        }
      } catch {
        /* 정책 조회 실패는 카운트다운만 사라짐 */
      }
    };
    void load();
    return () => {
      stopped = true;
    };
  }, [wallet.publicClient]);

  const refresh = useCallback(async (): Promise<void> => {
    if (requestId === null) return;
    try {
      const d = await api.request(requestId);
      setDetail(d);
      setIndexed(true);
    } catch {
      setIndexed(false); // 아직 Monitor 미인덱싱 (404)
    }
    try {
      const [rec, can] = await Promise.all([
        wallet.publicClient.readContract({ address: REGISTRY_ADDRESS, abi: registryAbi, functionName: "getRequest", args: [requestId] }),
        wallet.publicClient.readContract({ address: REGISTRY_ADDRESS, abi: registryAbi, functionName: "canExecute", args: [requestId] }),
      ]);
      const r = rec as { status: number; ackAt: bigint };
      const [canExec, reason] = can as [boolean, number];
      setOnchain({ status: r.status, canExec, reason, ackAt: r.ackAt });
    } catch {
      setOnchain(null);
    }
    try {
      setVaultBalance(await wallet.publicClient.getBalance({ address: VAULT_ADDRESS }));
    } catch {
      /* 잔고 조회 실패는 표시만 생략 */
    }
    try {
      const block = await wallet.publicClient.getBlock();
      if (lastBlockTsRef.current === null || block.timestamp !== lastBlockTsRef.current) {
        lastBlockTsRef.current = block.timestamp;
        setChainSkew(Number(block.timestamp) - nowUnix());
      }
    } catch {
      /* 스큐 조회 실패는 이전 값 유지 */
    }
  }, [requestId, wallet.publicClient]);

  // 데모 진행 중 3초 폴링
  useEffect(() => {
    if (requestId === null) return;
    void refresh();
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [requestId, refresh]);

  const phase: Phase =
    requestId === null
      ? "create"
      : !indexed
        ? "indexing"
        : onchain === null
          ? "unknown"
          : onchain.status === 3
            ? "done"
            : onchain.status === 2
              ? "vetoed"
              : onchain.canExec
                ? "execute"
                : onchain.status === 1
                  ? "review"
                  : "ack";

  const currentIdx = PHASE_ORDER.indexOf(phase);
  // 진행 바: vetoed/unknown은 -1 → 100% +Special 색상, 그 외 (완료스텝+1)/6
  const stepOf = currentIdx;
  const progressPct = stepOf < 0 ? 100 : ((stepOf + 1) / PHASE_ORDER.length) * 100;
  const stepLabel =
    stepOf < 0 ? PHASE_LABELS[phase] : `Step ${stepOf + 1} of ${PHASE_ORDER.length} — ${PHASE_LABELS[phase]}`;

  function handleError(err: unknown): void {
    if (err instanceof WrongChainError) {
      setWrongNetwork(true);
      setError(err.message);
    } else {
      setError(describeError(err));
    }
  }

  async function createRequest(): Promise<void> {
    if (signingAccount === null || signingClient === null) return;
    setError(null);
    setWrongNetwork(false);
    const wei = ethToWei(amountEth);
    if (wei === null || wei <= 0n) {
      setError("Enter a positive ETH amount (up to 18 decimals).");
      return;
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
      setError("Recipient must be a 0x + 40 hex address.");
      return;
    }
    setBusy(true);
    try {
      const res = await createTransferRequest(wallet.publicClient, signingClient, signingAccount, {
        recipient: recipient as `0x${string}`,
        amountWei: wei,
        validitySec: validity,
      });
      setCreateTx(res);
      setRequestId(res.requestId);
      await refresh();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  async function fundVault(): Promise<void> {
    if (signingAccount === null || signingClient === null) return;
    setError(null);
    setBusy(true);
    try {
      const hash = await signingClient.writeContract({
        chain: localChain,
        address: VAULT_ADDRESS,
        abi: vaultAbi,
        functionName: "deposit",
        value: ethToWei(FUND_AMOUNT_ETH) ?? 0n,
        account: signingAccount,
      });
      await wallet.publicClient.waitForTransactionReceipt({ hash });
      await refresh();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  async function ack(): Promise<void> {
    if (signingAccount === null || signingClient === null || requestId === null) return;
    setError(null);
    setWrongNetwork(false);
    setBusy(true);
    try {
      setAckTx(await acknowledgeRequest(wallet.publicClient, signingClient, signingAccount, requestId));
      await refresh();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  // 거부 (D-072): 컨트랙트는 Pending(ACK 전)·Acknowledged(검토시간 중) 모두 허용 —
  // 실행 전까지 감사의 거부권을 데모 페이지에서 시연한다 (비가역).
  async function veto(): Promise<void> {
    if (signingAccount === null || signingClient === null || requestId === null) return;
    setError(null);
    setWrongNetwork(false);
    setBusy(true);
    try {
      setVetoTx(await vetoRequest(wallet.publicClient, signingClient, signingAccount, requestId));
      await refresh();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  async function execute(): Promise<void> {
    if (signingAccount === null || signingClient === null || requestId === null) return;
    setError(null);
    setWrongNetwork(false);
    setBusy(true);
    try {
      setExecTx(await executeRequest(wallet.publicClient, signingClient, signingAccount, requestId));
      await refresh();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  function startOver(): void {
    setRequestId(null);
    setDetail(null);
    setIndexed(false);
    setOnchain(null);
    setCreateTx(null);
    setAckTx(null);
    setVetoTx(null);
    setExecTx(null);
    setError(null);
    setWrongNetwork(false);
  }

  function changeActAs(index: number): void {
    setActAs(index);
    if (demoMode) {
      void wallet.connectDemo(index).catch(() => {
        /* 오류는 헤더 배너에 표시 */
      });
    }
  }

  // 검토시간 카운트다운 — 체인 시각 기준 (nowUnix + 스큐): 온체인 해제 시점과 표시가 일치
  let reviewRemaining: number | null = null;
  if (onchain !== null && onchain.status === 1 && onchain.ackAt > 0n && policy !== null) {
    reviewRemaining = Number(onchain.ackAt) + Number(policy.reviewDelay) - (nowUnix() + chainSkew);
  }

  // 검토시간 경과 후 온체인 전이 (D-071): 유휴 체인에서는 새 블록이 없어 canExecute의
  // block.timestamp 조건이 마지막 ACK 블록에 얼어붙는다. 카운트다운이 0이 되면 로컬
  // 체인(31337 게이트)에서 evm_mine으로 블록을 채굴하고 새로고침한다 — 아직
  // ReviewPending이면 5초 간격으로 재시도한다 (mineLocalBlock이 체인 가드를 담당).
  const mineRetryRef = useRef(0);
  useEffect(() => {
    if (phase !== "review" || onchain === null || reviewRemaining === null || reviewRemaining > 0) return;
    const now = Date.now();
    if (now - mineRetryRef.current < 5_000) return;
    mineRetryRef.current = now;
    void mineLocalBlock(wallet.publicClient).then(() => void refresh());
  }, [phase, onchain, reviewRemaining, wallet.publicClient, refresh]);

  const recipientLabel = DEMO_ROLES.find((r) => r.index === 3)?.label ?? "Recipient";

  return (
    <div>
      <div className="panel" style={{ borderColor: "rgba(245, 185, 66, 0.5)" }}>
        <div className="btn-row">
          <span className="simulation-badge">Simulation</span>
          <strong>Interactive demo — full lifecycle on the local Hardhat chain</strong>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>
          Everything here runs against chain 31337 with test ETH only — no real value, no mainnet. The demo wallet uses
          the public Hardhat development mnemonic. Writes go through the same wallet-signing path and chain guard as
          the production-style screens: on-chain state is authoritative, the portal only reads and submits.
        </p>
      </div>

      {signingAccount === null && (
        <div className="panel">
          <h2>Connect to begin</h2>
          {isDemoEnabled() ? (
            <div className="btn-row">
              <button
                className="btn-primary"
                disabled={wallet.busy}
                onClick={() => {
                  setActAs(2);
                  void wallet.connectDemo(2).catch(() => {
                    /* 오류는 헤더 배너에 표시 */
                  });
                }}
              >
                {wallet.busy ? "Connecting…" : "Start with demo wallet (Requester)"}
              </button>
              <span className="muted small">or connect an injected wallet / pick a demo role in the header.</span>
            </div>
          ) : (
            <p className="muted">
              No demo wallet configured (VITE_DEMO_MNEMONIC is not set) and no injected wallet detected.
            </p>
          )}
        </div>
      )}

      {signingAccount !== null && (
        <>
          <div className="panel">
            <h2>Act as</h2>
            <div className="btn-row">
              {demoMode ? (
                <>
                  <select value={actAs} onChange={(e) => changeActAs(Number.parseInt(e.target.value, 10))} disabled={busy}>
                    {DEMO_ROLES.map((role) => (
                      <option key={role.index} value={role.index}>
                        {role.label}
                      </option>
                    ))}
                  </select>
                  <span className="muted small mono" title={signingAccount}>
                    {shortenAddress(signingAccount, 10, 8)}
                  </span>
                  {wallet.isAuditor === true && <span className="pill pill-ok">auditor</span>}
                </>
              ) : (
                <span className="muted small">
                  Injected wallet <span className="mono">{shortenAddress(signingAccount, 10, 8)}</span> signs every
                  step — Acknowledge/Veto only succeed if this account is the Registry auditor.
                </span>
              )}
              <span className="muted small" style={{ marginLeft: "auto" }}>
                Vault balance:{" "}
                <strong title={vaultBalance !== null ? `${vaultBalance} wei` : undefined}>
                  {vaultBalance === null ? "—" : `${weiToEth(vaultBalance)} ETH`}
                </strong>
              </span>
            </div>
            <p className="muted small" style={{ marginBottom: 0 }}>
              Switching the account here plays every role in one session — this is the request-key / audit-key
              separation in action. Roles: Deployer/Executor · <strong>Auditor</strong> (only this one can
              Acknowledge/Veto — the <span className="pill pill-ok">auditor</span> badge marks it) · Requester ·
              Recipient.
            </p>
          </div>

          {wrongNetwork && <div className="banner banner-err">WRONG NETWORK — submissions blocked outside chain 31337.</div>}
          {error !== null && (
            <div className="banner banner-err">
              {error}{" "}
              <button onClick={() => setError(null)} style={{ marginLeft: 8 }}>
                Dismiss
              </button>
            </div>
          )}

          <div className="panel">
            <h2>Guided lifecycle — how to use this page, step by step</h2>
            <div
              className="progress"
              role="progressbar"
              aria-label="Lifecycle progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progressPct)}
            >
              <div
                style={{
                  width: `${progressPct}%`,
                  ...(phase === "vetoed" ? { background: "var(--err)" } : phase === "unknown" ? { background: "var(--warn)" } : {}),
                }}
              />
            </div>
            <p className="mono small" style={{ margin: "6px 0 0" }}>
              {stepLabel}
            </p>
            <ol className="stepper">
              <Step index={0} current={currentIdx} title="1 · Requester creates a transfer request" doneDesc={createTx !== null ? `tx ${shortenHash(createTx.hash, 10, 8)} · block #${createTx.blockNumber}` : undefined}>
                <p className="step-desc">
                  Signs <span className="mono">Vault.requestTransfer(recipient, amount, validity)</span> with the
                  Requester key. The Registry records an immutable action hash binding chain, contracts, policy, amount
                  and recipient.
                </p>
                {phase === "create" && (
                  <div className="btn-row">
                    <label className="field">
                      Amount (ETH)
                      <input value={amountEth} onChange={(e) => setAmountEth(e.target.value)} style={{ width: 140 }} />
                    </label>
                    <label className="field">
                      Validity (s)
                      <input
                        type="number"
                        value={validity}
                        min={policy === null ? undefined : Number(policy.reviewDelay) + 1}
                        max={policy === null ? undefined : Number(policy.maxValidity)}
                        onChange={(e) => setValidity(Number.parseInt(e.target.value, 10) || DEFAULT_VALIDITY)}
                        style={{ width: 110 }}
                      />
                    </label>
                    <label className="field" style={{ flex: 1, minWidth: 260 }}>
                      Recipient ({recipientLabel})
                      <input value={recipient} onChange={(e) => setRecipient(e.target.value)} className="mono" />
                    </label>
                    <button
                      className="btn-primary"
                      disabled={busy || signingAccount === null || !isRequesterAccount}
                      onClick={() => void createRequest()}
                      title={isRequesterAccount ? undefined : "Only the Vault requester account can create requests"}
                    >
                      {busy ? "Submitting…" : "Create request"}
                    </button>
                    {vaultBalance !== null && ethToWei(amountEth) !== null && vaultBalance < (ethToWei(amountEth) ?? 0n) && (
                      <button disabled={busy} onClick={() => void fundVault()} title={`Deposit ${FUND_AMOUNT_ETH} ETH of test ETH into the vault`}>
                        Fund vault (+{FUND_AMOUNT_ETH} ETH)
                      </button>
                    )}
                  </div>
                )}
                {phase === "create" && signingAccount !== null && !isRequesterAccount && (
                  <p className="muted small">
                    Only the Vault requester can create requests — on-chain{" "}
                    <span className="mono">Vault.requester()</span> is{" "}
                    <span className="mono">{shortenAddress(vaultRequester ?? "", 10, 8)}</span>.{" "}
                    {demoMode ? (
                      <>
                        Switch «Act as» to <strong>Requester</strong> above.
                      </>
                    ) : (
                      "Switch to that account in your wallet."
                    )}
                  </p>
                )}
                {policy !== null && phase === "create" && (
                  <p className="muted small">
                    Validity must satisfy reviewDelay &lt; validity ≤ maxValidity → currently{" "}
                    {Number(policy.reviewDelay) + 1}…{policy.maxValidity} s.
                  </p>
                )}
              </Step>

              <Step index={1} current={currentIdx} title="2 · Monitor indexes the event" doneDesc={indexed && detail !== null ? `indexed — status "${detail.request.status}"` : undefined}>
                <p className="step-desc">
                  The Monitor picks up <span className="mono">RequestCreated</span> from the chain and projects it into
                  the read API. This page polls every {POLL_MS / 1000}s — no refresh needed.
                </p>
                {phase === "indexing" && <p className="muted small">Waiting for the indexer… (usually &lt; 5s)</p>}
              </Step>

              <Step index={2} current={currentIdx} title="3 · Auditor acknowledges — or vetoes" doneDesc={ackTx !== null ? `tx ${shortenHash(ackTx.hash, 10, 8)} · block #${ackTx.blockNumber}` : vetoTx !== null ? `vetoed — tx ${shortenHash(vetoTx.hash, 10, 8)} · block #${vetoTx.blockNumber}` : undefined}>
                <p className="step-desc">
                  The auditor reviews the recorded action and signs <span className="mono">acknowledge(requestId)</span>.
                  ACK is the auditors acceptance to the review window — it does not move funds. Instead, the auditor can
                  <strong> veto</strong> — permanently blocking the transfer (irreversible, allowed while the request is
                  still Pending).
                </p>
                {phase === "ack" && (
                  <div className="btn-row">
                    <button className="btn-ok" disabled={busy || wallet.isAuditor !== true} onClick={() => void ack()}>
                      {busy ? "Submitting…" : "Acknowledge (Auditor key)"}
                    </button>
                    <button
                      className="btn-danger"
                      disabled={busy || wallet.isAuditor !== true}
                      onClick={() => void veto()}
                      title="Sign RequestVetoed — irreversible; blocks the transfer permanently"
                    >
                      {busy ? "Submitting…" : "Veto (Auditor key)"}
                    </button>
                    {wallet.isAuditor !== true && (
                      <span className="muted small">
                        {demoMode ? "Switch " : "This account is not the auditor — switch to "}
                        <strong>Auditor</strong>
                        {demoMode ? " role above." : " in your wallet."}
                      </span>
                    )}
                  </div>
                )}
                {phase === "indexing" && (
                  <p className="muted small">
                    The Acknowledge button appears as soon as the request is indexed (usually &lt; 5s). If this waits too
                    long, the Monitor may be down — check the indexer status on the Dashboard.
                  </p>
                )}
                {requestId === null && (
                  <p className="muted small">
                    No request in this page session yet — create one in step 1 first. Note: refreshing this page starts a
                    new session; recorded requests stay visible under Audit.
                  </p>
                )}
              </Step>

              <Step index={3} current={currentIdx} title="4 · Review window (forced delay)" doneDesc={reviewRemaining !== null && reviewRemaining <= 0 ? "review window elapsed" : undefined}>
                <p className="step-desc">
                  After ACK, execution stays blocked for <strong>reviewDelay</strong> seconds — the pre-execution audit
                  opportunity. Anyone can still inspect the action hash and VETO during this window.
                </p>
                {phase === "review" && (
                  <>
                    {reviewRemaining !== null && reviewRemaining > 0 ? (
                      <>
                        <div className="progress">
                          <div
                            style={{
                              width: `${policy !== null && Number(policy.reviewDelay) > 0 ? Math.min(100, Math.max(0, ((Number(policy.reviewDelay) - reviewRemaining) / Number(policy.reviewDelay)) * 100)) : 0}%`,
                            }}
                          />
                        </div>
                        {/* 시간값을 크게 — 검토시간 잔여를 한눈에 확인 (사용자 요청) */}
                        <p className="countdown-caption">Execute unlocks in</p>
                        <div className="countdown-time mono" role="timer" aria-live="polite">
                          {formatCountdown(reviewRemaining)}
                        </div>
                      </>
                    ) : (
                      <p className="mono">review window elapsed — request is executable.</p>
                    )}
                    {/* 검토시간 중 거부 시연 (D-072): 컨트랙트는 Acknowledged 상태에서도 veto 허용 */}
                    <div className="btn-row">
                      <button
                        className="btn-danger"
                        disabled={busy || wallet.isAuditor !== true}
                        onClick={() => void veto()}
                        title="Sign RequestVetoed — irreversible; the audit opportunity of the review window"
                      >
                        {busy ? "Submitting…" : "Veto now (Auditor key)"}
                      </button>
                      <span className="muted small">
                        {wallet.isAuditor === true
                          ? "The review window is the audit opportunity — veto still blocks the transfer, even after ACK."
                          : "Switch to Auditor role above to exercise the veto during this window."}
                      </span>
                    </div>
                  </>
                )}
              </Step>

              <Step index={4} current={currentIdx} title="5 · Execute the transfer" doneDesc={execTx !== null ? `tx ${shortenHash(execTx.hash, 10, 8)} · block #${execTx.blockNumber}` : undefined}>
                <p className="step-desc">
                  Once acknowledged + review elapsed + not expired + not vetoed, anyone may submit{" "}
                  <span className="mono">Vault.execute(requestId)</span>. Conditions, consumption and transfer are
                  atomic — double spend and reentrancy revert.
                </p>
                {phase === "execute" && (
                  <div className="btn-row">
                    <button className="btn-primary" disabled={busy} onClick={() => void execute()}>
                      {busy ? "Submitting…" : "Execute transfer"}
                    </button>
                    <span className="muted small">
                      {weiToEth(detail?.request.amount ?? "0")} ETH → {shortenAddress(recipient, 8, 6)}
                    </span>
                  </div>
                )}
                {phase === "review" && onchain !== null && (
                  <p className="muted small">
                    Not yet executable: {REASON_NAMES[onchain.reason] ?? onchain.reason} — the Execute button unlocks
                    automatically when the window closes.
                  </p>
                )}
              </Step>

              <Step index={5} current={currentIdx} title="6 · Done — verify anywhere" doneDesc={phase === "done" ? "status: executed" : undefined}>
                {phase === "done" && (
                  <>
                    <p className="step-desc">
                      The request is <strong>executed</strong> and the ledger holds every step with block/tx proofs.
                    </p>
                    <div className="btn-row">
                      <button
                        onClick={() => {
                          if (requestId !== null) navigate(`#/requests/${requestId}`);
                        }}
                      >
                        Open in Audit detail
                      </button>
                      <button onClick={startOver}>Run another round</button>
                    </div>
                  </>
                )}
              </Step>
            </ol>

            <p className="muted small">
              <strong>Try the veto path:</strong> switch «Act as» to <strong>Auditor</strong> and click{" "}
              <strong>Veto</strong> in step 3 (before ACK) — or «Veto now» during the review window in step 4 (the
              contract allows veto until execution). Veto is <strong>irreversible</strong>: the banner below then shows
              the request is permanently blocked — the veto right in action. The same action also lives under{" "}
              <strong>Audit</strong> → request detail.
            </p>
            <p className="muted small" style={{ marginBottom: 0 }}>
              <strong>Good to know:</strong> this page keeps its round in memory — refreshing starts a new session
              (earlier requests stay under Audit). Everything runs on chain 31337 with test ETH only, and writes are
              blocked outside this chain by the same chain guard as the other screens.
            </p>

            {phase === "vetoed" && (
              <div className="banner banner-warn">
                This request was vetoed — the transfer is permanently blocked. That is the veto right working.{" "}
                {vetoTx !== null && (
                  <span className="mono">
                    tx {shortenHash(vetoTx.hash, 10, 8)} · block #{vetoTx.blockNumber}
                  </span>
                )}{" "}
                <button onClick={startOver}>Run another round</button>
              </div>
            )}
            {phase === "unknown" && (
              <div className="banner banner-err">
                On-chain state unavailable for this request — is the portal pointing at chain 31337 with the same
                deployment? <button onClick={startOver}>Reset</button>
              </div>
            )}
          </div>

          {requestId !== null && detail !== null && (
            <p className="muted small">
              Current request: <span className="mono" title={requestId}>{shortenHash(requestId, 12, 10)}</span> ·
              on-chain status {onchain === null ? "—" : onchain.status} · index status {detail.request.status}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function Step({
  index,
  current,
  title,
  doneDesc,
  children,
}: {
  index: number;
  current: number;
  title: string;
  doneDesc?: string;
  children: ReactNode;
}) {
  const done = index < current;
  const isCurrent = index === current;
  return (
    <li className={done ? "step-done" : isCurrent ? "step-current" : undefined}>
      <div className="step-num">{done ? "✓" : index + 1}</div>
      <div className="step-body">
        <div className="step-title">{title}</div>
        {done && doneDesc !== undefined && <div className="step-desc mono">{doneDesc}</div>}
        {children}
      </div>
    </li>
  );
}
