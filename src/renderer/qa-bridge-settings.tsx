import { useEffect, useState } from "react";

export function QaBridgeSettings({ expiresAt, update }: {
  expiresAt: number | null;
  update: (enabled: boolean) => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(
      2_147_483_647, Math.max(0, expiresAt - Date.now()),
    ));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  const expired = expiresAt !== null && expiresAt <= Math.max(now, Date.now());
  async function change(enabled: boolean) {
    setPending(true);
    setError("");
    try {
      await update(enabled);
    } catch (error) {
      setError(String(error instanceof Error ? error.message : error));
    } finally {
      setPending(false);
    }
  }

  return <section aria-label="QA Bridge">
    <h2>QA Bridge</h2>
    <p role="status">{expiresAt === null ? "Đang tắt" : expired ? "Đã hết hạn" :
      `Đang bật · Hết hạn lúc ${new Date(expiresAt).toLocaleTimeString()}`}</p>
    <p>Dùng cho fixture loopback trong phiên Creator hiện tại.</p>
    {(expiresAt === null || expired) &&
      <button disabled={pending} onClick={() => void change(true)}>Bật QA Bridge</button>}
    {expiresAt !== null &&
      <button disabled={pending} onClick={() => void change(false)}>Tắt QA Bridge</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
