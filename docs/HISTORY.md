# 変更履歴（HISTORY）

本ドキュメントは `ptn_simulator` のバージョン単位のマイルストーンおよび重要な設計確定事項を記録します。

---

## v0.50.1 — 周期マーク消去タイマーの実機 15fps 整合（整数固定周期 38F/23F ＆ ビアンカ P1 初回 +1F 発火）＋ 検証記録追記

- **データ駆動スキーマ ＆ 周期タイマー整数固定ステップ整合（`src/schema/convict.ts`, `src/engine/timeline.ts`）**：
  - `PeriodicMarkConsumerSpecSchema` へ 100% 後方互換のオプショナルフィールド `initial_delay_f?: number`（`>= 0` の整数、省略時は 1 周期後＝`Math.max(1, Math.ceil(interval_frames))` 既定）を追加。
  - `timeline.ts` の `schedulePeriodicMarkConsumerTick` を従来の小数累積丸め（`Math.round(k * interval_frames)` による `38/37/38...` 揺らぎ）から、実機 15fps 規則準拠の **整数切り上げ固定ステップ（`stepF = Math.max(1, Math.ceil(interval_frames))`）** かつ **`firstF = originF + (initial_delay_f ?? stepF)` → `firstF + (tickIndex - 1) * stepF`** の決定論的等差数列へ修正（条件バフ／召喚物有効期間 `[originF, expiresAtF)` の境界非超過を保持）。
- **マルガリータ・ビアンカ実測反映 ＆ ゴールデンテスト物理ロック（`data/master/convicts/{margaret,bianca}.yaml`, `tests/engine/{margaret_and_enemy_summon,reforge_and_bianca,auto_attack}.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`）**：
  - マルガリータ【護衛】周期【破綻】消去を `interval_frames: 38`（`ceil(2.5 × 15)`）へ更新し、実測確定済みの `margaret_auto_weakspot_discretization` を `pending_verifications` から解除。ビアンカ P1『#タグを追記する』周期【破綻】消去を `interval_frames: 23`（`ceil(1.5 × 15)`）・`initial_delay_f: 1` へ更新。両マスタの `pending_verifications` へ未切り分けの破綻多段連鎖ディレイ（`+2F` / `+3F` 帰属）を明記。
  - マルガリータ `15F 必殺 → 20F 初回護衛行動 → 58F → 96F → 134F → 172F`（0F 誤差）およびビアンカ `30F 必殺 → 31F 初回 P1 消去 → 54F → 77F ... 192F`（0F 誤差・`210F` バフ終了境界非超過）・`initial_delay_f` 省略＆小数 `interval_frames` 切り上げ互換テストを追加し、`APP_VERSION === '0.50.1'` を同期。
- **検証記録・仕様書同期（`docs/AUTO_ATTACK_VERIFICATION.md`, `SPEC.md`, `docs/specs/{data_schema,engine_and_ui}.md`）**：
  - `docs/AUTO_ATTACK_VERIFICATION.md` へ周期タイマー整数固定周期則・マルガリータ／ビアンカ 15fps 実測記録・破綻多段連鎖 4 連写記録（`+0F → +2F → +3F`）および効果別ディレイ帰属の検証 TODO チェック項目を追記し、仕様書群を横串同期。型チェック 0 エラー・本番ビルド警告ゼロ・全 47 テストファイル / 360 テスト合格を確認して `v0.50.1` へ更新。

---

## v0.50.0 — 通常攻撃モーションサイクル ＆ 15fps 自動 AA・移動キャンセル（AC）純粋エンジン基盤 ＋ 人間向け検証記録・TODO ドキュメント新設

- **100% 後方互換のデータ駆動スキーマ ＆ 安全弁拡張（`src/schema/{roster_chart,convict,common}.ts`, `src/safety/safety_guard.ts`, `src/ui/chart_editor.ts`）**：
  - `ChartFileSchema` へオプトイン `auto_attack_mode?: 'off' | 'on'`（既定 `'off'` で既存公開 3 チャート・全既存テスト 100% 非破壊、`serializeChartToYaml` ラウンドトリップ対応）を追加。
  - `ConvictSchema` へ `AutoAttackSpecSchema` / `AutoAttackMotionSchema` / `AutoAttackOverrideSpecSchema`（`acquire_delay_f`, `move_lock_f`, `motions[*].{id, duration_f, guarantee_f, steps, energy_gain}`, `overrides[*].{id, required_self_buff_id, action_id, motions, reset_cycle_on_enter, reset_cycle_on_exit, suppress_legacy_action_ids}`）を、`ActionSpecSchema` へ `cast_lock_f` / `cancelable_from_f` を追加し、`safety_guard.ts` へ `auto_attack` 内モディファイアのバケット検証を統合。
- **15fps 自動通常攻撃・モーションサイクル・AC 純粋エンジン ＆ タイムライン／リソース／ログ統合（`src/engine/{auto_attack,timeline,resources,index}.ts`, `src/ui/log_export.ts`, `src/i18n/locales/{ja,en}.ts`）**：
  - 特定キャラ ID ハードコードゼロの純粋状態機械 `src/engine/auto_attack.ts` を新設し、待機（Idle）索敵遅延 `acquire_delay_f`（開幕・戦闘途中侵入へ同一適用）・移動後ロック `move_lock_f`・保証フレーム通過時のみ進行する `motionIndex` と累積 `attackCount` の厳密分離・後隙 AC と保証前早すぎキャンセル（不発＆段維持）・遠距離弾（`offset_f > guarantee_f`）の保証通過後着弾成立・必殺詠唱硬直 `cast_lock_f` と `cancelable_from_f` 硬直モーキャン・不発移動／召喚物移動の完全非干渉・15fps 階段式攻速スケーリング（`acquire_delay_f` / `move_lock_f` 非対象・安全下限クランプ）・`auto_attack` 未定義キャラの `Math.ceil(15 / base_atk_speed)` 単段フォールバックを実装。
  - 生成された自動 AA イベントを `timeline.ts` メインイベントループ（バフ／デバフ・マーク・`on_normal_attack` 刻印・HP トラッカー完全連動、同フレーム移動 AC 時の `self_attack_range` 座標スナップショット保護）および `resources.ts`（`normal_attack_energy`・モーション単位 `energy_gain` 上書き）の固定点収束へ統合し、`SimulationTimeline` へ `autoAttackSpans` / `castCancelSpans` を構造化出力、`log_export.ts` へ日英診断ログを統合。
- **ビアンカ実機 15fps 実測ゴールデンデータ ＆ 単体テスト物理ロック（`data/master/convicts/bianca.yaml`, `tests/engine/auto_attack.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`）**：
  - ビアンカへ候補 A 暫定正本（`acquire_delay_f: 1, move_lock_f: 0`、通常 2 段 `16F` 保証 `9F/10F`、必殺 `cast_lock_f: 20, cancelable_from_f: 1`、強化通常【フォーカス】`23F` 保証 `18F`）を反映し、未確定境界 4 項目を `pending_verifications` へ透明登録（P1 1.5 秒周期【破綻】自動消去の独立稼働を維持）。
  - `tests/engine/auto_attack.test.ts`（11 テスト）で全実測ゴールデンケース（放置 `10/27/42/59/74F`・途中侵入 `17F→27F`・連続 AC `10/20/29F`・後隙 AC `15F→25F` ＆ 1F 早すぎキャンセル `24F→34F`・必殺無キャンセル `53/76/99F`・必殺 AC `22F→40F`・候補 B 互換・不発移動／召喚物移動非干渉・攻速スケーリング＆遠距離弾＆ラビリンス AC→EG 固定点収束・既存 3 チャート非破壊＆ログ出力・P1 独立動作）を 0F 誤差で物理ロック。
- **人間向け検証記録＆TODO ドキュメント新設 ＆ 仕様書同期（`docs/AUTO_ATTACK_VERIFICATION.md`, `README.md`, `SPEC.md`, `docs/specs/{data_schema,engine_and_ui}.md`）**：
  - 15fps 階段式攻速の仕様と落とし穴・ビアンカ実機検証ログと確定法則・候補 A vs 候補 B 比較表・実測手順＆判定表付き 6 件の検証 TODO チェックリストをまとめた `docs/AUTO_ATTACK_VERIFICATION.md` を新設し、全仕様書・索引を横串同期。型チェック 0 エラー・本番ビルド警告ゼロ・全 47 テストファイル / 358 テスト合格を確認して `v0.50.0` へ更新。

---

## v0.49.0 — かんたんリプレイのメモ第 4 カラム横配置（縦圧縮）＆ コマンドメモ GUI 編集対応

- **かんたんリプレイ行の PC 4 カラム横配置＆縦圧縮（`src/ui/InspectorPane.tsx`, `src/ui/styles.css`）**：
  - デスクトップの `.easy-replay-row` を **4 カラムグリッド（`grid-template-columns: 8.6rem 7.4rem minmax(0, 1.15fr) minmax(9rem, 0.85fr)`：時刻｜アクター｜行動・対象・結果｜メモ）** へ拡張し、従来第 3 カラム下段にあったメモを控えめな左区切り線付きの第 4 カラム（`.easy-replay-note-col`）へ横配置するとともに、詳細ログ同等以上の文字サイズ・高コントラストを維持したまま行上下パディング・行間を引き締めて縦幅を圧縮。
  - 閲覧モードでメモが空の行は `.no-note-col` により `.easy-replay-body` を第 3〜4 列へ貫通展開（`grid-column: 3 / -1`）して長いスキル名の不要折り返しを抑止。狭幅デスクトップや UI 倍率 130% 環境向けに `@container easy-replay-list (max-width: 34rem)` の安全な 3 列折り返しフォールバックを備え、モバイル（`360px` 縦・横）では 2 カラムヘッダ直下へ本文列・メモ列（ともに `grid-column: 1 / -1`）を縦積みして横オーバーフローゼロ・PC 3 ペイン＆固定高 Row 3 の 0px レイアウト不変・ネイティブ `title` 不使用を維持。
- **純粋コマンドメモ編集ヘルパ ＆ GUI 双方向メモ編集（`src/ui/chart_editor.ts`, `src/ui/useChartEditor.ts`, `src/ui/CommandEditorPane.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/shortcuts.ts`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - 純粋関数 `updateCommandMemo` およびフック `handleUpdateCommandMemo` を新設し、前後空白トリム・空文字による `memo` プロパティ削除（YAML 出力からの clean 省略）・無変化時の同一参照返却（不要な Undo 履歴抑止）・方式 A `LocalizedText` マップ保持・2 人スワップ統合行における副コマンド（`secondaryCommandId`）の幽霊メモ防止同期を実現。Undo/Redo・Chart YAML コピー＆保存・構造化ログ出力へ自動反映。
  - 編集モード（`isEditMode === true`）のかんたんリプレイ第 4 カラムから既存メモクリックまたは控えめな `+ メモ` ボタンでインライン編集を開き、`Enter`／フォーカス外れ確定・`Escape` キャンセル・空文字削除が可能（閲覧モード時は表示専用、編集操作は `stopPropagation()` ＆ IME `isComposing` 保護で親行シーク・グローバルショートカット・`Escape` 誤爆を防止）。
  - `[編集]` タブ（`CommandEditorPane.tsx`）のメモ入力欄をローカル下書きバッファ方式＋`[消去]` ボタンへ刷新し、従来のキー入力ごとトリムによるスペース入力消失および 1 文字単位 Undo 肥大化を解消。あわせて `shortcuts.ts` / `App.tsx` へ IME `isComposing` 保護を統合し、日英 i18n キーを 1:1 同期。
- **単体テスト補強 ＆ バージョン・仕様書同期（`tests/ui/{chart_editor,easy_replay_feed,mobile_layout,playback_and_filters,shortcuts}.test.ts`, `package.json`, `package-lock.json`, `README.md`, `SPEC.md`, `docs/specs/engine_and_ui.md`）**：
  - `updateCommandMemo`（設定・変更・トリム・空削除・無変化・Undo/Redo・多言語マップ・2 人スワップ副コマンド同期・YAML ラウンドトリップ・構造化ログ連携）、PC 4 カラムグリッド＆メモなし連結展開＆モバイル 360px 封じ込め＆IME/伝播保護 CSS/TSX ロック、`shortcuts.ts` IME 抑止、および `APP_VERSION === '0.49.0'` を単体テストで物理ロックし、型チェック 0 エラー・本番ビルド警告ゼロ・全 46 テストファイル / 347 テスト合格を確認して `v0.49.0` へ更新。

---

## v0.48.4 — バフ帯・15fps詳細ログ時刻列へのフレーム数併記 ＆ 解像度モード名の先頭番号削除

- **`[ログ]` タブ（バフ帯・15fps詳細）時刻列への整数フレーム数サブ行追加（`src/ui/view_helpers.ts`, `src/ui/InspectorPane.tsx`, `src/ui/styles.css`）**：
  - 純粋ヘルパ `formatLogFrameSubLabel` を新設し、時間表記が `remaining` / `elapsed` の場合に既存表記規約（`formatFrameLabel`: `132F`、時停 `sub_f > 0` 時は `132F.1`）を返し、`frame` 表記時は上段との二重表示を自動抑止するため `null` を返却（かんたんリプレイ側も同一ヘルパ経由で非重複整合）。
  - `.log-row` 第 1 カラムを `.log-time-col`（`.log-time` ＋控えめな `.log-time-sub`・等幅 `tabular-nums`・左揃え／上揃え）へ整備し、PC 固定 3 カラム（`8.6rem 6.8rem minmax(0, 1fr)`）・3 ペイン配置・固定高 Row 3 の 0px レイアウト不変、モバイル `360px` 横オーバーフローゼロ、ネイティブ `title` 属性ゼロ、および既存クリックシーク・`hitKey` 選択・因果ハイライト・フィルタ機能の 100% 非破壊を維持。
- **解像度モード名の先頭番号削除（`src/i18n/locales/{ja,en}.ts`）**：
  - ヘッダおよびモバイルメニューの解像度切替ラベル `header.res1Label` / `header.res2Label` / `header.res3Label` から先頭の不要な連番（`1: ` / `2: ` / `3: `）を取り除き、日本語 `かんたんリプレイ` / `バフ帯` / `15fps詳細`・英語 `Easy Replay` / `Buffs` / `15fps` へ統一（`1` / `2` / `3` キーボードショートカット機能およびショートカット案内ツールチップ／モーダルは維持）。
- **回帰テスト補強 ＆ バージョン・仕様書同期（`tests/ui/{playback_and_filters,mobile_layout}.test.ts`, `tests/i18n/i18n.test.ts`, `docs/specs/engine_and_ui.md`, `package.json`, `package-lock.json`）**：
  - `formatLogFrameSubLabel` の `remaining`/`elapsed`/`frame`・`sub_f > 0`・重複抑止、`.log-row` / `.log-time-col` / `.log-time-sub` の PC 3 カラム＆モバイル封じ込め CSS/TSX ロック、日英解像度モード名の先頭番号なし＆ショートカット案内維持、および `APP_VERSION === '0.48.4'` を単体テストで物理ロックし、型チェック 0 エラー・本番ビルド警告ゼロ・全 46 テストファイル / 345 テスト合格（`--maxWorkers=2`・単独実行確認）を確認して `v0.48.4` へ更新。

---

## v0.48.3 — 周期マーク消去（`periodic_auto`）の由来ソース名明示（UI 詳細ログ＆構造化ログ出力）

- **データ駆動の由来ソースメタ情報付与（`src/schema/convict.ts`, `src/engine/timeline.ts`, `data/master/convicts/{bianca,margaret}.yaml`）**：
  - `PeriodicMarkConsumerSpecSchema` へオプショナルな多言語 `label?: LocalizedText` を追加し、ビアンカ P1（`P1『#タグを追記する』` / `P1 '#AddTag'`）およびマルガリータ【護衛】（`【護衛】` / `[Escort]`）へ設定。
  - `TimelineEvent`（`kind: 'mark_consume'`）へオプショナルな `sourceModifierId` / `sourceLabel` メタフィールドを追加し、`resolvePeriodicMarkConsumerSource` により「明示 `label` → `required_stack_buff_id` / `required_self_buff_id` のモディファイア `label` → `consumer_state_marker_id` の `label` → `trigger_action_ids[0]` のアクション `name` → `spec.id`」の優先順で特定キャラ ID ハードコードなしに自動解決（実行アクター `consumerUnitId` や下流の破綻連鎖・スタック消費計算は一切非破壊）。
- **UI 詳細ログ・ツールチップ・構造化ログ出力＆日英 1:1 同期（`src/ui/{types,view_helpers,log_export,InspectorPane}.ts(x)`, `src/i18n/locales/{ja,en}.ts`）**：
  - 共通純粋ヘルパ `formatMarkConsumeSourceLabel` を新設し、構造化ログ出力（`log_export.ts`）の `mark_consume` 行へ由来ユニット・由来効果名を併記（例：`(-1, periodic_auto / ビアンカ P1『#タグを追記する』)` と `(-1, periodic_auto / マルガリータ【護衛】)`）。
  - UI 詳細ログ（`buildLogRows`）へ `mark_consume` 行（`detailBadge: 'MARK'`・由来ソース名表示）を追加し、`InspectorPane.tsx` にて由来ソース・発火種別・実行アクター・関連バフ ID を共通 `useTooltip`（ネイティブ `title` ゼロ・PC 0px レイアウト不変・モバイル 360px 折り返し維持）で表示。
- **回帰テスト補強 ＆ バージョン・仕様書同期（`tests/ui/{log_export,playback_and_filters}.test.ts`, `docs/specs/engine_and_ui.md`, `package.json`, `package-lock.json`）**：
  - マルガリータ×再構築ビアンカシナリオにおけるビアンカ P1 対マルガリータ【護衛】のエンジンイベント・UI 詳細ログ・構造化ログの日英区別出力、および `spec.label` 省略時のモディファイア名自動フォールバックを単体テストで物理ロックし、型チェック 0 エラー・本番ビルド警告ゼロ・全 46 テストファイル / 344 テスト合格（`--maxWorkers=2`・単独実行確認）を確認して `v0.48.3` へ更新。

---

## v0.48.2 — かんたんリプレイ行の固定幅 3 カラム構造化（詳細ログ準拠の縦スキャン視認性改善）

- **固定幅 3 カラムグリッドへの刷新（`src/ui/InspectorPane.tsx`, `src/ui/styles.css`）**：
  - 従来のフル幅 2 段レイアウト（`.easy-replay-main` / `.easy-replay-core` による行動・対象・メモの左端回り込み）を廃止し、詳細ログ（`.log-row`）準拠の **固定幅 3 カラムグリッド（`grid-template-columns: 8.6rem 7.4rem minmax(0, 1fr)`・`align-items: start`・`column-gap: 0.68rem`）** へ刷新。
  - 第 1 カラム（`.easy-replay-time-col`）へ `formatShortTime` 準拠の等幅 `tabular-nums` 時刻（`0.98rem`）＋下段の控えめな `#連番`・`NF` サブ行（`0.9rem`）を縦一直線に揃え、第 2 カラム（`.easy-replay-actor-col`）へ控えめな特化カラードット＋高コントラストなキャラ名／`局長`（`1.04rem`）を固定幅で独立配置。
  - 種別バッジ・スキル固有名称（移動／入替時は座標経路を 1 行目へ並列）・対象チップ・与ダメ倍率／破核／ディレイ／権能判定バッジ（`.easy-replay-meta`）・折り返し全文メモ（`.easy-replay-note`）のすべてを第 3 カラム（`.easy-replay-body`）内側だけで完結させ、左 2 列の真下を常にクリーンな余白として縦スキャン視認性を改善。
  - モバイル（`360px` 縦・横）では固定幅時刻列（`7.8rem`）＋アクター名列の 2 カラムヘッダ直下へ左インデント・区切り線付きの本文列（`grid-column: 1 / -1`）を配置し、PC 3 ペイン＆固定高 Row 3 の 0px レイアウト不変・`--ui-scale` 100/115/130% 比例連動・モバイル横オーバーフローゼロ・ネイティブ `title` 不使用（共通 `useTooltip` のみ）・既存操作 100% 非破壊を維持。
- **回帰テスト補強 ＆ バージョン・仕様書同期（`tests/ui/{easy_replay_feed,mobile_layout,playback_and_filters}.test.ts`, `docs/specs/engine_and_ui.md`, `package.json`, `package-lock.json`）**：
  - `tests/ui/easy_replay_feed.test.ts` および `tests/ui/mobile_layout.test.ts` へ固定幅 3 カラムグリッド・左 2 列回り込み防止（`.easy-replay-meta` / `.easy-replay-note` の `.easy-replay-body` 内包）・旧レイアウトクラス排除・モバイル 360px 折り返し＆幅封じ込めの CSS/TSX 回帰ロックを追加し、型チェック 0 エラー・本番ビルド警告ゼロ・全 46 テストファイル / 342 テスト合格（`--maxWorkers=2` および単独実行確認）を確認して `v0.48.2` へ更新。

---

## v0.48.1 — かんたんリプレイモードのログ（フィード）文字サイズ・コントラスト・2段カード視認性改善

- **詳細ログ以上のタイポグラフィ＆高コントラスト化（`src/ui/styles.css`, `src/ui/InspectorPane.tsx`, `src/ui/easy_replay_feed.ts`）**：
  - 「1. かんたんリプレイ」フィード内の全テキスト（行基本サイズ `1.04rem`、時刻 `1rem`、フレーム／連番 `0.92rem`、アクター名 `1.08rem`、行動名 `1.02rem`、種別・数値バッジ `0.9rem〜0.92rem`、対象チップ・補足メモ `0.96rem`、フェーズ見出し `0.95rem`、ツールバー操作ボタン `0.88rem〜0.94rem`）を詳細ログ（`.log-row`）と同等以上の `rem` サイズ（`--ui-scale` 100% / 115% / 130% 比例連動）へ引き上げ、`0.72rem〜0.77rem`（10px〜11px 相当）の極小補助文字を撤廃。
  - `0F` 初期表示を含む未到達行（`.easy-replay-row.is-future`）に掛かっていた `opacity: 0.72` の全体減光を廃止して `opacity: 1`＋背景トーン差の区別へ改め、時刻・フレーム・対象・メモの暗背景上コントラストを抜本改善するとともに、アクティブ行／現在フレーム一致行およびピル型フェーズ見出しの視認性を強化。
- **左右間延びの解消＆スキル固有名称・全文メモの自然な 2 段カード配置（`src/ui/InspectorPane.tsx`, `src/ui/easy_replay_feed.ts`, `src/ui/styles.css`）**：
  - `margin-left: auto` で右端へ飛ばされていた対象・数値群（`.easy-replay-right`）を廃止し、上段「連番・時刻・アクター・行動バッジ・スキル固有名称」／下段左寄せ「対象＆座標・ダメージ・破核・遅延・権能判定」（`.easy-replay-meta`）／折り返し全文メモ行（`.easy-replay-note`）の自然な視線フローへ再構成。
  - 純粋ヘルパ `formatEasyReplayActionName` を `src/ui/easy_replay_feed.ts` へ追加し、従来 `makeCompactActionName` で隠蔽・省略されていたスキル固有名称（例：`必殺『幸福降臨式』` → `『幸福降臨式』`、`必殺4 挽歌-憤怒の炎` はそのまま保持）を切り詰めず表示。
  - PC 3 ペイン配置および固定高 Row 3 の 0px レイアウト不変、モバイル 360px 横オーバーフローゼロ、ネイティブ `title` 属性ゼロ（共通 `useTooltip` のみ）、およびクリックシーク・ピン留め・ログコピー／保存等の既存機能 100% 非破壊維持を保持。
- **回帰テスト補強 ＆ バージョン・仕様書同期（`tests/ui/easy_replay_feed.test.ts`, `tests/ui/playback_and_filters.test.ts`, `docs/specs/engine_and_ui.md`, `package.json`, `package-lock.json`）**：
  - `tests/ui/easy_replay_feed.test.ts` へ `formatEasyReplayActionName` の単体テストおよび詳細ログ基準サイズ対比・`is-future` 非減光・折り返し・2 段カード構成の CSS/TSX 回帰ロックを追加し、型チェック 0 エラー・本番ビルド警告ゼロ・全 46 テストファイル / 342 テスト合格（`--maxWorkers=2`・単独実行確認）を確認して `v0.48.1` へ更新。

---

## v0.48.0 — ガオ必殺即時発動化（マス指定撤去）＆ 移動可能な味方召喚物汎用基盤・【七星】盤面 D&D 移動対応

- **ガオ必殺『吉星高照』の即時発動化（マス指定撤去：`src/ui/{chart_editor,BoardActionDock,TacticalBoardHudOverlays,TacticalBoard,CommandEditorPane}.ts(x)`）**：
  - `inspectActionTargeting` が `area_anchor: 'caster'` を含む全自己起点スキルを `targetMode: 'instant', requiresTile: false` として判定するように修正し、`castSkillOnBoard` でも即時発動スキルへ不要な `target_pos` / `target_unit` を付与しない設計へ統一。ガオ必殺『吉星高照』が実機どおりマス指定なしでガオ本体周囲 3×3（および【七星】存在時は七星周囲 3×3）へ即座に発動できるようになり、ポップアップ／ドックの誤ドラッグ抑止および `[編集]` タブの「即時発動（マス指定不要）」表示へも同期。
- **移動可能な味方召喚物の汎用スキーマ・安全弁・純粋エンジン基盤（`data/master/convicts/owo.yaml`, `src/schema/{common,convict,roster_chart}.ts`, `src/safety/safety_guard.ts`, `src/engine/{timeline,state,resources,lint,crimebrand_finder}.ts`）**：
  - `MoveTriggeredSummonSpecSchema` および `SummonEffectSchema` へ `movable?: boolean`（既定 `false`、`enemy_targetable` は常に `false`）を追加し、ガオ【七星】へ `movable: true` を設定。`ChartCommandSchema` へオプショナル `summon_id` と単一主体識別ヘルパ `getCommandMoverKey`、`resolveConvictSummonSpec` / `listConvictMovableAllySummons` を追加し、`safety_guard.ts` で未定義召喚物 ID・局長指定・非移動アクション指定を厳格検証。
  - `timeline.ts` / `state.ts` / `resources.ts` / `lint.ts` で味方召喚物移動を時系列解決し、移動回数 1 消費・`stage.move_restriction`（`anchor: 'unit'` 時は当該召喚物座標起点）・不可分 2 者スワップ（味方本体⇔召喚物［ガオ本体⇔【七星】の CT 消化前後・両順序含む］および移動可能召喚物同士、ペア 1 消費・範囲外時ペア同時不発）・1F 能動コマンド排他制限（`stage.move_restriction` 不発移動の座標追従含む）・移動トリガー召喚／詠唱キャンセル／開幕召喚ガード／`lastMovedAllyId` との非干渉保証・未召喚／`movable: false` 召喚物移動の不発保護と `ALLY_SUMMON_MOVE_INVALID` リント（全 29 種）を統合。移動後の召喚物座標が `BattleSnapshot.allySummons`・`summon_co_cast` アンカー・P2 `spatial_aura` 範囲へ即時追従。
