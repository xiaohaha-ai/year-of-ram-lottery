'use strict';
// One WeChat configuration per document. Each activity route opens its own document in WeChat.
(() => {
  const status = document.documentElement.dataset;
  function update(value) {
    status.wechatSdk = value;
    document.dispatchEvent(new Event('wechat-sdk-status'));
  }
  function loadSdk() {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://res.wx.qq.com/open/js/jweixin-1.6.0.js';
      script.onload = () => window.wx ? resolve(window.wx) : reject(Error('sdk'));
      script.onerror = () => reject(Error('network'));
      document.head.appendChild(script);
    });
  }
  function configure(wx, settings) {
    return new Promise((resolve, reject) => {
      // The official SDK may invoke ready callbacks after an error. Settle the error first.
      wx.error(() => reject(Error('config')));
      wx.ready(resolve);
      wx.config({...settings, debug: false, jsApiList: ['checkJsApi']});
    });
  }
  async function start() {
    const url = location.href.split('#')[0];
    update('pending');
    const timer = setTimeout(() => update('failed'), 18000);
    try {
      const [sdk, settings] = await Promise.all([loadSdk(), api('wechat/js-sdk-config', {url})]);
      await configure(sdk, settings);
      update('ready');
    } catch {
      update('failed');
    } finally {
      clearTimeout(timer);
    }
  }
  document.addEventListener('wechat-authenticated', start, {once: true});
})();
