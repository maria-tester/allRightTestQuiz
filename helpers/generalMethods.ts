import { expect } from '@playwright/test';
import type { Page, ConsoleMessage } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface NetworkEntry {
  index: number;
  type: 'request' | 'response';
  method: string;
  url: string;
  status?: number;
  resourceType?: string;
  timestamp: string;
  /** Only captured for non-GET calls to '/api/'. */
  body?: string;
}

export class NetworkRecorder {
  private readonly entries: NetworkEntry[] = [];
  private counter = 0;

  constructor(private readonly page: Page) {}

  start(): void {
    this.page.on('request', (req) => {
      this.entries.push({
        index: ++this.counter,
        type: 'request',
        method: req.method(),
        url: req.url(),
        resourceType: req.resourceType(),
        timestamp: new Date().toISOString(),
      });
    });

    this.page.on('response', async (res) => {
      const method = res.request().method();
      const url = res.url();

      const entry: NetworkEntry = {
        index: ++this.counter,
        type: 'response',
        method,
        url,
        status: res.status(),
        timestamp: new Date().toISOString(),
      };

      if (method !== 'GET' && url.includes('/api/')) {
        entry.body = await res.text().catch(() => undefined);
      }

      this.entries.push(entry);
    });
  }

  getEntries(): readonly NetworkEntry[] {
    return this.entries;
  }

  getResponses(): NetworkEntry[] {
    return this.entries.filter((e) => e.type === 'response');
  }

  saveToFile(logsDir: string, quizUrl: string): string {
    fs.mkdirSync(logsDir, { recursive: true });
    const file = path.join(logsDir, `network-log-${Date.now()}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify({ startedAt: new Date().toISOString(), quizUrl, requests: this.entries }, null, 2),
    );
    return file;
  }
}

export interface ConsoleEntry {
  type: string;
  text: string;
  timestamp: string;
}

export class ConsoleRecorder {
  private readonly entries: ConsoleEntry[] = [];

  constructor(private readonly page: Page) {}

  start(): void {
    this.page.on('console', (msg: ConsoleMessage) => {
      this.entries.push({ type: msg.type(), text: msg.text(), timestamp: new Date().toISOString() });
    });
    this.page.on('pageerror', (err) => {
      this.entries.push({ type: 'pageerror', text: err.message, timestamp: new Date().toISOString() });
    });
  }

  getEntries(): readonly ConsoleEntry[] {
    return this.entries;
  }
}

const IGNORED_CONSOLE_PATTERNS = [
  /intercom/i,
  /app id not set/i,
  /invalid user_hash/i,
  /a listener indicated an asynchronous response/i,
  // generic message Chrome logs for every failed resource load (e.g. the known .webm 404s) — no URL, can't check it below
  /failed to load resource/i,
];

function isCriticalConsoleMessage(text: string): boolean {
  return !IGNORED_CONSOLE_PATTERNS.some((pattern) => pattern.test(text));
}

function isCriticalNetworkFailure(url: string, status: number, firstPartyOrigin: string): boolean {
  if (status < 400) return false;
  if (/\.webm(\?|$)/i.test(url)) return false; // known missing media assets, not critical

  try {
    return new URL(url).origin === firstPartyOrigin;
  } catch {
    return false;
  }
}

export function assertNoCriticalErrors(
  network: NetworkRecorder,
  consoleLog: ConsoleRecorder,
  firstPartyOrigin: string,
): void {
  const criticalNetworkFailures = network
    .getResponses()
    .filter((e) => e.status !== undefined && isCriticalNetworkFailure(e.url, e.status, firstPartyOrigin));

  expect(
    criticalNetworkFailures,
    `Critical network failures:\n${JSON.stringify(criticalNetworkFailures, null, 2)}`,
  ).toHaveLength(0);

  const criticalConsoleErrors = consoleLog
    .getEntries()
    .filter((e) => (e.type === 'error' || e.type === 'pageerror') && isCriticalConsoleMessage(e.text));

  expect(
    criticalConsoleErrors,
    `Critical console errors:\n${JSON.stringify(criticalConsoleErrors, null, 2)}`,
  ).toHaveLength(0);
}

// Best-effort guess: the last successful, same-origin, non-GET /api/ call. Tighten to an exact URL once confirmed.
export function findLikelyCompletionRequest(
  entries: readonly NetworkEntry[],
  firstPartyOrigin: string,
): NetworkEntry | undefined {
  const candidates = entries.filter((entry) => {
    if (entry.type !== 'response' || entry.method === 'GET' || entry.status === undefined) return false;
    if (entry.status < 200 || entry.status >= 300) return false;

    try {
      const parsed = new URL(entry.url);
      return parsed.origin === firstPartyOrigin && parsed.pathname.includes('/api/');
    } catch {
      return false;
    }
  });

  return candidates.at(-1);
}