- **盤面 D&D・コマンド編集・タイムライン・構造化ログ・i18n・単体テスト（`src/ui/{board_hud,chart_editor,useChartEditor,TacticalBoard,TacticalBoardEntities,TacticalBoardOverlays,CommandEditorPane,transient_warning,easy_replay_feed,log_export,view_helpers}.ts(x)`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`, `tests/{engine,ui}/*.test.ts`, `package.json`, `package-lock.json`）**：
  - 編集モードで `movable: true` の味方召喚物トークン（【七星】）を直接 D&D 移動・味方本体との双方向スワップ・移動制限ガイド表示・不発プレビュー・1 操作 Undo/Redo に対応（同マス共存時もトークン独立操作、`movable: false` 召喚物はドラッグ不可維持）。
  - `[編集]` タブの移動主体（本体／召喚物）切替、タイムラインピン・一時警告バナー・かんたんリプレイ・構造化ログ出力・Chart YAML ラウンドトリップ、および日英 1:1 i18n を完全同期。
  - `owo_and_reforge_aura.test.ts` / `move_limits.test.ts` / `chart_editor.test.ts` / `board_hud.test.ts` へ 6 テストケースを追加し、全 46 テストファイル / 340 テスト合格（`--maxWorkers=2`・単独実行確認）・型エラーゼロ・ビルド警告ゼロを確認して `v0.48.0` へ更新。

---

## v0.47.0 — 同フレーム同時発生ダメージのヒット切替 UI ＆ 因果グラフ／計算式連動

- **同フレーム全ダメージヒットの純粋解決＆単一状態管理（`src/ui/view_helpers.ts`, `src/ui/types.ts`, `src/engine/causal_graph.ts`, `src/App.tsx`）**：
  - `listSameFrameDamageHits` および `resolveSameFrameDamageHitSelection` を `src/ui/view_helpers.ts` へ新設し、現在の `abs_f` に存在する `DamageLedger` 上の全ダメージヒットを `(subF, priority, seqOrder, hitId)` の決定論的順序で漏れなく列挙・解決する純粋モデルを整備。フレーム移動時に前フレームの `selectedDamageHitKey` が新フレームに存在しない場合は、対象敵・直前選択ユニット・非 DoT 優先の自然な既定ヒットへ自動フォールバックし無効参照を残さない設計とした。
  - `buildBreakdownCausalTimeline`（`src/engine/causal_graph.ts`）へ `options.eventId` 厳密照合を追加し、`resolveBreakdownMaxPriority` へヒット固有 `priority` 対応を追加。マルガリータ【護衛行動】（`pri 42`）→ デバフ付与（`pri 43`）→ ビアンカ【特殊フォーカス】（`pri 44`）のような同一フレーム内の連鎖追撃ヒットでも、自動モードで `DamageLedger` と完全一致する `breakdown`・`evalSnapshot`・`BreakdownCausalTimeline` を観測できるよう修正。
- **コンパクトヒット切替ストリップ ＆ 履歴／ログ／タイムライン連動・i18n・単体テスト（`src/ui/SameFrameHitSwitcher.tsx` 新設, `src/ui/FormulaInspector.tsx`, `src/ui/BreakdownCausalTimeline.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/TimelinePane.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`, `tests/ui/{causal_link,playback_and_filters}.test.ts`, `package.json`, `package-lock.json`）**：
  - 同一フレームに 2 件以上のダメージヒットが存在する場合のみ表示する `SameFrameHitSwitcher`（1 ヒット以下時は非描画でノイズゼロ、ネイティブ `title` ゼロ＆共通 `useTooltip`、PC 0px レイアウト不変、モバイル 360px 横オーバーフローゼロ）を `FormulaInspector` 操作部直下および `BreakdownCausalTimeline` ヘッダ直下の双方へ配置。
  - 計算式タブのダメージ発生履歴行（表示中ヒット強調バッジ付き）・`[ログ]` タブのダメージ着弾行・下段タイムラインの `hit_dmg` ピンそれぞれに `hitKey` 選択を結線し、任意ヒットのクリックでフレーム移動と同時に計算式詳細・着弾成立タイムラインが対象ヒットへ切り替わるよう統一。
  - `tests/ui/causal_link.test.ts` へマルガリータ×ビアンカ×ガオ同フレーム連鎖ヒットの全件列挙・`selectedHitKey` 切替による `breakdown`／`causal_graph` 同期・フレーム移動フォールバック・0/1 ヒット時クリーン挙動・ログ＆タイムライン `hitKey` 結線の単体テストを追加し、全 46 テストファイル / 334 テスト合格・型エラーゼロ・ビルド警告ゼロを確認して `v0.47.0` へ更新。

---

## v0.46.0 — 盤面 UI 視覚強化：味方召喚物トークン描画 ＆ 選択・ホバー時の現在有効射程／空間オーラ範囲ハイライト

- **純粋盤面トークン＆フォーカス範囲算出ヘルパ新設（`src/ui/board_hud.ts`）**：
  - `resolveBoardAllySummonTokens` を追加し、`BattleSnapshot.allySummons` から生存中の味方召喚物トークン（日英名称・短縮表記・召喚主の特化カラー継承・永続／時限の残り持続フレーム・有効／未開放空間オーラ要約・同マス共存状態 `solo` / `with_ally` / `with_enemy` / `with_giant_boss` / `crowded` に応じたコンパクト化＆SVG 座標オフセット）を React/DOM 非依存の純粋関数で算出。
  - `resolveBoardFocusRangeOverlay` を追加し、味方本体または味方召喚物のフォーカス（ホバー優先 ＞ クリック選択）に対する現在有効攻撃射程（`resolveSnapshotUnitAttackRangeTiles` 連携・動的再構築／バフ反映＆失効復元・未定義キャラ非描画）と `spatial_aura` 範囲（`body_only` / `summon_only` / `overlap` 分類・再構築 `all_board` 2 重化モード対応）を単一ソースで算出。スキル範囲プレビュー・味方 D&D・移動制限ガイド・盤面マス指定・ステージ編集中の操作優先自動抑制（`BoardFocusOverlaySuppression`）を組み込み。
- **2D 盤面 SVG 描画・選択連携・モバイル詳細カード・i18n ＆ 単体テスト（`src/ui/TacticalBoard.tsx`, `src/App.tsx`, `src/ui/MobileEntityCard.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`, `tests/ui/{board_hud,playback_and_filters}.test.ts`, `package.json`, `package-lock.json`）**：
  - `TacticalBoard.tsx` へ六角形の味方召喚物トークン、フォーカス時の召喚主への破線リンク曲線、現在有効攻撃射程オーバーレイ、空間オーラ範囲＆重複斜線ハッチ、`all_board` 時の盤面外周枠＋下端ピル、味方ツールチップの射程／オーラ要約行、および固定高 `.board-footer` の条件付き凡例スウォッチを 0px レイアウトシフト・ネイティブ `title` ゼロ（共通 `useTooltip`）で実装。
  - `App.tsx` へ `selectedAllySummonId` 選択状態（トグル・`Escape`／空きマス／チャート切替クリア）を結線し、`MobileEntityCard.tsx` へ `ally_summon` 種別タグを追加してタッチ環境の詳細確認にも対応。
  - `tests/ui/board_hud.test.ts` へ味方召喚物トークン（ガオ【七星】・チェルシー伯爵【シトリー】・共存オフセット）、ビアンカ／EMP 有効射程の動的パッチ反映＆復元、ガオ S0／S1／召喚物フォーカス／再構築Ⅳ `all_board` 2 重化オーラ分類、および各種操作中抑制の 5 テストケースを追加（全 46 テストファイル / 332 テスト合格・型エラーゼロ・ビルド警告ゼロを確認して `v0.46.0` へ更新）。

---

## v0.45.0 — S 級エンデュア『ガオ（OwO）』収録（極域再構築Ⅰ〜Ⅳ）＆ 召喚連動・空間オーラ・再構築バフ乗算汎用基盤

- **汎用スキーマ・純粋エンジン基盤拡張（`src/schema/{common,convict}.ts`, `src/engine/{reforge,timeline,state,resources,breakdown}.ts`, `src/ui/log_export.ts`）**：
  - **移動トリガー自動召喚＆味方召喚物ライフサイクル**：`Convict.move_triggered_summons`（`place_at: 'from_pos' | 'to_pos'`, `cooldown_frames`, `delay_frames`, `max_active` 置換制御）および `ally_summon_spawn` / `ally_summon_despawn` イベント・`BattleSnapshot.allySummons` を追加。残移動不足・移動範囲制限外による不発移動を固定点収束で完全除外し、不可分 2 人スワップでの実移動は同フレームスナップショットへ原子反映。`ModifierSpec.require_active_summon_id` および `EnergyRecoveryBonusSpec.require_active_summon_id` で召喚生存連動をデータ駆動化。
  - **召喚物連動同時発動＆常駐空間オーラパッチ**：`ActionSpec.summon_co_cast`（フレームズレ受け皿 `summon_delay_frames`・`anchor_mode: 'summon_pos' | 'inherit_target'`）、`ActionEventStep.area_anchor`、`EffectAtom(buff).area_filter_allies` / `exclude_self`、および `ModifierSpec.spatial_aura` ＋再構築 `passive_patches`（パッシブ置換無効化・オーラ範囲拡大／スタック上限／対象フィルタ書換）を実装。
  - **再構築バフ持続延長＆乗算スケール＆高速経路最適化**：`ReforgeActionPatch.buff_duration_delta_f`、再構築 `energy_recovery_bonuses`、および `ReforgeBuffMultiplierSpec`（`resolveReforgeBuffMultiplier`：対象バフ ID 群限定および特定マーク所持者限定の乗算スケール）を実装。あわせて `breakdown.ts` の空バケット遅延確保・`state.ts` の非再構築ゼロアロケーション高速経路を整備し、`crimebrand_finder` `< 500ms` 応答予算を保全。
- **マスタデータ収録 ＆ 単体テスト拡充（`data/rules/rules.yaml`, `data/master/convicts/owo.yaml`, `tests/engine/owo_and_reforge_aura.test.ts`, `tests/schema/convicts_catalog.test.ts`, `package.json`, `package-lock.json`）**：
  - `data/rules/rules.yaml` へ【宝珠】マーク（`pearl_mark`）および非乗区耐久ステータスバケット（`hp_pct`, `dmg_reduction_pct`, `healing_received_pct`）を追加。
  - 21 体目コンビクトとして S 級エンデュア『ガオ（OwO / MBCC-S-168）』（通常仕様＋極域再構築段階Ⅰ〜Ⅳ全 14 アンカー・累計コスト上限 21・深化 HP `+3600` / DEF `+80`・未実測 4 項目の日英 `pending_verifications`）を収録。
  - 新設 `tests/engine/owo_and_reforge_aura.test.ts` で移動召喚・CT 300F・不発移動非召喚・2 コア破壊＆重複不可クリ率／ATK・【宝珠】1〜2 層・回能 `+24% + +15%`・P2 戦場全体 2 重化・実機確定乗算検算（クリ率 `46.875%` / 枷 3 ATK `18.75%` / P2 2 重 ATK `20%`［合算 `38.75%`］ / 【宝珠】与ダメ `25%`）を物理ロックし、全 46 テストファイル / 327 テスト合格・型エラーゼロ・ビルド警告ゼロを確認して `v0.45.0` へ更新。

---

## v0.44.0 — ステージ移動回数・回復フック ＆ 汎用レンジ移動範囲制限

- **ステージ・スキル・バフ・刻印の移動回数＆移動制限スキーマ拡張（`src/schema/{stage,common,master}.ts`, `src/safety/safety_guard.ts`, `data/stages/black_abyss_{yakuzo,waves_sample}.yaml`）**：
  - `StageSchema` へオプショナル `move_limit`（未指定時無制限・100% 後方互換）・`initial_moves`（`<= move_limit` 検証＆安全クランプ）・`move_restriction: ConcreteAreaSpec`・`move_restriction_anchor: 'unit' | 'board'`（既定 `'unit'`）・ステージ移動回数回復イベント `move_recovery_events`（`at_frame` / `periodic` / `on_wave_start` / `on_core_break` / `on_enemy_defeat`）を追加し、`safety_guard.ts` へ重複 ID・未定義 Wave／ステージバフ参照チェックを統合。
  - 将来のキャラ・バフ・刻印向け汎用移動回数回復フックとして `EffectAtom` の `move_count`、`ModifierSpec` の `move_count_gain` / `move_count_gain_interval_f` / `allow_move_overflow`、`Crimebrand` の `opening_move_count_gain` および `CrimebrandTriggerSpec` の `move_count_gain` / `allow_move_overflow` を整備。公開暗域 2 ステージへ実機準拠の `move_limit: 35` を設定し、公開 3 チャート全件の移動不発 0・警告 0 を検証。
- **純粋エンジン移動回数トラッキング・回復・範囲制限・完全不発＆リント統合（`src/engine/{area,timeline,resources,state,lint}.ts`）**：
  - `src/engine/area.ts` へ `resolveStageMoveAllowedTiles` / `isMoveTargetAllowedByRestriction` を追加し、`resources.ts` / `timeline.ts` / `state.ts` で通常移動 `1` 消費・不可分 2 人スワップ（同一 `input_f`, `|sub_f_A - sub_f_B| <= 1`）ペア全体 `1` 消費・スキル自己移動 `moves_to_target` `0` 消費、時系列 `(abs_f, sub_f, priority)` 回復適用（既定 `move_limit` クランプ・`allow_move_overflow: true` 超過許容）、および残 0 枯渇／範囲制限外時の完全不発（残回数非消費・座標不変・2 人スワップ範囲外時のペア同時不発・開幕召喚キャンセル抑止・`skipResourceFizzle: true` 後方互換）を固定点収束へ統合。
  - `lintTimeline` へ `INSUFFICIENT_MOVE_COUNT` および `MOVE_OUT_OF_RESTRICTED_RANGE`（全 28 種リント）を追加し、`ResourceFrameSnapshot`（O(1)）および `BattleSnapshot` から `remainingMoves` / `maxMoves` / `usedMoves` / `moveRestriction` を参照可能に拡張。ホットパス（`getStateAt` / `computeBattleResources`）は遅延 Set 確保により `crimebrand_finder` `< 500ms` 予算を保全。
- **盤面 HUD・移動制限視覚ガイド・ステージエディタ・警告／ログ／i18n ＆ テスト（`src/ui/{board_hud,TacticalBoard.tsx,ResourceHudStrip.tsx,stage_editor,StageEditorPane.tsx,transient_warning,view_helpers,log_export,styles.css}`, `src/i18n/locales/{ja,en}.ts`, `tests/{engine/move_limits,ui/board_hud,ui/stage_editor,ui/playback_and_filters}.test.ts`, `package.json`, `package-lock.json`）**：
  - PC 固定高盤面ヘッダ・モバイル盤面左上オーバーレイ・`ResourceHudStrip` 1 行要約帯へ残移動回数バッジ（残 0 時赤強調）と移動制限バッジ（すべて共通 `useTooltip`・ネイティブ `title` ゼロ・PC 0px 不変＆モバイル 360px 折り返し安全）を実装し、編集モードでユニット選択／D&D 中に許可マスを盤面上で視覚ガイド。
  - `[ステージ]` エディタへ `move_limit` 数値入力＋ワンクリックプリセット（`無制限` / `暗域 35` / `暗影 50`）および `move_restriction` プリセット選択（カスタム `AreaSpec` 非破壊保持）・基準切替（`キャラ中心` / `盤面固定`）と Stage YAML 完全ラウンドトリップを追加し、`TransientWarningBanner`・タイムライン不発ピン・`log_export.ts` の `[META]` / `[TIMELINE LOG]`・日英 i18n を同期。
  - 新設 `tests/engine/move_limits.test.ts` を含む全 45 テストファイル / 319 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.44.0` へ更新。

---

## v0.43.0 — 1フレーム能動コマンド排他制限・即時警告バー＆再生強制停止ガード

- **純粋エンジン同フレーム能動コマンド衝突検知 ＆ リント統合（`src/engine/lint.ts`）**：
  - プレイヤーの手動操作（移動・局長権能・必殺・専属・切替等）と自動行動（通常攻撃 AA・パッシブ・開幕自動行動）を厳密区別する単一純粋ヘルパ `isPlayerActiveCommand`、および同一 `input_f` の能動コマンド重複を `input_f` 昇順で構造化抽出する `detectSameFrameActiveCommandConflicts` を実装。盤面 D&D の不可分 2 人スワップ（連続 `sub_f` で 2 味方の座標を完全交換するペア）は実機仕様どおり単一の能動操作スロットとして扱い、誤検知および自動解消時のスワップ崩壊を防止。
  - `lintTimeline` へ新規エラー診断 `SAME_FRAME_ACTIVE_COMMAND_CONFLICT`（日英 1:1 同期・全 26 種リント）を統合し、同梱公開 3 チャート（`yakuzo_requiem6_sample` / `starter6_sample` / `waves_sample`）の重複 0 件を点検・テストロック。
- **1クリック空きフレーム自動後ろずらし解消 ＆ 再生強制停止ガード（`src/ui/chart_editor.ts`, `src/ui/useChartEditor.ts`, `src/ui/playback.ts`, `src/App.tsx`）**：
  - `resolveSameFrameConflict` および `resolveAllSameFrameConflicts` を新設し、先頭 1 操作（スワップはペア維持）を残して 2 操作目以降を次の空き能動フレーム（`f+1` 埋まり時は `f+2` へ連鎖回避・ステージ制限時間上限保護・`input_f` 安定ソート維持）へ押し出し、`useChartEditor` 経由で Undo / Redo 履歴へ 1 操作として積まれるよう統合。
  - `stepPlaybackFrameWithConflictGuard` および `evaluatePlayStartWithConflictGuard` を `src/ui/playback.ts` へ実装し、再生中（`playing`）に衝突フレーム到達・通過時および衝突フレーム上での再生開始試行時に進行させず強制停止＋警告バー強調を行う一方、手動コマ送り・イベントジャンプ・シークバー・編集操作および重複手前区間の再生は妨げない安全設計を確立。
- **常駐・即時警告バー UI ＆ i18n・テスト・バージョン更新（`src/ui/SameFrameConflictBanner.tsx` 新設, `src/ui/TransientWarningBanner.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`, `tests/{engine/lint,ui/chart_editor,ui/playback_and_filters,build/vite_config}.test.ts`, `package.json`, `package-lock.json`）**：
  - 重複発生と同時に表示され解消まで消えない `SameFrameConflictBanner` を `.floating-warning-stack` オーバーレイ層で `TransientWarningBanner` と非重複縦積み共存（PC 0px レイアウト不変・モバイル 360px 縦横オーバーフローゼロ・ログ非残存・ネイティブ `title` ゼロ＆共通 `useTooltip` 使用）。残り時間 `mm:ss.mm`（`F` 併記）・重複概要・強制停止強調・`該当フレームへ移動`・`+1F 後ろへずらす`・2 箇所以上時の `すべて自動解消` ボタンを日英 1:1 同期で実装。
  - 全 44 テストファイル / 309 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.43.0` へ更新。

---

## v0.42.0 — 汎用レンジ（盤面エリア）基盤の統一と動的攻撃範囲（`self_attack_range`）対応

- **汎用レンジ型スキーマ拡張 ＆ 動的攻撃範囲パッチ契約（`src/schema/common.ts`, `src/schema/convict.ts`）**：
  - `AreaSpecSchema`（`EffectAreaSchema` / `FieldAreaSchema` の 100% 後方互換単一ソース）を新設し、既存全プリセット（`single` / `all_board` 含む）、ユニット現在攻撃範囲エイリアス `'self_attack_range'`、相対オフセット配列 `{ offsets: [dx, dy][] }`（後方マス・L 字・中抜け・非対称形状対応）、および盤面絶対指定 `{ rect: { x_min, x_max, y_min, y_max } }`（`x_min <= x_max, y_min <= y_max` 厳格検証）／`{ cells: [x, y][] }` を統一表現。
  - `ConvictSchema` へオプショナル `attack_range?: ConcreteAreaSpec`（自己参照 `'self_attack_range'` 拒否）を追加し、再構築アンカー・EX（`attack_range_patches?: AttackRangePatch[]`）およびバフ／パッシブ（`ModifierSpec.attack_range_patch`：`replace` / `add_offsets` / `remove_offsets`）からのデータ駆動範囲変更フックと、宣言的空間条件 `ModifierSpec.target_in_area` を接続。
- **単一真実の純粋エリア解決モジュール新設 ＆ エンジン／UI 全面統一（`src/engine/area.ts` 新設, `src/engine/{index,reforge,timeline,state,breakdown,lint}.ts`, `src/ui/{chart_editor,TacticalBoard.tsx,easy_replay_feed,log_export}.ts`）**：
  - React/DOM 非依存の純粋モジュール `src/engine/area.ts`（`vite.config.ts` で `app-core` チャンクへ自動分類・循環チャンクゼロ）へ既存エリア展開・重複排除・境界クリッピング（既定 `8 × 5`）・決定論的整列（`y` 昇順 → `x` 昇順）・`facing: 'right' | 'left'` 鏡像反転（絶対座標は非反転）・複数基準点＆生存中召喚物アンカー和集合・動的 `'self_attack_range'` 合成を集約し、エンジン／UI の重複実装を根絶。
  - `timeline.ts` にて `attack_range_patch` 保有バフのみ疎に追跡して着弾フレーム・周期マーク消去・追撃・召喚オーラの `'self_attack_range'` を動的解決（バフ失効後は自動復元・非対象編成ゼロオーバーヘッド）し、`state.ts` へ `resolveSnapshotUnitAttackRange` / `resolveSnapshotUnitAttackRangeTiles`、`breakdown.ts` へ O(1) ゼロアロケーション空間判定 `isPosInPresetArea` / `isFootprintInPresetArea` および `target_in_area` / `enemy_in_self_attack_range` / `enemy_in_bearer_attack_range` を統合。
- **既存レチクル勢マスタ整合・網羅テスト・バージョン更新（`data/master/convicts/{bianca,emp}.yaml`, `tests/engine/area.test.ts` 新設, `tests/build/vite_config.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`）**：
  - `bianca.yaml` および `emp.yaml` へ `attack_range: front_3x4` を整合し、ビアンカの【フォーカス】および P1 周期【破綻】消去を `self_attack_range` 参照へ統一（未実測の端マス境界は `pending_verifications` に `estimated` 記録、他キャラは推測ハードコードせず未指定後方互換を維持）。
  - 新設 `tests/engine/area.test.ts` を含む全 44 テストファイル / 306 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.42.0` へ更新。

---

## v0.41.0 — Chart YAML 1 ファイル完全再現（インライン編成同梱＆コマンド昇順ソート）および戦闘エンジン／ログ監査 4 件根治

- **戦闘エンジン・ログ監査 4 件の根治（`src/schema/common.ts`, `data/master/convicts/bianca.yaml`, `src/engine/{timeline,resources}.ts`, `src/ui/{chart_editor,log_export,view_helpers}.ts`, `tests/{engine/reforge_and_bianca,ui/log_export}.test.ts`）**：
  - **ビアンカ P1 ＆【フォーカス】基本射程のレチクル前方 3×4（`front_3x4`）根治**：従来 `grid_3x3`（術者周囲 `dx=-1..+1`）仮置きのため、`(2, 0)`・`(2, 2)` 配置のビアンカが 2 マス先の厄像（`x=4..7`）および彫像（`(4, 2)`）へ届かず『世論の場・選択』OFF 時に P1 周期【破綻】消去が不発していた問題を特定。`EffectAreaSchema` および `getAreaTiles` へ術者起点の前方 3×4 射程 `front_3x4`（`dx=0..+3, dy=-1..+1`）を追加し、`bianca.yaml` の P1・追撃・【フォーカス】基本射程へ適用（遠方射程外敵は引き続き『世論の場・選択』ON 時のみ拡大）。
  - **味方バフ付与ログの対象リスト不整合修正**：`effect_hit`（`type: 'buff'`）の実際付与対象配列を `resolvedBuffTargetIds` へ記録し、`log_export.ts` および `view_helpers.ts`（詳細ログ UI）の双方で味方全体／単体バフ（霽川『天道陣』・離塵 1 枷・マルガリータ【護衛】等）に敵リストが混入せず実味方ユニットのみ出力されるよう修正。
  - **同一ユニット `0F` 開幕 EG ボーナスの 1 イベント合算統合**：`analyzeBattleResources` にて同一ユニット・`0F`・`opening_convict` の複数ボーナス（例：5 枷マルガリータの 2 枷 `+10` ＋ 5 枷 `+10`＝計 `+20`）を合計値を一切減らさず 1 イベントへ汎用統合し、`specBreakdown` 内訳付きで出力。
  - **同フレーム消滅召喚物への後続バフ残留根治**：`timeline.ts` の `buff_apply`（敵対象デバフ）実行時に `enemyRuntime` の生存・対象可能フィルタを統一適用し、同フレームの `stack_zero` 等で消滅済みの敵扱い召喚物（`statue_of_peace#1`）へ後続デバフ（P2【ズーム】等）や不要な失効イベントが残留しないよう修正。
- **Chart YAML の 1 ファイル完全再現化 ＆ `commands` 安定昇順ソート（`src/schema/roster_chart.ts`, `src/data/loader.ts`, `src/safety/safety_guard.ts`, `src/engine/{timeline,breakdown,causal_graph,crimebrand_finder}.ts`, `src/ui/{chart_editor,roster_editor,useChartEditor}.ts`, `src/App.tsx`, `tests/ui/{yaml_upload,chart_editor}.test.ts`, `package.json`, `package-lock.json`）**：
  - `ChartFileSchema` へオプショナル `roster?: RosterFile` および単一純粋解決ヘルパ `resolveChartRoster` を追加（既存 `roster_id` のみのチャートと 100% 後方互換）。
  - `serializeChartToYaml` にて `commands` を `input_f` 昇順（同フレームは元の出現順を維持する `sortChartCommandsStable`）へ整列出力し、現在の編成が基準ロスターと異なる場合は正規化済み `roster:` ブロックを自動同梱（未編集時は省略）、`duration_f`・`enemy_defeat_killers` も欠落なく出力。
  - YAML 読込時（D&D・ファイル選択・クリップボード読込）はインライン `roster` を `safety_guard` で `roster.` パス付き厳格検証したうえで `[編成]` タブ・計算エンジン・再構築・刻印へ即時復元しつつ、同一 `roster_id` を共有する別チャート（例：`waves_sample`）の参照整合性を保護。
  - 新設 `tests/ui/yaml_upload.test.ts` を含む全 43 テストファイル / 297 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.41.0` へ更新。

---

## v0.40.0 — 構造化戦闘ログのクリップボードコピー ＆ テキストファイルエクスポート機能

- **純粋構造化戦闘ログフォーマッタ新設（`src/ui/log_export.ts` 新設, `vite.config.ts`）**：
  - React/DOM 非依存の純粋モジュール `src/ui/log_export.ts`（`vite.config.ts` にて `app-ui-logic` チャンクへ振り分け）を新設し、`buildBattleLogExportText` による 4 セクション構成（`[META]` / `[ROSTER]` / `[ENEMIES & SUMMONS]` / `[TIMELINE LOG]`）の決定論的ログ文字列生成と、`buildBattleLogExportFilename` / `sanitizeExportFilenameSegment` による安全なタイムスタンプ付き `.txt` ファイル名生成を実装。
  - `[META]` にアプリバージョン・チャート／ステージ／編成／局長権能・言語・クリ評価モード・時間表記・総フレーム・台帳集計対象および除外召喚物別の最終累積倍率／総 Hit 数を出力。
  - `[ROSTER]` に全編成コンビクトの配置・Lv・枷・専属 Lv・スキル 4 枠・装備刻印に加え、再構築有効ユニットの段階・コスト使用/上限・選択アンカー名一覧（例：`世論の場・選択` 対 `独占インタビュー・選択`）・選択 EX 名・未解放深化／ジャンプ一覧を 1 行で明記。
  - `[ENEMIES & SUMMONS]` にステージ敵および敵扱い召喚物（`statue_of_peace#1` 等）の最大 HP・出現 F・撃破／消滅 F（生存中は `alive`、破壊／時間切れ／置換はその時刻と理由）・被ヒット数・累積倍率・集計対象／除外／転送フラグを一覧出力。
  - `[TIMELINE LOG]` に既定 `mode: 'full'`（UI フィルタで非表示の通常移動・リソース収支・不発・キャンセルも含む全イベント完全版、`mode: 'filtered'` 切替対応）で全イベントを `残 mm:ss.mm (xxxF)`（EN: `Rem mm:ss.mm (xxxF)`）・種別タグ・発生源・アクション／効果名・対象別倍率／数値 HP 変化／マーク付与・消去／EG 増減／召喚生成・破壊とともに欠落なく出力。
- **PC / モバイル両対応のエクスポート UI・i18n・単体テスト・バージョン更新（`src/App.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/MobileMenuSheet.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`, `tests/ui/log_export.test.ts` 新設, `tests/build/vite_config.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`）**：
  - `[ログ]` タブの既存ツールバー（解像度 1 かんたんリプレイおよび解像度 2/3 詳細ログの双方）へ、コンパクトな `ログコピー`（`Copy Log`）および `ログ保存`（`Save Log`）ボタンを共通 `useTooltip` 付き（ネイティブ `title` ゼロ・PC 0px 編集レイアウト不変・`--ui-scale` 100/115/130% およびモバイル幅 `360px` 横溢れゼロ）で追加し、`MobileMenuSheet` の YAML セクションへも同アクションを併設。
  - クリップボードコピーは `copyTextWithFallback` による権限エラー時安全フォールバック＋`コピー済 ✓` ボタンフィードバック（アンマウント時タイマー解放）および `TransientWarningBanner` 完了／失敗通知を実装、テキスト保存は `Blob('text/plain;charset=utf-8')` 生成後に `URL.revokeObjectURL` で即時解放。
  - 日英 1:1 i18n キー同期、ビアンカ再構築アンカー・`statue_of_peace#1` 出現／被ダメ／消滅・日英整合・`full` 対 `filtered`・ファイル名サニタイズ・`app-ui-logic` チャンク振り分けをテストロックし、全 42 テストファイル / 290 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.40.0` へ更新。

---

## v0.39.1 — タイムライン DMG サマリ全期間カバー＆ズーム連動クラスタリング、再構築「深化・ジャンプ」段階インライン配置＆既定ロック刷新

- **タイムライン「ダメージ発生（DMG）」サマリレーンの全期間カバー ＆ ズーム連動クラスタリング（`src/ui/types.ts`, `src/ui/view_helpers.ts`, `src/ui/TimelinePane.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - マルガリータ×再構築ビアンカ『世論の場・選択』ON のような 150 Hit 超・全敵ヒットの高頻度環境で、近接フレームの DMG サマリピンが大量分裂・重畳し、ラベル縮退カスケードや下端余裕不足により後半時刻のダメージ把握が損なわれる構造課題を根治。
  - `buildTimelineLanes` で `ledger.damageFrames` 全件を途中打ち切りゼロで生成しつつ、`pickPrimaryHit` が集計除外召喚物（【平和の彫像】等）より実敵ヒットを代表優先するよう改善し、単一フレーム多体ヒット時のツールチップ明細を上限要約。
  - 純粋関数 `clusterDamageSummaryPins` を新設し、ズーム倍率（`pxPerFrame`）と `uiScale` に応じた 2 軸ウィンドウ（直前ピン距離＋先頭からの最大スパン上限）で近接連打を 1 ピンへ合算集約（合算倍率・合算推定ダメージ・総 Hit 数・代表ユニット＆内訳ツールチップ・全 `commandIds` 因果ハイライト・`clusterFrames` による現在フレーム／`前DMG`・`次DMG` ハイライト追従を維持しつつ、チェーン膨張と後半欠落を構造的に遮断）。
  - 2 段ピン（`tier 1`）配置時にトラック高を安全拡張して下端クリップ崩れを防止（`uiScale` 100/115/130% 対応）。
- **再構築「深化・ジャンプ解放」UI の各段階インライン配置＋既定ロック刷新（`src/ui/roster_editor.ts`, `src/ui/RosterEditorPane.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`, `tests/ui/roster_editor.test.ts`, `package.json`, `package-lock.json`）**：
  - 段階選択行直下に割り込んでいた従来の折りたたみチェックボックス一覧ボックスを廃止し、純粋ヘルパ `getReforgeStageUnlockBadges` により各段階（`段階 Ⅰ〜Ⅳ`）ヘッダ右端へコンパクトな専用メタピル（`深化1` / `深化2` / `ジャンプ1 +2`・`深化3` / `ジャンプ2 +3`・`深化4`、未到達段階は自然なグレーアウト）をインライン配置。
  - 通常時は到達段階内バッジも読み取り専用（クリック不可・共通 `useTooltip` で実機解放条件・効果・現在状態を表示）としてアンカー選択中の誤タップを構造的にゼロ化。右上の控えめな `未解放を調整` / `調整終了` トグル（ロック中も未解放件数バッジ＆取り消し線破線グレーアウトで識別）ON 時のみ到達段階内を `✓` / `×` で個別切替可能とし、既存の純粋状態操作・段階降格時自動掃除・YAML ラウンドトリップ・EX セレクタ・モバイル `360px` 横溢れゼロ・PC 0px レイアウト不変・ネイティブ `title` ゼロを維持。
  - DMG 全期間非消失＆ズーム連動クラスタリングテスト、および再構築深化・ジャンプ段階帰属＆ロック・個別トグル整合テストを追加し、全 41 テストファイル / 285 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.39.1` へ更新。

---

## v0.39.0 — 再構築コスト上限 21 累計確定・深化/ジャンプ実機解放条件＆個別未開放 UI・特化制限付き汎用 EX（限突鋲地点）基盤

- **コスト上限累計加算確定（最大 `21`）・実機解放条件メタデータ・既定全開放＋個別未開放 I/F（`src/schema/{convict,roster_chart}.ts`, `src/engine/reforge.ts`, `data/master/convicts/bianca.yaml`）**：
  - `ReforgeSpecSchema.jump_bonus_mode` の既定値を実機確定の `'cumulative'` へ変更し、深化ノード（`ReforgeStatNodeSpecSchema`）およびジャンプノード（`ReforgeJumpNodeSpecSchema`）の実機解放条件（`required_unlocked_nodes`：深化 1〜4 累計 `4 / 6 / 10 / 14` 鋲、ジャンプ 1〜2 累計 `8 / 12` 鋲）を標準正規化。`bianca.yaml` を累計方式（段階Ⅳ全開放 `16 + 2 + 3 = 21`・深化合計 `HP +1000 / ATK +100`）へ確定し、`pending_verifications` からジャンプ加算方式の未検証エントリを削除。
  - `RosterReforgeConfigSchema` へ `disabled_stat_node_ids?: string[]` および `disabled_jump_stages?: (1|2|3|4)[]` を追加し、省略・空配列時は到達段階までの全深化・全ジャンプを既定全開放とする一方、旧 `jump_unlocked: false` 明示 YAML の全ジャンプ未開放後方互換と、非再構築キャラの `EMPTY_RESOLVED_REFORGE` ゼロアロケーション高速経路を維持。
- **再構築実装済み限定＆特化制限対応の汎用 EX（限突鋲地点）カタログ基盤・安全弁・リント（`data/master/reforge_ex.yaml` 新設, `src/schema/{convict,master,roster_chart,index}.ts`, `src/data/loader.ts`, `src/ui/yaml_upload.ts`, `src/engine/{reforge,timeline,state,breakdown,resources,lint}.ts`, `src/safety/safety_guard.ts`）**：
  - 通常アンカーと効果構造を共通化した `ReforgeExAnchorSpecSchema`（`allowed_tendencies` 特化制限・`cost`・`min_stage`・`modifiers` / `action_patches` / `unlock_action_ids` / `on_mark_reactions`）および本番用空カタログ `data/master/reforge_ex.yaml`（YAML 追記・ドロップ読込のみで UI と計算エンジンへ即時反映）を新設。
  - `convict.reforge` 未定義（再構築未実装）コンビクトおよび `stage === 0` での EX 装備を、特化一致であってもエンジン・安全弁・リントの三層で厳格拒否（効果ゼロ）し、特化不一致（`REFORGE_EX_TENDENCY_MISMATCH`）・未知/重複 EX・同時装備上限超過（`> 1`）・EX コスト込みの上限超過（`REFORGE_COST_EXCEEDED`）を検出（全 25 種リント）。
- **編成 UI 刷新・i18n・単体テスト・バージョン更新（`src/ui/{roster_editor.ts,RosterEditorPane.tsx,BoardActionDock.tsx,TacticalBoard.tsx,view_helpers.ts,styles.css}`, `src/i18n/locales/{ja,en}.ts`, `tests/{engine/reforge_and_bianca,ui/roster_editor,ui/playback_and_filters}.test.ts`, `package.json`, `package-lock.json`）**：
  - 構造化 `reforge` 対応キャラで編成上段の旧「再構築ATK」手動数値入力欄を非表示化し、再構築パネルへ累計コスト内訳・深化加算合計・折りたたみ式「深化・ジャンプ解放設定」（`全解放` / `未開放 N件` バッジ＋実機解放条件注記付き個別トグル）および段階Ⅰ以上専用の IME レス「EX（限突鋲地点）」セレクタ（特化不一致グレーアウト＆`useTooltip` 表示、空カタログ時は省スペース 1 行案内）を実装（PC 0px 不変・モバイル `360px` 横溢れゼロ・ネイティブ `title` ゼロ・日英 1:1 同期）。
  - コスト上限 `21 / 19 / 18 / 16`・深化 4 未開放のダメージ試算反映・EX 装備可否 3 パターン（実装済み特化一致／実装済み特化不一致／未実装特化一致の厳格拒否）・クリーンな YAML ラウンドトリップを網羅検証し、全 41 テストファイル / 283 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.39.0` へ更新。

---

## v0.38.2 — モバイル実機 UI 5 件一括修正（盤面非重複局長権能ドック・シークバー端見切れ解消・横画面全画面切替・重複トグル＆メニュー整理）

- **モバイル局長権能 HUD の再生バー右端 2 段ぶち抜きドック移設 ＆ シークバー左右見切れ根治（`src/ui/board_hud.ts`, `src/ui/TacticalBoard.tsx`, `src/ui/MobilePlaybackBar.tsx`, `src/ui/MobileEntityCard.tsx`, `src/ui/styles.css`）**：
  - デスクトップ版（`viewportMode === 'desktop'`）の 0px レイアウト不変・盤面右下 `86px` 権能オーブを 1px も変更せず、モバイル縦横（`isMobileViewport`）では `resolveChiefPotestasDockTarget(true) === 'playback_bar'` により盤面 SVG 上の権能オーブを非表示化し、8×5 盤面タイル（右下 `(7, 4)` 含む）への被りを完全ゼロ化。
  - `MobilePlaybackBar` を 2 カラムグリッド（`grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px;`）へ刷新し、右端 2 段ぶち抜きスロット（幅 `68px`・オーブ直径 `50px`・外周限界突破 SVG `64px`）へ既存 `resolveChiefPotestasHudModel` 準拠の局長権能 HUD を収容。通常権能ひし形ドット／【限界突破】左上 `120°` 部分弧（`150°→270°`）＆右下 `45°` 【深層狂瞳】スタックバッジ非交差・閲覧時タップ詳細カード（`MobileEntityCard` `kind: 'chief'`）・編集時発動／ターゲティング（盤面折りたたみ時は自動展開）を維持。
  - 左カラムのタッチシークバー（`.mobile-seek-track`）へサム半径以上の左右内側余白（`padding-inline: 12px; box-sizing: border-box;`）と内側レール基準座標計算を導入して `0%` / `100%` 端でのつまみ見切れを解消し、下段 6 ボタンを `前Ev / -1F / ▶ / +1F / 次Ev / TL` の簡潔表記へ整理。
- **縦ロック端末向け「横画面（全画面）切替ボタン」・重複 `▲` 削除・モバイルメニュー整理（`src/ui/viewport_layout.ts`, `src/ui/HeaderBar.tsx`, `src/ui/MobileMenuSheet.tsx`, `src/ui/transient_warning.ts`, `src/ui/TransientWarningBanner.tsx`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - React/DOM 非依存かつモック単体テスト可能な純粋ヘルパ `enterLandscapeFullscreen` / `exitLandscapeFullscreen` / `isFullscreenActive` / `safeUnlockScreenOrientation` を `src/ui/viewport_layout.ts` へ追加し、`requestFullscreen`（`webkitRequestFullscreen` 含む）→ `screen.orientation.lock('landscape')` および解除経路、`fullscreenchange` / `orientationchange` 同期、非対応ブラウザ（iOS Safari 等）での安全な `TransientWarningBanner` 案内（`buildTransientInfoNotice`・日英対応）を実装。
  - モバイル 1 行ヘッダ右上の重複盤面折りたたみ `▲` ボタンを削除して盤面側バー（`盤面を畳む ▲` / `盤面を開く ▼`）へ一本化し、跡地へ `34px` 正方形タップ領域＆`useTooltip` 付きの横画面切替ボタン（`↻` / `↺`）を配置（`MobileMenuSheet` の「表示・評価設定」内にもラベル付きボタンを併設）。
  - `MobileMenuSheet` からスマホ無意味な `⌨ 操作キー` ボタンと `(D&D可)` 文言を削除し、上段 2 ボタンを `📋 クリップボード読込`（en: `📋 Paste YAML`）／`📂 ファイル読込`（en: `📂 Load File`）へ短縮、全ボタンの `min-width: 0; overflow: hidden; text-overflow: ellipsis;` 徹底と最下部非公式免責フッターを追加。
  - ドック幾何学検証・横画面全画面ヘルパ（成功／ベンダープレフィックス／解除／非対応／権限拒否）・CSS／TSX 静的ガード・日英ラベル＆通知テストを追加し、全 41 テストファイル / 281 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.38.2` へ更新。

---

## v0.38.1 — モバイル 360px 級横オーバーフロー根治・縦画面盤面先頭配置是正・狭小盤面 HUD 内包クランプ

- **ルート幅封じ込め・1 行ヘッダ省略・実 DOM クラス名整合によるモバイル横溢れと縦順の根本修正（`src/ui/styles.css`, `src/App.tsx`, `src/ui/HeaderBar.tsx`, `src/ui/TacticalBoard.tsx`）**：
  - デスクトップ版（`viewportMode === 'desktop'`）の 0px レイアウト不変を一切変更せず、`.app-shell.is-mobile-viewport` へ `grid-template-columns: minmax(0, 1fr); width: 100%; max-width: 100%; min-width: 0; overflow-x: clip;` を設定し、ヘッダラッパー（`.app-header-wrap`）および全モバイルコンテナへ `min-width: 0; max-width: 100%;` を徹底。
  - `.mobile-chart-select` を `flex: 1 1 0; width: 0; min-width: 0; text-overflow: ellipsis;` とすることで長いチャート名の固有幅リークを遮断し、`320px〜360px` 級端末でも残り時間・コンパクト信頼度バッジ（`⚠N` / `✓`）・盤面開閉ボタン・`☰` メニューが右端で切れない 1 行ヘッダを確立。
  - 実 DOM クラスと不一致だったモバイル CSS セレクタ（`.inspector-pane` → `.pane-inspector`、`.board-pane` → `.pane-board`、`.inspector-tabs` / `.inspector-tab` → `.tab-bar` / `.tab-btn`、`.finder-result-card` → `.finder-rank-card`、`.formula-bucket-card` → `.bucket-card`）を全件是正し、`mobile_portrait` で「上段：盤面（ステージ名＋折りたたみストリップ付き）→ タップ詳細カード → 親指再生バー / 下段：スクロール式インスペクタ」の上下順と、`mobile_landscape`（`800×360` 級）の左右 2 ペイン収容をデスクトップ左右入替クラス非依存で確定。
- **盤面 SVG・右下局長権能 HUD 4 辺内包クランプ・6 ボタン再生バー・インスペクタ 6 タブ折り返し最適化（`src/ui/board_hud.ts`, `src/ui/styles.css`, `tests/ui/{mobile_layout,board_hud,playback_and_filters}.test.ts`, `package.json`, `package-lock.json`）**：
  - `computeChiefPotestasHudLayout` へ極小コンテナ時の比率フィット補正と 4 辺内包クランプ（`0 <= left`, `left + width <= wrapW`, `0 <= top`, `top + height <= wrapH`）を追加し、CSS 側でも `.board-potestas-orb-wrap.is-mobile-compact .board-potestas-overlimit-svg` を `--potestas-hud-scale` で同倍率縮小して外周アークの右端はみ出しを根治。
  - モバイル再生バーを `minmax(0, ...)` の 6 列グリッドへ最適化し、インスペクタ内のタブバー横スクロール化とかんたんリプレイ・詳細ログ（2 段カード折り返し）・警告・計算式・編成・最適刻印ファインダー・編集・ステージ各ペインの `360px` 横溢れゼロ保護を適用。
  - `360×800` / `800×360` / `320×568` 判定・狭小盤面 HUD 4 辺内包クランプ・モバイル CSS 実 DOM クラス整合＆縦画面盤面先頭配置の静的ガードテストを追加し、全 41 テストファイル / 277 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認して `v0.38.1` へ更新。

---

## v0.38.0 — モバイル縦横レスポンシブ＆IME レス操作基盤・盤面右下小型権能＆タップ詳細カード・タイムライン同一バフ帯 1 レーン統合

- **タイムライン同一バフ／デバフ帯の階段状増殖を根治（`src/ui/types.ts`, `src/ui/view_helpers.ts`, `src/ui/TimelinePane.tsx`, `tests/ui/playback_and_filters.test.ts`）**：
  - マルガリータ×ビアンカ等の破綻編成で【ズーム】や【平和的抑止】など同一バフ／デバフが高頻度で再付与・リフレッシュ・スタック更新される際に別サブ行へ何十段も階段状増殖していた問題を修正。
  - `TimelineBand` へ `buffId` / `buffGroupKey` / スタック＆更新回数メタデータを付与し、純粋関数 `consolidateTimelineBuffBands` で重複・隣接リフレッシュ区間を 1 本の連続帯へ連結統合（更新回数 `↻N`・スタック推移 `1→N` をラベル＆ツールチップへ表示）するとともに、`assignBuffBandSubRows` で同一 `buffGroupKey` を常に 1 サブ行へ固定集約（別種 `buffId` は非衝突サブ行へ分離・多種類同時重複時はレーン高を安全拡張）。
- **3 モードビューポート判定 ＆ モバイル縦横レスポンシブシェル（`src/ui/viewport_layout.ts` 新設, `src/App.tsx`, `src/ui/HeaderBar.tsx`, `src/ui/MobileMenuSheet.tsx` 新設, `src/ui/MobilePlaybackBar.tsx` 新設, `src/ui/styles.css`, `vite.config.ts`）**：
  - React/DOM 非依存の純粋モジュール `src/ui/viewport_layout.ts`（`app-ui-logic` チャンク分離）を新設し、`desktop`（`width >= 1024 && height >= 540`・既存 3 ペイン 0px 不変を完全維持）、`mobile_landscape`（極薄 1 行ヘッダ＋左インスペクタ約 41%／右 8×5 盤面＆親指再生バー約 59%）、`mobile_portrait`（極薄 1 行ヘッダ＋折りたたみ可能 8×5 盤面＆親指再生バー／下段スクロール式インスペクタ）の 3 モードへ分岐。
  - モバイル 1 行ヘッダ＋背面操作抑止メニュードロワー（ファイル YAML 読込・`navigator.clipboard.readText()` による 1 タップクリップボード YAML 読込＋権限拒否時貼り付けフォールバック・言語／UI 倍率／クリ評価 3 モード／再生速度／解像度／編集・検証モーダル・ショートカット集約）、親指再生＆タッチシークバー（`前Ev / -1F / 再生・停止 / +1F / 次Ev / 詳細TL`）、および `[詳細TL]` オーバーレイシートを実装。
- **盤面右下局長権能 HUD のモバイル小型スケール維持 ＆ タップ詳細カード（`src/ui/board_hud.ts`, `src/ui/TacticalBoard.tsx`, `src/ui/MobileEntityCard.tsx` 新設）**：
  - モバイル縦横でも局長権能 HUD を 8×5 盤面コンテナ右下エリアへ維持し、`computeChiefPotestasHudLayout` の `hudScale`（`0.56`・コア直径 `56px` 相当）で左上 8時〜12時部分弧と右下赤丸スタックバッジの非交差幾何条件および `.is-board-passthrough` 非競合を保持。
  - モバイル／タッチ入力時に味方・敵・敵扱い召喚物・地面ドロップをタップすると、既存 `useTooltip` と同一の最新フレーム情報を盤面直下の `MobileEntityCard` として表示（外タップ／`×`／`Esc` で閉鎖・敵から `[計算式を見る]` 直結）。
- **IME レス（ソフトウェアキーボード非表示）モバイル操作 UI・i18n・テスト・バージョン更新（`src/ui/{InspectorPane,RosterEditorPane,CrimebrandFinderPane,FormulaInspector}.tsx`, `src/i18n/locales/{ja,en}.ts`, `tests/ui/mobile_layout.test.ts` 新設, `tests/ui/board_hud.test.ts`, `tests/build/vite_config.test.ts`, `package.json`, `package-lock.json`）**：
  - モバイル時の Lv（`[70][80][90]`＋`[-1][+1]`）・スキル 4 枠（`[1][7][9][10]`＋`[-1][+1]`＋`[全Lv10]`）・枷／専属／再構築チップ・仮想敵 DEF/MDF（`[0][300][600][800]`＋`[-50][+50]`）・折りたたみ式名前検索トグルを実装し、日英 1:1 i18n キー同期（ネイティブ `title` ゼロ）と全 41 テストファイル / 276 テスト合格・本番ビルド警告ゼロを確認して `v0.38.0` へ更新。

---

## v0.37.0 — 汎用再構築（Reforge）I/F 基盤新設・破綻連鎖＆レート制限拡張・S 級レチクル『ビアンカ』通常＋再構築Ⅰ〜Ⅳフル収録（全 20 コンビクト）

- **完全データ駆動の汎用再構築（Reforge）I/F 基盤（`src/schema/{common,convict,roster_chart,breakdown}.ts`, `src/engine/reforge.ts` 新設, `src/safety/safety_guard.ts`, `src/engine/{stats,resources,timeline,state,breakdown,crimebrand_finder,lint}.ts`）**：
  - 特定キャラ ID のハードコードを一切持たない純粋モジュール `src/engine/reforge.ts` を新設し、マスタ側 `Convict.reforge`（段階 `1..4`・基本コスト上限＆ジャンプ加算・白値 4 ステ `HP/ATK/DEF/MDF`・排他グループ付きアンカー・`modifiers`・`action_patches`・`unlock_action_ids`・`on_mark_reactions`）と編成側 `RosterEntry.reforge`（`stage: 0..4`・`jump_unlocked`/`jump_stages`・`selected_anchor_ids`・省略時 OFF で既存全 YAML 100% 互換）を一元解決。非対象編成では凍結シングルトン `EMPTY_RESOLVED_REFORGE` によるゼロアロケーション高速経路を通過し、`crimebrand_finder` の `< 500ms` ベンチマークを維持。
  - `safety_guard.ts` および `lint.ts`（全 24 種リント）へ再構築未対応キャラ設定・未知／重複アンカー・`min_stage` 違反・排他グループ重複・コスト上限超過・未解放 `unlock_action_ids` 使用の厳格検証を統合。
  - `stats.ts` / `breakdown.ts` にて段階累計 4 ステを純粋白値へ加算し `DamageStatContext` へ透明表示、`crimebrand_finder.ts` でも再構築 ON/OFF とアンカー変更のスコア差分を正確に反映。
- **破綻アタッカー＆再構築向け汎用戦闘メカニクス拡張（`data/rules/rules.yaml`, `src/schema/{common,convict,stage}.ts`, `src/engine/{resources,timeline,state,breakdown}.ts`）**：
  - **自然 EG 回復停止 ＆ 再構築パッチ解除**：バフ／アクションの `pause_passive_energy_regen`（自然回復のみ停止・外部供給は通常受取）と、再構築 `action_patches.allow_passive_energy_regen_during_buff` による解除を `resources.ts` へ実装。
  - **通常攻撃変身 ＆ 味方全体マーク付与／消去リアクション（秒間レート制限＆倍率継承）**：`replace_normal_attack_action_id` によるバフ中通常攻撃自動置換、`periodic_mark_consumers` の自身バフ連動／範囲フィルタ／直接追撃（`on_consume_follow_up`）、`on_mark_consumed` の `trigger_on: 'consume' | 'apply' | 'apply_or_consume'`・15fps 決定論的スライディング窓レート制限（`max_triggers_per_sec`：直近 `15F` 未満 `< N` 回＋同一フレーム無限再帰ガード）・`scale_of_action_id`＋`scale_ratio_by_ecb_level` 倍率継承、および枷連動スタック上限（`max_shackle_modifiers`）＆永続化（`permanent_min_shackle`）を実装。
  - **汎用条件・スケーリング・撃破数減衰モディファイア**：`action_ids`・`target_has_debuff`・`target_debuff_min_stacks` / `target_mark_min_stacks`・`scale_by_target_debuff_stacks` / `scale_by_target_mark_stacks`・`scale_by_marked_enemy_count`・`target_require_no_core`・`target_require_elite`・`target_classifications`・`decay_per_unit_kill`（`state.defeatedCountByUnit` 自動帰属／`enemy_defeat_killers` 対応）・`target_selector: 'highest_max_hp_in_area'` および `rules.yaml` 非乗区 `atk_speed` バケットを追加。
- **S 級レチクル『ビアンカ（`bianca` / `MBCC-S-301`）』通常＋再構築Ⅰ〜Ⅳ全 14 アンカー新規収録（`data/master/convicts/bianca.yaml`）**：
  - 全 20 コンビクト体制として Lv1/Lv90 白値・服従度（累計 `ATK +32`）・4 枷開幕 `+15 EG`・特性・狂瞳深化（【破綻】`+20%`）・通常『露光』・必殺『焦点』（`24 EG`, `180F`, 【フォーカス】変身＆自然 EG 停止）・P1『#タグを追記する』（`1.5s`＝`22.5F` 周期【破綻】消去＆追加【フォーカス】）・P2『クローズアップ』（【ズーム】`150F` 10 層 / 1 枷 15 層永続）・3 枷物理固定貫通最大 `+120`・専属『裁決の眼』（戦場全体特殊【フォーカス】30%/40%/50%・1 秒最大 3 回）・再構築段階Ⅰ〜Ⅳ（累計 `HP +1000, ATK +100`・全 14 アンカー）を収録し、未実測細部 6 件を日英検証手順付きで `pending_verifications` へ登録。マルガリータ【平和の彫像】（`ignore_in_score`）＋【護衛行動】との【破綻】ピタゴラスイッチ連鎖を 15fps エンジン上で完全再現。
- **編成再構築 UI・アクション解放フィルタ・i18n・テスト・バージョン更新（`src/ui/{roster_editor.ts,view_helpers.ts,RosterEditorPane.tsx,CommandEditorPane.tsx,TacticalBoard.tsx,BoardActionDock.tsx,styles.css}`, `src/i18n/locales/{ja,en}.ts`, `tests/engine/reforge_and_bianca.test.ts` 新設, `package.json`, `package-lock.json`）**：
  - `[編成]` タブの再構築対応キャラカードへ再構築パネル（段階 `OFF / Ⅰ〜Ⅳ`・ジャンプ解放・残りコスト表示・段階別アンカー ON/OFF・排他自動切替・上限超過防止・段階引き下げ時安全剪定）を統合し、Roster YAML ラウンドトリップおよび未解放 `unlock_action_ids` の編集候補自動制御を実装（0px レイアウト不変・`--ui-scale` 連動・ネイティブ `title` ゼロ・日英 42 キー 1:1 追加）。
  - 単体テスト `tests/engine/reforge_and_bianca.test.ts`（5 スイート）を新設し、全 40 テストファイル / 269 テスト合格・`< 500ms` ベンチマーク維持・型エラーゼロ・本番ビルド警告ゼロを確認してバージョンを `v0.37.0` へ更新。

---

## v0.36.0 — S 級カタリシス『マルガリータ』新規収録（全 19 コンビクト）・敵扱い召喚物＆3モードダメージ転送・詠唱遅延＆移動キャンセル・【破綻】消去連動・地面ドロップ回収基盤

- **4 つの汎用データ駆動エンジン基盤の実装（`src/schema/{common,convict,breakdown}.ts`, `src/safety/safety_guard.ts`, `src/engine/{timeline,state,breakdown,damage_ledger,crimebrand_finder,lint}.ts`）**：
  - **敵扱い召喚物（Enemy-Faction Summon）＆ 3 モード `damage_routing` 基盤**：`EffectAtom` (`type: 'summon'`, `faction: 'enemy_targetable'`) へ `damage_routing: 'normal_enemy' | 'ignore_in_score' | 'transfer_to_linked_enemy'`・`max_active`（超過時最古置換）・`duration_frames`・`despawn_on_stack_zero`・`untargetable_by_normal_attack`・`cannot_summon_on_ally_tile`（リント警告 `SUMMON_ON_ALLY_TILE`）・`linked_enemy_mode`・追従オーラ力場（`aura_*`）を追加。生存中の敵扱い召喚物は範囲ヒット・マーク・`battle.alive_enemy_count`（刻印『審判』の単体敵条件無効化含む）へ自然に参加しつつ、`ignore_in_score` はヒット内訳を透明保持したまま台帳合計および `crimebrand_finder` スコアから完全除外、`transfer_to_linked_enemy` はリンク先敵の実効ダメージおよびファインダースコアへ転送計上（同時 AoE ヒットで 2 倍計上）を実現。
  - **汎用詠唱遅延 ＆ 詠唱中移動キャンセル基盤**：`ActionSpec` へ `cast_delay_frames` と `cancel_on_move_during_cast` を追加。入力 `t0` から `[t0, t0 + cast_delay_frames)` 内に同一ユニットの移動が発生した場合は `cast_cancelled` イベント記録＋リント警告 `CAST_CANCELLED_BY_MOVE` を発報して召喚・着弾・マーク・初回トリガーを全キャンセルし、`t0 + cast_delay_frames` 以降の移動では正常確定。
  - **13 マス菱形 AoE・【破綻】マーク消去トリガー ＆ スタック消費連動基盤**：`diamond` 範囲（マンハッタン距離 `<= 2` の 13 マス菱形）および枷範囲拡張 `area_shackle_overrides`・`mark_consume` 効果・15fps 端数繰越の周期自動マーク消去（`periodic_mark_consumers`：`Math.round(k * interval_frames)`）・`on_mark_consumed` リアクション（スタック消費＆0 到達即消滅・通常攻撃扱い `can_crit: true` 追撃＋マーク再付与＋枷倍率ポストデバフ・永続スタック累積・N 消費毎 EG 供給・同一フレーム無限再帰防止ガード）・宣言的マーク条件 `target_has_mark`・`state_markers.opening_auto_grant.fallback_to_self` を実装。
  - **地面ドロップオブジェクト生成 ＆ 移動踏破回収トリガー基盤**：敵扱い召喚物の消滅（時間切れ・再召喚置換・スタック 0）で消滅マスへ地面オブジェクト（`on_despawn_drop`、専属 Lv 連動の同時上限 `max_active_by_ecb_level`）を生成し、対象味方の移動・滞在回収で現在露出コア数最多の生存敵（露出コア `> 0`、決定論的タイブレーク）1 体へコアダメージを発生させる汎用パイプラインを実装。
- **S 級カタリシス『マルガリータ（`margaret` / `MBCC-S-029`）』新規収録（`data/master/convicts/margaret.yaml`, `data/rules/rules.yaml`）**：
  - 全 19 コンビクト体制として Lv1/Lv90 白値・服従度（累計 `ATK +14, HP +203`）・特性（開幕正面【護衛者】化＆自身フォールバック、`2.5s`＝`37.5F` 自動【破綻】消去）・狂瞳深化『調停者』（回能 `+15%`）・最大 2 チャージ（消費 `30`・上限 `60`）・通常『停戦』・必殺『最後通牒』（`+5F` 召喚遅延・4F 以内移動キャンセル・【平和の彫像】`ignore_in_score`・【護衛】12 層・初回【護衛行動】）・P1『相互利益の局面』（クリ率 `+9.6%` → 24 層最大 `+24.0%`）・P2『平和的抑止』（0 枷 `+10% / +25%`・1 枷菱形＆追加 2 倍 `+40%`）・1〜5 枷（2/5 枷開幕 `+20 EG`、3 枷『諫言』`+24%` vs 【破綻】、4 枷『互恵』2 消費毎 `+1 EG`）・専属『平和』（【平和の羽】Lv1/2/3 上限 `1/2/3` 枚・回収 1 コアダメ）を完全データ駆動収録し、未実測細部 5 件を日英手順付きで `pending_verifications` へ登録。
- **2D 盤面・タイムライン・計算式 UI・i18n・テスト・バージョン更新（`src/ui/{TacticalBoard,TimelinePane,FormulaInspector}.tsx`, `src/ui/{board_hud,chart_editor,view_helpers,types,styles}.*`, `src/i18n/locales/{ja,en}.ts`, `tests/engine/margaret_and_enemy_summon.test.ts` 新設, `package.json`, `package-lock.json`）**：
  - 敵扱い召喚物の破線バイオレット区別描画＆ルーティングバッジ、地面ドロップ菱形マーカー、【護衛者】・【護衛×N】頭上チップ、【破綻】アンバーピル、タイムライン詠唱中断ピン装飾、および計算式インスペクタの集計除外／リンク転送バッジを統合（0px レイアウト不変・ネイティブ `title` ゼロ・日英 27 キー 1:1 追加）。
  - 単体テスト `tests/engine/margaret_and_enemy_summon.test.ts`（5 テストスイート）を新設し、全 39 テストファイル / 264 テスト合格・`< 500ms` ベンチマーク維持・型エラーゼロ・本番ビルド警告ゼロを確認してバージョンを `v0.36.0` へ更新。

---

## v0.35.0 — S 級カタリシス『イェレナ』新規収録（全 18 コンビクト）・15fps HP／自傷／吸血／溢れ回復トラッカー・術者合計クリダメ転送＆増幅キャップ・複数状態マーカー基盤

- **汎用データ駆動エンジン基盤の拡張（`src/schema/{common,convict}.ts`, `src/safety/safety_guard.ts`, `src/engine/{hp_tracker,timeline,state,resources,breakdown,damage_ledger,crimebrand_finder,index}.ts`）**：
  - **15fps 決定論的 HP・自傷消費・吸血・溢れ回復（`overflowHeal`）トラッカー（`src/engine/hp_tracker.ts` 新設）**：非対象編成を O(N) ゼロコスト通過する `hasHpTrackerMechanics` ガードを備え、対象編成では `0F` に全味方 `currentHp = maxHp` で初期化。毎フレーム自傷（`hp_drain_pct_per_sec`、最低 `1 HP` 止め・15fps 端数繰越）によるしきい値到達トリガー（術者 EG `+1` → `resources.ts` 連携＆対象味方スタックバフ）と、ダメージヒット順の逐次吸血（`lifesteal_rate`）→ `overflowHeal` → 固定 ATK 変換（術者現在 ATK 係数上限＆枷永続化）を、全ヒット直前の `preHitOverflowAtkByHitKey` 厳密記録（空オブジェクト含む）により同一フレーム post-hit 逆流ゼロかつ Hit 1 → Hit 2 以降の逐次因果で実装。
  - **術者合計クリダメ参照 `stat_transfer` ＆ 状態連動増幅・上限キャップ（`src/engine/breakdown.ts`）**：`StatTransfer` へ `stat_basis: 'crit_dmg_total'`（基礎 `1.50` ＋ 術者の刻印・パッシブ・バフ `crit_dmg` 総計、再帰転送除外）・`ratio_by_level`・`flat_bonus` / `flat_bonus_by_level`、および `ModifierSpec` へ `state_tags` / `amplifiers`（特定バフ ID／状態タグ有効時の専属 Lv・スキル Lv 乗算増幅）/ `value_cap`（増幅後上限クランプ）を追加。
  - **複数所持上限付き永続状態マーカー基盤（`Convict.state_markers`, `timeline.ts`, `state.ts`）**：同時保持上限（`max_bearers`＋枷増減）超過時の FIFO 最古置換（連動バフ一括解除）、既所持者への再発動昇格＆持続リフレッシュ、開幕隣接最高 ATK 自動付与、保持者後方移動（`newX < casterX`）時の自動消去、および一括昇格＆期間中新規付与自動昇格＆終了時全保持者一括消去（専属【解放】等）を完全データ駆動実装。
  - **最適刻印ファインダー連携 ＆ `self` 評価キャッシュ最適化（`src/engine/crimebrand_finder.ts`）**：`crit_dmg_total` 転送および溢れ回復上限参照サポーターの `crit_dmg` / `atk` 刻印を `team_total` / `target_ally` 探索の枝刈りから保護し、`evaluationScope === 'self'` への `bearerCacheByKey` 適用により全 38 テスト並列実行下でも `< 500ms` ベンチマークを維持。
- **S 級カタリシス『イェレナ（`jelena` / `MBCC-S-016`）』新規収録（`data/master/convicts/jelena.yaml`）**：
  - 全 18 コンビクト体制として Lv1/Lv90 白値・服従度・特性（吸血 `+4%`）・狂瞳深化（回能 `+15%`）・最大 2 チャージ（消費 `22`）・通常『墜落』・必殺『悲しき涙』（【雨滴】／【活性化】）・P1『慈悲深き者の哀鳴』・P2『陰雨』・1〜5 枷・専属『寒雨侵心』【解放】を完全データ駆動定義し、攻速・服従度 50% ATK・専属 Lv2 値・増幅＆上限順序・着弾フレーム・1 枷範囲・後方移動条件・最古置換・敵被弾なし HP モデル注記の 9 項目を日英検証手順付きで `pending_verifications` へ誠実登録。
- **盤面 HUD・計算式連動・i18n・テスト・バージョン更新（`src/ui/{board_hud.ts,TacticalBoard.tsx}`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`, `tests/engine/jelena_support.test.ts` 新設, `tests/{schema/convicts_catalog,engine/labyrinth_and_charges,engine/verification,ui/roster_editor,ui/playback_and_filters}.test.ts`, `package.json`, `package-lock.json`）**：
  - 盤面頭上 `topBadges` へ【雨滴】／【活性化】／【解放】状態チップを追加し、共通 `useTooltip` に現在 HP / 最大 HP・累計自傷 HP・自傷連動スタック・溢れ回復 ATK 変換を表示（0px レイアウト不変・ネイティブ `title` ゼロ・日英 5 キー 1:1 追加）。
  - 単体テスト `tests/engine/jelena_support.test.ts`（6 テスト）を新設し、全 38 テストファイル / 259 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認してバージョンを `v0.35.0` へ更新。

---

## v0.34.0 — フレーム動的クリティカル計算基盤・3 評価モード＆厳密確率集計・既存 104 刻印クリ系効果接続・ファインダー全クリ確率足切り対応

- **スキーマ ＆ フレーム動的クリティカル計算基盤（`data/rules/rules.yaml`, `src/schema/{common,convict,breakdown}.ts`, `src/engine/{stats,timeline,breakdown,damage_ledger}.ts`）**：
  - `rules.yaml` へ `applies_to_multiplier: false` の専用バケット `crit_rate` / `crit_dmg` を追加し、`ActionSpec` / `dmg` 効果 / `PeriodicDotSpec` へ `can_crit` / `guaranteed_crit`、`Convict` へ `base_crit_rate`（既定 `0`）、`ModifierSpec` へ `enable_skill_crit` / `crit_enabled_categories` / `guaranteed_crit` / `overflow_crit_rate_to_crit_dmg_ratio` / `overflow_crit_rate_to_crit_dmg_cap`、および `EventBusTopic` へ将来の On-Crit 拡張境界 `CRIT_HIT` を追加。`stats.ts` の `resolveSlotStatTargetBucket` で部位 III の `crit_rate` / `crit_dmg` を自動接続。
  - `breakdown.ts` にて通常攻撃既定 `can_crit = true`・スキル／必殺／専属／周期 DoT 既定 `false`、基礎クリダメ `1.50x`、クランプ前生値 `rawCritRate`・判定用 `effectiveCritRate`・100% 超過クリ率→クリダメ変換（任意キャップ対応）、および 3 評価モード `CritEvalMode = 'expected' | 'guaranteed' | 'all_crit'` をヒット発火フレーム単位で動的評価し、`DamageCritContext` として根拠ツリーへ出力（クリ率 `0%`／クリ不可ヒットは厳密 `1.0` で既存全テストおよび公開 3 チャート数値と 100% 一致）。
  - `damage_ledger.ts` へ純粋集計関数 `summarizeCritProbabilities`（`CritProbabilitySummary`：全クリ達成確率 `allCritProbability`・目安試行回数 `expectedAllCritAttempts`・非確定ヒット全外れ確率 `allMissProbability`・確定/100% 件数メタ・最低クリ率ヒット `minCritRateHit`、`repeatCount` 厳密冪乗対応）を導入し、台帳および任意時点集計へ統合。
- **最適刻印ファインダー動的クリ評価 ＆ 全クリ最低達成確率足切り（`src/engine/crimebrand_finder.ts`）**：
  - `findOptimalCrimebrands` へ `critMode` および `minAllCritProbability`（`0..1`）を追加。ヒット単位の動的バフ状態・超過変換を候補順位へ反映し、`all_crit` モード時の最低全クリ達成確率足切り（全候補足切り時は空配列＋日英 `emptyReason` で安全返却）、純クリ率刻印の折りたたみ誤削除防止、および同スコア時の高全クリ確率タイブレークを実装しつつ、全 104 刻印・大量 DoT 下の `< 500ms` 応答予算を維持。
- **既存 104 刻印マスタのクリ系効果構造化接続（`data/master/crimebrands.yaml`）**：
  - 『覆りし高塔（`overturned_tower`）』『命の枷（`shackles_of_life`）』『審判（`judgment`）』『因を破り果を定める（`break_cause_set_effect`）』のクリ率／クリダメ効果を公式仕様どおり `crit_rate` / `crit_dmg` モディファイアへ接続（『因を破り果を定める』の属性分類を `universal` へ正当化）し、部位 III に `crit_rate` / `crit_dmg` を持つ全 8 刻印を動的計算へ連動。将来の `CRIT_HIT` / マーク消費イベント待ち細部（『再会の日』『逆光』『断翼宣告』）を `pending_verifications` へ誠実記録。
- **0px レイアウト不変 UI・i18n・テスト・バージョン更新（`src/App.tsx`, `src/ui/{HeaderBar,InspectorPane,RosterEditorPane,FormulaInspector,CrimebrandFinderPane}.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`, `tests/engine/{critical_system,crimebrand_finder}.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`）**：
  - ヘッダ固定高さサブ行へ 3 モード動的クリ切替セグメントを 0px レイアウト不変で配置し、`FormulaInspector` へ動的クリ確率サマリ帯（全クリ達成確率＋目安試行回数／非確定全外れ確率＋確定件数補足／最低クリ率ヒット）およびクリティカル乗区カード（生値・超過変換・適用乗区・発生源 `useTooltip`）を追加。`CrimebrandFinderPane` へ 3 モード切替・`全クリ` 時限定の 7 段階最低全クリ確率フィルタ・候補別確率バッジ・全足切り案内カードを実装。
  - 日英 63 キーを 1:1 追加し、新規単体テスト `tests/engine/critical_system.test.ts`（6 テスト）を追加して全 37 テストファイル / 253 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認、バージョンを `v0.34.0` へ更新。

---

## v0.33.0 — リソース不足時の完全実機準拠「非消費 ＆ 完全不発」因果統合・公開チャート EG 収支整合・一時警告バナー UI 刷新

- **エンジン改修：リソース非消費（0 蒸発廃止）＆ 完全不発・固定点因果連鎖収束（`src/engine/{resources,timeline,crimebrand_finder}.ts`）**：
  - 通常 EG・局長 EG・霊感値・書籍等の消費型リソース不足時に現在値を `0` へ潰していた旧仕様を廃止し、**リソースを一切消費せず現在値を維持**しつつ、使用回数・CT・`on_potestas` 回能バフ・法陣切替・必殺エネ返還・曜再満タンおよび当該コマンド由来の全タイムラインイベント（`command_input`・ダメージ・コアダメージ・バフ／デバフ・マーク・`moves_to_target` 移動・召喚・EG 供給・周期 DoT・EventBus トリガー）を一切発生させない完全不発仕様へ刷新。
  - `buildTimeline` に `computeBattleResources` との固定点収束パス（通常ケース＝不発 0 件時は 1 パス即終了、不発時のみ最大 8 パス＋振動ガード付きで上流 EG 供給不発による下流連鎖不発まで収束）と `SimulationTimeline.rejectedCommands` / `resourceAnalysis` キャッシュを統合。`crimebrand_finder.ts` では現行ベースラインの不発集合を 1 回のみ解決して候補探索へ引き継ぎ、`< 500ms` ベンチマークを維持。
- **公開 3 チャート・編成の EG 収支監査＆実機準拠整合（`data/rosters/yakuzo_requiem6_roster.yaml`, `data/charts/{yakuzo_requiem6_sample,starter6_sample,waves_sample}.yaml`）**：
  - 公開 3 チャート全件の EG 収支を監査し、`yakuzo_requiem6_roster`（ファルル 4 枷＋希望 [II]・霽川 4 枷による必殺返還連携・曜 4 枷）および `yakuzo_requiem6_sample`（局長権能『能力付与』3 発追加）・`starter6_sample`（能力付与 3 発＋実機チャージ到達フレーム `230F〜347F` へ整合）・`waves_sample`（通常／専属による Wave 1〜2 EG 温存＋Wave 3 能力付与 3 発）をすべて不発 0 件・警告 0 件の完全実機準拠へ整備。
- **UI 刷新：居座り `[EG不足]` バッジ廃止 ＆ 一時警告バナー（ログ非残存・任意キー消去）＆ タイムライン不発ピン（`src/ui/{transient_warning.ts,TransientWarningBanner.tsx,ResourceHudStrip.tsx,TacticalBoard.tsx,TimelinePane.tsx,view_helpers.ts,types.ts,styles.css}`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`, `vite.config.ts`）**：
  - `ResourceHudStrip.tsx` および `TacticalBoard.tsx` から過去不足履歴に基づく常時居座り `[EG不足]` バッジ・不足強調枠を撤去し、タイムライン上へ控えめな破線装飾の不発ピン（`.tl-pin.is-rejected`、共通 `useTooltip` に残り時間・所持／必要／不足量を表示、編集モードでドラッグ修正可）を追加。
  - 純粋コントローラ `src/ui/transient_warning.ts`（`app-ui-logic` チャンク分離）と 0px レイアウトシフトなフローティングオーバーレイ `src/ui/TransientWarningBanner.tsx` を新設。GUI 編集による新規不発発生または再生／シークによる不発フレーム到達・通過時にのみ一時表示し、戦闘ログへ一切残さず、修飾キー単体を除く任意キー押下（`INPUT`/`TEXTAREA`/`SELECT` 入力非阻害）またはクリックで即座に消去・同一フレーム静止時の無限再表示を抑止。
- **テスト・i18n・バージョン・仕様書同期（`tests/engine/resource_fizzle.test.ts`, `tests/ui/transient_warning.test.ts`, `tests/build/vite_config.test.ts`, `package.json`, `package-lock.json`, `README.md`, `SPEC.md`, `docs/specs/engine_and_ui.md`）**：
  - 日英 9 キーを 1:1 追加・リント文言を不発／非消費表現へ更新し、単体テスト 2 ファイル新設および既存テスト整備（全 36 テストファイル / 247 テスト合格・型エラーゼロ・本番ビルド警告ゼロ）を確認してバージョンを `v0.33.0` へ更新。

---

## v0.32.1 — 2D 盤面オンユニット通常 EG 表示の 1 チャージ単位進捗バー＋右側チャージ完了アイコン方式への刷新

- **純粋 HUD モデル算出ロジックの刷新（`src/ui/board_hud.ts`）**：
  - `StandardEnergyBarModel` から旧「中央分割線配列（`segmentDividers`）＋常時 `×N` テキスト（`chargesBadgeText`）」を廃止し、実機準拠の「1 チャージ単位進捗バー（`barFillRatio`：`0..1`）＋ バー右側のチャージ完了アイコン点灯（`readyCharges` / `chargeIconMode` / `chargeIconCount` / `compactChargeText`）」へ刷新する純粋算出関数 `computeStandardEnergyBarModel` を新設。
  - `readyCharges = Math.floor((currentEnergy + 1e-6) / effectiveUltCost)` により浮動小数点境界（例：`19.9999999`）の切り捨て落ちと将来の消費減少バフによるチャージ数増加の双方へ対応。上限未満時の端数進捗は素朴な剰余演算による `1.0` ラップアラウンドを避け `Math.max(0, currentEnergy - readyCharges × effectiveUltCost) / effectiveUltCost` で算出、最大上限到達時（`isMaxFull = true`）は `barFillRatio = 1` とした。
  - `readyCharges = 0` で非表示、`1..3` で個別アイコン横並び（`chargeIconMode: 'icons'`）、`4` 以上で 1 マス幅はみ出し防止のアイコン 1 個＋`×N` 集約表示（`chargeIconMode: 'compact'`）へ切替。あわせて 1 マス幅内（`plateW <= cellSize - 2`）でメインバー・右側アイコン群・左隣サブリソース・直下溢れ EG 貯蔵プールを非重複配置する純粋座標算出関数 `computeStandardEnergyHudLayout` を導入。
- **2D 盤面 SVG 描画・CSS・テスト・バージョン・仕様書同期（`src/ui/{TacticalBoard.tsx,styles.css}`, `tests/ui/{board_hud,playback_and_filters}.test.ts`, `tests/engine/labyrinth_and_charges.test.ts`, `package.json`, `package-lock.json`, `README.md`, `SPEC.md`, `docs/specs/engine_and_ui.md`）**：
  - オンユニット頭上 HUD の通常 EG バーを 1 チャージ単位進捗＋発動可能／上限満タン発光グラデーションへ更新し、バー右側に暗色縁取り付き 4 点スパーク SVG アイコン（4×5 巨大ボス赤床でも高視認性）を描画。L.L. の溢れ EG 貯蔵プールはバーおよびアイコン下端より垂直分離した直下行へ配置し、`.board-canvas-wrap` 0px レイアウト不変・`--ui-scale` 連動・ネイティブ `title` ゼロを厳守。
  - `tests/ui/board_hud.test.ts` および `tests/engine/labyrinth_and_charges.test.ts` で 1 チャージ／2 チャージ全進捗段階・浮動小数点境界・3 チャージ個別＆4 チャージ以上コンパクト集約・1 マス内幾何学的非重複を網羅検証し、全 34 テストファイル / 238 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認してバージョンを `v0.32.1` へ更新。

---

## v0.32.0 — B 級アンブラ『ラビリンス』新規収録（全 17 コンビクト）・攻撃回復型＆コア破壊リチャージ基盤・枷連動チャージ／コスト＆開幕 EG 完全データ駆動移行

- **汎用エネルギー・チャージ・移動必殺基盤の実装 ＆ ハードコード全廃（`src/schema/{common,convict}.ts`, `src/engine/{timeline,resources}.ts`）**：
  - **攻撃回復型エネルギー基盤**：`passive_energy_regen_per_sec`（既定 `1`、`0` で自然回復停止・回能速度バフ下も `0 × rate = 0` を厳守、外部即時供給は正常受取）および `energy_gain_on_normal_attack`（通常攻撃 `category === 'normal'` かつ非 DoT の実生存敵命中時 `hitEnemyIds.length > 0` に通常 EG 加算、`kind: 'normal_attack_energy'` 記録）を追加。
  - **コア破壊時エネルギーリチャージ基盤**：`core_break_energy_refund`（`mode: 'full_charge' | 'fixed'`, `trigger_scope: 'self_break' | 'any_break'`, `min_shackle?`, `requires?`）を追加し、`core_break_start`（コア残数 `> 0` → `0` 遷移の敵 1 体ごとに `priority: 30` で確定生成）に連動して即時リチャージ（`kind: 'core_break_refund'` 記録）。同一必殺で 2 体同時ブレイク時は 2 回分発火して最大 2 チャージ上限へ満タン到達し、未ブレイク／既ブレイク／コアなし敵への誤発火を遮断。
  - **枷連動コスト＆チャージ単一ソース化 ＆ 移動伴う必殺**：`cost_shackle_modifiers`・`max_charges_shackle_modifiers`・`moves_to_target`（発動時移動・他味方占有時の不可分スワップ対応）を追加し、`resolveEffectiveUltCost` / `resolveEffectiveMaxCharges` / `resolvePassiveEnergyRegenPerSec` 純粋ヘルパへ単一ソース統一。旧ハードコード定数 `S4_ENERGY_BONUS_CONVICT_IDS` および未定義キャラへの 4 枷 `+18` 暗黙フォールバックを完全撤廃。
- **B 級アンブラ『ラビリンス』新設 ＆ 既存マスタ全 17 体横展開（`data/master/convicts/labyrinth.yaml`, 既存 13 コンビクト YAML）**：
  - `data/master/convicts/labyrinth.yaml`（`MBCC-S-163`, B 級アンブラ, Lv1/Lv90 基礎ステ, 服従度 `+25 ATK`, 攻撃回復 `0 EG/s`＋通常 `+1 EG`, 最大 2 チャージ `20` / 4 枷 `17`, 移動＋3×3 5 段 1 コア必殺『粛清指令』, 狂瞳深化『契約終了』コア破壊リチャージ, P1『生体電気』, P2『戦闘形態』, 1/3/5 枷 ATK `+5%`, 専属『猫の飼い主』メタ）を新設し、着弾／移動フレーム・服従度 30〜50%・P1/P2 細部・2 枷 2 ヒット EG・専属未実装細部を日英手順付きで `pending_verifications` へ誠実登録。
  - 既存マスタへ複数チャージ（`requiem`: 無凸 `max_charges: 2`［上限 `40`］、`falulu`: `max_charges: 1`＋3 枷 `+1`［上限 `24 → 48`］、`demolia`: `max_charges: 1`＋1 枷 `+1`）、4 枷開幕 EG（`requiem` / `falulu` / `yao` / `jichuan`: `+18`、`che` / `countess_chelsea`: `+10`）、および 4 枷必殺消費 `-3`（`emp` / `hecate` / `hella` / `demolia` / `kk` / `ariel` / `ninety_nine`）を完全データ駆動反映。
- **UI・i18n・ベンチマーク安定化・テスト・バージョン更新（`src/ui/{board_hud.ts,TacticalBoard.tsx,ResourceHudStrip.tsx}`, `src/i18n/locales/{ja,en}.ts`, `tests/engine/{labyrinth_and_charges,periodic_dot,ll_support,resources,verification}.test.ts`, `tests/schema/convicts_catalog.test.ts`, `tests/ui/{board_hud,playback_and_filters,roster_editor}.test.ts`, `package.json`, `package-lock.json`）**：
  - 盤面頭上 HUD の複数チャージ分割線＆`×N` バッジ・攻撃回復型ツールチップ・コア破壊リチャージ履歴を `board_hud.ts` / `TacticalBoard.tsx` / `ResourceHudStrip.tsx` と日英辞書（9 キー 1:1 追加）へ接続（0px レイアウト不変・ネイティブ `title` ゼロ）。
  - `tests/engine/periodic_dot.test.ts` へ計測前 JIT ウォームアップを追加して並列実行時の CPU スパイクフレークを解消（ローカル厳格 `< 500ms` 基準維持）。
  - `tests/engine/labyrinth_and_charges.test.ts` を新設し、全 34 テストファイル / 237 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認してバージョンを `v0.32.0` へ更新。

---

## v0.31.1 — 局長権能【限界突破】外周ゲージ部分弧アーク化 ＆ 局長権能 HUD 大型化・盤面寄り配置修正

- **【限界突破】外周ゲージの左上部分弧アーク化 ＆ 幾何学的非交差保証（`src/ui/board_hud.ts`, `src/ui/TacticalBoard.tsx`, `src/ui/styles.css`）**：
  - 360° 全周リングが右下（4〜5時方向）の【深層狂瞳】スタック赤丸バッジ背後を横断して進捗が隠れる視認性不具合を解消するため、限界突破値（`0..100`）外周ゲージを **時計の 8時方向（`150°`）から 12時方向・真上（`270°`）へ時計回りに伸びる `120°` 部分弧アーク** へ変更。
  - `computeOverlimitArcGeometry`・`getOverlimitBuffBadgeGeometry`・`doCircularAngleRangesOverlap` を `src/ui/board_hud.ts` の純粋関数として実装し、下地ダークレール＋赤〜橙グラデーション発光進捗弧（`10/10` 満タン時は紅金発光、`0%` 時は `progressPath: null` で丸点残留を防止）と右下【深層狂瞳】バッジ（4時半方向 `45°`）・直下 `◆ 数字` との完全分離を幾何学的に保証。編集モード時の `[F]` キーバッジも左上弧と干渉しない右上（1時半方向）へ再配置。
- **局長権能 HUD の大型化 ＆ 8×5 盤面寄り配置・単一ソース回避矩形更新（`src/ui/board_hud.ts`, `src/ui/TacticalBoard.tsx`, `src/ui/styles.css`）**：
  - コア直径を `72px` から **`86px × var(--ui-scale)`**（外周オーバーレイ SVG `112px × var(--ui-scale)`）へ拡大し、内部アイコン・ラベル・右下スタック丸バッジ・直下 `◆ 数字`／ひし形ドットの視認性を強化（`rem` 二重スケーリング回避を維持）。
  - 純粋レイアウト算出関数 `computeChiefPotestasHudLayout` を導入し、8×5 盤面の実描画右外縁・下端を基準にワイド／4K 画面では盤面すぐ右脇（`board_right`）へ寄せて右端孤立を解消、縦長画面では盤面すぐ下・右端揃え（`board_below`）で右下マス `(7, 4)` 被りを回避、狭小画面・`130%` 倍率では `.board-canvas-wrap` 内へ安全クランプ（`corner_clamped`）。あわせてキャラ横スキルポップアップの `avoidRects` を単一ソース同期し、味方ドラッグ移動・ステージペイント・座標指定・移動パス追加中は透過パススルー（`.is-board-passthrough`）として `(7, 4)` 操作との競合および 0px レイアウトシフト不変条件を厳守。
- **単体テスト拡充・バージョン更新・仕様書同期（`tests/ui/board_hud.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`, `README.md`, `SPEC.md`, `docs/specs/engine_and_ui.md`）**：
  - `tests/ui/board_hud.test.ts` へ `0% / 50% / 100%` 部分弧長・角度帯＆ユークリッド距離非交差検証およびワイド／縦長／狭小＋ポップアップ回避の盤面寄りレイアウト検証を追加し、全 33 ファイル / 233 テスト合格・型エラーゼロ・本番ビルド警告ゼロを確認してバージョンを `v0.31.1` へ更新。

---

## v0.31.0 — 2D 盤面オンユニット常時リソース HUD・局長権能 2 モード常時表示 HUD・編集モード 0px レイアウト不変修正

- **エンジン状態スナップショット拡張 ＆ 純粋盤面 HUD モジュール新設（`src/engine/state.ts`, `src/ui/board_hud.ts`, `vite.config.ts`）**：
  - `BattleSnapshot` へ限界突破消費バフ（【深層狂瞳】等）の現在スタック数・最大スタック数・残り持続フレーム・最大持続フレームを直接参照できる `overlimitBuff: OverlimitBuffSnapshot | null`（再発動時のスタック累積・上限 10 層・90F 持続更新対応）を公開し、`ActiveBuffInstance` へ移動トークン識別・離脱後残余フラグ（`mobileTokenId` / `isTokenLinger`）を保持。
  - React/DOM 非依存の純粋モジュール `src/ui/board_hud.ts` を新設し、`vite.config.ts` の `resolveManualChunk` で `app-ui-logic` チャンクへ振り分け。特定キャラ ID のハードコードを一切排除したデータ駆動分類（`classifySideGaugeResource` / `resolveAllyBoardHudModel` / `resolveChiefPotestasHudModel` / `resolveResourceStripSummary`）により、通常 EG 横バー（単一・複数チャージ境界線＆`×N`・溢れ EG 貯蔵プール）、サークルゲージ（`m_value`・`inspiration` 統一）、スタック数バッジ（`book`・`mark`・最大 90 級カウント系対応）、上側トークン／残余・形態／法陣チップ（最大 2 個）、および局長権能 2 モードを純粋算出。
- **編集モード ON/OFF 時の 0px レイアウト不変保証（`src/ui/HeaderBar.tsx`, `src/ui/BoardActionDock.tsx`, `src/ui/styles.css`）**：
  - ヘッダ直下の編集・YAML サブツールバー行（`.header-edit-row`）を固定高さ（`calc(34px * var(--ui-scale))`・折り返し禁止）で常時レンダリングし、未保存変更バッジの常時スロット化および `dock` 選択時の `BoardActionDock` 固定高さ常時予約と合わせ、編集モード切替時のヘッダ総高さおよび `.board-canvas-wrap` のサイズ・位置の縦レイアウトシフトを 0px へ完全解消。
- **2D 盤面オンユニット HUD・常時表示 2 モード局長権能 HUD・左ペイン省スペース化（`src/ui/TacticalBoard.tsx`, `src/ui/ResourceHudStrip.tsx`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`, `tests/ui/board_hud.test.ts`）**：
  - 全味方コマ頭上の統一視線ラインへ高コントラスト半透明プレート＋オンユニットリソース HUD（`pointerEvents="none"`・ネイティブ `title` ゼロ・全詳細を共通 `useTooltip` 統合）を常時描画。
  - 盤面右下の局長権能 HUD を閲覧モードでも非表示にせず常時表示化（閲覧時はクリック誤爆防止・ホバー詳細のみ、編集時は同位置同寸 0px シフトでクリック／D&D／`F` キー高速発動）し、コア直径 `72px × var(--ui-scale)` へ存在感を強化。通常権能 7 種はひし形ドット配列、【限界突破】は外周 `0..100` 赤弧＋右下赤丸【深層狂瞳】スタック数＆残り時間リング＋直下 `◆ 数字` へ自動切替描画。
  - `ResourceHudStrip.tsx` を既定折りたたみ 1 行サマリバー（『晴れ空の霧』・返還・召喚消滅・警告要約のみ表示、クリック展開で全詳細・CT・履歴を閲覧）へスリム化。
  - 日英 34 キーを 1:1 追加、`tests/ui/board_hud.test.ts` 新設および `vite_config.test.ts`・`playback_and_filters.test.ts` 更新（全 33 ファイル / 231 テスト合格・型エラーゼロ・本番ビルド警告ゼロ）を実施し、バージョンを `v0.31.0` へ更新。

---

## v0.30.0 — S 級カタリシス `+＼L.L.／+` 新規収録 ＆ 汎用サポーター基盤（複数チャージ必殺・溢れ EG 貯蔵・移動トークンバフ・開幕召喚キャンセル＆リント）

- **汎用スキーマ ＆ エンジン基盤拡張（`src/schema/{common,convict}.ts`, `src/safety/safety_guard.ts`, `src/engine/{timeline,state,breakdown,resources,lint,verification}.ts`）**：
  - **複数チャージ必殺 ＆ 開幕リソース付与**：`max_charges`・`cost_by_level`・`opening_resource_bonuses` を追加し、スキル Lv 連動の単一チャージコスト × 最大チャージ数（例：L.L. Lv1 `33×2=66`〜Lv10 `24×2=48`）および枷由来の開幕自身 EG（`+18`）・開幕局長 EG（`+1`・局長上限クランプ）を完全データ駆動化。
  - **遅延味方 EG 供給 ＆ 溢れ EG 収集貯蔵プール**：`energy` 効果の Lv／枷連動供給・`exclude_self`・非通常 EG キャラ除外・`release_overflow_pool` と、汎用 `overflow_energy_collector`（1 秒 15F バケット毎秒上限 `3` 点・変換率 `20%/30%/40%`・貯蔵上限 `6/7/8` 点・必殺 `+2F` 一括放出・開幕召喚キャンセル時停止）を `src/engine/resources.ts` へ実装。
  - **局長権能トリガー連携**：`energy_recovery_bonuses` へ `trigger_on: 'on_potestas'` の時限回能バフ（例：L.L. P2 120F `+10%..+20%`）を追加し、`EventBusTopic` へ `POTESTAS_CAST` を追加してコンビクト `listeners`（例：L.L. 3 枷の全味方 ATK `+3%` 永続最大 5 層）をタイムライン展開へ接続。
  - **単一移動トークン型バフ ＆ 術者参照 `stat_transfer` ＆ 開幕召喚キャンセル（全 19 種リントへ）**：`mobile_tokens`（初期所持・アクション連動移行・モディファイア単位の離脱後残余持続 `linger_on_leave_f` と即時 `force` 終了、`stat_transfer.source: 'caster'`）および `opening_summon_guard` を実装し、19 種目のリント規則 `OPENING_SUMMON_CANCELLED`（`10F` 残 `02:29.33` 以前移動で警告、`11F` 残 `02:29.27` 以降で維持）を追加。
- **`+＼L.L.／+` 正本マスタ収録 ＆ UI・i18n・テスト整備（`data/master/convicts/ll.yaml`, `src/ui/{ResourceHudStrip.tsx,view_helpers.ts,styles.css}`, `src/i18n/locales/{ja,en}.ts`, `tests/engine/ll_support.test.ts`）**：
  - 全 16 コンビクト体制として `+＼L.L.／+`（`ll`, `MBCC-S-112`）をグローバル版確定基礎ステ（Lv1/Lv90）・服従度（累計 `HP+211, ATK+12`）および実機 15fps 実測確定値（`+2F` 供給・開幕 `10F/11F` 【タマちゃん】キャンセル境界）に基づき収録し、未実測細部 6 件を `pending_verifications` へ正式登録して `verification.ts` と連携。
  - `ResourceHudStrip.tsx` へ複数チャージ数・溢れ EG 貯蔵残量・開幕召喚消滅バッジを日英 1:1 追加（盤面 0px レイアウト不変・ネイティブ `title` ゼロ）。
  - `tests/engine/ll_support.test.ts` 新設およびカタログ・リント・編成・バージョンテスト更新（全 32 ファイル / 225 テスト合格・本番ビルド警告ゼロ）を実施し、バージョンを `v0.30.0` へ更新。

---

## v0.29.0 — フルステージ編集機能完成（敵移動パス GUI ＆ 2D ルートプレビュー・Wave ＆ トリガー編集・白紙ステージ新規作成）

- **純粋ステージ編集コントローラ拡張（`src/ui/stage_editor.ts`, `src/ui/yaml_upload.ts`）**：
  - 敵移動パス（`path` キーフレーム）の CRUD（`addEnemyPathPoint` / `updateEnemyPathPoint` / `removeEnemyPathPoint` / `clearEnemyPath` / `normalizeEnemyPath`）を追加。空パスへの初回追加時に `spawn.pos / appear_f` を始点として自動アンカーし、フレーム昇順整列・重複フレーム自動回避・フットプリント盤面クランプ・`path[0]` と `spawn.pos` の双方向同期により `getEnemyPositionAt` との完全一致を保証。あわせて `canEnemyOccupyTile` 単一ソースの岩衝突判定 `checkEnemyPathBlockedCollision` を追加し、`ENEMY_ON_BLOCKED_TILE` リントと 1:1 連動させた。
  - 正本 `StageWaveSchema` / `waves.ts` に完全準拠した Wave CRUD（`addStageWave` / `updateStageWave` / `moveStageWave` / `removeStageWave` / `setStageEnemyWave` / `getStageWaveTriggerMode`）を追加。一意 ID 自動採番・連番 `order` 維持・移行トリガー 2 方式（`clear_or_timeout`＝全滅湧き早め＋タイムアウト上限 `timeout_f` ／ `clear_only`＝全滅待ちのみ `timeout_f: null`）・先頭 Wave `initial_delay_f`・`next_wave_delay_f`、および Wave 削除時の敵 `wave_id` 安全解除による `MISSING_REFERENCE` 防止を実装。
  - 8×5 固定盤面の白紙ステージ生成（`createBlankStage`：一意 ID `custom_stage_N` 自動採番・右端湧き口／初期敵テンプレート選択可）、ステージ基本メタ編集（`updateStageMeta`：日英表示名・説明・制限時間 `time_limit_f`・`chief_enabled`）、および敵削除・Wave 削除・ステージ切替時の非破壊クロスエディタ整合ヘルパ（`reconcileChartForStage`）を追加。さらに `yaml_upload.ts` で単体 Stage YAML 読込時の `preferredStageId` 返却に対応。
- **`[ステージ]` タブ UI 拡張 ＆ 2D 盤面ルートプレビュー（`src/ui/{StageEditorPane.tsx,StageWaveEditorSection.tsx,StageEnemyPathSection.tsx,TacticalBoard.tsx,InspectorPane.tsx,useStageEditor.ts,styles.css}`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - 責務肥大化防止のため Wave 編集を `StageWaveEditorSection.tsx`、敵移動パス編集を `StageEnemyPathSection.tsx` へ分離し、`StageEditorPane.tsx` へステージ切替セレクタ・`[+ 白紙ステージ新規作成]`・基本メタ編集・常時表示の敵所属 Wave セレクトを統合。`useStageEditor.ts` でステージ別の編集状態＆カスタムステージを独立保持し、プリセットを壊さず自由に切替・Undo/Redo・リセット・YAML 保存＆再読込可能とした。
  - `TacticalBoard.tsx` へ選択敵の移動パス 2D ルートプレビュー（折れ線矢印・番号ドット `1, 2, 3...`・岩衝突赤強調）および連続クリック経由地追加モード（ライブ予測破線矢印＋フットプリント枠、`Escape`／終了ボタン／他タブ切替で自動解除、`.board-canvas-wrap` 0px レイアウトシフト・ネイティブ `title` ゼロ）を実装。
  - `App.tsx` の `workingDataset` 合成へカスタムステージ統合と `reconcileChartForStage` による非破壊整合を組み込み、削除済み敵参照が残存するチャートや白紙ステージ切替時でもクラッシュゼロで即時再シミュレーション・リント可能とした。
- **日英 i18n・単体テスト・バージョン更新・仕様書同期（`tests/ui/stage_editor_full.test.ts`, `tests/ui/playback_and_filters.test.ts`, `tests/build/vite_config.test.ts`, `package.json`, `package-lock.json`, `README.md`, `SPEC.md`, `docs/specs/engine_and_ui.md`）**：
  - 日英 50 キーを 1:1 追加し、`tests/ui/stage_editor_full.test.ts` を新設して敵移動パス CRUD＆岩通過 `ENEMY_ON_BLOCKED_TILE` 検知、Wave CRUD＆全トリガー種別シミュレーション＆削除時参照掃除、白紙ステージ生成＆YAML ラウンドトリップ＆再読込、および敵削除・白紙切替時のクロスエディタ安全整合を Vitest でロック（全 31 ファイル / 218 テスト合格・本番ビルド警告ゼロ）し、バージョンを `v0.29.0` へ更新。

---

## v0.28.0 — `[ステージ]` タブ新設（盤面タイル属性ペイント・敵ユニット CRUD ＆ スペック編集・Stage YAML 出力 GUI エディタ）

- **純粋ステージ編集コントローラ ＆ 独立フック新設（`src/ui/stage_editor.ts`, `src/ui/useStageEditor.ts`, `vite.config.ts`）**：
  - React/DOM 非依存の純粋モジュール `src/ui/stage_editor.ts` を新設し、`vite.config.ts` の `resolveManualChunk` にて `app-ui-logic` チャンクへ振り分け。
  - 盤面タイルペイント 5 種ブラシ（`normal` / `blocked` / `ally_blocked` / `spawn` / `chief` ＋ `'none'`）の純粋操作 `applyStageTilePaint` を実装し、岩と味方不可の相互排他、`chief_pos` 上への `'blocked'` 塗布拒否による `TILE_CONFLICT` の構造的防止、`(y, x)` 決定論的整列・重複排除、連続ドラッグ 1 ストローク = 1 Undo（`finalizeStageDragEdit`）、および制限タイル一括クリア（`clearStageRestrictedTiles`）を保証。
  - 敵ユニットの追加（`addStageEnemy`：一意 ID 自動採番・空きマス配置・既定 `1×1` / DEF 300 / MDF 300）、複製（`duplicateStageEnemy`）、削除（`removeStageEnemy`：`pending_verifications` 参照の安全掃除含む）、およびスペック更新（`updateStageEnemy`：HP `null` 切替・DEF/MDF・占有サイズ `W×H` と `spawn.pos` / 全 `path` 境界クランプ＆初期 `path[0]` 同期・`allow_ally_overlap`・`appear_f` / `targetable_f` / `despawn_f`・`core_spec` ＆ `expose_events` CRUD の `StageSchema` 不変条件維持）を実装。
  - `serializeStageToYaml`（`js-yaml` `CORE_SCHEMA` ＋ `StageSchema.parse` 100% ラウンドトリップ通過）と `areStagesEqual`・Undo/Redo/Reset 履歴管理を提供し、状態管理フックを `src/ui/useStageEditor.ts` へ独立分離。
- **インスペクタ `[ステージ]` タブ ＆ 2D 盤面ペイント連動（`src/ui/{StageEditorPane.tsx,InspectorPane.tsx,TacticalBoard.tsx,types.ts,styles.css}`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - `InspectorPane.tsx` を 6 タブ構成（`ログ` / `警告` / `計算式` / `編集` / `編成` / `ステージ`）へ拡張し、日英両言語・`--ui-scale` 100/115/130% で 2 段崩れしないタブバーと `.board-canvas-wrap` 0px レイアウトシフトを維持。
  - `TacticalBoard.tsx` へクリック＆ドラッグ連続タイルペイント層および敵フットプリント境界プレビュー付き配置指定層（すべて共通 `useTooltip`、ネイティブ `title` ゼロ）を統合し、他タブ切替および `Escape` キーで誤爆防止の自動解除を実施。
  - `App.tsx` で `draftStage` を作業用データセットへリアルタイム合成し、2D 盤面・計算式（敵 DEF/MDF 変更による即時ダメージ再計算）・リント（`ALLY_ON_BLOCKED_TILE` / `ENEMY_ON_BLOCKED_TILE` 即時再評価）・タイムライン・`Ctrl+Z` / `Ctrl+Y`・プリセット／YAML 切替を破綻なく結線。
- **テスト拡充・バージョン更新・仕様書同期（`tests/ui/stage_editor.test.ts`, `tests/build/vite_config.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`, `README.md`, `SPEC.md`, `docs/specs/engine_and_ui.md`）**：
  - `tests/ui/stage_editor.test.ts` を新設してタイルペイント 5 種相互排他・`chief_pos` 保護・連続ドラッグ Undo/Redo・敵 CRUD＆クランプ＆`path[0]`同期・Stage YAML ラウンドトリップ＆`safety_guard` 通過・`evaluateDamageBreakdown` / `lintTimeline` リアルタイム連動を Vitest でロック（全 30 ファイル / 213 テスト合格・本番ビルド警告ゼロ）し、バージョンを `v0.28.0` へ更新。

---

## v0.27.0 — 盤面タイル属性（通常／岩［完全侵入不可］／味方侵入不可［敵専用］）スキーマ・リント検証・2D 盤面描画＆GUI 移動ガード基盤

- **ステージスキーマ拡張 ＆ 安全弁強化（`src/schema/stage.ts`, `src/safety/safety_guard.ts`）**：
  - `StageGridSchema` へタイル属性 `BoardTileType = 'normal' | 'blocked' | 'ally_blocked'` および後方互換オプショナル配列 `ally_blocked_tiles`（既定 `[]`・省略時は全マス `'normal'`）を追加し、既存の `blocked_tiles` / `spawn_tiles` / `chief_pos` と一貫したデータ表現を確立。
  - Zod `.superRefine` および `safety_guard.ts`（`TILE_CONFLICT` コード追加）により、盤面範囲外座標、配列内の重複座標、`blocked_tiles` と `ally_blocked_tiles` 間の矛盾座標、および `chief_pos` と `blocked_tiles` の重複を即時棄却。
  - 単一ソース純粋ヘルパ `isStageTileInBounds` / `getBoardTileType` / `canAllyOccupyTile` / `canEnemyOccupyTile` を `src/schema/stage.ts` へ集約し、エンジン・リント・UI 間の二重実装を排除。
- **タイル侵入違反リント 2 種追加（`src/engine/lint.ts`、全 18 種へ拡張）**：
  - `ALLY_ON_BLOCKED_TILE`（`error`）：味方の初期配置（`initial_positions`）・移動先（2 人スワップ移動双方を含む、`unit_move` 優先走査で同一コマンド二重発報を抑止）が `'blocked'` / `'ally_blocked'` 上にある場合、および局長マス（`chief_pos`）が `'blocked'` 上にある場合を検知。
  - `ENEMY_ON_BLOCKED_TILE`（`error`）：敵の出現位置・マルチマスフットプリント・キーフレームおよび線形補間移動経路が `'blocked'`（岩）と重なる場合を検知しつつ、`'ally_blocked'` 上の敵配置・通過は正常仕様として許容。既存の公開 3 チャート（`yakuzo_requiem6_sample`, `starter6_sample`, `waves_sample`）で誤爆 0 件を確認。
- **2D 盤面タイル描画 ＆ GUI 編集移動先ガード ＆ テスト（`src/ui/{TacticalBoard.tsx,chart_editor.ts,view_helpers.ts,useChartEditor.ts,styles.css}`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`, `tests/`, `package.json`, `package-lock.json`）**：
  - `resolveBoardTileVisualMeta` / `summarizeStageTileAttributes` を新設し、`'blocked'`（斜線ハッチ＋幾何学岩アイコン＋ラベル）と `'ally_blocked'`（破線枠＋斜線＋立入禁止アイコン＋ラベル）を明確に区別描画。ホバー時は共通 `useTooltip`（ネイティブ `title` ゼロ）で意味を表示し、制限タイル存在時のみ固定高さ `.board-footer` へ条件付き凡例スウォッチを 0px レイアウトシフトで表示。
  - `canMoveUnitToTile` を `canAllyOccupyTile` 単一ソースへ委譲し、さらに `isAllyMoveCommand` / `canPickTileForCommand` を追加して D&D・盤面マス指定・移動ターゲティングで味方移動先のみを視覚的・操作的にガード（スキル／局長権能の対象マス指定は敵が `'ally_blocked'` 上に居るケースを妨げないよう許容）。
  - スキーマ 3 種別マトリクス・Zod／安全弁棄却・新規リント 2 種・公開チャート誤爆ゼロ・GUI 移動／スキル対象ガード・盤面視覚メタデータおよび `APP_VERSION` (`0.27.0`) を Vitest でロック（全 29 ファイル / 209 テスト合格・本番ビルド警告ゼロ）。

---

## v0.26.0 — 汎用データ駆動「周期 DoT（Periodic DoT）」ティック自動生成基盤 ＆ 離塵『離火』15F 燃焼 DoT 接続

- **汎用 Periodic DoT スキーマ ＆ 離塵『離火』マスタ接続（`src/schema/{common,convict,rules,stage,roster_chart,breakdown}.ts`, `src/safety/safety_guard.ts`, `data/master/convicts/lichen.yaml`）**：
  - 特定キャラ ID やマーク名をハードコードせず燃焼・流血・感電等へ横展開できる `PeriodicDotSpecSchema`（`id`, `mark_tag`, `source_action_id`, `tick_interval_f`, `first_tick_delay_f`, `timer_refresh_mode: 'keep_phase' | 'reset'`, `mult` / `mult_formula` / `skill_slot` + `level_multipliers` / `ecb_multipliers`, `scale_by_stacks`, `defense_kind`, `damage_tags`, `crit_mode`, `priority`, `evaluation_mode: 'dynamic' | 'snapshot_on_apply'`, `applier_scope: 'self' | 'any'`, `max_ticks_per_application`, `verification_ids`）を新設し、`ConvictSchema.periodic_dots` および `RulesFileSchema.periodic_dots` へ追加。
  - あわせて `EnemyInstanceSchema.spawn.despawn_f`、`ChartSchema.duration_f`、`PendingVerificationScopeSchema.periodic_dot_ids`、および `DamageBreakdown` / `DamageHitRecord` の周期 DoT 識別メタデータ（`isPeriodicDot`, `dotId`, `dotSourceMark`, `dotTickIndex`, `dotEvaluationMode`）を定義し、`safety_guard.ts` へ `periodic_dots[*].source_action_id` 参照整合検証を追加。
  - 第 1 号として `data/master/convicts/lichen.yaml` へ離塵の『離火』毎秒（`15F`）燃焼 DoT（`lichen_departing_flame_dot`、`burn_mark` 連動、`scale_by_stacks: true`、`damage_tags: [burn, burn_mark_dot, dot]`、`applier_scope: self`）を接続し、実機 15fps 録画未検証細部（初回 15F 遅延・再付与位相維持 `keep_phase`・【破禁】白値入替に対する `dynamic` vs `snapshot_on_apply` 評価）を `pending_verifications`（`lichen_dot_tick_phase`, `lichen_dot_unsealed_stat_eval`、日英検証手順ヒント付き）へ正式登録。
- **タイムライン展開・ダメージ計算・検証レジストリ連携・ファインダー高速化（`src/engine/{timeline,breakdown,damage_ledger,lint,verification,crimebrand_finder}.ts`）**：
  - `buildTimeline` に二分探索キュー挿入と汎用 Periodic DoT セッション展開を実装し、マーク付与から期限切れ・敵撃破・消滅（`despawn_f`）・チャート終端（`duration_f` / `time_limit_f`）まで `tick_interval_f` 間隔で `effect_hit` を自動生成（未出現・`targetable_f` 未到達・撃破済み敵への非生成、および `on_normal_attack` 誤発火・`MISSING_SYNERGY_MARK` 警告連打の抑止を徹底）。
  - `evaluateDamageBreakdown` および `buildDamageLedger` で `mult_formula`（安全 AST 評価）、`dynamic` / `snapshot_on_apply` の両評価方式、マーク失効境界フレームでの最終ティック評価コンテキスト保持、および `traceDamageVerification` の DoT 実発生時限定スコープ計上を実装。
  - `crimebrand_finder.ts` および `breakdown.ts` へ同一戦闘状態ヒット集約・他味方／本人影響サブセット別キャッシュ・遅延トレースサマリ構築・式評価コンテキストの遅延生成を導入し、大量の 15F DoT ティックを含む 6 名編成の全 104 刻印探索でもローカル `< 500ms` ＆手動フル再シミュレーション完全一致を死守。
- **UI 識別表示・日英 i18n・単体テスト・仕様書同期・バージョン更新（`src/App.tsx`, `src/ui/{FormulaInspector.tsx,TimelinePane.tsx,view_helpers.ts,types.ts,styles.css}`, `src/i18n/locales/{ja,en}.ts`, `tests/engine/periodic_dot.test.ts`, `package.json`, `package-lock.json`）**：
  - `FormulaInspector.tsx`（履歴一覧・サマリヘッダ）へコンパクトな `DoT` バッジとマーク名／ティック番号／評価方式ツールチップを、また `TimelinePane.tsx` へ主要スキルピンを埋め尽くさない軽量破線 DoT ピンと低ズーム自動コンパクト化を盤面 0px 不変・ネイティブ `title` ゼロ・日英 1:1 i18n（追加 10 キー）で整備。
  - `tests/engine/periodic_dot.test.ts` を新設して 15F ティック展開・各停止境界・スタック＆位相モード・離塵【破禁】白値入替 `814`／4 枷 `x1.5`／MDF 減算／5% 保底手計算検算・`verification.ts` 厳密スコープ・大量 DoT 下のファインダー `< 500ms` ＆手動一致・UI 連携を Vitest でロック（全 29 ファイル / 202 テスト合格・本番ビルド警告ゼロ）し、バージョンを `v0.26.0` へ更新。

---

## v0.25.1 — 刻印『晴れ空の霧』のチーム共有限界突破値カウント仕様修正 ＆ 実機検証済み項目の反映

- **スキーマ・マスタ定義の更新（`src/schema/master.ts`, `data/master/crimebrands.yaml`）**：
  - `CrimebrandOverlimitEnergyTriggerSchema` へカウント対象をデータ駆動で明示する `scope: 'team' | 'self'`（既定 `'team'`）を追加し、将来の個人限定トリガーにも拡張可能な設計とした。
  - グローバル版実機検証（防衛線 15fps 計測）結果に基づき、`mist_under_clear_sky`（晴れ空の霧）を `scope: 'team'`（チーム全体の累計獲得限界突破値 200 点ごとに装備者自身の通常エネルギー `+4`・CT `75F`）へ修正し、日英 `description` を整合更新。
  - `mist_under_clear_sky.pending_verifications`（`mist_under_clear_sky_carryover`）から実機確認済み項目（チーム共有カウント・局長 EG 上限 `10/10` 到達中の継続加算＆発動）を除外し、引き続き未実測の CT `75F` 中 200 点超過時の端数繰り越し・再発火タイミング細部のみを `assumed` として明確に残置。
- **リソース計算エンジン修正 ＆ 検証レジストリ連携確認（`src/engine/resources.ts`, `src/engine/verification.ts`）**：
  - `analyzeBattleResources` の `overlimit_energy_trigger` 処理を 2 段階（全味方獲得増分の集計 → 各装備者のトリガー評価）へ分離し、`scope === 'team'`（既定）で限界突破値を一切稼がない通常エネルギー型コンビクトが『晴れ空の霧』を装備していても別味方（霽川等）の獲得分で正常発動するよう修正。
  - 複数味方の同時装備（助戦併用等）での装備者別独立カウンタ・独立 CT・独立上限クランプ、非標準エネルギー型キャラ（`usesStandardEnergy === false`）への非発火、局長 EG 上限 `10/10` 到達による変換停止中の継続加算・発動、および `analyzeChartVerifications` による実発火時 `pending_verifications` 計上を保証。
- **UI 文言・日英 i18n・単体テスト・仕様書同期・バージョン更新（`src/ui/ResourceHudStrip.tsx`, `src/i18n/locales/{ja,en}.ts`, `tests/`, `README.md`, `SPEC.md`, `docs/specs/*.md`, `package.json`, `package-lock.json`）**：
  - `ResourceHudStrip.tsx` および日英辞書（1:1 追加 2 キー）でトリガーのカウント対象（チーム累計／個人累計）および局長 EG 満タン時の継続カウント注記を共通 `useTooltip` で明示（盤面 0px レイアウトシフト・ネイティブ `title` ゼロ維持）。
  - 限界突破値非生成装備者へのチーム共有発動・複数同時装備＆独立 CT／クランプ・局長 EG 上限 10 到達中の継続発動・CT 75F 抑制＆再発火・`scope: 'self'` 隔離・`verification.ts` 連携を Vitest でロックし、仕様書群を同期の上、バージョンを `v0.25.1` へ更新。

---

## v0.25.0 — 開幕エネルギー刻印データ駆動化・『晴れ空の霧』個人限界突破トリガー・霽川専属【活性化-人印】必殺エネ返還＆後出し猶予検証連携

- **開幕エネルギー刻印 ＆ 『晴れ空の霧』スキーマ・マスタ整備（`src/schema/master.ts`, `data/master/crimebrands.yaml`）**：
  - `CrimebrandSchema` へ `opening_energy_gain`（非負開幕エネルギー加算）、`energy_recovery_rate_bonus`（セット常時回能速度加算）、および `overlimit_energy_trigger`（`{ threshold, energy_gain, cooldown_f }`）を追加。
  - 全 104 刻印を精査し、`hope`（`+5`）および `corridor_echo`（`+8`）へ `opening_energy_gain` を、`mist_under_clear_sky`（晴れ空の霧）へ `{ threshold: 200, energy_gain: 4, cooldown_f: 75 }` および未実測の超過繰り越し・CT／局長 EG 上限停止中挙動を `pending_verifications`（`mist_under_clear_sky_carryover`, `status: 'assumed'`）として登録。
- **霽川 専属【活性化-人印】＆ 回能速度アップの完全データ駆動化（`src/schema/convict.ts`, `data/master/convicts/jichuan.yaml`）**：
  - `ConvictSchema` へ `energy_recovery_bonuses`（深化・枷・パッシブ・法陣切替の回能速度加算）および `ult_energy_refund`（活性化アクション・4 枷同時活性化・P1 時限回能バフ・専属 Lv 倍率・対象選出・通常／局長 EG 対象・`retroactive_window_f`）を追加。
  - `jichuan.yaml` へ狂瞳深化 `+10%`・2 枷 `+10%`・P2【三才同息-人】Lv1〜10 `+30%..+60%`・【人道陣】基礎 Lv1〜10 `+10%..+20%`（4 枷常駐）・P1 活性化 150F `+10%..+20%`・専属 Lv1/2/3（`50/75/100%`）および後出し猶予 `retroactive_window_f: 6` を設定し、`jichuan_ecb_retroactive_window`（`assumed`）と `jichuan_p2_human_regen`（`estimated`）を `pending_verifications` へ正式登録。
- **15fps リソース収支エンジン・信頼度レジストリ連携・HUD 可視化（`src/engine/{resources,verification}.ts`, `src/App.tsx`, `src/ui/{ResourceHudStrip.tsx,styles.css}`, `src/i18n/locales/{ja,en}.ts`）**：
  - `src/engine/resources.ts` から刻印 ID 直書きおよび霽川固有回能ハードコードを完全撤去し、動的エネルギー回復速度合算、`opening_energy_gain` 加算（`usesStandardEnergy` 限定）、『晴れ空の霧』個人 200 点到達→エネ `+4`・CT `75F` 抑制＆再発火、および霽川【活性化-人印】返還（正本式 `refund = ultCost × bearerEnergyRecoveryRateBonus × ecbScale`、通常 EG・局長 EG 上限クランプ、1 活性化 1 回限定、同一 `abs_f` および `+6F` 以内の後出し返還 `isRetroactive: true`）を実装。
  - `analyzeChartVerifications` へ `resourceAnalysis`（`import type` 循環依存ゼロ）を接続し、後出し返還実発生時の `retroactive_window_f` 仮置きや『晴れ空の霧』実発火を `activeItems` へ厳密計上（先出しのみ／未発火時は非水増し）。
  - `ResourceHudStrip.tsx` および日英 i18n（1:1 追加 11 キー）へ『晴れ空の霧』進捗／CT・返還チャージ・先出し／後出し返還履歴（回能速度連動値・後出し仮置き注記）を盤面 0px レイアウトシフト・ネイティブ `title` ゼロで統合。
- **テスト拡充・バージョン更新（`tests/`, `package.json`, `package-lock.json`）**：
  - 開幕エネデータ駆動＆非標準 EG 除外、『晴れ空の霧』200 点・CT 75F 抑制＆再発火、霽川専属 Lv1/2/3 × 回能速度合計（刻印込み）・通常／局長 EG クランプ・1 回限定・4 枷他陣同時活性化・後出し `0F / +6F` 成立 vs `+7F` 不成立境界＆不足リント非誤爆、`analyzeChartVerifications` 連動を Vitest でロック（全 28 ファイル / 195 テスト合格・本番ビルド警告ゼロ）し、バージョンを `v0.25.0` へ更新。

---

## v0.24.0 — データ信頼度バッジ・ダメージ計算項別「仮置き解除条件」可視化・『データ検証状況 ＆ 情報募集中』モーダル Web UI 統合

- **ヘッダ信頼度バッジ ＆ モーダル状態管理・背面ショートカット抑止（`src/App.tsx`, `src/ui/HeaderBar.tsx`, `src/ui/shortcuts.ts`）**：
  - `App.tsx` で `analyzeChartVerifications` をメモ化算出し、`HeaderBar.tsx` 上段操作群へ `.board-canvas-wrap` 0px レイアウトシフト厳守・`--ui-scale` 連動のクリック可能な信頼度バッジ（影響中 1 件以上：琥珀色 `⚠ 仮置き N件` / `⚠ N Assumed/Est.`、0 件：緑 `✓ 確定値のみ` / `✓ Verified Only`、共通 `useTooltip` で未実測／推定内訳と影響ヒット数を案内）を配置。
  - `resolveShortcutAction` へ `isModalOpen` ガードを追加し、検証モーダルおよびショートカットヘルプ表示中の背面再生・編集ショートカット誤爆を完全に抑止（`Escape` キーおよびオーバーレイ外クリックでの確実な閉鎖を実装）。
- **『データ検証状況 ＆ 情報募集中』2 タブモーダル ＆ 純粋 UI コントローラ（`src/ui/VerificationModal.tsx`, `src/ui/verification_ui.ts`, `vite.config.ts`）**：
  - React 非依存の純粋モジュール `src/ui/verification_ui.ts`（`vite.config.ts` にて `app-ui-logic` チャンクへ振り分け）を新設し、初期タブ選択（`chooseInitialVerificationTab`）・ステータス／カテゴリ／ソース種別／日英マルチトークン検索フィルタ（`filterGlobalVerificationItems`）・複数ヒット仮置き重複排除集約（`aggregateHitRecordsVerification`）・バッジ／マーク／ツールチップ整形・Clipboard API＋一時 `textarea` フォールバック付き報告テンプレートコピー（`copyVerificationReportTemplate`）を提供。
  - `VerificationModal.tsx` に「このチャートに影響中 (`activeItems`)」タブ（影響ヒット数・対象ユニット／敵サマリ付き）および「全データ情報募集中 (`globalItems`)」タブ（4 軸フィルタ＆日英検索・チャート影響中バッジ付き）を実装し、各カードへ解除条件強調ボックス・検証手順・ワンクリック実測報告 Markdown テンプレコピー（1.8 秒完了フィードバック）・フォーカスハイライトスクロールを搭載。
- **計算式インスペクタ・タイムライン・因果タイムラインへの仮置き件数＆解除条件統合（`src/ui/FormulaInspector.tsx`, `src/ui/BreakdownCausalTimeline.tsx`, `src/ui/TimelinePane.tsx`, `src/ui/view_helpers.ts`, `src/ui/InspectorPane.tsx`, `src/ui/types.ts`）**：
  - `FormulaInspector.tsx` のサマリヘッダへ `breakdown.verification` に応じた信頼度バッジを常時表示し、仮置き 1 件以上時は「このダメージの仮置き内訳（どこが埋まれば確定するか）」折りたたみパネル（ステータス・カテゴリ・対象名・`fieldPath`・現行仮値・説明・解除条件強調・検証手順・`[報告テンプレをコピー]`・`[一覧で見る]` モーダル該当項目フォーカス導線）を展開表示。
  - ヒット履歴一覧、`BreakdownCausalTimeline.tsx` ヘッダ／主攻撃ツールチップ、および `TimelinePane.tsx` の `damage_summary` / `hit_dmg` ピンへコンパクトな琥珀色マーク（`仮N` / `?N`）と `useTooltip` 内訳を統合し、`layoutTimelinePins` の推定ピン幅へ仮置きマーク分を加味して近接ピン重なりを防止。
- **日英 1:1 i18n・スタイル・単体テスト・仕様書同期・バージョン更新（`src/i18n/locales/{ja,en}.ts`, `src/ui/styles.css`, `tests/ui/verification_ui.test.ts`, `tests/build/vite_config.test.ts`, `tests/ui/playback_and_filters.test.ts`, `package.json`, `package-lock.json`）**：
  - 全 76 キーの日英 1:1 辞書追加・高コントラスト `--ui-scale` CSS 整備（ネイティブ `title` 属性ゼロ）・`tests/ui/verification_ui.test.ts` 新設により全 28 テストファイル / 191 テスト合格・チャンク警告ゼロビルドを確認し、バージョンを `v0.24.0` へ更新。

---

## v0.23.0 — データ信頼度＆未検証（仮置き・推定）レジストリ・ダメージ計算項別仮置きトレーサ・実測報告テンプレート生成基盤

- **統一信頼度＆未検証エントリスキーマ（`src/schema/{common,convict,master,stage,rules,breakdown}.ts`）**：
  - `VerificationStatus`（`'verified' | 'estimated' | 'assumed'`）、`VerificationCategory`（`'frame_timing' | 'multiplier_or_formula' | 'base_stat_curve' | 'enemy_spec' | 'resource_or_trigger' | 'other'`）、および同一エンティティ内 ID 重複を拒絶する `PendingVerificationSchema` / `PendingVerificationListSchema` を新設し、全マスタスキーマ（コンビクト・刻印・局長権能・モジュール・ステージ・共通ルール）へオプショナル `pending_verifications` を追加。
  - `DamageBreakdown` および `DamageHitRecord`（`DamageLedgerEntry`）へ `verification?: DamageVerificationSummary`（`assumedCount`, `estimatedCount`, `totalPendingCount`, `items: VerificationItem[]`）出力契約を追加。
- **全マスタの仮置き実態棚卸し（`data/master/convicts/*.yaml`, `data/stages/*.yaml`, `data/master/{crimebrands,chief_potestas}.yaml`）**：
  - 全 15 コンビクト（`requiem` の未実測スキル 4 種、`falulu` の大陸実測ベース GL 再検算＆通常攻撃、および暫定フレーム 13 体のアクション群）、2 ステージ（参考敵 DEF/MDF 600/450/300 および出現・コア露出フレーム）、局長権能（`dark_sound` / `ignite`）、汎用刻印（`tuning_zero` / `oasis` / `otherworld_phantom_flower`）の未実測・推定箇所を棚卸しし、日英説明・検証手順ヒント・`scope` 付きで `pending_verifications` へ登録。実測・確定済み項目（`requiem` `req_ult1` `8F`・`empower` `3F`・全 15 体 Lv1/Lv90 基礎ステおよび服従度報酬）は未検証対象から厳格除外。
- **純粋レジストリ＆ダメージ項別トレーサ＆報告テンプレ生成（`src/engine/verification.ts` 新設, `src/engine/{breakdown,damage_ledger,crimebrand_finder,index}.ts`）**：
  - `collectGlobalPendingVerifications`（明示項目・`confidence === 'assumed'`・`frame_accuracy !== 'measured_gl'` の重複排除統合＋組み込み中間レベル補間ルール）、`traceDamageVerification`（攻撃者・発動スキル・実参照モディファイア／刻印／バフ元／コアブレイク／マーク／同 F ニアミス・対象敵 DEF/MDF［仮想敵上書き時除外］・攻撃者および `stat_transfer` 元の中間レベル `1 < level < 90` 補間のみを厳密紐付け）、`analyzeChartVerifications`（チャート影響中 `activeItems` 対全データ `globalItems` 分離集計）、および日英対応 `formatVerificationReportTemplate` を純粋 TypeScript で実装。
  - `DamageBreakdownOptions.skipVerification`（`skipDependencies` 連動）を新設し、`crimebrand_finder.ts` 高速探索ループでのゼロオーバーヘッド（ローカル `< 500ms`）を維持。
- **規約定着・仕様書同期・単体テスト追加・バージョン更新（`docs/CODING_STYLE.md`, `tests/engine/verification.test.ts`, `package.json`, `package-lock.json`）**：
  - `docs/CODING_STYLE.md` へ未実測・推定値導入時の `pending_verifications` 必須登録規律を追記し、`README.md`・`SPEC.md`・`docs/specs/{data_schema,engine_and_ui}.md` を同期。`tests/engine/verification.test.ts` を新設してカタログ重複排除・確定項目非混入・イベント別厳密依存トレース・`activeItems`/`globalItems` 分離・日英報告テンプレ・ファインダー性能非劣化を Vitest でロック（全 27 ファイル / 184 件合格）。バージョンを `v0.23.0` へ更新。

---

## v0.22.0 — コンビクト固有の服従度 4 ステータス白値ボーナス導入・全 15 体実データ登録・編成ドロップダウン化

- **スキーマ拡張 ＆ 全 15 コンビクト実データ・公開編成プリセット更新（`src/schema/{convict,roster_chart,breakdown}.ts`, `data/master/convicts/*.yaml`, `data/rosters/*.yaml`）**：
  - `ConvictSchema` へ服従度上限 `compliance_max_pct`（既定 `100`、ヘラは `200`）および厳密昇順・正整数・上限以下をバリデーション保証する増分形式の `compliance_bonuses`（`HP / ATK / DEF / MDF`）と純粋ヘルパ `getConvictComplianceMaxPct` を追加。
  - グローバル版実装済みの実データに基づき、全 15 コンビクト（S 級 6 体＋スターター 9 体）へ服従度ステータス報酬を登録（レクイエム `ATK+40`・ファルル `ATK+38`・霽川 `HP+260/ATK+23`・離塵 `HP+440/MDF+45`・シーリン `HP+254/ATK+20`・曜 `ATK+31`・ヘラ 200% `ATK+39/DEF+12/MDF+10` 等）。
  - `RosterEntrySchema` へ `compliance_pct`（省略時は対象キャラ MAX：通常 `100`・ヘラ `200`）を追加し、旧 `compliance_atk_bonus` / `compliance_atk` / `compliance` 指定時の後方互換フォールバックを維持。公開編成プリセット 2 件（`yakuzo_requiem6_roster.yaml`, `starter6_roster.yaml`）を各キャラ MAX の `compliance_pct` へ更新。
- **白値 4 ステータス計算エンジン配線 ＆ 白値入替・`stat_transfer` 連動（`src/engine/{stats,breakdown}.ts`）**：
  - 純粋ヘルパ `resolveComplianceBonus` を新設し、服従度 4 ステータスをすべて純粋白値へ加算。離塵【破禁】白値入替（`swap_white_stats: atk_mdf`）では服従度 `MDF +45` 加算済みの白値 `814`（`769 + 45`）が ATK へ入れ替わり、曜『災祭』の `stat_transfer`（`814 × 80% = 651.2`）や計算式インスペクタの白値内訳へ正確に連動することを保証。
- **編成 UI 服従度ドロップダウン化 ＆ 日英 1:1 i18n 同期（`src/ui/{roster_editor.ts,RosterEditorPane.tsx,useChartEditor.ts,styles.css}`, `src/i18n/locales/{ja,en}.ts`）**：
  - 一律「服従ATK」数値入力および固定 `MAX(+38)` ボタンを廃止し、ステータスが変化する段階のみを累計ボーナス付きで提示するドロップダウン（`buildComplianceOptions` / `resolveSelectedComplianceOptionValue`）へ置換。新規追加／入替時の初期服従度を各キャラ MAX（通常 `100%`・ヘラ `200%`）へ自動設定し、Roster YAML 書き出しを `compliance_pct` 形式へ統一。
- **単体テスト追加・更新 ＆ バージョン更新（`tests/`, `package.json`, `package-lock.json`）**：
  - 全 15 コンビクトの累計 MAX 値・昇順／上限バリデーション、白値 4 ステ加算・省略時 MAX（ヘラ `200%`）・旧互換フォールバック・離塵【破禁】`MDF +45` 入替＆曜『災祭』連動、および編成エディタの選択肢生成・新規追加 MAX・Undo/Redo・YAML ラウンドトリップを Vitest でロック（全 26 ファイル / 179 件合格）。バージョンを `v0.22.0` へ更新。

---

## v0.21.1 — レクイエム必殺 1 実測 8F 移行・ファルル公式 Lv10 数値キャリブレーション

- **レクイエム ＆ ファルル マスタ定義のグローバル版実測・公式 Lv10 移行（`data/master/convicts/{requiem,falulu}.yaml`, `data/charts/waves_sample.yaml`）**：
  - レクイエム（`requiem.yaml`）の必殺 1『挽歌-永遠の安息』（`req_ult1`）を互換暫定値 `offset_f: 4`（`assumed`）からグローバル版実機計測値 **`offset_f: 8`（`measured`）** へ移行し、`frame_accuracy: measured_gl` および日英 `frame_notes` / `notes` を整合更新。あわせて `waves_sample.yaml` の `req_ult1` 3 コマンド（`wcmd_1` / `wcmd_2` / `wcmd_4`）の発動フレームを `-4F` 調整し、実機 8F 遅延下で全敵への着弾時刻（`22F` / `34F` / `82F`）と警告ゼロを両立。
  - ファルル（`falulu.yaml`）をグローバル版公式 Lv10 数値へ一括移行：第二必殺 `fal_ecb`（【狂熱フォーカス】）を `mult: 24.0`（Lv1 `1200%` → Lv10 `2400%`）、P1『笑顔依存』（`fal_p1_sanctuary`）を 0 枷解放のスキルダメージ専用・凍結スタック連動式 `min(target.mark_stacks.freeze_mark, 5) * (0.036 + (bearer.skill_levels.passive1 - 1) * 0.004)`（Lv10 `+7.2%/層`・最大 5 層 `+36%`）、P2『光輪の中心』（`fal_p2_freeze_vuln`）を凍結ダメージ限定・Lv1 `25%` → Lv10 **`+50%`**、さらに 2 枷（`fal_s2_atk`）および 5 枷（`fal_s5_atk`）の ATK **`+5%`** を追加し、日英注記の旧互換記述を撤去。
- **条件付き数式評価の順序是正（`src/engine/breakdown.ts`）**：
  - `evaluateDamageBreakdown` において `condition` チェックを `formulaError` 棄却より先行させるよう是正し、`target.mark_stacks.<tag>` を参照する条件付きパッシブがマーク未付与時に誤って数式エラー扱いにならず正規の条件未達（`condFailed`）および同 F ニアミス検出へ接続されることを保証。
- **単体テスト検算更新・再退行防止ロック ＆ 仕様書同期（`tests/`, `package.json`, `docs/specs/*.md`）**：
  - 全 12 テストファイルの期待値を新数値の厳密検算結果へ更新し、`tests/schema/convicts_catalog.test.ts` へレクイエム `8F`（`measured_gl`）およびファルル公式 Lv10 数値（`fal_ecb 2400%`・P1 1〜5 層上限 `+36%`・P2 凍結限定 `+50%`・S2/S5 ATK `+5%`・Lv1 スケール・マーク未付与時の非数式エラー）をロックする専用テストを追加。バージョンを `v0.21.1` へ更新。

---

## v0.21.0 — スターター 9 コンビクト投入（計 15 体体制）・初心者 6 名入門プリセット追加・旧 2 名譜面の公開整理・GitHub Pages 公開前最終整備

- **スターター 9 コンビクトのマスタ投入（`data/master/convicts/*.yaml`, `data/rules/rules.yaml`）**：
  - グローバル版実装済み一次情報に基づき、初期配布 6 体（`hella` ヘラ / `hecate` ヘカテー / `emp` EMP / `che` 澈 / `demolia` デモーリー / `kk` K.K.）＋ 任意選択 3 体（`ariel` アリエル / `ninety_nine` ナインティナイン / `countess_chelsea` チェルシー伯爵）を追加し、計 15 コンビクト体制を構築。
  - ヘカテー P2『怪しき影』の全体魔法貫通（`magic_pen_pct`: `10%→18%`）および 2 コア破壊必殺・専属【悪夢】召喚、EMP の深化物理貫通（`phys_pen_pct`: `15%`）＋ 1 コア高倍率必殺＋敵撃退 ATK スタック、澈（公式特化：フューリー）の広範囲 2 コア破壊＋【追跡】＆ P1 被ダメ UP 最大 5 層（`dmg_taken_up`）を現行計算バケットへ構造化接続し、`rules.yaml` へ `track_mark` / `dream_path_mark` 表示名を追加。
- **初心者 6 名入門プリセット追加 ＆ 旧 2 名プリセットの公開データ削除整理（`data/rosters/`, `data/charts/`, `tests/fixtures/`, `src/App.tsx`）**：
  - 初期配布 6 名・現実的序〜中盤育成（Lv70〜80・B/A 刻印中心）の `starter6_roster.yaml` および 4 コア破壊＆デバフ連携を 1 クリック再生で学べる警告ゼロの `starter6_sample.yaml` を追加。
  - 冗長な旧 2 名プリセット（`data/charts/yakuzo_sample.yaml` / `data/rosters/sample_roster.yaml`）を公開バンドルから削除し、`waves_sample.yaml` の参照先を `yakuzo_requiem6_roster` へ統一、`src/App.tsx` の初期起動チャートを `yakuzo_requiem6_sample` へ更新。既存単体テストの 2 名基準検証資産は `tests/fixtures/` へ本番非混入退避して 100% 保全。
- **GitHub Pages 一般公開前整備 ＆ 保安点検（`index.html`, `src/ui/HeaderBar.tsx`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`, `README.md`, `package.json`, `package-lock.json`）**：
  - `index.html` へメタ説明・安全な OGP 基本タグを追加し、`HeaderBar` ブランド領域（共通 `useTooltip`、ネイティブ `title` ゼロ）とショートカットヘルプモーダル内へ `.board-canvas-wrap` 0px 不変で日英 1:1 非公式ファンツール免責・グローバル版対象範囲ポリシーを配置。
  - `README.md`・`SPEC.md`・`docs/specs/{data_schema,engine_and_ui}.md`・`docs/HISTORY.md` を同期し、リポジトリ追跡対象全体の公開前保安監査（ローカル絶対パス・個人環境情報・管理用語・未削除一時ファイルゼロ）を実施。
- **単体テスト拡張（`tests/schema/{convicts_catalog,sample_data}.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 全 15 コンビクトの Zod・`safety_guard`・レアリティ別 Lv90/Lv1 成長率・2 軸リソース整合、ヘカテー全体魔法貫通による高 MDF 実ダメージ上昇、澈 2 コア破核＋被ダメ UP スタック反映、`starter6_sample` 警告ゼロ完走、公開バンドルからの旧 2 名プリセット除外＆公開 3 チャート完走、日英 1:1 辞書一致、および `APP_VERSION` (`0.21.0`) を Vitest でロック。

---

## v0.20.0 — 専属必殺の使用回数・CT 管理 ＋ 局長 EG・限界突破共有プール＆キャラ別リソース収支基盤（`src/engine/resources.ts`）

- **スキーマ ＆ 収録 6 コンビクトマスタ拡張（`src/schema/{common,convict,stage,roster_chart}.ts`, `data/master/convicts/*.yaml`）**：
  - `ActionSpecSchema` へ後方互換オプショナル項目 `max_uses`（`int >= 1`）・`cooldown_f`（`int >= 0`）・`cost_resource`（`'energy' | 'm_value' | 'inspiration' | 'chief_energy' | 'mark' | 'none'`）および `energy_cost >= 0` 検証を追加し、`ConvictSchema` へ `max_energy`・`initial_energy`・`overlimit_gain_per_sec`、純粋ヘルパ `resolveActionCostResource` を追加。`StageSchema` へ任意 `initial_chief_energy`、`ChartCommandSchema` へ `potestas_spend_eg`（`int 1..10`、未指定時は既定 `3`・YAML 省略）を追加。
  - 収録 6 コンビクト YAML へ実機仕様を反映（`requiem`: `req_ecb` `max_uses: 1`・必殺 1〜4 `energy_cost: 20`、`yao`: `yao_ecb` `max_uses: 1`・災祭 `18`／堕日 `2`、`celine`: `celine_ecb` `max_uses: 3, cooldown_f: 450`・伝承書 `energy_cost: 1, cost_resource: mark`、`lichen`: 炎の要訣 `energy_cost: 60, cost_resource: inspiration`、`jichuan`: 必殺 `36`・`overlimit_gain_per_sec: 6`、`falulu`: 必殺・第二必殺 `24`・第二必殺 `cost_resource: energy` 回数無制限）。
- **純粋リソース収支・限界突破共有プールエンジン ＆ リント統合（`src/engine/resources.ts` 新設, `src/engine/{timeline,lint,index}.ts`）**：
  - `timeline.ts` で `overlimit` 手動発動時の `potestas_spend_eg`（`1..10`）を【深層狂瞳】`add_stacks` へ連動し、編成権能 `overlimit` かつ味方の `chief_energy` 消費必殺発動時に消費点数分の【深層狂瞳】（全体 ATK `+4%/層`・`90F`・最大 10 層）を自動展開。
  - React/DOM 非依存の `src/engine/resources.ts`（`app-core` チャンク収容）を新設し、`analyzeBattleResources` / `getResourceSnapshotAt` により、専属回数超過・CT 違反検出、局長 EG ＆ 限界突破共有プール（`100` 点ごと局長 EG `+1`・上限 `5/10` 満タン時変換停止＆消費後再開・キャラ別累計 `perUnitOverlimitGained` 追跡・コア破壊報酬 `+1`）、およびキャラ別収支（通常 EG 自然回復・4 枷 `+18`・開幕刻印 `hope` `+5`／`corridor_echo` `+8`・`empower` 着弾 `+10`／空振り非加算・刻印 `energy_gain`・ファルル狂熱フォーカス `+2`・曜『災祭』満タン回復、離塵霊感値 専属 Lv0〜3 開幕 `0/30/45/60`、シーリン【書籍】開幕 `2`・`450F`/4 枷 `375F` 周期回復）を実装。
  - `lint.ts` へ全 4 種の新規リント（`ACTION_MAX_USES_EXCEEDED` [`warning`]、`ACTION_ON_COOLDOWN` [`warning`]、`CHIEF_ENERGY_INSUFFICIENT` [`info`]、`UNIT_RESOURCE_INSUFFICIENT` [`info`]）を統合し、既存 3 サンプル譜面および全 170 単体テストの互換性を 100% 維持。
- **コンパクトリソース HUD ＆ `[編集]` 消費 EG 指定 UI・日英 1:1 i18n（`src/ui/{ResourceHudStrip.tsx,InspectorPane.tsx,CommandEditorPane.tsx,chart_editor.ts,styles.css}`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - インスペクタ上部に折りたたみ式コンパクト帯 `ResourceHudStrip` を追加し、`.board-canvas-wrap` の 0px レイアウト不変を厳守したまま現在フレームの局長 EG・限界突破プログレスバー（キャラ別累計ツールチップ）・各味方残量／専属残回数／残 CT チップを表示（共通 `useTooltip` のみ使用、ネイティブ `title` ゼロ）。
  - `[編集]` タブの `overlimit` コマンド選択時へ消費局長 EG（`1..10`・クイックピル `3 / 5 / 8 / 10`・既定リセット・深層狂瞳付与プレビュー、Undo/Redo・YAML ラウンドトリップ対応）を追加。
- **単体テスト追加・同期（`tests/engine/resources.test.ts` 新設, `tests/schema/convicts_catalog.test.ts`, `tests/ui/playback_and_filters.test.ts`, `tests/i18n/i18n.test.ts`）**：
  - 専属回数／CT（レクイエム 2 回超過・シーリン `450F` 未満 CT 違反・`450F` 間隔 3 回無違反・4 回目超過）、限界突破共有プール（`100` 点変換・上限 `10` 停止／消費後再開・`perUnitOverlimitGained`・`potestas_spend_eg: 5` の ATK `+20%`・合成 `chief_energy` 必殺の自動【深層狂瞳】）、キャラ別収支（通常 EG・能力付与着弾／空振り・離塵専属 Lv0〜3・シーリン書籍 `450F`/`375F`）、6 コンビクトマスタ整合、日英 1:1 辞書一致、および `APP_VERSION` (`0.20.0`) を Vitest でロック。

---

## v0.19.3 — 最適刻印ファインダー効果単位コアブレイク除外（0 コア速攻向け）＆ 4 属性ダメージフィルタ追加

- **効果単位コアブレイク依存分類 ＆ 4 属性ダメージ親和性フィルタ（`src/engine/breakdown.ts`, `src/engine/crimebrand_finder.ts`）**：
  - `DamageEvalOptions` へ後方互換オプショナル項目 `ignoreCoreBreakEffects?: boolean`（既定 `false`）と純粋ヘルパ `isCoreBreakCondition` / `getCrimebrandCoreBreakTriggerModifierIds` を追加。刻印の `target.core_state == 'broken'` / `target.is_broken` 条件および `on_core_break` トリガー由来効果のみを効果単位で無効化し、複合刻印の非ブレイク効果（魔法貫通等）を正当評価可能にした。
  - `CrimebrandFinderOptions` へ後方互換オプショナル項目 `excludeCoreBreakEffects?: boolean`（既定 `false`）および `damageTypeFilter?: 'all' | 'physical' | 'magic' | 'true'`（既定 `'all'`）を追加し、純粋分類関数 `classifyCrimebrandCoreBreakDependency`（全 104 刻印：`core_break_only` 9 件・`hybrid` 1 件・`none` 94 件）・`classifyCrimebrandDamageAffinity`（全 104 刻印：`physical_only` 10 件・`magic_only` 14 件・`true_only` 4 件・`universal` 76 件）・`matchesCrimebrandDamageTypeFilter` をエクスポート。
  - 事前枝刈りの前段階で `core_break_only` および反対属性専用刻印を探索候補・`conditionalPotentials`・`utilityReferences` から完全除外しつつ、`'hybrid'`（`city_of_nonexistence` 存在しない都市）は候補へ残して非ブレイク効果のみで正当評価し、発動仮定 ON 時も `core_break` 仮定を完全抑止。
- **Web UI 統合 ＆ 日英 1:1 i18n（`src/ui/CrimebrandFinderPane.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - 探索条件カードへ `コアブレイク前提効果を除外（0コア速攻向け）` チェックボックスと `属性フィルタ：すべて / 物理 / 魔法 / 防御無視` セグメント切替、およびメタバー除外件数バッジを共通 `useTooltip`・日英 1:1 辞書で追加（ネイティブ `title` ゼロ、`.board-canvas-wrap` 0px レイアウト不変維持）。
- **単体テスト追加・同期（`tests/engine/crimebrand_finder.test.ts`, `tests/ui/playback_and_filters.test.ts`, `tests/i18n/i18n.test.ts`）**：
  - 全 104 刻印のコアブレイク依存・4 属性親和性分類、`excludeCoreBreakEffects: true` での `early_demise` / `embrace_of_the_dead` 完全除外＆`city_of_nonexistence` 複合保持・非ブレイク魔法貫通のみ評価＆`core_break` 仮定非発火、`damageTypeFilter: 'physical' | 'magic' | 'true'` の反対属性除外＆応答速度 `< 500ms`、日英 1:1 辞書一致、および `APP_VERSION` (`0.19.3`) を Vitest でロック。

---

## v0.19.2 — 最適刻印ファインダー精度・視認性刷新（2 軸リソース＆適性フィルタ・余り枠最小コア集約＆標準競技順位・発動仮定モード［UI 既定 ON］＆要操作バッジ）

- **コンビクト 2 軸リソース＆戦闘適性メタ追加（`src/schema/convict.ts`, `data/master/convicts/*.yaml`）**：
  - `ConvictSchema` へ後方互換オプショナル項目 `ult_resource`（`'energy' | 'm_value' | 'inspiration' | 'chief_energy' | 'mark' | 'none'`、既定 `'energy'`）、`secondary_resources`（`Array<'m_value' | 'overlimit' | 'inspiration' | 'mark'>`）、`ignores_attack_speed`、`no_normal_attack` および純粋ヘルパ `usesStandardEnergy` / `usesResource` を追加。
  - 収録 6 コンビクトへ設定（`lichen`: 霊感値・攻速非依存・通常攻撃なし、`celine`: マーク消費、`jichuan`: 通常 EG＋限界突破サブリソース、`requiem`: 通常 EG・攻速非依存・通常攻撃なし、`falulu` / `yao`: 通常 EG）。
- **不適性刻印除外・増分ゼロ余り枠の最小コア代表集約・標準競技順位・発動仮定モード（`src/schema/breakdown.ts`, `src/engine/breakdown.ts`, `src/engine/crimebrand_finder.ts`）**：
  - 2 軸リソース＆キャラ適性フィルタにより、通常 EG 非対応キャラ（離塵・シーリン・M 値単独消費型等）から通常エネルギー系刻印（`回廊響音`・`調律・ゼロ`・`希望` 等）を、攻速非依存キャラから攻速専用ユーティリティ刻印を、通常攻撃なしキャラから `on_normal_attack` 起点刻印（`魂の亀裂` 等）を参考枠・仮定発火対象から厳格除外。
  - 増分 `+0` の余り枠パディングを非空真部分集合の最小コア構成へ代表集約（`freeSlots` 付与・事前枝刈り脱落分も `simKey` キャッシュ経由の反復補完評価で完全集約）し、装備可能候補の `availableRank` へ標準競技順位（`1, 1, 3, ...`）を導入。
  - `DamageEvalOptions.assumedConditions` および `CrimebrandFinderOptions.assumeConditionalTriggers`（エンジン API 既定 `false` で既存互換維持）を新設。未充足・未発火の `move` / `front_tile` / `reposition` / `potestas` / `ult` / `core_break` / `enemy_defeat` を副作用ゼロ・高速経路のまま安全に仮定評価して `assumedRequirements` / `assumedDetails` を記録（実発火済み刻印・キャラ適性違反・編成固定条件・`unique_in_team` 重複は厳格ガード）。発動仮定 OFF 時は最大 6 件の `conditionalPotentials` を返却。
- **Web UI 統合 ＆ 日英 1:1 i18n（`src/ui/CrimebrandFinderPane.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - 探索条件カードへ `条件付き刻印の発動を仮定（移動・配置・権能等）` トグルを **UI 既定 ON** で追加。ランキングカードへ標準競技順位（同率ツールチップ付き）・破線 **`枠III 自由`** チップ・**`要操作: 移動` / `要操作: 能力付与` / `要操作: 前方配置`** 等のピルバッジ（該当刻印明細ツールチップ付き）を表示し、発動仮定 OFF 時は下部に「アクション追加で発動する有力刻印」セクションを表示（共通 `useTooltip` のみ使用、ネイティブ `title` ゼロ、`.board-canvas-wrap` 0px レイアウト不変維持）。
- **単体テスト追加・同期（`tests/engine/crimebrand_finder.test.ts`, `tests/schema/convicts_catalog.test.ts`, `tests/ui/playback_and_filters.test.ts`, `tests/i18n/i18n.test.ts`）**：
  - 2 軸リソース＆適性フィルタ（離塵・シーリン・不朽併用型 vs M 値単独消費型）、高防御離塵の最小コア代表集約（`[murky_cavern, oasis]` + `freeSlots: [3]`）、標準競技順位（`1, 1, 3`）、発動仮定 ON での `暗濁の洞窟 + オアシス + 道の果て` 1 位浮上＆`['move']` 付与＆実移動追加時非付与＆`< 500ms`、発動仮定 OFF 時の `conditionalPotentials`、および `APP_VERSION` (`0.19.2`) を Vitest でロック（全 25 ファイル・167 テスト合格）。

---

## v0.19.1 — 防御低下・貫通・固定ATKモディファイア計算エンジン開通・減防／貫通系刻印の構造化接続・離塵【破禁】白値入替＆曜『災祭』基礎ATK加算対応

- **攻防ステータス専用バケット開通 ＆ 物理／魔法／防御無視の種別隔離（`data/rules/rules.yaml`, `src/schema/{rules,common,master,breakdown}.ts`, `src/engine/{expr,stats,timeline,state,breakdown}.ts`）**：
  - `BucketRuleSchema` へ後方互換オプショナル項目 `applies_to_multiplier` および `value_unit`（`'pct' | 'flat'`）を追加し、`data/rules/rules.yaml` へ 12 種の攻防ステータス専用バケット（`def_down_pct`, `mdf_down_pct`, `phys_pen_pct`, `magic_pen_pct`, `def_pen_flat`, `mdf_pen_flat`, `atk_flat`, `atk_down_pct`, `def_pct`, `mdf_pct`, `def_flat`, `mdf_flat`）を `applies_to_multiplier: false` で定義。既存の `effectiveMultiplier` および全 3 サンプルチャートの倍率計算互換を 100% 維持したまま、`DamageStatContext` の攻防減算項のみへ接続。
  - 物理ダメージには `def_down_pct` / `phys_pen_pct` / `def_pen_flat` のみ、魔法ダメージには `mdf_down_pct`（凍結マーク `-2%×層` 最大 `-10%` と加算合算） / `magic_pen_pct` / `mdf_pen_flat` のみを厳格適用し、防御無視ダメージでは `finalDef = 0` を厳守。
  - `expr.ts` へホワイトリスト関数 `buff_stacks(unit, modifierId)` と有界 AST メモ化キャッシュを追加し、`breakdown.ts` へ循環参照なしの純粋計算 `resolveUnitCombatStats` と `bearer.base_*` / `bearer.effective_*` / `enemy_in_bearer_diamond`（周囲菱形 13 マス・マンハッタン距離 `<= 2`）を公開。
- **減防・貫通・固定 ATK・装備者ステ系 9 刻印の構造化接続（`data/master/crimebrands.yaml`, `src/engine/timeline.ts`）**：
  - `CrimebrandTriggerEventSchema` および `timeline.ts` へダメージ命中起点トリガー `on_damage_dealt` / `on_normal_attack` を追加。
  - 日本語 Wiki 一次仕様に基づき、`暗濁の洞窟`（`murky_cavern`：開幕 `DEF -150 / MDF +150` ＋必殺後 20s `MDF +150` CT 20s）、`オアシス`（`oasis`：唯一・周囲菱形 13 マス敵 MDF `-装備者実効MDF×12%`）、`魂の亀裂`（`soul_rift`：通常攻撃命中時敵 DEF `-4%` × 5s 最大 3 層 = `-12%`）、`虚顔の下`（`beneath_the_false_face`：常駐物理貫通 `+100` ＋必殺後 10s `+125`）、`至暗の光`（`darkest_light`：3s 毎 `+1` 層＆必殺後 `+5` 層 CT 3s・魔法貫通 `+14/層`・上限 `210`）、`存在しない都市`（`city_of_nonexistence`：権能連動全体魔法貫通 `+1.5%/層` 最大 8 層追加）、`灰寂に咲く`（`bloom_in_ashes`：固定 ATK `+100` 追加）、`無光の海`（`lightless_sea`：同一陣営全体 DEF/MDF `+10%` 追加）、`不落の街`（`impregnable_city`：DEF `+6% + 敵数×2%` 最大 `+16%`）を構造化接続。
- **離塵【破禁】白値入替 ＆ 曜『災祭』純粋白値基礎 ATK 加算連動（`src/engine/{stats,state,breakdown}.ts`, `data/master/convicts/{lichen,yao}.yaml`）**：
  - `ModifierSpecSchema` へ `swap_white_stats?: 'atk_mdf' | 'atk_def'` を追加し、`lichen.yaml` へ 180F【破禁】白値入替（基礎 ATK `467` ⇔ 基礎 MDF `769`、緑値バフは入替後白値へ適用）および深化【禁錮】MDF `+10%`・2/5 枷 MDF `+10%/+10%` を接続。
  - `yao.yaml` の『災祭』（`yao_ult_calamity`）へ `stat_transfer`（`stat_basis: base_atk`, `eval_mode: snapshot_on_cast`, Lv1〜10 `40%→60%`＋1枷 `+20%`＝最大 `80%`, `225F`）を接続し、眼目の鍵（充溢）緑値を一切混入させない純粋白値基礎 ATK 参照（破禁中離塵 `769 × 80% = +615.2`、対象未指定時は `0` へ安全フォールバック）を実現。
- **最適刻印ファインダー高速化＆減防評価対応・計算式＆ファインダー UI 可視化（`src/engine/crimebrand_finder.ts`, `src/ui/{FormulaInspector.tsx,CrimebrandFinderPane.tsx,styles.css}`, `src/i18n/locales/{ja,en}.ts`）**：
  - `scoreCrimebrandPotential` を `scoreMetric: 'estimated_damage'` 時の減防・貫通・固定 ATK・装備者 MDF シナジー刻印対応へ拡張し、`DEFAULT_MAX_LOADOUTS = 400` 枝刈りで `暗濁の洞窟`・`オアシス` 等が脱落しないよう保証。さらにトリガー刻印サブセット（`simKey`）単位のタイムライン／スナップショットキャッシュと `skipDependencies: true` を導入し、高防御 6 人編成（`yakuzo_requiem6_sample`・MDF `800`）での離塵探索において `暗濁の洞窟 + オアシス` が上位浮上・手動フル再シムと完全一致・`< 500ms` 応答を達成。
  - `FormulaInspector.tsx` の攻防ステータス内訳カードへ白値入替バッジ・固定 ATK／ATK ダウン／減防／貫通／固定貫通チップ・適用由来チップ明細（`useTooltip` 対応）およびステータス専用バケット表示を追加し、`CrimebrandFinderPane.tsx` の効果理由リストへ減防・貫通・装備者ステ連動の分かりやすい表示を統合（日英 1:1 辞書完備、ネイティブ `title` ゼロ、`.board-canvas-wrap` 0px レイアウト不変維持）。
- **単体テスト追加・同期（`tests/engine/{stats_and_damage,crimebrand_finder}.test.ts`, `tests/schema/crimebrands_catalog.test.ts`, `tests/ui/playback_and_filters.test.ts`, `tests/i18n/i18n.test.ts`）**：
  - ステータス専用バケットの倍率非干渉・物理／魔法／防御無視隔離・凍結合算、離塵【破禁】白値入替＆曜『災祭』白値参照（充溢非混入・未指定フォールバック）、`暗濁の洞窟`・`オアシス`・`魂の亀裂`・`虚顔の下`・`至暗の光` の実ダメージ上昇、高防御 6 人編成ファインダーでの `暗濁の洞窟 + オアシス` 上位浮上＆手動フル再シム一致＆`< 500ms` ベンチマーク、および `APP_VERSION` (`0.19.1`) を Vitest でロック（全 25 ファイル・164 テスト合格）。

---

## v0.19.0 — Lv1〜90 基礎ステータス成長補間・コンビクト充溢（眼目の鍵・緑値乗区）・攻防減算＆最低保証 5% 保底による推定実ダメージ計算 ＆ 刻印部位ステータス合算

- **スキーマ ＆ ステージ敵基礎防御参考値（`src/schema/{roster_chart,stage,breakdown}.ts`, `data/stages/{black_abyss_yakuzo,black_abyss_waves_sample}.yaml`）**：
  - `RosterEntrySchema` へ後方互換オプショナル項目 `overflow_level?: 0..3`（眼目の鍵・Lv90 到達時のみ有効な緑値 `0/+3%/+6%/+10%`）、`compliance_atk_bonus?: 0..200`（服従度による純粋白値 ATK 加算）、`reforge_atk_bonus?: 0..300`（再構築深化による純粋白値 ATK 加算）を追加（`serializeRosterToYaml` では 0 省略・非ゼロ時のみ出力）。
  - `EnemyInstanceSchema` へ任意 `notes?: LocalizedText` を追加し、`black_abyss_yakuzo.yaml` および `black_abyss_waves_sample.yaml` のボス・エリート・雑魚へ実戦参考防御値（`600 / 450 / 300`, `hp: null` 維持）を設定。
  - `DamageBreakdown` へ `estimatedDamage?: number | null` および `statContext?: DamageStatContext | null`（`baseAtk` 白値、`atkPctUp` 緑値合計、`finalAtk`、`enemyBaseDef`、`freezeMdfDownPct`、`finalDef`、`effectiveAttackTerm`、`isMinimumGuaranteed`、`slotStatsApplied` / `slotStatsBreakdown`）を追加。
- **純粋ステータス＆推定実ダメージ計算エンジン（`src/engine/stats.ts` 新設, `src/engine/{breakdown,damage_ledger,crimebrand_finder,index}.ts`）**：
  - React/DOM 非依存の `src/engine/stats.ts` を新設し、ランク 0→1→2→3 昇格ジャンプ込みの単調成長曲線 `interpolateBaseStat`（Lv1/Lv90 境界厳密一致）、白値と眼目の鍵（緑値）を厳密分離する `resolveConvictEffectiveBaseStats`、および装着刻印 `slot_stats` 集計・乗区マッピング `collectEquippedCrimebrandSlotStats` / `resolveSlotStatTargetBucket` を実装。
  - `evaluateDamageBreakdown` へ後方互換オプション `DamageEvalOptions`（`enemyDefOverride`, `enemyMdfOverride`, `includeCrimebrandSlotStats`）を統合。眼目の鍵（緑値）と刻印部位 `ATK%` を他バフ・枷・刻印セット効果と同一の `atk_pct` 乗区へ加算希釈しつつ、`atk_pct` 除外乗区積 `multiplierWithoutAtk` を用いることで二重計上ゼロ（防御 0・固定 ATK 0 条件で `estimatedDamage === baseAtk * totalEffectiveMultiplier`）を構造保証。さらに魔法ダメージ時の凍結マーク MDF `-2%×層`（最大 `-10%`）自動反映および最低保証 5% 保底を実装。
  - `buildDamageLedger` / `summarizeEnemyDamageAt` へ推定実ダメージのヒット別・敵別・味方別・全体合算を統合し、`findOptimalCrimebrands` へ `scoreMetric: 'multiplier' | 'estimated_damage'`・`includeCrimebrandSlotStats`・仮想敵 DEF/MDF 上書きを統合（高速経路と手動フル再シム 100% 一致）。
- **Web UI 統合 ＆ 日英 1:1 i18n（`src/ui/{roster_editor,RosterEditorPane,HeaderBar,FormulaInspector,CrimebrandFinderPane,InspectorPane,TacticalBoard,view_helpers,easy_replay_feed,types,styles.css}`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - `[編成]` パラメータへ眼目の鍵（充溢・緑値）ピルセレクタ（`Lv < 90` 無効＋`useTooltip` 案内）、服従度 `MAX(+38)` ＆再構築白値 ATK 入力、リアルタイム白値ステータスバー＋充溢緑値バッジを追加。
  - ヘッダへ `DamageDisplayMode`（`倍率 ⇔ 推定ダメ`、`localStorage` キー `ptn_simulator:damage_display` 永続化）トグルを追加し、タイムラインヒットチップ・盤面敵カード累積値＆ヒットポップアップ（`.board-canvas-wrap` 0px レイアウト不変維持）・かんたんリプレイ・ログ DMG バッジを連動切替。
  - `[計算式]` タブへ推定実ダメージ＆実効倍率の並記サマリカード・攻防ステータス内訳カード（白値／緑値／凍結 MDF 減算／`保底 5%` 警告バッジ）・仮想敵 DEF/MDF 試算バー（`ステージ既定 / 400 / 600 / 800 / 1000`＋任意入力＋`slot_stats` 合算トグル）を追加し、`最適刻印検索` へ評価指標切替・部位ステ合算・仮想敵防御バー・推定実ダメ＆倍率併記を統合。
- **単体テスト追加・同期（`tests/engine/stats_and_damage.test.ts` 新設, `tests/engine/crimebrand_finder.test.ts`, `tests/ui/roster_editor.test.ts`, `tests/schema/sample_data.test.ts`, `tests/ui/playback_and_filters.test.ts`, `tests/i18n/i18n.test.ts`）**：
  - 全 6 コンビクトの Lv1〜90 単調成長＆境界厳密一致、白値／充溢緑値分離、`atk_pct` 二重計上ゼロ証明、+100% バフ下での充溢 +10% 加算希釈（`+5.0%`）、無バフ高防御レバレッジ（約 `+20%`）、最低保証 5% 保底、凍結マーク MDF 減算（魔法限定）、`slot_stats` 合算＆既定倍率互換、全 104 刻印ファインダー `estimated_damage` 高速経路一致、`overflow_level` / 白値 ATK の YAML ラウンドトリップ＆Undo、日英辞書 1:1 一致、および `APP_VERSION` (`0.19.0`) を Vitest でロック（全 25 ファイル・159 テスト合格）。

---

## v0.18.1 — レクイエム必殺2・必殺3追加＆完全化・ファルル公式仕様＆15fps実測反映・局長権能全8種完備＆「能力付与」正式名称統一

- **スキーマ・ルール・計算エンジン基盤拡張（`src/schema/common.ts`, `data/rules/rules.yaml`, `src/engine/{timeline,state,breakdown,lint}.ts`）**：
  - `EffectAreaSchema` / `FieldAreaSchema` と `getAreaTiles` へ十字範囲 `cross` を追加し、`StackSpecSchema` へ 1 回の付与で複数層を積むオプショナル `add_stacks`（既定 `1`）を追加。`rules.yaml` および `src/i18n/` へ `tearfire_mark`（涙火 / Tearfire）と `stun_mark`（スタン / Stun）を追加。
  - `timeline.ts` の座標ロック判定（`POTESTAS_MISSED` / `POTESTAS_RETARGETED`）を `action.snapshot_mode === 'on_cast_tile'` に厳格限定し、`empower` の `+3F` 空振り／誤爆検知を 100% 維持したまま他の全体／敵対象／即時権能への誤爆を構造的に防止。`breakdown.ts` では局長権能の非ダメージ補助バフ（回復・リンク等の 0 値追跡バフ）をダメージ乗区へ混入させないガードを追加。
- **レクイエム完全化 ＆ ファルル公式仕様・大陸 15fps 実測フレーム整備（`data/master/convicts/requiem.yaml`, `data/master/convicts/falulu.yaml`）**：
  - レクイエムへ通常『終わりなき演奏』・**必殺2『挽歌-残り火の慈悲』**（`req_ult2`, 消費 `20`, `diamond_5`, Lv1 `300%` → Lv10 `600%`, 【氷結の残り火】力場レクイエム与ダメ `+20%`, 3s 周期エネ `+1`）・**必殺3『挽歌-落日の涙』**（`req_ult3`, 消費 `20`, `cross`, Lv1 `400%` → Lv10 `800%`, `1コアダメ`, 3枷【涙火】被ダメ `+30%` `225F`）を追加し、P1『変奏』・P2『交錯共鳴』（燃焼／凍結双方向）・専属『永世の約束 / 絶響のカデンツァ』（ATK+20/25/30%・必殺倍率×1.20/1.25/1.30）および手元実機確定フレーム（必殺1 `8F`、1枷力場追撃 `出現+2F`）を整理。
  - ファルルを公式名称（通常『愛の放送』・必殺『幸福降臨式』/【幸福の聖域】・P1『笑顔依存』/1枷『狂熱拡散』・P2『光輪の中心』・専属『輝きの方程式』/第二必殺『注目の的』）および大陸 15fps 実測メモ（前隙 `3F`・直接起爆 `5F`・連鎖 `+2F`・同F後付け凍結・出現同F不発）へ整備しつつ、既存の `fal_ult` / `fal_ecb` ID と `yakuzo_sample` 基準倍率互換（`14.88x` / `22.35x` / `33.525x` / `38.55375x`）を維持。
- **局長権能全 8 種完備・『能力付与』正式名称統一・UI 統合（`data/master/chief_potestas.yaml`, `src/ui/{TacticalBoard.tsx,chart_editor.ts,easy_replay_feed.ts,view_helpers.ts}`, `src/i18n/locales/{ja,en}.ts`）**：
  - リポジトリ全体（マスタ・ソース・テスト・ドキュメント）から旧表記を根絶し、`empower` の日本語表記を正式名称 **`能力付与`**（EN: `Empower`、消費 `1` / エネ `+10`）へ完全統一。
  - グローバル版実装済みの全 8 種（`empower` 能力付与 / `last_stand` 背水の陣 / `overlimit` 限界突破 / `dark_sound` 残響 / `heal` 回復 / `ignite` 起爆 / `link` リンク / `shield` 庇護）を投入し、盤面右下丸型ボタンの 8 種個別アイコン＆ターゲット種別整合（味方単体・味方 3×3・敵 1 マス／十字・即時全体）、局長タイムラインレーンのバフ／フィールド帯描画、`makeCompactActionName` の公式スキル名短縮、およびかんたんリプレイの敵対象／全体対象表示を統合。
- **単体テスト追加・同期（`tests/schema/convicts_catalog.test.ts`, `tests/engine/potestas_and_triggers.test.ts`, `tests/i18n/i18n.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - レクイエム全 4 必殺＋専属（【氷結の残り火】+20%・3枷【涙火】+30% 225F・1コアダメ）、ファルル公式名称＆`measured_cn` 15fps メモ、局長権能全 8 種の日英正式名称・ターゲット種別・`overlimit` 3→10 層スタック＆90F 失効・`dark_sound` 破核＆他権能非誤爆、旧表記ゼロ保証、および `APP_VERSION` (`0.18.1`) を Vitest でロック（全 24 ファイル・148 テスト合格）。

---

## v0.18.0 — 巨大ボス重なり配置＆封印崩しの厄像 4×5 対応・コンビクト基礎ステ＆フレーム精度メタ拡張・短期決戦レクイエム 4 コンビクト投入・最大 6 名編成メンバー追加／入替／削除 UI

- **巨大ボス重なり配置対応 ＆ 封印崩しの厄像 `4×5`（`x = 4..7, y = 0..4`）化（`src/schema/common.ts`, `src/schema/stage.ts`, `src/safety/safety_guard.ts`, `src/engine/{timeline,state,lint}.ts`, `data/stages/black_abyss_yakuzo.yaml`, `src/ui/TacticalBoard.tsx`）**：
  - `GridSizeSchema` を汎用正整数 `<w>x<h>` 形式へ拡張し、`EnemyInstanceSchema` へ後方互換オプショナル項目 `footprint?: { w, h }` および `allow_ally_overlap?: boolean`（既定 `false`）と純粋寸法解決ヘルパ `resolveEnemyFootprintDims` を追加。`safety_guard.ts` / `timeline.ts` / `state.ts` / `lint.ts` のフットプリント計算を統合。
  - `data/stages/black_abyss_yakuzo.yaml` の `boss_yakuzo` を実機仕様の `4×5`（`footprint: { w: 4, h: 5 }`, `pos: { x: 4, y: 0 }`, `allow_ally_overlap: true`）へ更新。既存の `yakuzo_sample.yaml` ダメージ数値・ブレイク遷移互換を 100% 維持。
  - `TacticalBoard.tsx` で `allow_ally_overlap: true` の巨大ボスを「下層：ダメージ判定床レイヤー（`pointer-events: none`・半透明クリムゾン床＋対角ハッチ＋各マス補助枠）」と「右上コンパクト情報カード（`x = 6..7` 側上部・クリック選択／`[計算式]` 連携対応、`x = 4..5` 非干渉）」へ 2 層分離し、味方コマを常に最前面に描画して `x = 4..7` 上での D&D・スワップ・スキルドロップと `.board-canvas-wrap` の 0px レイアウト不変を保証。
- **`ConvictSchema` 基礎ステータス＆フレーム精度メタ拡張 ＆ 4 コンビクト＋6 名編成サンプル投入（`src/schema/convict.ts`, `data/master/convicts/*.yaml`, `data/rosters/yakuzo_requiem6_roster.yaml`, `data/charts/yakuzo_requiem6_sample.yaml`）**：
  - `ConvictSchema` へ後方互換オプショナル項目 `base_stats`（`lv1` / `lv90` `{ hp, atk, def, mdf }`・`attack_speed`・`block`）、`frame_accuracy`（`'measured_gl' | 'measured_cn' | 'provisional'`）、`frame_notes`、短縮／構造化両対応 `code`（`formatConvictCode`）を追加。
  - 新規 4 コンビクト `jichuan`（霽川 / `MBCC-S-124`）、`lichen`（離塵 / `MBCC-S-396`）、`celine`（シーリン / `MBCC-S-726`）、`yao`（曜 / `MBCC-S-192`）の YAML を一次情報ベースの Lv1/Lv90 基礎ステ・全スキル Lv1〜10 / 専属 Lv1〜3 スケール・枷効果・フレーム精度メタ付きで整備し、既存 2 体（`requiem`, `falulu`）へも計算互換を完全維持したまま `base_stats`・`frame_accuracy` を補完（計 6 体）。
  - 短期決戦レクイエム 6 名フル編成（`yakuzo_requiem6_roster.yaml`）および厄像 `4×5` 重なり配置・4 コア破壊・空切替 2 連・曜 5 段バーストを実演する `yakuzo_requiem6_sample.yaml` を追加。
- **`[編成]` タブ最大 6 名メンバー追加／入替／削除 UI ＆ 1 Undo 連動（`src/ui/roster_editor.ts`, `src/ui/useChartEditor.ts`, `src/ui/RosterEditorPane.tsx`, `src/ui/InspectorPane.tsx`, `src/App.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - 純粋ヘルパ `MAX_ROSTER_UNITS = 6`、`filterConvicts`、`findAutoPlacementTile`、`addConvictToRoster`、`removeConvictFromRoster`、`replaceConvictInRoster`、および Roster＋Chart 不可分 1 ステップ履歴操作 `commitRosterAndChartEdit` / `undoRosterAndChartEdit` / `redoRosterAndChartEdit` / `resetRosterAndChartEdits` を実装。
  - 編成ヘッダへ出撃人数バッジ（`出撃 N / 6`）と `[+ コンビクトを追加]`、展開式コンビクトピッカー（日英名/ID/型番検索・レアリティ／特化フィルタ・`ownershipState.unownedConvictIds` 直結の `未所持を隠す`・所持トグル・`編成中`・`frame_accuracy` バッジ＋`frame_notes` ツールチップ）、各編成カードヘッダバーへ `[入替]`・`[外す]` ボタン（最低 1 名保護）を日英 1:1 i18n＋共通 `useTooltip` で統合。
- **単体テスト追加・同期（`tests/schema/convicts_catalog.test.ts`, `tests/schema/sample_data.test.ts`, `tests/engine/timeline_and_state.test.ts`, `tests/ui/roster_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`, `tests/i18n/i18n.test.ts`）**：
  - 全 6 コンビクトの `base_stats` 成長率・スキル／枷／専属整合・厄像 `4×5` 重なり移動＆スワップ・6 名編成フルシム、編成メンバー検索／追加（上限 6・空きマス自動配置）／入替（座標＆助戦引継）／削除（最低 1 名保護・孤立コマンド整理）／1 Undo 復帰、日英辞書 1:1 一致、および `APP_VERSION` (`0.18.0`) を Vitest でロック（全 24 ファイル・144 テスト合格）。

---

## v0.17.1 — 盤面 D&D 2人スワップ同マス重複バグ修正・状態／位置連動刻印バフのタイムライン可視化・解像度1バフバー非省略化

- **盤面 D&D 2人スワップの不可分解決 ＆ 同フレーム再移動・再スワップ堅牢化（`src/engine/state.ts`, `src/ui/chart_editor.ts`, `src/ui/TacticalBoard.tsx`）**：
  - 戦闘中（`absF > 0`）の 2 人スワップ（操作主体 `sub_f: baseSubF` → 押し出された交換相手 `sub_f: baseSubF + 1`）を実行した直後の同一フレーム（`sub_f: baseSubF`）において、`getStateAt` および `deriveAllyPositionsAt` が `sub_f + 1` の押し出し移動を未適用で打ち切っていたため、操作主体と交換相手が同一マスに重なり `lastMovedAllyId` も操作主体側になってしまう真因を特定・修正。`getStateAt`（`findAtomicSwapPartnerMove`）と `deriveAllyPositionsAt` で同一フレームのペア押し出し移動を不可分に解決し、同マス重複ゼロと `lastMovedAllyId === 押し出された交換相手` を保証。
  - `moveUnitOnBoard` の同フレーム既存移動上書き判定を `sub_f === targetSubF + 1` を含む範囲へ拡張し、同一フレームでの再移動・再スワップ時に孤立移動コマンドが残らないよう統合・重複除去を堅牢化。さらに盤面占有解決の純粋単一ソース `resolveBoardOccupantAtTile` を切り出して `TacticalBoard` の D&D プレビュー（双方向 `⇄` 矢印・交換相手名バッジ表示、0px レイアウト不変維持）と実スワップ判定を 100% 一致させた。
- **状態／位置連動型の常駐刻印バフ（`道の果て`・`暗潮の灯台` 等）のタイムライン可視化（`src/ui/view_helpers.ts`, `src/ui/TimelinePane.tsx`, `src/ui/types.ts`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - 計算イベント列へ余計な `buff_apply` を注入せずダメージ計算（`breakdown.ts`）の二重加算を構造的にゼロに保ったまま、`0F`・全 `unit_move`（同 F スワップ不可分解決）・`maxFrame` に沿って状態遷移を走査する純粋ヘルパ `deriveConditionalCrimebrandBuffSpans` を実装。`caster_is_last_moved`（`道の果て` 等）および `is_in_front_of_bearer`（`暗潮の灯台` 等）の対象味方トラック向け有効区間バフバーを `unique_in_team` 尊重で生成し、刻印名・装備者・対象味方・発動根拠・効果要約・期間を日英 1:1 i18n＋共通 `useTooltip` で表示。
  - 併せて対象敵向けデバフ（`心の早世`・`牧者` 等）を敵トラックへ、対象味方向けバフ（`奏鳴鐘塔`・`残照` 等）を適用先味方トラックへ正確に配置し、同一トラック上で時間重複するバフ／力場帯を `assignBuffBandSubRows` で縦サブ行へ自動分離（トラック高さ 60px×倍率を維持）。
- **解像度 `1: かんたんリプレイ` 下ペインタイムラインでのバフ／デバフバー非省略化（`src/ui/view_helpers.ts`, `src/ui/TimelinePane.tsx`）**：
  - 解像度別バンドフィルタ `filterTimelineBandsForResolution` を純粋関数化し、解像度 1 でも通常バフ・状態連動刻印バフ・敵デバフバー・力場・コア帯を省略せず常時表示（入力ロック帯・効果保証帯のみ解像度 3 専用を維持）。
- **単体テスト追加・同期（`tests/ui/chart_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `yakuzo_sample` の `54F` `ファルル → レクイエム` スワップ（`sub_f` 順序、`getStateAt(sim, 54)` 重複ゼロ、`lastMovedAllyId === 'requiem'`、1 Undo 復帰、同 F 再スワップ、途中移動後スワップ、`0F` 初期配置スワップ、`resolveBoardOccupantAtTile`、`deriveAllyPositionsAt`）、`道の果て`・`暗潮の灯台` バフ区間導出＆`unique_in_team` 重複防止＆`evaluateDamageBreakdown` 非二重加算（+12% / +15%）、解像度 1 バフ／デバフ非省略＆重複サブ行分離、および `APP_VERSION` (`0.17.1`) を Vitest でロック（全 23 ファイル・140 テスト合格）。

---

## v0.17.0 — 左右ペイン配置反転（左インスペクタ／右2D盤面・左右入替永続化）＆ 高密度インタラクティブ「かんたんリプレイ」アクションストリップ刷新

- **左右ペイン配置反転 ＆ 左右入替トグル永続化（`src/App.tsx`, `src/ui/HeaderBar.tsx`, `src/ui/TacticalBoard.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/view_helpers.ts`, `src/ui/styles.css`）**：
  - 実機リプレイの視線導線（左にアクション手順・右に盤面・画面右下に丸型局長権能ボタン）に合わせ、既定レイアウトを `PaneLayoutOrder = 'inspector-left'`（左インスペクタ 45% / 右 2D 盤面 55%）へ変更。`localStorage` キー `ptn_simulator:pane_layout` で永続化（破損・例外時は `'inspector-left'` へ安全フォールバック）し、ヘッダ右側ユーティリティの **`[⇄ 左右入替]`**（EN: `⇄ Swap Panes`）ボタンから CSS `order` 切替で状態維持のまま従来配置（`'board-left'`）へ 1 クリック切替可能とした。
  - 盤面ヘッダの固定高さルールを物理位置クラス `.pane-left` から意味ベースクラス `.pane-board` へ移行し、左右どちらの配置でも全状態遷移で `.board-canvas-wrap` の寸法変動 **0px** を厳密維持。
- **純粋「かんたんリプレイ」アクションフィード整形ヘルパの新設（`src/ui/easy_replay_feed.ts`, `src/ui/types.ts`, `vite.config.ts`）**：
  - React/DOM 非依存の純粋 TypeScript モジュール `src/ui/easy_replay_feed.ts` を新設し、`vite.config.ts` の `app-ui-logic` チャンクへ収容。
  - `buildEasyReplayFeed` によりチャートの全操作アクションを `(abs_f, sub_f)` 時系列順の `EasyReplayActionItem[]` へ整形し、同一フレームまたは連続 `sub_f` の 2 人位置交換（`moveUnitOnBoard` 等）を操作主体先頭の **1 行スワップ項目**（`from → to ⇄ 交換相手`）へスマート統合。指定マス・移動元・効果範囲マス一覧・着弾ディレイ・与ダメ実効倍率合算・破核数・局長権能 `+3F` 着弾結果（`hit` / `missed` / `retargeted`）・キャンセルバッジ・メモを集約。
  - `filterEasyReplayFeed`（移動・入替表示切替）、`countEasyReplayMoveItems`、および `findActiveEasyReplayIndex`（現在フレーム優先・直近通過済みインデックス算出）を実装。
- **高密度「かんたんリプレイ」ストリップ UI ＆ 2D 盤面ライブハイライト連動（`src/ui/InspectorPane.tsx`, `src/ui/TacticalBoard.tsx`, `src/App.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - `[ログ]` タブ解像度 `1: かんたんリプレイ`（EN: `1: Easy Replay`）を従来の縦長カードから 1〜2 行高密度アクションストリップへ全面刷新。上部 1 行固定ミニツールバー（件数サマリ・`移動 (N)` トグル・`再生追従` 自動スクロールトグル）、特化／局長カラー 3px 左アクセントバー、モノスペース残り時間＋フレーム表示、指定マス＆対象チップ、権能 `MISS`/`誤爆`・倍率・破核・ディレイバッジ、メモ有無に応じた 1 行／2 行最適化、および極薄インラインフェーズ区切りを整備（全新規文言は日英 1:1 i18n＋共通 `useTooltip`）。
  - ストリップ行ホバーで 2D 盤面 SVG オーバーレイ層（`highlightedActionPreview`・0px レイアウト不変）に指定マス発光パルス枠＋viewBox 収容ラベル・効果範囲・移動／双方向スワップ矢印（`⇄`）・発動キャラリングを即座に描画。クリックで発動フレームへシーク＆ピン留めハイライト（編集モード時は `selectedCommandId` も同期）、手動シーク・再生再開・盤面クリック・再クリック・`Escape` で自然解除。
- **単体テスト追加・同期（`tests/ui/easy_replay_feed.test.ts`, `tests/build/vite_config.test.ts`, `tests/i18n/i18n.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `buildEasyReplayFeed`（`yakuzo_sample`、単独移動、2 人スワップ 1 行統合、`empower` 正常／空振り／誤爆、日英ロケール）、`filterEasyReplayFeed`、`findActiveEasyReplayIndex`、`PaneLayoutOrder` 永続化＆破損フォールバック、`easy_replay_feed.ts` チャンク振り分け、日英辞書 1:1 一致、および `APP_VERSION` (`0.17.0`) を Vitest でロック。

---

## v0.16.3 — 1セット限定刻印のグレーアウト表示＆入替試着（ファインダー／ピッカー両対応）・アシスト（助戦）在庫プール（`owner_id`）対応

- **スキーマ拡張 ＆ 在庫プールモデル（`src/schema/roster_chart.ts`, `src/engine/lint.ts`, `src/ui/roster_editor.ts`）**：
  - `RosterEntrySchema` へ後方互換オプショナル項目 `owner_id?: string`（未指定または `'self'`＝自前局長、`'assist:<unitId>'` 等の `'self'` 以外＝他局長の助戦在庫プール）および単一純粋ヘルパ `resolveRosterUnitOwnerId` / `isAssistRosterUnit` を追加し、将来の複数局長からの複数助戦ルールにもスキーマ改修なしで対応できる基盤を確立。`serializeRosterToYaml` では自前時に `owner_id` 出力を省略し既存 YAML 互換を維持、助戦時のみ出力。
  - `CRIMEBRAND_COPY_LIMIT_EXCEEDED` の集計キーを「`(owner_id, crimebrand_id)` の在庫プール単位」へ更新。自前と助戦の 1 セット限定刻印重複は別プールのため正規仕様として許可しつつ、同一 `owner_id` 内の重複時のみ警告発報。効果の `unique_in_team: true` は実機仕様どおり全プール横断で編成全体 1 回のみ適用を維持。
  - `roster_editor.ts` へ `setRosterUnitAssist`・`getOtherAlliesEquippingCrimebrand` の同プール既定フィルタ（`sameOwnerOnly` 既定 `true`）・`transferCrimebrand` の同プール整合・およびファインダー `[入替試着]` 用の `replaceUnitCrimebrandsWithTransfer`（占有中の同プール他味方から上限超過分を解除しつつ 1 Undo ステップで一括装着）を追加。
- **最適刻印ファインダーのグレーアウト行表示＆`topN` 非圧迫ランキング（`src/engine/crimebrand_finder.ts`）**：
  - `CrimebrandFinderCandidate` に `copyLimitConflicts` / `isCopyLimitBlocked` / `availableRank`、`CrimebrandUtilityReference` に `copyLimitHolders`、`CrimebrandFinderMeta` に `copyLimitBlockedCandidateCount` を後方互換追加。
  - `enforceCopyLimit !== false` 時、対象キャラと同一 `owner_id` プール他味方装備中の 1 セット限定刻印を探索集合から消去せず評価対象へ残し、装備可能候補（`!isCopyLimitBlocked`）を確実に最大 `topN` 件確保した上で、その最下位スコア以上に入る上限競合候補を最大 6 件までスコア順の該当位置へグレーアウト行（`availableRank: null`）として可視化。補助参考刻印も同様に `copyLimitHolders` 付きで保持し、助戦キャラ時は自前装備中の限定刻印をブロックせず通常順位で選出。
- **UI 統合：編成 `[助戦]` トグル・ピッカー＆ファインダーのグレーアウト＋フルコントラスト入替（`src/ui/useChartEditor.ts`, `src/ui/RosterEditorPane.tsx`, `src/ui/CrimebrandFinderPane.tsx`, `src/ui/InspectorPane.tsx`, `src/App.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - コンビクト編成カードヘッダへ `[助戦]`（EN: `Assist`）トグルと `助戦` バッジ（別局長プール仕様カスタムツールチップ付き）を追加し、Draft Roster の Undo/Redo・YAML 書き出し・ピッカー／ファインダー連動へ結線。
  - 刻印ピッカーの同プール他味方装備中カードは情報部のみ明確にグレーアウト（破線枠＋低彩度・ミュート透明度）しつつ右端 `[入替装着]` ボタンのみフルコントラスト表示。助戦キャラのピッカーでは自前装備中の限定刻印もグレーアウトせず通常 `[装着]` 可能。
  - 最適刻印ファインダーの同プール上限競合行（ランキング・補助参考刻印双方）を左端 `使用中`（EN: `In use`）グレーバッジ＋行本体グレーアウト＋`1限定`・`<味方名>装備中` バッジ＋フルコントラスト **`[入替試着]`**（EN: `Swap try-on`）ボタンとして表示し、助戦キャラ選択時は条件カードへ別局長プール案内バッジを表示しつつ自前未所持除外チェックを自動バイパス。すべての新規文言を日英 1:1 i18n と共通 `useTooltip` で整備。
- **単体テスト追加・同期（`tests/engine/lint.test.ts`, `tests/engine/crimebrand_finder.test.ts`, `tests/ui/roster_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 在庫プール別 `CRIMEBRAND_COPY_LIMIT_EXCEEDED` と全プール横断 `unique_in_team` 維持、ファインダーのグレーアウト行保持＆`topN` 非圧迫＆助戦キャラでの通常 1 位選出、`setRosterUnitAssist`・`owner_id` YAML ラウンドトリップ・`getOtherAlliesEquippingCrimebrand` 同プール動作・`replaceUnitCrimebrandsWithTransfer` の 1 Undo 双方復元、日英辞書 1:1 一致、および `APP_VERSION` (`0.16.3`) を Vitest でロック。

---

## v0.16.2 — 1セット限定刻印の所持上限制約（`max_copies`）・上限超過リント・ファインダー自動除外・ピッカー入替装着対応

- **刻印スキーマ拡張 ＆ 全 104 刻印への一次情報ベース `max_copies` 整備（`src/schema/master.ts`, `data/master/crimebrands.yaml`）**：
  - `CrimebrandSchema` へ後方互換オプショナル項目 `max_copies?: number`（`z.number().int().positive().optional()`：編成全体で同時装着できる最大セット数、未指定時は制限なし）を追加。
  - 一次情報の入手場所列に基づき全 104 刻印を分類し、1 セット限定の **68 刻印**（監察交換 16 件・灰の交換／古銭交換 32 件・イベント「霧境残音」20 件、S 級 58 件・A 級 10 件）へ `max_copies: 1` を設定。周回ドロップ／BOX 等で複数所持可能な常設 **36 刻印**（記憶／印象／残響の特異点 27 件・記憶の嵐 4 件・勲章交換＋S/A 級 BOX 5 件）は `max_copies` 未指定として既存 4 種サンプル互換 100% を維持。
- **上限超過リント ＆ 最適刻印ファインダー自動除外（`src/engine/lint.ts`, `src/engine/crimebrand_finder.ts`）**：
  - 新規リントコード **`CRIMEBRAND_COPY_LIMIT_EXCEEDED`**（`warning`・全 12 種）を追加。編成全体で `max_copies` を超過して同時装着されている場合に、対象刻印名・装着中味方一覧・上限数を日英ローカライズ警告（`safety_guard` での致命的読込拒否にはせず試算上の柔軟性を維持）。
  - `CrimebrandFinderOptions` へ `enforceCopyLimit?: boolean`（既定 `true`）、`CrimebrandFinderMeta` へ `excludedCopyLimitCount?: number` を追加。他味方がすでに `max_copies` 以上装着している限定刻印のみランキングおよび `utilityReferences` から自動除外する一方、複数持てる常設刻印や対象キャラ本人のみ装着中の限定刻印は候補に維持。本人と他味方が重複装着中の場合でも `baseline` スコア比較は壊さず維持しつつ代替最適解を提案し、`excludeOtherAlliesEquipped` と両立。
- **純粋入替装着ヘルパ ＆ 編成ピッカー／ファインダー UI 統合（`src/ui/roster_editor.ts`, `src/ui/useChartEditor.ts`, `src/ui/RosterEditorPane.tsx`, `src/ui/CrimebrandFinderPane.tsx`, `src/ui/InspectorPane.tsx`, `src/App.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - `getOtherAlliesEquippingCrimebrand` と `transferCrimebrand`（他味方の上限超過分を解除しつつスロット競合入替込みで対象キャラへ 1 回のイミュータブル更新＝1 Undo ステップで装着）を追加。
  - `[編成]` 刻印ピッカーへ `1限定`（EN: `1-set`）バッジ、上限到達他味方装着時の `<味方名>装備中` バッジ＆ **`[入替装着]`** ボタン、および上限超過中の装着スロット／チップ警告表示を追加。`最適刻印検索` へ既定 ON の **`1セット限定の上限を考慮`** チェックボックス・メタバー `上限除外 N件` バッジ・`1限定` ツールチップを日英 1:1 i18n と共通 `useTooltip` で追加。
- **単体テスト追加・同期（`tests/schema/crimebrands_catalog.test.ts`, `tests/engine/lint.test.ts`, `tests/engine/crimebrand_finder.test.ts`, `tests/ui/roster_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 全 104 刻印の `max_copies: 1`（68 件）／未指定（36 件）検証、`CRIMEBRAND_COPY_LIMIT_EXCEEDED` の日英発報＆非発報条件、`enforceCopyLimit` の既定自動除外・常設重複許可・本人装着維持・重複ベースライン保全・解除オプション、`getOtherAlliesEquippingCrimebrand` / `transferCrimebrand` の 1 Undo 双方復元、日英辞書 1:1 一致、および `APP_VERSION` (`0.16.2`) を Vitest でロック。

---

## v0.16.1 — 未所持刻印・未所持コンビクトの共通所持管理ストアおよび編成ピッカー／最適刻印ファインダー未所持フィルタリング連動

- **純粋所持管理ストアの新設 ＆ チャンク収容（`src/ui/ownership_store.ts`, `vite.config.ts`）**：
  - React/DOM 非依存の純粋 TypeScript モジュール `src/ui/ownership_store.ts` を新設し、ブラックリスト方式（既定＝全所持、`OwnershipState = { unownedCrimebrandIds, unownedConvictIds }`）で重複除去・昇順ソート正規化・個別／一括トグル（`toggleCrimebrandOwned` / `toggleConvictOwned` / `setManyCrimebrandsOwned`）・種別リセット（`resetUnownedCrimebrands` / `resetUnownedConvicts`）・例外安全な `localStorage` 永続化（`loadOwnershipState` / `saveOwnershipState`）を実装。
  - `vite.config.ts` の `resolveManualChunk` へ `ownership_store.ts` を追加し、循環チャンクを発生させずに `app-ui-logic` へ安全収容。
- **`[編成]` 刻印ピッカー ＆ コンビクトカードへの所持管理統合（`src/ui/roster_editor.ts`, `src/ui/RosterEditorPane.tsx`, `src/ui/InspectorPane.tsx`, `src/App.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - `filterCrimebrands` へ後方互換の `hideUnowned?: boolean` と `unownedIds?: ReadonlySet<string>` を追加。
  - 刻印ピッカーへ `未所持を隠す` トグル（未所持件数バッジ併記）・1 件以上時のみの `[全所持に戻す]` リセット・各刻印行右端の所持／未所持トグルおよび未所持視覚区別を追加。テスト試算のため未所持刻印の手動装着はブロックせず許可しつつ、装着中スロット／チップへ未所持警告ドットと `useTooltip` 警告を付与。
  - コンビクト編成カードヘッダをボタン入れ子にならない `roster-unit-head-bar` 構造へ整理し、右端へコンビクト所持／未所持トグルと未所持バッジを配置して将来のコンビクト大量追加時の共通基盤を確立。
- **最適刻印ファインダーの未所持除外連動（`src/engine/crimebrand_finder.ts`, `src/ui/CrimebrandFinderPane.tsx`）**：
  - `CrimebrandFinderOptions` へ `excludeCrimebrandIds?: ReadonlySet<string>` を追加し、`excludeOtherAlliesEquipped` と和集合マージ。対象キャラの現行装備（`baseline`）が未所持刻印を含んでいても `baseline` の実計算基準は壊さず維持しつつ、ランキング候補および `utilityReferences` からは未所持刻印を厳格除外して代替の手持ち最適セットを提案（`meta.excludedUnownedCount` 記録）。
  - `CrimebrandFinderPane` へ既定 ON の `未所持刻印を除外` チェックボックス（未所持件数括弧表示）・メタバーの除外件数バッジ・未所持ベースライン装着時の案内ノートを日英 i18n と共通 `useTooltip` で追加。
- **単体テスト追加・同期（`tests/ui/ownership_store.test.ts`, `tests/ui/roster_editor.test.ts`, `tests/engine/crimebrand_finder.test.ts`, `tests/build/vite_config.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 所持管理ストアの正規化・トグル・一括操作・破損／例外ストレージフォールバック、`filterCrimebrands` の未所持複合絞り込み、ファインダーの未所持除外・未所持ベースライン比較維持・他味方装着除外との和集合マージ、`ownership_store.ts` チャンク分類、日英辞書 1:1 一致、および `APP_VERSION` (`0.16.1`) を Vitest でロック。

---

## v0.16.0 — グローバル版実装済み全 104 罪の刻印マスタ完全投入・レアリティフィルタ（`ALL / S / A / B`）・最適刻印ファインダー大規模探索高速化

- **刻印スキーマ拡張 ＆ グローバル版実装済み全 104 刻印マスタ整備（`src/schema/master.ts`, `data/master/crimebrands.yaml`）**：
  - `CrimebrandSchema` に部位 I / II / III の最大強化基礎ステータスを保持するオプショナル構造 `slot_stats`（`CrimebrandSlotStatSchema` / `CrimebrandSlotStatsSchema`）を追加し、既存 `rarity: 'S' | 'A' | 'B'` と合わせて完全後方互換を維持。
  - 一次情報に基づきグローバル版実装済みの全 **104 刻印**（S 級 80 件・A 級 20 件・B 級 4 件、約 72.2 KiB ≪ 安全弁上限 512 KiB）を収録し、未実装刻印および編集途中プレースホルダを厳格除外。既存 4 種サンプル刻印（`advent` / `mob_syndicate` / `belltower` / `embrace_of_the_dead`）の ID・数値・挙動は既存テストと 100% 互換を維持。
  - 全刻印の正確な I / II / III スロット配置（1-3・2-3・単枠含む）と部位最大強化ステを反映し、現行エンジンで正確に計算可能な 39 種の常駐・開幕時限・空間／戦闘状態条件・イベント起動型トリガー（`牧者`, `深度汚染`, `残照`, `正義`, `心の早世`, `存在しない都市`, `菌狩の温床`, `死への道`, `岐路の終わり`, `調律・ゼロ`, `彼界幻花`, `奇点`, `黄金の城`, `火に赴く者`, `ナイトメアの啓示`, `裂界深淵`, `暗潮の灯台`, `道の果て`, `梅仙`, `独舞`, `幻月`, `修羅` 等）を構造化接続。未実装メカニクスは嘘計算を入れず要約と `role_tags`・`slot_stats` で整理。
- **レアリティフィルタ（`ALL / S / A / B`）＆ レアリティ色バッジ・部位ステツールチップ実装（`src/ui/roster_editor.ts`, `src/ui/RosterEditorPane.tsx`, `src/ui/CrimebrandFinderPane.tsx`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - `filterCrimebrands` へ `rarityFilter?: 'all' | 'S' | 'A' | 'B'` およびレアリティ降順（`S → A → B`）→ スロット数降順 → 先頭スロット昇順 → ID 辞書順の安定整列、ならびに日英部位ステ整形ヘルパ `formatCrimebrandSlotStats` を追加。
  - `[編成]` 刻印ピッカーへ `ALL / S / A / B` 切替チップとレアリティ色バッジ（`S` 金 / `A` 紫 / `B` 青）・部位ステ表示を追加し、`最適刻印検索` へも `ALL / S / A / B` 複数トグルフィルタおよびランキング／補助刻印チップのレアリティ色バッジ・部位ステ＋効果要約カスタムツールチップ（`useTooltip`）を実装。
- **大規模刻印カタログ向け最適刻印ファインダー高速化（`src/engine/crimebrand_finder.ts`）**：
  - `GenerateLoadoutsOptions` / `CrimebrandFinderOptions` へ `allowedRarities?: readonly Rarity[]` を追加。
  - 中立タイムライン（`neutralSim`）から一次イベント有無（局長権能・必殺・コア破壊・移動・敵撃破）を事前判定する `collectChartEventPresence` を導入し、現行チャートで発火不能な構造化トリガーおよびダメージ影響モディファイアを持たない刻印のフル再シミュレーションを安全スキップ（計算精度 100% 不変）。常駐刻印も中立スナップショット高速経路へ統一し、枝刈りヒューリスティックでも未発火トリガーを 0 評価することで、全 104 刻印（1,805 通り合法パズル）でも `single_hit` 約 42ms・`chart_total` 約 60ms で応答し主要上位刻印を脱落なく選出。
  - 本番ビルドは `dist/assets/app-data-*.js` 約 100.05 kB を含め 500 kB チャンク警告ゼロ・Circular chunk 警告ゼロを維持。
- **単体テスト追加・同期（`tests/schema/crimebrands_catalog.test.ts`, `tests/engine/crimebrand_finder.test.ts`, `tests/ui/roster_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 全 104 刻印カタログのスキーマ・安全弁・重複なし・未実装除外・既存 4 種互換・代表 1-3/2-3/単枠スロット構成をロックする `crimebrands_catalog.test.ts` を新設し、全 104 刻印でのファインダー実戦動作・レアリティフィルタ・未発火トリガー高速スキップ数値完全一致・応答速度ベンチマーク、ピッカーのレアリティ複合フィルタ＆ソート＆部位ステ整形、日英辞書 1:1 一致、および `APP_VERSION` (`0.16.0`) を Vitest でロック（全 21 ファイル・123 テスト合格）。

---

## v0.15.0 — 局長権能「付与」`+3F` 遅延着弾＆座標ロック・スワップ移動順序＆状態／空間コンテキスト拡張・イベント起動型刻印トリガー＆ファインダー完全連動

- **局長権能「付与（Empower）」の `+3F` 遅延着弾＆座標ロックモデル（`data/master/chief_potestas.yaml`, `src/schema/master.ts`, `src/engine/timeline.ts`, `src/engine/state.ts`, `src/engine/lint.ts`, `src/ui/view_helpers.ts`, `src/ui/TimelinePane.tsx`）**：
  - `ChiefPotestasSchema` へ汎用オプショナル項目 `delay_f?: number` を追加し、`empower` に実機実測値 `delay_f: 3`, `snapshot_mode: on_cast_tile`, `timing: { mode: fixed, offset_f: 3 }` を設定するとともに、日英説明文の「即時回復／immediately restores」誤表記を実機準拠の記述へ訂正。
  - 対象味方／対象マス指定型の局長権能について、発動フレーム `t` で盤面座標 `lockedPos` をロックし、着弾フレーム `t + 3F` 時点で `lockedPos` にいる味方を判定（正常着弾 `hit`・空振り `missed`・別味方誤爆 `retargeted`）。空振り時は `POTESTAS_MISSED`（`warning`）、別味方誤爆時は `POTESTAS_RETARGETED`（`warning`）を発報（全 11 種リント、日英対応）。
  - 局長トラックへ `+3F` 遅延着弾ピン（`hit_energy`）と発動→着弾 SVG 因果アーク、およびログ行への着弾結果（対象名／空振り `MISS`／誤爆 `MISFIRE`）を接続。権能トリガー（`on_potestas`）自体は着弾成否に依らず権能発動フレーム `t` を起点に発火。
- **スワップ移動順序固定 ＆ 状態・空間コンテキスト拡張（`src/ui/chart_editor.ts`, `src/engine/state.ts`, `src/engine/expr.ts`, `src/engine/breakdown.ts`）**：
  - `moveUnitOnBoard` の戦闘中 2 人スワップ生成順を「操作主体 `sub_f: baseSubF` → 押し出された交換相手 `sub_f: baseSubF + 1`」に固定し、押し出された側が直近移動味方（`lastMovedAllyId`）になる実機挙動を再現。
  - `BattleSnapshot` に `lastMovedAllyId`, `lastMovedAllyProvenance`, `potestasCastCount`, `ultCastCountByUnit`, `defeatedEnemyCount`, `teamProfessionCount`, `expiredBuffs` を追加。
  - `expr.ts` へホワイトリスト純粋空間関数（`manhattan_dist`, `chebyshev_dist`, `is_within_3x3`, `is_within_manhattan`, `is_in_front_of`）を追加し、`breakdown.ts` の式評価環境へ `bearer`・`caster`・`target.pos` / `footprint`・`battle` および事前計算プロパティ（`is_in_front_of_bearer`, `caster_in_bearer_3x3`, `enemy_in_bearer_3x3`, `caster_is_last_moved`, `bearer_unique_profession`, `caster_unique_profession`）を公開。
- **イベント起動型刻印トリガー ＆ 因果トレース・安全弁・ファインダー完全連動（`src/schema/master.ts`, `src/safety/safety_guard.ts`, `src/engine/timeline.ts`, `src/engine/state.ts`, `src/engine/breakdown.ts`, `src/engine/causal_graph.ts`, `src/engine/crimebrand_finder.ts`, `src/ui/roster_editor.ts`, `src/ui/BreakdownCausalTimeline.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - `CrimebrandSchema.triggers` を既存文字列配列と完全後方互換のまま構造化トリガー `CrimebrandTriggerSpec`（`on_potestas` / `on_ult` / `on_core_break` / `on_move` / `on_enemy_defeat`、`actor_filter`, `delay_f`, `cooldown_f`, `duration_f`, `max_stacks`, `target_scope`, `modifiers`, `energy_gain`）とのユニオン配列へ拡張し、`safety_guard.ts` へトリガー内モディファイアの乗区検証を追加。
  - タイムライン前方走査で全 5 種のイベント起動型刻印トリガーを CT・遅延・スタック・`unique_in_team`・`other_allies_3x3` を含めて展開（生成イベントから再帰発火させず無限連鎖を遮断）。`causal_graph.ts` へ着弾直前に切れた時限効果の `expired_before_hit` ニアミス検出を追加。
  - `crimebrand_finder.ts` でイベント起動型トリガーおよび動的状態／空間参照式を持つ刻印をフル再シミュレーション経路へ自動振り分け、ヒューリスティック・ロールタグ・ハイライト／未発動理由・補助刻印抽出（`energy_gain` のみの刻印含む）を完全連動。
- **単体テスト追加・同期（`tests/engine/potestas_and_triggers.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `empower` `+3F` 座標ロック（正常着弾・空振り・誤爆・日英リント＆タイムラインピン）、2 人スワップ順序＆`lastMovedAllyId`、空間／特化条件、全 5 種イベント起動型トリガー（遅延・CT・期限切れニアミス・スタック上限・`unique_in_team`・`other_allies_3x3`・安全弁棄却）、ファインダー連動、および `APP_VERSION` (`0.15.0`) を Vitest でロック（全 20 ファイル・118 テスト合格）。

---

## v0.14.0 — 最適刻印ファインダー（3枠 I/II/III 合法パズル組み合わせ探索・単発／チャート全体・サポーター貢献＆チーム唯一制約・1クリック試着・`[計算式]` 直結導線）

- **サポーター向け刻印スキーマ拡張 ＆ エンジン受け皿補強（`src/schema/common.ts`, `src/schema/master.ts`, `src/engine/timeline.ts`, `src/engine/state.ts`, `src/engine/breakdown.ts`）**：
  - `CrimebrandSchema` へ後方互換のオプショナル項目 `scope?: 'self' | 'team' | 'other_allies'`（既定 `'self'`）、`unique_in_team?: boolean`（既定 `false`）、および `role_tags?: string[]` を追加し、`ModifierScopeSchema` にも `'other_allies'` を追加。
  - `evaluateDamageBreakdown`・`buildTimeline`・`getStateAt` において他味方が装備する `team` / `other_allies` 刻印効果（常駐・開幕および `on_enter` 時限刻印の両方）を評価へ反映し、`unique_in_team: true` 刻印の重複装着による二重加算を編成単位で遮断。既存サンプルデータおよび既存 103 テストの計算結果 100% 不変を維持。
- **最適刻印ファインダー純粋探索エンジン新設（`src/engine/crimebrand_finder.ts`, `src/engine/index.ts`）**：
  - 3 枠 I / II / III の重複・同一刻印重複を排した全合法組み合わせ生成器 `generateValidCrimebrandLoadouts` を実装。将来の大量刻印登録時に組み合わせ爆発を防ぐ 7 スロット型別ヒューリスティック事前枝刈り（`maxLoadouts`・`wasPruned`・`totalLegalEstimate`・`evaluatedCount`）と現行装備（`baseline`）の必ず含有保証を確立。
  - `findOptimalCrimebrands` により、`single_hit`（選択ヒット単発）および `chart_total`（現行チャート全体）、ならびに `self`（装備本人）・`team_total`（チーム全体）・`target_ally`（指定主砲）の多軸ランキング評価を実装。常駐／開幕刻印候補は中立スナップショットを再利用して高速評価し、`on_enter`／`requires.crimebrand` 候補は完全再構築で期限・条件を厳密再現。さらにエネルギー回復・破核・召喚系の運用補助刻印を `utilityReferences` として現行装備とのスロット適合メモ付きで別枠返却。
- **`[編成]` サブビュー統合・`[計算式]` 直結導線・1 クリック試着＆日英 i18n（`src/ui/CrimebrandFinderPane.tsx`, `src/ui/RosterEditorPane.tsx`, `src/ui/FormulaInspector.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/roster_editor.ts`, `src/ui/useChartEditor.ts`, `src/ui/types.ts`, `src/ui/styles.css`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - 右ペイン 5 タブ構成を維持しつつ `[編成]` タブ最上部に 2 連サブビュー切替（`編成パラメータ` ⇔ `最適刻印検索`）を統合。`[計算式]` タブの倍率サマリ付近に `[この1撃の最適刻印を探す]` ボタンを追加し、評価中の敵・時刻・攻撃者を自動セットして単発探索へ直結。
  - 純粋バッチ置換関数 `replaceUnitCrimebrands` と `commitRosterEdit` を接続し、ランキング候補および補助参考候補の `[1クリック試着]` を 1 Undo ステップで即時適用・1 回の Undo で完全復帰可能にした。すべての新規文言を日英 1:1 辞書および共通 `useTooltip` へ集約（ネイティブ `title` / `<title>` ゼロ維持）。
- **単体テスト追加・同期（`tests/engine/crimebrand_finder.test.ts`, `tests/ui/roster_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 3 枠合法パズル生成・他キャラ装備除外・合成 36 種投入時の枝刈り＆高速完走、`single_hit` / `chart_total` 乗区希釈ランキング・`on_enter` 期限切れ・`baseline === 0` 安全返却、`team` / `other_allies` サポーター探索＆ `unique_in_team` 非二重加算、`utilityReferences` 抽出＆日英ロケール一致、`replaceUnitCrimebrands` ガード＆1 Undo 完全復帰、および `APP_VERSION` (`0.14.0`) を Vitest でロック（全 19 ファイル・109 テスト合格）。

---

## v0.13.1 — 開発／プレビュー既定ポート `5732` 設定 ＆ アプリ内部モジュール責務別チャンク分離（`manualChunks` 拡充）

- **開発・プレビューサーバ既定ポート `5732` 設定（`vite.config.ts`）**：
  - `base: './'` によるオフライン完結・相対パス静的配信を維持したまま、`server: { port: 5732, strictPort: false }` および `preview: { port: 5732, strictPort: false }` を追加し、ローカル開発・プレビューの既定 URL を `http://localhost:5732/` へ統一（ポート競合時は Vite 標準フォールバック）。
- **アプリ内部モジュールの単方向責務別 `manualChunks` 拡充（`vite.config.ts`）**：
  - 既存の `vendor-react` / `vendor-zod` / `vendor-yaml` / `vendor` 分離を維持しつつ、エクスポート済み純粋関数 `resolveManualChunk` によりアプリ内部モジュールを単方向依存グラフ（`index → app-ui-logic → app-data → app-core → app-i18n`）に沿って分離。
  - React 依存の `src/i18n/LocaleContext.tsx` を `index` 側へ残して `app-i18n` を純粋リーフチャンク化し、ワークスペース上位パスに `/data/` が含まれる環境での誤分類も防ぐ安全設計を適用。
  - 本番ビルドで 500 kB 警告ゼロ・Circular chunk 警告ゼロを達成し、`dist/assets/index-*.js` を `494.80 kB` から `188.85 kB`（-61.8%）へ大幅削減するとともに、将来の実コンビクト・刻印 YAML 群追加を吸収する専用 `app-data` チャンク（`28.06 kB`）を独立確保。
- **単体テスト追加・同期（`tests/build/vite_config.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `tests/build/vite_config.test.ts` を新設し、`base: './'`・`server/preview.port === 5732`・`strictPort === false`・`resolveManualChunk` のベンダー／アプリ内部代表パス（POSIX・Windows 区切り、上位 `/data/` 非誤分類含む）をロックし、`APP_VERSION` (`0.13.1`) を同期（全 18 ファイル・103 テスト合格）。

---

## v0.13.0 — 編成（Roster）GUI パネル・刻印絞り込み検索・エンジン Lv/枷/専属/刻印連動・盤面 0px レイアウト固定 ＆ アクティブキャラ編集同期

- **盤面数 px 縮小（レイアウトシフト）撲滅 ＆ アクティブキャラ編集同期（`src/ui/TacticalBoard.tsx`, `src/ui/styles.css`, `src/ui/chart_editor.ts`, `src/ui/useChartEditor.ts`, `src/ui/CommandEditorPane.tsx`, `src/ui/InspectorPane.tsx`, `src/App.tsx`）**：
  - `.pane-left .pane-header`（`height: calc(38px * var(--ui-scale))`・中のバッジ／`選択解除` ボタン高を固定枠内へ収容）および `.board-footer`（`height: calc(32px * var(--ui-scale))`・折り返し禁止＋`useTooltip`）へ明確な固定高さと `overflow: hidden` を設定し、観覧／編集／キャラアクティブ／ターゲティング／座標指定の全状態遷移で `.board-canvas-wrap` および盤面 SVG の寸法変動を **0px** に完全固定。
  - 純粋ヘルパ `findNearestCommandIdForActor`（同 F 優先 → 直前 F → 最寄り F、0 件時 `null`）を追加し、盤面・ドックでコンビクトをアクティブ化した瞬間に右ペイン `[編集]` タブの選択コマンドを自動同期。該当キャラのコマンドが 0 件または別キャラ不一致時は整合的な案内パネル＋`[全コマンドから選んで編集]` 切替を表示しつつ、タイムラインやドロップダウンからの明示選択では盤面ポップアップやオートポーズを誘発しない安全挙動を維持。
- **編成スキーマ強化・刻印スロット安全弁・エンジン完全連動（`src/schema/roster_chart.ts`, `src/schema/common.ts`, `src/safety/safety_guard.ts`, `src/engine/timeline.ts`, `src/engine/state.ts`, `src/engine/lint.ts`, `src/engine/breakdown.ts`, `src/engine/causal_graph.ts`）**：
  - `RosterEntrySchema` の既存フィールド名を維持したまま `level`（`1..90`）・`skills` 4 枠（`1..10`）の範囲制約を厳格化し、`EffectAtom` / `ModifierSpec` へ将来の実キャラ向けオプショナル Lv 別スケール定義（`skill_slot` / `level_multipliers` / `ecb_multipliers` / `values_by_level` / `values_by_ecb_level` / `ecb_effect_key`）を追加。
  - `safety_guard.ts` へ同一コンビクト内の刻印重複（`DUPLICATE_ID`）およびスロット I/II/III 競合（`CRIMEBRAND_SLOT_CONFLICT`）のローカライズ検証を追加。
  - 専属未開放（`ecb_level === 0`）時の専属ステップスキップ・専属パッシブ／バフの `inactive_condition` 化・`ECB_NOT_UNLOCKED` リント警告（全 9 種）を実装。また枷数不足等の未適用パッシブも `evaluateDamageBreakdown` で `inactive_condition`（`conditionExpr` 非付与で因果ミニ図の誤ニアミス防止）として可視化し、`expr` コンテキスト（`caster` / `unit` / `team[*]`）へ `level`, `shackle`, `ecb_level`, `skills`, `skill_levels`, `ecb_effects` を公開。
- **純粋イミュータブル編成コントローラ ＆ 右ペイン `[編成]` タブ新設（`src/ui/roster_editor.ts`, `src/ui/RosterEditorPane.tsx`, `src/ui/useChartEditor.ts`, `src/ui/InspectorPane.tsx`, `src/ui/types.ts`, `src/ui/styles.css`, `src/i18n/locales/{ja,en}.ts`）**：
  - React/DOM 非依存の `src/ui/roster_editor.ts`（`RosterEditorState` Undo/Redo/Reset、`updateRosterUnitParams` 範囲クランプ、`setAllSkillLevels`、`setRosterChiefPotestas`、`getUnitCrimebrandSlots` / `equipCrimebrand` / `unequipCrimebrand` スロット I/II/III 競合入替、`filterCrimebrands` 日英検索＆スロット・カテゴリフィルタ、`CORE_SCHEMA` 準拠 `serializeRosterToYaml`）を新設。
  - 右ペインへ 5 つ目のタブ `[編成]`（5 タブ折り返し保護 CSS 付き）を追加し、観覧モードのまま枷数 `0〜5`・キャラ Lv `1〜90`・専属 Lv `0〜3`・スキル Lv `1〜10`（`7/9/10` プリセット）・スロット I/II/III 刻印検索＆着脱・`draftRoster.chief_potestas` 単一ソース同期・Roster YAML コピー＆保存を即時試算可能に統合。すべての新規 UI 文言を日英 1:1 i18n 辞書と共通 `useTooltip` へ集約。
- **単体テスト追加・同期（`tests/ui/roster_editor.test.ts`, `tests/ui/chart_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `tests/ui/roster_editor.test.ts` を新設し、Draft Roster 履歴不変条件、範囲クランプ＆プリセット、刻印スロット I/II/III 競合入替＆日英絞り込み検索、Roster YAML ラウンドトリップ＆安全弁検証、枷／専属 0／刻印／Lv スケール変更のライブ計算連動を検証。`findNearestCommandIdForActor`、`i18n` 1:1 一致、および `APP_VERSION` (`0.13.0`) をロック（全 17 ファイル・100 テスト合格）。

---

## v0.12.0 — 盤面ダイレクト編集 UX 仕上げ改修（編成 `chief_potestas`・レイアウト不変オーバーレイ・大型丸型局長権能・キャラ横ポップアップ／下ドック切替・アクティブ化起点オートホールド）

- **編成スキーマ＆安全弁の 1 戦闘 1 種類 `chief_potestas` 対応（`src/schema/roster_chart.ts`, `src/safety/safety_guard.ts`, `src/ui/view_helpers.ts`）**：
  - `RosterFileSchema` へ後方互換のオプショナル項目 `chief_potestas?: string` を追加し、未指定の既存編成 YAML ではマスタ先頭の局長権能を既定選択とする `resolveDefaultPotestasId` を実装。
  - `validateDatasetIntegrity` へ `roster.chief_potestas` のマスタ実在性クロスリファレンス検査（日英ローカライズ対応、無指定時 `'en'` 既定互換維持）を追加。
- **盤面レイアウトシフト完全解消 ＆ 右下・大型丸型局長権能オーバーレイ（`src/ui/TacticalBoard.tsx`, `src/ui/CommandEditorPane.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/styles.css`）**：
  - 盤面ラッパー（`.board-canvas-wrap`）を `position: relative` とし、上部フローティング案内ピル（盤面マス指定中・ターゲティング待機中・操作中ポーズ）、キャラ横スキルポップアップ、および右下固定の大型丸型局長権能ボタンをすべて `position: absolute` オーバーレイ層へ分離。状態遷移による 2D 盤面 SVG の縮小・移動を完全解消。
  - 盤面右下へ `--ui-scale` 連動の大型正円アイコンボタン（`60px × var(--ui-scale)`・象徴文字＋短縮ラベル＋下端 `[F]` バッジ・待機時発光パルス・共通 `useTooltip`）を現在装備中の 1 種類のみ配置し、複数権能横並びを廃止。装備権能の切替は右ペイン `[編集]` タブ上部のコンパクトな「装備中の局長権能」セレクトへ集約。
- **コンビクト・スキルパレット 2 方式切替 ＆ 永続化（`src/ui/types.ts`, `src/ui/view_helpers.ts`, `src/ui/HeaderBar.tsx`, `src/ui/TacticalBoard.tsx`, `src/ui/BoardActionDock.tsx`, `src/App.tsx`）**：
  - `SkillPaletteMode = 'popup' | 'dock'`（既定 `'popup'`）と例外安全な `localStorage` 永続化ヘルパ（`normalizeSkillPaletteMode` / `cycleSkillPaletteMode` / `loadSkillPaletteMode` / `saveSkillPaletteMode`）、およびヘッダ編集サブ行のワンクリック切替トグルを追加。
  - 既定の「キャラ横ポップアップ」では全非移動アクション（必殺・専属・楽章切替・自己バフ等）を純粋配置ヘルパ `computeBoardUnitPopupPosition`（右基本配置・右端自動左反転・上下クランプ・右下丸型権能ボタン領域との非衝突回避）で描画し、D&D 開始またはターゲティング待機突入の瞬間に即非表示にして盤面視認性を保護。ドラッグリスナーは親 `TacticalBoard` 側で保持しアンマウント競合を排除。
  - 切替選択時の「盤面下ドック」では局長権能重複を撤去し、固定高さ（`52px × var(--ui-scale)`）でキャラ選択有無による盤面ガタつきを防止。
- **キャラアクティブ化起点オートホールド＆一貫自動再開（`src/ui/chart_editor.ts`, `src/ui/useChartEditor.ts`, `src/App.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - 再生中のキャラアクティブ化（盤面タップ／ドックチップ）・コマ D&D・スキル／権能 D&D・ターゲティング開始を統合する純粋状態遷移ヘルパ `transitionLiveAutoHold` を新設。別キャラ直接切替やドラッグキャンセルでも元の再生記憶を保持し、発動完了または解除（再タップ・空きマス・`Escape`・編集モード OFF）時に自動で非アクティブ化および再生再開を実行。一時停止起点時は非再開を維持し、ユーザーの明示的な再生操作（`[再生]` / `Space` / シーク）でオートホールド記憶をクリーンにクリア。
- **単体テスト追加・同期（`tests/safety/safety_guard.test.ts`, `tests/ui/board_layout.test.ts`, `tests/ui/chart_editor.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `roster.chief_potestas` の有効／未定義（英日）／省略互換、`computeBoardUnitPopupPosition` の基本配置・右端左反転・上下クランプ・右下権能ボタン非衝突、`SkillPaletteMode` 永続化と破損／例外ストレージフォールバック、`resolveDefaultPotestasId`、`transitionLiveAutoHold` の全ライフサイクル遷移、日英辞書 1:1 一致、および `APP_VERSION` (`0.12.0`) を Vitest でロック（全 16 ファイル・94 テスト合格）。

---

## v0.11.0 — 2D 盤面ダイレクト操作（直接 D&D 移動・アクションドック・右下常設局長権能＆`F` 高速付与・再生中オートホールド）・`useChartEditor` 抽出 ＆ `[編集]` タブスリム化

- **盤面ダイレクト操作用の純粋編集関数群（`src/ui/chart_editor.ts`）**：
  - `canMoveUnitToTile`（盤面外・`blocked_tiles`・`spawn_tiles`・`chief_pos` 拒否ガード）、`moveUnitOnBoard`（`0F` 初期配置更新＆スワップ、`absF > 0` 移動コマンド追加／同 F 上書き＆2 ユニット同時スワップ移動を 1 Undo ステップで生成）、`inspectActionTargeting`（アクション種別・味方／敵対象・プレビュー範囲解決）、および `castSkillOnBoard`（味方対象スキルでの味方自動解決／空マス `target_pos` フォールバック、敵／範囲スキルでの生存敵 `target_unit` 自動解決＋`target_pos` 付与、YAML ラウンドトリップ整合）を React/DOM 非依存の純粋関数として追加。
- **編集コントローラフック抽出（`src/ui/useChartEditor.ts`, `src/App.tsx`）**：
  - 肥大化していた `src/App.tsx` から Draft Chart・Undo/Redo・コマンド／撃破編集・盤面移動＆スキル発動・アクティブ編集アクター同期・局長権能選択・再生中オートホールド＆再開・YAML 出力の状態とコールバックを `useChartEditor` カスタムフックへ抽出し、`src/App.tsx` の見通しと保守性を大幅に改善。
- **2D 盤面ダイレクト操作・アクションドック・右下常設局長権能・`F` 高速付与・再生中オートホールド（`src/ui/BoardActionDock.tsx`, `src/ui/TacticalBoard.tsx`, `src/ui/shortcuts.ts`, `src/ui/types.ts`, `src/ui/styles.css`）**：
  - 編集モード ON 時のみ左ペイン盤面直下へ `BoardActionDock`（コンビクト切替チップ・アクティブコンビクトのスキルバー・右端固定の局長権能スロット）を展開。盤面味方コマまたはチップのタップでアクティブ化（発光リング）・再タップ／空マスクリック／`Escape` で非アクティブ解除。
  - 盤面味方コマの直接 D&D 移動（`3px` 閾値でタップと分離・SVG `getScreenCTM` / `getBoundingClientRect` 逆変換・有効／スワップ／不可マスの色分けプレビュー＆矢印・`Escape`／盤面外キャンセル）を実装。
  - コンビクトスキルおよび右下常設の局長権能ボタンで、①盤面への直接 D&D（フローティングゴースト＋`area` 範囲＆対象ハイライト）、②ワンクリック即時発動（再生中断なし）／クリック指定待機（1 クリック発動で自動解除）、③編集モード中の `F` キー押しっぱなし＋マスタップ高速発動（1 回実行またはキー離しで即解除・再押下まで再待機しない安全挙動）の 3 通り操作に対応。
  - 再生中のドラッグ／ターゲティング開始時に自動で一時停止（盤面ヘッダへ `操作中ポーズ` バッジ表示）し、確定またはキャンセル時に元の再生状態を自動復元するオートホールド機構と、全 `window` リスナーの確実なアンマウント解放を実装。
- **右ペイン `[編集]` タブの混乱解消・全面スリム化（`src/ui/CommandEditorPane.tsx`, `src/ui/InspectorPane.tsx`, `src/i18n/locales/{ja,en}.ts`）**：
  - 上段の独立した新規コマンド追加フォーム（別アクター選択）を撤去して新規追加を 2D 盤面ダイレクト操作へ一本化し、コマンド選択時に盤面側アクティブアクターを自動同期。
  - 「選択コマンド調整」「詳細オプション（折りたたみ・既定閉じ）」「敵撃破 ＆ Wave 全滅設定（折りたたみ）」の 3 階層へ整理し、すべての新規・変更 UI 文言を日英 1:1 i18n 辞書と共通 `useTooltip` へ統一（ネイティブ `title` / `<title>` ゼロ維持）。
- **単体テスト追加・同期（`tests/ui/chart_editor.test.ts`, `tests/ui/shortcuts.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `canMoveUnitToTile` ガード、`moveUnitOnBoard` の `0F` / `absF > 0` 移動・同 F 上書き・2 人スワップ 1 Undo ステップ、`castSkillOnBoard` の生存敵／味方自動解決＆撃破敵除外＆YAML ラウンドトリップ、`F` ホットキーの編集モード限定＆入力欄無効化＆既存キー非衝突、日英辞書 1:1 一致、および `APP_VERSION` (`0.11.0`) を Vitest でロック（全 16 ファイル・86 テスト合格）。

---

## v0.10.0 — GUI タイムライン編集機能（Draft Chart・1F ドラッグライブ再シミュレーション・コマンド／撃破エディタ・盤面マス指定・Undo/Redo・YAML 出力）＆ 対象敵 Wave ラベル対応

- **純粋イミュータブル編集コントローラ＆ラウンドトリップ YAML シリアライザ（`src/ui/chart_editor.ts`）**：
  - React/DOM に依存しない純粋 TypeScript モジュールとして `ChartEditorState`（`baseChart`, `draftChart`, `past`, `future`, `isDirty`, `maxHistory`）および `createChartEditorState` / `commitChartEdit` / `previewChartEdit` / `finalizeChartDragEdit` / `undoChartEdit` / `redoChartEdit` / `resetChartEdits` を新設。ドラッグ中の高頻度プレビューで履歴を肥大化させず確定時に 1 ステップとして積み、`baseChart` との構造一致時に `isDirty` を `false` へ自動復帰させる設計を確立。
  - ドメイン別イミュータブルヘルパ（`moveCommandFrame` の `0..maxFrame` 整数クランプ、`updateCommand` の空任意項目クリーンアップおよび方式 A `LocalizedText` マップ保護、`addCommand` の非衝突 ID 自動採番、`duplicateCommand`、`deleteCommand` による他コマンド `depends_on` 孤立参照の自動クリーンアップ、`setEnemyDefeatFrame`、`setWaveClearFrame`）を実装。
  - `js-yaml` `CORE_SCHEMA` 準拠の `serializeChartToYaml` を実装し、`undefined` や空オブジェクトを出力せず `parseAndValidateYaml` / `loadDatasetFromRawFiles` へ再投入して 100% 検証通過・完全等価復元できることを保証。
- **タイムライン直接 1F ドラッグ編集＆ライブ再シミュレーション（`src/ui/TimelinePane.tsx`, `src/App.tsx`, `src/ui/styles.css`）**：
  - 観覧中の誤操作を防ぐ `[編集モード]` トグル（既定 OFF）をヘッダおよびタイムラインツールバーへ配置。ON 時に味方／局長トラックのコマンド発動ピンおよび敵トラックの撃破ピン（`✕`）の水平 1F ドラッグを有効化（`3px` 未満は通常クリック＝選択＆シークを維持）。
  - ドラッグ中はピン近傍へライブプレビューピル（例：`70F (残 02:25.33) / -2F`）を表示し、因果アーク・ニアミス・累積ダメージ・リント警告・Wave 帯および次 Wave 全敵の出現／コア露出／生存バー・理論値ロスをリアルタイム追従。`pointerup` で 1 ステップ確定、`Escape` で開始前へ即キャンセル、`window` リスナーの確実な解放、ならびにドラッグ中のズーム・スクロール・プレイヘッド位置保護を実装。
- **ヘッダ編集ツールバー・Undo/Redo ショートカット・右ペイン `[編集]` タブ・盤面座標指定（`src/ui/HeaderBar.tsx`, `src/ui/shortcuts.ts`, `src/ui/CommandEditorPane.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/TacticalBoard.tsx`）**：
  - ヘッダへ `[編集モード]` トグル・`変更あり` バッジ・`Undo` / `Redo` / `元に戻す` / `YAMLコピー`（完了フィードバック付き） / `YAML保存`（`URL.createObjectURL` 即時解放）を追加。`Ctrl+Z` / `Meta+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` / `Meta+Shift+Z` を編集欄フォーカス保護付きで統合。
  - 右ペインへ 4 つ目のタブ `[編集]` を新設し、現在フレームへの新規コマンド追加バー、選択コマンド詳細エディタ（`-5F / -1F / 数値 / +1F / +5F`・`sub_f`・`actor` 連動 `action_id`・`target_unit`・`target_pos`＋`[盤面でマス指定]`・任意メタ項目・ジャンプ／複製／削除）、および全敵の `enemy_defeats`・マルチ Wave の `wave_clears` 一覧エディタを実装。
  - 2D 盤面（`TacticalBoard.tsx`）に座標ピックアップ待機オーバーレイと案内バナー（`Escape` キャンセル対応）を追加し、敵・味方の上にあるマスでも 1 クリックで `target_pos (x, y)` を指定可能にした。
- **対象敵ドロップダウンの Wave ラベル＆未到達表記対応（`src/ui/FormulaInspector.tsx`, `src/ui/view_helpers.ts`, `src/i18n/locales/{ja,en}.ts`）**：
  - マルチ Wave ステージ時に `[計算式]` タブ（および `[編集]` タブ）の対象敵ドロップダウンへ `[W#]` 所属 Wave プレフィックスおよび未到達 Wave 敵への未到達表記（`（未到達）` / `(Unreached)`）を併記。新規 UI 文言はすべて日英 i18n 1:1 辞書へ集約し、ネイティブ `title` / `<title>` ゼロを維持。
- **単体テスト追加・同期（`tests/ui/chart_editor.test.ts`, `tests/ui/shortcuts.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 編集履歴不変条件、フレームクランプ・ID 非衝突採番・削除時 `depends_on` クリーンアップ、`waves_sample.yaml` の Wave 1 撃破 `-5F` スライド統合検証、`yakuzo_sample` / `waves_sample` 編集後 YAML のラウンドトリップ検証、マルチ Wave 敵ラベル整形、`Ctrl/Meta` Undo/Redo ショートカット＆入力欄無効化ガード、日英辞書 1:1 一致、および `APP_VERSION` (`0.10.0`) を Vitest でロック。

---

## v0.9.0 — Wave システム（動的 Wave 開始・全滅湧き早め／タイマー満了移行・理論最速ロス算出・敵撃破退場・3 ペイン Wave 可視化）

- **5 層 Zod スキーマ拡張と安全弁検証（`src/schema/stage.ts`, `src/schema/roster_chart.ts`, `src/safety/safety_guard.ts`）**：
  - `StageSchema` へオプショナル `waves?: StageWave[]`（`id`, `name?`, `order`, `initial_delay_f?`, `timeout_f?`, `next_wave_delay_f?`）および `EnemyInstanceSchema` へオプショナル `wave_id?: string` を追加。`wave_id` 未指定時は従来の戦闘開始 `0F` 基準絶対フレームとして 100% 後方互換を維持し、`wave_id` 指定時は所属 Wave 実開始フレーム（`waveStartF`）基準の相対フレームとして解釈する規約を確立。
  - `ChartFileSchema` へ HP 未解析（`stats.hp: null`）でも実戦の撃破退場・湧き早めを検証できるオプショナル `enemy_defeats?: Record<string, number>` および `wave_clears?: Record<string, number>` を追加。
  - `safety_guard.ts` に `stage.waves` の `id`/`order` 重複、未定義 `wave_id`、未定義 `enemy_defeats` / `wave_clears` キーの日英ローカライズ対応クロスリファレンス検査を追加（無指定時 `'en'` 既定互換維持）。
- **純粋エンジン Wave 進行解決・敵撃破退場・リント統合（`src/engine/waves.ts`, `timeline.ts`, `state.ts`, `damage_ledger.ts`, `breakdown.ts`, `lint.ts`, `index.ts`）**：
  - React/DOM 非依存の純粋 TypeScript モジュール `src/engine/waves.ts` を新設し、`resolveStageWaves`・`resolveEnemyAbsoluteTimings`・`getCurrentWaveAt` を実装。全滅による湧き早め（`cleared`）・タイマー満了移行（`timeout`、同値時は `cleared` 優先）・最終／未到達判定・理論最速クリア点に対する単体ロス（`lossF`）および累積ロス（`cumulativeLossF`）・物理的出現前クリア時の安全クランプを決定論的に算出。
  - タイムライン展開へ `wave_start`（`priority: 4`）および `enemy_defeat`（`priority: 8`）イベントを統合し、未到達 Wave 敵の非出現、`getStateAt` スナップショットへの `waveId` / `defeated` / `defeatedAtF` 追加、撃破退場後のコア／マーク／バフ更新停止、`buildDamageLedger` の撃破済み敵除外、および `evaluateDamageBreakdown` 単体対象ボーナス判定からの撃破済み敵除外を実装。
  - `lint.ts` へ `TARGET_ALREADY_DEFEATED`（撃破済み敵への着弾警告）および `DEFEAT_BEFORE_APPEAR`（出現前撃破・最終出現前 Wave クリア矛盾警告）を日英 i18n 対応で追加。
- **3-Wave 実戦検証サンプルデータ追加（`data/stages/black_abyss_waves_sample.yaml`, `data/charts/waves_sample.yaml`）**：
  - 既存の `black_abyss_yakuzo.yaml` / `yakuzo_sample.yaml` を一切改変せず、`8×5` 盤面・3 Wave 構成（Wave 1 `+5F` 全滅湧き早め → Wave 2 中ボス撃破＆護衛残存タイムアウト移行 → Wave 3 最終ボス 4 コア破壊バースト＆撃破退場）の方式A 日英サンプルを自動バンドル追加。
- **3 ペイン UI での Wave 可視化＆日英 i18n 完全対応（`src/i18n/locales/{ja,en}.ts`, `src/ui/types.ts`, `view_helpers.ts`, `TimelinePane.tsx`, `TacticalBoard.tsx`, `InspectorPane.tsx`, `styles.css`）**：
  - 下ペイン 15fps タイムライン最上段へ「Wave 帯レーン」（色分け帯・移行理由アイコン・単体ロス・理論最速クリア点マーカー `◆`・ロス区間斜線ハッチ・クリックジャンプ・カスタムツールチップ）と全トラック貫通の控えめな Wave 境界縦破線、および敵トラックの生存期間バー＆撃破ピン（`✕`）を追加。
  - 左ペイン 2D 盤面ヘッダへ現在 Wave バッジ（例：`Wave 2 / 3`・累積ロス）を追加し、`defeated === true` の敵を盤面から退場させ、出現中敵のカスタムツールチップへ所属 Wave 名・撃破予定時刻を併記。
  - 右ペイン `[ログ]` タブ上部へ折りたたみ可能な「Wave 進行＆理論値ロス サマリ」を追加し、`[ログ]` およびかんたんフローに `Wave 開始`・`敵撃破` の専用バッジ付きジャンプ項目を表示。
- **単体テスト追加・同期（`tests/engine/waves.test.ts`, `tests/safety/safety_guard.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 既存 71 テストの完全後方互換、3-Wave 理論最速 0 ロス・湧き早め・タイムアウト・撃破遅延連動スライド・敵撃破退場・`DamageLedger` 除外・単体対象ボーナス・新リント 2 種（日英両ロケール）・安全弁 Wave 異常系・バンドル `waves_sample.yaml` 通過・`APP_VERSION` (`0.9.0`) を Vitest でロック（全 15 ファイル・76 テスト合格）。

---

## v0.8.0 — 多言語対応（i18n）基盤構築（方式A インライン辞書＋UI辞書集約＋`JA / EN` 切替）＆ 依存因果ミニタイムライン視認性改善

- **方式A `LocalizedText` 互換スキーマと純粋 i18n コア（`src/i18n/`, `src/schema/`）**：
  - React/DOM 非依存の純粋 TypeScript コア（`src/i18n/types.ts`, `resolve.ts`, `index.ts`, `locales/ja.ts`, `locales/en.ts`）と薄い React コンテキスト層（`src/i18n/LocaleContext.tsx`）を責務分離して新設。`Record<MessageKey, string>` により `ja` / `en` 辞書の 1:1 キー完全一致をコンパイル時に保証。
  - `src/schema/common.ts` に `LocalizedTextSchema`（従来の非空単一文字列 `string` または 1 件以上の非空言語コードマップ `{ ja, en, zh?, ko?, ... }`）を導入し、5 層 Zod スキーマ（`rules.ts`, `convict.ts`, `master.ts`, `stage.ts`, `roster_chart.ts`）の全人間向け表示テキストフィールドを多言語対応へ拡張。空文字・空オブジェクト `{}`・不正言語コードキーは安全弁で厳格棄却。
  - `data/rules/rules.yaml` に任意フィールド `mark_labels?: Record<string, LocalizedText>` を追加し、マーク表示名の YAML 側拡張に対応。
- **純粋エンジン＆安全弁のロケール対応（`src/engine/`, `src/safety/safety_guard.ts`, `src/data/loader.ts`）**：
  - `getStateAt`・`lintTimeline`・`evaluateDamageBreakdown`・`buildDamageLedger`・`buildBreakdownCausalTimeline`・`checkRequires` へ後方互換オプショナル引数 `locale?: Locale`（既定 `'ja'`）を追加し、数値計算結果（実効倍率・乗区値・リント診断コード・イベント順）を一切変えずに出力ラベル・理由文・診断メッセージを日英切替。
  - `parseAndValidateYaml`・`validateDatasetIntegrity` にも `locale` オプションを追加（直接呼び出しで省略時は既存テスト互換のため `'en'` 既定維持、UI 経由時は現在ロケールで日英切替）。
- **全 UI コンポーネントの翻訳辞書集約＆ヘッダ `JA / EN` 切替（`src/main.tsx`, `src/App.tsx`, `src/ui/*`）**：
  - 各コンポーネントへ分散していたハードコード文言・ラベルマップ（`MARK_LABELS`, `COMBINE_LABELS`, `TENDENCY_META`, 盤面・ログ・計算式・ミニタイムライン・下段タイムライン・ヘッダ・エラーパネル・CSS ドラッグオーバーレイ）を `src/i18n/locales/{ja,en}.ts` へ完全集約。
  - ヘッダ右上の `文字 100%` ボタン隣に言語切替ボタン（`言語: 日本語` ⇔ `Lang: EN`）を配置し、`localStorage` 永続化（破損／例外時は `'ja'` 安全フォールバック）および `document.documentElement.lang` 同期を実装。英語表示時の盤面ピル・特化エンブレム・バッジ幅も動的最適化。
- **サンプル YAML の方式A実証（`data/**/*.yaml`）**：
  - 既存の日本語表記を 1 文字も変更せず `ja:` 下に保持したまま、全サンプル YAML（`rules.yaml`, `black_abyss_yakuzo.yaml`, `yakuzo_sample.yaml`, `sample_roster.yaml`, `requiem.yaml`, `falulu.yaml`, `crimebrands.yaml`, `chief_potestas.yaml`, `modules.yaml`）へ暫定英語 `en:` を並記し、`JA / EN` 即時切替を実動検証。
- **依存因果ミニタイムラインの視認性修正（`src/ui/BreakdownCausalTimeline.tsx`, `src/ui/view_helpers.ts`, `src/ui/types.ts`, `src/ui/styles.css`）**：
  - 上部 `★着弾 92F` ピル行（`hitFlagRect`: `y=3..21`＋下向きポインタ）とルーラー目盛りテキスト行（`tickLabelTopY=26..37`, `rulerY=43`）を縦レーン厳密分離し、目盛り時刻（例：`02:24.00`）と着弾ピルが水平近接しても 1px も重ならない構造へ改善。
  - 複数ニアミス行（例：`92F` の凍結付与＋コアブレイク）で下端ノードラベル（`+2F / pri40`）が切れにくいよう、`laneHeight=44`・ニアミス見出し間隔 `34px`・SVG 下部余白 `34px`・3 カラム幅（`svgWidth=660`）へ拡張。
- **単体テスト追加・同期（`tests/i18n/i18n.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `resolveLocalizedText`・`ja/en` 辞書キー＆プレースホルダ完全一致・永続化＆例外フォールバック・プレーン文字列／多言語マップ Zod 検証と `{}` 棄却・エンジン日英数値完全一致・ミニタイムライン上段ピル縦非衝突＆下部余白・`APP_VERSION` (`0.8.0`) を Vitest でロック（全 14 ファイル・71 テスト合格）。

