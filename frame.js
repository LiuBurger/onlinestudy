// frame.js — 注入到所有 frame（含跨域 iframe），负责把 DDI 内容里的进度条/视频拖到结尾。
(() => {
  if (window.top === window.self) return; // 只在 iframe 内工作
  const CEICAL = window.CEICAL;
  if (!CEICAL) return;
  const SRC = CEICAL.SRC;

  let started = false;

  function done() {
    try { window.top.postMessage({ source: SRC, type: "DDI_DONE" }, "*"); } catch (e) {}
    try { chrome.runtime.sendMessage({ cmd: "ddiFrameDone" }); } catch (e) {}
  }

  function tryFast() {
    if (started) return;
    started = true;
    CEICAL.fastForwardInDocument(done);
  }

  // 触发方式 1：DDI 包装页 content.js 显式广播 DDI_START。
  window.addEventListener("message", (e) => {
    const d = e && e.data;
    if (d && d.source === SRC && d.type === "DDI_START") tryFast();
  });

  // 触发方式 2：若本 iframe 是被 onlinestudy 嵌入的（referrer 判断），延迟自启动。
  try {
    if (document.referrer && document.referrer.indexOf("onlinestudy.ceic.com") !== -1) {
      setTimeout(tryFast, 2500);
    }
  } catch (e) {}
})();
