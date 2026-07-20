export interface TestData {
  tag: number;
  email: string;
  name: string;
  phone: string;
}

export function generateTestData(): TestData {
  const tag = Date.now();
  return {
    tag,
    email: `qa-automation+${tag}@example.com`,
    name: `QA Automation ${tag}`,
    phone: '+380671731304',
  };
}
