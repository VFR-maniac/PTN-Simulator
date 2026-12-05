# ptn_simulator 設計仕様書（SPEC）

本ドキュメントは `ptn_simulator` 全体のアーキテクチャ憲法、不変条件、および各詳細仕様書・ソースモジュールへの索引を定義します。

---

## 1. 全体アーキテクチャ

`ptn_simulator` は『無期迷途（Path to Nowhere）』の戦術タイムラインを 15fps 単位で解析・可視化する静的 Web アプリケーション（Vite + TypeScript + React）です。

1. **5 層 YAML データ分離**
   - ゲームデータと戦術譜面を以下の 5 層に分離し、すべて `data/` 配下で宣言的に管理します。
     1. `rules`（乗区合成則・ダメージタグ暗黙継承）
     2. `master`（コンビクト定義、汎用刻印、局長権能、モジュール）
     3. `stages`（盤面サイズ、制限時間、敵配置、コア仕様、移動経路）
     4. `rosters`（編成ごとのレベル、枷、専属段階、刻印装備、実測ステ上書き）
     5. `charts`（ステージ・編成参照、初期配置、15fps コマンド列、リント設定）
   - 同梱データは `import.meta.glob('/data/**/*.yaml', { query: '?raw', import: 'default', eager: true })` で静的バンドルし、外部ドラッグ＆ドロップ YAML と同一の検証パイプラインを通過させます。
2. **純粋 TypeScript エンジンと React UI の完全分離**
   - 計算エンジン（`src/engine/`）およびスキーマ・安全弁（`src/schema/`, `src/safety/`）は React・DOM・ブラウザ API に一切依存しない純粋 TypeScript で実装します。
   - 同一の入力データセットに対して常に同一の解析結果を返す決定論的・副作用ゼロの純粋関数設計とします。
3. **完全クライアントサイド・外部通信遮断**
   - 外部 API 呼び出し、テレメトリ送信、外部 CDN からのスクリプト／フォント読み込みは行いません。
   - 公式ゲーム画像・音声アセットは同梱せず、テキスト・特化カラー・自作 SVG で描画します。

---

## 2. コア不変条件（Invariants）

### 2.1. 15fps 整数フレームと 3 層厳密ソート
- すべての時刻・持続時間・硬直時間は **15fps の整数フレーム（1 秒 = 15F）** で保持します。浮動小数点の秒数を内部時刻に用いません。
- すべてのタイムラインイベントは `(abs_f, sub_f, priority)` の 3 要素タプルで厳密ソートします。
  - `abs_f`：ステージ経過フレーム（0 以上の整数）。
  - `sub_f`：時間停止中の内部順序（通常時は `0`、時停中は `1, 2, 3...`）。
  - `priority`：同一 `(abs_f, sub_f)` 内での実行優先度（10 刻みを基本とする：`10`=座標ロック・時停制御、`20`=ダメージ、`30`=コアダメージ・破核、`40`=マーク・バフ・デバフ・フィールド、`50`=召喚・エネルギー）。
- UI のデフォルト時間表記は実機タイマー準拠の **残り時間 `mm:ss.mm`**（整数センチ秒 `Math.max(0, Math.round((frames / fps) * 100))` への変換後に分・秒・センチ秒へ分解）とし、浮動小数点丸めによる `01:60.00` 等の不正繰り上がりを構造的に防止します。秒／時計文字列変換は表示レイヤーの純粋フォーマット関数でのみ行います。

### 2.2. `DamageBreakdown` 根拠ツリー＆信頼度トレーシング契約
- ダメージ試算は最終倍率の数値だけでなく、乗区ごとの算出結果・各発生源エントリ・採用／破棄ステータス（`active` / `discarded_by_max` / `inactive_condition`）・理由・加算希釈後の実質伸び率（`effectiveGainPct`）を構造化した `DamageBreakdown` として返却します。
- 各 `DamageBreakdown`（および `DamageHitRecord`）には、そのイベントの計算結果に直接影響した未実測（`assumed`）・推定（`estimated`）項目のみを厳密に紐付けた `verification` サマリ（`assumedCount`, `estimatedCount`, `totalPendingCount`, `items`）を付与します（最適刻印ファインダー等の高速探索ループでは `skipVerification` / `skipDependencies` により省略可能）。無関係な味方・未発動スキル・未対象敵・Lv1/Lv90 ユニットの中間補間を水増し計上してはなりません。
- 敵防御値や最大 HP が未解析（`null`）の場合はエラーにせず、`mode: 'multiplier_only'`（実効倍率モード）へ安全にフォールバックします。

