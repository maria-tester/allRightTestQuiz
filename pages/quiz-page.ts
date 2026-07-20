import type { Page, Locator } from '@playwright/test';
import type { TestData } from '../helpers/testData';

const ACTION_TIMEOUT_MS = 15_000;

// Not tied to any specific URL from the current A/B variant.
const COMPLETION_URL_PATTERNS = [/thank-you/i, /success/i, /confirm/i, /booked/i, /complete/i, /welcome/i];

export interface StepSnapshot {
  url: string;
  bodyText: string;
}

export function snapshotsDiffer(a: StepSnapshot, b: StepSnapshot): boolean {
  return a.url !== b.url || a.bodyText !== b.bodyText;
}

export class QuizPage {
  constructor(private readonly page: Page) {}

  async open(url: string): Promise<void> {
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
  }

  url(): string {
    return this.page.url();
  }

  isComplete(): boolean {
    return COMPLETION_URL_PATTERNS.some((pattern) => pattern.test(this.url()));
  }

  async snapshot(): Promise<StepSnapshot> {
    const bodyText = await this.page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
    return { url: this.page.url(), bodyText };
  }

  async waitForChange(before: StepSnapshot, timeoutMs = ACTION_TIMEOUT_MS): Promise<boolean> {
    try {
      await this.page.waitForFunction(
        ({ prevUrl, prevText }) =>
          window.location.href !== prevUrl || document.body?.innerText !== prevText,
        { prevUrl: before.url, prevText: before.bodyText },
        { timeout: timeoutMs },
      );
      return true;
    } catch {
      return false;
    }
  }

  async screenshot(path: string): Promise<void> {
    await this.page.screenshot({ path, fullPage: true }).catch(() => {});
  }

  // Returns false if nothing recognizable was found (caller should stop).
  async performNextAction(testData: TestData): Promise<boolean> {
    if (await this.clickFirstOption()) {
      await this.clickContinueIfPresent();
      return true;
    }
    if (await this.fillFirstTextInput(testData)) {
      await this.clickContinueIfPresent();
      return true;
    }
    if (await this.clickFirstSiblingGroupOption()) {
      await this.clickContinueIfPresent();
      return true;
    }
    return this.clickContinueIfPresent();
  }

  private optionLocator(): Locator {
    return this.page.locator(
      '[role="radio"], [role="checkbox"], [role="option"], input[type="radio"], input[type="checkbox"]',
    );
  }

  private async clickFirstOption(): Promise<boolean> {
    const option = this.optionLocator().first();
    if ((await this.optionLocator().count()) === 0) return false;

    await option.scrollIntoViewIfNeeded().catch(() => {});
    await option.click({ timeout: ACTION_TIMEOUT_MS });
    console.log('Action: clicked first option-like element (role/radio/checkbox).');
    return true;
  }

  private textInputLocator(): Locator {
    return this.page.locator(
      'input[type="text"], input[type="email"], input[type="tel"], input:not([type]), textarea, [contenteditable="true"]',
    );
  }

  private async fillFirstTextInput(testData: TestData): Promise<boolean> {
    const input = this.textInputLocator().first();
    if ((await this.textInputLocator().count()) === 0) return false;

    await input.scrollIntoViewIfNeeded().catch(() => {});
    const value = await this.pickValueFor(input, testData);
    await input.fill(value).catch(async () => {
      await input.click();
      await this.page.keyboard.type(value);
    });
    console.log(`Action: filled first text-like input with tagged value "${value}".`);
    return true;
  }

  private async pickValueFor(input: Locator, testData: TestData): Promise<string> {
    const attrs = await input
      .evaluate((el) => {
        const asInput = el as HTMLInputElement;
        return {
          type: asInput.type ?? '',
          name: el.getAttribute('name') ?? '',
          id: el.id ?? '',
          placeholder: el.getAttribute('placeholder') ?? '',
          autocomplete: el.getAttribute('autocomplete') ?? '',
        };
      })
      .catch(() => ({ type: '', name: '', id: '', placeholder: '', autocomplete: '' }));

    const haystack = `${attrs.type} ${attrs.name} ${attrs.id} ${attrs.placeholder} ${attrs.autocomplete}`.toLowerCase();

    if (attrs.type === 'email' || haystack.includes('mail')) return testData.email;
    if (attrs.type === 'tel' || haystack.includes('phone') || haystack.includes('tel')) return testData.phone;
    return testData.name;
  }

  // Fallback for option cards with no ARIA roles: a container with several children sharing the same tag+class.
  private async clickFirstSiblingGroupOption(): Promise<boolean> {
    const handle = await this.page.evaluateHandle(() => {
      const containers = Array.from(document.querySelectorAll('body *'));

      for (const container of containers) {
        const children = Array.from(container.children) as HTMLElement[];
        if (children.length < 2) continue;

        const groups = new Map<string, HTMLElement[]>();
        for (const child of children) {
          const signature = `${child.tagName}|${child.className}`;
          const group = groups.get(signature) ?? [];
          group.push(child);
          groups.set(signature, group);
        }

        for (const group of groups.values()) {
          if (group.length < 2) continue;

          const candidate = group[0];
          const style = window.getComputedStyle(candidate);
          const isVisible =
            style.display !== 'none' && style.visibility !== 'hidden' && candidate.offsetParent !== null;
          const hasNestedInteractive = candidate.querySelector('input, textarea, button, a[href]');

          if (isVisible && !hasNestedInteractive) {
            return candidate;
          }
        }
      }

      return null;
    });

    const element = handle.asElement();
    if (!element) {
      await handle.dispose();
      return false;
    }

    await element.scrollIntoViewIfNeeded().catch(() => {});
    await element.click({ timeout: ACTION_TIMEOUT_MS }).catch(() => {});
    await handle.dispose();
    console.log('Action: clicked first element from a sibling-option group (no ARIA semantics).');
    return true;
  }

  private async clickContinueIfPresent(): Promise<boolean> {
    const button = this.page
      .locator('button, [role="button"]')
      .filter({ hasText: /continue|next|start|далі|продовжити|почати/i })
      .first();

    if (!(await button.isVisible().catch(() => false))) return false;

    await button.click({ timeout: ACTION_TIMEOUT_MS }).catch(() => {});
    console.log('Action: clicked continue/next button.');
    return true;
  }
}
