// Record Seal Portal — Flow (전체 흐름 안내) 화면
//
// 사용자 요청(2026-12-21)으로 추가: "요청 → 인덱싱 → 감사 확인(ACK) → 검토시간 → 실행/거부"
// 전체 흐름을 사이트 안에서 본다. 다이어그램은 버전 고정 mermaid(11.17.2)를 jsdelivr CDN으로
// 브라우저가 동적 로드해 렌더링한다(D-065 — D-064의 «네이티브 렌더링» 결정을 사용자 요청으로
// 수정; lockfile/이미지 재빌드 없이 현재 체인·데이터를 보존). CDN 실패 시에도 아래 네이티브
// 스테퍼가 전체 흐름을 대체 표기한다. 페이지 하단에 mermaid 원본을 접이식으로 제공해
// 외부 렌더러(mermaid.live 등)에 복사·붙여넣기로 쓸 수 있게 한다.
//
// UI 텍스트는 영문(D-043 계승 — App.tsx 헤더 주석), 테마는 블랙 단일 스타일시트.

import { useEffect, useState } from "react";
import { navigate } from "../router.ts";

const MERMAID_SOURCE = `sequenceDiagram
    participant R as Requester
    participant V as Vault / Registry (chain)
    participant M as Monitor / Portal (read side)
    participant A as Auditor
    participant E as Executor

    R->>V: 1. requestTransfer (signed)
    Note over V: RequestCreated — immutable action record (actionHash binds chain, contracts, policy, amount, recipient)
    V-->>M: 2. event indexed — listed live on Dashboard / Audit (right to know)
    A->>M: 3. review the recorded action
    A->>V: 4. acknowledge (auditor-signed)
    Note over V: 5. review window starts (reviewDelay) — execute always reverts (ReviewPending)
    alt no anomaly
        E->>V: 6a. execute after the window
        Note over V: atomic verify + consume + transfer (right to execute)
    else anomaly found
        A->>V: 6b. veto (auditor-signed)
        Note over V: permanently blocked — no key can execute (right to veto)
    end`;

interface FlowStep {
  n: string;
  title: string;
  actor: string;
  actorTone?: "ok" | "warn" | "err";
  fn?: string;
  event?: string;
  desc: string;
}

const STEPS: FlowStep[] = [
  {
    n: "1",
    title: "Requester records a transfer request",
    actor: "Requester",
    fn: "Vault.requestTransfer(recipient, amount, validity)",
    event: "RequestCreated",
    desc:
      "The requester signs a request. No funds move — the action itself is recorded immutably. The action hash binds chain id, Registry, Vault, nonce, policy, amount and recipient, so nothing about the action can change before execution.",
  },
  {
    n: "2",
    title: "Monitor indexes the event — everyone can see it",
    actor: "Monitor",
    event: "RequestCreated (indexed)",
    desc:
      "The read-side Monitor picks the event up from the chain and projects it into the API. The Dashboard and Audit lists update live (SSE). This is the right to know: the request is visible before any money moves.",
  },
  {
    n: "3",
    title: "Auditor reviews and acknowledges",
    actor: "Auditor",
    fn: "Registry.acknowledge(requestId)",
    event: "RequestAcknowledged",
    desc:
      "The auditor checks amount, recipient and the action hash, then signs the ACK. Only the on-chain auditor account can do this. ACK opens the review window — it does not move funds.",
  },
  {
    n: "4",
    title: "Review window — execution is force-blocked",
    actor: "Registry (on-chain)",
    event: "execute → revert (ReviewPending)",
    desc:
      "After ACK, execute stays blocked for reviewDelay seconds (local: 120s, Sepolia: 300s). This forced delay is the pre-execution audit opportunity: even a stolen requester key cannot cash out instantly, and anyone may still inspect and veto during the window.",
  },
  {
    n: "5a",
    title: "Happy path — execute the transfer",
    actor: "Executor",
    actorTone: "ok",
    fn: "Vault.execute(requestId)",
    event: "RequestConsumed + transfer",
    desc:
      "Once acknowledged, the window elapsed, the request is unexpired and not vetoed, anyone may submit execute. Conditions, consumption and transfer happen atomically in one transaction — double spend and reentrancy revert. The state also reverts if the transfer fails.",
  },
  {
    n: "5b",
    title: "Anomaly path — auditor vetoes",
    actor: "Auditor",
    actorTone: "warn",
    fn: "Registry.veto(requestId)",
    event: "RequestVetoed",
    desc:
      "If the recorded action looks wrong (wrong recipient, wrong amount, unknown origin), the auditor vetoes. A vetoed request can never execute — not after the window, not after expiry, not with the requester key. That is the veto right.",
  },
];

