import { afterEach, describe, expect, it, vi } from "vitest";
import { BinanceProvider, mapBinanceKline, parseOfflineCsv } from "../demo/src/data/market-data";

describe("market data mapping", () => {
  it("converts Binance millisecond open times to UTC epoch seconds", () => {
    expect(mapBinanceKline([1700000000000, "10", "12", "9", "11", "1"])).toEqual({
      time: 1700000000, open: 10, high: 12, low: 9, close: 11,
    });
  });
  it("maps Binance WebSocket kline objects (including final candle updates)", () => {
    expect(mapBinanceKline({ t: 1700000000000, o: "10", h: "12", l: "9", c: "11", x: true })).toEqual({
      time: 1700000000, open: 10, high: 12, low: 9, close: 11,
    });
  });
  it("rejects malformed candle payloads", () => {
    expect(() => mapBinanceKline(["bad"])).toThrow("Invalid Binance kline");
  });
  it("parses the bundled CSV fallback into candles", () => {
    expect(parseOfflineCsv("time,open,high,low,close\n1700000000,1,2,0.5,1.5")).toEqual([
      { time: 1700000000, open: 1, high: 2, low: 0.5, close: 1.5 },
    ]);
  });
});

describe("Binance reconnect", () => {
  afterEach(() => vi.useRealTimers());
  it("reconnects with backoff after the socket closes", () => {
    vi.useFakeTimers();
    const OriginalWebSocket = globalThis.WebSocket;
    class FakeSocket {
      static OPEN = 1;
      static instances: FakeSocket[] = [];
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public url: string) { FakeSocket.instances.push(this); }
      close() { this.readyState = 3; this.onclose?.(); }
    }
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    const states: string[] = [];
    const stop = new BinanceProvider().subscribe("BTCUSDT", "1m", () => {}, (state) => states.push(state));
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.instances[0].close();
    expect(states).toContain("offline");
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    stop();
    globalThis.WebSocket = OriginalWebSocket;
  });
});
