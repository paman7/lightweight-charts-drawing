export type Candle = { time: number; open: number; high: number; low: number; close: number };
export type Interval = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
export type FeedState = "connecting" | "live" | "stale" | "offline";

export interface MarketDataProvider {
  history(symbol: string, interval: Interval, limit?: number, signal?: AbortSignal): Promise<Candle[]>;
  subscribe(symbol: string, interval: Interval, onCandle: (candle: Candle) => void, onState: (state: FeedState) => void): () => void;
}

export function mapBinanceKline(row: unknown): Candle {
  let openTime: unknown;
  let open: unknown;
  let high: unknown;
  let low: unknown;
  let close: unknown;
  if (Array.isArray(row)) {
    if (row.length < 6) throw new Error("Invalid Binance kline");
    [openTime, open, high, low, close] = row;
  } else if (row !== null && typeof row === "object") {
    // REST klines are arrays; WebSocket kline events use an object with t/o/h/l/c.
    const kline = row as Record<string, unknown>;
    ({ t: openTime, o: open, h: high, l: low, c: close } = kline);
  } else {
    throw new Error("Invalid Binance kline");
  }
  const candle: Candle = {
    time: Math.floor(Number(openTime) / 1000),
    open: Number(open), high: Number(high), low: Number(low), close: Number(close),
  };
  if (!Object.values(candle).every(Number.isFinite) || candle.time <= 0) throw new Error("Invalid candle values");
  return candle;
}

export class BinanceProvider implements MarketDataProvider {
  async history(symbol: string, interval: Interval, limit = 500, signal?: AbortSignal): Promise<Candle[]> {
    const url = new URL("https://api.binance.com/api/v3/klines");
    url.search = new URLSearchParams({ symbol: symbol.toUpperCase(), interval, limit: String(Math.min(1000, Math.max(1, limit))) }).toString();
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Binance history: HTTP ${response.status}`);
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error("Unexpected Binance history response");
    return rows.map(mapBinanceKline);
  }

  subscribe(symbol: string, interval: Interval, onCandle: (candle: Candle) => void, onState: (state: FeedState) => void): () => void {
    let socket: WebSocket | undefined;
    let stopped = false;
    let retry = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastMessage = Date.now();
    const connect = () => {
      if (stopped) return;
      onState("connecting");
      socket = new WebSocket(`wss://stream.binance.com:9443/ws/${symbol.toLowerCase()}@kline_${interval}`);
      socket.onopen = () => { retry = 0; lastMessage = Date.now(); onState("live"); };
      socket.onmessage = (event) => {
        lastMessage = Date.now();
        try {
          const msg = JSON.parse(String(event.data)) as { k?: unknown };
          if (msg.k) onCandle(mapBinanceKline(msg.k));
          onState("live");
        } catch { onState("stale"); }
      };
      socket.onerror = () => onState("stale");
      socket.onclose = () => {
        if (stopped) return;
        onState("offline");
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(retry++, 5));
        timer = globalThis.setTimeout(connect, delay);
      };
    };
    connect();
    const staleCheck: ReturnType<typeof setInterval> = globalThis.setInterval(() => {
      if (!stopped && socket?.readyState === WebSocket.OPEN && Date.now() - lastMessage > 30_000) onState("stale");
    }, 5000);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      clearInterval(staleCheck);
      socket?.close();
    };
  }
}

export function parseOfflineCsv(csv: string): Candle[] {
  return csv.trim().split(/\r?\n/).slice(1).map((line) => {
    const [time, open, high, low, close] = line.split(",").map(Number);
    return { time, open, high, low, close };
  }).filter((c) => Object.values(c).every(Number.isFinite));
}
