# データスキーマおよび境界検証仕様（data_schema）

本ドキュメントは `ptn_simulator` の 5 層 YAML データ構造（`data/`）、Zod スキーマ（`src/schema/`）、および境界検証・安全弁（`src/safety/safety_guard.ts`）の仕様を定義します。

---

## 1. 5 層 YAML ディレクトリ構成

| 層 | 配置パス | 主な責務 |
| :--- | :--- | :--- |
| 1. Rules | `data/rules/rules.yaml` | 基準 FPS（既定 15）、ダメージ乗区定義（`buckets`）、任意マーク表示名辞書（`mark_labels`）、ダメージタグ暗黙継承（`tag_implications`） |
| 2. Master | `data/master/convicts/*.yaml`<br>`data/master/crimebrands.yaml`<br>`data/master/chief_potestas.yaml`<br>`data/master/modules.yaml`<br>`data/master/reforge_ex.yaml` | コンビクト本体・専属・パッシブ・スキル・リスナー・再構築定義、汎用刻印マスタ、局長権能マスタ、ステージ／モード固有モジュールマスタ、汎用 EX（限突鋲地点）カタログマスタ |
| 3. Stages | `data/stages/*.yaml` | 盤面サイズ・進入不可マス・出現マス・局長位置・制限時間・ステージバフ・敵インスタンス（ステータス評価ランク・実数値・コア仕様・移動経路） |
| 4. Rosters | `data/rosters/*.yaml` | 編成ごとの育成スナップショット（レベル・枷・専属段階・服従度・スキル Lv・再構築ノード・装備刻印・実測ステ上書き） |
| 5. Charts | `data/charts/*.yaml` | 対象ステージ＆編成参照、選択バフ・モジュール、初期配置、リント設定、15fps コマンド列および初〜中級者向けガイドメタデータ |

---

## 2. 方式A：`LocalizedText`（YAML 内インライン多言語辞書）仕様

5 層スキーマのすべての**人間向け表示テキストフィールド**は、`src/schema/common.ts` で定義する `LocalizedTextSchema` を採用しています。

### 2.0. 型定義・受容形式・検証ルール
- **単一文字列（従来互換）**：非空文字列（空白のみ不可）。例：`name: レクイエム`。全ロケールでその文字列をそのまま表示します。
- **言語コードマップ（方式A インライン辞書）**：`Record<string, string>` で、すべてのキーが簡易 BCP 47 言語コード形式（`/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/`：例 `ja`, `en`, `zh`, `zh-CN`, `ko`）を満たし、1 件以上のエントリを持ち、すべての値が空白以外の文字を含む非空文字列であること。
  ```yaml
  name:
    ja: 封印崩しの厄像
    en: Seal-Breaker Idol
    # 将来追加例: zh: 破封厄像 / ko: ...
  ```
- **安全弁による厳格棄却**：空文字 `""`、空白のみ `"   "`、空オブジェクト `{}`、空値を含むマップ `{ ja: "" }`、不正キー `{ "123": "bad" }` は Zod 検証（`SCHEMA_VALIDATION_ERROR`）で確実に棄却されます。
- **解決フォールバック順（`resolveLocalizedText`）**：`要求ロケール` → `言語ベース一致（例: en-US -> en）` → `ja` → `en` → `マップ先頭の非空文字列` → `emptyFallback` の順で決定的に解決します。

### 2.0.1. 将来の公式名称・他言語訳への安全な差し替え手順
1. **既存 ID（`id`, `action_id`, `instance_id`, `field_id`, `tag` 等）は変更せず**、表示テキストフィールド（`name`, `label`, `phase`, `memo`, `notes`, `description`, `note`）の値のみを編集します。
2. 単一文字列のフィールドを多言語化する場合は `name: { ja: "<公式JP名>", en: "<公式EN名>" }` へ置き換えるだけで、スキーマ・エンジン・UI 側のコード変更なしに即時反映されます。
3. 新規マークの多言語表示名を追加したい場合は、`data/rules/rules.yaml` の `mark_labels` に `<tag>: { ja: ..., en: ... }` を追記します（未定義タグは組み込み辞書または `_mark` 除去タグ名へフォールバック）。
4. 差し替え後は `npm test` および `npm run build` を実行し、`safety_guard` 検証と全テスト合格を確認します。

---

## 3. 各層スキーマ詳細

### 3.1. Rules（`src/schema/rules.ts`）
- `fps`：正の整数（既定 `15`）。
- `buckets`：乗区・攻防ステータス専用およびクリティカル専用バケット配列。各要素は `id`, `label: LocalizedText`, `combine`（`'sum' | 'mul' | 'max' | 'replace'`）, 任意 `applies_to_multiplier?: boolean`（未指定時 `true`。`false` の場合は `effectiveMultiplier` の乗区積へ単純乗算せず、`DamageStatContext` の攻防減算項［`def_down_pct` / `mdf_down_pct` / `phys_pen_pct` / `magic_pen_pct` / `def_pen_flat` / `mdf_pen_flat` / `atk_flat` / `atk_down_pct` / `def_pct` / `mdf_pct` / `def_flat` / `mdf_flat`］または `DamageCritContext` の動的クリティカル評価［`crit_rate` / `crit_dmg`］へ接続する）, 任意 `value_unit?: 'pct' | 'flat'`（未指定時 `'pct'`）, 任意 `description?: LocalizedText` を持つ。
- `mark_labels`（任意）：`Record<string, LocalizedText>`。マークタグ（例：`freeze_mark`, `burn_mark`）ごとの多言語表示名を YAML 側で宣言的に定義・上書きできる。
- `tag_implications`：ダメージタグの暗黙継承規則。例として `burn -> [magic]`（`default_defense_kind: 'magic'`）、`freeze -> [magic]`、`wind_erosion -> [physical]` を定義する。
- `pending_verifications?`：共通未検証エントリ配列（`PendingVerificationListSchema`）。

### 3.1.5. 統一信頼度＆未検証エントリスキーマ（`src/schema/common.ts`）
- **信頼度レベル（`VerificationStatus`）**：`'verified'`（実機 15fps 録画実測済み・公式確定値）／`'estimated'`（仕様文・大陸実測・補間カーブ等の合理的推定値）／`'assumed'`（未実測の仮置き・情報募集中）。
- **未検証項目カテゴリ（`VerificationCategory`）**：`'frame_timing'`, `'multiplier_or_formula'`, `'base_stat_curve'`, `'enemy_spec'`, `'resource_or_trigger'`, `'other'`。
- **未検証エントリ（`PendingVerificationSchema` / `PendingVerificationListSchema`）**：
  - `id`（対象エンティティ内で一意。`superRefine` により重複 ID を Zod 段階で即時棄却）、`field_path`（YAML 相対パス表記、例：`actions.req_ult2.events[0].timing.offset_f` / `enemies.boss_yakuzo.stats`）、`status`（`'estimated' | 'assumed'`）、`category`、`current_value`（現行の仮置き値）、`summary: LocalizedText`、`how_to_verify: LocalizedText`（実機検証手順ヒント）、任意 `scope?: { skill_ids?, modifier_ids?, enemy_ids?, affects_damage?, affects_timing?, affects_resource? }`。
  - `ConvictSchema`・`CrimebrandSchema`・`ChiefPotestasSchema`・`ModuleSpecSchema`・`StageSchema`・`RulesFileSchema` の各マスタへオプショナル項目 `pending_verifications` として組み込み、既存のイベント別 `confidence: 'measured' | 'cn_verified' | 'assumed'` および `frame_accuracy` と後方互換で共存・自動統合する。

### 3.2. Master — Convicts（`src/schema/convict.ts`）
- **収録コンビクト（計 15 体・グローバル版実装済み仕様準拠）**：
  - **S 級 6 体**：
    - `requiem`（レクイエム / `MBCC-S-REQ`・アーケイン・通常EG 20・必殺1実測 `8F` (`measured_gl`)・必殺4 `24F` ＆楽章空切替・専属『永世の約束』1回）
    - `falulu`（ファルル / `MBCC-S-FAL`・アンブラ・通常EG 24・聖域＆狂熱フォーカス `2400%`・P1 凍結1層毎被スキルダメ `+7.2%` 最大5層 `+36%`・P2 被凍結 `+50%`・2/5枷 ATK `+5%`・第二必殺『注目の的』・大陸 15fps 実測記録）
    - `jichuan`（霽川 / `MBCC-S-124`・カタリシス・通常EG 36＋限界突破値 `6/s`・三才法陣）
    - `lichen`（離塵 / `MBCC-S-396`・エンデュア・霊感値 60・【破禁】白値入替）
    - `celine`（シーリン / `MBCC-S-726`・カタリシス・【書籍】マーク消費・専属3回/450F CT）
    - `yao`（曜 / `MBCC-S-192`・フューリー・通常EG 18・『災祭』味方白値基礎ATK加算＋『堕日』脱手5段）
  - **初期配布スターター 6 体**：
    - `hella`（ヘラ / `MBCC-S-098`・B・フューリー・通常EG 21・自己治癒＋必殺ATK強化＆連打）
    - `hecate`（ヘカテー / `MBCC-S-019`・A・アーケイン・通常EG 30・P2全味方魔法貫通`10%→18%`＋2コア破壊＋専属【悪夢】2ブロック召喚）
    - `emp`（EMP / `MBCC-S-107`・B・レチクル・通常EG 28・深化物理貫通`15%`＋単体高倍率1コア破壊＋撃退ATKスタック）
    - `che`（澈 / `MBCC-S-270`・B・フューリー・通常EG 28・広範囲2コア破壊＋【追跡】＆P1被ダメUP最大5層）
    - `demolia`（デモーリー / `MBCC-S-117`・B・エンデュア・通常EG 35・2ブロック＋自己回復＋専属3ブロック）
    - `kk`（K.K. / `MBCC-S-217`・B・エンデュア・通常EG 25・2ブロック＋必殺DEF強化＆1枷挑発）
  - **任意選択スターター 3 体**：
    - `ariel`（アリエル / `MBCC-S-193`・A・カタリシス・通常EG 35・3×3【微光の域】瞬間範囲回復）
    - `ninety_nine`（ナインティナイン / `MBCC-S-099`・A・フューリー・通常EG 25・必殺ATK強化＋P2連続攻撃与ダメUP＋専属致死回避無敵）
    - `countess_chelsea`（チェルシー伯爵 / `MBCC-S-148`・A・エンデュア・通常EG 40・【シディー】2ブロック召喚＆石化）
