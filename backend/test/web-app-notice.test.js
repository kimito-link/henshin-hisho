// Web 版（web-app/）の「やること」の件数と、お知らせの許可の流れ。依存なし（画面は最小の作り物）。
// 赤のときに見る正本: 件数 = web-app/app.js の actionableItemCount / 許可 = web-app/notice-settings.js / 控え = web-app/sw.js
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// 引数があればそのフォルダの版を見る（no-regression が直す前と後で同じ動きかを比べるときに渡す）
const root = process.argv[2] ? pathToFileURL(`${process.argv[2]}/`) : new URL('../../', import.meta.url);
const fileUrl = (path) => new URL(`web-app/${path}`, root);
const read = (path) => readFileSync(fileUrl(path), 'utf8');
const { createNoticeSettings } = await import(fileUrl('notice-settings.js'));
const app = read('app.js');

let pass = 0;
let fail = 0;

async function test(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`ok - ${name}`);
  } catch (err) {
    fail += 1;
    console.error(`not ok - ${name}: ${err.message}`);
  }
}

function element() {
  const classes = new Set();
  const handlers = {};
  return {
    textContent: '', checked: false, disabled: false,
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), contains: (name) => classes.has(name) },
    addEventListener: (type, handler) => { handlers[type] = handler; },
    fire: (type) => handlers[type]()
  };
}

function setup({ permission, answer = permission, ready = 'ok', on = false }) {
  const els = { panel: element(), toggle: element(), status: element() };
  const log = { asked: 0, registered: 0 };
  const settings = createNoticeSettings({ els, device: {
    native: false, mobile: true, canOpenSettings: false,
    available: () => true,
    ready: async () => ready,
    check: async () => ({ status: permission }),
    request: async () => { log.asked += 1; permission = answer; return { status: answer }; },
    isOn: async () => on,
    register: async () => { log.registered += 1; return ready; },
    unregister: async () => {}
  } });
  const turnOn = async () => { els.toggle.checked = true; await els.toggle.fire('change'); };
  return { els, log, settings, turnOn };
}

await test('件数は返事や確認がまだのものだけ（送信ずみ・無視候補・FYI は数えない）', () => {
  const source = app.match(/function actionableItemCount\(\) \{[\s\S]*?\n\}/)[0];
  const item = (id, status) => ({ id, status });
  const state = {
    items: [item('reply', 'triaged'), item('check', 'needs_human_review'), item('sent', 'sent'), item('ad', 'triaged'), item('info', 'triaged')],
    buckets: { ignore: [item('ad')], fyi: [item('info')] }
  };
  assert.equal(new Function('state', `${source}; return actionableItemCount();`)(state), 2);
});

await test('許可の前は開いただけでは聞かず、断られたらオフに戻して設定への行き方を出す', async () => {
  const { els, log, settings, turnOn } = setup({ permission: 'default', answer: 'denied' });
  await settings.refresh();
  assert.equal(log.asked, 0);
  await turnOn();
  assert.equal(log.asked, 1);
  assert.equal(els.toggle.checked, false);
  assert.equal(log.registered, 0);
  assert.match(els.status.textContent, /オンにできませんでした.*設定/);
});

await test('前に断られていたら、押しても確認を出し直さない', async () => {
  const { els, log, settings, turnOn } = setup({ permission: 'denied' });
  await settings.refresh();
  assert.match(els.status.textContent, /前に通知が許可されなかった/);
  await turnOn();
  assert.equal(log.asked, 0);
});

await test('許可したら登録してオンのまま', async () => {
  const { els, log, turnOn } = setup({ permission: 'default', answer: 'granted' });
  await turnOn();
  assert.equal(els.toggle.checked, true);
  assert.equal(log.registered, 1);
  assert.match(els.status.textContent, /お知らせが届きます/);
});

await test('配信がまだのあいだは、届かないと先に書いてオンにさせない', async () => {
  const { els, log, settings } = setup({ permission: 'default', ready: 'delivery-pending' });
  await settings.refresh();
  assert.equal(els.toggle.disabled, true);
  assert.equal(log.asked, 0);
  assert.match(els.status.textContent, /準備中.*まだ届きません/);
});

await test('配信がまだでも、すでにオンの端末はオフにできる（オフにした後は準備中に戻る）', async () => {
  const { els, settings } = setup({ permission: 'granted', ready: 'delivery-pending', on: true });
  await settings.refresh();
  assert.deepEqual([els.toggle.checked, els.toggle.disabled], [true, false]);
  assert.match(els.status.textContent, /まだ届きません/);
  els.toggle.checked = false;
  await els.toggle.fire('change');
  assert.deepEqual([els.toggle.checked, els.toggle.disabled], [false, true]);
});

await test('app.js が読むファイルは sw.js の控えに全部入っている（抜けるとオフラインで開かない）', () => {
  const shell = read('sw.js');
  const imports = [...app.matchAll(/(?:from |import\()'(\.\/[^']+)'/g)].map((match) => match[1]);
  assert.ok(imports.length >= 2);
  for (const file of imports) assert.ok(shell.includes(`'${file}'`), `${file} が sw.js に無い`);
});

console.log(`\nweb-app-notice.test: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
