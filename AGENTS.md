# AGENTS.md — 回収屋エステバン（Tovrinea Studio）開発・保守ガイドライン

このリポジトリに対して今後の改修・機能追加・バグ修正を行う際（AI支援開発を含む）は、以下のPWA・画面制御・セーブ互換性ルールを必ず維持してください。

## 1. 変更してはいけない基本方針

- **単一コードベース**：ブラウザ版とPWA版を分岐・複製せず、共通のコードで両対応を維持すること。
- **相対パスの徹底**：GitHub Pages のサブディレクトリ（例：`https://<user>.github.io/<repo>/`）でも動作するよう、HTML / CSS / JS / `manifest.json` / `sw.js` 内のすべてのリソース参照は `./` ベースの相対パスを使うこと（先頭 `/` は使用しない）。
- **セーブデータの完全互換**：
  - `localStorage` キー `orbital-salvage-save-v1`、`orbital-salvage-replay-v1`、`orbital-salvage-settings-v1`、`sessionStorage` キー `orbital-salvage-replay-active` の名前と構造（`version: 1`）を壊さないこと。
  - Service Worker や更新処理で `localStorage` / `sessionStorage` を消去しないこと。

## 2. PWA・Service Worker の運用ルール

- **更新時は必ず `npm run pwa:update` を実行**：
  - ゲームの HTML / CSS / JS / 画像 / 音声を追加・変更・削除したら、必ず `npm run pwa:update`（または `npm run build`）を実行して `sw.js` の `PWA_VERSION` と `PRECACHE_ASSETS` を最新化すること。
  - `sw.js` 内の `/* === PWA_MANIFEST_START ... === */` ～ `/* === PWA_MANIFEST_END === */` ブロックを手動編集しないこと。
- **キャッシュの分離**：
  - キャッシュ接頭辞 `orbital-salvage-pwa-` を維持し、`activate` 時に他の接頭辞のキャッシュを削除しないこと。
  - Service Worker の登録スコープは `./`、更新設定は `updateViaCache: 'none'` を維持すること。
- **未使用 `.wav` の除外**：
  - 実行時に使われない `.wav`（約27MB）をプリキャッシュに含めないこと。BGMは `.mp3` のみを対象とする。
- **安全なアップデート適用**：
  - `sw.js` の `install` 内で無条件に `self.skipWaiting()` を呼ばないこと（プレイ中のアセット不整合・強制リロードを防ぐため）。
  - アップデート適用は `pwa-manager.js` 経由でタイトル画面・エンディング画面・メニューからの明示操作時のみ `SKIP_WAITING` を送信して行うこと。
- **iOS / モバイル音声の Range 対応**：
  - `sw.js` の `buildRangeResponse`（HTTP `206 Partial Content`）を維持すること。削除すると iOS Safari でオフライン時の BGM 再生に失敗する。

## 3. 画面スケーリング・フルスクリーン・スマホPWA制御

- `whole-canvas.js` の 1280×720 統一スケーリングとセーフエリア考慮を維持すること。
- **フルスクリーンボタンの表示ルール（`shouldHideFullscreenUi`）**：
  - **スマホのPWA版**（`standalone && smartphone`）：タイトル画面の `#fullscreen-btn` および `game-menu.js` のフルスクリーン項目を非表示にし、空白を残さないこと。
  - **PCブラウザ版・PCのPWA版・スマホブラウザ版**：既存のフルスクリーン切り替え機能を維持すること（ただしプレイ中は文字被り防止のためフローティングボタンを隠し、メニューから操作可能にする）。
- **インストールボタン**：
  - PWAとして起動している場合（`isPwa === true`）はタイトル画面の「アプリとしてインストール」ボタンを非表示にすること。
- **アイコン仕様**：
  - `manifest.json` では `purpose: "any"`（`pwa-192x192.png`, `pwa-512x512.png`）と `purpose: "maskable"`（`pwa-maskable-512x512.png`）を分離して指定し、`index.html` の `apple-touch-icon` には PNG（`./apple-touch-icon.png`）を指定し続けること。

## 4. 変更後の確認コマンド

```bash
npm run pwa:update
npm run build
npm run lint
```