- **公開プリセット構成（`data/rosters/`, `data/charts/`）**：
  - 編成 2 種：`yakuzo_requiem6_roster`（短期決戦レクイエム 6 名）、`starter6_roster`（初期配布 6 名・Lv70〜80・B/A 刻印中心）。
  - チャート 3 種：`yakuzo_requiem6_sample`（既定起動・厄像 4×5 6 名バースト）、`starter6_sample`（初期配布 6 名 4 コア破壊入門）、`waves_sample`（3 ウェーブ湧き早め＆ロス検証、`yakuzo_requiem6_roster` 参照）。旧 2 名検証用フィクスチャは本番バンドルから除外し `tests/fixtures/` へ退避管理する。
- **識別・分類ヘッダ**：
  - `id`, `name`, `code?`（構造化 `{ raw, prefix, number }` または短縮文字列 `"MBCC-S-124"` の後方互換ユニオン、`formatConvictCode` で統一整形）, `rarity`（`S | A | B`、既定 `'S'`）, `tendency`（`endura | fury | umbra | reticle | arcane | catalyst`）, `combat_tags`（公式タグ文字列配列）, 任意 `description?: LocalizedText`, `notes?: LocalizedText`。
- **2 軸リソース＆戦闘適性メタ（すべて後方互換オプショナル）**：
  - `ult_resource?: 'energy' | 'm_value' | 'inspiration' | 'chief_energy' | 'mark' | 'none'`（未指定時既定 `'energy'`：必殺技の主消費リソース。通常エネルギー回復・初期エネルギー系刻印が有効なのは `'energy'` のみ）。
  - `secondary_resources?: Array<'m_value' | 'overlimit' | 'inspiration' | 'mark'>`（未指定時既定 `[]`：通常 EG と併用する不朽 M 値・限界突破値等のサブリソース表現用。例：`jichuan` は `ult_resource: energy, secondary_resources: [overlimit]`）。
  - `max_energy?: number`（必殺主リソースの上限値。例：レクイエム `20`・曜 `18`・離塵 `60`・霽川 `36`・ファルル `24`・シーリン `0`）、`initial_energy?: number`（戦闘開始時の基本初期値）、`overlimit_gain_per_sec?: number`（局長権能『限界突破』装備時に毎秒局長共有プールへ供給する限界突破値。例：霽川 `6`）。
  - `ignores_attack_speed?: boolean`（既定 `false`：固定間隔で攻速バフ非依存。例：`lichen`, `requiem`）。
  - `no_normal_attack?: boolean`（既定 `false`：通常攻撃を行わず `on_normal_attack` トリガー不発。例：`lichen`, `requiem`）。
  - `attack_range?: ConcreteAreaSpec`（任意・未指定時は後方互換維持：コンビクトの基本攻撃範囲。`'self_attack_range'` による自己参照はスキーマ段階で拒否。既存レチクル勢 `bianca.yaml` / `emp.yaml` へ標準レチクル前方 3×4 射程 `front_3x4` を設定し、端マス境界は `pending_verifications` に `estimated` として管理）。
  - `base_crit_rate?: number`（非負数値、未指定時既定 `0`：コンビクト基礎クリティカル率）。
  - 純粋ヘルパ `usesStandardEnergy(convict)`（`(convict?.ult_resource ?? 'energy') === 'energy'`）、`usesResource(convict, resource)`（`ult_resource === resource || (secondary_resources ?? []).includes(resource)`）、および `resolveActionCostResource(action, convict)`（`action.cost_resource` 明示優先、未指定時は `ecb` なら `'none'`、それ以外は `convict.ult_resource ?? 'energy'`）を `src/schema/convict.ts` から提供する。
- **図鑑プロフィール（`profile`・全項目任意／不明は `null` 許容）**：
  - `height_cm`, `gender`, `birthplace`, `trait`, `faction`, `birthday`。汎用刻印（例：出身地・身長等の条件参照）の判定データとして利用する。