---

## v0.7.0 — 状態由来メタデータ（Provenance）刻印 ＆ `[計算式]` タブ内・選択ヒット専用「依存因果ミニタイムライン」

- **計算エンジンへの状態由来（Provenance）刻印と依存トレース紐付け（`src/schema/breakdown.ts`, `src/engine/expr.ts`, `src/engine/timeline.ts`, `src/engine/state.ts`, `src/engine/breakdown.ts`）**：
  - 純粋 TypeScript 境界（React/DOM 非依存）と既存計算結果の後方互換を維持したまま、`effect_hit`・`core_break_start`・`getStateAt` スナップショットの敵マーク（初回付与 `firstProvenance` ＆最新スタック `latestProvenance`）・敵コアブレイク（最終破核コマンド＆寄与削りイベント一覧 `coreBreakProvenance`）・設置力場（`provenance`）・時限バフ／デバフ・味方直前必殺（`lastUlt`）へ発生元メタデータを刻印。
  - `BucketEntryTrace` へ後方互換オプショナル項目 `dependencies?: DependencyTrace[]`（および `DamageBreakdown.evalMaxPriority`）を追加し、`evaluateDamageBreakdown` で `core_break_mul`・マーク条件成立パッシブ・直前必殺条件パッシブ・力場・時限バフ／デバフ・常駐パッシブ（`passive_always`）へ依存元を自動紐付け。
