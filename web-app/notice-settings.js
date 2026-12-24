// notice-settings.js — 設定の「お知らせ」のスイッチ（許可の前・断られた後・オン・準備中の見せ方と、登録・解除）。
// 許可の流れの判定は notice-core.js（キット web-ios-android templates/notice-bell/notice-core.mjs の写し。中身は変えない）。
// 写しの拡張子だけ .js にしている: .mjs を JavaScript として配らないサーバーでは、画面ごと動かなくなるため。
import { NOTICE_LABEL, normalizePermission, onNoticeSwitch, settingsGuide } from './notice-core.js';

const NATIVE_ON_KEY = 'hh_notice_on';

/** 断られた後の案内。このスイッチは入れたアプリの中にだけ出るので、アドレス欄を指す文（platform: 'web'）は使わない。 */
export function deniedGuide({ native, mobile, canOpenSettings }) {
  if (native || mobile) return settingsGuide({ platform: 'native', canOpenSettings });
  return `${NOTICE_LABEL}を受け取るには、このウィンドウの右上の「︙」→「アプリ情報」→「設定」で、通知を許可してください。`;
}

/**
 * @param {object} p
 * @param {{ panel: Element, toggle: HTMLInputElement, status: Element }} p.els
 * @param {object} p.device  本体とのやりとり（webNoticeDevice / nativeNoticeDevice）
 */
export function createNoticeSettings({ els, device }) {
  let busy = false;
  let deliverable = true; // サーバーからまだ送れないあいだは、新しくオンにさせない（許可だけ求めて届かない、を作らない）

  function show(text, warn = false) {
    els.status.textContent = text;
    els.status.classList.toggle('is-warn', warn);
  }
  const guide = () => deniedGuide(device);

  /** 今の状態を読み直して描く（設定を開いたとき・本体の設定から戻ったとき）。 */
  async function refresh() {
    if (busy) return;
    const available = device.available();
    els.panel.classList.toggle('is-hidden', !available);
    if (!available) return;
    let ready = 'ok';
    let permission = 'ask';
    let on = false;
    try {
      ready = await device.ready();
      permission = normalizePermission((await device.check())?.status);
      on = permission === 'granted' && await device.isOn();
    } catch { /* 読めないときは「まだ」として出し、押したときにもう一度確かめる */ }
    if (busy) return;
    deliverable = ready === 'ok';
    if (ready === 'not-configured') on = false;
    els.toggle.checked = on;
    els.toggle.disabled = !deliverable && !on; // すでにオンの端末は、オフにだけできる
    if (els.toggle.disabled) show(`${NOTICE_LABEL}は準備中で、今はまだ届きません。使えるようになると、ここでオンにできます。`);
    else if (permission === 'denied') show(`前に通知が許可されなかったため、オフになっています。${guide()}`, true);
    else if (on) show(onText(ready));
    else if (permission === 'granted') show(`オンにすると、この端末で${NOTICE_LABEL}を受け取ります。`);
    else show('オンにすると、この端末から確認が出ます。「許可」を選んでください。');
  }

  const onText = (ready) => (ready === 'delivery-pending'
    ? 'オンになっていますが、配信の準備中のため、今はまだ届きません。準備ができしだい、この端末に届きます。'
    : `オンになっています。この端末に${NOTICE_LABEL}が届きます。`);

  async function change(turnedOn) {
    if (busy) return;
    busy = true;
    els.toggle.disabled = true;
    let value = false;
    try {
      if (!turnedOn) {
        value = true; // 解除に失敗したらオンのまま
        await device.unregister();
        value = false;
        show('オフにしました。');
        return;
      }
      const result = await onNoticeSwitch({
        turnedOn, check: device.check, request: device.request, openSettings: device.openSettings || null
      });
      if (result.action === 'error') throw new Error('permission_check_failed');
      if (!result.value) {
        const now = normalizePermission((await device.check())?.status);
        if (now === 'ask') show('許可の確認が閉じられたため、オフのままです。もう一度オンにすると、確認が出ます。', true);
        else show(`通知が許可されていないため、オンにできませんでした。${guide()}`, true);
        return;
      }
      show('登録しています。');
      const ready = await device.register();
      value = true;
      show(onText(ready));
    } catch {
      show(turnedOn
        ? 'オンにできませんでした。時間をおいてもう一度お試しください。'
        : 'オフにできませんでした。時間をおいてもう一度お試しください。', true);
    } finally {
      els.toggle.checked = value;
      els.toggle.disabled = !deliverable && !value;
      busy = false;
    }
  }

  els.toggle.addEventListener('change', () => change(els.toggle.checked));
  return { refresh };
}

