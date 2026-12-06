// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const NODE_MODULES_RE = /(?:^|\/)node_modules\//;
const VENDOR_REACT_RE = /(?:^|\/)node_modules\/(react|react-dom|scheduler)(?:\/|$)/;
const VENDOR_ZOD_RE = /(?:^|\/)node_modules\/zod(?:\/|$)/;
const VENDOR_YAML_RE = /(?:^|\/)node_modules\/js-yaml(?:\/|$)/;

const SRC_I18N_RE = /(?:^|\/)src\/i18n\//;
const SRC_I18N_REACT_CONTEXT_RE = /(?:^|\/)src\/i18n\/LocaleContext\.tsx(?:[?#]|$)/;
const SRC_CORE_RE = /(?:^|\/)src\/(schema|safety|engine)\//;
const SRC_DATA_RE = /(?:^|\/)src\/data\//;
const DATA_ASSET_RE =
  /(?:^|\/)data\/(?:[^?#]*\.ya?ml(?:[?#]|$)|(?:rules|master|stages|rosters|charts)(?:\/|$))|^\/?data(?:\/|$)/;
const SRC_UI_PURE_LOGIC_RE =
  /(?:^|\/)src\/ui\/(view_helpers|board_hud|easy_replay_feed|log_export|playback|shortcuts|transient_warning|chart_editor|roster_editor|stage_editor|ownership_store|verification_ui|viewport_layout|yaml_upload|types|version)\.ts(?:[?#]|$)/;

// サードパーティ依存およびアプリ内部モジュールを単方向依存グラフに沿って責務別チャンクへ分離する。
// - vendor-react / vendor-zod / vendor-yaml / vendor: 外部依存
// - app-i18n: React 非依存の純粋辞書・翻訳解決コア（LocaleContext.tsx は React 依存のため UI 側へ残し循環を回避）
// - app-core: 純粋計算エンジン・スキーマ・安全弁（src/schema, src/safety, src/engine）
// - app-data: 同梱 5 層 YAML データ資産とローダ（data/, src/data/。将来の実データ大量追加でも UI チャンクを圧迫しない）
// - app-ui-logic: React 非依存の純粋 UI コントローラ群（盤面／タイムライン配置、編集コントローラ、YAML 読込）
// - index: 残余の React UI コンポーネント群（App / 各ペイン / LocaleContext）
export function resolveManualChunk(id: string): string | undefined {
  const normalized = id.replace(/\\/g, '/');

  if (NODE_MODULES_RE.test(normalized)) {
    if (VENDOR_REACT_RE.test(normalized)) {
      return 'vendor-react';
    }
    if (VENDOR_ZOD_RE.test(normalized)) {
      return 'vendor-zod';
    }
    if (VENDOR_YAML_RE.test(normalized)) {
      return 'vendor-yaml';
    }
    return 'vendor';
  }

  if (SRC_I18N_RE.test(normalized)) {
    return SRC_I18N_REACT_CONTEXT_RE.test(normalized) ? undefined : 'app-i18n';
  }

  if (SRC_CORE_RE.test(normalized)) {
    return 'app-core';
  }

  if (SRC_DATA_RE.test(normalized)) {
    return 'app-data';
  }

  if (SRC_UI_PURE_LOGIC_RE.test(normalized)) {
    return 'app-ui-logic';
  }

  // ワークスペース上位パスに /data/ が含まれる環境での誤判定を防ぐため、
  // 5層データ資産（YAML / 5層ディレクトリ）および相対 data/ パスのみを app-data へ分類する
  if (DATA_ASSET_RE.test(normalized)) {
    return 'app-data';
  }

  return undefined;
}

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    port: 5732,
    strictPort: false,
  },
  preview: {
    port: 5732,
    strictPort: false,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