- **選択ヒット専用の依存因果グラフ＆ニアミス検出純粋ビルダー（`src/engine/causal_graph.ts`, `src/engine/index.ts`）**：
  - `buildBreakdownCausalTimeline(sim, rules, dataset, breakdown, options?)` を新設。主攻撃の発動→着弾情報（実着弾／手動試算区分）と自動フォーカス時間窓（`windowStartF` / `windowEndF`）を算出し、同一状態成立ノード（例：`92F` 凍結マーク付与）へ複数乗区エントリが依存する場合は状態成立ノード単位へグルーピングして図の冗長化を防止。
  - `status === 'inactive_condition'` エントリに対し反実仮想チェック付きで未来イベントを探索し、同フレーム優先度差による未達（`same_frame_after_hit`：例 `92F pri 40` 凍結付与、`94F pri 30` コアブレイク）と直近フレーム遅刻（`upcoming_after_hit`：例 `92F` に対する `+2F` 後 `94F` ブレイク）を検出し、未来にも発生しない項目を `never_triggered` へ整理。
- **`[計算式]` タブ内の専用「依存因果ミニタイムライン」UI ＆ 双方向ペイン連動（`src/ui/BreakdownCausalTimeline.tsx`, `src/ui/FormulaInspector.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/view_helpers.ts`, `src/ui/types.ts`, `src/ui/styles.css`, `src/App.tsx`）**：
  - 総実効倍率パネルと乗区カード一覧の間に、折りたたみトグル付き（既定展開）の独立フォーカス枠を新設。純粋レイアウト関数 `computeCausalMiniTimelineLayout` による 3 カラム構造（左ラベル・中央プロット＋`★着弾`基準線＋合流ベジェ曲線＋ニアミス破線ノード・右寄与サマリバッジ）と下部常駐／未発動チップ帯で近接フレームでも重なりなく可視化。
  - すべてのノード・アーク・チップに `--ui-scale` 連動の共通カスタムツールチップ（`useTooltip`）を適用し、ネイティブ `title` / SVG `<title>` をゼロ維持。
  - ミニ図ホバー → 下段タイムラインピン＆2D 盤面コマ＆対応乗区カードの連動発光、クリック → 該当フレームへ即シーク、乗区カード／内訳エントリホバー → 支持アーク＆ノードのみ鮮明発光・無関係アーク減光の双方向インタラクションを結線。