- **基礎ステータス・コンビクト固有服従度報酬・フレーム精度メタ・専属刻印**：
  - `base_stats`（任意・Lv1〜90 補間および防御減算実ダメージ計算用の正規器）：`lv1: { hp, atk, def, mdf }`, `lv90: { hp, atk, def, mdf }`, `attack_speed`（基礎攻速）, `block`（ブロック数）。
  - `base_stats_lv90`（後方互換維持：`hp`, `atk`, `def`, `mdf`, `block`, `max_energy`）。
  - `compliance_max_pct?: number`（0〜200 の整数、省略時既定 `100`、`getConvictComplianceMaxPct` で解決。ヘラ等の 200% 枠対応コンビクトは `200`）および `compliance_bonuses?: Array<{ pct: number; hp?: number; atk?: number; def?: number; mdf?: number }>`。
    - **記述形式（増分形式 / Incremental）**：ゲーム内の服従度報酬一覧と 1:1 対応させて累計加算の転記ミス・非単調誤記を構造的に防ぐため、各段階到達時に白値へ加算される**増分値**を記述し、エンジン側で `step.pct <= compliance_pct` の全段階を合算する。
    - **Zod バリデーション不変条件**：各要素の `pct` は正の整数かつ厳密昇順（重複・逆順禁止）、さらに `pct <= (compliance_max_pct ?? 100)` であることを `ConvictComplianceBonusesSchema` および `ConvictSchema.superRefine` で厳格検証する。収録全 19 コンビクトへグローバル版実装済みの実データ（未実測のラビリンス 30〜50%・イェレナ 50% ATK は `pending_verifications` へ `estimated` 登録）を整備済み。
  - `frame_accuracy?: 'measured_gl' | 'measured_cn' | 'provisional'`（グローバル実機 15fps 計測済み／大陸検証ベース／暫定フレーム値の 3 区分）、および `frame_notes?: LocalizedText`（フレーム換算根拠・挙動メモ）。
  - `ecb`（`name`, `uses_per_battle`, `action_id`, `effects_by_level`）。`action_id` を指定した場合、同一コンビクトの `actions` に該当 ID が定義されている必要がある。
  - **複数チャージ上限・枷連動コスト＆チャージ増減・攻撃回復型・コア破壊リチャージ・開幕リソースボーナス（完全データ駆動）**：
    - `max_charges?: number`、`cost_shackle_modifiers?: ShackleDeltaModifier[]`（`{ min_shackle, delta }`、例：ラビリンス・EMP・ヘカテー・ヘラ・デモーリー・K.K.・アリエル・ナインティナインの 4 枷 `-3`）、および `max_charges_shackle_modifiers?: ShackleDeltaModifier[]`（例：ファルル 3 枷 `+1`［上限 `24 → 48`］、デモーリー 1 枷 `+1`［上限 `35 → 70` / 4 枷 `32 → 64`］）を定義し、`resolveEffectiveUltCost` / `resolveEffectiveMaxCharges` 単一ソース純粋ヘルパで実効必殺コストと最大チャージ上限 `effectiveUltCost × effectiveMaxCharges` を一貫解決する（レクイエム・L.L.・ラビリンスは無凸 `max_charges: 2`）。
    - `passive_energy_regen_per_sec?: number`（既定 `1`、`0` で自然回復停止。`resolvePassiveEnergyRegenPerSec` で解決し、回能速度バフが掛かっても `0 × rate = 0` を維持しつつ外部即時供給は正常受取）および `energy_gain_on_normal_attack?: number`（既定 `0`、ラビリンスは `1`。`category === 'normal'` かつ非 DoT の実命中時に通常 EG へ加算）。
    - `core_break_energy_refund?: CoreBreakEnergyRefundSpec`（`{ id?, label?, mode: 'full_charge' | 'fixed', amount?, min_shackle?, trigger_scope: 'self_break' | 'any_break', requires? }`）：コア残数が `> 0` から `0` へ遷移してブレイクした敵 1 体ごとに即時リチャージを発火する（例：ラビリンス狂瞳深化『契約終了』は `mode: 'full_charge'`, `trigger_scope: 'self_break'` により 1 体ブレイクで実効必殺コスト 1 回分、2 体同時ブレイクで 2 回分を加算し最大 2 チャージ上限へ満タン回復）。
    - `opening_resource_bonuses?: OpeningResourceBonusSpec[]`（`id`, `label?`, `resource: 'energy' | 'chief_energy'`, `amount`, `requires?`）：枷／特性由来の開幕自身 EG（例：レクイエム・ファルル・曜・霽川・L.L. の 4 枷 `+18`、澈・チェルシー伯爵の 4 枷 `+10`）および開幕局長 EG（例：L.L. 3 枷 `+1`、局長上限クランプ）を完全データ駆動定義する（エンジン側のキャラ ID ハードコードは全廃）。
  - **データ駆動エネルギー回復速度アップ（`energy_recovery_bonuses?: EnergyRecoveryBonusSpec[]`）**：コンビクト固有のエネルギー回復速度加算（狂瞳深化・枷・パッシブ・法陣切替・局長権能トリガー）を宣言的に定義する。`id`, `label: LocalizedText`, `scope`（`'self' | 'team' | 'other_allies'`）, `value`, 任意 `skill_slot` / `values_by_level`（Lv1〜10 配列）, 任意 `deactivated_by_actions` / `reactivated_by_actions` / `permanent_min_shackle`（例：霽川の【人道陣】基礎は他陣切替で解除・4 枷以上で常駐）, `trigger_on`（既定 `'always'` または `'on_potestas'`）, 任意 `duration_f` / `max_stacks` / `refresh_on_add` / `verification_id`（例：L.L. P2『再接続』の局長権能時 120F 回能速度 `+10%..+20%`）, 任意 `requires`。
  - **必殺エネルギー返還ギミック（`ult_energy_refund?: UltEnergyRefundSpec`）**：活性化中の必殺消費リソース返還をデータ駆動定義する。`id`, `label`, `requires`（例：`min_ecb_level: 1`）, `activation_actions`（`{ action_id, offset_f, duration_f, requires? }` の配列。例：霽川は `jichuan_ult_human` および 4 枷時の `jichuan_ult_heaven` / `jichuan_ult_earth`）, 任意 `activation_regen_bonus`（活性化中の時限回能速度加算、例：P1 活性化 150F）, `max_refunds_per_activation`（既定 `1`）, `scale_by_ecb_level`（例：`[0.50, 0.75, 1.00]`）, `target_selector`（`'rear_highest_atk' | 'other_allies' | 'team'`）, `base_target_count` / `bonus_target_count`（例：1 枷で後方最高 ATK 2 名）, `eligible_resources`（既定 `['energy', 'chief_energy']`）, `retroactive_window_f`（後出し猶予フレーム、既定 `6`・`pending_verifications` 連動）, `retroactive_verification_id?`。
  - **溢れエネルギー収集貯蔵プール（`overflow_energy_collector?: OverflowEnergyCollectorSpec`）**：味方の上限超過エネルギーを収集・貯蔵し必殺時に一括放出する汎用定義（例：L.L. 専属『交響曲第14番』）。`id`, `label`, `requires`, `source_scope`（`'team' | 'other_allies' | 'self'`、既定 `'team'`）, `max_collect_per_sec`（例：`3`）, `convert_ratio_by_ecb_level`（例：`[0.20, 0.30, 0.40]`）, `max_storage_by_ecb_level`（例：`[6, 7, 8]`）, `verification_id?`。
  - **単一移動トークン型バフ（`mobile_tokens?: MobileTokenSpec[]`）＆ 開幕召喚ロック窓（`opening_summon_guard?: OpeningSummonGuardSpec`）**：
    - `mobile_tokens`：1 体にのみ付与される移動型トークン（例：L.L.【タマちゃん】）を定義する。`id`（同一コンビクト内重複禁止）, `label`, `opening_summon_id?`, `initial_bearer: 'self' | 'none'`, `transfer_actions`（`{ action_id, offset_f, exclude_self, requires? }`、`safety_guard` で `action_id` 実在検証）, `modifiers`（各モディファイアごとに離脱後残余持続 `linger_on_leave_f` を個別設定可能：例 P1『独異点』`75F`・狂瞳深化『友好関係』`0F` 即終了）。
    - `opening_summon_guard`：`{ summon_id, summon_name, cancel_until_f, suppressed_token_ids?, suppressed_modifier_ids?, disables_overflow_collector }` により、開幕 `0F..cancel_until_f`（L.L. 実測確定：`10F`）以内の移動で開幕召喚が消滅する実機仕様を汎用データ駆動で表現する。
  - **複数所持上限付き永続状態マーカー（`state_markers?: StateMarkerSpec[]`）**：
    - `id`（同一コンビクト内重複禁止）, `label`, `max_bearers`（既定 `1`）＋ `max_bearers_shackle_modifiers`（`resolveEffectiveStateMarkerMaxBearers` 単一ソース解決：例 イェレナ基本 `1`・1 枷 `+1`＝`2`）, `overflow: 'replace_oldest' | 'reject'`（上限超過時は最古保持者から連動バフ込み一括解除）, 任意 `opening_auto_grant`（開幕 `0F` に `relative_offsets` 隣接マスの最高基礎 ATK 味方へ自動付与、`fallback_to_self?: boolean` で対象マス不在時に術者自身へ付与可：例 マルガリータ特性【護衛者】）, `grant_actions`（対象味方へ新規付与／既所持時は `promote` 昇格＆持続リフレッシュ）, `modifiers`, 任意 `promote`（昇格バフ群・持続フレーム）, 任意 `remove_on_bearer_move`（`behind_caster`: 保持者が `newX < casterX` へ移動したフレームでマーカー＆連動バフを消去）, `mass_promote_actions`（専属【解放】等：術者状態フラグバフ・全保持者即時昇格・期間中新規付与の自動昇格・終了時全保持者一括消去）, 任意 `hp_drain_trigger`（`threshold_hp` 累計自傷 HP ごとに術者 EG 獲得＆対象味方スタックバフ付与）。`safety_guard` で `grant_actions` / `mass_promote_actions` の `action_id` 実在および全モディファイアのバケット実在を厳格検証する。
  - **周期的マーク自動消去（`periodic_mark_consumers?: PeriodicMarkConsumerSpec[]`）＆ マーク付与／消去連動リアクション（`on_mark_consumed?: MarkConsumeReactionSpec[]`）**：
    - `periodic_mark_consumers`：`id`, `mark_tag`（例：`'weakspot'`）, `interval_frames`（小数許容、例：`2.5` 秒＝`37.5F`・`1.5` 秒＝`22.5F` を 15fps 端数繰越 `Math.round(k * interval_frames)` で離散化）, `consumer_state_marker_id?`, `required_stack_buff_id?`, `required_self_buff_id?`（必殺変身バフ継続中のみ稼働させる条件）, `trigger_action_ids?`（召喚ではなく特定アクション／バフ付与でタイマー起動）, `area?` / `area_patch_action_id?`（術者座標基準の範囲フィルタ＆再構築 `area_override` 連動）, `target_summon_id?`, `fallback_any_marked_enemy`, `on_consume_follow_up?: MarkConsumeFollowUpAttackSpec`（消去成功時の直接追撃）, `requires?`。
    - `on_mark_consumed`：`id`, `mark_tag`, `trigger_on`（`'consume' | 'apply' | 'apply_or_consume'`、既定 `'consume'`）, `consumer_filter`（`'any' | 'caster' | 'state_marker_bearer'`）, `consumer_state_marker_id?`, `trigger_action_ids?`, `consume_stack_buff_id?` / `consume_stack_amount`, `despawn_summon_id_on_zero?`, `require_active_summon_id?`, `on_consume_buffs?`（消費／付与ごとの永続／時限スタックバフ付与）, `every_n_consumes_energy?`（N 消費ごとの EG 供給）, `follow_up?`（`action_id`, `origin: 'summon' | 'consumed_enemy' | 'caster'`, `area`＋`area_shackle_overrides`＋再構築 `area_override` 連動, `scale_of_action_id?`＋`scale_ratio?`／`scale_ratio_by_ecb_level?`［元スキル倍率のスキル Lv 連動継承＆専属 Lv 係数掛け］, `damage`［Lv 別倍率・通常攻撃扱い・`can_crit`］, `reapply_mark?`, `post_debuffs?`［`value_shackle_multipliers` 枷倍率・`permanent_min_shackle`・`max_shackle_modifiers` 対応］）, `initial_trigger_action_ids?` / `initial_trigger_consumes_stack`, `max_triggers_per_frame`（同一フレーム無限再帰防止上限、既定 `12`）, `max_triggers_per_sec?`（15fps 決定論的スライディング窓：直近 `15F` 未満の発火回数 `< 上限`）, `requires?`。`safety_guard` で全モディファイアのバケット実在および ID 重複を検証する。
  - **汎用再構築定義（`reforge?: ReforgeSpec`）＆ 汎用 EX 限突鋲地点（`ReforgeExAnchorSpec`）**：
    - `stages`：段階 `1..4` の定義配列（`stage: 1 | 2 | 3 | 4`, `base_cost_cap`, `jump_cost_bonus?`, `jump_required_unlocked_nodes?`, `stat_node_id?`［既定 `stage_<n>_stat`］, `stat_required_unlocked_nodes?`, `stat_bonuses: { hp?, atk?, def?, mdf? }`, 任意構造化 `stat_node?: ReforgeStatNodeSpec` / `jump_node?: ReforgeJumpNodeSpec`）。未指定時の実機標準解放条件テーブルは深化 1〜4（段階 Ⅰ〜Ⅳ・累計 `4 / 6 / 10 / 14` 鋲）、ジャンプ 1〜2（段階 Ⅲ〜Ⅳ・累計 `8 / 12` 鋲）として正規化する。
    - `jump_bonus_mode`：`'cumulative' | 'stage_only'`（実機確定の既定 `'cumulative'`：ビアンカ段階Ⅳ全開放時 `16 + 2 + 3 = 21`）。
    - `anchors`：選択可能アンカー定義配列（`id`, `name: LocalizedText`, `summary?: LocalizedText`, `min_stage: 1 | 2 | 3 | 4`, `cost >= 0`, `exclusive_group?`, `modifiers?: ModifierSpec[]`, `action_patches?: ReforgeActionPatch[]`［`target_action_id`, `area_override?: AreaSpec`, `allow_passive_energy_regen_during_buff?`, `dmg_bonus?`, `enable_target_mark_filter?`, `buff_duration_delta_f?`, `target_modifier_ids?`］, `passive_patches?: ReforgePassivePatch[]`［`target_modifier_id`, `disable?`, `aura_area_override?`, `aura_max_stacks_override?`, `aura_target_filter_override?`］, `buff_multipliers?: ReforgeBuffMultiplierSpec[]`［`id`, `multiplier`, `target_action_ids?`, `target_modifier_ids?`, `source_types?`, `require_target_has_buff_or_tag?`, `ally_buffs_only?`, `exclude_modifier_ids?`］, `energy_recovery_bonuses?: EnergyRecoveryBonusSpec[]`, `attack_range_patches?: AttackRangePatch[]`［`replace?` / `add_offsets?` / `remove_offsets?`］, `unlock_action_ids?: string[]`, `on_mark_reactions?: MarkConsumeReactionSpec[]`）。`ReforgeSpecSchema` の `.superRefine` で段階番号重複およびアンカー ID 重複を即時棄却し、`safety_guard` が全モディファイアのバケット実在を検証する。
  - **移動トリガー自動召喚（`move_triggered_summons?: MoveTriggeredSummonSpec[]`）**：
    - 有効な移動コマンド（通常移動および不可分 2 人スワップでの実移動。残移動不足・範囲制限外による不発移動は固定点収束で完全除外）を契機に、`cooldown_frames` 消化済みなら `place_at: 'from_pos' | 'to_pos'`（既定 `'from_pos'`）へ `delay_frames`（既定 `0`）後に指定召喚物（`faction: 'ally' | 'enemy_targetable'`、`max_active` 超過時は最古置換）を自動召喚する。`mover_scope: 'self' | 'any_ally'`、任意耐久メタ（`block`, `hit_shield_count`, `control_immune`, `cannot_normal_attack`）、`requires?` をサポートし、同一コンビクト内 `id` 重複を Zod で拒絶する。また `EnergyRecoveryBonusSpec.require_active_summon_id?` および `ModifierSpec.require_active_summon_id?` から召喚物の戦場生存状態を参照できる。
    - **汎用 EX カタログ（`data/master/reforge_ex.yaml` / `ReforgeExAnchorsFileSchema` / `ReforgeExAnchorSpecSchema`）**：トップレベル `ex_anchors: ReforgeExAnchorSpec[]`。各要素は通常アンカーと同一の効果構造（`modifiers` / `action_patches` / `attack_range_patches` / `unlock_action_ids` / `on_mark_reactions`）に加え、`source_convict_id?`（由来コンビクト ID メタ）、`cost >= 0`、`min_stage: 1 | 2 | 3 | 4`（既定 `1`）、`allowed_tendencies?: Tendency[]`（未指定または空配列で全特化装備可能、指定時は一致特化のみ装備可能）、`pending_verifications?` を持つ。本番マスタは実測確定データのみ追記する方針とし、未確認データの捏造収録を行わない。
