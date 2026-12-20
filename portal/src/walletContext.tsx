// Record Seal Portal — 지갑 상태 컨텍스트 (P5)
//
// 지갑 세션(모드/계정/체인)을 앱 전역 상태로 관리한다.
// 쓰기 제출 자체는 actions.ts가 담당하고, 모든 쓰기 전 체인 가드는
// guardWriteChain()(= assertLocalChain)이 강제한다 (E02).

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Address, PublicClient, WalletClient } from "viem";
import { REGISTRY_ADDRESS, registryAbi } from "./chain.ts";
import { LOCAL_CHAIN_ID, WrongChainError } from "./chainGuard.ts";
import {
  deriveDemoAccount,
  hasInjectedProvider,
  makeDemoWalletClient,
  makeInjectedWalletClient,
  makePublicClient,
  requestInjectedAccounts,
} from "./wallet.ts";

export type WalletMode = "injected" | "demo";

export interface WalletContextValue {
  publicClient: PublicClient;
  walletClient: WalletClient | null;
  mode: WalletMode | null;
  account: Address | null;
  addressIndex: number | null; // demo 모드 전용
  chainId: number | null;
  isAuditor: boolean | null; // 온체인 registry.auditor() 대조
  busy: boolean;
  lastError: string | null;
  wrongNetwork: boolean;
  connectInjected: () => Promise<void>;
  connectDemo: (addressIndex: number) => Promise<void>;
  disconnect: () => void;
  clearError: () => void;
  refreshChainId: () => Promise<void>;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (ctx === null) throw new Error("useWallet must be used within WalletProvider");
  return ctx;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const publicClientRef = useRef<PublicClient | null>(null);
  if (publicClientRef.current === null) {
    publicClientRef.current = makePublicClient();
  }
  const publicClient = publicClientRef.current;

  const [walletClient, setWalletClient] = useState<WalletClient | null>(null);
  const [mode, setMode] = useState<WalletMode | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [addressIndex, setAddressIndex] = useState<number | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [isAuditor, setIsAuditor] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const refreshChainId = useCallback(async (): Promise<void> => {
    try {
      const id = await publicClient.getChainId();
      setChainId(id);
    } catch {
      setChainId(null); // RPC 미 reachable — 다음 tick에 재시도
    }
  }, [publicClient]);

  // 연결된 계정 → 온체인 auditor 대조 (Ack/Veto 권한 표시용)
  const refreshAuditorRole = useCallback(
    async (addr: Address | null): Promise<void> => {
      if (addr === null) {
        setIsAuditor(null);
        return;
      }
      try {
        const auditor = (await publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: registryAbi,
          functionName: "auditor",
        })) as Address;
        setIsAuditor(auditor.toLowerCase() === addr.toLowerCase());
      } catch {
        setIsAuditor(null); // Registry 조회 실패는 역할 미확인일 뿐 — 쓰기 가드는 별도
      }
    },
    [publicClient],
  );

  const connectInjected = useCallback(async (): Promise<void> => {
    setBusy(true);
    setLastError(null);
    try {
      const client = makeInjectedWalletClient();
      const addr = await requestInjectedAccounts(client);
      setWalletClient(client);
      setMode("injected");
      setAccount(addr);
      setAddressIndex(null);
      await refreshChainId();
      await refreshAuditorRole(addr);
    } catch (err) {
      if (err instanceof WrongChainError) {
        // 연결은 허용하되 UI가 WRONG NETWORK을 표시 — 쓰기 경로는 가드가 차단
        await refreshChainId();
      }
      setLastError(err instanceof Error ? err.message : String(err));
      throw err;
    } finally {
      setBusy(false);
    }
  }, [refreshAuditorRole, refreshChainId]);

  const connectDemo = useCallback(
    async (index: number): Promise<void> => {
      setBusy(true);
      setLastError(null);
      try {
        // 데모 모드는 31337 전용 — 다른 체인에서는 연결 자체를 거부한다
        const id = await publicClient.getChainId();
        setChainId(id);
        if (id !== LOCAL_CHAIN_ID) {
          throw new WrongChainError(id);
        }
        const client = makeDemoWalletClient(index);
        setWalletClient(client);
        setMode("demo");
        setAccount(deriveDemoAccount(index).address);
        setAddressIndex(index);
        await refreshAuditorRole(deriveDemoAccount(index).address);
      } catch (err) {
        setLastError(err instanceof Error ? err.message : String(err));
        throw err;
      } finally {
        setBusy(false);
      }
    },
    [publicClient, refreshAuditorRole],
  );

  const disconnect = useCallback((): void => {
    setWalletClient(null);
    setMode(null);
    setAccount(null);
    setAddressIndex(null);
    setIsAuditor(null);
    setLastError(null);
  }, []);

  const clearError = useCallback((): void => setLastError(null), []);

  // injected 지갑의 계정/체인 변경 이벤트 반영
  useEffect(() => {
    if (!hasInjectedProvider()) return;
    const provider = window.ethereum;
    if (provider === undefined || provider.on === undefined) return;

    const onAccountsChanged = (...args: never[]): void => {
      const accounts = args[0] as string[];
      if (accounts.length === 0) {
        disconnect();
      } else {
        const addr = accounts[0] as Address;
        setAccount((prev) => (prev?.toLowerCase() === addr.toLowerCase() ? prev : addr));
        void refreshAuditorRole(addr);
      }
    };
    const onChainChanged = (...args: never[]): void => {
      const hex = args[0] as string;
      setChainId(Number.parseInt(hex, 16));
    };

    provider.on("accountsChanged", onAccountsChanged as (...args: never[]) => void);
    provider.on("chainChanged", onChainChanged as (...args: never[]) => void);
    return () => {
      provider.removeListener?.("accountsChanged", onAccountsChanged as (...args: never[]) => void);
      provider.removeListener?.("chainChanged", onChainChanged as (...args: never[]) => void);
    };
  }, [disconnect, refreshAuditorRole]);

  // 체인 ID 주기 갱신 (지갑에서 네트워크를 바꾸는 경우 감지 — 쓰기 가드는 제출 시점 재확인)
  useEffect(() => {
    void refreshChainId();
    const id = setInterval(() => void refreshChainId(), 15_000);
    return () => clearInterval(id);
  }, [refreshChainId]);

  const wrongNetwork = chainId !== null && chainId !== LOCAL_CHAIN_ID;

  const value = useMemo<WalletContextValue>(
    () => ({
      publicClient,
      walletClient,
      mode,
      account,
      addressIndex,
      chainId,
      isAuditor,
      busy,
      lastError,
      wrongNetwork,
      connectInjected,
      connectDemo,
      disconnect,
      clearError,
      refreshChainId,
    }),
    [
      publicClient,
      walletClient,
      mode,
      account,
      addressIndex,
      chainId,
      isAuditor,
      busy,
      lastError,
      wrongNetwork,
      connectInjected,
      connectDemo,
      disconnect,
      clearError,
      refreshChainId,
    ],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
