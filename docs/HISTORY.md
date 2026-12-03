# 変更履歴（HISTORY）

本ドキュメントは `ptn_simulator` のバージョン単位のマイルストーンおよび重要な設計確定事項を記録します。

---

## v0.2.0 — 純粋 TypeScript 計算エンジン・安全式評価器・クロスリファレンス補強・単体テスト整備

- **境界検証の参照整合性補強（`src/safety/safety_guard.ts`）**：
  - `Chart.selected_buffs` の各 ID が参照先 `Stage.stage_modifiers[*].id` に実在することを検証し、未定義 ID の即時棄却および `stage_modifiers` 重複 ID 検出を追加。`docs/specs/data_schema.md` へ規約を同期。
- **ホワイトリスト型・安全式評価器（`src/engine/expr.ts`）**：
  - `eval()` / `new Function()` を一切使用しない独立トークナイザ・再帰下降パーサ・評価器を実装。ドットチェーン参照、論理・比較・`in` 包含・四則演算、およびホワイトリスト関数（`min`, `max`, `count`, `count_unique`, `abs`, `floor`, `ceil`, `round`, `clamp` と単一引数アロー述語）に対応。
  - プロトタイプ汚染キー（`__proto__`, `constructor`, `prototype`）・ゼロ除算・`NaN` / `Infinity`・未登録関数・構文エラー・未知識別子を型付きエラーで安全遮断。
- **15fps 純粋関数シミュレーションエンジン（`src/engine/`）**：
  - `time.ts`：15fps 整数フレーム基準の残り時間／経過時間フォーマットおよび `(abs_f, sub_f, priority, seqOrder)` 厳密比較を実装。
  - `timeline.ts`：`fixed` / `axis_scan` / `distance` の着弾 3 方式、`override_hit_f`、`max_seq`、`requires` 判定、およびブレイク／マーク／バフ／力場の失効を含む離散タイムライン展開を実装。
  - `state.ts`：任意 `(abs_f, sub_f)` および優先度上限に対する決定的スナップショット `getStateAt` を実装（`category: 'switch'` での `last_ult_id` 保護、敵経路線形補間、占有フットプリント、動的コア状態遷移）。
  - `lint.ts`：`INPUT_LOCK_VIOLATION`、`CANCEL_GUARD_VIOLATION`（`movement_switch_cancel` 正規空切替キャンセル許可）、`GLOBAL_INPUT_GAP_WARNING`、`TARGET_NOT_TARGETABLE`、`CORE_NOT_EXPOSED`、`MISSING_SYNERGY_MARK` の 6 種リント検出を実装。
  - `breakdown.ts`：`tag_implications` 展開、`sum` 乗区の加算希釈伸び率（`effectiveGainPct`）、`max` / `max_group` の明示的破棄記録（`discarded_by_max`）、`inactive_condition`（未ブレイク時 `core_break_mul` 含む）、および未解析防御時の `multiplier_only` フォールバックを実装。
- **サブシステム別単体テスト（`tests/engine/`, `tests/safety/`）**：
  - `expr.test.ts`、`timeline_and_state.test.ts`、`lint.test.ts`、`breakdown.test.ts` と共通フィクスチャヘルパを整備し、全 6 ファイル・27 テスト合格および TypeScript strict ビルド通過を確認。

---

## v0.1.0 — プロジェクト基盤・階層化仕様書・Zod スキーマ・境界検証・サンプルデータ確立

- **プロジェクト基盤とライセンス**：
  - Vite + TypeScript（`strict` 有効）+ React + `js-yaml` + `zod` + `vitest` の最小・パーミッシブ系依存構成を確立。
  - ルートに ISC License（`Copyright (c) 2026 Yusuke Nakamura`）を配置し、GitHub Pages 静的配信用ワークフロー（`.github/workflows/deploy.yml`）および相対パス配信設定（`base: './'`）を整備。
- **階層化ドキュメント群の整備**：
  - `README.md`、`SPEC.md`、`docs/CODING_STYLE.md`、`docs/specs/data_schema.md`、`docs/specs/engine_and_ui.md`、`docs/HISTORY.md` を体系化。
- **責務別 Zod スキーマ（`src/schema/`）の構築**：
  - モノリシックな単一定義から `common.ts` / `rules.ts` / `convict.ts` / `master.ts` / `stage.ts` / `roster_chart.ts` / `breakdown.ts` / `index.ts` へ責務分割。
  - 汎用刻印・局長権能・モジュール用スキーマを追加し、図鑑プロフィール・着弾 3 方式・Event Bus リスナー・再構築差分パッチ・ステ変換・スキルクリティカル解放・召喚物継承・エネルギー 4 系統の受け皿を完備。
- **境界検証（`src/safety/safety_guard.ts`）とバンドルローダ（`src/data/loader.ts`）**：
  - ファイルサイズ上限チェック、YAML 構文エラー捕捉、人間可読 Zod エラー整形、クロスリファレンス整合性検証、複数マス占有フットプリントを含む盤面境界検証、`depends_on` 循環参照検出、および `core_spec` 論理矛盾検証を実装。
  - `import.meta.glob` による静的 YAML 一括読込と、最小プレースホルダ UI でのデータセット検証サマリ表示を疎通。
- **最小サンプル YAML と単体テスト**：
  - 5 層すべての最小サンプル YAML（`rules`, `requiem`, `falulu`, `crimebrands`, `chief_potestas`, `modules`, `black_abyss_yakuzo`, `sample_roster`, `yakuzo_sample`）を配置。
  - `tests/schema/sample_data.test.ts` および `tests/safety/safety_guard.test.ts` による自動検証を確立。