- **汎用盤面エリアスキーマ（`AreaSpecSchema`, `AttackRangePatchSchema`：`src/schema/common.ts`）**：
  - 既存 `EffectAreaSchema` / `FieldAreaSchema` を単一の `AreaSpecSchema` へ統一（100% 後方互換）し、アクションステップ・フィールド・召喚オーラ・枷オーバーライド・再構築 `area_override`・モディファイア空間条件 `target_in_area` で共通利用する：
    1. **既存全プリセット文字列**：`'self'`, `'target_unit'`, `'single'`, `'tile'`, `'cross'`, `'diamond_5'`, `'diamond'`（13 マス菱形・マンハッタン距離 `<= 2`）, `'grid_3x3'`, `'front_3x4'`（レチクル前方 3×4：`dx = 0..3, dy = -1..1`）, `'row_col'`, `'all_enemy_tiles'`, `'global'`, `'all_board'`。
    2. **ユニット現在攻撃範囲エイリアス**：`'self_attack_range'`（基本 `attack_range`＋再構築＋アクティブバフの合成結果へ動的解決。基本 `Convict.attack_range` や `AttackRangePatch.replace` への自己参照は Zod で即時拒否）。
    3. **相対オフセット配列**：`{ offsets: [dx, dy][] }`（基準点 `(0, 0)` 基準。`dx < 0` の後方マス・L 字・中抜け・非対称形状を表現可能、`facing: 'left'` で `dx` を鏡像反転）。
    4. **盤面絶対座標指定（向き・基準点非依存）**：矩形 `{ rect: { x_min, x_max, y_min, y_max } }`（`x_min <= x_max`・`y_min <= y_max` をスキーマ検証）および個別マス列挙 `{ cells: [x, y][] }`。
  - `AttackRangePatchSchema`：`{ replace?: ConcreteAreaSpec, add_offsets?: [dx, dy][], remove_offsets?: [dx, dy][] }`（いずれか 1 つ以上必須、`replace: 'self_attack_range'` 拒否）。`ModifierSpec.attack_range_patch` および再構築 `attack_range_patches` の双方からデータ駆動接続する。
