export interface TestData {
  tag: string;
  email: string;
  name: string;
  phone: string;
}

function formatTag(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const timePart = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `${datePart}-${timePart}`;
}

function generatePhone(): string {
  // Static for now — every run reuses the same backend test account (see README "Findings"),
  // which keeps DB pollution down. Switch to the random version below for isolated runs once
  // that's preferred over reuse.
  return '671000001';

  // const subscriber = Math.floor(Math.random() * 10_000_000)
  //   .toString()
  //   .padStart(7, '0');
  // return `67${subscriber}`;
}

export function generateTestData(): TestData {
  const tag = formatTag(new Date());
  return {
    tag,
    email: `qa-automation+${tag}@example.com`,
    name: 'QaAutomation',
    phone: generatePhone(),
  };
}