### 2.3. 安全弁ポリシー（Strict Rejection vs Graceful Fallback）
- 外部・内蔵を問わずすべての YAML 入力は `src/safety/safety_guard.ts` による境界検証を通過しなければなりません。
- **厳格棄却（Strict Rejection）**：ファイルサイズ上限超過、YAML 構文エラー、Zod スキーマ違反、未定義 ID 参照（`stage_id` / `roster_id` / `convict_id` / `action_id` 等）、盤面範囲外座標、`depends_on` の循環参照、`has_core: false` かつ `initial_state !== 'none'` などの論理矛盾は、ファイル名・フィールドパス・具体的原因を付与して即時棄却します。
- **動的コード実行の禁止**：条件式や計算式の評価において `eval()` や `new Function()` を一切使用しません。
- **優雅なフォールバック（Graceful Fallback）**：未解析の敵ステータス（`stats.hp / def / mdf: null`）や未入力の図鑑プロフィール項目（`profile.height_cm: null` 等）は正常値として許容します。

### 2.4. スキーマの将来拡張性維持
- `src/schema/` には基本機能だけでなく、Event Bus リスナー、再構築差分パッチ、1D パス積分・距離依存飛翔体・X 軸スキャン着弾、ステ変換、スキルクリティカル解放、召喚物継承、エネルギー 4 系統、図鑑プロフィールといった将来機能向けの受け皿フィールドをあらかじめ保持します。既存フィールドの無断削減は禁止します。

### 2.5. 多言語対応（i18n）不変条件（方式A：インライン辞書＋UI辞書集約）
- 5 層 YAML の人間向け表示テキストフィールドはすべて `LocalizedText`（従来の非空単一文字列 `string` または 1 つ以上の非空言語コードエントリを持つマップ `{ ja, en, zh?, ko?, ... }`）として定義し、単一文字列のみの既存 YAML との 100% 後方互換を保ちます。
- 翻訳解決（`src/i18n/resolve.ts`）および正本辞書（`src/i18n/locales/{ja,en}.ts`）は React/DOM 非依存の純粋 TypeScript として実装し、計算エンジン（`src/engine/`）および安全弁（`src/safety/`）からは React 層（`LocaleContext.tsx`）を一切参照しません。
- 言語切替（`ja` ⇔ `en`）は表示文言・理由文・ラベルのみを切り替え、15fps イベント順・ダメージ実効倍率・乗区採用/破棄ステータス・リント診断コードといった計算結果には一切影響を与えません。

---

## 3. モジュール索引