- **単体テスト追加・同期（`tests/engine/causal_graph.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `yakuzo_sample.yaml` の `96F`（`req_ult4 #1`・`92F` 凍結 3 乗区束ね＋`94F` ブレイク＋常駐 2 枷）、`92F`（`fal_ecb seq1`・同 F `pri 40` 凍結ニアミス＋`+2F` ブレイクニアミス）、`94F`（`fal_ecb seq2`・凍結昇格＋同 F `pri 30` ブレイクニアミス）、`buff` / `field` / `last_ult` / 手動試算区分、ミニ図レイアウト座標、および `APP_VERSION` (`0.7.0`) を Vitest でロック（全 13 ファイル・63 テスト合格）。

---

## v0.6.1 — `--ui-scale` 連動ダークテーマ・カスタムツールチップ基盤への全面置換と盤面 `y = 0` 3 段バッジ上端クリップ解消

- **アプリ共通カスタムツールチップ基盤（`src/ui/TooltipLayer.tsx`, `src/ui/view_helpers.ts`, `src/ui/types.ts`, `src/ui/styles.css`, `src/App.tsx`）**：
  - ブラウザ標準 `title` 属性および SVG `<title>` による極小・白背景・遅延表示ツールチップを全廃し、React + CSS のみで実装した大型ダークテーマ・カスタムツールチップ（`TooltipProvider` / `useTooltip`）へ統一。
  - ルート `--ui-scale`（`100% / 115% / 130%`）に完全比例する `rem` 基準（タイトル `1.02rem` 太字・本文 `0.98rem` 以上）と `pointer-events: none`・最前面 `z-index`・複数行改行・最大幅折り返しを備え、ホバーおよびキーボード `:focus-visible` で遅延なく即時表示。
  - 純粋関数 `computeTooltipPosition` を導入し、カーソル位置またはアンカー矩形と実測ツールチップ寸法・ビューポート寸法から、右端での左反転・下端での上反転・右下隅同時反転・極端な狭ビューポートでの 4 辺クランプを保証。さらに `pointerleave`・capture 段階 `scroll`・`wheel`・`pointerdown`・ウィンドウ `blur`・`Escape` キー・アンマウント要素検出でゴースト残留を防止（全リスナーをアンマウント時 100% 解除）。
