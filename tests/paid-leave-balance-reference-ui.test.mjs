// PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node tests/paid-leave-balance-reference-ui.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright');
const read = file => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
const markup = (await read('applications-admin.html'))
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
  .replace(/<link\b[^>]*>/g, '');
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  for (const width of [320, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // All data is synthetic. The real auth script and Supabase are never contacted.
    await page.route('**/*', route => new URL(route.request().url()).hostname === 'local.test'
      ? route.fulfill({ body: markup, contentType: 'text/html; charset=utf-8' })
      : route.abort());
    await page.goto('https://local.test/applications-admin.html');
    await page.clock.setFixedTime(new Date('2026-12-24T00:00:00+09:00'));
    for (const file of ['style.css', 'applications.css', 'work-history.css', 'applications-final.css']) {
      await page.addStyleTag({ content: await read(file) });
    }
    await page.evaluate(pending => {
      localStorage.setItem('portalLoginUser', JSON.stringify({ id: 1 }));
      window.PORTAL_SUPABASE_URL = 'https://local.test';
      window.writes = [];
      window.balances = [
        { employee_id: 7, fiscal_year: 2025, remaining_days: 9 },
        { employee_id: 7, fiscal_year: 2026, remaining_days: 8 },
        { employee_id: 7, fiscal_year: 2027, remaining_days: 0 },
      ];
      window.portalFetch = async (url, options = {}) => {
        const path = String(url).split('/rest/v1/')[1];
        let result = [];
        let status = 200;
        if (path === 'rpc/is_application_admin') result = false;
        else if (path === 'rpc/is_leave_manager') result = true;
        else if (path === 'rpc/paid_leave_management_year_pending') result = pending;
        else if (path.startsWith('employees?')) {
          result = [7, 8].map(id => ({ id, name: `社員${id}`, department: '経理', active: true }));
        } else if (path.startsWith('paid_leave_balances?')) {
          const params = new URLSearchParams(path.split('?')[1]);
          result = window.balances.filter(row =>
            params.get('employee_id') === `eq.${row.employee_id}` &&
            params.get('fiscal_year') === `eq.${row.fiscal_year}`);
        } else if (path === 'rpc/set_paid_leave_opening_balance') {
          const body = JSON.parse(options.body);
          window.writes.push(body);
          if (pending && body.p_fiscal_year !== 2027) {
            result = { message: 'paid_leave_management_year_pending' };
            status = 400;
          } else {
            const current = window.balances.find(row =>
              row.employee_id === body.p_employee_id && row.fiscal_year === body.p_fiscal_year);
            Object.assign(current, {
              granted_days: body.p_granted_days,
              carried_days: body.p_carried_days,
              imported_used_days: body.p_imported_used_days,
              adjustment_days: body.p_adjustment_days,
              used_days: body.p_imported_used_days,
              remaining_days: body.p_granted_days + body.p_carried_days - body.p_imported_used_days + body.p_adjustment_days,
              base_date: body.p_base_date
            });
            result = 1;
          }
        } else if (!['site_master_order?', 'application_types?', 'applications?',
          'holiday_work_records?', 'comp_leave_expirations?', 'rpc/admin_comp_leave_usage_history',
          'rpc/admin_paid_leave_usage_history', 'rpc/get_comp_leave_availability'].some(prefix => path.startsWith(prefix))) {
          throw new Error(`Unexpected mocked request: ${path}`);
        }
        return { ok: status === 200, status, text: async () => JSON.stringify(result) };
      };
    }, width === 320);
    for (const file of ['paid-leave-year.js', 'admin-paid-usage.js', 'admin-comp-usage.js',
      'applications-admin.js', 'work-disclosures.js']) {
      await page.addScriptTag({ content: await read(file) });
    }

    await page.getByRole('button', { name: '有給残数管理', exact: true }).click();
    await page.getByText('有給残数の登録・更新', { exact: true }).click();
    const reference = page.locator('#previousBalanceReference');
    const selectEmployee = value => page.locator('#personalEmployee').selectOption(value);
    const selectYear = value => page.getByLabel('対象管理年', { exact: true }).fill(value);
    const waitForReference = value => page.waitForFunction(
      expected => document.getElementById('previousBalanceReference').textContent.endsWith(expected), value);
    assert.equal(await page.getByLabel('繰越日数', { exact: true }).isDisabled(), true);
    await page.locator('#personalDepartment').selectOption('経理');
    await selectEmployee('7');
    await waitForReference('8.0日');
    assert.equal(await reference.innerText(), '前管理年の残数（参考）：8.0日');
    assert.equal(await page.locator('#previousBalanceYear').innerText(), '参照先：2026年度（旧方式）');
    assert.equal(await page.getByLabel('繰越日数', { exact: true }).inputValue(), '');
    assert.equal(await page.locator('#previousBalanceMigrationNotice').isVisible(), false);
    assert.equal(await page.locator('#previousBalanceMigrationNotice').textContent(), '');
    assert.equal(await page.getByText('残数を確認し、繰越日数を手入力してください。', { exact: true }).isVisible(), true);
    const externalUsage = page.getByText('ポータル外の使用実績（通常は入力不要）', { exact: true });
    await externalUsage.click();
    assert.equal(await page.getByText(/ポータルで控除する有給（申請・直接登録分）は、登録前の使用日数に含めないでください。/).isVisible(), true);
    await page.getByLabel('登録前の使用日数', { exact: true }).fill('0');
    await externalUsage.click();
    assert.equal(await page.locator('#paidLeaveMigrationNotice').isVisible(), width === 320);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await page.getByLabel('繰越日数', { exact: true }).fill('3.5');
    await selectYear('2026');
    await waitForReference('9.0日');
    await selectYear('2028');
    await waitForReference('0.0日');
    assert.match(await page.locator('#previousBalanceYear').innerText(), /2027管理年/);
    assert.equal(await page.getByLabel('繰越日数', { exact: true }).inputValue(), '3.5');
    await selectEmployee('8');
    await waitForReference('未登録');
    assert.equal(await page.getByLabel('繰越日数', { exact: true }).inputValue(), '');
    await selectEmployee('');
    await waitForReference('対象社員を選択してください');
    assert.equal(await page.getByLabel('繰越日数', { exact: true }).isDisabled(), true);
    await selectEmployee('7');
    await waitForReference('8.0日');
    assert.deepEqual(await page.evaluate(() => window.writes), []);

    await page.getByLabel('支給日数', { exact: true }).fill('16');
    await page.getByLabel('繰越日数', { exact: true }).fill('5');
    const save = page.getByRole('button', { name: '有給残数を保存', exact: true });
    await save.click();
    await page.getByText('支給日数と繰越日数の合計は20日以下にしてください。', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.writes), []);
    await page.getByLabel('繰越日数', { exact: true }).fill('3.5');
    await save.click();
    await page.getByText(/の有給残数を保存しました。/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.writes[0]), {
      p_employee_id: 7, p_fiscal_year: 2027, p_granted_days: 16, p_carried_days: 3.5,
      p_imported_used_days: 0, p_adjustment_days: 0, p_base_date: null
    });
    await page.getByText('現在残数', { exact: true }).click();
    await page.locator('#balanceList').getByText('残 19.5日', { exact: true }).waitFor();
    await waitForReference('8.0日');
    if (width === 320) {
      await selectYear('2026');
      await waitForReference('9.0日');
      await save.click();
      await page.getByText('登録できませんでした。入力値または権限を確認してください。', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.balances.find(row => row.fiscal_year === 2026).remaining_days), 8);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('PASS: 320px/1280px, top migration notice retained, reference warning removed, employee/year changes, zero/missing, manual carry, 20-day limit, save/refresh and mocked pending guard');
} finally {
  await browser.close();
}
