import { describe, expect, it } from "vitest";
import { mapBinanceKline, parseOfflineCsv } from "../demo/src/data/market-data";

describe("market data mapping", () => {
  it("converts Binance millisecond open times to UTC epoch seconds", () => {
    expect(mapBinanceKline([1700000000000, "10", "12", "9", "11", "1"])).toEqual({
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
