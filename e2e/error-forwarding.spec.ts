import { expect, test } from '@playwright/test'

/*
 * The admin, against SHADE's test instance with this module installed as a package (SHADE's e2e/module-config.ts).
 * Run with `pnpm test:e2e` after building SHADE. The module has no screen of its own: its settings are its admin.
 */
test.beforeEach(async ({ page }) => {
  expect((await page.request.put('/api/packages/catalog/error-forwarding/enabled', { data: { enabled: true } })).ok()).toBe(true)
})

interface CatalogModule { name: string, settings: { values: Record<string, unknown>, secrets: Record<string, boolean> } }
const settingsOf = async (request: import('@playwright/test').APIRequestContext) =>
  ((await (await request.get('/api/packages/catalog')).json()) as CatalogModule[]).find(plugin => plugin.name === 'error-forwarding')!.settings

test('keeps a destination\'s server and DSN, the DSN encrypted and never shown again', async ({ page }) => {
  await page.goto('/module-settings/error-forwarding')
  const form = page.getByTestId('module-settings-form')
  // The fields under the module's own headings, in its own texts.
  await expect(form.getByRole('heading', { name: 'Default server' })).toBeVisible()
  await expect(form.getByRole('heading', { name: 'Other server' })).toBeVisible()
  await expect(form.getByRole('heading', { name: 'Rules' })).toBeVisible()
  await expect(form.getByRole('heading', { name: 'Site builds' })).toBeVisible()
  await expect(form.getByRole('heading', { name: 'Privacy' })).toBeVisible()
  // Strict by default (plan ER3): browsers' errors stay here, and long numbers and ids are hidden.
  await expect(form.getByRole('combobox', { name: 'Errors that browsers wrote' })).toContainText('Keep them here')
  await expect(form.getByLabel('Hide long numbers and ids')).toBeChecked()
  // A toggle is a setting row (SHADE's SettingRow): the switch, its label and one line of what it does.
  await expect(form.getByRole('switch', { name: 'Hide long numbers and ids' })).toHaveAccessibleDescription(/^Numbers of six digits or more/)

  const server = `https://errors-${Date.now()}.example.org`
  const dsn = `${server.replace('https://', 'https://public-key@')}/42`
  await form.getByLabel('Server address').first().fill(server)
  await form.getByLabel('DSN').first().fill(dsn)
  await form.getByLabel('Environment name').fill('e2e')
  // The site builds' release marker (plan ER1): its token is a secret too.
  await form.getByLabel('Auth token').fill('release-token-e2e')
  await form.getByLabel('Organisation').fill('shade')
  await form.getByLabel('Project').fill('site')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved').first()).toBeVisible()

  const saved = await settingsOf(page.request)
  expect(saved.values).toMatchObject({ server, environment: 'e2e', organisation: 'shade', project: 'site' })
  expect(saved.secrets).toMatchObject({ dsn: true, otherDsn: false, releaseToken: true })
  // The DSN and the token hold keys: never sent back to the browser.
  expect(JSON.stringify(saved)).not.toContain('public-key')
  expect(JSON.stringify(saved)).not.toContain('release-token-e2e')

  await page.reload()
  const reloaded = page.getByTestId('module-settings-form')
  await expect(reloaded.getByLabel('Server address').first()).toHaveValue(server)
  await expect(reloaded.getByLabel('DSN').first()).toHaveValue('')
  // The DSN and the release token: each kept, neither shown.
  await expect(reloaded.getByText('Saved. Type a new value to replace it.')).toHaveCount(2)
})

test('keeps a rule that leaves an error source to SHADE\'s own reporting', async ({ page }) => {
  await page.goto('/module-settings/error-forwarding')
  const form = page.getByTestId('module-settings-form')
  await form.getByRole('button', { name: 'Add a rule' }).click()
  await form.getByRole('combobox', { name: 'Where it happened' }).click()
  await page.getByRole('option', { name: 'The site\'s browser' }).click()
  await form.getByRole('combobox', { name: 'Then' }).click()
  await page.getByRole('option', { name: 'Don\'t forward' }).click()
  // Of these errors, a tenth, without their request id (plan ER3).
  await form.getByLabel('Share sent (%)').fill('10')
  await form.getByLabel('Leave out the request id').click()
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved').first()).toBeVisible()
  expect((await settingsOf(page.request)).values.rules).toEqual([expect.objectContaining({ source: 'site', to: 'none', sampleRate: 10, dropRequestId: true, dropMessage: false })])
})