const RIGHTS: Array<{ right: string; enforced: string; where: string }> = [
  {
    right: "Right to know",
    enforced: "RequestCreated event — immutable on-chain record",
    where: "Audit list, request detail timeline",
  },
  {
    right: "Right to audit",
    enforced: "acknowledge() restricted to the on-chain auditor account",
    where: "Request detail — Acknowledge button (auditor only)",
  },
  {
    right: "Review window",
    enforced: "reviewDelay enforced on-chain — execute reverts (ReviewPending)",
    where: "Demo countdown, detail «executable at» timestamp",
  },
  {
    right: "Right to veto",
    enforced: "veto() restricted to auditor — Vetoed is final and irreversible",
    where: "Request detail — Veto button, vetoed status",
  },
  {
    right: "Right to execute",
    enforced: "atomic canExecute check + consumption + transfer",
    where: "Execute button, executed status, receipts",
  },
];

const MERMAID_CDN = "https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.esm.min.mjs";

interface MermaidApi {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, text: string) => Promise<{ svg: string }>;
}

function MermaidDiagram({ source }: { source: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async (): Promise<void> => {
      try {
        // @vite-ignore: 번들러가 CDN URL을 해석하지 않게 둔다 — 런타임 브라우저 import(D-065).
        const url: string = MERMAID_CDN;
        const mod = (await import(/* @vite-ignore */ url)) as { default: MermaidApi };
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          theme: "base",
          securityLevel: "strict",
          themeVariables: {
            darkMode: true,
            background: "transparent",
            primaryColor: "#1a1a21",
            primaryBorderColor: "#6c5ce7",
            primaryTextColor: "#e8e8ea",
            lineColor: "#9a9aa5",
            secondaryColor: "#131318",
            tertiaryColor: "#1a1a21",
            actorBkg: "#1a1a21",
            actorBorder: "#6c5ce7",
            actorTextColor: "#e8e8ea",
            actorLineColor: "#9a9aa5",
            signalColor: "#e8e8ea",
            signalTextColor: "#e8e8ea",
            noteBkgColor: "#1a1a21",
            noteBorderColor: "#26262e",
            noteTextColor: "#9a9aa5",
            labelBoxBkgColor: "#1a1a21",
            labelBoxBorderColor: "#26262e",
            labelTextColor: "#e8e8ea",
            fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
          },
        });
        const { svg: rendered } = await mermaid.render("rs-flow-diagram", source);
        if (!cancelled) setSvg(rendered);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [source]);

  if (failed) {
    return (
      <p className="muted small" style={{ marginBottom: 0 }}>
        The mermaid diagram could not be loaded from the CDN (offline or blocked). The step-by-step breakdown below covers
        the same flow, and the diagram source is available at the bottom of this page.
      </p>
    );
  }
  if (svg === null) {
    return (
      <p className="muted small" style={{ marginBottom: 0 }}>
        Loading the mermaid diagram from the CDN…
      </p>
    );
  }
  return <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export default function Flow() {
  return (
    <div>
      <div className="panel">
        <h2>How Record Seal works</h2>
        <p className="muted small" style={{ marginBottom: 0 }}>
          Record Seal proves that a protected action can be <strong>seen, reviewed and stopped before it executes</strong> —
          even if the requester&apos;s signing key is compromised. The request key can only <em>record</em> actions; moving
          funds always passes an on-chain audit gate with an independent auditor and a forced review window.
        </p>
      </div>

      <div className="panel">
        <h2>Roles</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Role</th>
                <th>Key</th>
                <th>Can sign</th>
                <th>Cannot</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Requester</td>
                <td>request key</td>
                <td className="mono">requestTransfer</td>
                <td>move funds directly</td>
              </tr>
              <tr>
                <td>Auditor</td>
                <td>separate audit key</td>
                <td className="mono">acknowledge · veto</td>
                <td>move funds</td>
              </tr>
              <tr>
                <td>Executor</td>
                <td>any key</td>
                <td className="mono">execute</td>
                <td>bypass the on-chain conditions</td>
              </tr>
              <tr>
                <td>Recipient</td>
                <td>—</td>
                <td>—</td>
                <td>sign anything (receives ETH only)</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>
          Key separation is the point: compromising the request key gives an attacker the ability to <em>ask</em>, never to{" "}
          <em>take</em>.
        </p>
      </div>

      <div className="panel">
        <h2>Full flow</h2>
        <MermaidDiagram source={MERMAID_SOURCE} />
        <p className="muted small" style={{ marginBottom: 0 }}>
          Rendered client-side with mermaid 11.17.2 loaded from jsDelivr (pinned version, no bundle dependency — D-065).
          The same flow in detail:
        </p>
        <ol className="stepper">
          {STEPS.map((s) => (
            <li key={s.n}>
              <span className="step-num">{s.n}</span>
              <div className="step-body">
                <div className="step-title">{s.title}</div>
                <div className="btn-row" style={{ margin: "4px 0" }}>
                  <span className="pill">{s.actor}</span>
                  {s.fn !== undefined && <code>{s.fn}</code>}
                  {s.event !== undefined && (
                    <span className={s.actorTone === "ok" ? "pill pill-ok" : s.actorTone === "warn" ? "pill pill-warn" : "pill"}>
                      {s.event}
                    </span>
                  )}
                </div>
                <p className="step-desc" style={{ marginBottom: 0 }}>
                  {s.desc}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div className="panel">
        <h2>The five rights — and where each is enforced</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Right</th>
                <th>Enforced by</th>
                <th>See it in this portal</th>
              </tr>
            </thead>
            <tbody>
              {RIGHTS.map((r) => (
                <tr key={r.right}>
                  <td>
                    <strong>{r.right}</strong>
                  </td>
                  <td>{r.enforced}</td>
                  <td className="muted">{r.where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ marginBottom: 0 }}>
          The same five rights were demonstrated on Sepolia testnet with public transaction evidence (docs/SEPOLIA.md §7):
          an early execute reverted with ReviewPending, and an execute after veto reverted with Vetoed.
        </p>
      </div>

      <div className="panel">
        <h2>What if the request key is stolen?</h2>
        <ul className="muted small">
          <li>The attacker can only <strong>create requests</strong> — execute is gated on-chain, and holding the key is not enough.</li>
          <li>During the review window the request is visible on the Dashboard; an anomalous action can be <strong>vetoed</strong> before it ever executes.</li>
          <li>A vetoed or expired request is <strong>permanently unexecutable</strong> — the gate re-checks every condition at execution time.</li>
          <li>Every step leaves a public receipt (tx hash, block) — the ledger is the evidence, the portal is only a view.</li>
        </ul>
      </div>

      <div className="panel">
        <details>
          <summary>
            <strong>Mermaid source</strong> <span className="muted small">— copy into any mermaid renderer (e.g. mermaid.live)</span>
          </summary>
          <p className="muted small">
            The diagram above is rendered with this exact source, loaded from the pinned mermaid CDN build (D-065). Copy it
            into any mermaid renderer (e.g. mermaid.live) if you prefer.
          </p>
          <pre className="code-block">{MERMAID_SOURCE}</pre>
        </details>
      </div>

      <div className="panel">
        <h2>Try it</h2>
        <div className="btn-row">
          <button className="btn-primary" onClick={() => navigate("#/demo")}>
            Run the guided demo (sign every step)
          </button>
          <button onClick={() => navigate("#/audit")}>Browse recorded requests</button>
        </div>
      </div>
    </div>
  );
}