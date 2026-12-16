// background.js — MV3 Service Worker：跨标签页协调、DDI 标签页去重与定时关闭
const VIDEO_RE = /#\/training\/learning\/task\/learningProject/;
const DDI_RE = /#\/course\/iframe/;
const CEIC_MATCH = "*://onlinestudy.ceic.com/*";
const DDI_OPEN_MS = 1500; // DDI 标签页打开后自动关闭的毫秒数

// 保存每个 DDI tabId 对应的定时关闭计时器，防止重复注册
const ddiCloseTimers = {};

// 封装 chrome.storage.local 的读写为 Promise
const getStorage = (keys) => new Promise((resolve) => chrome.storage.local.get(keys, resolve));
const setStorage = (obj) => new Promise((resolve) => chrome.storage.local.set(obj, resolve));

// 判断 URL 是否属于目标学习网站
function isCeic(url) {
  try {
    return new URL(url).hostname === "onlinestudy.ceic.com";
  } catch (e) {
    return false;
  }
}

// 根据 URL 的 hash 部分识别页面类型："video" | "ddi" | null
function kindOf(url) {
  if (!url) return null;
  const idx = url.indexOf("#");
  const hash = idx === -1 ? "" : url.slice(idx);
  if (VIDEO_RE.test(hash)) return "video";
  if (DDI_RE.test(hash)) return "ddi";
  return null;
}

// 向列表页发送指令（若列表页已关闭则忽略错误）
async function notifyList(cmd) {
  const { listTabId } = await getStorage(["listTabId"]);
  if (listTabId != null) {
    try {
      await chrome.tabs.sendMessage(listTabId, { cmd });
    } catch (e) {}
  }
}

// 运行期间若非列表页打开了视频或 DDI，则记录为 pendingTabId
async function maybeTrackTab(tabId, url) {
  if (!isCeic(url)) return;
  const { running, listTabId } = await getStorage(["running", "listTabId"]);
  if (!running || listTabId == null || tabId === listTabId) return;
  const kind = kindOf(url);
  if (kind) {
    await setStorage({ pendingTabId: tabId, pendingKind: kind });
  }
}

// 运行期间同一时刻只保留最新打开的一个 DDI 标签页，其余多余的立即关闭
async function sweepDuplicateDdiTabs() {
  const { running } = await getStorage(["running"]);
  if (!running) return;
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: CEIC_MATCH });
  } catch (e) {
    return;
  }
  // 按 tab.id 降序排列（通常后开的 id 更大），保留第 0 个，关闭其余
  const ddiTabs = tabs.filter((t) => kindOf(t.url) === "ddi").sort((a, b) => b.id - a.id);
  for (let i = 1; i < ddiTabs.length; i++) {
    try {
      await chrome.tabs.remove(ddiTabs[i].id);
    } catch (e) {}
  }
}

// 为 DDI 标签页安排定时关闭：时间到后关掉标签页、清理 pending 状态并通知列表页继续
function scheduleDdiClose(tabId) {
  if (ddiCloseTimers[tabId]) return;
  ddiCloseTimers[tabId] = setTimeout(async () => {
    delete ddiCloseTimers[tabId];
    try {
      await chrome.tabs.remove(tabId);
    } catch (e) {}
    const { pendingTabId } = await getStorage(["pendingTabId"]);
    if (pendingTabId === tabId) {
      await setStorage({ pendingTabId: null, pendingKind: null });
    }
    await notifyList("continueLoop");
  }, DDI_OPEN_MS);
}

// 统一处理来自 content.js 或 popup.js 的消息
async function handleMessage(msg, sender) {
  if (!msg) return {};
  const tabId = sender?.tab?.id ?? null;

  switch (msg.cmd) {
    case "hello":
      return { ok: true, tabId };

    case "start":
      await setStorage({
        running: true,
        listTabId: tabId,
        listHash: msg.hash || "",
        pendingTabId: null,
        pendingKind: null
      });
      return { ok: true };

    case "stop":
      await setStorage({ running: false, pendingTabId: null, pendingKind: null });
      return { ok: true };

    case "setSpeed":
      await setStorage({ speed: msg.speed });
      return { ok: true };

    case "getState":
      return await getStorage(["running", "speed", "listTabId", "pendingTabId", "pendingKind"]);

    case "queryPending": {
      // 查询当前是否存在非列表页的视频/DDI 标签页
      const { running, listTabId } = await getStorage(["running", "listTabId"]);
      if (!running || listTabId == null) return { pendingTabId: null };
      let tabs = [];
      try {
        tabs = await chrome.tabs.query({ url: CEIC_MATCH });
      } catch (e) {}
      const pending = tabs.find((t) => t.id !== listTabId && kindOf(t.url));
      if (!pending) return { pendingTabId: null };
      const kind = kindOf(pending.url);
      await setStorage({ pendingTabId: pending.id, pendingKind: kind });
      return { pendingTabId: pending.id, pendingKind: kind };
    }

    case "openDdi": {
      let tab = null;
      try {
        tab = await chrome.tabs.create({ url: msg.url, active: false });
      } catch (e) {}
      if (tab?.id) {
        await setStorage({ pendingTabId: tab.id, pendingKind: "ddi" });
        scheduleDdiClose(tab.id);
      }
      return { ok: true, tabId: tab?.id ?? null };
    }

    case "mediaStarted":
      await setStorage({ pendingTabId: tabId, pendingKind: msg.kind || null });
      return { ok: true };

    case "mediaDone":
      if (tabId != null && ddiCloseTimers[tabId]) {
        clearTimeout(ddiCloseTimers[tabId]);
        delete ddiCloseTimers[tabId];
      }
      await setStorage({ pendingTabId: null, pendingKind: null });
      if (tabId != null) {
        try {
          await chrome.tabs.remove(tabId);
        } catch (e) {}
      }
      await notifyList("continueLoop");
      return { ok: true };

    default:
      return {};
  }
}

// 监听消息；返回 true 表示异步调用 sendResponse
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch((err) => sendResponse({ error: String(err) }));
  return true;
});

// 新建标签页时追踪目标页面，若是 DDI 则安排定时关闭并清理重复页
chrome.tabs.onCreated.addListener((tab) => {
  const url = tab.url || tab.pendingUrl;
  maybeTrackTab(tab.id, url);
  if (kindOf(url) === "ddi") {
    scheduleDdiClose(tab.id);
    sweepDuplicateDdiTabs();
  }
});

// 标签页跳转或开始加载时检查是否为视频/DDI
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "loading") {
    maybeTrackTab(tabId, tab.url);
    if (kindOf(tab.url) === "ddi") {
      scheduleDdiClose(tabId);
      sweepDuplicateDdiTabs();
    }
  }
});

// 若正在等待的 pendingTabId 被关闭，则重置 pending 状态并通知列表页继续
chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (ddiCloseTimers[tabId]) {
    clearTimeout(ddiCloseTimers[tabId]);
    delete ddiCloseTimers[tabId];
  }
  const { pendingTabId, running } = await getStorage(["pendingTabId", "running"]);
  if (pendingTabId === tabId && running) {
    await setStorage({ pendingTabId: null, pendingKind: null });
    await notifyList("continueLoop");
  }
});

// 首次安装扩展时初始化默认倍速为 7
chrome.runtime.onInstalled.addListener(async () => {
  const { speed } = await getStorage(["speed"]);
  if (speed == null) {
    await setStorage({ speed: 7 });
  }
});