- **アクション＆効果プリミティブ（`src/schema/common.ts`）**：
  - `ActionSpec`：`id`, `name`, `category`（`ActionCategory = 'normal' | 'ult' | 'ecb' | 'passive' | 'opening' | 'switch' | 'move'`）, 任意 `can_crit?: boolean`（未指定時は `normal` のみ既定 `true`・その他は `false`）, 任意 `guaranteed_crit?: boolean`, 任意 `cast_delay_frames?: number`（入力から実効果発火までの汎用詠唱遅延フレーム）, 任意 `cancel_on_move_during_cast?: boolean`（`true` 時、`[t0, t0 + cast_delay_frames)` 内の同一ユニット移動で召喚・着弾・初回トリガーを全キャンセル）, `input_lock_f`, `cancel_guard_f`, `cancel_mode`（`full_offhand | after_lock | move_interrupt | movement_switch_cancel`）, `snapshot_mode`（`on_cast_tile | on_cast_unit | on_hit`）, `speed_scaling`（`fixed | atk_speed`）, `energy_cost`（`>= 0`, 既定 `0`）, 任意 `cost_by_level` / `cost_skill_slot` / `cost_shackle_modifiers` / `max_charges` / `max_charges_shackle_modifiers` / `moves_to_target`, 任意 `cost_resource`, `energy_refund_base`, `reset_on_enter`, `uses_per_battle`, 任意 `max_uses?: number`, 任意 `cooldown_f?: number`, 任意 `summon_co_cast?: SummonCoCastSpec`（本体アクション実行時、指定 `summon_id` の生存味方召喚物から `summon_delay_frames` 後に `anchor_mode: 'summon_pos' | 'inherit_target'` で同一／指定 `co_cast_action_id` を同時発火）, `events`（各ステップへ汎用 `area: AreaSpec`・基準点 `area_anchor?: 'default' | 'caster' | 'target'`・枷範囲拡張 `area_shackle_overrides` を対応）, `requires`, `notes`。
  - `Timing`（`mode` による 3 方式判別共用体）：
    1. `fixed`：`offset_f`（固定フレーム遅延）
    2. `axis_scan`：`start_x`, `base_f`, `f_per_col`（X 軸マス進行に伴う順次着弾）
    3. `distance`：`base_f`, `metric`（`euclidean | manhattan`）, `f_per_tile`, `rounding`（`round | ceil | floor`）（距離依存飛翔体）
  - `EffectAtom`（`type` による判別共用体）：
    - `dmg`：`pri`（既定 20）, `mult`, 任意 `skill_slot`（`normal | ult | passive1 | passive2`）, 任意 `level_multipliers`（Lv 1〜10 倍率配列）, 任意 `ecb_multipliers`（専属 Lv 1〜3 倍率配列）, `defense_kind`（`physical | magic | true`）, `damage_tags`, `crit_mode`（`allowed | requires_enable | forbidden`）, 任意 `can_crit?: boolean`, 任意 `guaranteed_crit?: boolean`, `single_target_bonus`, `note`
    - `core`：`pri`（既定 30）, `value`, `note`
    - `mark`：`pri`（既定 40）, `tag`, `duration_f`, `max_stacks`, `note`
    - `mark_consume`：`pri`（既定 35）, `tag`, `stacks`（既定 `1`）, `note`（対象敵上のマークを消去し `on_mark_consumed` リアクションを発火）
    - `buff`：`pri`（既定 40）, `modifier: ModifierSpec`, 任意 `target_state_marker_id`（`scope: 'ally'` の付与先を術者の該当状態マーカー現在保持者へ解決）, 任意 `area_filter_allies?: boolean`（`true` 時 `scope: 'team' | 'other_allies'` を `affectedTiles` 内味方のみへ限定）, 任意 `exclude_self?: boolean`（`true` 時 `scope: 'ally'` で術者自身への付与を除外）
    - `field`：`pri`（既定 40）, `field_id`, `label`, `area`（`diamond` 含む）, `duration_f`, `max_instances`, `overflow`（`replace_oldest | reject`）, `modifiers`
    - `summon`：`pri`（既定 50）, `summon_id`, `label`, `faction`（`ally | enemy_targetable`）, `damage_routing`（`'normal_enemy' | 'ignore_in_score' | 'transfer_to_linked_enemy'`、既定 `'normal_enemy'`）, `duration_f` / `duration_frames?`, `max_instances` / `max_active?`（超過時は最古置換）, `despawn_on_stack_zero?`, `untargetable_by_normal_attack`（通常単体攻撃対象外）, `cannot_summon_on_ally_tile`（味方占有マス召喚禁止＆警告）, `linked_enemy_mode`（`'none' | 'target_unit' | 'nearest_enemy' | 'highest_hp_boss'`）, `initial_marks?`, `aura_area?` / `aura_area_shackle_overrides?` / `aura_modifiers?`（召喚物生存中のみ有効な追従力場オーラ）, `on_despawn_drop?: GroundDropSpawnSpec`（消滅時に消滅マスへ地面オブジェクト生成：`drop_id`, `label`, `max_active` / `max_active_by_ecb_level`, `overflow`, `collector: 'caster' | 'any_ally'`, `on_collect_core_damage: { value, target_selector: 'most_exposed_cores' }`, `requires`）, `inherit`
    - `energy`：`pri`（既定 50）, `kind`（`instant_gain | periodic_gain`）, `target`, `amount`, 任意 `skill_slot` / `amounts_by_level` / `shackle_bonuses`（Lv 連動＋枷ボーナス供給量）, `exclude_self`（自身への誤供給除外）, `release_overflow_pool`（溢れ EG 貯蔵プール全量放出）, `allow_target_overflow`（既定 `false`）, `interval_f`, `ticks`, `scales_with_regen`
    - `move_count`：`pri`（既定 50）, `amount`（正の整数）, 任意 `skill_slot` / `amounts_by_level` / `shackle_bonuses`, `allow_move_overflow`（既定 `false`：`move_limit` でクランプ、`true` のみ上限超過許容）, `note`
    - `time_stop`：`pri`（既定 10）, `auto_sequence`, `scale`
  - `ModifierSpec`：`id`, `label`, `source_type`, `scope`, `bucket`, `combine_override`, `value`, 任意 `skill_slot` / `values_by_level` / `values_by_ecb_level` / `ecb_effect_key`, `formula`, `condition`, 任意 `action_ids?: string[]`（対象アクション ID 限定フィルタ）, 任意 `target_has_mark?: string` / `target_in_area?: AreaSpec`（保持者基準の空間包含条件、`self_attack_range` 対応） / `require_active_summon_id?: string`（発生源ユニットの指定召喚物生存中のみ有効） / `spatial_aura?: SpatialAuraSpec`（常駐空間オーラ：`area`, `emit_from_self`, `emit_from_summons[{ summon_id, area?, requires? }]`, `max_stacks`, `target_filter: 'all_allies' | 'ally_convicts'`） / `target_has_debuff?: string` / `target_debuff_min_stacks?: { id, min_stacks }` / `target_mark_min_stacks?: { tag, min_stacks }` / `scale_by_target_debuff_stacks?: string` / `scale_by_target_mark_stacks?: string` / `scale_by_marked_enemy_count?: { kind: 'mark' | 'debuff', id, max_count? }` / `target_require_no_core?: boolean` / `target_require_elite?: boolean` / `target_classifications?` / `decay_per_unit_kill?: { step, min_value?, scope? }` / `pause_passive_energy_regen?: boolean` / `replace_normal_attack_action_id?: string` / `attack_range_patch?: AttackRangePatch`（有効中の動的攻撃範囲変更パッチ） / `permanent_min_shackle?: number`, `stat_transfer`, `state_tags`, `amplifiers`, `value_cap`, `lifesteal_rate`, `hp_drain_pct_per_sec`, `overflow_heal_*`, `move_count_gain?: number` / `move_count_gain_interval_f?: number` / `allow_move_overflow?: boolean`（バフ付与時または周期での移動回数回復フック）, `is_state_flag_only`, `swap_white_stats`, `enable_crit_filter`, `enable_skill_crit`, `crit_enabled_categories`, `guaranteed_crit`, `overflow_crit_rate_to_crit_dmg_ratio` / `cap`, `max_group`, `duration_f`, `stack`（`max_shackle_modifiers?`, `reset_stacks_on_apply?: boolean` 含む）, `requires`（`reforge_anchor_id?`, `min_reforge_stage?` 含む）。また `ActionEventStep` へ `target_selector?: 'all_in_area' | 'highest_max_hp_in_area'`、`ActionSpec` へ `pause_passive_energy_regen?: boolean` をサポートする。
  - **汎用データ駆動・周期 DoT 定義（`PeriodicDotSpecSchema`、`convict.periodic_dots` / `rules.periodic_dots`）**：特定キャラ ID やマーク名をハードコードせず、燃焼・流血・感電等の継続ダメージを宣言的に展開する共通スキーマ。`id`（同一コンビクト内重複禁止）, 任意 `label: LocalizedText`, `mark_tag`（対象マークタグ）, 任意 `source_action_id`（紐付ける付与スキル ID：`safety_guard` で実在検証）, `tick_interval_f`（既定 `15`＝1.0 秒）, `first_tick_delay_f`（既定 `15`）, `timer_refresh_mode`（`'keep_phase' | 'reset'`、既定 `'keep_phase'`）, `mult` / 任意 `mult_formula`（安全 AST 評価器で `base_mult` / `stacks` / `target.mark_stacks.<tag>` を参照可） / 任意 `skill_slot` + `level_multipliers` / `ecb_multipliers`, `scale_by_stacks`（既定 `false`）, 任意 `defense_kind`, `damage_tags`（既定 `['dot']`）, `crit_mode`（既定 `'forbidden'`）, 任意 `can_crit?: boolean`, 任意 `guaranteed_crit?: boolean`, `priority`（既定 `20`）, `evaluation_mode`（`'dynamic' | 'snapshot_on_apply'`、既定 `'dynamic'`）, `applier_scope`（`'self' | 'any'`、既定 `'self'`）, `max_ticks_per_application`（無限ティック防衛上限 1..500、既定 `200`）, 任意 `requires`, 任意 `verification_ids`（実ティック発生時のみ `pending_verifications` へ紐付ける ID 配列）, 任意 `notes`。第 1 号として `data/master/convicts/lichen.yaml` へ `lichen_departing_flame_dot`（`mark_tag: burn_mark`, `15F`, `scale_by_stacks: true`, `damage_tags: [burn, burn_mark_dot, dot]`）を接続し、未検証細部 2 件（`lichen_dot_tick_phase`, `lichen_dot_unsealed_stat_eval`）を `PendingVerificationScope.periodic_dot_ids` 付きで `pending_verifications` へ登録している。
- **Event Bus リスナー＆再構築パッチ**：
  - `listeners`（Event Bus リスナー）：`BATTLE_INIT`, `ON_ENTER`, `ON_DEATH`, `ON_REVIVE`, `SKILL_CAST`, `POTESTAS_CAST`（局長権能発動時に即時発火：例 L.L. 3 枷全味方 ATK `+3%` 永続最大 5 層）, `DAMAGE_DEALT`, `CRIT_HIT`（将来の On-Crit トリガー拡張用トピック境界）, `CORE_DAMAGE_DEALT`, `CORE_BROKEN`, `MARK_APPLIED`, `MARK_CONSUMED`, `FIELD_REMOVED`, `HP_CHANGED`, `SHIELD_CHANGED` 等、`filter`, `icd_f`, `emit`（`delay_f`, `action_id`, `modifier`）。
  - `reconstructions`（再構築差分パッチ）：`node_id`, `name`, 排他グループ `slot`, `patches`（`target_action`, `override`, `add_modifier`, `add_listener`）。