- **全 UI コンポーネントのネイティブ `title` / SVG `<title>` 全廃と複数行整形（`src/ui/TimelinePane.tsx`, `src/ui/TacticalBoard.tsx`, `src/ui/HeaderBar.tsx`, `src/ui/InspectorPane.tsx`, `src/ui/FormulaInspector.tsx`）**：
  - タイムライン（DMG サマリピン・コマンド／着弾ピン・入力ロック／効果保証／力場／コア露出／ブレイク帯・リントドット・ズームボタン）のツールチップを見出し＋詳細行の複数行構造へ整理し、ツールバーの 1 行切り詰めホバー帯（`.tl-tooltip`）による横幅揺れも解消。
  - 2D 盤面の敵コマ（`1×1` の `+N` 集約分含む全付与マーク・残時間・発生源・コア詳細・累積ダメージ内訳）・味方コマ・攻撃／移動矢印・設置力場ラベル、ならびにヘッダ・ログ／発動元ジャンプチップ・計算式インスペクタのすべてをカスタムツールチップへ置換（`src/ui/` 内の視覚目的ネイティブ `title` / `<title>` 残存ゼロ）。
- **盤面 `y = 0` 最上段の味方 3 段バッジ上端見切れ防止（`src/ui/TacticalBoard.tsx`, `src/ui/view_helpers.ts`）**：
  - 上部パディングを `BOARD_PAD_TOP = 38` へ拡張し、純粋レイアウト関数 `computeAllyBadgeStackLayout` を新設。味方が `y = 0` 最上段マスに配置され「着弾 (+24F)」「発動」「LOCK NF」の 3 段バッジが同時表示される場合でも SVG `viewBox` 上端（`y >= 2`）を 1px も超えないことを保証。
