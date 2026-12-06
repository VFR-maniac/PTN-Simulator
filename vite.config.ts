// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const NODE_MODULES_RE = /(?:^|\/)node_modules\//;
const VENDOR_REACT_RE = /(?:^|\/)node_modules\/(react|react-dom|scheduler)(?:\/|$)/;
const VENDOR_ZOD_RE = /(?:^|\/)node_modules\/zod(?:\/|$)/;
const VENDOR_YAML_RE = /(?:^|\/)node_modules\/js-yaml(?:\/|$)/;

const SRC_I18N_RE = /(?:^|\/)src\/i18n\//;
const SRC_I18N_REACT_CONTEXT_RE = /(?:^|\/)src\/i18n\/LocaleContext\.tsx(?:[?#]|$)/;
const SRC_SCHEMA_RE = /(?:^|\/)src\/schema\//;
const SRC_ENGINE_ANALYSIS_RE =
  /(?:^|\/)src\/engine\/(crimebrand_finder|lint|causal_graph|index)\.ts(?:[?#]|$)/;
const SRC_CORE_RE = /(?:^|\/)src\/(safety|engine)\//;
const SRC_DATA_RE = /(?:^|\/)src\/data\//;
const DATA_CONVICTS_ASSET_RE = /(?:^|\/)data\/master\/convicts(?:\/|$)/;
const DATA_ASSET_RE =
  /(?:^|\/)data\/(?:[^?#]*\.ya?ml(?:[?#]|$)|(?:rules|master|stages|rosters|charts)(?:\/|$))|^\/?data(?:\/|$)/;
const SRC_UI_PURE_LOGIC_RE =
  /(?:^|\/)src\/ui\/(view_helpers|board_hud|easy_replay_feed|log_export|playback|shortcuts|transient_warning|chart_editor|roster_editor|stage_editor|ownership_store|verification_ui|viewport_layout|yaml_upload|types|version)\.ts(?:[?#]|$)/;
const SRC_UI_SHARED_RE =
  /(?:^|\/)src\/ui\/(TooltipLayer|MobileEntityCard)\.tsx(?:[?#]|$)/;
const SRC_UI_BOARD_RE =
  /(?:^|\/)src\/ui\/(TacticalBoard|TacticalBoardOverlays|TacticalBoardEntities|TacticalBoardInteractionLayers|TacticalBoardHudOverlays|BoardActionDock)\.tsx(?:[?#]|$)/;
const SRC_UI_EDITORS_RE =
  /(?:^|\/)src\/ui\/(RosterEditorPane|CrimebrandFinderPane|CommandEditorPane|StageEditorPane|StageWaveEditorSection|StageEnemyPathSection)\.tsx(?:[?#]|$)/;

// サードパーティ依存およびアプリ内部モジュールを単方向依存グラフ（DAG）に沿って責務別チャンクへ分離する。
// - vendor-react / vendor-zod / vendor-yaml / vendor: 外部依存
// - app-i18n: React 非依存の純粋辞書・翻訳解決コア
// - app-schema: Zod スキーマ定義（src/schema。最下層の純粋型・スキーマ層）
// - app-core: 境界検証安全弁と基本計算エンジン群（src/safety, src/engine のタイムライン・状態・ダメージ・リソース等）
// - app-engine-analysis: 上位解析・探索エンジン群（crimebrand_finder / lint / causal_graph および engine バレル）
// - app-data-convicts: 個別コンビクトマスタ YAML 資産（data/master/convicts/。将来のキャラ追加を独立吸収）
// - app-data: ローダおよびその他 5 層 YAML 資産（src/data/, data/）
// - app-ui-logic: React 非依存の純粋 UI コントローラ群（盤面／タイムライン配置、編集コントローラ、YAML 読込）
// - app-ui-shared: 他ペインから参照される共通 UI プリミティブ（LocaleContext / TooltipLayer / MobileEntityCard。循環チャンク防止の単方向共有層）
// - app-ui-board: 2D タクティカル盤面描画群（TacticalBoard＋責務別サブコンポーネント＋BoardActionDock）
// - app-ui-editors: 編成・最適刻印検索・コマンド・ステージ編集ペイン群
// - index: エントリ・3 ペイン統合および閲覧系コンポーネント群（main / App / HeaderBar / InspectorPane / FormulaInspector / TimelinePane 等）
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
    return SRC_I18N_REACT_CONTEXT_RE.test(normalized) ? 'app-ui-shared' : 'app-i18n';
  }

  if (SRC_SCHEMA_RE.test(normalized)) {
    return 'app-schema';
  }

  if (SRC_ENGINE_ANALYSIS_RE.test(normalized)) {
    return 'app-engine-analysis';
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

  if (SRC_UI_SHARED_RE.test(normalized)) {
    return 'app-ui-shared';
  }

  if (SRC_UI_BOARD_RE.test(normalized)) {
    return 'app-ui-board';
  }

  if (SRC_UI_EDITORS_RE.test(normalized)) {
    return 'app-ui-editors';
  }

  // ワークスペース上位パスに /data/ が含まれる環境での誤判定を防ぐため、
  // 5層データ資産（YAML / 5層ディレクトリ）および相対 data/ パスのみを app-data-* へ分類する
  if (DATA_ASSET_RE.test(normalized)) {
    return DATA_CONVICTS_ASSET_RE.test(normalized) ? 'app-data-convicts' : 'app-data';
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
