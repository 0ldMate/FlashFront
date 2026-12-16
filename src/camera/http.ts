// HTTP client for the camera once it's on Wi-Fi. Transport-agnostic: pass in fetch.

import { checkServerHeader, type ModelNumber } from './protocol';

export type CameraInfo = {
  modelId: number;
  variantId: number;
  serialNumber: string;
  hardwareRevision: string | number;
  firmwareVersion: string;
};

export type FileEntry = { name: string; type: 'file' | 'd' };

/**
 * Directory listing. The camera sends `{"c": {"<name>": {"t": "d" | ...}, ...}}` (from the official
 * app's listFiles: Object.entries(json.c), `t === 'd'` is a folder, anything else a file).
 * A plain array of {name, type} is accepted too.
 */
export function parseListing(json: unknown): FileEntry[] {
  if (Array.isArray(json)) return json.filter((e) => e && typeof e.name === 'string').map((e) => ({ name: e.name, type: e.type === 'd' || e.type === 'directory' ? 'd' : 'file' }));
  const c = json && typeof json === 'object' ? (json as { c?: unknown }).c : undefined;
  if (!c || typeof c !== 'object') throw new CameraHttpError(`Unexpected folder listing: ${JSON.stringify(json).slice(0, 200)}`);
  return Object.entries(c as Record<string, unknown>).map(([name, v]) => ({
    name, type: v && typeof v === 'object' && (v as { t?: unknown }).t === 'd' ? 'd' : 'file',
  }));
}

export class CameraHttpError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export type CameraHttpOptions = {
  ip: string;
  model: ModelNumber;
  fetch?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  checkHeaders?: boolean;
};

export class CameraHttp {
  readonly base: string;
  private readonly f: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;

  constructor(private readonly opts: CameraHttpOptions) {
    this.base = `http://${opts.ip}`;
    this.f = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.retries = opts.retries ?? 2;
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1000));
      try {
        const ctl = new AbortController(); // AbortSignal.timeout isn't in every React Native runtime
        const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
        let res: Response;
        try {
          res = await this.f(this.base + path, { ...init, signal: ctl.signal });
        } finally {
          clearTimeout(timer);
        }
        if (this.opts.checkHeaders) {
          const chk = checkServerHeader(res.headers.get('server'), this.opts.model);
          if (!chk.ok) throw new CameraHttpError(chk.error);
        }
        if (!res.ok) throw new CameraHttpError(`${init.method ?? 'GET'} ${path} failed: ${res.status}`, res.status);
        return res;
      } catch (e) {
        lastErr = e;
        if (e instanceof CameraHttpError && e.status !== undefined && e.status < 500) break; // don't retry 4xx
      }
    }
    throw lastErr;
  }

  async info(): Promise<CameraInfo> {
    return (await this.request('/camera')).json();
  }

  async listFiles(dir = ''): Promise<FileEntry[]> {
    return parseListing(await (await this.request(`/files/${dir}`)).json());
  }

  async downloadFile(path: string): Promise<Uint8Array> {
    // Large DNGs: no short timeout here; the app layer should add stall detection.
    const res = await this.f(`${this.base}/files/${path}`);
    if (!res.ok) throw new CameraHttpError(`download ${path} failed: ${res.status}`, res.status);
    return new Uint8Array(await res.arrayBuffer());
  }

  async deleteFile(path: string): Promise<void> {
    await this.request(`/files/${path}`, { method: 'DELETE' });
  }

  /** The loaded roll and counters (V2 media API), or null when the camera has none (404), as the official app treats it. */
  async getParams(): Promise<Record<string, unknown> | null> {
    try {
      const j = await (await this.request('/params')).json();
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
    } catch (e) {
      if (e instanceof CameraHttpError && e.status === 404) return null;
      throw e;
    }
  }

  /** Load a roll: PUT /params with {film_type_id | custom_film_type_id, film_type_name, length}. */
  async putParams(params: Record<string, unknown>): Promise<void> {
    await this.request('/params', { method: 'PUT', body: JSON.stringify(params), headers: { 'Content-Type': 'application/json' } });
  }

  async terminate(): Promise<void> {
    await this.request('/terminate', { method: 'POST' });
  }
}
