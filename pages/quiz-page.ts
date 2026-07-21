import { expect } from '@playwright/test';
import type { Page, Locator } from '@playwright/test';
import type { TestData } from '../helpers/testData';

const COMPLETION_URL_PATTERNS = [
  /thank-you/i,
  /success/i,
  /confirm/i,
  /booked/i,
  /complete/i,
  /welcome/i,
  /request-gotten/i,
  /\/go\//i,
  /sign-up\/short\b/i,
  /lesson-time-select/i,
];

const modalBodySelector = '[class*="ui-modal__body"]';
const modalOptionButtonSelector = 'button[type="button"]';
const optionSelector =
  '[role="radio"]:visible, [role="checkbox"]:visible, [role="option"]:visible, input[type="radio"]:visible, input[type="checkbox"]:visible';
const textInputSelector =
  'input[type="text"]:visible, input[type="email"]:visible, input[type="tel"]:visible, input:not([type]):visible, textarea:visible, [contenteditable="true"]:visible, [role="textbox"]:visible';
const continueButtonSelector = 'button, [role="button"]';
const continueButtonTextPattern = /continue|next|start|book|далі|продовжити|почати|забронювати|бронювати/i;
const allElementsSelector = 'body *';
const nestedInteractiveSelector = 'input, textarea, button, a[href]';

export interface StepSnapshot {
  url: string;
  bodyText: string;
}

export function snapshotsDiffer(a: StepSnapshot, b: StepSnapshot): boolean {
  return a.url !== b.url || a.bodyText !== b.bodyText;
}

export class QuizPage {
  private siblingGroupAttempts = new Map<string, number>();
  private quizPathPrefix = '';

  constructor(private readonly page: Page) {}

  async open(url: string): Promise<void> {
    const { pathname } = new URL(url);
    this.quizPathPrefix = pathname.slice(0, pathname.lastIndexOf('/') + 1);
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
  }

  url(): string {
    return this.page.url();
  }

  isComplete(): boolean {
    if (COMPLETION_URL_PATTERNS.some((pattern) => pattern.test(this.url()))) return true;
    return this.quizPathPrefix !== '' && !this.url().includes(this.quizPathPrefix);
  }

  async snapshot(): Promise<StepSnapshot> {
    const bodyText = await this.page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
    return { url: this.page.url(), bodyText };
  }

