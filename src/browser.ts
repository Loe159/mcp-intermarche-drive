import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, chmodSync, lstatSync, realpathSync, readdirSync, writeFileSync } from "node:fs";
import { platform } from "node:os";
import { resolve, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { BrowserPort, FetchResponse, SessionGuard } from "./types.js";

interface ChromeOptions {
  chromePath?: string;
  profileDir: string;
  timeoutMs: number;
}
type Json = Record<string, any>;
type Pending = { resolve: (value: Json) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
export const ORIGIN = "https://www.intermarche.com";
const BASE_URL = ORIGIN + "/drive-catalogue";
const MAX_FRAME = 16 * 1024 * 1024;
const DEFAULT_BIN: Record<string, string> = {
  darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  linux: "chromium",
  win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
};

export function allowedApiUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.origin !== ORIGIN || url.username || url.password || url.hash) return false;
    return /^\/api\/service\/produits\/v4\/pdvs\/\d{3,12}\/products\/byKeywordAndCategory$/.test(url.pathname)
      || /^\/api\/service\/panier\/v1\/stores\/\d{3,12}\/carts$/.test(url.pathname);
  } catch { return false; }
}

export function prepareProfile(path: string): string {
  const dir = resolve(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(dir) !== dir
      || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error("Profil Chromium non sûr.");
  }
  const marker = join(dir, ".intermarche-dedicated");
  const entries = readdirSync(dir);
  if (!entries.includes(".intermarche-dedicated")) {
    if (entries.length) throw new Error("Choisis un nouveau profil Chromium vide et dédié.");
    if (platform() !== "win32") chmodSync(dir, 0o700);
    writeFileSync(marker, "Dedicated Intermarche profile\n", { flag: "wx", mode: 0o600 });
  } else if (!lstatSync(marker).isFile() || lstatSync(marker).isSymbolicLink()) {
    throw new Error("Profil Chromium non sûr.");
  }
  if (platform() !== "win32") chmodSync(dir, 0o700);
  return dir;
}

function browserEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(HOME|USER|LOGNAME|PATH|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|LANG|LANGUAGE|LC_[A-Z_]+|XDG_[A-Z_]+|TMPDIR|TMP|TEMP|SYSTEMROOT|WINDIR|USERPROFILE|LOCALAPPDATA|APPDATA|COMSPEC|PATHEXT)$/i.test(key)) {
      env[key] = value;
    }
  }
  return env;
}

export class ChromeSession implements BrowserPort {
  private child?: ChildProcess;
  private input?: Writable;
  private session?: string;
  private messageId = 0;
  private pending = new Map<number, Pending>();
  private connectPromise?: Promise<void>;
  private buffer = Buffer.alloc(0);
  private started = false;

  constructor(private readonly options: ChromeOptions) {}

  async status(): Promise<{ connected: boolean; url?: string; title?: string }> {
    try {
      await this.ensureConnected();
      return await this.rawEvaluate("({connected:true,url:location.href,title:document.title})");
    } catch { return { connected: false }; }
  }

  async evaluate<T>(expression: string): Promise<T> {
    await this.ensureConnected();
    // Check in the same execution context as the operation, not in a separate CDP round trip.
    return this.rawEvaluate<T>("(()=>{if(location.origin!==" + JSON.stringify(ORIGIN)
      + ")throw new Error('Origin refused');return (" + expression + ")})()");
  }

  async fetch(
    baseUrl: string,
    url: string,
    options: { method?: string; headers?: Record<string, string>; body?: string; sessionGuard?: SessionGuard } = {},
  ): Promise<FetchResponse> {
    if (baseUrl !== ORIGIN || !allowedApiUrl(url) || options.method !== "POST") {
      throw new Error("Destination API refusée.");
    }
    const args = {
      url,
      guard: options.sessionGuard,
      timeoutMs: Math.max(1000, this.options.timeoutMs - 2000),
      init: { method: "POST", headers: options.headers ?? {}, body: options.body,
        credentials: "same-origin", redirect: "error" },
    };
    const expression = "(async()=>{const a=" + JSON.stringify(args)
      + ";const pick=n=>document.cookie.split('; ').find(v=>v.startsWith(n+'='))?.slice(n.length+1)||'';"
      + "if(!a.guard||pick('itm_usid')!==a.guard.rawSession||pick('itm_device_id')!==a.guard.rawDevice)return {error:true};"
      + "if(a.guard.storage&&(['local','session'].some(kind=>Object.entries(a.guard.storage[kind]).some(([key,value])=>((kind==='local'?localStorage:sessionStorage).getItem(key)??'')!==value))))return {error:true};"
      + "const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),a.timeoutMs);"
      + "try{a.init.signal=controller.signal;const r=await fetch(a.url,a.init);"
      + "const reader=r.body?.getReader();const decoder=new TextDecoder();let size=0,body='';"
      + "if(reader){while(true){const v=await reader.read();if(v.done)break;size+=v.value.byteLength;"
      + "if(size>4194304){await reader.cancel();throw new Error('Response too large')}"
      + "body+=decoder.decode(v.value,{stream:true})}body+=decoder.decode()}"
      + "return {status:r.status,ok:r.ok,body};}catch{return {error:true}}finally{clearTimeout(timer)}})()";
    const value = await this.evaluate<{ status?: number; ok?: boolean; body?: string; error?: boolean }>(expression);
    if (value.error || !Number.isInteger(value.status) || typeof value.body !== "string") {
      throw new Error("Requête navigateur échouée.");
    }
    return { status: value.status!, ok: Boolean(value.ok), statusText: "",
      text: () => value.body!, json: () => JSON.parse(value.body!) };
  }

