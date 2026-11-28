import { parseDrawings, type DrawingManager } from "../../../src";

const supabaseUrl = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env.VITE_SUPABASE_URL?.replace(/\/$/, "");
const anonKey = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env.VITE_SUPABASE_ANON_KEY;
type Session = {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  expires_in?: number;
  user: { id: string; email?: string };
};
type StoredRow = { payload: unknown };
const SESSION_KEY = "lwcd-supabase-session";

export class SupabaseDrawingStore {
  private session: Session | null = null;
  private refreshPromise: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: Array<() => void> = [];
  private symbol = "BTCUSDT";
  private busy = false;
  private dirty = false;
  private loadGeneration = 0;
  private readonly onlineHandler = () => { if (this.session) void this.save(); };
  private readonly offlineHandler = () => this.status("Offline — edits are queued locally");

  constructor(private readonly manager: DrawingManager, private readonly status: (text: string) => void) {
    if (supabaseUrl && anonKey) {
      try { this.session = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as Session | null; }
      catch { this.session = null; }
      // Remove the earlier demo version's persistent token cache, if present.
      localStorage.removeItem(SESSION_KEY);
    }
  }
  get configured(): boolean { return Boolean(supabaseUrl && anonKey); }
  get email(): string { return this.session?.user.email ?? ""; }