| パス | 責務 |
| :--- | :--- |
| `src/i18n/types.ts` / `resolve.ts` / `index.ts` | React/DOM 非依存の純粋 i18n コア（`Locale`・`LocalizedText` 型、`resolveLocalizedText`、`translate` 補間、`resolveMarkLabel`、`cycleLocale` / `normalizeLocale` / `loadLocale` / `saveLocale`） |
| `src/i18n/locales/ja.ts` / `en.ts` | 全 UI・エンジン・安全弁メッセージの正本辞書（`Record<MessageKey, string>` によるコンパイル時 1:1 キー完全一致保証） |
| `src/i18n/LocaleContext.tsx` | React 向け薄いロケールコンテキスト（`LocaleProvider` / `useLocale`、`localStorage` 永続化、`document.documentElement.lang` 同期） |
| `src/schema/common.ts` | `LocalizedTextSchema`、統一信頼度・未検証エントリスキーマ（`VerificationStatusSchema`, `VerificationCategorySchema`, `PendingVerificationSchema`, `PendingVerificationListSchema`、`periodic_dot_ids` スコープ含む）、汎用周期 DoT スキーマ（`PeriodicDotSpecSchema`）、枷数値増減 `ShackleDeltaModifierSchema`、座標・サイズ・特化・レアリティ・合成則・`CritEvalModeSchema`（`expected` / `guaranteed` / `all_crit`）・`ActionCategorySchema`・`SkillSlot`・`cross` を含む範囲種別・タイミング・アクション/ダメージ効果の `can_crit` / `guaranteed_crit`・Lv別コスト（`cost_by_level`）／枷連動コスト＆チャージ増減（`cost_shackle_modifiers` / `max_charges_shackle_modifiers`）／移動伴う必殺（`moves_to_target`）／チャージ数（`max_charges`）／Lv別＆枷連動味方EG供給＆溢れ放出（`energy`効果）受け皿付き効果プリミティブ＆`stack.add_stacks`・`swap_white_stats`・`stat_transfer`（`source: 'target_unit' | 'caster'`, `stat_basis` に `crit_dmg_total` 含む, `ratio_by_level`, `flat_bonus` / `flat_bonus_by_level`）・状態連動増幅 `amplifiers`・上限キャップ `value_cap`・`state_tags`・自傷／吸血／溢れ回復変換（`hp_drain_pct_per_sec` / `lifesteal_rate` / `overflow_heal_to_atk_ratio*` / `cap_caster_atk_ratio*` / `overflow_heal_persist_min_shackle`）・スキルクリ解放（`enable_skill_crit` / `crit_enabled_categories` / `enable_crit_filter`）・確定クリ（`guaranteed_crit`）・超過クリ率→クリダメ変換（`overflow_crit_rate_to_crit_dmg_ratio` / `cap`）対応モディファイア・条件・`POTESTAS_CAST` / `CRIT_HIT` 含むイベントリスナー等の共通 Zod スキーマ |
| `src/schema/rules.ts` | `data/rules/rules.yaml` 用スキーマ（FPS・乗区および `applies_to_multiplier: false` / `value_unit` 対応の攻防ステータス専用バケット・任意 `mark_labels` 多言語マーク辞書・任意 `periodic_dots` ルール共通周期 DoT 定義・ダメージタグ暗黙継承） |
| `src/schema/convict.ts` | `data/master/convicts/*.yaml` 用スキーマ（収録 18 コンビクト［S級8＋スターター9＋汎用B級ラビリンス］：基本情報・短縮/構造化両対応 `code`・2 軸リソース定義 `ult_resource` / `secondary_resources`・`max_energy` / `max_charges` / `cost_shackle_modifiers` / `max_charges_shackle_modifiers` / `passive_energy_regen_per_sec` / `energy_gain_on_normal_attack` / `initial_energy` / `overlimit_gain_per_sec`・完全データ駆動開幕リソースボーナス `opening_resource_bonuses`（自身/局長 EG）・コア破壊時エネルギーリチャージ `core_break_energy_refund`・データ駆動エネルギー回復速度アップ `energy_recovery_bonuses`（常時・法陣切替・`on_potestas` 時限発動）・必殺エネルギー返還ギミック `ult_energy_refund`・溢れ EG 収集貯蔵プール `overflow_energy_collector`・単一移動トークン型バフ `mobile_tokens`（離脱後残余持続 `linger_on_leave_f`）・複数所持上限付き永続状態マーカー `state_markers`（`max_bearers`＋枷増減・FIFO 最古置換・開幕隣接最高 ATK 自動付与・再付与昇格・後方移動消去・専属一括昇格＆終了時一括消去・自傷 HP 閾値トリガー＋ `resolveEffectiveStateMarkerMaxBearers`）・開幕召喚ロック窓 `opening_summon_guard` および適性メタ `ignores_attack_speed` / `no_normal_attack` ＋純粋ヘルパ `usesStandardEnergy` / `usesResource` / `resolveActionCostResource` / `resolvePassiveEnergyRegenPerSec` / `resolveEffectiveUltCost` / `resolveEffectiveMaxCharges`・アクションの `max_uses` / `cooldown_f` / `cost_resource` / `cost_by_level` / `moves_to_target`・汎用周期 DoT 定義 `periodic_dots`・図鑑プロフィール・Lv1/Lv90 基礎ステ器 `base_stats`＆`base_stats_lv90`・コンビクト固有服従度上限 `compliance_max_pct`＆昇順増分報酬配列 `compliance_bonuses`＋ `getConvictComplianceMaxPct`・フレーム精度区分 `frame_accuracy`＆`frame_notes`・専属・パッシブ・アクション・リスナー・再構築） |
| `src/schema/master.ts` | 汎用刻印（`crimebrands.yaml`：グローバル版実装済み全 104 刻印収録・`rarity`・部位最大強化ステータス `slot_stats`・開幕エネルギー加算 `opening_energy_gain`・セット常時回能速度加算 `energy_recovery_rate_bonus`・限界突破値累計トリガー `overlimit_energy_trigger`［`scope: 'team' | 'self'` 既定 `'team'`］・オプショナル `scope` / `unique_in_team` / `max_copies` / `role_tags` および宣言的イベント起動型トリガー `CrimebrandTriggerSpec`［`on_normal_attack` / `on_damage_dealt` 含む］対応）・局長権能（`chief_potestas.yaml`：グローバル版全 8 種収録・`delay_f` 対応）・モジュール（`modules.yaml`）用スキーマ |
| `src/schema/stage.ts` | `data/stages/*.yaml` 用スキーマ（盤面・タイル属性 `BoardTileType`［`'normal' | 'blocked' | 'ally_blocked'`］＆ `blocked_tiles` / `ally_blocked_tiles`＋範囲外・重複・矛盾 Zod 検証＋単一ソース純粋ヘルパ `isStageTileInBounds` / `getBoardTileType` / `canAllyOccupyTile` / `canEnemyOccupyTile`・任意 `waves` 定義・`wave_id` 付き敵インスタンス・`footprint` 任意 WxH・巨大ボス味方重なり許可 `allow_ally_overlap`・コア露出イベント・移動キーフレーム） |
| `src/schema/roster_chart.ts` | `data/rosters/*.yaml` および `data/charts/*.yaml` 用スキーマ（育成スナップショット `owner_id` 在庫プール識別子＋純粋ヘルパ `resolveRosterUnitOwnerId` / `isAssistRosterUnit`、`level: 1..90` / `overflow_level?: 0..3`（眼目の鍵・緑値） / `compliance_pct?: 0..200`（省略時各キャラ MAX：通常 `100`・ヘラ `200`、旧 `compliance_atk_bonus` / `compliance_atk` / `compliance` 後方互換維持） / `reforge_atk_bonus?: 0..300`（白値加算） / `shackle: 0..5` / `ecb_level: 0..3` / `skills: 1..10` 4枠・任意 `chief_potestas` 装備権能・戦術譜面コマンド・任意 `enemy_defeats` / `wave_clears` 撃破宣言） |
| `src/schema/breakdown.ts` | 計算エンジン出力契約（`DependencyTrace`, `BucketEntryTrace`, `BucketTrace`, `AppliedSlotStatEntry`, `AppliedStatModifierEntry`, `DamageStatContext`, `AppliedCritSourceEntry`, `DamageCritContext`, `VerificationItem`, `DamageVerificationSummary`, `DamageBreakdown`） |
| `src/schema/index.ts` | 全スキーマおよび推論 TypeScript 型の統合エクスポート（バレル） |
| `src/safety/safety_guard.ts` | サイズ上限・YAML パース・Zod 検証フォーマット・クロスリファレンス検証（`roster.chief_potestas`、刻印重複＆スロット I/II/III 競合 `CRIMEBRAND_SLOT_CONFLICT`、盤面タイル重複・矛盾＆局長マスと岩の重複 `TILE_CONFLICT`、構造化刻印トリガー内モディファイアの乗区参照、`waves` ID/order 重複、`wave_id` / `enemy_defeats` / `wave_clears` / `selected_buffs` / `selected_modules` 含む）・盤面境界検証・DAG 循環検出・論理矛盾検証（`locale` 対応エラー） |
| `src/data/loader.ts` | `import.meta.glob` によるバンドル YAML 原文取得・一括読込および `safety_guard` 経由の統合データセット構築 |
| `src/engine/time.ts` | 15fps 整数フレーム基準の `mm:ss.mm` 残り時間／経過時間フォーマット（整数センチ秒分解）および `(abs_f, sub_f, priority, seqOrder)` 厳密比較 |
| `src/engine/expr.ts` | `eval` / `new Function` 不使用のホワイトリスト型式評価器（トークナイザ・再帰下降パーサ・AST メモ化キャッシュ・安全評価器・空間距離ヘルパ `manhattan_dist` / `chebyshev_dist` / `is_within_3x3` / `is_within_manhattan` / `is_in_front_of`・バフ層数参照 `buff_stacks`・プロトタイプ汚染遮断・AST 依存参照抽出） |
| `src/engine/waves.ts` | 動的 Wave 開始・全滅湧き早め／タイマー満了移行・理論最速湧きロス算出・敵の Wave 相対フレーム解決（`resolveStageWaves`, `resolveEnemyAbsoluteTimings`, `getCurrentWaveAt`） |
| `src/engine/timeline.ts` | 5層データからの 15fps 離散イベント展開（リソース不足コマンドの完全不発＆固定点因果連鎖収束・`rejectedCommands` 構造化返却・`resourceAnalysis` キャッシュ統合、`wave_start` / `enemy_defeat` / `energy_gain` 含む、局長権能 `+3F` 遅延着弾＆発動時座標ロック判定、`overlimit` 任意消費 EG `potestas_spend_eg` 連動＆味方 `chief_energy` 必殺発動時の【深層狂瞳】自動付与、移動伴う必殺 `moves_to_target` の不可分スワップ対応 `unit_move` 発行、実命中敵 `hitEnemyIds` 刻印、`POTESTAS_CAST` コンビクト EventBus リスナー発火、単一移動トークン型バフ `mobile_tokens` の初期付与・移行・離脱後残余持続／即終了展開、複数所持上限付き永続状態マーカー `state_markers` の開幕隣接自動付与・最古置換・再付与昇格・後方移動消去・専属一括昇格＆終了時一括消去、開幕召喚ロック窓 `opening_summon_guard` のキャンセル判定と `cancelledOpeningSummons` 記録、イベント起動型刻印トリガー、汎用データ駆動 Periodic DoT 周期ティック自動生成、`fixed` / `axis_scan` / `distance` / `override_hit_f`、`max_seq`、`requires`、ブレイク・失効スケジュール、発生元メタデータ刻印、および対象編成時の `hp_tracker` 統合） |
| `src/engine/hp_tracker.ts` | 15fps 決定論的「味方 HP・自傷消費・吸血・溢れ回復（`overflowHeal`）→ 固定 ATK 変換」トラッカー純粋モジュール（`hasHpTrackerMechanics` による非対象編成ゼロコスト高速スキップ、`0F` `currentHp = maxHp` 初期化、毎フレーム自傷＆最低 `1 HP` 止め・15fps 端数繰越によるしきい値到達トリガー［術者 EG `+1` ＆対象味方スタックバフ］、ダメージヒットごとの逐次吸血回復＆溢れ回復 ATK 変換＆ヒット単位 pre-hit 記録による循環ループ・同一フレーム逆流ゼロ保証） |
| `src/engine/state.ts` | 任意の `(abs_f, sub_f)`・優先度上限・`locale` に対する決定的スナップショット `getStateAt` 算出（同フレーム2人スワップ不可分解決・直近移動味方・権能/必殺/撃破回数・特化種類数・単一移動トークン所持者マップ `mobileTokenBearers`＆離脱後残余メタ `ActiveBuffInstance.mobileTokenId / isTokenLinger`・複数状態マーカー保持者マップ `stateMarkerBearers`＆昇格状態マップ `stateMarkerPromotedBearers`・味方 HP／自傷／溢れ回復スナップショット `AllySnapshot.hpState`・限界突破【深層狂瞳】バフスナップショット `overlimitBuff`・`stat_transfer` 対象／術者参照および白値入替スナップショット保持・強制終了 `force` 付き `buff_expire`・期限切れバフ履歴・敵の `waveId`・`defeated`・`defeatedAtF` および由来メタデータ保持） |
| `src/engine/resources.ts` | リソース不足時の完全実機準拠「非消費（現在値維持・0 蒸発廃止）＋不発記録（`rejectedCommands`）」、複数チャージ必殺（`max_charges`・`cost_by_level`・枷連動 `cost_shackle_modifiers` / `max_charges_shackle_modifiers`・`chargesAvailable`）・攻撃回復型（`passive_energy_regen_per_sec: 0` で回能速度バフ下も自然回復 0 維持＋通常攻撃実命中 `energy_gain_on_normal_attack`）・コア破壊時エネルギーリチャージ（`core_break_energy_refund`：ブレイク敵 1 体ごとに `full_charge` / `fixed` を即時加算し複数体同時ブレイクで最大チャージ満タン到達）・完全データ駆動開幕自身/局長 EG（`opening_resource_bonuses`、旧ハードコード全廃）・専属必殺の使用回数・CT 管理、局長 EG＆限界突破共有プール・開幕エネルギー刻印・『晴れ空の霧』、動的エネルギー回復速度合算（`on_potestas` 時限回能バフ含む）、遅延味方 EG 供給（Lv 連動＋枷ボーナス＋非通常 EG 除外）＆溢れ EG 収集貯蔵プール（`overflow_energy_collector`：1 秒上限・変換率・貯蔵上限・必殺時一括放出・開幕召喚キャンセル連動停止）、霽川専属【活性化-人印】必殺エネルギー返還、およびキャラ別リソース収支の純粋解析（`analyzeBattleResources` / `computeBattleResources` / `getResourceSnapshotAt`） |
| `src/engine/lint.ts` | 操作ロック・空切替・索敵・破核・マーク漏れ・撃破済み敵着弾・出現前撃破矛盾・専属未開放発動・局長権能空振り／別味方誤爆・在庫プール単位の 1 セット限定刻印上限超過・アクション使用回数超過・アクション CT 違反・局長／味方リソース不足見込み・盤面タイル属性侵入違反（味方／局長／敵）・開幕召喚キャンセル（`OPENING_SUMMON_CANCELLED`）の全 19 種リント診断（`locale` 対応メッセージ） |
| `src/engine/stats.ts` | Lv1〜90 基礎ステータス成長補間（`interpolateBaseStat`・区分線形＋昇格ジャンプ・境界厳密一致）・コンビクト固有服従度 4 ステ白値解決（`resolveComplianceBonus`：省略時各キャラ MAX［通常 `100%`・ヘラ `200%`］、`0%` 全ゼロ、旧 `compliance_atk_bonus` / `compliance_atk` 後方互換フォールバック）・白値と緑値の厳密分離（`resolveConvictEffectiveBaseStats`：服従度 4 ステ白値加算および離塵【破禁】等の `swapWhiteStats` 白値入替対応、眼目の鍵 `OVERFLOW_STAT_BONUS_TABLE = [0, 0.03, 0.06, 0.10]` は Lv90 のみ緑値加算・白値不混入）・装着刻印 `slot_stats` 集計＆バケット解決（`collectEquippedCrimebrandSlotStats`, `resolveSlotStatTargetBucket`） |
| `src/engine/verification.ts` | データ信頼度＆未検証（仮置き・推定）レジストリ純粋モジュール（`collectGlobalPendingVerifications` 全マスタ重複排除カタログ収集＋組み込み中間レベル補間ルール、`traceDamageVerification` ダメージ計算項別厳密依存トレース、`analyzeChartVerifications` チャート影響中 `activeItems`［`resourceAnalysis` の後出し返還／『晴れ空の霧』実発火連携含む・`import type` 循環依存ゼロ］対全データ `globalItems` 分離集計、`formatVerificationReportTemplate` 日英 Markdown 実測報告テンプレート生成） |
| `src/engine/breakdown.ts` | 乗区合成・タグ暗黙継承・MAX 参照破棄・加算希釈伸び率・眼目の鍵（緑値）の `atk_pct` 乗区加算希釈・刻印部位 `slot_stats` 合算（`DamageEvalOptions`、`crit_rate`/`crit_dmg` 部位ステ含む）・`ignoreCoreBreakEffects` による効果単位の刻印コアブレイク依存無効化・`applies_to_multiplier: false` の攻防ステータス専用バケットおよびクリティカル専用バケット（`crit_rate` / `crit_dmg`）の乗区非干渉ルーティング＆物理／魔法／防御無視の種別隔離・ヒット単位の動的クリティカル計算（基礎 `1.50x`・`base_crit_rate`・`can_crit` 既定則［通常可／スキル・必殺・DoT 不可］・`enable_skill_crit` / `crit_enabled_categories`・`guaranteed_crit`・生値 `rawCritRate` / 判定用 `effectiveCritRate`・100% 超過クリ率→クリダメ変換＆任意キャップ・3 評価モード `expected` / `guaranteed` / `all_crit`・`DamageCritContext`）・装備者実効ステータス純粋解決 `resolveUnitCombatStats`・`stat_transfer`（曜『災祭』等）＆白値入替（離塵【破禁】等）連動・`atk_pct` 二重計上ゼロの攻防減算（凍結マーク MDF `-2%/層` 最大 `-10%` 加算合算・最低保証 5% 保底・仮想敵 DEF/MDF 上書き）による `estimatedDamage` ＆ `statContext`（由来明細 `statModifiersBreakdown` 含む）算出・未発動理由（枷・専属未開放含む）・他味方装備の `team` / `other_allies` 刻印効果＆ `unique_in_team` 重複防止・Lv別倍率解決・式評価コンテキスト公開（`bearer.base_*` / `bearer.effective_*` / `enemy_in_bearer_diamond` 含む）・未解析防御フォールバック・依存トレース紐付けを含む `DamageBreakdown` 算出（撃破退場済み敵を単体対象判定から除外、`locale` 対応） |
| `src/engine/damage_ledger.ts` | 全ダメージ着弾イベントの事前評価台帳（`buildDamageLedger`：`DamageEvalOptions` / `critMode` 対応・未出現／未索敵／撃破退場済み敵を除外・`estimatedDamage` 格納）・厳密クリティカル確率集計（`summarizeCritProbabilities` / `CritProbabilitySummary`：`allCritProbability`・`expectedAllCritAttempts`・`allMissProbability`・`minCritRateHit`、`repeatCount` 厳密冪乗対応）および任意時点の敵別累積実効倍率＆推定実ダメージ・味方寄与・当 F ヒット集計（`summarizeEnemyDamageAt`） |
| `src/engine/causal_graph.ts` | 選択中／試算中ヒットの依存因果グラフ＆ニアミス検出（`same_frame_after_hit` / `upcoming_after_hit` / `expired_before_hit` / `never_triggered`）純粋ビルダー（`buildBreakdownCausalTimeline`、`locale` 対応） |
| `src/engine/crimebrand_finder.ts` | 最適刻印ファインダー純粋エンジン（3枠 I/II/III 合法パズル組み合わせ生成・2 軸リソース＆キャラ適性フィルタによる無効通常 EG／攻速／通常攻撃起点刻印の除外・効果単位のコアブレイク前提除外 `excludeCoreBreakEffects`［`classifyCrimebrandCoreBreakDependency`: `core_break_only` 除外／`hybrid` 保持＆非ブレイク効果のみ正当評価］・4 属性ダメージフィルタ `damageTypeFilter`［`classifyCrimebrandDamageAffinity`: 事前枝刈り前段で他属性専用刻印を除外］・フレーム動的クリティカル評価 `critMode` ＆全クリ時の最低全クリ達成確率足切りフィルタ `minAllCritProbability`［全候補足切り時の安全な空配列＋`emptyReason` 返却、純クリ率刻印の折りたたみ保護、候補別 `allCritProbability` / `allMissProbability` / `minHitCritRate` 出力］・増分ゼロ余り枠の最小コア代表集約 `freeSlots` ＆標準競技順位 `1, 1, 3...`・未発火条件付き刻印の発動仮定モード `assumeConditionalTriggers`［API 既定 `false`］＆要操作明細 `assumedRequirements`・OFF 時ポテンシャル参考枠 `conditionalPotentials`・評価指標 `scoreMetric: 'multiplier' | 'estimated_damage'` ＆ `includeCrimebrandSlotStats` ＆仮想敵 DEF/MDF 対応・減防／貫通／固定ATK／装備者MDFシナジー刻印の事前枝刈り対応・レアリティ絞り込み `allowedRarities`・未所持刻印除外 `excludeCrimebrandIds`・在庫プール（`owner_id`）連動の 1 セット限定刻印グレーアウト保持 `enforceCopyLimit` と他味方装着除外の整合＆現行ベースライン比較維持・事前枝刈り `generateValidCrimebrandLoadouts`、単発／チャート全体・本人／チーム全体／指定アタッカー評価ランキング・中立タイムライン一次イベント有無判定＋トリガー刻印サブセット単位のスナップショットキャッシュによる高速化＆補助刻印参考抽出 `findOptimalCrimebrands`、`locale` 対応） |
| `src/engine/index.ts` | 計算エンジン公開 API の統合エクスポート |
| `src/ui/playback.ts` / `shortcuts.ts` / `transient_warning.ts` / `chart_editor.ts` / `roster_editor.ts` / `stage_editor.ts` / `ownership_store.ts` / `verification_ui.ts` / `easy_replay_feed.ts` / `board_hud.ts` / `useChartEditor.ts` / `useStageEditor.ts` / `yaml_upload.ts` / `view_helpers.ts` | 15fps・`sub_f` 再生制御、イベント／DMG発生 F スナップ、左手完結ショートカット＆モーダル表示時抑止（`isModalOpen`）・編集 Undo/Redo・`F` キー局長権能解決、リソース不足不発の一時警告生成・重複抑止・修飾キー除く任意キー非阻害消去判定（`transient_warning.ts`）、React/DOM 非依存の純粋 Draft Chart・Undo/Redo・盤面占有解決＆タイル属性移動ガード＆不可分スワップ移動＆スキル発動ヘルパ（`chart_editor.ts`）、純粋 Draft Roster・Undo/Redo・最大 6 名追加／入替／削除・助戦在庫プール切替・服従度／眼目の鍵／刻印スロット管理・Roster YAML シリアライザ（`roster_editor.ts`）、純粋 Draft Stage・Undo/Redo・盤面タイルペイント 5 種（`normal` / `blocked` / `ally_blocked` / `spawn` / `chief`、相互排他・`chief_pos` 保護・`(y, x)` 決定論的整列・連続ドラッグ 1 Undo）・敵ユニット CRUD ＆スペック／コア露出スケジュール／フットプリント境界クランプ・敵移動パス（`path` キーフレーム CRUD・昇順重複防止・`spawn.pos` 同期・岩衝突判定）・Wave 定義 CRUD（`clear_or_timeout` / `clear_only` トリガー・順序入替・削除時敵参照クリーンアップ）・8×5 白紙ステージ生成＆メタ編集・非破壊チャート整合（`reconcileChartForStage`）・Stage YAML ラウンドトリップシリアライザ（`stage_editor.ts`）、純粋所持管理ストア（`ownership_store.ts`）、純粋データ検証 UI コントローラ（`verification_ui.ts`）、高密度「かんたんリプレイ」アクションストリップ整形（`easy_replay_feed.ts`）、純粋データ駆動 2D 盤面オンユニット＆局長権能 2 モード HUD（限界突破左上部分弧ジオメトリ・盤面寄り配置座標算出含む）／折りたたみリソース要約算出（`board_hud.ts`）、統合チャート／編成編集フック（`useChartEditor.ts`）および独立ステージ編集フック（`useStageEditor.ts`）、ローカル YAML 差分読込（単体 Stage YAML 読込時 `preferredStageId` 返却含む）・エラー整形、ログ・タイムライン・盤面視覚メタデータおよび非衝突座標算出ヘルパ（`view_helpers.ts`） |
| `src/ui/TooltipLayer.tsx` / `TransientWarningBanner.tsx` / `HeaderBar.tsx` / `VerificationModal.tsx` / `BoardActionDock.tsx` / `TacticalBoard.tsx` / `InspectorPane.tsx` / `ResourceHudStrip.tsx` / `CommandEditorPane.tsx` / `RosterEditorPane.tsx` / `StageEditorPane.tsx` / `StageWaveEditorSection.tsx` / `StageEnemyPathSection.tsx` / `CrimebrandFinderPane.tsx` / `FormulaInspector.tsx` / `BreakdownCausalTimeline.tsx` / `TimelinePane.tsx` / `ErrorPanel.tsx` | 100vh 3 ペイン動的フルハイト SPA コンポーネント群（既定：左インスペクタ 45% / 右 2D 盤面 55%、ヘッダ `[⇄ 左右入替]` トグル＆`localStorage` 永続化対応、`--ui-scale` 連動の共通カスタムツールチップ基盤、0px レイアウトシフト＆ログ非残存・任意キー＆クリック即時消去の一時警告バナー `TransientWarningBanner.tsx`、固定高さ編集サブツールバーによる編集モード ON/OFF 0px レイアウト不変・スキルUI方式切替＆Undo/Redo/YAML出力・クリック可能データ信頼度バッジ・UI 表示倍率＆`JA/EN` 言語切替ヘッダ、2 タブ構成『データ検証状況 ＆ 情報募集中』モーダル、固定高さの下部アクションドック（`dock` 時閲覧／編集共通常時予約）、固定高さヘッダ／フッタ＆オーバーレイ層による左右どちらでも 0px レイアウト不変 2D 盤面 SVG・味方オンユニット常時リソース HUD（頭上 EG 1チャージ単位進捗横バー＋右側チャージ完了スパークアイコン［1〜3個個別点灯・4個以上×N集約］・直下分離溢れ貯蔵、左隣サークルゲージ／最大 90 対応スタック数バッジ、上側トークン・形態／法陣チップ）・閲覧／編集共通常時表示の盤面右下寄り大型丸型局長権能 HUD（通常ひし形ドット ⇔ 限界突破左上 8時〜12時部分弧 0〜100 赤橙グラデーション＋右下深層狂瞳スタック＆残り時間リング＋直下 ◆ 数字・編集時 `F` 押下高速発動）・`[ステージ]` 連動クリック＆ドラッグ連続タイルペイント＆敵フットプリント境界プレビュー付き配置指定＆選択敵移動パス折れ線矢印・番号ドット・連続クリック経由地追加・味方直接 D&D 移動＆スワップ・キャラ横スキルポップアップ／下ドック切替・かんたんリプレイ連動ホバー／ピン留めライブハイライト層・オートホールド＆自動再開・盤面クリック座標ピックアップ、6 タブ折り返し保護＆上部既定折りたたみ省スペースリソース詳細ストリップ（居座り不足バッジ廃止）付きインスペクタ（ログ［高密度かんたんリプレイストリップ含む］ / 警告 / 計算式 / 編集 / 編成 / ステージ）、盤面アクティブキャラ同期＆`overlimit` 消費局長 EG 指定付き `[編集]` タブ、2 連サブビュー切替（編成パラメータ ⇔ 最適刻印検索）付き `[編成]` タブ、ステージ切替＆白紙新規作成・基本メタ編集・盤面タイルペイント・Wave ＆ トリガー設定（`StageWaveEditorSection.tsx`）・敵ユニット CRUD ＆移動パス編集（`StageEnemyPathSection.tsx`）＆ Stage YAML 出力付き `[ステージ]` タブ、常時信頼度バッジ・折りたたみ仮置き内訳＆依存因果ミニタイムライン統合計算式インスペクタ、仮置きマーク付き DMG ピン・不発コマンド破線ピン＆1F ドラッグライブ編集付き 15fps タイムライン、エラー可視化） |
| `src/ui/version.ts` / `types.ts` / `styles.css` | `package.json` バージョン自動同期、UI 共通型、`--ui-scale` 比例スケーリング高コントラストダークテーマ CSS |
| `src/App.tsx` / `src/main.tsx` | 3 ペイン UI のルートオーケストレータ（`LocaleProvider` ラップ、`requestAnimationFrame` 再生ループ、`hoveredCommandId` 3 ペイン横断因果ハイライト、キーボードリスナー、ドラッグ＆ドロップ読込） |
| `vite.config.ts` | Vite / Vitest 統合設定（`base: './'` 静的配信維持、`server` / `preview` 既定ポート `5732`（`strictPort: false`）、`resolveManualChunk` による `vendor-react` / `vendor-zod` / `vendor-yaml` / `vendor` およびアプリ内部責務別 `app-i18n` / `app-core` / `app-data` / `app-ui-logic`（`board_hud.ts` / `easy_replay_feed.ts` / `stage_editor.ts` / `transient_warning.ts` / `verification_ui.ts` 含む）チャンク分離） |

---

## 4. 詳細仕様書索引

- `docs/specs/data_schema.md`：5 層 YAML スキーマ仕様、将来拡張フィールド契約、境界検証ルール
- `docs/specs/engine_and_ui.md`：15fps タイムライン展開・リント規則・ダメージ内訳算出・3 ペイン Web UI およびショートカット仕様
- `docs/CODING_STYLE.md`：TypeScript strict 規約、モジュール分割方針、テスト構成、セマンティックバージョニング、Linear History コミット規約
- `docs/HISTORY.md`：バージョン単位のマイルストーンおよび設計判断履歴