  async waitForChange(before: StepSnapshot, timeoutMs = 15_000): Promise<boolean> {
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

  async performNextAction(testData: TestData): Promise<boolean> {
    try {
      if (await this.clickFirstModalOption()) {
        return true;
      }
      if (await this.clickFirstOption()) {
        await this.clickContinueIfPresent();
        return true;
      }
      if (await this.fillFirstTextInput(testData)) {
        await this.clickContinueIfPresent();
        return true;
      }
      if (await this.clickContinueIfPresent()) {
        return true;
      }
      if (await this.clickFirstSiblingGroupOption()) {
        await this.clickContinueIfPresent();
        return true;
      }
      return await this.clickContinueIfPresent();
    } catch (error) {
      if (error instanceof Error && /execution context was destroyed/i.test(error.message)) {
        return true;
      }
      throw error;
    }
  }

  private async clickFirstModalOption(): Promise<boolean> {
    const modalBody = this.page.locator(modalBodySelector).first();
    if (!(await modalBody.isVisible({ timeout: 500 }).catch(() => false))) return false;

    const option = modalBody.locator(modalOptionButtonSelector).first();
    if ((await option.count()) === 0) return false;

    await option.click({ timeout: 3_000 }).catch(() => {});
    return true;
  }

  private optionLocator(): Locator {
    return this.page.locator(optionSelector);
  }

  private async clickFirstOption(): Promise<boolean> {
    const option = this.optionLocator().first();
    if ((await this.optionLocator().count()) === 0) return false;

    await option.scrollIntoViewIfNeeded().catch(() => {});
    await option.click({ timeout: 15_000 });
    return true;
  }

  private textInputLocator(): Locator {
    return this.page.locator(textInputSelector);
  }

  private async firstEmptyTextInput(): Promise<Locator | null> {
    const candidates = this.textInputLocator();
    const count = await candidates.count();
    for (let i = 0; i < count; i++) {
      const candidate = candidates.nth(i);
      const currentValue = await candidate.inputValue({ timeout: 2_000 }).catch(() => '');

      if (await this.looksLikePhoneField(candidate)) {
        if (currentValue.replace(/\D/g, '').length < 8) return candidate;
        continue;
      }

      if (!currentValue.trim()) return candidate;
    }
    return null;
  }

  private async looksLikePhoneField(input: Locator): Promise<boolean> {
    const type = await input.getAttribute('type', { timeout: 2_000 }).catch(() => null);
    if (type !== 'tel') return false;

    const label = await this.fieldLabelHints(input);
    return !label.includes('mail');
  }

  private async fieldLabelHints(input: Locator): Promise<string> {
    const attrs = await input
      .evaluate(
        (el) => ({
          name: el.getAttribute('name') ?? '',
          id: el.id ?? '',
          placeholder: el.getAttribute('placeholder') ?? '',
          autocomplete: el.getAttribute('autocomplete') ?? '',
          ariaLabel: el.getAttribute('aria-label') ?? '',
        }),
        undefined,
        { timeout: 2_000 },
      )
      .catch(() => ({ name: '', id: '', placeholder: '', autocomplete: '', ariaLabel: '' }));

    return `${attrs.name} ${attrs.id} ${attrs.placeholder} ${attrs.autocomplete} ${attrs.ariaLabel}`.toLowerCase();
  }

  private async fillFirstTextInput(testData: TestData): Promise<boolean> {
    const input = await this.firstEmptyTextInput();
    if (!input) return false;

    await input.scrollIntoViewIfNeeded().catch(() => {});

    if (await this.looksLikePhoneField(input)) {
      await input.click();
      await input.press('End');
      await input.pressSequentially(testData.phone, { delay: 50 });
      await this.waitForContinueEnabled();
      return true;
    }

    const value = await this.pickValueFor(input, testData);
    await input.fill(value).catch(async () => {
      await input.click();
      await this.page.keyboard.type(value);
    });
    return true;
  }

  private async pickValueFor(input: Locator, testData: TestData): Promise<string> {
    const type = await input.getAttribute('type', { timeout: 2_000 }).catch(() => null);
    const haystack = `${type ?? ''} ${await this.fieldLabelHints(input)}`;

    if (type === 'email' || haystack.includes('mail')) return testData.email;
    if (haystack.includes('phone') || haystack.includes('tel')) return testData.phone;
    return testData.name;
  }

  private async clickFirstSiblingGroupOption(): Promise<boolean> {
    const attemptsBySignature = Object.fromEntries(this.siblingGroupAttempts);

    const pickHandle = await this.page.evaluateHandle(
      ({ attemptsBySignature, allElementsSelector, nestedInteractiveSelector }) => {
        const isRealElement = (el: Element): el is HTMLElement => el instanceof HTMLElement;

        const isClickableLooking = (el: HTMLElement): boolean => {
          if (['BUTTON', 'A', 'LABEL'].includes(el.tagName)) return true;
          if (el.getAttribute('role') === 'button') return true;
          if (el.hasAttribute('tabindex')) return true;
          return window.getComputedStyle(el).cursor === 'pointer';
        };

        const containers = Array.from(document.querySelectorAll(allElementsSelector)).filter(isRealElement);

        for (const container of containers) {
          const children = Array.from(container.children).filter(isRealElement);
          if (children.length < 2) continue;

          const groups = new Map<string, HTMLElement[]>();
          for (const child of children) {
            const signature = `${child.tagName}|${child.getAttribute('class') ?? ''}`;
            const group = groups.get(signature) ?? [];
            group.push(child);
            groups.set(signature, group);
          }

          for (const [signature, group] of groups) {
            if (group.length < 2) continue;

            const validTargets: HTMLElement[] = [];
            for (const candidate of group) {
              const nestedInteractive = candidate.querySelectorAll(nestedInteractiveSelector);

              let clickTarget: HTMLElement | null = null;
              if (nestedInteractive.length === 1) {
                clickTarget = nestedInteractive[0] as HTMLElement;
              } else if (nestedInteractive.length === 0 && isClickableLooking(candidate)) {
                clickTarget = candidate;
              }
              if (!clickTarget) continue;

              if (clickTarget.textContent?.trim().length === 0) continue;

              const style = window.getComputedStyle(clickTarget);
              const isVisible =
                style.display !== 'none' && style.visibility !== 'hidden' && clickTarget.offsetParent !== null;

              if (isVisible) validTargets.push(clickTarget);
            }

            if (validTargets.length < 2) continue;

            const pickIndex = (attemptsBySignature[signature] ?? 0) % validTargets.length;
            return { target: validTargets[pickIndex], signature };
          }
        }

        return null;
      },
      { attemptsBySignature, allElementsSelector, nestedInteractiveSelector },
    );

    const signature = await pickHandle.evaluate((pick) => (pick ? pick.signature : null)).catch(() => null);
    if (!signature) {
      await pickHandle.dispose();
      return false;
    }

    const elementHandle = await pickHandle.evaluateHandle((pick) => (pick as { target: HTMLElement }).target);
    const element = elementHandle.asElement();
    if (!element) {
      await pickHandle.dispose();
      await elementHandle.dispose();
      return false;
    }

    await element.scrollIntoViewIfNeeded().catch(() => {});
    await element.click({ timeout: 15_000 }).catch(() => {});
    this.siblingGroupAttempts.set(signature, (this.siblingGroupAttempts.get(signature) ?? 0) + 1);
    await pickHandle.dispose();
    await elementHandle.dispose();
    return true;
  }

  private async waitForContinueEnabled(timeoutMs = 5_000): Promise<void> {
    await expect(this.continueButtonLocator()).toBeEnabled({ timeout: timeoutMs }).catch(() => {});
  }

  private continueButtonLocator(): Locator {
    return this.page.locator(continueButtonSelector).filter({ hasText: continueButtonTextPattern }).first();
  }

  private async clickContinueIfPresent(): Promise<boolean> {
    const button = this.continueButtonLocator();

    const isVisible = await button.isVisible({ timeout: 500 }).catch(() => false);
    if (!isVisible) return false;

    const isEnabled = await button.isEnabled({ timeout: 500 }).catch(() => false);
    if (!isEnabled) return false;

    await button.click({ timeout: 3_000 }).catch(() => {});
    return true;
  }
}
