import { expect } from '@playwright/test';
import type { Page, ConsoleMessage, APIRequestContext } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TestData } from './testData';

export interface NetworkEntry {
  index: number;
  type: 'request' | 'response';
  method: string;
  url: string;
  status?: number;
  resourceType?: string;
  timestamp: string;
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
  /failed to load resource/i,
];

function isCriticalConsoleMessage(text: string): boolean {
  return !IGNORED_CONSOLE_PATTERNS.some((pattern) => pattern.test(text));
}

function isCriticalNetworkFailure(url: string, status: number, firstPartyOrigin: string): boolean {
  if (status < 400) return false;
  if (/\.webm(\?|$)/i.test(url)) return false;
  // Missing .webm files redirect here (301 -> 302 -> /uk/not-found) before 404ing — same known
  // video-asset issue as above, just caught one hop later in the redirect chain.
  if (/\/uk\/not-found$/i.test(url)) return false;

  try {
    return new URL(url).origin === firstPartyOrigin;
  } catch {
    return false;
  }
}

export function checkCriticalErrors(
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

export interface UserCreation {
  userId: string | number;
  goToUrl?: string;
  raw: NetworkEntry;
}

export function extractUserCreation(
  entries: readonly NetworkEntry[],
  firstPartyOrigin: string,
): UserCreation | undefined {
  const entry = entries.find((e) => {
    if (e.type !== 'response' || e.method !== 'POST' || e.status === undefined) return false;
    if (e.status < 200 || e.status >= 300) return false;
    try {
      const parsed = new URL(e.url);
      return parsed.origin === firstPartyOrigin && parsed.pathname === '/api/v1/users';
    } catch {
      return false;
    }
  });
  if (!entry?.body) return undefined;

  try {
    const parsed = JSON.parse(entry.body);
    const userId = parsed?.data?.id;
    if (userId === undefined || userId === null) return undefined;
    return { userId, goToUrl: parsed?.meta?.['go-to'], raw: entry };
  } catch {
    return undefined;
  }
}

export function extractUserIdFromRequests(
  entries: readonly NetworkEntry[],
  firstPartyOrigin: string,
): string | undefined {
  for (const entry of entries) {
    try {
      if (new URL(entry.url).origin !== firstPartyOrigin) continue;
    } catch {
      continue;
    }
    const match = entry.url.match(/(?:user_id|student_id)(?:%5D|\])=(\d+)/i);
    if (match) return match[1];
  }
  return undefined;
}

export function saveCompletionEvidence(logsDir: string, testData: TestData, completionData: unknown): string {
  fs.mkdirSync(logsDir, { recursive: true });
  const file = path.join(logsDir, `completion-${testData.tag}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ savedAt: new Date().toISOString(), testData, completionData }, null, 2),
  );
  return file;
}

export interface ApiVerificationResult {
  ok: boolean;
  status: number;
  body: string;
}

export async function verifyUserExistsViaAdminToken(
  request: APIRequestContext,
  firstPartyOrigin: string,
  userId: string | number,
  adminToken: string,
): Promise<ApiVerificationResult> {
  const url = `${firstPartyOrigin}/api/v1/users/${userId}`;
  const response = await request.get(url, { headers: { 'X-Auth-Token': adminToken } });
  const body = await response.text().catch(() => '');
  return { ok: response.ok(), status: response.status(), body };
}
