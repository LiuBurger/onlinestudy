// content.js — 注入目标页面顶层：列表页控制面板与循环学习、视频页倍速播放、DDI 关标签页、PDF 停留后返回刷新
(() => {
  // 避免同一页面重复注入导致多个循环同时运行
  if (window.__ceicAlMain) return;
  window.__ceicAlMain = true;

  const CEICAL = window.CEICAL;
  if (!CEICAL) return;

  // 页面 hash 路由匹配规则
  const LIST_RE = /#\/training\/trainingProject\/traineeView/;
  const VIDEO_RE = /#\/training\/learning\/task\/learningProject/;
  const DDI_RE = /#\/course\/iframe/;

  // 下拉框可选倍速
  const SPEED_OPTIONS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 12, 16];

  // 与 chrome.storage.local 同步的状态变量
  let running = false;
  let speed = 7;
  let listTabId = null;
  let myTabId = null;
  let listHash = "";
  let pendingTabId = null;
  let pendingKind = null;

  const DOC_WAIT_MS = 30000;      // 疑似普通文档/PPT 等页面的等待时长
  const DDI_CYCLE_MS = 2500;      // 点击 DDI 后等待后台关闭与进度同步的时间
  const PDF_STAY_MS = 1500;       // PDF 在当前页停留的时长，之后返回列表并刷新
  const CLICK_COOLDOWN_MS = 15000;  // 点击后的防重复点击冷却时间

  let looping = false;
  let blockUntil = 0;
  let panel = null;

  const log = (...args) => console.log("[CEIC-AL]", ...args);
  const storageGet = (keys) => new Promise((resolve) => chrome.storage.local.get(keys, resolve));
  const storageSet = (obj) => new Promise((resolve) => chrome.storage.local.set(obj, resolve));

  // 向 background.js 发送消息并等待响应
  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => resolve(resp));
      } catch (e) {
        resolve(null);
      }
    });
  }

  // 获取当前页面对应的路由类型
  function route() {
    const h = location.hash || "";
    if (LIST_RE.test(h)) return "list";
    if (VIDEO_RE.test(h)) return "video";
    if (DDI_RE.test(h)) return "ddi";
    return "other";
  }

  // 从存储中读取最新状态同步到本地变量
  async function refreshState() {
    const o = await storageGet(["running", "speed", "listTabId", "listHash", "pendingTabId", "pendingKind"]);
    running = !!o.running;
    if (o.speed != null) speed = o.speed;
    listTabId = o.listTabId ?? null;
    listHash = o.listHash || "";
    pendingTabId = o.pendingTabId ?? null;
    pendingKind = o.pendingKind || null;
  }

  // 判断当前页面是否在独立标签页中打开（而非列表页自身）
  const isSeparateTab = () => listTabId != null && myTabId != null && myTabId !== listTabId;

  // 可被“停止”打断的等待函数：若中途 running 变为 false，立即返回 false
  async function sleepOrStop(ms) {
    const step = 400;
    for (let elapsed = 0; elapsed < ms; elapsed += step) {
      if (!running) return false;
      await CEICAL.sleep(Math.min(step, ms - elapsed));
    }
    return running;
  }

  // ---------------- 列表页扫描 ----------------

  // 查找列表页中文字为“开始学习”或“继续学习”的主按钮
  function findPrimaryBtn() {
    const btns = Array.from(document.querySelectorAll("button.ant-btn-primary"));
    return btns.find((b) => /开始学习|继续学习/.test((b.textContent || "").trim())) || null;
  }

  // 识别卡片所属内容类型（单独识别 pdf，区分于 ddi、video、group、doc、exam）
  function detectType(card) {
    const left = card.querySelector('[class*="stage-item-card-content__left-body"]');
    const text = left ? (left.textContent || "").replace(/\s+/g, " ") : "";
    if (/\bPDF\b/i.test(text) || text.includes("pdf")) return "pdf";
    if (/\bDDI\b/i.test(text)) return "ddi";
    if (text.includes("视频")) return "video";
    if (text.includes("课程")) return "group";
    if (/PPT|文档|图文/i.test(text)) return "doc";
    if (/考试|测试|问卷|考核/i.test(text)) return "exam";
    return "unknown";
  }

  // 解析卡片的学习进度（0 ~ 100）
  function detectProgress(card) {
    if (card.querySelector('[class*="ant-progress-status-success"]')) return 100;
    const primaryEl = card.querySelector(".cl-primary");
    const text = primaryEl ? primaryEl.textContent || "" : card.textContent || "";
    const match = text.match(/(\d+(?:\.\d+)?)\s*%/);
    return match ? parseFloat(match[1]) : 0;
  }

  // 查找叶子卡片所属上级“课程”组的 ID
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

  // 扫描当前页面上的所有课程卡片
  function scanItems() {
    const cards = Array.from(document.querySelectorAll('[class*="stage-item-card_"]')).filter(
      (c) => c.id && c.id.includes("_")
    );
    return cards.map((c) => {
      const parts = c.id.split("_");
      const titleEl = c.querySelector('[class*="title_"]');
      const type = detectType(c);
      return {
        el: c,
        id: c.id,
        courseId: parts[parts.length - 1],
        groupId: type === "ddi" ? findGroupId(c) : null,
        title: titleEl ? titleEl.textContent.trim() : "",
        type,
        progress: detectProgress(c)
      };
    });
  }

  // ---------------- 返回列表页 ----------------

  // 尝试多种方式返回课程列表页：页面返回按钮 -> 文本按钮 -> 保存的 hash -> history.back()
  async function goBackToList() {
    const selectors = [
      '[class*="course-title__left_btn_text"]',
      '[class*="course-title__left_btn"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && CEICAL.isVisible(el)) {
        log("点击返回按钮:", sel);
        try { el.click(); } catch (e) {}
        if (await CEICAL.waitFor(() => (route() === "list" ? true : null), 5000)) return;
      }
    }

    const byText = Array.from(document.querySelectorAll("button, a, span, div")).find(
      (e) => /^返回(课程|列表)?$/.test((e.textContent || "").trim()) && CEICAL.isVisible(e)
    );
    if (byText) {
      log("点击文本返回按钮");
      try { byText.click(); } catch (e) {}
      if (await CEICAL.waitFor(() => (route() === "list" ? true : null), 5000)) return;
    }

    const savedHash = listHash || (await storageGet(["listHash"])).listHash || "";
    if (savedHash.includes("traineeView")) {
      log("回退到列表 hash:", savedHash);
      location.hash = savedHash;
    } else {
      log("回退 history.back()");
      try { history.back(); } catch (e) {}
    }
  }

  // ---------------- 视频 / DDI / PDF 处理 ----------------

  // 持续将视频设为当前倍速并静音播放，直到播放结束或接近结尾
  async function playToEnd(video) {
    const timer = setInterval(() => {
      document.querySelectorAll("video").forEach((v) => {
        try {
          if (v.playbackRate !== speed) v.playbackRate = speed;
          v.muted = true;
        } catch (e) {}
      });
      try {
        if (video.paused && !video.ended) {
          video.play()?.catch?.(() => {});
        }
      } catch (e) {}
    }, 300);

    await CEICAL.waitFor(() => {
      try {
        if (video.ended) return true;
        if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime >= video.duration - 1) {
          return true;
        }
      } catch (e) {}
      return null;
    }, 30 * 60 * 1000);

    clearInterval(timer);
  }

  // 处理普通视频页：播完当前视频后，独立页通知关闭，同标签页则返回列表并刷新进度
  async function handleNormalVideo() {
    log("普通视频页，倍速 =", speed + "x");
    if (isSeparateTab()) await send({ cmd: "mediaStarted", kind: "video" });

    const video = await CEICAL.waitFor(() => CEICAL.findVideo(), 10000);
    if (video) await playToEnd(video);

    await CEICAL.sleep(1000); // 等待平台记录学习进度

    if (isSeparateTab()) {
      await send({ cmd: "mediaDone" });
    } else {
      await goBackToList();
      await CEICAL.waitFor(() => (route() === "list" ? true : null), 5000);
      if (await sleepOrStop(800)) {
        log("刷新课程页面以更新进度");
        location.reload();
      }
    }
  }

  // 处理 DDI 页：后台会定时关闭标签页，此处作为兜底处理
  async function handleDdi() {
    log("DDI 页，等待关闭以完成学习");
    if (isSeparateTab()) await send({ cmd: "mediaStarted", kind: "ddi" });
    await CEICAL.sleep(3000);
    if (isSeparateTab()) {
      const resp = await send({ cmd: "mediaDone" });
      if (!resp?.ok) {
        try { window.close(); } catch (e) {}
      }
    }
  }

  // ---------------- 列表页操作与循环调度 ----------------

  // 尝试点击卡片及其内部可点击元素；若检测到打开了新标签页则返回 true，否则返回 false
  async function clickCardAndCheckTab(card) {
    const targets = [
      card,
      card.querySelector('[class*="title_"]'),
      card.querySelector('[class*="stage-item-card-content__left"]'),
      card.querySelector('[class*="stage-item-card-content"]')
    ].filter(Boolean);

    for (const el of targets) {
      if (!running) return false;
      try { el.click(); } catch (e) {}
      for (let i = 0; i < 4; i++) {
        await CEICAL.sleep(400);
        if (!running) return false;
        const q = await send({ cmd: "queryPending" });
        if (q?.pendingTabId) return true;
      }
    }
    return false;
  }

  // 检查某课程是否连续多次卡住（按“类型 + courseId”记录）
  async function checkStuck(target) {
    const key = `${target.type}_${target.courseId}`;
    const { lastItemKey, lastItemStuck } = await storageGet(["lastItemKey", "lastItemStuck"]);
    const stuckCount = lastItemKey === key ? (lastItemStuck || 0) : 0;
    if (stuckCount >= 3) {
      await finish(`课程「${target.title}」连续多次无法完成，请人工检查`);
      return true;
    }
    await storageSet({ lastItemKey: key, lastItemStuck: stuckCount + 1 });
    return false;
  }

  // DDI 处理：点击卡片打开标签页 → 等待后台自动关闭与进度同步 → 刷新列表页
  async function openDdiAndReload(target) {
    if (await checkStuck(target)) return;

    log(`点击 DDI 卡片：${target.courseId}「${target.title}」`);
    setStatus(`学习中：${target.title}`);

    const openedTab = await clickCardAndCheckTab(target.el);
    if (!openedTab) {
      log("点击 DDI 卡片未打开标签页，稍后重试");
      blockUntil = Date.now() + CLICK_COOLDOWN_MS;
      return;
    }

    if (!(await sleepOrStop(DDI_CYCLE_MS))) return;
    log("刷新课程页面以更新进度");
    location.reload();
  }

  // PDF 处理：在当前页停留片刻后返回列表页，再刷新页面更新进度
  async function openPdfAndBackReload(target) {
    if (await checkStuck(target)) return;

    listHash = location.hash;
    await storageSet({ listHash });
    log(`点击 PDF 卡片：${target.courseId}「${target.title}」`);
    setStatus(`学习中（PDF）：${target.title}`);

    // 点击 PDF 卡片（即使未开新标签页也视为在当前页触发了打开）
    const openedTab = await clickCardAndCheckTab(target.el);
    if (openedTab) {
      if (!(await sleepOrStop(DDI_CYCLE_MS))) return;
      log("刷新课程页面以更新进度");
      location.reload();
      return;
    }

    // 当前页内打开：停留片刻后返回列表页并刷新
    if (!(await sleepOrStop(PDF_STAY_MS))) return;
    if (route() !== "list") {
      await goBackToList();
      await CEICAL.waitFor(() => (route() === "list" ? true : null), 5000);
    }
    if (await sleepOrStop(600)) {
      log("PDF 处理完成，刷新列表页更新进度");
      location.reload();
    }
  }

  // 点击“开始学习/继续学习”按钮进入下一项课程
  async function clickContinue() {
    const btn = await CEICAL.waitFor(() => findPrimaryBtn(), 5000);
    if (!running) return;
    if (!btn) {
      await finish("已完成：未找到「开始学习/继续学习」按钮");
      return;
    }

    listHash = location.hash;
    await storageSet({ listHash });
    log(`点击「${btn.textContent.trim()}」`);
    setStatus("学习中…");
    blockUntil = Date.now() + CLICK_COOLDOWN_MS;
    try { btn.click(); } catch (e) {}

    for (let i = 0; i < 20 && running; i++) {
      if (route() !== "list") break;
      await CEICAL.sleep(400);
    }
  }

  // 扫描列表页未完成课程（视频 / DDI / PDF）并触发对应处理
  async function handleList() {
    if (Date.now() < blockUntil) {
      await CEICAL.sleep(800);
      return;
    }

    let items = null;
    for (let i = 0; i < 20 && running; i++) {
      const scanned = scanItems();
      if (scanned.length) {
        items = scanned;
        break;
      }
      await CEICAL.sleep(500);
    }
    if (!running) return;
    if (!items) {
      await CEICAL.sleep(2000);
      return;
    }

    const incomplete = items.filter(
      (item) => (item.type === "video" || item.type === "ddi" || item.type === "pdf") && item.progress < 100
    );
    if (!incomplete.length) {
      await finish("全部课程已完成🎉\n🐮🐴已解放");
      return;
    }

    const nextTarget = incomplete[0];
    if (nextTarget.type === "ddi") {
      await openDdiAndReload(nextTarget);
    } else if (nextTarget.type === "pdf") {
      await openPdfAndBackReload(nextTarget);
    } else {
      await clickContinue();
    }
  }

  // 结束自动运行并更新提示状态
  async function finish(msg) {
    log("结束：" + msg);
    running = false;
    await storageSet({ running: false, pendingTabId: null, pendingKind: null });
    setStatus(msg);
    try { await send({ cmd: "stop" }); } catch (e) {}
  }

  // 执行一轮路由判断与对应处理
  async function tick() {
    const curRoute = route();
    if (curRoute === "list") return handleList();
    if (curRoute === "video") return handleNormalVideo();
    if (curRoute === "ddi") return handleDdi();

    const became = await CEICAL.waitFor(() => {
      const r = route();
      return r !== "other" ? r : null;
    }, 15000);

    if (became === "video") return handleNormalVideo();
    if (became === "ddi") return handleDdi();
    if (became === "list") return handleList();

    if (isSeparateTab()) {
      log("独立标签页停留在未知页面，关闭");
      await send({ cmd: "mediaDone" });
      return;
    }
    if (!listHash) {
      await CEICAL.sleep(3000);
      return;
    }
    log("疑似文档/PPT 等页面，等待", DOC_WAIT_MS / 1000, "秒");
    await CEICAL.sleep(DOC_WAIT_MS);
    await goBackToList();
    await CEICAL.sleep(1200);
  }

  // 保证主循环单实例运行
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

  // ---------------- 浮动面板 UI ----------------

  function setStatus(text) {
    const statusEl = panel?.querySelector(".ceic-al-status");
    if (statusEl) statusEl.textContent = text;
    try { chrome.runtime.sendMessage({ cmd: "status", text }); } catch (e) {}
  }

  function buildPanel() {
    if (panel) return panel;
    panel = document.createElement("div");
    panel.id = "ceic-al-panel";
    panel.innerHTML = `
      <style>
        #ceic-al-panel{position:fixed;right:16px;top:150px;z-index:2147483000;width:232px;font:13px/1.5 -apple-system,'Segoe UI','Microsoft YaHei',sans-serif;background:#fff;color:#1f1f1f;border:1px solid #e0e0e0;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.18);padding:12px}
        #ceic-al-panel h4{margin:0 0 8px;font-size:14px}
        #ceic-al-panel .ceic-al-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}
        #ceic-al-panel label{color:#555}
        #ceic-al-panel select{flex:1;padding:4px;border:1px solid #d9d9d9;border-radius:6px}
        #ceic-al-panel .ceic-al-status{min-height:18px;margin:6px 0;color:#465dcd;word-break:break-all}
        #ceic-al-panel button{width:100%;padding:8px 0;border:none;border-radius:8px;cursor:pointer;font-size:14px}
        #ceic-al-panel .ceic-al-start{background:#465dcd;color:#fff}
        #ceic-al-panel .ceic-al-start:disabled{opacity:.6;cursor:default}
        #ceic-al-panel .ceic-al-stop{background:#f0f0f0;color:#333;margin-top:6px}
        #ceic-al-panel .ceic-al-hint{margin-top:6px;font-size:11px;color:#999}
      </style>
      <h4>网课助教</h4>
      <div class="ceic-al-row"><label>倍速</label><select class="ceic-al-speed"></select></div>
      <div class="ceic-al-status">就绪</div>
      <button class="ceic-al-start">牛马干活</button>
      <button class="ceic-al-stop">开摆</button>
      <div class="ceic-al-hint">点击「牛马干活」让🐮🐴帮你干活儿。</div>
    `;
    document.body.appendChild(panel);

    const sel = panel.querySelector(".ceic-al-speed");
    for (const s of SPEED_OPTIONS) {
      const opt = document.createElement("option");
      opt.value = String(s);
      opt.textContent = s + "x" + (s === 7 ? " (更适合CE宝宝体质)" : "");
      sel.appendChild(opt);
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

  // 仅在列表页显示浮动面板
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

  // ---------------- 初始化与事件监听 ----------------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    if (msg.cmd === "uiStart") {
      uiStart();
      sendResponse({ ok: true });
    } else if (msg.cmd === "uiStop") {
      uiStop();
      sendResponse({ ok: true });
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.running) {
      const wasRunning = running;
      running = !!changes.running.newValue;
      updatePanelVisibility();
      if (running && !wasRunning) ensureLoop();
    }
    if (changes.speed) {
      speed = changes.speed.newValue ?? speed;
      updatePanelVisibility();
    }
    if (changes.pendingTabId) pendingTabId = changes.pendingTabId.newValue ?? null;
    if (changes.pendingKind) pendingKind = changes.pendingKind.newValue || null;
    if (changes.listTabId) listTabId = changes.listTabId.newValue ?? null;
    if (changes.listHash) listHash = changes.listHash.newValue || "";
  });

  window.addEventListener("hashchange", updatePanelVisibility);

  (async () => {
    const hello = await send({ cmd: "hello" });
    if (hello?.tabId != null) myTabId = hello.tabId;
    await refreshState();
    updatePanelVisibility();
    if (running) ensureLoop();
  })();
})();