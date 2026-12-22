// Record Seal Portal — 앱 셸 (P5)
//
// 헤더(내비 + 지갑 위젯) + 라우트 화면 + 푸터. 지갑 상태는 WalletProvider가 보유한다.
// UI 텍스트는 영문, 테마는 블랙(단순 CSS — D-043).

import { useState } from "react";
import { LOCAL_CHAIN_ID } from "./chainGuard.ts";
import { shortenAddress } from "./format.ts";
import { navigate, useRoute, type Route } from "./router.ts";
import Dashboard from "./screens/Dashboard.tsx";
import Audit from "./screens/Audit.tsx";
import RequestDetail from "./screens/RequestDetail.tsx";
import Demo from "./screens/Demo.tsx";
import Flow from "./screens/Flow.tsx";
import { WalletProvider, useWallet } from "./walletContext.tsx";
import { demoAccountOptions, hasInjectedProvider, isDemoEnabled } from "./wallet.ts";

function NavLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <a
      href={href}
      className={active ? "active" : undefined}
      onClick={(e) => {
        e.preventDefault();
        navigate(href);
      }}
    >
      {label}
    </a>
  );
}

function WalletWidget() {
  const wallet = useWallet();
  const [demoOptions] = useState(() => demoAccountOptions());

  if (wallet.account !== null) {
    const roleLabel =
      wallet.mode === "demo"
        ? (demoOptions.find((o) => o.index === wallet.addressIndex)?.label ?? "Demo wallet")
        : "Injected wallet";
    return (
      <div className="wallet-widget">
        <span className="wallet-account" title={wallet.account}>
          {roleLabel}: {shortenAddress(wallet.account, 6, 4)}
        </span>
        {wallet.isAuditor === true && <span className="pill pill-ok">Auditor</span>}
        {wallet.isAuditor === false && <span className="pill">Not auditor</span>}
        <button onClick={wallet.disconnect}>Disconnect</button>
      </div>
    );
  }

  return (
    <div className="wallet-widget">
      {hasInjectedProvider() && (
        <button
          className="btn-primary"
          disabled={wallet.busy}
          onClick={() => {
            void wallet.connectInjected().catch(() => {
              /* 오류는 wallet.lastError 배너에 표시 */
            });
          }}
        >
          {wallet.busy ? "Connecting…" : "Connect Wallet"}
        </button>
      )}
      {isDemoEnabled() && (
        <select
          value=""
          disabled={wallet.busy}
          onChange={(e) => {
            const index = Number.parseInt(e.target.value, 10);
            if (Number.isInteger(index)) {
              void wallet.connectDemo(index).catch(() => {
                /* 오류는 배너에 표시 */
              });
            }
          }}
        >
          <option value="" disabled>
            Demo Wallet…
          </option>
          {demoOptions.map((o) => (
            <option key={o.index} value={o.index}>
              {o.label} — {shortenAddress(o.address, 6, 4)}
            </option>
          ))}
        </select>
      )}
      {!hasInjectedProvider() && !isDemoEnabled() && (
        <span className="muted small">No wallet available (set VITE_DEMO_MNEMONIC or use an injected wallet)</span>
      )}
    </div>
  );
}

function NetworkPill() {
  const wallet = useWallet();
  if (wallet.chainId === null) {
    return <span className="pill" title="RPC unreachable">RPC —</span>;
  }
  if (wallet.wrongNetwork) {
    return (
      <span className="pill pill-err" title={`Wallet/RPC is on chain ${wallet.chainId}; Record Seal PoC requires chain ${LOCAL_CHAIN_ID}`}>
        WRONG NETWORK (chain {wallet.chainId})
      </span>
    );
  }
  return <span className="pill pill-ok">chain {wallet.chainId}</span>;
}

function Shell({ route }: { route: Route }) {
  const wallet = useWallet();
  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="brand-title">Record Seal</span>
          <span className="brand-sub">Pre-execution audit · veto right · Ethereum PoC</span>
        </div>
        <nav className="nav">
          <NavLink href="#/" label="Dashboard" active={route.name === "dashboard"} />
          <NavLink href="#/audit" label="Audit" active={route.name === "audit"} />
          <NavLink href="#/demo" label="Demo" active={route.name === "demo"} />
          <NavLink href="#/flow" label="Flow" active={route.name === "flow"} />
          <a href="https://sas-security.site/" target="_blank" rel="noopener noreferrer">
            Record Seal
          </a>
        </nav>
        <div className="header-right">
          <NetworkPill />
          <WalletWidget />
        </div>
      </header>

      <main className="main">
        {wallet.wrongNetwork && (
          <div className="banner banner-err">
            WRONG NETWORK — the connected RPC/wallet is on chain {wallet.chainId}. Record Seal PoC only accepts
            chain {LOCAL_CHAIN_ID} (Hardhat local). All write actions are blocked until you switch networks.
          </div>
        )}
        {wallet.lastError !== null && (
          <div className="banner banner-err">
            {wallet.lastError}{" "}
            <button onClick={wallet.clearError} style={{ marginLeft: 8 }}>
              Dismiss
            </button>
          </div>
        )}
        <Screen route={route} />
      </main>

      <footer className="footer">
        <span>Record Seal — Ethereum PoC. Read-only portal; signing happens in your wallet.</span>
        <span>On-chain state is authoritative — the API/DB is a recoverable index.</span>
      </footer>
    </div>
  );
}

export default function App() {
  const route = useRoute();
  return (
    <WalletProvider>
      <Shell route={route} />
    </WalletProvider>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case "dashboard":
      return <Dashboard />;
    case "audit":
      return <Audit initialStatus={route.status} />;
    case "request":
      return <RequestDetail id={route.id} />;
    case "demo":
      return <Demo />;
    case "flow":
      return <Flow />;
    case "notFound":
      return (
        <div className="panel">
          <h2>Not found</h2>
          <p className="muted">
            No screen for <code>#{route.path}</code>.{" "}
            <a
              href="#/"
              onClick={(e) => {
                e.preventDefault();
                navigate("#/");
              }}
            >
              Back to Dashboard
            </a>
          </p>
        </div>
      );
  }
}
