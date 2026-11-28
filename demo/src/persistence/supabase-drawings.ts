import { parseDrawings, type DrawingManager } from "../../../src";

const supabaseUrl = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env.VITE_SUPABASE_URL?.replace(/\/$/, "");
const anonKey = (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env.VITE_SUPABASE_ANON_KEY;
type Session = { access_token: string; refresh_token?: string; user: { id: string; email?: string } };
type StoredRow = { payload: unknown };

export class SupabaseDrawingStore {
  private session: Session | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: Array<() => void> = [];
  private symbol = "BTCUSDT";
  private busy = false;
  private readonly onlineHandler = () => { if (this.session) void this.save(); };
  private readonly offlineHandler = () => this.status("Offline — edits are queued locally");

  constructor(private readonly manager: DrawingManager, private readonly status: (text: string) => void) {
    if (supabaseUrl && anonKey) {
      try { this.session = JSON.parse(localStorage.getItem("lwcd-supabase-session") ?? "null") as Session | null; }
      catch { this.session = null; }
    }
  }
  get configured(): boolean { return Boolean(supabaseUrl && anonKey); }
  get email(): string { return this.session?.user.email ?? ""; }

  private pendingKey(): string {
    return `lwcd-pending-drawings:${this.session?.user.id ?? "guest"}:${this.symbol}`;
  }
  private async request(path: string, init: RequestInit = {}, auth = true): Promise<Response> {
    if (!supabaseUrl || !anonKey) throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY");
    const headers = new Headers(init.headers);
    headers.set("apikey", anonKey);
    headers.set("Content-Type", "application/json");
    headers.set("Authorization", auth && this.session?.access_token ? `Bearer ${this.session.access_token}` : `Bearer ${anonKey}`);
    return fetch(`${supabaseUrl}${path}`, { ...init, headers });
  }
  async signIn(email: string, password: string, signUp = false): Promise<void> {
    const response = await this.request(`/auth/v1/${signUp ? "signup" : "token?grant_type=password"}`, {
      method: "POST", body: JSON.stringify({ email, password }),
    }, false);
    const data = await response.json() as Session & { msg?: string; message?: string };
    if (!response.ok || !data.access_token) throw new Error(data.msg ?? data.message ?? "Supabase authentication failed");
    this.session = data;
    localStorage.setItem("lwcd-supabase-session", JSON.stringify(data));
    await this.load(this.symbol);
  }
  signOut(): void {
    this.session = null;
    localStorage.removeItem("lwcd-supabase-session");
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.status("Signed out");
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
      if (!this.session || this.busy) return;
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
        if (rows[0]?.payload != null) {
          const parsed = parseDrawings(rows[0].payload);
          this.manager.importJSON(JSON.stringify(parsed));
        }
        this.status("Saved");
      }
    } catch (error) { this.status(`Load error: ${(error as Error).message}`); }
    finally {
      this.busy = false;
      if (shouldSave && navigator.onLine) void this.save();
    }
  }
  private async save(): Promise<void> {
    if (!this.session) return;
    this.busy = true;
    try {
      const serialized = this.manager.exportJSON();
      localStorage.setItem(this.pendingKey(), serialized);
      if (!navigator.onLine) { this.status("Offline — changes queued locally"); return; }
      const payload = JSON.parse(serialized) as unknown;
      const response = await this.request("/rest/v1/drawings?on_conflict=user_id,symbol", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: this.session.user.id, symbol: this.symbol, payload }),
      });
      if (!response.ok) throw new Error(`Save failed (HTTP ${response.status})`);
      localStorage.removeItem(this.pendingKey());
      this.status("Saved");
    } catch (error) { this.status(`Save error: ${(error as Error).message} · retry when online or after next edit`); }
    finally { this.busy = false; }
  }
  async clearAll(): Promise<void> {
    if (!this.session || !confirm(`Delete saved drawings for ${this.symbol}?`)) return;
    this.busy = true;
    try {
      const response = await this.request(`/rest/v1/drawings?symbol=eq.${encodeURIComponent(this.symbol)}&user_id=eq.${this.session.user.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`Delete failed (HTTP ${response.status})`);
      localStorage.removeItem(this.pendingKey());
      this.manager.clear();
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
