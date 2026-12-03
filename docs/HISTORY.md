# 変更履歴（HISTORY）

本ドキュメントは `ptn_simulator` のバージョン単位のマイルストーンおよび重要な設計確定事項を記録します。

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
