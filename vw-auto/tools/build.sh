#!/bin/sh
# 계산 코드를 화면 폴더로 복사하고 Firebase 화면용 묶음을 만듦 (firebase·esbuild 필요: npm i firebase esbuild)
cd "$(dirname "$0")/.." && cp functions/core.js public/core.js && npx esbuild tools/fb.js --bundle --minify --format=iife --global-name=FB --legal-comments=inline --outfile=public/lib/firebase.js
