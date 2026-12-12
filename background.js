// background.js — MV3 service worker：跨标签页协调（列表页 / 普通视频页 / DDI 新标签页）。
const VIDEO_RE = /#\/training\/learning\/task\/learningProject/;
const DDI_RE = /#\/course\/iframe/;

function get(keys) { return new Promise((r) => chrome.storage.local.get(keys, r)); }
function set(obj) { return new Promise((r) => chrome.storage.local.set(obj, r)); }

function isCeic(url) {
  try { return new URL(url).hostname === "onlinestudy.ceic.com"; } catch (e) { return false; }
}

function kindOf(url) {
  if (!url) return null;
  const i = url.indexOf("#");
  const h = i === -1 ? "" : url.slice(i);
  if (VIDEO_RE.test(h)) return "video";
  if (DDI_RE.test(h)) return "ddi";
  return null;
}

async function notifyList(cmd) {
  const o = await get(["listTabId"]);
  const id = o.listTabId;
  if (id != null) {
    try { await chrome.tabs.sendMessage(id, { cmd }); } catch (e) { /* 列表页可能已关闭 */ }
  }
}

// 当运行期间有「新标签页」打开视频/DDI 页面时记录为 pending，供列表页等待。
async function maybeTrackTab(tabId, url) {
  if (!isCeic(url)) return;
  const o = await get(["running", "listTabId"]);
  if (!o.running || o.listTabId == null) return;
  if (tabId === o.listTabId) return; // 同标签页内 hash 跳转由 content.js 自行处理
  const k = kindOf(url);
  if (k) {
    await set({ pendingTabId: tabId, pendingKind: k });
  }
}

// 后台保险：运行期间同一时刻只保留一个 DDI 标签页，其余立即关闭。
async function sweepDuplicateDdiTabs() {
  const st = await get(["running"]);
  if (!st.running) return;
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: "*://onlinestudy.ceic.com/*" }); } catch (e) { return; }
  const ddi = tabs.filter((t) => kindOf(t.url) === "ddi").sort((a, b) => b.id - a.id); // 最新在前
  if (ddi.length <= 1) return;
  for (let i = 1; i < ddi.length; i++) {
    try { await chrome.tabs.remove(ddi[i].id); } catch (e) {}
  }
}

// 后台权威关闭：DDI 标签页打开 DDI_OPEN_MS 后自动关闭（不依赖 DDI 页面的 content script）。
const DDI_OPEN_MS = 1500;
const ddiCloseTimers = {};

function scheduleDdiClose(tabId) {
  if (ddiCloseTimers[tabId]) return;
  ddiCloseTimers[tabId] = setTimeout(async () => {
    delete ddiCloseTimers[tabId];
    try { await chrome.tabs.remove(tabId); } catch (e) {}
    const o = await get(["pendingTabId"]);
    if (o.pendingTabId === tabId) {
      await set({ pendingTabId: null, pendingKind: null });
    }
    await notifyList("continueLoop");
  }, DDI_OPEN_MS);
}

async function handle(msg, sender) {
  if (!msg) return {};
  const tabId = sender && sender.tab ? sender.tab.id : null;
  switch (msg.cmd) {
    case "hello":
      return { ok: true, tabId };

    case "start":
      await set({
        running: true,
        listTabId: tabId,
        listHash: msg.hash || "",
        pendingTabId: null,
        pendingKind: null
      });
      return { ok: true };

    case "stop":
      await set({ running: false, pendingTabId: null, pendingKind: null });
      return { ok: true };

    case "setSpeed":
      await set({ speed: msg.speed });
      return { ok: true };

    case "getState":
      return await get(["running", "speed", "listTabId", "pendingTabId", "pendingKind"]);

    // 权威查询：当前是否有「非列表页」的视频/DDI 标签页在打开（用 tabs.query，不依赖事件时序）。
    case "queryPending": {
      const st = await get(["running", "listTabId"]);
      if (!st.running || st.listTabId == null) return { pendingTabId: null };
      let tabs = [];
      try { tabs = await chrome.tabs.query({ url: "*://onlinestudy.ceic.com/*" }); } catch (e) { tabs = []; }
      const p = tabs.find((t) => t.id !== st.listTabId && kindOf(t.url));
      if (p) {
        await set({ pendingTabId: p.id, pendingKind: kindOf(p.url) });
        return { pendingTabId: p.id, pendingKind: kindOf(p.url) };
      }
      return { pendingTabId: null };
    }

    // 由插件自己打开一个 DDI 标签页（只开一个，不依赖网站的 window.open）。
    case "openDdi": {
      let tab = null;
      try { tab = await chrome.tabs.create({ url: msg.url, active: false }); } catch (e) {}
      if (tab && tab.id) {
        await set({ pendingTabId: tab.id, pendingKind: "ddi" });
        scheduleDdiClose(tab.id);
      }
      return { ok: true, tabId: tab ? tab.id : null };
    }

    // 独立标签页里的视频/DDI 开始处理：立即登记为 pending，供列表页等待（防止重复开标签）。
    case "mediaStarted":
      await set({ pendingTabId: tabId, pendingKind: msg.kind || null });
      return { ok: true };

    // 视频/DDI 在「独立标签页」内完成：关闭该标签页并通知列表页继续。
    case "mediaDone":
      await set({ pendingTabId: null, pendingKind: null });
      if (tabId != null) { try { await chrome.tabs.remove(tabId); } catch (e) {} }
      await notifyList("continueLoop");
      return { ok: true };

    // DDI iframe 内 frame.js 完成后的回调，转发给顶层（DDI 包装页）content.js。
    case "ddiFrameDone": {
      const tid = sender && sender.tab ? sender.tab.id : null;
      if (tid != null) {
        try { await chrome.tabs.sendMessage(tid, { cmd: "ddiFrameDone" }, { frameId: 0 }); } catch (e) {}
      }
      return { ok: true };
    }

    default:
      return {};
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try { sendResponse(await handle(msg, sender)); }
    catch (e) { sendResponse({ error: String(e) }); }
  })();
  return true;
});

chrome.tabs.onCreated.addListener((tab) => {
  maybeTrackTab(tab.id, tab.url || tab.pendingUrl);
  if (kindOf(tab.url || tab.pendingUrl) === "ddi") {
    scheduleDdiClose(tab.id);
    sweepDuplicateDdiTabs();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "loading") {
    maybeTrackTab(tabId, tab.url);
    if (kindOf(tab.url) === "ddi") {
      scheduleDdiClose(tabId);
      sweepDuplicateDdiTabs();
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const o = await get(["pendingTabId", "running"]);
  if (o.pendingTabId === tabId && o.running) {
    await set({ pendingTabId: null, pendingKind: null });
    await notifyList("continueLoop");
  }
});

chrome.runtime.onInstalled.addListener(() => {
  get(["speed"]).then((o) => {
    if (o.speed == null) set({ speed: 16 });
  });
});
