// content.js — 主逻辑，注入 onlinestudy.ceic.com 顶层页面：
//   1) 课程列表页（traineeView）注入浮动面板，循环点击「开始学习/继续学习」；
//   2) 普通视频页（learningProject）倍速播放到结尾后返回列表；
//   3) DDI 页（course/iframe）拖拽进度条到结尾后关闭标签页。
(() => {
  if (window.__ceicAlMain) return;
  window.__ceicAlMain = true;

  const CEICAL = window.CEICAL;
  if (!CEICAL) return;
  const SRC = CEICAL.SRC;

  const LIST_RE = /#\/training\/trainingProject\/traineeView/;
  const VIDEO_RE = /#\/training\/learning\/task\/learningProject/;
  const DDI_RE = /#\/course\/iframe/;

  const SPEED_OPTIONS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 12, 16];

  // 模块级状态（与 chrome.storage.local 同步）
  let running = false;
  let speed = 16;
  let listTabId = null;
  let myTabId = null;
  let listHash = "";
  let pendingTabId = null;
  let pendingKind = null;
  let docWaitSeconds = 30;
  let ddiCycleMs = 2500;   // DDI：打开(1秒后后台关闭)→进度同步 的等待时间，之后刷新页面
  let ddiIntervalMs = 15000; // 普通视频路径：点击后的最小间隔
  let looping = false;

  const log = (...a) => console.log("[CEIC-AL]", ...a);

  function route() {
    const h = location.hash || "";
    if (LIST_RE.test(h)) return "list";
    if (VIDEO_RE.test(h)) return "video";
    if (DDI_RE.test(h)) return "ddi";
    return "other";
  }

  function storageGet(keys) { return new Promise((r) => chrome.storage.local.get(keys, r)); }
  function storageSet(obj) { return new Promise((r) => chrome.storage.local.set(obj, r)); }
  function send(msg) {
    return new Promise((r) => {
      try { chrome.runtime.sendMessage(msg, (resp) => r(resp)); }
      catch (e) { r(null); }
    });
  }

  async function refreshState() {
    const o = await storageGet(["running", "speed", "listTabId", "listHash", "pendingTabId", "pendingKind"]);
    running = !!o.running;
    if (o.speed != null) speed = o.speed;
    listTabId = o.listTabId != null ? o.listTabId : null;
    listHash = o.listHash || "";
    pendingTabId = o.pendingTabId != null ? o.pendingTabId : null;
    pendingKind = o.pendingKind || null;
  }

  function isSeparateTab() {
    return listTabId != null && myTabId != null && myTabId !== listTabId;
  }

  // ---------------- 列表页扫描 ----------------
  function findPrimaryBtn() {
    const btns = Array.from(document.querySelectorAll("button.ant-btn-primary"));
    return btns.find((b) => /开始学习|继续学习/.test((b.textContent || "").trim())) || null;
  }

  function detectType(card) {
    const left = card.querySelector('[class*="stage-item-card-content__left-body"]');
    const text = left ? (left.textContent || "").replace(/\s+/g, " ") : "";
    if (/\bDDI\b/i.test(text)) return "ddi";
    if (text.indexOf("视频") !== -1) return "video";
    if (text.indexOf("课程") !== -1) return "group";
    if (/PPT|PDF|文档|图文/i.test(text)) return "doc";
    if (/考试|测试|问卷|考核/i.test(text)) return "exam";
    return "unknown";
  }

  function detectProgress(card) {
    if (card.querySelector('[class*="ant-progress-status-success"]')) return 100;
    const p = card.querySelector(".cl-primary");
    if (p) {
      const m = (p.textContent || "").match(/(\d+(?:\.\d+)?)\s*%/);
      if (m) return parseFloat(m[1]);
    }
    const m2 = (card.textContent || "").match(/(\d+(?:\.\d+)?)\s*%/);
    return m2 ? parseFloat(m2[1]) : 0;
  }

  // 找到叶子卡片所属的「课程」组卡片 id（DDI 链接用的是「组」的 courseId，不是叶子的 id）
  function findGroupId(leafCard) {
    const wrapper = leafCard.closest('[class*="item-content"]');
    if (!wrapper) return null;
    const group = wrapper.querySelector(':scope > [class*="stage-item-card_"]');
    if (group && group.id && group.id !== leafCard.id) {
      const parts = group.id.split("_");
      return parts[parts.length - 1];
    }
    return null;
  }

  function scanItems() {
    const cards = Array.from(document.querySelectorAll('[class*="stage-item-card_"]'))
      .filter((c) => c.id && c.id.indexOf("_") !== -1);
    const out = [];
    for (const c of cards) {
      const parts = c.id.split("_");
      const titleEl = c.querySelector('[class*="title_"]');
      const type = detectType(c);
      out.push({
        el: c,
        id: c.id,
        courseId: parts[parts.length - 1],
        groupId: type === "ddi" ? findGroupId(c) : null,
        title: titleEl ? titleEl.textContent.trim() : "",
        type: type,
        progress: detectProgress(c)
      });
    }
    return out;
  }

  function scanIncomplete() {
    return scanItems().filter((i) =>
      (i.type === "video" || i.type === "ddi" || i.type === "doc") && i.progress < 100
    );
  }

  // ---------------- 返回列表 ----------------
  async function goBackToList() {
    let done = false;
    // 按页面结构给出的「返回课程」精确入口，依次尝试。
    const candidates = [
      '[class*="course-title__left_btn_text"]',
      '[class*="course-title__left_btn"]'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el && CEICAL.isVisible(el)) {
        log("点击返回按钮:", sel);
        try { el.click(); } catch (e) {}
        done = !!(await CEICAL.waitFor(() => (route() === "list" ? "list" : null), 5000));
        if (done) break;
      }
    }
    if (done) return;
    // 文本兜底：返回课程 / 返回列表 / 返回
    const exact = /^返回(课程|列表)?$/;
    const byText = Array.from(document.querySelectorAll("button, a, span, div")).find((e) =>
      exact.test((e.textContent || "").trim()) && CEICAL.isVisible(e)
    );
    if (byText) {
      log("点击文本返回按钮");
      try { byText.click(); } catch (e) {}
      done = !!(await CEICAL.waitFor(() => (route() === "list" ? "list" : null), 5000));
      if (done) return;
    }
    // hash 兜底
    const h = listHash || (await storageGet(["listHash"])).listHash || "";
    if (h && h.indexOf("traineeView") !== -1) {
      log("回退到列表 hash:", h);
      location.hash = h;
    } else {
      log("回退 history.back()");
      try { history.back(); } catch (e) {}
    }
  }

  // ---------------- 视频/DDI 处理 ----------------
  async function playToEnd(video) {
    const iv = setInterval(() => {
      const spd = speed; // 实时读取当前倍速，支持播放中切换
      document.querySelectorAll("video").forEach((v) => {
        try { if (v.playbackRate !== spd) v.playbackRate = spd; } catch (e) {}
        try { v.muted = true; } catch (e) {}
      });
      try { if (video.paused && !video.ended) { const p = video.play(); if (p && p.catch) p.catch(() => {}); } } catch (e) {}
    }, 300);
    await CEICAL.waitFor(() => {
      try {
        if (video.ended) return true;
        if (isFinite(video.duration) && video.duration > 0 && video.currentTime >= video.duration - 1) return true;
      } catch (e) {}
      return null;
    }, 30 * 60 * 1000);
    clearInterval(iv);
  }

  async function handleNormalVideo() {
    log("普通视频页，倍速 =", speed + "x");
    if (isSeparateTab()) await send({ cmd: "mediaStarted", kind: "video" });

    // 不连播：只播放当前这一个视频，播完就返回课程
    const video = await CEICAL.waitFor(() => CEICAL.findVideo(), 4000);
    if (video) { await playToEnd(video); }

    await CEICAL.sleep(1000); // 等待平台记录学习进度
    if (isSeparateTab()) {
      await send({ cmd: "mediaDone" });
    } else {
      await goBackToList();
      // 返回列表后刷新页面，确保进度更新
      await CEICAL.waitFor(() => (route() === "list" ? "list" : null), 5000);
      const ok = await sleepOrStop(800);
      if (ok) { log("刷新课程页面以更新进度"); location.reload(); }
    }
  }

  async function handleDdi() {
    log("DDI 页，稍候即关闭以完成学习");
    if (isSeparateTab()) await send({ cmd: "mediaStarted", kind: "ddi" });
    await CEICAL.sleep(3000); // 后台约 2 秒先关；这里是兜底
    if (isSeparateTab()) {
      const r = await send({ cmd: "mediaDone" });
      if (!r || !r.ok) { try { window.close(); } catch (e) {} }
    }
  }

  // ---------------- 主循环 ----------------
  async function tick() {
    const r = route();
    if (r === "list") return handleList();
    if (r === "video") return handleNormalVideo();
    if (r === "ddi") return handleDdi();

    // 其它路由：加载中 / 文档PPT / 考试 / 未知
    const became = await CEICAL.waitFor(() => (route() !== "other" ? route() : null), 15000);
    if (became === "video") return handleNormalVideo();
    if (became === "ddi") return handleDdi();
    if (became === "list") return handleList();

    if (isSeparateTab()) {
      log("独立标签页停留在未知页面，关闭");
      await send({ cmd: "mediaDone" });
      return;
    }
    if (!listHash) { await CEICAL.sleep(3000); return; } // 未开始过循环时不劫持导航
    log("疑似文档/PPT/PDF 页面，等待", docWaitSeconds, "秒");
    await CEICAL.sleep(docWaitSeconds * 1000);
    await goBackToList();
    await CEICAL.sleep(1200);
  }

  async function ensureLoop() {
    if (looping) return;
    looping = true;
    try {
      while (running) {
        await tick();
        await CEICAL.sleep(400);
      }
    } catch (e) {
      log("循环异常", e);
    } finally {
      looping = false;
    }
  }

  // 防止连点：点击后固定间隔内绝不重复点击。
  let blockUntil = 0;

  // 可中断的等待：期间检查 running（支持「停止」）。
  async function sleepOrStop(ms) {
    const step = 400;
    for (let t = 0; t < ms; t += step) {
      if (!running) return false;
      await CEICAL.sleep(Math.min(step, ms - t));
    }
    return running;
  }

  // 权威判断：当前是否有 DDI 标签页在打开。
  async function queryPending() {
    const q = await send({ cmd: "queryPending" });
    return q && q.pendingTabId ? q : null;
  }

  async function handleList() {
    if (Date.now() < blockUntil) { await CEICAL.sleep(800); return; }

    // 等待列表渲染完成（刷新后需要时间加载数据），期间可停止
    let items = null;
    for (let i = 0; i < 20 && running; i++) {
      const s = scanItems();
      if (s.length) { items = s; break; }
      await CEICAL.sleep(500);
    }
    if (!running) return;
    if (!items) { await CEICAL.sleep(2000); return; } // 列表尚未加载，稍后重试

    const incomplete = items.filter((i) =>
      (i.type === "video" || i.type === "ddi") && i.progress < 100
    );
    if (incomplete.length === 0) { await finish("全部课程已完成🎉\n🐮🐴已解放"); return; }
    const target = incomplete[0];

    if (target.type === "ddi") {
      await openDdiAndReload(target);
    } else {
      await clickContinue();
    }
  }

  // DDI：插件自己打开新标签页（用「组」的 courseId）→ 1 秒后后台关闭 → 刷新页面更新进度。
  async function openDdiAndReload(target) {
    const o = await storageGet(["lastDdiId", "lastDdiStuck"]);
    const stuck = o.lastDdiId === target.courseId ? (o.lastDdiStuck || 0) : 0;
    if (stuck >= 3) {
      await finish("课程「" + target.title + "」连续多次无法完成，请人工检查");
      return;
    }
    await storageSet({ lastDdiId: target.courseId, lastDdiStuck: stuck + 1 });

    log("点击 DDI 卡片：" + target.courseId + "「" + target.title + "」");
    setStatus("学习中：" + target.title);

    const opened = await clickDdiCard(target.el);
    if (!opened) {
      log("点击卡片未打开标签页，稍后重试");
      blockUntil = Date.now() + ddiIntervalMs;
      return; // 交给 stuck 检测重试
    }

    const ok = await sleepOrStop(ddiCycleMs); // 等 DDI 打开并被后台关闭 + 进度同步
    if (!ok) return; 
    log("刷新课程页面以更新进度");
    location.reload();
  }


    // 依次点击卡片及其可能的可点击子元素，直到出现 DDI 标签页。
  async function clickDdiCard(card) {
    const candidates = [
      card,
      card.querySelector('[class*="title_"]'),
      card.querySelector('[class*="stage-item-card-content__left"]'),
      card.querySelector('[class*="stage-item-card-content"]')
    ].filter(Boolean);
    for (const el of candidates) {
      if (!running) return false;
      try { el.click(); } catch (e) {}
      for (let i = 0; i < 4; i++) {
        await CEICAL.sleep(400);
        if (!running) return false;
        const q = await queryPending();
        if (q) return true;
      }
    }
    return false;
  }


  // 普通视频：点「继续学习」→ 同标签页跳转到视频页（交给 handleNormalVideo 处理）。
  async function clickContinue() {
    const btn = await CEICAL.waitFor(() => findPrimaryBtn(), 5000);
    if (!running) return;
    if (!btn) { await finish("已完成：未找到「开始学习/继续学习」按钮"); return; }

    listHash = location.hash;
    await storageSet({ listHash });
    log("点击「" + btn.textContent.trim() + "」");
    setStatus("学习中…");
    blockUntil = Date.now() + ddiIntervalMs;
    try { btn.click(); } catch (e) {}

    for (let i = 0; i < 20 && running; i++) { // 等路由跳转，期间可停止
      if (route() !== "list") break;
      await CEICAL.sleep(400);
    }
  }

  async function finish(msg) {
    log("结束：" + msg);
    await storageSet({ running: false, pendingTabId: null, pendingKind: null });
    running = false;
    setStatus(msg);
    try { send({ cmd: "stop" }); } catch (e) {}
  }

  // ---------------- 浮动面板 UI ----------------
  let panel = null;

  function setStatus(text) {
    if (panel) {
      const s = panel.querySelector(".ceic-al-status");
      if (s) s.textContent = text;
    }
    try { chrome.runtime.sendMessage({ cmd: "status", text }); } catch (e) {}
  }

  function buildPanel() {
    if (panel) return panel;
    panel = document.createElement("div");
    panel.id = "ceic-al-panel";
    panel.innerHTML =
      "<style>" +
      "#ceic-al-panel{position:fixed;right:16px;top:150px;z-index:2147483000;width:232px;" +
      "font:13px/1.5 -apple-system,'Segoe UI','Microsoft YaHei',sans-serif;background:#fff;" +
      "color:#1f1f1f;border:1px solid #e0e0e0;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);padding:12px}" +
      "#ceic-al-panel h4{margin:0 0 8px;font-size:14px}" +
      "#ceic-al-panel .ceic-al-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}" +
      "#ceic-al-panel label{color:#555}" +
      "#ceic-al-panel select{flex:1;padding:4px;border:1px solid #d9d9d9;border-radius:6px}" +
      "#ceic-al-panel .ceic-al-status{min-height:18px;margin:6px 0;color:#465dcd;word-break:break-all}" +
      "#ceic-al-panel button{width:100%;padding:8px 0;border:none;border-radius:8px;cursor:pointer;font-size:14px}" +
      "#ceic-al-panel .ceic-al-start{background:#465dcd;color:#fff}" +
      "#ceic-al-panel .ceic-al-start:disabled{opacity:.6;cursor:default}" +
      "#ceic-al-panel .ceic-al-stop{background:#f0f0f0;color:#333;margin-top:6px}" +
      "#ceic-al-panel .ceic-al-hint{margin-top:6px;font-size:11px;color:#999}" +
      "</style>" +
      "<h4>网课助教</h4>" +
      "<div class='ceic-al-row'><label>倍速</label><select class='ceic-al-speed'></select></div>" +
      "<div class='ceic-al-status'>就绪</div>" +
      "<button class='ceic-al-start'>牛马干活</button>" +
      "<button class='ceic-al-stop'>开摆</button>" +
      "<div class='ceic-al-hint'>点击「牛马干活」让🐮🐴帮你干活儿。</div>";
    document.body.appendChild(panel);

    const sel = panel.querySelector(".ceic-al-speed");
    for (const s of SPEED_OPTIONS) {
      const o = document.createElement("option");
      o.value = String(s);
      o.textContent = s + "x" + (s === 7 ? " (更适合CE宝宝体质)" : "");
      sel.appendChild(o);
    }
    sel.value = String(speed);
    sel.addEventListener("change", async () => {
      speed = parseFloat(sel.value);
      await storageSet({ speed });
      send({ cmd: "setSpeed", speed });
    });

    panel.querySelector(".ceic-al-start").addEventListener("click", uiStart);
    panel.querySelector(".ceic-al-stop").addEventListener("click", uiStop);
    return panel;
  }

  async function uiStart() {
    running = true;
    await storageSet({ running: true, pendingTabId: null, pendingKind: null });
    await send({ cmd: "start", hash: location.hash });
    setStatus("已启动");
    ensureLoop();
  }

  async function uiStop() {
    running = false;
    await storageSet({ running: false, pendingTabId: null, pendingKind: null });
    await send({ cmd: "stop" });
    setStatus("已停止");
  }

  function updatePanelVisibility() {
    if (route() === "list") {
      const p = buildPanel();
      p.style.display = "block";
      p.querySelector(".ceic-al-speed").value = String(speed);
      const startBtn = p.querySelector(".ceic-al-start");
      startBtn.textContent = running ? "干活中…" : "牛马干活";
      startBtn.disabled = running;
      p.querySelector(".ceic-al-stop").style.display = running ? "block" : "none";
      if (!running) setStatus("就绪");
    } else if (panel) {
      panel.style.display = "none";
    }
  }

  // ---------------- 初始化与消息 ----------------
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg) return false;
    if (msg.cmd === "uiStart") { uiStart(); sendResponse({ ok: true }); return false; }
    if (msg.cmd === "uiStop") { uiStop(); sendResponse({ ok: true }); return false; }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.running) {
      const was = running;
      running = !!changes.running.newValue;
      updatePanelVisibility();
      if (running && !was) ensureLoop();
    }
    if (changes.speed) { speed = changes.speed.newValue || speed; updatePanelVisibility(); }
    if (changes.pendingTabId) { pendingTabId = changes.pendingTabId.newValue != null ? changes.pendingTabId.newValue : null; }
    if (changes.pendingKind) { pendingKind = changes.pendingKind.newValue || null; }
    if (changes.listTabId) { listTabId = changes.listTabId.newValue != null ? changes.listTabId.newValue : null; }
    if (changes.listHash) { listHash = changes.listHash.newValue || ""; }
  });

  window.addEventListener("hashchange", updatePanelVisibility);

  (async () => {
    const r = await send({ cmd: "hello" });
    if (r && r.tabId != null) myTabId = r.tabId;
    await refreshState();
    updatePanelVisibility();
    if (running) ensureLoop();
  })();
})();