- **単体テスト追加・同期（`tests/ui/tooltip_layout.test.ts`, `tests/ui/board_layout.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `computeTooltipPosition` の基本配置・右反転・上反転・右下同時反転・狭ビューポート全辺クランプ・キーボードアンカー配置・`normalizeTooltipContent`、`computeAllyBadgeStackLayout` の `y = 0` 3 段同時表示上端ガード、および `APP_VERSION` (`0.6.1`) を Vitest でロック（全 12 ファイル・58 テスト合格）。

---

## v0.6.0 — スキル発動⇔着弾の 3 ペイン因果リンク可視化・盤面「発動／遅延着弾」分離・本番 `vendor` チャンク分離

- **因果リンク構築＆盤面状態分離の純粋ヘルパ（`src/ui/types.ts`, `src/ui/view_helpers.ts`）**：
  - `buildCommandCausalIndex(sim, ledger?)` を新設し、同一アクター・同一 `action_id` の複数回発動へ時系列順の `#1`, `#2`... 通し番号（単発時は省略）を自動採番するとともに、各 `commandId` から全着弾ポイント（`hitAbsF`, `hitSubF`, `delayF`, `seq`, `targetEnemyIds`, `representativeMultiplier`）を O(1) で引ける索引を構築。
  - `getBoardActorActivitiesAt(snapshot, causalIndex)` を新設し、各フレームにおける味方の状態を新規入力の `casting`（`delayF === 0` の即時着弾を統合）、遅延着弾の `resolving_hit`（`delayF > 0`）、および両者重複時の `both` へ厳密分離。
