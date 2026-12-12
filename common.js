// common.js — 被 content.js 与 frame.js 共同使用的纯 DOM 工具。
(() => {
  const SRC = "ceic-auto-learn";

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function waitFor(fn, timeoutMs, intervalMs) {
    timeoutMs = timeoutMs == null ? 10000 : timeoutMs;
    intervalMs = intervalMs == null ? 500 : intervalMs;
    return new Promise((resolve) => {
      const t0 = Date.now();
      const check = () => {
        let v = null;
        try { v = fn(); } catch (e) { v = null; }
        if (v) return resolve(v);
        if (Date.now() - t0 >= timeoutMs) return resolve(null);
        setTimeout(check, intervalMs);
      };
      check();
    });
  }

  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findVideo() {
    const vids = Array.from(document.querySelectorAll("video"))
      .filter((v) => isFinite(v.duration) && v.duration > 1);
    if (!vids.length) return null;
    return vids.reduce((a, b) => (b.duration > a.duration ? b : a));
  }

  function findUnendedVideo(exclude) {
    return Array.from(document.querySelectorAll("video")).find((v) =>
      v !== exclude && isFinite(v.duration) && v.duration > 1 && !v.ended
    ) || null;
  }

  const SEEK_SELECTORS = [
    '[class*="progress"]',
    '[class*="seek"]',
    '[class*="slider"]',
    '[class*="playbar"]',
    '[class*="controlbar"]',
    '[class*="prism-progress"]',
    '[class*="progress-bar"]',
    '[class*="ant-slider"]',
    'input[type="range"]'
  ];

  function findSeekbar() {
    for (const sel of SEEK_SELECTORS) {
      const els = Array.from(document.querySelectorAll(sel)).filter(isVisible);
      for (const el of els) {
        if (el.getBoundingClientRect().width > 40) return el;
      }
    }
    return null;
  }

  function fireMouse(el, type, x, y) {
    try {
      el.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, view: window,
        clientX: x, clientY: y, buttons: type === "mouseup" ? 0 : 1
      }));
    } catch (e) {}
  }

  function dragToEnd(el) {
    const r = el.getBoundingClientRect();
    const y = r.top + r.height / 2;
    const x0 = r.left + r.width * 0.5;
    const x1 = r.right - 2;
    fireMouse(el, "mousedown", x0, y);
    fireMouse(el, "mousemove", x1, y);
    fireMouse(el, "mouseup", x1, y);
    try {
      const base = { bubbles: true, cancelable: true, clientX: x0, clientY: y, pointerId: 1, isPrimary: true, button: 0 };
      el.dispatchEvent(new PointerEvent("pointerdown", base));
      el.dispatchEvent(new PointerEvent("pointermove", Object.assign({}, base, { clientX: x1 })));
      el.dispatchEvent(new PointerEvent("pointerup", Object.assign({}, base, { clientX: x1 })));
    } catch (e) {}
  }

  function setRangeToEnd(range) {
    try {
      const max = parseFloat(range.max);
      if (!isFinite(max)) return;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(range, String(max));
      range.dispatchEvent(new Event("input", { bubbles: true }));
      range.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (e) {}
  }

  // 在当前文档内尽量把可播放内容“快进到结尾”。成功时调用 onDone()，返回是否找到可处理对象。
  function fastForwardInDocument(onDone) {
    onDone = onDone || function () {};
    let settled = false;
    const finish = () => { if (!settled) { settled = true; onDone(); } };

    // 1) HTML5 视频：拖到接近结尾并让其自然结束（触发平台进度同步）。
    const video = findVideo();
    if (video) {
      try { video.muted = true; } catch (e) {}
      // 同时把同一播放器内的进度条拖到结尾（video.js / Aliplayer 等）。
      try {
        const scope = video.closest
          ? (video.closest(".video-js") || video.closest('[class*="player"]') || video.parentElement)
          : video.parentElement;
        const bar = scope && scope.querySelector
          ? scope.querySelector('.vjs-progress-holder, [class*="prism-progress"], [class*="progress-holder"]')
          : null;
        if (bar) dragToEnd(bar);
      } catch (e) {}
      video.addEventListener("ended", finish, { once: true });
      try {
        video.currentTime = Math.max(0, video.duration - 0.4);
        const p = video.play();
        if (p && p.catch) p.catch(() => {});
      } catch (e) {}
      setTimeout(() => {
        try {
          if (video.ended || (isFinite(video.duration) && video.currentTime >= video.duration - 0.2)) finish();
        } catch (e) {}
      }, 4000);
      return true;
    }

    // 2) range 滑块：直接置为最大值。
    const range = document.querySelector('input[type="range"]');
    if (range && isVisible(range)) {
      setRangeToEnd(range);
      setTimeout(finish, 600);
      return true;
    }

    // 3) 进度条：模拟拖拽到最右端。
    const bar = findSeekbar();
    if (bar) {
      dragToEnd(bar);
      setTimeout(finish, 600);
      return true;
    }

    return false;
  }

  window.CEICAL = {
    SRC,
    sleep,
    waitFor,
    isVisible,
    findVideo,
    findUnendedVideo,
    findSeekbar,
    dragToEnd,
    setRangeToEnd,
    fastForwardInDocument
  };
})();
