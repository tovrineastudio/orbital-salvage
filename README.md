# ORBITAL SALVAGE（オービタルサルベージ）

4章構成の2D探索アドベンチャー『ORBITAL SALVAGE』です。  
単一のコードベースで **通常のブラウザ版** と **インストール可能なPWA版**（iPhone / iPad / Android / PC）の両方に対応し、GitHub Pages（サブディレクトリ構成を含む）でそのまま公開できます。

---

## 主な特徴（PWA・画面最適化）

- **共通コードベース**：ブラウザ版・PWA版を分けず、同じプログラムで提供します。
- **GitHub Pages サブディレクトリ対応**：`manifest.json`・`sw.js`・HTML/CSS/JS のパスはすべて相対パス（`./`）で統一し、Service Worker のスコープも `./` に限定しています。
- **キャッシュ分離**：キャッシュ名は `orbital-salvage-pwa-<hash>` を使用し、同一ドメイン上の別ゲームや `localStorage` に一切干渉しません。
- **安全な自動アップデート**：新しいバージョンを検知して裏側で完全キャッシュした後、タイトル画面・エンディング画面・メニューからの明示操作でのみ反映します（プレイ中の強制リロードなし）。
- **オフラインプレイ対応**：HTML / CSS / JS / `.webp` 画像 / `.mp3` 音声（合計約14MB）をキャッシュし、iOS Safari 向けの `Range`（`206 Partial Content`）音声再生にも対応しています（未使用の `.wav` ファイル約27MBはキャッシュ対象外）。
- **スマホPWA最適化**：
  - スマホのPWA版では横画面を標準とし、対応端末で横画面ロックを試行、非対応端末の縦持ち時は「端末を横向きにしてください」と案内します。
  - スマホのPWA版では既存の「FULLSCREEN」ボタンおよびメニュー内フルスクリーン項目を非表示にし、余白が残らないよう自動調整します。
  - PCブラウザ版・PCのPWA版・スマホブラウザ版では既存のフルスクリーン切り替え機能を維持します。
- **セーブデータ保護＆引き継ぎ**：既存の `localStorage` キー（`orbital-salvage-save-v1` / `orbital-salvage-replay-v1` / `orbital-salvage-settings-v1`）を維持し、更新時も消去しません。メニューの「セーブデータの確認 → セーブの引き継ぎ・バックアップ」から JSON 書き出し・読み込みも行えます。

---

## ローカルでの起動・開発

```bash
npm install
npm run dev
```

`http://localhost:3000` で起動します。

---

## 継続開発・アップデート公開の手順（GitHub Pages）

新章の追加、文章修正、画像（`.webp`）や音声（`.mp3`）の差し替え、バグ修正などを行った際は、GitHub Pages へ公開（push）する前に次の1コマンドを実行してください。

```bash
npm run pwa:update
```

このコマンド（`scripts/update-pwa.js`）は以下を自動実行します。

1. ゲーム実行に必要な全ファイル（`.html` / `.css` / `.js` / `.json` / `.webp` / `.mp3` / `.png` / `.svg`）を自動スキャン（未使用 `.wav`・開発用ファイル・`sw.js` 自体は自動除外）
2. 全ファイルの内容から決定的な SHA-256 ハッシュを計算し、`sw.js` 内の `PWA_VERSION` と `PRECACHE_ASSETS` を自動更新
3. `sw.js` の内容が更新されることで、既存のインストール済み PWA でも再インストール不要で新バージョンが自動検知されます

アイコンを再生成する場合：

```bash
npm run pwa:icons
```

構文チェックおよびビルド確認：

```bash
npm run build
npm run lint
```

### 新しい画像・音声・スクリプトを追加するときの注意点

- 参照パスは必ず **相対パス（`./filename`）** を使用してください（`/filename` のようなルート相対パスは GitHub Pages のサブディレクトリで壊れます）。
- 新しい音声を追加する場合は、容量最適化のため `.mp3` を使用してください（`.wav` はプリキャッシュ対象から除外されます）。
- 追加・変更後は必ず `npm run pwa:update` を実行してからコミット・push してください。

---

## 既存セーブデータの保存キー（変更禁止）

- `localStorage['orbital-salvage-save-v1']`：本編進行状況・所持品・各章フラグ
- `localStorage['orbital-salvage-replay-v1']`：章の再プレイ用一時記録
- `localStorage['orbital-salvage-settings-v1']`：音量・文字速度・演出・探索設定
- `sessionStorage['orbital-salvage-replay-active']`：再プレイ中の章識別

> **iOS（Safari ↔ ホーム画面PWA）での補足**：iOS の仕様上、Safari ブラウザと「ホーム画面に追加」したアプリでは `localStorage` の保存領域が分離されます。ブラウザ版からPWA版へ進行状況を引き継ぐ場合は、ゲーム内メニュー「セーブデータの確認 → セーブの引き継ぎ・バックアップ」をご利用ください。