function urlBase64ToUint8Array(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const raw = window.atob((value + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** ホーム画面などに入れた Web 版（Android の殻もこれ）。 */
export function webNoticeDevice(api) {
  let config = null;
  const loadConfig = async () => {
    config = config || (await api('/push/config')).push || {};
    return config;
  };
  const readyOf = (c) => {
    if (!c.vapidPublicKey) return 'not-configured';
    return /not_implemented/.test(c.delivery || '') ? 'delivery-pending' : 'ok';
  };
  const subscription = async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration ? await registration.pushManager.getSubscription() : null;
  };
  return {
    native: false,
    mobile: /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent),
    canOpenSettings: false,
    available: () => (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true)
      && 'PushManager' in window && 'serviceWorker' in navigator && 'Notification' in window,
    ready: async () => readyOf(await loadConfig()),
    check: async () => ({ status: Notification.permission }),
    request: async () => ({ status: await Notification.requestPermission() }),
    isOn: async () => Boolean(await subscription()),
    register: async () => {
      const c = await loadConfig();
      if (!c.vapidPublicKey) throw new Error('push_not_configured');
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(c.vapidPublicKey)
      });
      await api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
      return readyOf(c);
    },
    unregister: async () => {
      await api('/push/unsubscribe', { method: 'POST', body: {} });
      await (await subscription())?.unsubscribe();
    }
  };
}

/** Capacitor の殻（iOS）。本体の設定は capacitor-native-settings が入っていれば開き、無ければ手順の一文を出す。 */
export function nativeNoticeDevice(api, plugins) {
  const push = plugins.PushNotifications;
  const settings = plugins.NativeSettings;
  const register = () => new Promise((resolve, reject) => {
    const handles = [];
    const done = (finish, value) => {
      handles.forEach((h) => h?.remove?.());
      finish(value);
    };
    (async () => {
      handles.push(await push.addListener('registration', (token) => {
        api('/push/subscribe', { method: 'POST', body: { platform: 'ios-apns', token: token.value, environment: 'production' } })
          .then(() => done(resolve), (error) => done(reject, error));
      }));
      handles.push(await push.addListener('registrationError', (error) => done(reject, error)));
      await push.register();
    })().catch((error) => done(reject, error));
  });
  const ready = async () => (/not_implemented/.test((await api('/push/config')).push?.delivery || '') ? 'delivery-pending' : 'ok');
  return {
    native: true,
    mobile: true,
    canOpenSettings: Boolean(settings?.open),
    openSettings: settings?.open ? () => settings.open({ optionAndroid: 'app_notification', optionIOS: 'app' }) : null,
    available: () => true,
    ready,
    check: async () => ({ status: (await push.checkPermissions()).receive }),
    request: async () => ({ status: (await push.requestPermissions()).receive }),
    isOn: async () => localStorage.getItem(NATIVE_ON_KEY) === '1',
    register: async () => {
      await register();
      localStorage.setItem(NATIVE_ON_KEY, '1');
      return await ready().catch(() => 'delivery-pending');
    },
    unregister: async () => {
      await api('/push/unsubscribe', { method: 'POST', body: {} });
      localStorage.removeItem(NATIVE_ON_KEY);
    }
  };
}
