const { app, BrowserWindow, Menu, shell, session, dialog } = require("electron");
const path = require("node:path");
const https = require("node:https");

// 업데이트 확인(비트로그와 같은 방식: 자동 감지 + 다운로드 안내). 서명/자동설치 없이,
// 새 버전이 있으면 알려주고 누르면 다운로드 페이지를 기본 브라우저로 연다.
const VERSION_JSON_URL = "https://jkyou1127-ship-it.github.io/ALL-in-ONE/version.json";

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on("error", reject);
  });
}

function compareVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function checkForUpdate() {
  try {
    const remote = await fetchJson(VERSION_JSON_URL);
    const win = remote.windows;
    if (!win || compareVersions(win.version, app.getVersion()) <= 0) return;

    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "업데이트 확인",
      message: `새 버전(${win.version})이 있습니다. 지금 다운로드할까요?`,
      buttons: ["다운로드", "나중에"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) shell.openExternal(win.url);
  } catch (err) {
    console.error("업데이트 확인 실패:", err);
  }
}

if (process.platform === "win32") {
  app.setAppUserModelId("com.cupompu.allinone");
}

// 창을 하나만 띄운다
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// 큐브 타이머의 블루투스 큐브(GAN 등) 연결 기능 - 타이머 앱과 동일한 핸들러.
// 이 허브 안에서 "타이머" 화면으로 들어갔을 때도 그대로 동작해야 하므로 앱 레벨에서 등록한다.
let pendingBluetoothCallback = null;
let pendingBluetoothTimeout = null;

app.on("select-bluetooth-device", (event, deviceList, callback) => {
  event.preventDefault();
  if (deviceList.length > 0) {
    if (pendingBluetoothTimeout) clearTimeout(pendingBluetoothTimeout);
    pendingBluetoothTimeout = null;
    pendingBluetoothCallback = null;
    callback(deviceList[0].deviceId);
    return;
  }
  pendingBluetoothCallback = callback;
  if (!pendingBluetoothTimeout) {
    pendingBluetoothTimeout = setTimeout(() => {
      if (pendingBluetoothCallback) pendingBluetoothCallback("");
      pendingBluetoothCallback = null;
      pendingBluetoothTimeout = null;
    }, 25000);
  }
});

let mainWindow = null;
let splashWindow = null;

// 메인 창은 실제 사이트(네트워크 리소스 - 폰트/Firebase SDK 등 포함)를 불러오는 동안
// 잠깐 흰 화면으로 멈춰 보일 수 있다. 그 사이 로컬 파일만으로 된 작은 스플래시 창을
// 바로 띄워서 "먹통인가?" 하는 공백을 없앤다. 메인 창 로드가 끝나면 스플래시를 닫는다.
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 280,
    height: 280,
    frame: false,
    resizable: false,
    movable: false,
    show: false,
    backgroundColor: "#0f1220",
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: { sandbox: true },
  });
  splashWindow.loadFile(path.join(__dirname, "splash.html"));
  splashWindow.once("ready-to-show", () => splashWindow.show());
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 420,
    minHeight: 700,
    backgroundColor: "#0f1220",
    autoHideMenuBar: true,
    show: false,
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.loadFile(path.join(__dirname, "..", "site", "index.html"));

  const revealMainWindow = () => {
    if (!mainWindow) return;
    mainWindow.show();
    if (splashWindow) {
      splashWindow.close();
      splashWindow = null;
    }
  };
  mainWindow.webContents.once("did-finish-load", revealMainWindow);
  // 네트워크가 느리거나 리소스 하나가 끝까지 안 끝나는 경우를 대비한 안전장치 -
  // 8초 지나도 로드가 안 끝났으면 그냥 메인 창을 보여준다(스플래시에 영원히 갇히지 않도록).
  setTimeout(revealMainWindow, 8000);

  // 외부 링크는 앱 창이 아니라 OS 기본 브라우저로 연다
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  // 블루투스 페어링 확인 단계를 자동 승인 (타이머 앱과 동일)
  session.defaultSession.setBluetoothPairingHandler((details, callback) => {
    if (details.pairingKind === "confirm" || details.pairingKind === "confirmPin") {
      callback({ confirmed: true });
    } else if (details.pairingKind === "providePin") {
      callback({ confirmed: true, pin: "0000" });
    } else {
      callback({ confirmed: false });
    }
  });
  createSplashWindow();
  createWindow();
  checkForUpdate();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
