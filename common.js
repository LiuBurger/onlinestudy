// common.js — 被 content.js 与 frame.js 共同使用的纯 DOM 与异步小工具
(() => {
  // 自定义消息标识，用于区分自家脚本发出的消息
  const SRC = "onlinestudy";

  // 暂停指定毫秒数（ms），配合 async/await 使用让代码看起来像同步等待
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * 周期性检测条件函数 fn()，直到返回真值或超时（timeoutMs）
   * @param {Function} fn - 检测函数，返回非空/真值表示成功
   * @param {number} timeoutMs - 最长等待毫秒数，默认 10 秒
   * @param {number} intervalMs - 每次检测间隔毫秒数，默认 500 毫秒
   */
  function waitFor(fn, timeoutMs = 10000, intervalMs = 500) {
    return new Promise((resolve) => {
      const startTime = Date.now();
      const check = () => {
        try {
          const val = fn();
          if (val) return resolve(val); // 条件满足，提前结束等待
        } catch (e) {
          // 忽略 DOM 尚未准备好时可能抛出的异常
        }
        if (Date.now() - startTime >= timeoutMs) return resolve(null); // 超时返回 null
        setTimeout(check, intervalMs);
      };
      check();
    });
  }

  // 判断 DOM 元素是否在页面上可见（宽高大于 0）
  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // 查找页面中时长大于 1 秒、且时长最长的一个 <video> 元素（避免选到广告或图标视频）
  function findVideo() {
    const vids = Array.from(document.querySelectorAll("video")).filter(
      (v) => Number.isFinite(v.duration) && v.duration > 1
    );
    if (!vids.length) return null;
    return vids.reduce((longest, cur) => (cur.duration > longest.duration ? cur : longest));
  }

  // 查找除 exclude 之外、尚未播放结束（!v.ended）的有效视频
  function findUnendedVideo(exclude) {
    return (
      Array.from(document.querySelectorAll("video")).find(
        (v) => v !== exclude && Number.isFinite(v.duration) && v.duration > 1 && !v.ended
      ) || null
    );
  }

  // 常见播放器进度条 / 滑块的 CSS 选择器列表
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

  // 查找页面中可见且宽度大于 40px 的进度条元素
  function findSeekbar() {
    for (const sel of SEEK_SELECTORS) {
      const el = Array.from(document.querySelectorAll(sel)).find(
        (item) => isVisible(item) && item.getBoundingClientRect().width > 40
      );
      if (el) return el;
    }
    return null;
  }

  // 触发单个鼠标事件（mousedown / mousemove / mouseup）
  function fireMouse(el, type, x, y) {
    try {
      el.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true, // 允许事件向上冒泡
          cancelable: true,
          view: window,
          clientX: x,
          clientY: y,
          buttons: type === "mouseup" ? 0 : 1 // 鼠标左键按下状态
        })
      );
    } catch (e) {}
  }

  // 模拟从元素中点拖拽到最右端（同时派发鼠标事件与指针事件，兼容不同播放器）
  function dragToEnd(el) {
    const r = el.getBoundingClientRect();
    const y = r.top + r.height / 2;
    const x0 = r.left + r.width * 0.5;
    const x1 = r.right - 2;

    fireMouse(el, "mousedown", x0, y);
    fireMouse(el, "mousemove", x1, y);
    fireMouse(el, "mouseup", x1, y);

    try {
      const base = {
        bubbles: true,
        cancelable: true,
        clientX: x0,
        clientY: y,
        pointerId: 1,
        isPrimary: true,
        button: 0
      };
      el.dispatchEvent(new PointerEvent("pointerdown", base));
      el.dispatchEvent(new PointerEvent("pointermove", { ...base, clientX: x1 }));
      el.dispatchEvent(new PointerEvent("pointerup", { ...base, clientX: x1 }));
    } catch (e) {}
  }

  // 将原生 <input type="range"> 滑块值设为最大值并触发 input/change 事件
  function setRangeToEnd(range) {
    try {
      const max = parseFloat(range.max);
      if (!Number.isFinite(max)) return;
      // 使用原生原型 setter，兼容 React/Vue 等受控表单组件
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(range, String(max));
      range.dispatchEvent(new Event("input", { bubbles: true }));
      range.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (e) {}
  }

  /**
   * 尝试在当前文档内把可播放媒体“快进到结尾”
   * @param {Function} onDone - 完成回调，确保只触发一次
   * @returns {boolean} 是否找到了可处理的目标
   */
  function fastForwardInDocument(onDone = () => {}) {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        onDone();
      }
    };

    // 1) 优先处理 HTML5 <video>：静音、尝试拖进度条、跳到接近结尾并播放至结束
    const video = findVideo();
    if (video) {
      try {
        video.muted = true;
        const scope =
          video.closest?.('.video-js, [class*="player"]') || video.parentElement;
        const bar = scope?.querySelector?.(
          '.vjs-progress-holder, [class*="prism-progress"], [class*="progress-holder"]'
        );
        if (bar) dragToEnd(bar);
      } catch (e) {}

      video.addEventListener("ended", finish, { once: true });
      try {
        video.currentTime = Math.max(0, video.duration - 0.4);
        video.play()?.catch?.(() => {});
      } catch (e) {}

      // 4 秒后兜底检查是否已到达结尾
      setTimeout(() => {
        try {
          if (video.ended || (Number.isFinite(video.duration) && video.currentTime >= video.duration - 0.2)) {
            finish();
          }
        } catch (e) {}
      }, 4000);
      return true;
    }

    // 2) 其次处理可见的 range 滑块
    const range = document.querySelector('input[type="range"]');
    if (range && isVisible(range)) {
      setRangeToEnd(range);
      setTimeout(finish, 600);
      return true;
    }

    // 3) 最后尝试拖拽通用进度条
    const bar = findSeekbar();
    if (bar) {
      dragToEnd(bar);
      setTimeout(finish, 600);
      return true;
    }

    return false;
  }

  // 将工具集合挂载到 window.CEICAL，供 content.js 和 frame.js 调用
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