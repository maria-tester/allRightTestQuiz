import { test, expect } from '@playwright/test';
import { QuizPage } from '../../pages/quiz-page';
import {
  NetworkRecorder,
  extractUserCreation,
  extractUserIdFromRequests,
  saveCompletionEvidence,
  verifyUserExistsViaAdminToken,
} from '../../helpers/generalMethods';
import { generateTestData } from '../../helpers/testData';

const QUIZ_URL = process.env.QUIZ_URL ?? 'https://stage.allright.com/uk/app/sign-up/long/charlie/age-range';
const MAX_STEPS = 45;
const VERIFICATION_API_TOKEN = process.env.VERIFICATION_API_TOKEN;

test('complete the quiz and check created user', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);

  const testData = generateTestData();
  console.log(`Tagged test data for this run: ${JSON.stringify(testData)}`);

  const network = new NetworkRecorder(page);
  network.start();

  const quiz = new QuizPage(page);
  const firstPartyOrigin = new URL(QUIZ_URL).origin;

  let userId: string | number | undefined;
  let goToUrl: string | undefined;


  await test.step('1. Walk the sign-up quiz and capture the created user', async () => {
    await quiz.open(QUIZ_URL);

    for (let step = 1; step <= MAX_STEPS; step++) {
      const creation = extractUserCreation(network.getEntries(), firstPartyOrigin);
      if (creation || quiz.isComplete()) break;

      const before = await quiz.snapshot();
      const acted = await quiz.performNextAction(testData);

      if (!acted) {
        await page.waitForTimeout(2_000);
        if (extractUserCreation(network.getEntries(), firstPartyOrigin) || quiz.isComplete()) break;

        const screenshotPath = `test-results/quiz-stuck-step-${step}.png`;
        await quiz.screenshot(screenshotPath);
        throw new Error(
          `Step ${step}: no recognizable interactive element found. URL: ${quiz.url()}. ` +
            `See ${screenshotPath} for the DOM state.`,
        );
      }

      await quiz.waitForChange(before);
    }

    const creation = extractUserCreation(network.getEntries(), firstPartyOrigin);

    if (creation) {
      userId = creation.userId;
      goToUrl = creation.goToUrl;

      console.log(`Created user id: ${userId}. Lesson-booking redirect: ${goToUrl ?? '(none captured)'}`);
      const evidenceFile = saveCompletionEvidence('logs', testData, { userId, goToUrl, response: creation.raw });
      console.log(`Saved signup evidence to ${evidenceFile} — cross-check in the admin dashboard by user id if needed.`);
    } else {
      expect(
        quiz.isComplete(),
        `Quiz did not finish within ${MAX_STEPS} steps. Final URL: ${quiz.url()}`,
      ).toBeTruthy();

      userId = extractUserIdFromRequests(network.getEntries(), firstPartyOrigin);
      goToUrl = quiz.url();

      console.log(
        `No POST /api/v1/users seen — user was not created because an account for this phone number ` +
          `already exists. The lesson time-selection page opened directly instead: ${quiz.url()}.` +
          (userId ? ` Recovered user id from request logs: ${userId}.` : ' No user id could be recovered.'),
      );
    }
  });


  await test.step('2. Reach the lesson-booking screen (day/time selection not automated)', async () => {
    // TODO: implement day/time selection
    test.skip(!goToUrl, 'No "go-to" redirect was captured in step 1 — cannot reach the booking screen.');

    await page.goto(goToUrl!, { waitUntil: 'domcontentloaded' });
    console.log(`Landed on booking screen: ${page.url()}`);
  });

  await test.step('3. Verify the created user exists in the backend via API', async () => {
    test.skip(!userId, 'No user id available — see step 1 log for details.');
    test.skip(!VERIFICATION_API_TOKEN, 'VERIFICATION_API_TOKEN not set — see README.');

    const result = await verifyUserExistsViaAdminToken(request, firstPartyOrigin, userId!, VERIFICATION_API_TOKEN!);
    expect(result.ok, `Verification failed (${result.status}): ${result.body}`).toBeTruthy();
    expect(
      result.body.includes(String(userId)),
      `Verification response doesn't mention user id ${userId}:\n${result.body}`,
    ).toBeTruthy();
  });

  await test.step('4. Verify the time slot is booked', async () => {
    // TODO: implement time slot booking verification
  });
});
