/* ORBITAL SALVAGE PWA Manager
 * - Registers ./sw.js strictly within ./ scope with updateViaCache: 'none'
 * - Handles install prompt (beforeinstallprompt) + iOS / fallback install guidance modal
 * - Detects updates automatically and applies them ONLY at safe states (Title / End / user confirmation)
 * - Never clears localStorage save data or interrupts active gameplay
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.orbitalPwa = api.mount(root);
})(typeof window !== 'undefined' ? window : this, () => {
  'use strict';

  function detectPwaMode(win) {
    return !!(
      win.navigator?.standalone === true ||
      win.matchMedia?.('(display-mode: standalone)')?.matches ||
      win.matchMedia?.('(display-mode: fullscreen)')?.matches
    );
  }

  function detectIos(win) {
    const ua = win.navigator?.userAgent || '';
    const platform = win.navigator?.platform || '';
    const maxTouch = win.navigator?.maxTouchPoints || 0;
    return /iP(hone|od|ad)/.test(ua) || (platform === 'MacIntel' && maxTouch > 1);
  }

  function detectSmartphone(win) {
    const coarse = !!win.matchMedia?.('(pointer:coarse)')?.matches;
    const ua = win.navigator?.userAgent || '';
    const shortEdge = Math.min(
      win.screen?.width || win.innerWidth || 0,
      win.screen?.height || win.innerHeight || 0
    );
    if (/iPhone|iPod|Android.*Mobile|Windows Phone|Mobile Safari/i.test(ua)) return true;
    return coarse && shortEdge > 0 && shortEdge <= 650;
  }

  function mount(win) {
    const doc = win.document;
    const frame = doc.getElementById('game-frame');
    const updateBanner = doc.getElementById('pwa-update-banner');
    const updateApplyBtn = doc.getElementById('pwa-update-apply');
    const updateLaterBtn = doc.getElementById('pwa-update-later');
    const installModal = doc.getElementById('pwa-install-modal');
    const installModalTitle = doc.getElementById('pwa-install-title');
    const installModalBody = doc.getElementById('pwa-install-body');
    const installModalClose = doc.getElementById('pwa-install-close');
    const toast = doc.getElementById('fullscreen-toast');
    const toastText = doc.getElementById('fullscreen-toast-text');

    let deferredPrompt = null;
    let registration = null;
    let waitingWorker = null;
    let updateReady = false;
    let updateDismissed = false;
    let notifiedGameplayUpdate = false;
    let offlineReady = false;
    let cacheProgress = null;
    let isTitleScreen = true;
    let isSafeScreen = true;
    let reloading = false;
    let lastUpdateCheck = 0;
    let toastTimer = 0;

    function isPwa() {
      return detectPwaMode(win);
    }

    function showNotice(message, duration = 5500) {
      if (!toast || !toastText) return;
      toastText.textContent = message;
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = win.setTimeout(() => {
        toast.hidden = true;
      }, duration);
    }

    function getState() {
      const pwa = isPwa();
      const ios = detectIos(win);
      const smartphone = detectSmartphone(win);
      return {
        isPwa: pwa,
        isIos: ios,
        isSmartphone: smartphone,
        isSmartphonePwa: pwa && smartphone,
        canPromptInstall: !!deferredPrompt && !pwa,
        showInstallButton: !pwa,
        updateReady,
        offlineReady,
        cacheProgress,
        isOnline: win.navigator?.onLine !== false,
      };
    }

    function broadcastState() {
      const state = getState();
      doc.documentElement.toggleAttribute('data-pwa-mode', state.isPwa);
      doc.documentElement.toggleAttribute('data-smartphone-pwa', state.isSmartphonePwa);
      doc.documentElement.toggleAttribute('data-offline', !state.isOnline);
      try {
        frame?.contentWindow?.postMessage(
          { type: 'orbital-pwa-state', ...state },
          win.location.origin
        );
      } catch (_) {}
    }

    function renderUpdateBanner() {
      if (!updateBanner) return;
      // Show update banner only on safe screens (Title / Ending) unless dismissed
      updateBanner.hidden = !(updateReady && isSafeScreen && !updateDismissed);
    }

    function markUpdateReady(worker) {
      if (!worker) return;
      waitingWorker = worker;
      updateReady = true;
      updateDismissed = false;
      renderUpdateBanner();
      broadcastState();
      if (!isSafeScreen && !notifiedGameplayUpdate) {
        notifiedGameplayUpdate = true;
        showNotice(
          '新しいバージョンの準備ができました。プレイはそのまま続けられます（メニューまたはタイトル画面から更新できます）。',
          6500
        );
      }
    }

    function applyUpdate() {
      const target = waitingWorker || registration?.waiting;
      if (!target) {
        if (updateBanner) updateBanner.hidden = true;
        return false;
      }
      updateDismissed = true;
      if (updateBanner) updateBanner.hidden = true;
      showNotice('新しいバージョンを適用しています…', 4000);
      try {
        target.postMessage({ type: 'SKIP_WAITING' });
        return true;
      } catch (_) {
        return false;
      }
    }

    async function checkForUpdate(force = false) {
      if (!registration || win.navigator?.onLine === false) return;
      const now = Date.now();
      if (!force && now - lastUpdateCheck < 60000) return;
      lastUpdateCheck = now;
      try {
        await registration.update();
        if (registration.waiting) {
          markUpdateReady(registration.waiting);
        }
      } catch (_) {
        // Offline or transient failure: continue safely on cached version
      }
    }

    function watchRegistration(reg) {
      registration = reg;
      if (reg.waiting) {
        markUpdateReady(reg.waiting);
      }
      if (reg.active) {
        offlineReady = true;
        broadcastState();
      }
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed') {
            if (win.navigator.serviceWorker.controller) {
              // New version finished precaching cleanly while an older version is active
              markUpdateReady(installing);
            } else {
              // First-ever installation completed
              offlineReady = true;
              cacheProgress = null;
              broadcastState();
              if (isTitleScreen) {
                showNotice('オフラインプレイの準備が完了しました。', 4200);
              }
            }
          }
        });
      });
    }

    async function registerServiceWorker() {
      if (!('serviceWorker' in win.navigator)) return;
      // Only register on http(s) secure contexts (skip file://)
      if (!/^https?:$/.test(win.location.protocol)) return;

      win.navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        // Reload cleanly only when an update activation was explicitly requested
        if (updateReady || waitingWorker) {
          reloading = true;
          win.location.reload();
        }
      });

      win.navigator.serviceWorker.addEventListener('message', event => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'orbital-sw-progress') {
          cacheProgress = { done: msg.done, total: msg.total };
          if (msg.done >= msg.total) {
            offlineReady = true;
          }
          broadcastState();
        } else if (msg.type === 'orbital-sw-activated') {
          offlineReady = true;
          cacheProgress = null;
          broadcastState();
        }
      });

      try {
        const reg = await win.navigator.serviceWorker.register('./sw.js', {
          scope: './',
          updateViaCache: 'none',
        });
        watchRegistration(reg);
        lastUpdateCheck = Date.now();
        // Trigger a silent check shortly after startup when online
        if (win.navigator.onLine !== false) {
          win.setTimeout(() => checkForUpdate(true), 2500);
        }
      } catch (_) {
        // Non-fatal: game remains fully playable as a standard browser game
      }
    }

    function openInstallGuide() {
      if (!installModal || !installModalTitle || !installModalBody) return;
      const ios = detectIos(win);
      const smartphone = detectSmartphone(win);

      if (ios) {
        installModalTitle.textContent = 'ホーム画面に追加してアプリとして起動';
        installModalBody.innerHTML =
          '<p>iPhone / iPad の Safari では、以下の手順でホーム画面にアプリとして追加できます。</p>' +
          '<ol class="pwa-install-steps">' +
          '<li>Safari の<strong>「共有」ボタン</strong>（四角から上矢印のアイコン）をタップします。</li>' +
          '<li>メニューを下にスクロールし、<strong>「ホーム画面に追加」</strong>を選択します。</li>' +
          '<li>右上の<strong>「追加」</strong>をタップすると、ホーム画面からアドレスバーなしのアプリとして起動できます。</li>' +
          '</ol>' +
          '<p class="pwa-install-note">※ Safari ブラウザ版とホーム画面アプリ版では、iOS の仕様により保存領域が分かれます。セーブを引き継ぐ場合は、ゲーム内メニュー「セーブデータの確認」から書き出し・読み込みをご利用ください。</p>';
      } else if (smartphone) {
        installModalTitle.textContent = 'アプリとしてインストール';
        installModalBody.innerHTML =
          '<p>お使いのブラウザでは直接インストール画面を開けませんでした。以下の方法をお試しください。</p>' +
          '<ol class="pwa-install-steps">' +
          '<li>Chrome / Edge などのブラウザメニュー（<strong>⋮</strong>）を開きます。</li>' +
          '<li><strong>「アプリをインストール」</strong>または<strong>「ホーム画面に追加」</strong>を選択します。</li>' +
          '</ol>' +
          '<p class="pwa-install-note">※ 非対応のブラウザやアプリ内ブラウザをご利用の場合でも、このまま通常のブラウザゲームとして最後までプレイできます。</p>';
      } else {
        installModalTitle.textContent = 'アプリとしてインストール';
        installModalBody.innerHTML =
          '<p>Chrome や Microsoft Edge などの対応ブラウザでは、デスクトップアプリとしてインストールできます。</p>' +
          '<ol class="pwa-install-steps">' +
          '<li>アドレスバー右端の<strong>インストールアイコン</strong>、またはブラウザメニューの<strong>「ORBITAL SALVAGE をインストール」</strong>を選択してください。</li>' +
          '<li>インストール後は独立したウィンドウで起動し、オフラインでもプレイできます。</li>' +
          '</ol>' +
          '<p class="pwa-install-note">※ 埋め込み表示や非対応ブラウザではインストール機能が利用できない場合がありますが、通常どおりブラウザ上でプレイできます。</p>';
      }

      installModal.hidden = false;
      installModalClose?.focus();
    }

    function closeInstallGuide() {
      if (installModal) installModal.hidden = true;
    }

    async function triggerInstall() {
      if (isPwa()) return;
      if (deferredPrompt) {
        const promptEvent = deferredPrompt;
        deferredPrompt = null;
        broadcastState();
        try {
          await promptEvent.prompt();
          const choice = await promptEvent.userChoice;
          if (choice?.outcome === 'accepted') {
            showNotice('インストールを開始しました。', 4000);
          }
        } catch (_) {
          openInstallGuide();
        }
        return;
      }
      openInstallGuide();
    }

    win.addEventListener('beforeinstallprompt', event => {
      event.preventDefault();
      deferredPrompt = event;
      broadcastState();
    });

    win.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      broadcastState();
      showNotice('ORBITAL SALVAGE をアプリとしてインストールしました。', 5000);
    });

    win.addEventListener('online', () => {
      broadcastState();
      checkForUpdate(true);
    });

    win.addEventListener('offline', () => {
      broadcastState();
      showNotice('オフライン状態です。キャッシュ済みのデータで引き続きプレイできます。', 5000);
    });

    doc.addEventListener('visibilitychange', () => {
      if (!doc.hidden && win.navigator?.onLine !== false) {
        checkForUpdate(false);
      }
    });

    // Periodic gentle background check while online (every 15 minutes)
    win.setInterval(() => {
      if (!doc.hidden && win.navigator?.onLine !== false) {
        checkForUpdate(false);
      }
    }, 15 * 60 * 1000);

    if (updateApplyBtn) {
      updateApplyBtn.addEventListener('click', applyUpdate);
    }
    if (updateLaterBtn) {
      updateLaterBtn.addEventListener('click', () => {
        updateDismissed = true;
        renderUpdateBanner();
      });
    }
    if (installModalClose) {
      installModalClose.addEventListener('click', closeInstallGuide);
    }
    if (installModal) {
      installModal.addEventListener('click', e => {
        if (e.target === installModal) closeInstallGuide();
      });
    }
    doc.addEventListener('keydown', e => {
      if (e.key === 'Escape' && installModal && !installModal.hidden) {
        closeInstallGuide();
      }
    });

    win.addEventListener('message', e => {
      if (e.source !== frame?.contentWindow || e.origin !== win.location.origin) return;
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'orbital-screen-state') {
        isTitleScreen = d.isTitle === true;
        isSafeScreen = d.isTitle === true || d.isSafeForUpdate === true;
        if (isSafeScreen) updateDismissed = false;
        renderUpdateBanner();
        return;
      }
      if (d.type === 'orbital-install-app') {
        triggerInstall();
        return;
      }
      if (d.type === 'orbital-apply-update') {
        applyUpdate();
        return;
      }
      if (d.type === 'orbital-check-update') {
        checkForUpdate(true);
        return;
      }
      if (d.type === 'orbital-request-pwa-sync') {
        broadcastState();
      }
    });

    frame?.addEventListener('load', () => {
      broadcastState();
    });

    // Listen for display-mode changes (e.g. desktop PWA launched or transitioned)
    ['(display-mode: standalone)', '(display-mode: fullscreen)'].forEach(mqStr => {
      try {
        const mq = win.matchMedia(mqStr);
        mq.addEventListener?.('change', broadcastState);
      } catch (_) {}
    });

    registerServiceWorker();
    broadcastState();

    return {
      getState,
      triggerInstall,
      applyUpdate,
      checkForUpdate,
      openInstallGuide,
    };
  }

  return { detectPwaMode, detectIos, detectSmartphone, mount };
});