  private persistSession(): void {
    if (this.session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
    else sessionStorage.removeItem(SESSION_KEY);
  }
  private pendingKey(symbol = this.symbol, userId = this.session?.user.id ?? "guest"): string {
    return `lwcd-pending-drawings:${userId}:${symbol}`;
  }
  private async refreshSession(): Promise<void> {
    if (!this.session?.refresh_token || !supabaseUrl || !anonKey) throw new Error("Session expired. Please sign in again.");
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = (async () => {
      const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: this.session?.refresh_token }),
      });
      const data = await response.json() as Session & { msg?: string; message?: string };
      if (!response.ok || !data.access_token) {
        this.session = null;
        this.persistSession();
        throw new Error(data.msg ?? data.message ?? "Session expired. Please sign in again.");
      }
      data.expires_at = Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600);
      this.session = data;
      this.persistSession();
    })().finally(() => { this.refreshPromise = null; });
    return this.refreshPromise;
  }
  private async request(path: string, init: RequestInit = {}, auth = true): Promise<Response> {
    if (!supabaseUrl || !anonKey) throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY");
    if (auth && this.session?.expires_at && this.session.expires_at <= Math.floor(Date.now() / 1000) + 60) {
      await this.refreshSession();
    }
    const send = () => {
      const headers = new Headers(init.headers);
      headers.set("apikey", anonKey);
      headers.set("Content-Type", "application/json");
      headers.set("Authorization", auth && this.session?.access_token ? `Bearer ${this.session.access_token}` : `Bearer ${anonKey}`);
      return fetch(`${supabaseUrl}${path}`, { ...init, headers });
    };
    let response = await send();
    if (auth && response.status === 401 && this.session?.refresh_token) {
      await this.refreshSession();
      response = await send();
    }
    return response;
  }
  async signIn(email: string, password: string, signUp = false): Promise<void> {
    const response = await this.request(`/auth/v1/${signUp ? "signup" : "token?grant_type=password"}`, {
      method: "POST", body: JSON.stringify({ email, password }),
    }, false);
    const data = await response.json() as Session & { msg?: string; message?: string };
    if (!response.ok || !data.access_token) throw new Error(data.msg ?? data.message ?? "Supabase authentication failed");
    data.expires_at = Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600);
    this.session = data;
    this.persistSession();
    await this.load(this.symbol);
  }
  signOut(): void {
    const token = this.session?.access_token;
    this.session = null;
    this.persistSession();
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.dirty = false;
    this.status("Signed out");
    if (token && supabaseUrl && anonKey) {
      void fetch(`${supabaseUrl}/auth/v1/logout`, {
        method: "POST",
        headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    }
  }
  setSymbol(symbol: string): void {
    this.symbol = symbol;
    this.busy = true;
    this.manager.clear();
    this.busy = false;
    void this.load(symbol);
  }
  attach(): void {
    const schedule = () => {
      if (!this.session) return;
      if (this.busy) { this.dirty = true; return; }
      if (this.timer !== undefined) clearTimeout(this.timer);
      this.status("Saving…");
      this.timer = window.setTimeout(() => void this.save(), 500);
    };
    this.unsubscribe.push(
      this.manager.on("add", schedule),
      this.manager.on("update", schedule),
      this.manager.on("remove", schedule),
      this.manager.on("change", schedule),
    );
    window.addEventListener("online", this.onlineHandler);
    window.addEventListener("offline", this.offlineHandler);
  }
  async load(symbol = this.symbol): Promise<void> {
    const generation = ++this.loadGeneration;
    if (!this.session) { this.status(this.configured ? "Sign in to sync drawings" : "Supabase not configured"); return; }
    this.symbol = symbol;
    this.busy = true;
    this.manager.clear();
    let shouldSave = false;
    try {
      const pending = localStorage.getItem(this.pendingKey());
      if (pending) {
        const parsed = parseDrawings(JSON.parse(pending) as unknown);
        this.manager.importJSON(JSON.stringify(parsed));
        shouldSave = true;
        this.status("Restored pending local edits");
      } else {
        const response = await this.request(`/rest/v1/drawings?symbol=eq.${encodeURIComponent(symbol)}&select=payload&limit=1`);
        if (!response.ok) throw new Error(`Load failed (HTTP ${response.status})`);
        const rows = await response.json() as StoredRow[];
        if (generation !== this.loadGeneration || symbol !== this.symbol) return;
        if (rows[0]?.payload != null) {
          const parsed = parseDrawings(rows[0].payload);
          this.manager.importJSON(JSON.stringify(parsed));
        }
        this.status("Saved");
      }
    } catch (error) { this.status(`Load error: ${(error as Error).message}`); }
    finally {
      if (generation === this.loadGeneration) this.busy = false;
      if (generation === this.loadGeneration && shouldSave && navigator.onLine) void this.save();
    }
  }
  private async save(): Promise<void> {
    if (!this.session) return;
    if (this.busy) { this.dirty = true; return; }
    this.busy = true;
    this.dirty = false;
    const serialized = this.manager.exportJSON();
    const symbol = this.symbol;
    const userId = this.session.user.id;
    const pendingKey = this.pendingKey(symbol, userId);
    try {
      localStorage.setItem(pendingKey, serialized);
      if (!navigator.onLine) { this.status("Offline — changes queued locally"); return; }
      const payload = JSON.parse(serialized) as unknown;
      const response = await this.request("/rest/v1/drawings?on_conflict=user_id,symbol", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: userId, symbol, payload }),
      });
      if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`);
      if (this.symbol === symbol && this.manager.exportJSON() === serialized && !this.dirty) {
        localStorage.removeItem(pendingKey);
        this.status("Saved");
      } else {
        this.dirty = true;
        this.status("Saving latest edits…");
      }
    } catch (error) { this.status(`Save error: ${(error as Error).message} · retry when online or after next edit`); }
    finally {
      this.busy = false;
      if (this.dirty && this.session) {
        this.dirty = false;
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = window.setTimeout(() => void this.save(), 500);
      }
    }
  }
  async clearAll(): Promise<void> {
    if (!this.session || !confirm(`Delete saved drawings for ${this.symbol}?`)) return;
    const symbol = this.symbol;
    const userId = this.session.user.id;
    this.busy = true;
    try {
      const response = await this.request(`/rest/v1/drawings?symbol=eq.${encodeURIComponent(symbol)}&user_id=eq.${userId}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`Delete failed (HTTP ${response.status})`);
      localStorage.removeItem(this.pendingKey(symbol, userId));
      if (this.symbol === symbol) this.manager.clear();
      this.status("Saved drawings cleared");
    } catch (error) { this.status(`Delete error: ${(error as Error).message}`); }
    finally { this.busy = false; }
  }
  dispose(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.unsubscribe.forEach((fn) => fn());
    window.removeEventListener("online", this.onlineHandler);
    window.removeEventListener("offline", this.offlineHandler);
  }
}