### 3.3. Master — 汎用刻印・局長権能・モジュール（`src/schema/master.ts`）
- **汎用刻印（`data/master/crimebrands.yaml`）**：`crimebrands` 配列。グローバル版実装済みの全 **104 刻印**（S 級 80 件・A 級 20 件・B 級 4 件）を収録し、未実装刻印は収録しないポリシーで管理する。クリティカル系刻印（`overturned_tower` 覆りし高塔・`shackles_of_life` 命の枷・`judgment` 審判・`break_cause_set_effect` 因を破り果を定める、および部位 III の `crit_rate` / `crit_dmg` を持つ全 8 刻印）は `crit_rate` / `crit_dmg` モディファイアおよび `slot_stats` 経由で動的クリティカル基盤へ構造化接続されており、将来の `CRIT_HIT` / マーク消費イベント待ち細部（`reunion_day` / `backlight` / `verdict_of_broken_wings`）は `pending_verifications` へ記録する。各刻印は `id`, `name: LocalizedText`, `set_size`（1〜3）, `slots`（`1..3` の正確な部位配列）, `rarity`（`'S' | 'A' | 'B'`、未指定時既定 `'S'`）, 任意 `slot_stats?: Partial<Record<'1' | '2' | '3', { stat: string; value: number; unit?: 'pct' | 'flat' }>>`（部位 I / II / III の最大強化基礎ステータス：UI ツールチップ表示・ステ合算・`energy_regen` 回能速度合算・`crit_rate`/`crit_dmg` 動的クリ合算用）, 任意 `opening_energy_gain?: number`（非負数値：戦闘開始時の開幕エネルギー加算値。`hope`: `5`・`corridor_echo`: `8` 等、`usesStandardEnergy` キャラのみ適用）, 任意 `energy_recovery_rate_bonus?: number`（セット成立時の常時エネルギー回復速度加算値。部位 `slot_stats` の `energy_regen` と独立に合算）, 任意 `overlimit_energy_trigger?: { scope?: 'team' | 'self'; threshold: number; energy_gain: number; cooldown_f?: number }`（権能『限界突破』選択時に限界突破値の累計閾値到達で装備者の通常エネルギーを回復する汎用トリガー。`scope` は既定 `'team'`＝チーム全体共有プールの累計獲得分でカウント、`'self'`＝装備者個人の獲得分のみ。`mist_under_clear_sky` 晴れ空の霧へ `{ scope: 'team', threshold: 200, energy_gain: 4, cooldown_f: 75 }` を設定。チーム共有カウントおよび局長 EG 上限 10 到達中の継続発動はグローバル版実機検証で確定済み、CT 75F 中超過時の端数繰り越し・再発火タイミング細部のみ `pending_verifications` に `assumed` 維持）, `triggers`（従来文字列 `always | battle_init | on_enter | on_cast | on_potestas | on_ult | on_core_break | on_move | on_enemy_defeat` 等に加え、構造化イベント起動型トリガー `CrimebrandTriggerSpec` を後方互換ユニオン配列で記述可能）, 任意 `scope?: 'self' | 'team' | 'other_allies'`（既定 `'self'`：装備者本人のみか、味方全体／装備者以外の味方へ乗るサポーター効果かを指定。モディファイア側が既定 `'self'` の場合に継承する）, 任意 `unique_in_team?: boolean`（既定 `false`：複数味方が同時装着しても編成内で 1 回のみ適用するチーム唯一効果制約）, 任意 `max_copies?: number`（正の整数・未指定時は複数セット所持可＝制限なし：編成全体で同時装着できる所持上限セット数。監察交換 16 件・灰の交換／古銭交換 32 件・イベント「霧境残音」20 件の計 68 件へ `max_copies: 1` を設定し、周回ドロップ／BOX 入手の常設 36 件は未指定で複数所持可として区別する）, 任意 `role_tags?: string[]`（`energy`, `damage`, `debuff`, `support`, `core_break`, `summon`, `crit`, `defense`, `heal`, `utility` 等のロールタグ。未指定時はエンジン側でトリガー・モディファイア・説明から自動推定）, `modifiers: ModifierSpec[]`（`ModifierScope` は `'other_allies'` を含む）, `listeners: ListenerSpec[]`, `pending_verifications?: PendingVerification[]`, `description?: LocalizedText`（効果要点の独自構造化要約）, `notes?: LocalizedText` を持つ。
  - **構造化イベント起動型トリガー（`CrimebrandTriggerSpec`）**：`event`（`'on_potestas' | 'on_ult' | 'on_core_break' | 'on_move' | 'on_enemy_defeat' | 'on_damage_dealt' | 'on_normal_attack'`）、任意 `actor_filter`（`'bearer' | 'any_ally' | 'chief' | 'any'`、既定：`on_potestas`=`chief`、`on_ult`/`on_core_break`/`on_move`/`on_damage_dealt`/`on_normal_attack`=`bearer`、`on_enemy_defeat`=`any`）、`delay_f`（既定 `0`）、`cooldown_f`（CT、既定 `0`）、`duration_f`（正の整数または `null`＝永続）、`max_stacks`（既定 `1`）、`refresh_on_add`（既定 `true`）、`target_scope`（`'self' | 'team' | 'other_allies' | 'other_allies_3x3' | 'enemies_all' | 'trigger_target'`）、`modifiers: ModifierSpec[]`、`energy_gain?: number`、`move_count_gain?: number`、`allow_move_overflow?: boolean`、`condition?: string`、`requires?: Requires`。なお `CrimebrandSchema` 本体も開幕移動回数回復用 `opening_move_count_gain?: number` / `allow_move_overflow?: boolean` を受け皿として保持する。
- **局長権能（`data/master/chief_potestas.yaml`）**：`potestas` 配列。グローバル版実装済みの全 **8 種**（`empower` 能力付与、`last_stand` 背水の陣、`overlimit` 限界突破、`dark_sound` 残響、`heal` 回復、`ignite` 起爆、`link` リンク、`shield` 庇護）を LvMAX 基準・日英正式名称で収録する。各権能は `id`, `name: LocalizedText`, `max_charges`, `cooldown_f`, `energy_cost`, 任意 `delay_f?: number`（発動から着弾までの汎用遅延 F。`empower` は実機実測に基づき `delay_f: 3`, `snapshot_mode: on_cast_tile`, `timing: { mode: fixed, offset_f: 3 }` を定義）, `action: ActionSpec`, `description?: LocalizedText`, `notes?: LocalizedText` を持つ。
- **モジュール（`data/master/modules.yaml`）**：`modules` 配列。ステージ固有バフや限定モード効果として `id`, `name: LocalizedText`, `category`, `modifiers: ModifierSpec[]`, `listeners: ListenerSpec[]`, `description?: LocalizedText`, `notes?: LocalizedText` を持つ。
- **汎用 EX（限突鋲地点）（`data/master/reforge_ex.yaml`）**：`ex_anchors` 配列（`ReforgeExAnchorsFileSchema`）。`GameDataset.reforgeExAnchors?: Record<string, ReforgeExAnchorSpec>` として統合ロードし、再構築実装済みかつ段階Ⅰ以上のコンビクトへ特化制限・コスト上限・同時装備枠上限（既定 `1`）付きで適用する。

### 3.4. Stages（`src/schema/stage.ts`）
- `grid`：`cols`, `rows`, `blocked_tiles`（既定 `[]`）, `ally_blocked_tiles`（既定 `[]`）, `spawn_tiles`（既定 `[]`）, `chief_pos`。
  - **盤面タイル属性（`BoardTileType = 'normal' | 'blocked' | 'ally_blocked'`）と後方互換契約**：
    - `'normal'`（通常）：未指定マスの既定値。味方・敵ともに配置・侵入可能。既存ステージ YAML で `blocked_tiles` / `ally_blocked_tiles` が省略された場合は全マス `'normal'` として後方互換ロードする。
    - `'blocked'`（完全侵入不可：`grid.blocked_tiles`）：岩・柱・壁などの障害物。**味方・敵ともに配置・侵入不可**。
    - `'ally_blocked'`（味方侵入不可：`grid.ally_blocked_tiles`）：敵湧き口・穴・敵専用レーンなど。**味方は配置・移動不可だが、敵は出現・滞在・通過可能**。
    - `StageGridSchema` の Zod `.superRefine` により、`blocked_tiles` / `ally_blocked_tiles` / `spawn_tiles` / `chief_pos` の盤面範囲外座標（`x < 0 || x >= cols || y < 0 || y >= rows`）、同一配列内の重複座標、および `blocked_tiles` と `ally_blocked_tiles` の双方に同一座標を指定する矛盾をスキーマ段階で即時棄却する。
    - 純粋ヘルパ `isStageTileInBounds(stage, x, y)`、`getBoardTileType(stage, x, y)`、`canAllyOccupyTile(stage, x, y)`、`canEnemyOccupyTile(stage, x, y)` を `src/schema/stage.ts` に定義し、エンジン・リント・UI のすべてから単一ソースとして参照する。
