/* Unified 1920x1080 aspect-ratio scaling, safe-area framing, Fullscreen API,
   and portrait orientation guidance. No game/save state is modified. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.mount(root);
})(typeof window !== 'undefined' ? window : this, () => {
  'use strict';

  const design = { width: 1280, height: 720 };

  const ICON_ENTER = '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>';
  const ICON_EXIT = '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>';

  const phoneZoomEligible = v =>
    v.coarse &&
    v.width > v.height &&
    Math.min(v.screenWidth, v.screenHeight) <= 600 &&
    Math.max(v.screenWidth, v.screenHeight) <= 1400;

  function geometry(width, height, zoom = 1, safe = { top: 0, right: 0, bottom: 0, left: 0 }) {
    const availW = Math.max(1, width - safe.left - safe.right);
    const availH = Math.max(1, height - safe.top - safe.bottom);
    const fit = Math.min(availW / design.width, availH / design.height);
    const scale = fit * zoom;
    const w = design.width * scale;
    const h = design.height * scale;
    const left = safe.left + Math.max(0, (availW - w) / 2);
    const top = safe.top + Math.max(0, (availH - h) / 2);
    return {
      fit,
      scale,
      width: w,
      height: h,
      left,
      top,
      surfaceWidth: Math.max(width, left + w + safe.right),
      surfaceHeight: Math.max(height, top + h + safe.bottom),
      availW,
      availH,
    };
  }

  function getFullscreenElement(doc) {
    return (
      doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement ||
      null
    );
  }

  function isFullscreenSupported(doc) {
    const el = doc.documentElement;
    if (!el) return false;
    const canEnter = !!(
      el.requestFullscreen ||
      el.webkitRequestFullscreen ||
      el.mozRequestFullScreen ||
      el.msRequestFullscreen
    );
    const enabled =
      doc.fullscreenEnabled ??
      doc.webkitFullscreenEnabled ??
      doc.mozFullScreenEnabled ??
      doc.msFullscreenEnabled ??
      true;
    return canEnter && enabled !== false;
  }

  function isStandaloneMode(win) {
    return !!(
      win.navigator?.standalone === true ||
      win.matchMedia?.('(display-mode: standalone)')?.matches ||
      win.matchMedia?.('(display-mode: fullscreen)')?.matches
    );
  }

  function isIosDevice(win) {
    const ua = win.navigator?.userAgent || '';
    const platform = win.navigator?.platform || '';
    const maxTouch = win.navigator?.maxTouchPoints || 0;
    return /iP(hone|od|ad)/.test(ua) || (platform === 'MacIntel' && maxTouch > 1);
  }

  function isSmartphoneDevice(win) {
    const coarse = !!win.matchMedia?.('(pointer:coarse)')?.matches;
    const ua = win.navigator?.userAgent || '';
    const shortEdge = Math.min(
      win.screen?.width || win.innerWidth || 0,
      win.screen?.height || win.innerHeight || 0
    );
    if (/iPhone|iPod|Android.*Mobile|Windows Phone|Mobile Safari/i.test(ua)) return true;
    return coarse && shortEdge > 0 && shortEdge <= 650;
  }

  function shouldHideFullscreenUi({ standalone, smartphone, supported }) {
    // Smartphone PWA: always hide fullscreen toggle (plays fullscreen/standalone by default).
    // PC Browser, PC PWA (when supported), Smartphone Browser: preserve fullscreen toggle.
    if (standalone && smartphone) return true;
    if (standalone && !supported) return true;
    return false;
  }

  function tryLockLandscape(win) {
    try {
      const orient = win.screen?.orientation;
      if (orient && typeof orient.lock === 'function') {
        const res = orient.lock('landscape');
        if (res && typeof res.catch === 'function') res.catch(() => {});
      }
    } catch (_) {}
  }

  function mount(win) {
    const doc = win.document;
    const frame = doc.getElementById('game-frame');
    const viewport = doc.getElementById('canvas-viewport');
    const surface = doc.getElementById('canvas-surface');
    const holder = doc.getElementById('canvas-holder');
    const tools = doc.getElementById('canvas-tools');
    const probe = doc.getElementById('safe-area-probe');
    const fsBtn = doc.getElementById('fullscreen-btn');
    const fsIcon = doc.getElementById('fullscreen-icon');
    const fsLabel = doc.getElementById('fullscreen-label');
    const toast = doc.getElementById('fullscreen-toast');
    const toastText = doc.getElementById('fullscreen-toast-text');
    const toastClose = doc.getElementById('fullscreen-toast-close');
    const orientPrompt = doc.getElementById('orientation-prompt');
    const orientDismiss = doc.getElementById('orientation-dismiss');

    let zoom = 1;
    let g = null;
    let phoneZoom = false;
    let gesture = null;
    let raf = 0;
    let isTitleScreen = true;
    let portraitDismissed = false;
    let toastTimer = 0;
    let lastMenuOffset = 0;

    const query = new URLSearchParams(win.location.search);
    const preview = query.get('canvas-preview');
    const previewSize = /^\d{3,4}x\d{3,4}$/.test(preview || '')
      ? preview.split('x').map(Number)
      : null;
    query.delete('canvas-preview');
    frame.src =
      'desktop-game.html?ui=115' +
      (query.size ? '&' + query.toString() : '') +
      win.location.hash;

    function readSafeArea() {
      if (!probe) return { top: 0, right: 0, bottom: 0, left: 0 };
      const cs = win.getComputedStyle(probe);
      return {
        top: parseFloat(cs.paddingTop) || 0,
        right: parseFloat(cs.paddingRight) || 0,
        bottom: parseFloat(cs.paddingBottom) || 0,
        left: parseFloat(cs.paddingLeft) || 0,
      };
    }

    function showToast(message, duration = 6500) {
      if (!toast || !toastText) return;
      toastText.textContent = message;
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = win.setTimeout(() => {
        toast.hidden = true;
      }, duration);
    }

    if (toastClose) {
      toastClose.onclick = () => {
        clearTimeout(toastTimer);
        toast.hidden = true;
      };
    }

    function currentDisplayFlags() {
      const standalone = isStandaloneMode(win);
      const smartphone = isSmartphoneDevice(win);
      const supported = isFullscreenSupported(doc);
      const isSmartphonePwa = standalone && smartphone;
      const hideFullscreenUi = shouldHideFullscreenUi({ standalone, smartphone, supported });
      return { standalone, smartphone, supported, isSmartphonePwa, hideFullscreenUi };
    }

    function notifyIframe() {
      const fsActive = !!getFullscreenElement(doc);
      const flags = currentDisplayFlags();
      try {
        frame.contentWindow?.postMessage(
          {
            type: 'whole-canvas-mode',
            active: phoneZoom,
            unified: true,
            scale: g ? g.scale : 1,
          },
          win.location.origin
        );
        frame.contentWindow?.postMessage(
          {
            type: 'orbital-fs-state',
            isFullscreen: fsActive,
            supported: flags.supported,
            standalone: flags.standalone,
            smartphone: flags.smartphone,
            isSmartphonePwa: flags.isSmartphonePwa,
            hideFullscreenUi: flags.hideFullscreenUi,
            ios: isIosDevice(win),
            menuOffset: lastMenuOffset,
          },
          win.location.origin
        );
      } catch (_) {}
    }

    function updateFullscreenButtonVisual() {
      if (!fsBtn) return;
      const fsActive = !!getFullscreenElement(doc);
      const flags = currentDisplayFlags();
      doc.documentElement.toggleAttribute('data-pwa-mode', flags.standalone);
      doc.documentElement.toggleAttribute('data-smartphone-pwa', flags.isSmartphonePwa);
      if (!isTitleScreen || flags.hideFullscreenUi) {
        fsBtn.hidden = true;
        return;
      }
      fsBtn.hidden = false;
      fsBtn.classList.toggle('is-fullscreen', fsActive);
      fsBtn.setAttribute('aria-pressed', String(fsActive));
      fsBtn.setAttribute(
        'aria-label',
        fsActive ? '全画面表示を解除' : '全画面表示に切り替え'
      );
      if (fsLabel) fsLabel.textContent = fsActive ? 'EXIT FULLSCREEN' : 'FULLSCREEN';
      if (fsIcon) fsIcon.innerHTML = fsActive ? ICON_EXIT : ICON_ENTER;
    }

    function positionFullscreenButton(vw, vh, safe, geom) {
      if (!fsBtn || fsBtn.hidden) {
        lastMenuOffset = 0;
        return;
      }
      const btnRect = fsBtn.getBoundingClientRect();
      const btnW = btnRect.width || 168;
      const btnH = btnRect.height || 44;
      const pad = isTitleScreen ? 14 : 10;

      const stageRight = geom.left + geom.width;
      const stageTop = geom.top;

      const letterboxAbove = stageTop - safe.top;
      let topPx;
      if (letterboxAbove >= btnH + 16) {
        topPx = safe.top + 12;
      } else {
        topPx = Math.max(safe.top + pad, stageTop + pad);
      }

      const rightFromStage = vw - stageRight + pad;
      const rightPx = Math.max(safe.right + 10, Math.min(vw - btnW - safe.left - 8, rightFromStage));

      fsBtn.style.top = Math.round(topPx) + 'px';
      fsBtn.style.right = Math.round(rightPx) + 'px';

      const finalRight = vw - rightPx;
      const finalLeft = finalRight - btnW;
      const finalBottom = topPx + btnH;
      const overlapsStageTop =
        finalBottom > stageTop + 2 &&
        topPx < stageTop + 120 * geom.scale &&
        finalLeft < stageRight;

      if (overlapsStageTop && geom.scale > 0) {
        const coveredFromStageRightPx = Math.max(0, stageRight - finalLeft) + 10;
        lastMenuOffset = Math.min(540, Math.ceil(coveredFromStageRightPx / geom.scale));
      } else {
        lastMenuOffset = 0;
      }
    }

    function updateOrientationPrompt(vw, vh, coarse) {
      if (!orientPrompt) return;
      const isPortrait = vh > vw * 1.05;
      const isHandheld = coarse || isSmartphoneDevice(win) || Math.min(vw, vh) <= 680;
      if (!isPortrait) {
        portraitDismissed = false;
        orientPrompt.hidden = true;
        return;
      }
      orientPrompt.hidden = !(isHandheld && !portraitDismissed);
    }

    if (orientDismiss) {
      orientDismiss.onclick = () => {
        portraitDismissed = true;
        orientPrompt.hidden = true;
      };
    }

    // In Smartphone PWA mode, safely request landscape lock where supported (no-op on iOS)
    if (isStandaloneMode(win) && isSmartphoneDevice(win)) {
      tryLockLandscape(win);
      const lockOnce = () => {
        tryLockLandscape(win);
        doc.removeEventListener('pointerdown', lockOnce);
      };
      doc.addEventListener('pointerdown', lockOnce, { passive: true });
    }

    async function toggleFullscreen() {
      const fsActive = !!getFullscreenElement(doc);
      try {
        if (fsActive) {
          const exit =
            doc.exitFullscreen ||
            doc.webkitExitFullscreen ||
            doc.mozCancelFullScreen ||
            doc.msExitFullscreen;
          if (exit) await exit.call(doc);
          return;
        }
        if (!isFullscreenSupported(doc)) {
          if (isIosDevice(win)) {
            showToast(
              'iPhone / iPad の Safari では、共有ボタン →「ホーム画面に追加」から起動するとアドレスバーなしの大画面でプレイできます。このまま通常表示でもプレイできます。',
              8000
            );
          } else {
            showToast(
              'お使いのブラウザーまたは表示環境では全画面表示を利用できません。このまま通常表示でプレイできます。'
            );
          }
          return;
        }
        const target = doc.documentElement;
        const enter =
          target.requestFullscreen ||
          target.webkitRequestFullscreen ||
          target.mozRequestFullScreen ||
          target.msRequestFullscreen;
        if (!enter) {
          showToast('全画面表示を開始できませんでした。このまま通常表示でプレイできます。');
          return;
        }
        try {
          await enter.call(target, { navigationUI: 'hide' });
        } catch (_optErr) {
          await enter.call(target);
        }
      } catch (_err) {
        if (isIosDevice(win)) {
          showToast(
            '全画面表示に切り替えられませんでした。ホーム画面に追加して起動すると大画面でプレイできます。'
          );
        } else {
          showToast(
            'このブラウザーまたは埋め込み環境では全画面表示が制限されています。このまま通常表示でプレイできます。'
          );
        }
      } finally {
        updateFullscreenButtonVisual();
        schedule();
      }
    }

    if (fsBtn) {
      fsBtn.addEventListener('click', toggleFullscreen);
    }

    function paint(anchor) {
      const vv = win.visualViewport;
      const vw = previewSize
        ? previewSize[0]
        : Math.round(vv?.width || doc.documentElement.clientWidth || win.innerWidth);
      const vh = previewSize
        ? previewSize[1]
        : Math.round(vv?.height || doc.documentElement.clientHeight || win.innerHeight);

      const safe = previewSize
        ? { top: 0, right: 0, bottom: 0, left: 0 }
        : readSafeArea();
      const coarse = !!win.matchMedia?.('(pointer:coarse)')?.matches;

      const nextPhoneZoom =
        !previewSize &&
        phoneZoomEligible({
          width: vw,
          height: vh,
          coarse,
          screenWidth: win.screen.width,
          screenHeight: win.screen.height,
        });

      if (nextPhoneZoom !== phoneZoom) {
        phoneZoom = nextPhoneZoom;
        if (!phoneZoom) zoom = 1;
      }

      doc.documentElement.toggleAttribute('data-whole-canvas', true);
      doc.documentElement.toggleAttribute('data-phone-zoom', phoneZoom);

      if (previewSize) {
        const hostW = doc.documentElement.clientWidth;
        const hostH = doc.documentElement.clientHeight;
        Object.assign(viewport.style, {
          left: Math.max(0, (hostW - vw) / 2) + 'px',
          top: Math.max(0, (hostH - vh) / 2) + 'px',
          width: vw + 'px',
          height: vh + 'px',
        });
      } else {
        Object.assign(viewport.style, {
          left: '0px',
          top: '0px',
          width: vw + 'px',
          height: vh + 'px',
        });
      }

      g = geometry(vw, vh, zoom, safe);

      viewport.classList.toggle('is-zoomed', zoom > 1.001);
      Object.assign(surface.style, {
        width: Math.ceil(g.surfaceWidth) + 'px',
        height: Math.ceil(g.surfaceHeight) + 'px',
      });
      Object.assign(holder.style, {
        left: Math.round(g.left) + 'px',
        top: Math.round(g.top) + 'px',
        width: Math.round(g.width) + 'px',
        height: Math.round(g.height) + 'px',
      });
      Object.assign(frame.style, {
        width: design.width + 'px',
        height: design.height + 'px',
        zoom: '',
        transform: `scale(${g.scale})`,
      });

      if (tools) {
        tools.hidden = !phoneZoom;
        const ratioEl = doc.getElementById('canvas-ratio');
        if (ratioEl) ratioEl.textContent = Math.round(zoom * 100) + '%';
      }

      updateFullscreenButtonVisual();
      positionFullscreenButton(vw, vh, safe, g);
      updateOrientationPrompt(vw, vh, coarse);

      if (anchor) {
        viewport.scrollLeft = anchor.x * g.scale + g.left - anchor.screenX;
        viewport.scrollTop = anchor.y * g.scale + g.top - anchor.screenY;
      } else if (zoom === 1) {
        viewport.scrollLeft = 0;
        viewport.scrollTop = 0;
      }

      notifyIframe();
    }

    function changeZoom(value) {
      if (!g) return;
      const rect = viewport.getBoundingClientRect();
      const anchor = {
        x: (viewport.scrollLeft + rect.width / 2 - g.left) / g.scale,
        y: (viewport.scrollTop + rect.height / 2 - g.top) / g.scale,
        screenX: rect.width / 2,
        screenY: rect.height / 2,
      };
      zoom = Math.max(1, Math.min(5, value));
      paint(anchor);
    }

    const plusBtn = doc.getElementById('canvas-plus');
    const minusBtn = doc.getElementById('canvas-minus');
    const resetBtn = doc.getElementById('canvas-reset');
    if (plusBtn) plusBtn.onclick = () => changeZoom(zoom * 1.35);
    if (minusBtn) minusBtn.onclick = () => changeZoom(zoom / 1.35);
    if (resetBtn) resetBtn.onclick = () => { zoom = 1; paint(); };

    frame.addEventListener('load', () => {
      paint();
    });

    win.addEventListener('message', e => {
      if (e.source !== frame.contentWindow || e.origin !== win.location.origin) return;
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'orbital-screen-state') {
        isTitleScreen = d.isTitle === true;
        doc.documentElement.setAttribute('data-title-screen', String(isTitleScreen));
        schedule();
        return;
      }
      if (d.type === 'orbital-toggle-fullscreen') {
        toggleFullscreen();
        return;
      }
      if (d.type === 'orbital-request-fs-sync') {
        notifyIframe();
        return;
      }
      if (!phoneZoom || !g) return;
      if (d.type === 'whole-canvas-pinch-start' && [d.x, d.y].every(Number.isFinite)) {
        gesture = {
          zoom,
          x: d.x,
          y: d.y,
          screenX: d.x * g.scale + g.left - viewport.scrollLeft,
          screenY: d.y * g.scale + g.top - viewport.scrollTop,
        };
      } else if (
        d.type === 'whole-canvas-pinch' &&
        gesture &&
        [d.ratio, d.dx, d.dy].every(Number.isFinite)
      ) {
        zoom = Math.max(1, Math.min(5, gesture.zoom * d.ratio));
        paint({
          x: gesture.x,
          y: gesture.y,
          screenX: gesture.screenX + d.dx,
          screenY: gesture.screenY + d.dy,
        });
      } else if (d.type === 'whole-canvas-pinch-end') {
        gesture = null;
      }
    });

    function schedule() {
      if ((win.visualViewport?.scale || 1) > 1.01) return;
      if (!raf) {
        raf = win.requestAnimationFrame(() => {
          raf = 0;
          paint();
        });
      }
    }

    function scheduleSettled() {
      schedule();
      win.setTimeout(schedule, 140);
      win.setTimeout(schedule, 360);
    }

    win.addEventListener('resize', schedule, { passive: true });
    win.addEventListener('orientationchange', scheduleSettled, { passive: true });
    win.screen?.orientation?.addEventListener?.('change', scheduleSettled);
    win.visualViewport?.addEventListener('resize', schedule, { passive: true });
    win.visualViewport?.addEventListener('scroll', schedule, { passive: true });

    ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach(
      ev => doc.addEventListener(ev, scheduleSettled)
    );

    ['(display-mode: standalone)', '(display-mode: fullscreen)'].forEach(mqStr => {
      try {
        win.matchMedia(mqStr).addEventListener?.('change', scheduleSettled);
      } catch (_) {}
    });

    paint();
    return { paint, toggleFullscreen };
  }

  return {
    design,
    eligible: phoneZoomEligible,
    geometry,
    isStandaloneMode,
    isSmartphoneDevice,
    shouldHideFullscreenUi,
    mount,
  };
});
