import {expect, test} from './fixtures';

test('shows the empty view with the title "Chat"', async ({page}) => {
  await page.goto('./');
  await expect(page.getByRole('heading', {level: 1, name: 'Chat'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat')).toContainText('There is nothing to show here yet.');
});

test('shows the German texts', async ({page}) => {
  await page.goto('./?lang=de');
  await expect(page.getByRole('heading', {level: 1, name: 'Chat'})).toBeVisible();
  await expect(page.getByTestId('matrix-chat')).toContainText('Hier gibt es noch nichts zu sehen.');
});