- `name: LocalizedText`, `description?: LocalizedText`, `time_limit_f`（既定 `2250`＝150 秒）、`chief_enabled`（既定 `true`）、任意 `initial_chief_energy?: number`（未指定時既定 `3`）、任意 `move_limit?: number`（0 以上の整数・未指定時は無制限で既存互換 100% 維持。公開暗域ステージ `black_abyss_yakuzo.yaml` / `black_abyss_waves_sample.yaml` は実機暗域準拠の `35` を設定）、任意 `initial_moves?: number`（0 以上の整数・未指定時は `move_limit` と同値、`StageSchema.superRefine` で `initial_moves <= move_limit` を検証）、任意 `move_restriction?: ConcreteAreaSpec`（汎用レンジによる移動可能範囲制限：`diamond_5` / `diamond` / `grid_3x3` / `{ offsets }` / `{ rect }` / `{ cells }` 等を受理）、任意 `move_restriction_anchor?: 'unit' | 'board'`（既定 `'unit'`＝移動元ユニット現在マス起点、`'board'`＝盤面固定）、任意 `move_recovery_events?: StageMoveRecoveryEvent[]`（ステージ効果による移動回数回復定義：`trigger: 'at_frame' | 'periodic' | 'on_wave_start' | 'on_core_break' | 'on_enemy_defeat'`, `amount`, `allow_move_overflow`, `at_f?`, `interval_f?`, `start_f?`, `wave_id?`, `delay_f`, `cooldown_f`, `max_triggers?`, `requires_stage_buff_id?`。`safety_guard.ts` で ID 重複・未定義 `wave_id`・未定義 `requires_stage_buff_id` を検証）、`waves?: StageWave[]`、`stage_modifiers`、`enemies`。単一ソース純粋ヘルパ `resolveStageInitialMoves` / `resolveStageMoveRestrictionAnchor` / `resolveStageMoveRestriction` を提供する。
- `StageWave`（任意・マルチ Wave ステージ用）：
  - `id`（非空一意 ID）、`name?: LocalizedText`、`order`（1 以上の整数、進行順）、`initial_delay_f?`（先頭 Wave の開始オフセット F、既定 `0`）、`timeout_f?: number | null`（当該 Wave 開始から強制的に次 Wave を起動するタイマー上限 F。`null` または未指定は全滅のみ／最終 Wave 扱い）、`next_wave_delay_f?`（全滅またはタイムアウト確定から次 Wave タイマー開始までの遷移遅延 F、既定 `0`）。
- `EnemyInstance`：
  - `instance_id`, `name: LocalizedText`, `classification`（`normal | elite | boss | summon`）, `size`（`<w>x<h>` 正整数パターン、既定 `'1x1'`。例：`1x1`, `2x2`, `3x3`, `4x5`）, 任意 `footprint?: { w: number; h: number }`（明示時は `size` より優先して占有フットプリント寸法を `resolveEnemyFootprintDims` で解決）, `allow_ally_overlap?: boolean`（既定 `false`：`true` の巨大ボス等はダメージ判定マス上への味方初期配置・移動・スワップを許可し、2D 盤面で下層ダメージ判定床＋右上コンパクト情報カードへ 2 層分離描画する。`black_abyss_yakuzo.yaml` の `boss_yakuzo` は実機仕様の `4×5`・`pos: { x: 4, y: 0 }`・`allow_ally_overlap: true` を設定）, `wave_id?: string`。
  - **時刻解釈規約（後方互換 100%）**：`wave_id` 未指定時は `appear_f` / `targetable_f` / `path[*].f` / `expose_events[*]` を戦闘開始 `0F` 基準の絶対フレームとして扱う。`wave_id` 指定時は所属 Wave の実開始フレーム（`waveStartF`）からの相対フレームとして解釈し、展開時に `waveStartF` を一律加算する（ただし `clock: 'enemy_active_f'` の露出イベントは解決済み `appearF` 基準とし二重加算を防止）。
  - `stat_grades`（`S+`〜`E` の図鑑評価ランク：刻印条件判定用）。
  - `stats`（`hp / def / mdf` は未解析 `null` 許容。実戦参考値として `black_abyss_yakuzo.yaml` の `boss_yakuzo` へ `def: 600, mdf: 600`・`mob_1` へ `def: 300, mdf: 300`、`black_abyss_waves_sample.yaml` の各敵へ `300 / 450 / 600` を `hp: null` のまま設定し、任意 `notes?: LocalizedText` へ参考値である旨を明記）。
  - `spawn`（`pos`, `appear_f`, `targetable_f`, 任意 `despawn_f`［消滅フレーム：指定時は消滅以降の周期 DoT 等を自動停止］）。
  - `core_spec`：`has_core`（コアを持つ個体か）と `initial_state`（`'none' | 'hidden' | 'exposed' | 'broken'`）を厳格分離し、`initial_cores`, `break_duration_f`, `expose_events`（`clock: 'stage_f' | 'enemy_active_f' | 'hp_pct'`, `at_f`, `pct`, `fallback_f`, `count`, `note?: LocalizedText`）を定義する。
  - `path`：移動キーフレーム配列（`{ f, pos }`）。

### 3.5. Rosters & Charts（`src/schema/roster_chart.ts`）
- `RosterFile`：`id`, `name: LocalizedText`, `description?: LocalizedText`, `chief_potestas?: string`（編成が装備している 1 戦闘 1 種類の局長権能 ID。未指定時はマスタ先頭の局長権能を既定選択とし、既存編成 YAML と 100% 後方互換を維持）, `entries`（`convict_id`, 任意 `owner_id?: string`（在庫プール識別子：未指定または `'self'` は自前局長プール、`'assist:<unitId>'` 等の `'self'` 以外は他局長の助戦在庫プール。単一純粋ヘルパ `resolveRosterUnitOwnerId` / `isAssistRosterUnit` で解決。`serializeRosterToYaml` では自前時は出力を省略して既存 YAML 互換を保ち、助戦時のみ出力する）, `level` 1〜90 既定 90, 任意 `overflow_level?: number`（0〜3 整数、既定 0。コンビクト充溢／眼目の鍵の段階で `level === 90` 到達時のみ有効となり 4 ステータスへ緑値 `0% / +3% / +6% / +10%` を付与。白値へは混入しない）, 任意 `compliance_pct?: number`（0〜200 整数。省略時は対象コンビクトの最大値［通常 `100`・ヘラ `200`］として解決、`0` 指定時は全加算 `0`。公開編成プリセット `yakuzo_requiem6_roster` / `starter6_roster` および `serializeRosterToYaml` では本フィールドを出力する）, 後方互換オプショナル `compliance_atk_bonus?: number` / `compliance_atk?: number`（0〜200）, 後方互換オプショナル `compliance?: number`（0〜200 整数）, 任意 `reforge?: RosterReforgeConfig`（`stage: 0 | 1 | 2 | 3 | 4` 既定 `0`, 既定で到達段階までの全深化・全ジャンプを解放とし未開放のみ個別除外する `disabled_stat_node_ids?: string[]` / `disabled_jump_stages?: (1|2|3|4)[]`, 旧 YAML 後方互換 `jump_unlocked?: boolean`［明示 `false` で到達段階以下の全ジャンプ未開放］ / `jump_stages?: (1|2|3|4)[]`, `selected_anchor_ids: string[]`, `selected_ex_anchor_ids?: string[]`［既定最大 1 枠・再構築実装済み＆段階Ⅰ以上限定］。省略または `stage === 0` 時は再構築 OFF で既存全 YAML 100% 後方互換、`serializeRosterToYaml` では全解放時に不要な空配列を出力しないクリーンなラウンドトリップを保証）, 任意 `reforge_atk_bonus?: number`（0〜300、旧白値 ATK 直接加算フォールバック）, `shackle` 0〜5 既定 0, `ecb_level` 0〜3 既定 1・`0` は未開放, `skills` `[normal, ult, passive1, passive2]` 各 1〜10 の 4 要素タプル 既定 `[10, 10, 10, 10]`, `reconstructions`, `crimebrands`, `stat_override`）。
- `ChartFile`：`id`, `name: LocalizedText`, `description?: LocalizedText`, `stage_id`, `roster_id`, 任意 `roster?: RosterFile`（1 ファイル完全再現用のインライン編成スナップショット。未指定時は `dataset.rosters[roster_id]` を参照し 100% 後方互換を維持。単一純粋ヘルパ `resolveChartRoster` が `chart.roster ?? dataset.rosters[chart.roster_id]` で解決するため、同一 `roster_id` を共有する他チャートを破壊しない）, `selected_buffs`, `selected_modules`, `initial_positions`, `lint_config`（`min_global_input_gap_f` 既定 `2`）, 任意 `duration_f?: number`（シミュレーション終端フレーム上限、未指定時は `stage.time_limit_f`）, `enemy_defeats?: Record<string, number>`（敵インスタンス ID → 撃破／退場絶対フレーム）, 任意 `enemy_defeat_killers?: Record<string, string>`（撃破者ユニット ID 明示、未指定時は直前の最終ダメージ付与者へ自動帰属）, `wave_clears?: Record<string, number>`（Wave ID → Wave 全滅確定絶対フレームの簡易指定）, `commands`（`id`, `input_f`, `sub_f`, `actor`, `action_id`, `purpose: 'action' | 'reposition' | 'cancel'`, `target_pos`, `target_unit`, `max_seq`, `override_hit_f`, 任意 `potestas_spend_eg?: number`［`int 1..10`、`overlimit` 発動時の消費局長 EG 指定、未指定時は既定 `3` かつ YAML 出力省略］, `phase?: LocalizedText`, `depends_on`, `tier: 'core' | 'optimize' | 'frame_perfect'`, `memo?: LocalizedText`）。YAML エクスポート時は `commands` を `input_f` 昇順（同フレーム安定ソート）へ整列し、編成が基準ロスターと異なる場合のみインライン `roster` を自動同梱する。

