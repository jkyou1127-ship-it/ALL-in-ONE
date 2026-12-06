// 네이티브 안드로이드 앱에서는 <a download> + data:/blob: URL 클릭 방식이 동작하지 않는다
// (안드로이드 WebView가 그 다운로드 트리거를 처리하지 않음 - "명찰/상장이 안 받아지는"
// 버그의 원인). 네이티브에서는 대신 파일을 앱 캐시에 쓰고 공유 시트를 띄워서, 사용자가
// "파일에 저장"/메신저 전송 등을 직접 고르게 한다. 웹에서는 기존 방식 그대로 둔다.

async function saveGeneratedFile(filename, { dataUrl, blob } = {}) {
  if (!isNativeApp()) {
    const link = document.createElement("a");
    link.download = filename;
    if (dataUrl) {
      link.href = dataUrl;
    } else {
      link.href = URL.createObjectURL(blob);
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    }
    link.click();
    return;
  }

  const Filesystem = window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
  const Share = window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
  if (!Filesystem) {
    showToast("이 환경에서는 파일 저장을 지원하지 않습니다.", "error");
    return;
  }

  const base64 = dataUrl ? dataUrl.slice(dataUrl.indexOf(",") + 1) : await blobToBase64(blob);

  try {
    const result = await Filesystem.writeFile({
      path: filename,
      data: base64,
      directory: "CACHE",
      recursive: true,
    });
    if (Share) {
      await Share.share({ title: filename, url: result.uri, dialogTitle: "저장/공유" });
    } else {
      showToast(`${filename} 저장됨`, "success");
    }
  } catch (err) {
    showToast("파일 저장 실패: " + err.message, "error");
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
