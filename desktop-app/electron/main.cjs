const { app, BrowserWindow, Menu, shell, session, dialog } = require("electron");
const path = require("node:path");
const { autoUpdater } = require("electron-updater");

// 진짜 자동 업데이트 (electron-updater) - GitHub Releases의 latest.yml을 보고
// 새 버전이 있으면 백그라운드로 내려받고, 다 받으면 "지금 재시작해서 설치할지"만
// 물어본다. package.json의 build.publish(provider: github)가 이 저장소를 가리킨다.
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;

autoUpdater.on("error", (err) => {
  console.error("업데이트 확인 실패:", err);
});

autoUpdater.on("update-downloaded", async (info) => {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: "업데이트 준비 완료",
    message: `새 버전(${info.version})을 받았습니다. 지금 재시작해서 설치할까요?`,
    buttons: ["지금 재시작", "나중에(다음 종료 시 설치)"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) autoUpdater.quitAndInstall();
});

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

  // 메뉴를 없애서 Ctrl+Shift+I 기본 단축키도 같이 사라졌다 - F12로 개발자 도구를
  // 직접 토글할 수 있게 해둔다 (문제 생겼을 때 콘솔 에러를 볼 방법이 있어야 함).
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.key === "F12") {
      mainWindow.webContents.toggleDevTools();
    }
  });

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
  // 로드 자체가 실패하면(파일 경로 문제 등) 8초를 기다릴 필요 없이 바로 창을 보여주고,
  // 화면이 그냥 까맣게만 뜨는 상황을 막기 위해 에러 내용을 화면에 직접 띄운다.
  mainWindow.webContents.on("did-fail-load", (event, errorCode, errorDescription) => {
    revealMainWindow();
    mainWindow.webContents.executeJavaScript(
      `document.body.innerHTML = '<div style="color:#fff;background:#0f1220;padding:24px;font-family:sans-serif;white-space:pre-wrap">페이지를 불러오지 못했습니다.\\n${errorCode}: ${String(errorDescription).replace(/'/g, "\\'")}</div>';`
    ).catch(() => {});
  });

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
  autoUpdater.checkForUpdates().catch((err) => console.error("업데이트 확인 실패:", err));
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