- **タイムラインの「発動 ──→ 着弾」SVG 因果アーク＆ 3 ペイン横断ホバー連動（`src/ui/TimelinePane.tsx`, `src/App.tsx`, `src/ui/styles.css`）**：
  - `src/App.tsx` に共有ハイライト状態 `hoveredCommandId` を追加し、タイムラインの発動ピン／着弾ピン／DMG サマリピン・盤面矢印・右ペインログ行・計算式ダメージ履歴行のいずれかにホバーした瞬間に同一 `commandId` の全要素を 3 ペイン横断で同時強調。
  - 味方トラック内に 2 レイヤー構成の SVG 曲線アークを導入し、平常時は背景レイヤーの極薄破線で視認性を維持しつつ、ホバー中またはプレイヘッドが発動 F／着弾 F 上にある時は前面レイヤーで高コントラストの発光アーク＋遅延ピル（`+24F` / `seq1 +5F`, `seq2 +7F`）を描画し、無関係なピンを控えめに減光。複数回発動スキルの発動・着弾ピンに通し番号（例：`必殺4 #1` ⇔ `×38.6 #1`）を付記。
- **2D 盤面での「発動」と「遅延着弾」の分離＆攻撃矢印ラベル強化（`src/ui/TacticalBoard.tsx`）**：
  - 従来の「発動中」一括バッジを廃止し、コマンド発動フレームは青〜シアン系の **`発動`** バッジ、遅延着弾フレームは橙〜赤系の **`着弾 (+24F)`** バッジへ分離（同 F 重複時は縦積み＋ツールチップで全件保持）。
  - 同一コマンド×同一対象の重複効果矢印を最高優先度 1 本へ集約し、中点付近へスキル識別＋遅延ピル（例：`#2 +24F` / `seq1 +5F`）とツールチップを付与して `hoveredCommandId` 一致時に発光強調。
- **右ペイン（ログ＆計算式履歴）での発動元／着弾時刻チップとワンクリック往復（`src/ui/InspectorPane.tsx`, `src/ui/FormulaInspector.tsx`）**：
  - `[ログ]` の遅延着弾行および `[計算式]` のダメージ履歴行へ通し番号（`#1` / `#2`）・多段識別（`seq1` / `seq2`）・クリックで発動元フレームへ即ジャンプする **`02:24.87発 (+24F)`** チップを併記し、`[ログ]` の遅延コマンド発動行へクリックで着弾フレームへ即ジャンプする **`→ 02:23.27着 (+24F)`** チップを併記。外側行を `div[role="button"]` 化してネスト `<button>` を回避しつつ `e.stopPropagation()` で親行シークと分離。
- **本番バンドルの `vendor` チャンク分離（`vite.config.ts`）**：
  - `build.rollupOptions.output.manualChunks` で `vendor-react` / `vendor-zod` / `vendor-yaml` / `vendor` へ依存を分離し、`base: './'` を維持したまま 500 kB 超チャンク警告を解消。
- **単体テスト追加・同期（`tests/ui/causal_link.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - `yakuzo_sample.yaml` の `req_ult4` 2 発（`#1: 72F→96F +24F`, `#2: 77F→101F +24F`）および `fal_ecb` 2 分岐（`87F→[92F +5F seq1, 94F +7F seq2]`）、盤面 `casting` / `resolving_hit` / `both` / 即時着弾（`delayF === 0`）分離、ピンラベルおよび `APP_VERSION` (`0.6.0`) を Vitest でロック（全 11 ファイル・49 テスト合格）。

---

## v0.5.0 — 全体タイポグラフィ刷新・UI 表示倍率切替（`100% / 115% / 130%`）・盤面重複ポップアップ衝突回避＆ `1×1` 境界収容

- **全体タイポグラフィの抜本底上げと `--ui-scale` 比例制御（`src/ui/styles.css`, `src/ui/InspectorPane.tsx`, `src/ui/FormulaInspector.tsx`）**：
  - ルート基準を `font-size: calc(14px * var(--ui-scale))` へ刷新し、既定 `100%` 時点で本文・ログ・計算式内訳・履歴・ボタン・セレクトを `14px〜15px` 相当、補助テキスト・バッジ・タイムライン目盛り／ピンラベルを `12px〜13px` 以上（`11px` 未満の極小文字を排除）、メイン時計および実効倍率の主数値を `22px〜26px` 相当へ引き上げ。
  - ログ列幅・ヘッダ折り返し・3 ペイン `100vh` 縦比率を `rem` / `--ui-scale` 基準へ統一し、高解像度環境（4K 等）と標準解像度（FHD 等）の双方で文字見切れやレイアウト圧迫を解消。
- **UI 表示倍率切替コントロールの追加（`src/ui/view_helpers.ts`, `src/ui/HeaderBar.tsx`, `src/App.tsx`）**：
  - `100%`（`1.0`）・`115%`（`1.15`）・`130%`（`1.3`）の 3 段階循環（`cycleUiScale`）および安全な `localStorage` 保存／読み込み（`loadUiScale` / `saveUiScale`：ストレージ不可・破損値・未知値でも例外なく `1.0` へフォールバック）を実装し、ヘッダの `文字 100%` ボタンから `--ui-scale` へ即時反映。
- **2D 盤面の重複ポップアップ衝突回避と `1×1` コマ境界収容（`src/ui/TacticalBoard.tsx`, `src/ui/view_helpers.ts`）**：
  - `layoutBoardPopups` を導入し、`2×2` ボスと `1×1` 雑魚が重なるフレームでも `DMG +XX.XXx` ポップアップ同士および他敵の重要バッジ領域（名前・コア・累積 DMG・マーク）との矩形衝突を自動回避して盤面ビューポート内へ退避配置（退避時は細い引き出し線＋アンカー点で発生元敵と視覚的に結線）。
  - `1×1` 敵コマ内のレイアウト密度を見直し、名前・累積 DMG・マークバッジがコマ下端からはみ出さないよう境界内収容するとともに、マーク超過時は `+N` バッジ＋ホバー `<title>` ツールチップへ集約。さらに大サイズ背面／小サイズ前面の描画順と非遮蔽の前面選択・ホバー輪郭リングにより重複敵の判別性とクリック性を確保。
- **タイムラインの 2 段ピン配置・目盛り間隔の倍率連動（`src/ui/TimelinePane.tsx`, `src/ui/view_helpers.ts`）**：
  - `layoutTimelinePins` の推定ラベル幅（`estimatePinTextWidthPx`）・トラック高・スティッキーヘッダ幅（`getTimelineHeaderWidth`）・ルーラー目盛り間隔（`chooseTickSteps`）を拡大後フォントと `uiScale` に連動させ、全ズーム帯・全倍率で `mm:ss.mm` 目盛り接触とピン重なりを防止（UI 倍率変更時も現在のズーム位置を保持）。
- **単体テスト追加・同期（`tests/ui/board_layout.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - UI 表示倍率循環と破損／例外ストレージフォールバック、`layoutBoardPopups` の重複敵衝突回避・ビューポートクランプ、および UI 倍率連動の `layoutTimelinePins` / `chooseTickSteps` を検証するテストを追加（全 10 ファイル・46 テスト合格）。

---

## v0.4.0 — 実機準拠 `mm:ss.mm` 時刻統一・5 行盤面＆視認性改善・ダメージ台帳（`DamageLedger`）＆ 3 ペイン累積可視化

- **時刻フォーマットの `mm:ss.mm` 厳密統一（`src/engine/time.ts`, 全 UI）**：
  - 整数センチ秒分解（`formatFramesAsClock`）を導入し、浮動小数点丸めによる `01:60.00` 等の不正繰り上がりと負値逸脱を防止した上で、ヘッダ時計・ログ／警告時刻列・タイムライン目盛り＆ツールチップを実機タイマー準拠の `mm:ss.mm` へ統一。
- **盤面の縦 5 行化と視認性改善（`data/stages/black_abyss_yakuzo.yaml`, `src/ui/TacticalBoard.tsx`, `src/ui/TimelinePane.tsx`, `src/ui/view_helpers.ts`）**：
  - サンプルステージ盤面を `8×5`（`rows: 5`, `y = 0..4`）へ更新し、局長位置・出怪口配置を 5 行盤面に整合。
  - 盤面上の味方・局長を円内特化エンブレム＋下部フルネームピル表示へ刷新し、敵名にも動的フォントサイズを導入してキャラ名の途中切れを完全に解消。
  - タイムライン上の近接ピンを水平衝突判定で上下 2 段（`tier 0 / tier 1`）へ自動オフセット配置・極密時はマーカー主体縮退する `layoutTimelinePins` を実装し、ラベル重なりを解消。
- **全ダメージ事前集計エンジン（`src/engine/damage_ledger.ts`）**：
  - `buildDamageLedger(sim, rules, dataset)` により全 `dmg` 着弾イベントを `(abs_f, sub_f, priority, seqOrder)` 順かつ着弾瞬間スナップショット（`pri≤20`）で事前評価し、未索敵対象を除外したヒット台帳とユニークダメージ発生フレーム一覧を構築。
  - `summarizeEnemyDamageAt(ledger, absF, subF)` により敵ごとの累積実効倍率・ヒット数・味方別寄与割合・当フレームヒット一覧・履歴推移を純粋関数で算出。
- **3 ペイン同時ダメージ可視化＆専用スナップ操作（`src/ui/`・`src/App.tsx`）**：
  - タイムライン最上段へ「ダメージ発生 (DMG) サマリレーン」を新設し、味方トラック上のコマンド入力ピンと `DMG` 着弾ピンを色・形状で明確に区別。ダメージピンクリックで該当 F へジャンプ・対象敵選択・`[計算式]` タブ展開を連動。
  - 2D 盤面の各敵コマへ常時表示の累積ダメージバッジと、着弾フレーム時のヒットフラッシュ枠＆最前面 `DMG +XX.XXx` ポップアップを追加。
  - 右ペイン `[ログ]` へ `DMG` 強調＆実効倍率バッジを追加し、`[計算式]` 上部へ選択敵の累積ダメージ集計パネル・味方別寄与バー・1 クリック履歴ジャンプ一覧を新設。
  - ヘッダへ `[◀ 前DMG]` / `[次DMG ▶]` ボタンおよび非競合ショートカット（`Shift+W/S`, `Shift+↑/↓`, `K/J`）を追加。
- **単体テスト拡張（`tests/engine/damage_ledger.test.ts` ほか）**：
  - `DamageLedger` の単発倍率・単調増加・味方寄与 100% 整合・0F ゼロ安全返却・未索敵除外、`mm:ss.mm` 繰り上がり境界、`8×5` 盤面境界、ダメージフレームスナップ、および 2 段ピン配置のテストを追加・同期（全 9 ファイル・40 テスト合格）。

---

## v0.3.0 — 3 ペイン実戦 Web UI・敵タップ連動計算式インスペクタ・15fps タイムライン・左手完結ショートカット

- **純粋 UI コントローラ＆ローカル YAML 安全読込（`src/ui/playback.ts`, `shortcuts.ts`, `yaml_upload.ts`, `view_helpers.ts`, `version.ts`）**：
  - 15fps・`sub_f` 時間停止フレーム対応のコマ送り／15F ジャンプ／前後イベントスナップ／境界クランプ、時間表記循環、および `package.json` からのバージョン自動同期を実装。
  - `input` / `textarea` / `select` / `contentEditable` フォーカス保護付きの左手完結ショートカットマッピング（`Space`, `A/D`, `Q/E`, `W/S`, `R`, `M`, `T`, `Z/X`, `1/2/3` および矢印・補助キー）を実装。
  - ローカル YAML（チャート／ステージ／編成／マスタ）の種別自動判定・同 ID 上書きマージ・`safety_guard` 検証とエラー整形を実装し、`src/data/loader.ts` へバンドル原文マップ取得補助 `getBundledRawFiles` を追加。
- **3 ペイン動的フルハイト SPA（`src/ui/HeaderBar.tsx`, `TacticalBoard.tsx`, `InspectorPane.tsx`, `FormulaInspector.tsx`, `TimelinePane.tsx`, `ErrorPanel.tsx`, `styles.css`, `src/App.tsx`）**：
  - **上部ヘッダ**：チャート切替（既定 `yakuzo_sample`）、残り時間大表示＋時停 `sub_f` アクセント強調、15fps `requestAnimationFrame` 再生制御、移動ログフィルタ、3 段階解像度切替（`1: かんたんフロー` / `2: バフ帯` / `3: 15fps詳細`）、ドラッグ＆ドロップ／ファイル選択によるローカル YAML 読込と初期データリセットを実装。
  - **左ペイン（2D タクティカル盤面 SVG）**：公式アセット非使用でグリッド・力場オーバーレイ・発動／着弾矢印・効果範囲ハイライト・味方・複数マス占有敵（未索敵半透明、コア状態・マークスタックバッジ）を描画。未選択時は供給ラインを隠しつつ、敵／味方タップで供給ライン描画および右ペイン `[計算式]` 展開、乗区カード／内訳ホバーで盤面コマとタイムライントラックを同時発光。
  - **右ペイン（ログ／警告／計算式）**：通常移動（`reposition`）既定非表示・モーキャン（`cancel`）強調ログ、`phase` 別手順カード＆`depends_on` 因果表示（かんたんフロー）、リント警告件数バッジ＆即時ジャンプ、および `DamageBreakdown` 計算式インスペクタ（自動着弾フォーカス・手動技試算・評価時点 `pri≤20`／F 終了時切替・加算希釈 `effectiveGainPct`・`discarded_by_max` 取り消し線・`inactive_condition` 未発動理由）を実装。
  - **下ペイン（15fps タイムライン）**：1F 単位まで拡大可能なホイール／ボタンズーム、ルーラー＆プレイヘッドのドラッグスクラブ、敵・局長・味方レーンの帯／ピン／リントマーカークリックジャンプを実装。
- **UI コントローラ単体テスト（`tests/ui/shortcuts.test.ts`, `tests/ui/playback_and_filters.test.ts`）**：
  - 全ショートカットと編集欄フォーカス保護、1F／`sub_f` 送り・境界クランプ・スナップ、移動ログフィルタ・手順カード、ローカル YAML 構文／参照エラー整形、およびバージョン自動同期を Vitest でロック（全 8 ファイル・36 テスト合格）。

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
