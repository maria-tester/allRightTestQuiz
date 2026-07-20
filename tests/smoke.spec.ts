import { test, expect } from '@playwright/test';
import { QuizPage, snapshotsDiffer } from '../pages/quiz-page';
import { NetworkRecorder, ConsoleRecorder, assertNoCriticalErrors } from '../helpers/generalMethods';
import { generateTestData } from '../helpers/testData';

const QUIZ_URL = process.env.QUIZ_URL ?? 'https://stage.allright.com/uk/app/sign-up/long/charlie/age-range';

// Does not complete the quiz or touch a contact field — safe for every PR.
test('quiz loads and the first step transition works', async ({ page }) => {
  const network = new NetworkRecorder(page);
  const consoleLog = new ConsoleRecorder(page);
  network.start();
  consoleLog.start();

  const quiz = new QuizPage(page);
  const firstPartyOrigin = new URL(QUIZ_URL).origin;

  const response = await page.goto(QUIZ_URL, { waitUntil: 'domcontentloaded' });
  expect(response?.ok(), `Expected a 2xx response loading ${QUIZ_URL}, got ${response?.status()}`).toBeTruthy();

  const beforeStep = await quiz.snapshot();
  expect(beforeStep.bodyText.trim().length, 'Quiz page appears blank').toBeGreaterThan(20);
  assertNoCriticalErrors(network, consoleLog, firstPartyOrigin);

  const acted = await quiz.performNextAction(generateTestData());
  expect(acted, 'No recognizable interactive element found on the first step').toBeTruthy();

  const changed = await quiz.waitForChange(beforeStep);
  expect(changed, 'URL/content did not change after answering the first step').toBeTruthy();

  await page.waitForTimeout(500);

  await page.reload({ waitUntil: 'domcontentloaded' });
  const afterReload = await quiz.snapshot();
  expect(
    snapshotsDiffer(afterReload, beforeStep),
    'Quiz reset to the first step after reload — progress was not persisted',
  ).toBeTruthy();

  assertNoCriticalErrors(network, consoleLog, firstPartyOrigin);
});