### 3.6. エンジン出力契約（`src/schema/breakdown.ts`）
- `BucketEntryTrace`：`sourceUnitId`, `sourceType`, `label`, `rawValue`, `status`（`'active' | 'discarded_by_max' | 'inactive_condition'`）, `reason?`, `effectiveGainPct?`, `dependencies?`, `conditionExpr?`, `modifierId?`, 任意 `assumedRequirements?: AssumedActionRequirement[]`（発動仮定モード時に仮定充足・仮定発火に依存した要アクション種別）。
- `BucketTrace`：`bucketId`, `label`, `combine`, `effectiveValue`, 任意 `appliesToMultiplier?: boolean`, 任意 `valueUnit?: 'pct' | 'flat'`, `entries`。
- `AppliedSlotStatEntry`：`crimebrandId`, `slot`（`'1' | '2' | '3'`）, `stat`, `value`, `unit`（`'pct' | 'flat'`）, `bucketId`, `applied`。
- `AppliedStatModifierEntry`：`kind`（`'def_down_pct' | 'penetration_pct' | 'penetration_flat' | 'atk_flat' | 'atk_down_pct'`）, `sourceUnitId`, `label`, `value`, `unit`（`'pct' | 'flat'`）, `modifierId?`。
- `DamageStatContext`：`level`, `overflowLevel`, `overflowBonusPct`（`0 | 0.03 | 0.06 | 0.10` 緑値加算分）, `rawLevelAtk`（白値入替時は入替元の素値）, `complianceAtkBonus`（白値入替時は入替元の服従度加算）, 任意 `compliancePct?: number | null`, `reforgeAtkBonus`, `baseAtk`（純粋白値＝`rawLevel + complianceBonus + reforgeAtkBonus`、白値入替時は入替後白値、充溢非混入）, `atkPctUp`（スキル・枷・刻印セット・刻印部位 `slot_stats`・充溢 `overflowBonusPct` の緑値 ATK% 合計）, `atkPctDown`, `atkFlat`, `finalAtk`, `defenseKind`, `enemyBaseDef`, `enemyDefSource`（`'override' | 'stage' | 'fallback_zero'`）, `defDownPct`, `freezeMdfDownPct`（魔法時 `freeze_mark` 1 層 `-2%` 最大 `-10%`）, `penetrationPct`, `penetrationFlat`, `finalDef`, `effectiveAttackTerm`（`Math.max(finalAtk - finalDef, finalAtk * 0.05)`）, `isMinimumGuaranteed`（5% 保底発動フラグ）, `slotStatsApplied`, `slotStatsBreakdown`, 任意 `whiteStatSwapped?: boolean`, 任意 `statModifiersBreakdown?: AppliedStatModifierEntry[]`。
- `VerificationItem` / `DamageVerificationSummary`：`itemKey`（全データ横断一意キー）, `sourceType`（`'convict' | 'crimebrand' | 'potestas' | 'stage' | 'rules' | 'engine'`）, `sourceId`, `sourceLabel: LocalizedText`, `filePath`（リポジトリ相対パス）, `fieldPath`, `status`（`'assumed' | 'estimated'`）, `category`, `currentValue`, `summary`, `howToVerify`, `resolutionHint`（解除条件明示）, 任意 `scope`, `origin`（`'explicit' | 'event_confidence' | 'frame_accuracy' | 'engine_builtin'`）。`DamageVerificationSummary` は `{ assumedCount, estimatedCount, totalPendingCount, items }` として各ダメージイベントへ付与する。
- `DamageBreakdown`：`absF`, `subF`, `casterId`, `actionId`, `targetEnemyId`, `baseMultiplier`, `totalEffectiveMultiplier`, `mode`（`'multiplier_only' | 'estimated_damage'`）, `estimatedDamage?: number | null`, `statContext?: DamageStatContext | null`, `evalMaxPriority?`, `buckets`, 任意 `isPeriodicDot?: boolean`, `dotId?: string`, `dotSourceMark?: string`, `dotTickIndex?: number`, `dotEvaluationMode?: 'dynamic' | 'snapshot_on_apply'`, `verification?: DamageVerificationSummary`。

---

## 4. 安全弁・境界検証ルール（`src/safety/safety_guard.ts`）

すべての YAML 入力は以下の多段ゲートで検証され、違反時は構造化エラー配列（`SafetyValidationIssue[]`：`code`, `source`, `path`, `message`）として返却されます。`parseAndValidateYaml` および `validateDatasetIntegrity` は任意引数 `locale` を受け取り、UI からは現在ロケール（`ja` / `en`）を渡すことで検証エラー文も多言語表示されます（直接呼び出しで `locale` 省略時は英語互換を既定維持）。

1. **入力サイズ上限チェック**：単一 YAML テキストのバイト長が上限（既定 `512 KiB`、呼び出し時に上書き可能）を超える場合はパース前に即時棄却。
2. **YAML 構文パース**：`js-yaml` の安全パース（`JSON_SCHEMA` / 標準ロード。コード実行系タグは不許可）で構文エラーを捕捉し、行・列情報付きで返却。
3. **Zod スキーマ検証**：失敗した全 Issue のフィールドパス（例：`enemies[0].core_spec.initial_state`）と原因を人間可読なメッセージへ整形。
4. **ドメイン単体整合性チェック**：
   - `EnemyInstance.core_spec`：`has_core === false` なのに `initial_state !== 'none'`、`initial_cores > 0`、または `expose_events.length > 0` の場合は論理矛盾として即時棄却。
   - `EnemyInstance.core_spec`：`has_core === true` かつ `initial_state === 'none'` の論理矛盾も即時棄却。
   - `Convict.ecb.action_id`：指定されているにもかかわらず `convict.actions` 内に該当 `id` が存在しない場合は棄却。
   - ステージ盤面境界・タイル属性整合：`blocked_tiles`, `ally_blocked_tiles`, `spawn_tiles`, `chief_pos`, 各敵の `spawn.pos` および `path[*].pos` が `0 <= x < cols`、`0 <= y < rows`（さらに `2x2` / `3x3` / `1x2` / `2x1` / `4x5` 等の占有フットプリント全体が盤面内）を満たすこと。また `blocked_tiles` / `ally_blocked_tiles` 内の重複座標・双方の矛盾座標、および `chief_pos` と `blocked_tiles` の重複は `TILE_CONFLICT` として即時棄却すること。
   - `Stage.waves`：`id` および `order` に重複がないこと。また `Stage.enemies[*].wave_id` 指定時は同ステージの `waves[*].id` に実在すること。
5. **クロスリファレンス整合性チェック**：
   - `Chart.stage_id` がロード済みステージに存在すること。
   - `Chart.roster_id` がロード済み編成に存在すること（ただし `Chart.roster` がインライン同梱されている場合は `roster.` パス接頭辞付きで独立 Roster と同一のクロスリファレンス検証を実施し、未登録 `roster_id` の単独読込も検証通過後に自動登録する）。
   - `Roster.chief_potestas`（任意）：指定されている場合、マスタ `chief_potestas.yaml` に実在すること（未定義 ID は `MISSING_REFERENCE` で日英ローカライズ棄却、無指定時は通過）。
   - `Roster.entries[*].convict_id` および装備 `crimebrands` / `reconstructions` がマスタに存在すること。また同一コンビクトへの重複刻印（`DUPLICATE_ID`）およびスロット I / II / III の重複競合（`CRIMEBRAND_SLOT_CONFLICT`）を検証・棄却する。
   - `Chart.selected_buffs` の各 ID が参照先 `Stage.stage_modifiers[*].id` に実在すること（未定義 ID は即時棄却）。
   - `Chart.selected_modules` の各 ID がマスタ `modules.yaml` に実在すること（未定義 ID は即時棄却）。
   - `Chart.enemy_defeats` の各キーが参照先 `Stage.enemies[*].instance_id` に、`Chart.wave_clears` の各キーが参照先 `Stage.waves[*].id` に実在すること（未定義キーは即時棄却）。
   - `Chart.initial_positions` の各ユニット ID が編成に含まれ、かつ座標が対象ステージの盤面範囲内であること。
   - `Chart.commands`：
     - コマンド `id` の重複がないこと。
     - `actor` が `'chief'` または編成内の `convict_id` であること（`actor === 'chief'` の場合は対象ステージの `chief_enabled` も確認）。
     - `action_id` が組み込み移動操作（`'move'`）または対象コンビクトの `actions` / 局長権能マスタに定義されていること。
     - `target_pos` が指定されている場合は盤面範囲内であること。
     - `target_unit` が指定されている場合は対象ステージの敵 `instance_id` または編成内ユニットに存在すること。
     - `depends_on` の参照先コマンド ID がすべて存在し、かつ有向グラフに循環参照（自己参照含む）が存在しないこと（DFS 3 色探索で検出）。
   - `ModifierSpec.bucket` が `Rules.buckets` に定義済みであること（構造化刻印トリガー `triggers[*].modifiers[*]`、再構築通常アンカー、および汎用 EX `ex_anchors[*].modifiers[*]` / `on_mark_reactions` を含む）。
   - **汎用再構築 ＆ 汎用 EX 厳格ガード**：`convict.reforge` 未定義（再構築未実装）コンビクトへの `stage > 0`・通常アンカー・`selected_ex_anchor_ids` 指定は、特化が一致していても `REFORGE_UNSUPPORTED` として即時棄却する。再構築実装済みコンビクトに対しても、未知／重複 EX ID（`REFORGE_UNKNOWN_EX_ANCHOR` / `DUPLICATE_ID`）、`stage === 0` または `min_stage > stage`（`REFORGE_EX_STAGE_LOCKED`）、特化制限不一致（`REFORGE_EX_TENDENCY_MISMATCH`）、同時装備枠上限超過（`REFORGE_EX_LIMIT_EXCEEDED`）、および EX コスト込みの上限超過（`REFORGE_COST_EXCEEDED`）を厳格検証する。
