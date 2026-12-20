// Record Seal Portal — 표시 형식 헬퍼 (P5)
//
// 금액은 wei(10진 문자열)로 받아 ETH로 표시하고, 툴팁에 원본 wei를 노출한다
// (계획서 §5.2 응답 규약: 금액·bigint는 문자열). UI 텍스트는 영문.

const WEI_PER_ETH = 10n ** 18n;

// wei 문자열/bigint → ETH 십진 문자열 (소수부 최대 6자리, trailing zero 제거)
export function weiToEth(wei: string | bigint): string {
  const v = typeof wei === "string" ? BigInt(wei) : wei;
  const whole = v / WEI_PER_ETH;
  const fracRaw = (v % WEI_PER_ETH).toString().padStart(18, "0");
  const frac = fracRaw.slice(0, 6).replace(/0+$/, "");
  return frac.length > 0 ? `${whole}.${frac}` : String(whole);
}

// ETH 문자열 → wei bigint (데모 입력용). 유효하지 않으면 null.
export function ethToWei(eth: string): bigint | null {
  const trimmed = eth.trim();
  if (!/^\d+(\.\d{1,18})?$/.test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  try {
    return BigInt(whole) * WEI_PER_ETH + (frac.length > 0 ? BigInt(frac.padEnd(18, "0")) : 0n);
  } catch {
    return null;
  }
}

// 주소 단축 표시 — 툴팁/타이틀에 전체 주소를 노출
export function shortenAddress(address: string, lead = 6, tail = 4): string {
  if (address.length <= lead + tail + 1) return address;
  return `${address.slice(0, lead)}…${address.slice(-tail)}`;
}

// 해시 단축 표시
export function shortenHash(hash: string, lead = 10, tail = 8): string {
  if (hash.length <= lead + tail + 1) return hash;
  return `${hash.slice(0, lead)}…${hash.slice(-tail)}`;
}

// unix 초 문자열 → "2026-12-20 14:03:22 UTC"
export function formatUnix(seconds: string | number | null): string {
  if (seconds === null) return "—";
  const n = typeof seconds === "string" ? Number(seconds) : seconds;
  if (!Number.isFinite(n)) return "—";
  return `${new Date(n * 1000).toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

// ISO 시각 → 같은 형식
export function formatIso(iso: string): string {
  return `${iso.replace("T", " ").slice(0, 19)} UTC`;
}

// 남은 시간(초) → "1h 02m 03s" / "42s" / "만료"
export function formatCountdown(remainingSec: number): string {
  if (remainingSec <= 0) return "expired";
  const h = Math.floor(remainingSec / 3600);
  const m = Math.floor((remainingSec % 3600) / 60);
  const s = remainingSec % 60;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${h}h ${pad(m)}m ${pad(s)}s` : `${m}m ${pad(s)}s`;
}

// 현재 unix 초 (부동소수 제거)
export function nowUnix(): number {
  return Math.floor(Date.now() / 1000);
}

// 상태 → 배지 클래스 (styles.css 참조)
export function statusClass(status: string): string {
  switch (status) {
    case "pending":
      return "badge badge-pending";
    case "acknowledged":
      return "badge badge-acknowledged";
    case "vetoed":
      return "badge badge-vetoed";
    case "executed":
      return "badge badge-executed";
    default:
      return "badge";
  }
}
