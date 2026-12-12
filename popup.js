// popup.js — 扩展弹窗：设置倍速、查看状态、开始/停止。
const SPEED_OPTIONS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 12, 16];

const sel = document.getElementById("speed");
const status = document.getElementById("status");

function get(keys) { return new Promise((r) => chrome.storage.local.get(keys, r)); }
function set(obj) { return new Promise((r) => chrome.storage.local.set(obj, r)); }

async function refresh() {
  const o = await get(["speed", "running"]);
  sel.value = String(o.speed || 16);
  status.textContent = o.running ? "干活中…" : "牛牛已就位";
  document.getElementById("start").disabled = !!o.running;
}

sel.addEventListener("change", async () => {
  const v = parseFloat(sel.value);
  await set({ speed: v });
  try { chrome.runtime.sendMessage({ cmd: "setSpeed", speed: v }); } catch (e) {}
});

document.getElementById("start").addEventListener("click", async () => {
  const tabs = await chrome.tabs.query({});
  const target = tabs.find((t) =>
    t.url && t.url.indexOf("onlinestudy.ceic.com") !== -1 && t.url.indexOf("traineeView") !== -1
  );
  if (!target) { status.textContent = "请先打开课程列表页"; return; }
  try {
    await chrome.tabs.sendMessage(target.id, { cmd: "uiStart" });
    await chrome.tabs.update(target.id, { active: true });
    status.textContent = "已启动";
  } catch (e) {
    status.textContent = "启动失败，请在列表页用浮动面板";
  }
  refresh();
});

document.getElementById("stop").addEventListener("click", async () => {
  await set({ running: false });
  try { chrome.runtime.sendMessage({ cmd: "stop" }); } catch (e) {}
  status.textContent = "已躺平";
  refresh();
});

chrome.storage.onChanged.addListener((ch, area) => { if (area === "local") refresh(); });

for (const s of SPEED_OPTIONS) {
  const o = document.createElement("option");
  o.value = String(s);
  o.textContent = s + "x" + (s === 7 ? " (更适合CE宝宝体质)" : "");
  sel.appendChild(o);
}
refresh();
