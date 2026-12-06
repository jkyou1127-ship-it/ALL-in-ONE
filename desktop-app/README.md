# ALL-in-ONE 데스크톱 앱 (Electron)

큐브 타이머 · OBD Cube · License를 하나로 묶은 통합 허브를 윈도우 데스크톱 앱(exe)으로
띄웁니다. `obdcube`/`timer`가 각자 따로 가진 Electron 앱과 같은 방식(정적 파일을
`file://`로 로드)이지만, 이건 **세 앱을 전부 합친 site/** 를 띄웁니다.

## 빌드

```bash
# 1) 먼저 큐브 타이머를 빌드해둔다 (site/에 들어갈 dist가 필요)
cd ../timer && npm ci && npm run build && cd ../desktop-app

# 2) 의존성 설치 + 빌드
npm install
npm run dist:win            # NSIS 설치 파일
npm run dist:win:portable   # 설치 없이 바로 실행되는 단일 exe
```

`npm run assemble`(위 두 스크립트가 자동으로 먼저 실행함)이 루트 `index.html` +
`timer/dist` + `obdcube/public` + `license/public`을 `site/`로 모아줍니다 - GitHub
Pages 배포 워크플로가 하는 것과 완전히 동일한 조립 방식입니다.

**윈도우용 exe는 Wine 없이는 리눅스에서 서명/패키징이 안 되므로**, 실제 빌드는
`windows-latest` GitHub Actions 러너에서 돌아갑니다
(`.github/workflows/build-desktop-windows.yml`, obdcube/timer의 기존 윈도우 빌드
워크플로와 같은 패턴). 결과물은 Actions 탭의 아티팩트로 올라옵니다.

## 블루투스 큐브 연결

메인 프로세스(`electron/main.cjs`)에 큐브 타이머 앱과 동일한 블루투스 페어링
핸들러가 들어있어서, 허브 안에서 "타이머" 화면으로 들어가도 GAN 타이머 등
블루투스 큐브 연결이 그대로 동작합니다.
