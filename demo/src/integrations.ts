import type { IChartApi, ISeriesApi, Time } from "lightweight-charts";
import type { DrawingManager } from "../../src";
import { BinanceProvider, parseOfflineCsv, type Candle, type FeedState, type Interval } from "./data/market-data";
import { SupabaseDrawingStore } from "./persistence/supabase-drawings";

const intervals: Interval[] = ["1m", "5m", "15m", "1h", "4h", "1d"];
const symbols = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "LINKUSDT"];

function control<T extends HTMLElement>(tag: string, text?: string): T {
  const node = document.createElement(tag) as T;
  if (text) node.textContent = text;
  return node;
}
function option(select: HTMLSelectElement, value: string, label = value): void {
  const item = control<HTMLOptionElement>("option", label);
  item.value = value;
  select.append(item);
}

export function setupDemoIntegrations(dm: DrawingManager, chart: IChartApi, series: ISeriesApi<"Candlestick">): void {
  const top = document.getElementById("top");
  if (!top) return;
  const market = control<HTMLDivElement>("div");
  market.className = "market-controls";
  const symbol = control<HTMLSelectElement>("select");
  symbol.setAttribute("aria-label", "Market symbol");
  symbols.forEach((s) => option(symbol, s));
  const interval = control<HTMLSelectElement>("select");
  interval.setAttribute("aria-label", "Chart interval");
  intervals.forEach((i) => option(interval, i));
  interval.value = "1m";
  const feedStatus = control<HTMLSpanElement>("span", "Connecting…");
  feedStatus.className = "feed-status";
  market.append(symbol, interval, feedStatus);
  top.insertBefore(market, top.querySelector(".spacer"));

  const authToggle = control<HTMLButtonElement>("button", "Account");
  authToggle.className = "auth-toggle";
  authToggle.type = "button";
  authToggle.setAttribute("aria-expanded", "false");
  authToggle.setAttribute("aria-label", "Show sign-in and drawing sync controls");
  const syncStatus = control<HTMLSpanElement>("span", "Supabase setup required");
  syncStatus.className = "sync-status";
  syncStatus.setAttribute("aria-live", "polite");
  const auth = control<HTMLDivElement>("div");
  auth.className = "auth-controls";
  const email = control<HTMLInputElement>("input");
  email.type = "email"; email.placeholder = "Email"; email.autocomplete = "email";
  const password = control<HTMLInputElement>("input");
  password.type = "password"; password.placeholder = "Password"; password.autocomplete = "current-password";
  const signIn = control<HTMLButtonElement>("button", "Sign in");
  const signUp = control<HTMLButtonElement>("button", "Sign up");
  const signOut = control<HTMLButtonElement>("button", "Sign out");
  const clearSaved = control<HTMLButtonElement>("button", "Clear saved");
  auth.append(email, password, signIn, signUp, signOut, clearSaved);
  top.insertBefore(authToggle, top.querySelector(".spacer"));
  top.insertBefore(syncStatus, top.querySelector(".spacer"));
  top.insertBefore(auth, top.querySelector(".spacer"));
  authToggle.addEventListener("click", () => {
    const open = auth.classList.toggle("is-open");
    authToggle.setAttribute("aria-expanded", String(open));
    authToggle.textContent = open ? "Close" : "Account";
  });

  const store = new SupabaseDrawingStore(dm, (s) => { syncStatus.textContent = s; });
  store.attach();
  if (store.email) void store.load(symbol.value);
  if (!store.configured) syncStatus.title = "Configure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY";
  const authAction = async (isSignUp: boolean) => {
    try {
      await store.signIn(email.value.trim(), password.value, isSignUp);
      syncStatus.textContent = store.email ? `Signed in: ${store.email}` : "Signed in";
    } catch (error) { syncStatus.textContent = (error as Error).message; }
  };
  signIn.onclick = () => void authAction(false);
  signUp.onclick = () => void authAction(true);
  signOut.onclick = () => store.signOut();
  clearSaved.onclick = () => void store.clearAll();

  const provider = new BinanceProvider();
  let stop: (() => void) | undefined;
  let historyController: AbortController | undefined;
  let generation = 0;
  const setFeedState = (state: FeedState) => {
    feedStatus.textContent = state === "live" ? "Live" : state === "connecting" ? "Connecting…" : state === "stale" ? "Feed stale" : "Offline";
    feedStatus.dataset.state = state;
  };
  const loadMarket = async () => {
    const current = ++generation;
    stop?.(); stop = undefined;
    historyController?.abort();
    historyController = new AbortController();
    const pair = symbol.value;
    const tf = interval.value as Interval;
    const symbolHeading = document.querySelector(".symbol b");
    const intervalHeading = document.querySelector(".symbol .tf");
    if (symbolHeading) symbolHeading.textContent = pair;
    if (intervalHeading) intervalHeading.textContent = tf;
    feedStatus.textContent = "Loading history…";
    try {
      const history = await provider.history(pair, tf, 500, historyController.signal);
      if (current !== generation) return;
      series.setData(history as { time: Time; open: number; high: number; low: number; close: number }[]);
      chart.timeScale().fitContent();
      stop = provider.subscribe(pair, tf, (candle: Candle) => {
        if (current !== generation) return;
        series.update(candle as { time: Time; open: number; high: number; low: number; close: number });
      }, setFeedState);
    } catch (error) {
      if (current !== generation || historyController.signal.aborted) return;
      setFeedState("offline");
      feedStatus.title = `Live history unavailable: ${(error as Error).message}`;
      try {
        const csv = await (await fetch(`${import.meta.env.BASE_URL}SPY.csv`)).text();
        const fallback = parseOfflineCsv(csv).slice(-600);
        if (current === generation && fallback.length) {
          series.setData(fallback as { time: Time; open: number; high: number; low: number; close: number }[]);
          chart.timeScale().fitContent();
          feedStatus.textContent = "Offline SPY fallback";
          feedStatus.dataset.state = "offline";
        }
      } catch { feedStatus.textContent = "Live feed unavailable · offline fallback failed"; }
    }
  };
  symbol.addEventListener("change", () => { store.setSymbol(symbol.value); void loadMarket(); });
  interval.addEventListener("change", () => void loadMarket());
  void loadMarket();
  window.addEventListener("beforeunload", () => { stop?.(); historyController?.abort(); store.dispose(); });
}