  async close(): Promise<void> {
    this.terminate();
  }

  terminate(): void {
    this.rejectPending();
    this.session = undefined;
    this.input?.destroy();
    this.input = undefined;
    this.child?.kill();
    this.child = undefined;
  }

  private async ensureConnected(): Promise<void> {
    if (this.session && this.child && !this.child.killed) return;
    if (this.connectPromise) return this.connectPromise;
    if (this.started) throw new Error("Session fermée; redémarre le MCP.");
    this.started = true;
    this.connectPromise = this.connect().catch((error) => {
      this.terminate();
      throw error;
    }).finally(() => { this.connectPromise = undefined; });
    return this.connectPromise;
  }

  private async connect(): Promise<void> {
    const profile = prepareProfile(this.options.profileDir);
    const binary = this.options.chromePath || DEFAULT_BIN[platform()] || "chromium";
    // Chromium reads CDP on fd 3 and writes on fd 4. No listening socket.
    const child = spawn(binary, ["--remote-debugging-pipe", "--user-data-dir=" + profile,
      "--no-first-run", "--no-default-browser-check", "about:blank"],
      { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: browserEnv(), detached: false });
    this.child = child;
    this.input = child.stdio[3] as Writable;
    const output = child.stdio[4] as Readable;
    this.input.on("error", () => this.terminate());
    output.on("error", () => this.terminate());
    output.on("data", (chunk: Buffer) => this.onData(chunk));
    child.once("error", () => this.terminate());
    child.once("exit", () => this.terminate());

    let pages: Json[] = [];
    for (let attempt = 0; attempt < 20 && pages.length === 0; attempt++) {
      const targets = await this.cdp("Target.getTargets");
      pages = (targets.targetInfos as Json[]).filter((target) => target.type === "page");
      if (!pages.length) await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (pages.length !== 1) throw new Error("Le profil doit contenir exactement un onglet.");
    const page = pages[0];
    if (page.url !== "about:blank" && new URL(page.url).origin !== ORIGIN) {
      throw new Error("Onglet non autorisé.");
    }
    const attached = await this.cdp("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    if (typeof attached.sessionId !== "string") throw new Error("Connexion CDP échouée.");
    this.session = attached.sessionId;
    if (page.url === "about:blank") {
      const result = await this.cdp("Page.navigate", { url: BASE_URL }, this.session);
      if (result.errorText) throw new Error("Navigation Intermarché échouée.");
    }
  }

  private async rawEvaluate<T>(expression: string): Promise<T> {
    const response = await this.cdp("Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true }, this.session);
    if (response.exceptionDetails || !response.result || !("value" in response.result)) {
      throw new Error("Évaluation CDP échouée.");
    }
    return response.result.value as T;
  }

  private cdp(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    if (!this.input) return Promise.reject(new Error("CDP non connecté."));
    const id = ++this.messageId;
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Commande CDP expirée."));
      }, this.options.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.input!.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let end: number;
    while ((end = this.buffer.indexOf(0)) !== -1) {
      if (end > MAX_FRAME) { this.terminate(); return; }
      const frame = this.buffer.subarray(0, end);
      this.buffer = this.buffer.subarray(end + 1);
      let message: Json;
      try { message = JSON.parse(frame.toString("utf8")); } catch { this.terminate(); return; }
      if (message.method === "Target.detachedFromTarget" && message.params?.sessionId === this.session) {
        this.terminate(); return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error("Commande CDP refusée."));
      else pending.resolve(message.result ?? {});
    }
    if (this.buffer.length > MAX_FRAME) this.terminate();
  }

  private rejectPending(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Connexion CDP fermée."));
    }
    this.pending.clear();
  }
}
