// Counts every call leaving the Worker, for the measurement scripts.
import type { Env } from "./worker.ts";

export type Options = {
  render?: "template" | "react";
  reparse?: boolean; // parse every shown user's about again (as the Next page does) instead of reading stored socials
  leftLater?: boolean; // the page a move leaves is rendered by a request of its own (POST /api/render-page), as live re-renders each page apart
  allLater?: boolean; // every page the sign-up changes is rendered by a request of its own (POST /api/render-page), the one joined too
  dryWrites?: boolean; // measurement only: encode each file as a put would, but skip the local R2 simulator
  failAfterWrites?: number; // test only: the R2 write after this many fails
  repairAfterMs?: number; // marks older than this are repaired by the next sign-up (default 30 s)
};

// Counts every call leaving the Worker: fetch (external) and D1/R2 (bindings).
export class Ctx {
  calls = { fetch: 0, d1: 0, r2: 0 };
  rows = { read: 0, written: 0 };
  writes = 0;
  constructor(readonly env: Env, readonly o: Options) {}
  async batch(statements: D1PreparedStatement[]) {
    this.calls.d1++;
    return (await this.env.DB.batch(statements)).map((r) => this.count(r));
  }
  async all<T>(statement: D1PreparedStatement) {
    this.calls.d1++;
    return this.count(await statement.all<T>());
  }
  private count<T>(r: D1Result<T>) {
    this.rows.read += r.meta.rows_read ?? 0;
    this.rows.written += r.meta.rows_written ?? 0;
    return r;
  }
  private issued: Promise<unknown>[] = [];
  put(key: string, body: string, httpMetadata: R2HTTPMetadata, customMetadata?: Record<string, string>): Promise<unknown> {
    this.calls.r2++;
    // The simulated failure lands once the earlier writes are done, so the
    // files really are half written (a bare reject would cancel them).
    if (this.o.failAfterWrites !== undefined && this.writes++ >= this.o.failAfterWrites)
      return Promise.allSettled(this.issued).then(() => Promise.reject(new Error(`simulated R2 failure on ${key}`)));
    const p = this.o.dryWrites ? Promise.resolve(new TextEncoder().encode(body)) : this.env.PAGES.put(key, body, { httpMetadata, customMetadata });
    this.issued.push(p);
    return p;
  }
  async get(key: string) {
    this.calls.r2++;
    return this.env.PAGES.get(key);
  }
  async fetch(url: string, init?: RequestInit) {
    this.calls.fetch++;
    return fetch(url, init);
  }
  summary() {
    const { fetch, d1, r2 } = this.calls;
    return { ...this.calls, external: fetch, bindings: d1 + r2, total: fetch + d1 + r2 };
  }
}
