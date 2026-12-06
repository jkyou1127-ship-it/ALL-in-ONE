// GitHub Pages 배포 워크플로(.github/workflows/deploy-pages.yml)와 똑같은 방식으로
// 루트 허브 + 큐브 타이머(빌드된 dist) + OBD Cube + License를 하나의 site/ 폴더로 모은다.
// 데스크톱 앱은 이 site/index.html을 file://로 그대로 띄운다.

import { existsSync, rmSync, mkdirSync, cpSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", ".."); // repo root
const site = path.join(here, "..", "site");

if (existsSync(site)) rmSync(site, { recursive: true, force: true });
mkdirSync(site, { recursive: true });

function copy(from, to) {
  const src = path.join(root, from);
  if (!existsSync(src)) {
    console.error(`필요한 파일/폴더가 없습니다: ${src}`);
    if (from === "timer/dist") {
      console.error("먼저 timer/ 에서 'npm run build'를 실행하세요.");
    }
    process.exit(1);
  }
  cpSync(src, path.join(site, to), { recursive: true });
}

copy("index.html", "index.html");
copy("manifest.webmanifest", "manifest.webmanifest");
copy("sw.js", "sw.js");
copy("images", "images");
copy("timer/dist", "timer");
copy("obdcube/public", "obdcube");
copy("license/public", "license");

console.log(`site/ 어셈블 완료: ${site}`);
