// Ponto único de entrada HTTP para toda a API REST do Trello.
//
// Centraliza três preocupações que ninguém mais precisa conhecer:
//   1. Autenticação e encoding de query.
//   2. Rate-limit: retry com backoff exponencial + jitter, honrando o header
//      Retry-After. Limites documentados do Trello: 300 req / 10s por API key
//      e 100 / 10s por token; rajadas de chamadas de LLM + automação podem
//      estourar isso brevemente.
//   3. Cap de concorrência via semáforo: mesmo que o agent dispare muitas tool
//      calls em paralelo, nunca deixamos mais de N baterem na rede ao mesmo tempo.
//
// O loop central de retry+semáforo é `fetchWithRetry`; tanto `request` (endpoints
// JSON) quanto `downloadAttachment` (blobs binários que exigem header OAuth em vez
// de query params) passam por ele. Sem código de retry duplicado.

const TRELLO_API_BASE = "https://api.trello.com/1";

export interface TrelloCredentials {
  key: string;
  token: string;
}

export interface TrelloClientOptions {
  /** Máximo de requests em voo simultâneos. Default: 4. */
  maxConcurrent?: number;
  /** Máximo de tentativas em 429 / 5xx. Default: 5. */
  maxRetries?: number;
  /** Backoff base em ms (dobra a cada tentativa + jitter). Default: 250. */
  baseBackoffMs?: number;
  /** Teto rígido para um único delay de backoff. Default: 8000. */
  maxBackoffMs?: number;
}

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue>;

export interface BinaryDownload {
  buffer: Buffer;
  mimeType: string;
  bytes: number;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export class TrelloApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly method: string,
    public readonly path: string,
    public readonly body: string,
  ) {
    super(`Trello API ${method} ${path} failed (${status}): ${body}`);
    this.name = "TrelloApiError";
  }
}

class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async acquire(): Promise<void> {
    if (this.active >= this.max) {
      await new Promise<void>((r) => this.waiters.push(r));
    }
    this.active++;
  }

  release(): void {
    this.active--;
    const next = this.waiters.shift();
    if (next) next();
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

export class TrelloClient {
  private readonly sem: Semaphore;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;

  constructor(
    private readonly creds: TrelloCredentials,
    opts: TrelloClientOptions = {},
  ) {
    this.sem = new Semaphore(opts.maxConcurrent ?? 4);
    this.maxRetries = opts.maxRetries ?? 5;
    this.baseBackoffMs = opts.baseBackoffMs ?? 250;
    this.maxBackoffMs = opts.maxBackoffMs ?? 8000;
  }

  /** Header OAuth exigido pelos endpoints de download de anexo (onde auth via query-string é rejeitada). */
  private oauthHeader(): string {
    return (
      `OAuth oauth_consumer_key="${this.creds.key}", ` +
      `oauth_token="${this.creds.token}"`
    );
  }

  async request<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    params: QueryParams = {},
    body?: unknown,
  ): Promise<T> {
    const url = this.buildUrl(path, params);
    const init = this.buildInit(method, body);

    await this.sem.acquire();
    try {
      const res = await this.fetchWithRetry(url, init, method, path);
      if (res.status === 204) return undefined as T;
      const ct = res.headers.get("content-type") ?? "";
      if (ct.includes("application/json")) return (await res.json()) as T;
      return (await res.text()) as unknown as T;
    } finally {
      this.sem.release();
    }
  }

  /** Baixa um blob de anexo usando o header OAuth Authorization.
   *  Aceita a URL absoluta que o Trello retorna nos metadados do anexo. */
  async downloadAttachment(absoluteUrl: string): Promise<BinaryDownload> {
    await this.sem.acquire();
    try {
      const res = await this.fetchWithRetry(
        absoluteUrl,
        { method: "GET", headers: { Authorization: this.oauthHeader() } },
        "GET",
        absoluteUrl,
      );
      const ab = await res.arrayBuffer();
      return {
        buffer: Buffer.from(ab),
        mimeType: res.headers.get("content-type") ?? "application/octet-stream",
        bytes: ab.byteLength,
      };
    } finally {
      this.sem.release();
    }
  }

  private buildUrl(path: string, params: QueryParams): URL {
    const url = new URL(`${TRELLO_API_BASE}${path}`);
    url.searchParams.set("key", this.creds.key);
    url.searchParams.set("token", this.creds.token);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, String(v));
    }
    return url;
  }

  private buildInit(method: string, body?: unknown): RequestInit {
    const init: RequestInit = { method };
    if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    return init;
  }

  private backoffDelay(attempt: number): number {
    const expo = this.baseBackoffMs * Math.pow(2, attempt);
    const jitter = Math.random() * this.baseBackoffMs;
    return Math.min(expo + jitter, this.maxBackoffMs);
  }

  /** Loop central de retry. Retorna uma Response bem-sucedida ou lança TrelloApiError. */
  private async fetchWithRetry(
    url: URL | string,
    init: RequestInit,
    methodLabel: string,
    pathLabel: string,
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(url, init);
      if (res.ok) return res;

      const errorBody = await res.text().catch(() => "<unreadable>");
      const isRetryable = RETRYABLE_STATUS.has(res.status);

      if (!isRetryable || attempt >= this.maxRetries) {
        throw new TrelloApiError(res.status, methodLabel, pathLabel, errorBody);
      }

      const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
      const delay = retryAfterMs ?? this.backoffDelay(attempt);
      process.stderr.write(
        `[trello] ${res.status} on ${methodLabel} ${pathLabel}, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries})\n`,
      );
      await sleep(delay);
    }
  }
}
