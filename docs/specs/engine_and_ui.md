# 計算エンジンおよび Web UI 仕様（engine_and_ui）

本ドキュメントは `ptn_simulator` の純粋 TypeScript 計算エンジン（`src/engine/`）および 3 ペイン Web UI の設計仕様を定義します。

---

## 1. 計算エンジン仕様（Pure TypeScript）

### 1.1. 15fps タイムライン展開・Wave 進行解決・3 層ソート（`src/engine/time.ts`, `src/engine/waves.ts`, `src/engine/timeline.ts`, `src/engine/state.ts`）
- **動的 Wave 解決＆理論最速ロス算出（`resolveStageWaves`, `resolveEnemyAbsoluteTimings`）**：
  - `stage.waves` 未定義または空の場合は暗黙の単一 Wave（全敵 `startF = 0`）として動作し、既存ステージと 100% 同一のタイムラインを出力します。
  - `stage.waves` 定義時は `order` 昇順に各 Wave の実開始フレーム `startF`・理論最速開始 `theoreticalStartF`・理論最速全滅 `theoreticalEarliestClearF = startF + max(enemy.appear_f)`・実クリア `actualClearF`（全敵個別 `enemy_defeats` 優先、未完備時は `wave_clears` と既指定分の最大値）・タイマー満了 `timeoutAtF = startF + timeout_f`・移行理由（`cleared` / `timeout` / `final` / `unreached`、`actualClearF <= timeoutAtF` 時は `cleared` 優先）・単体ロス `lossF`・累積ロス `cumulativeLossF` を連鎖算出します。
  - 物理的出現前クリアが入力された場合は次 Wave 起動計算を `Math.max(theoreticalEarliestClearF, rawClearF)` へ安全クランプしつつリントで警告します。
  - `wave_id` 付き敵の `appear_f` / `targetable_f` / `path[*].f` / `expose_events[*]` は所属 Wave の `startF` を一律加算して絶対フレームへ展開し（`enemy_active_f` は解決済み `appearF` 基準で二重加算を防止）、未到達 Wave（`startF === null`）の敵はタイムラインへ出現させません。
- 入力データセット（`Rules`, `Convicts`, `Crimebrands`, `ChiefPotestas`, `Modules`, `Stage`, `Roster`, `Chart`）から、すべての Wave 開始・コマンド・着弾ステップ・敵出現／索敵解禁／コア露出／撃破退場・ブレイク開始／終了・マーク／バフ／力場の付与および失効イベントを展開します。
- 展開されたイベントは常に `(abs_f, sub_f, priority, seqOrder)` の昇順で厳密ソートします：
  - `priority = 4〜9`：Wave 開始（4）・敵出現（5）・索敵解禁（6）・コア露出／敵撃破退場（8）・ブレイク／マーク／バフ／力場の期限失効（9）
  - `priority = 10`：コマンド入力、移動、座標ロック、時間停止開始／制御
  - `priority = 20`：ダメージ判定
  - `priority = 30`：コアダメージ、コアブレイク発生
  - `priority = 40`：マーク付与、バフ／デバフ適用、フィールド設置
  - `priority = 50`：召喚物展開、エネルギー回復
- 着弾フレームは `fixed`・`axis_scan`（四捨五入明示）・`distance`（`euclidean` / `manhattan` および `round` / `ceil` / `floor`）の 3 方式に対応し、チャート側 `override_hit_f` が指定された場合はそれを優先します。また `max_seq` および `requires`（枷・専属段階・再構築・刻印）によるステップ／パッシブのフィルタリングを行います。
- **局長権能全 8 種と「能力付与（Empower）」の `+3F` 遅延着弾＆発動時座標ロック**：`empower`（能力付与・味方単体・`+3F` 座標ロック）・`last_stand`（背水の陣・全体与ダメ最大 5 層）・`overlimit`（限界突破・全体【深層狂瞳】ATK `+4%/層`・既定 3 層＝`+12%`・最大 10 層＝`+40%`・`90F`）・`dark_sound`（残響・敵 1 マス・`1 コアダメ`＆破核トリガー連動）・`heal`（回復・味方単体）・`ignite`（起爆・敵十字・2 段防御無視＋`90F` スタン）・`link`（リンク・味方単体・`150F` バフ帯）・`shield`（庇護・味方 3×3・`150F` フィールド帯）の 8 種をすべてタイムラインへ展開します。座標ロック判定は `snapshot_mode: 'on_cast_tile'` を持つ対象味方権能（`empower` 等）のみに限定し、発動フレーム `t`（`pri 10`）で対象座標 `lockedPos` をロックして着弾フレーム `t + delay_f`（`empower` は `+3F`＝残り時間 `-0.20s` 相当）時点で正常着弾（`hit`）・空振り（`missed`）・別味方誤爆（`retargeted`）を決定論的に記録します（他権能への誤爆を構造的に遮断）。権能使用トリガー（`on_potestas`）自体は着弾成否に依らず発動フレーム `t` を起点に発火します。
- **イベント起動型刻印トリガー展開（`on_potestas` / `on_ult` / `on_core_break` / `on_move` / `on_enemy_defeat`）**：タイムライン前方走査中に一次イベントを検知すると編成中全味方の構造化 `CrimebrandTriggerSpec` を検査し、`actor_filter`・`cooldown_f`（CT）・`delay_f`・`duration_f`・`max_stacks`・`unique_in_team`（同一イベント重複発火抑止＋編成単一統合キー `makeBuffStateKey`）・`target_scope`（`other_allies_3x3` は発動時点の装備者周囲 3×3 味方へ付与）に従って `buff_apply` / `buff_expire` / `energy_gain` をタイムラインへ展開します。生成イベントから再帰的にトリガーを再発火させない構造により無限連鎖を遮断します。
- 同一フレーム内で「ダメージ（20）→ 破核（30）→ マーク付与（40）」の順序が厳密に再現されるため、例としてファルル専属 1 爆目のダメージ着弾直後に凍結マークが付与され、2 爆目以降から凍結条件バフが乗る挙動を決定論的に計算できます。
- 任意時点の状態取得 API（`getStateAt(sim, absF, subF, { maxPriority })`）は O(イベント数) の純粋関数として動作し、味方座標（同一フレームの 2 人スワップ `sub_f` → `sub_f + 1` は操作主体の `(absF, subF)` 時点でも押し出し移動を不可分に解決し同マス重複を防止）・直近移動味方（`lastMovedAllyId` ＆由来 `lastMovedAllyProvenance`、スワップ時は押し出された交換相手が採用）・局長権能発動回数（`potestasCastCount`）・味方別必殺発動回数（`ultCastCountByUnit`）・累計撃破敵数（`defeatedEnemyCount`）・編成ユニーク特化種類数（`teamProfessionCount`）・期限切れバフ履歴（`expiredBuffs`）・`last_ult_id` および直前必殺由来（`lastUlt`: `commandId`・`castAbsF`・`castSubF`、`category: 'switch'` では上書きしない）・入力ロック／効果保証残 F・敵の線形補間座標とフットプリント・所属 Wave ID（`waveId`）・撃破退場状態（`defeated`, `defeatedAtF`：`abs_f >= defeatedF` では `defeated = true, targetable = false` となり退場後のコア・マーク・デバフ・単体対象判定対象から除外）・動的コア状態（`none | hidden | exposed | broken`）・残コア数・ブレイク成立由来（`coreBreakProvenance`：最終破核コマンド・発動 F・ブレイク成立 F・寄与削りイベント一覧）・有効なマーク（初回付与由来 `firstProvenance` ＆最新スタック由来 `latestProvenance`）／バフ・デバフ（`firstProvenance` / `latestProvenance`）／フィールド（`provenance`）および同フレームのアクティブイベント列を返します。
- **時刻フォーマット不変条件（`src/engine/time.ts`）**：`formatFramesAsClock(frames, fps)` は必ず整数センチ秒 `totalCs = Math.max(0, Math.round((frames / fps) * 100))` へ変換してから `min = Math.floor(totalCs / 6000)`、`sec = Math.floor((totalCs % 6000) / 100)`、`cs = totalCs % 100` を 2 桁ゼロ埋めして実機タイマー準拠の **`mm:ss.mm`**（例：`02:30.00`, `02:23.87`, `00:06.13`, `00:00.00`）を生成します。これにより浮動小数点丸めによる `01:60.00` 等の不正表記を防止し、負フレームは標準で `00:00.00` へ安全クランプします（`allowNegative` 指定時は負符号付きで出力）。

### 1.2. 戦術リント規則（`src/engine/lint.ts`）
チャート入力および展開済みタイムラインに対して以下の 12 種のタイミング不整合・編成上限超過・実行リスクを自動検出し、発生 `(abs_f, sub_f)`・重大度（`error | warning | info`）・診断コード・該当コマンド ID 付きで報告します。

1. **入力ロック違反（`INPUT_LOCK_VIOLATION`）**：同一コンビクトに対し、直前アクションの `input_lock_f` 未満の間隔で次操作を入力した場合。
2. **効果保証違反（`CANCEL_GUARD_VIOLATION`）**：`cancel_guard_f` 未満のタイミングで行動を上書きした場合。ただし `cancel_mode: 'movement_switch_cancel'` を持つスキル（例：レクイエム必殺 4）の直後に `purpose: 'cancel'` の楽章空切替（`category: 'switch'`）または移動キャンセルが挿入されている場合は正規キャンセルとして許可します。
3. **グローバル入力間隔警告（`GLOBAL_INPUT_GAP_WARNING`）**：全ユニット通算で直前操作から `lint_config.min_global_input_gap_f`（既定 2F）未満の連続入力がある場合に、実機／エミュレータ入力遅延マージン不足として警告します。
4. **対象・状態・Wave 撃破ミスマッチ警告**：
   - `TARGET_NOT_TARGETABLE`：敵の解決済み `targetableF` より前のターゲットロックまたは着弾。
   - `CORE_NOT_EXPOSED`：コア露出状態（`exposed`）以外の生存敵への破核着弾。
   - `MISSING_SYNERGY_MARK`：ダメージ着弾時点（pri 20）でパッシブ・バフ条件式の前提マーク（例：`freeze_mark`）が対象にまだ付与されていない場合の通知（反実仮想評価により当該マーク付与で条件が成立する場合のみ報告）。
   - `TARGET_ALREADY_DEFEATED`（`warning`）：すでに撃破・退場済みの敵（`abs_f >= defeatedF`）に対して攻撃・コア・マーク・デバフ等が着弾した場合の警告。
   - `DEFEAT_BEFORE_APPEAR`（`warning`）：チャート指定の `enemy_defeats[enemyId]` が解決済み出現フレーム（`appearF`）より前、または `wave_clears[waveId]` が同 Wave の最終敵出現フレーム（`theoreticalEarliestClearF`）より前に設定されている矛盾の警告。
   - `ECB_NOT_UNLOCKED`（`warning`）：編成の `ecb_level === 0`（専属未開放）のコンビクトに対して `category === 'ecb'` の専属アクションがチャート上で入力されている矛盾の警告（タイムライン展開側でも当該専属ステップをスキップ記録）。
   - `POTESTAS_MISSED`（`warning`）：座標ロック型の局長権能（例：能力付与 `+3F`）の着弾時点で、ロック座標 `lockedPos` に味方が不在のため空振り・不発になった場合の警告。
   - `POTESTAS_RETARGETED`（`warning`）：座標ロック型の局長権能の着弾時点で、`target_unit` で意図した味方本人ではなく別の味方が `lockedPos` に立っていたため誤爆着弾した場合の警告。
   - `CRIMEBRAND_COPY_LIMIT_EXCEEDED`（`warning`）：**在庫プール（`owner_id`）単位**で `max_copies` が定義された刻印（1 セット限定刻印など）の同時装着人数が `max_copies` を超過している場合の非破壊警告（対象刻印名・装着中の味方名一覧・上限数を日英ローカライズ報告。自前 `'self'` と助戦 `'assist:...'` は別在庫プールのため重複装着を正規仕様として許可し、同一 `owner_id` 内の重複時のみ発報。なお効果の `unique_in_team: true` は実機仕様どおり全プール横断で編成全体 1 回のみ適用を維持する。試算上の柔軟性のため `safety_guard` での致命的棄却にはしない）。

### 1.3. 基礎ステータス補間・眼目の鍵（充溢・緑値）・攻防減算＆5%保底・ダメージ内訳算出（`src/engine/stats.ts`, `src/engine/breakdown.ts`, `src/engine/expr.ts`）
- **基礎ステータス成長補間（白値）＆ 眼目の鍵・充溢（緑値）の厳密分離（`src/engine/stats.ts`）**：
  - `interpolateBaseStat(lv1Value, lv90Value, level)` はランク 0→1→2→3 昇格ジャンプ込みの区分線形成長曲線（`BASE_STAT_GROWTH_ANCHORS`：将来実機検算で定数差し替え可能）により単調増加補間を行い、`level <= 1` で厳密に `lv1Value`、`level >= 90` で厳密に `lv90Value` を返します。
  - `resolveConvictEffectiveBaseStats(convict, rosterEntry)` は `convict.base_stats` 未定義時は `null` を返し、定義時は純粋白値 `base.atk = rawLevelAtk + compliance_atk_bonus + reforge_atk_bonus` と眼目の鍵（緑値）`overflowBonusPct = level === 90 ? OVERFLOW_STAT_BONUS_TABLE[overflowLevel] : 0`（`[0, 0.03, 0.06, 0.10]`）を厳密分離して返却します。**充溢は白値へ一切混入せず**、白値参照ギミックに影響しません。
  - `collectEquippedCrimebrandSlotStats(rosterEntry, crimebrandMaster)` および `resolveSlotStatTargetBucket` が装着刻印の部位 I / II / III 最大強化ステータス（`atk_pct`, `dmg_up`, `skill_dmg`, `normal_dmg`, `magic_dmg`, `physical_dmg`, `elemental_dmg`, `freeze_dmg`, `summon_dmg` 等）を集計・バケット解決します。
- **攻防減算・`atk_pct` 二重計上ゼロ保証・凍結 MDF 減算・最低保証 5% 保底・刻印 `slot_stats` 合算（`src/engine/breakdown.ts`）**：
  - `evaluateDamageBreakdown` は後方互換の `DamageEvalOptions`（`enemyDefOverride?: number | null`, `enemyMdfOverride?: number | null`, `includeCrimebrandSlotStats?: boolean` 既定 `false`）を受け取り、既定オプションかつ `overflow_level = 0` では従来の `totalEffectiveMultiplier`・`buckets` と小数点以下まで 100% 完全一致します。
  - コンビクト充溢 `overflowBonusPct`（Lv90 かつ `1..3` 時）および刻印部位 `slot_stats`（`includeCrimebrandSlotStats: true` 時）の `atk_pct` はスキル・枷・刻印セット効果と同一の `atk_pct` 乗区（緑値 `atkPctUp`）へ加算・希釈されます。実ダメージ算出時は `atk_pct` を除いた乗区積 `multiplierWithoutAtk` を用いて `finalAtk = baseAtk * (1 + atkPctUp) * Math.max(0, 1 - atkPctDown) + atkFlat`、`finalDef = defenseKind === 'true' ? 0 : Math.max(0, enemyBaseDef * (1 - defDownPct) * (1 - penetrationPct) - penetrationFlat)`、`effectiveAttackTerm = Math.max(finalAtk - finalDef, finalAtk * 0.05)`、`estimatedDamage = Math.max(1, effectiveAttackTerm * multiplierWithoutAtk)` と算出し、防御 0・固定 ATK 0 条件で `estimatedDamage === baseAtk * totalEffectiveMultiplier` となる二重計上ゼロを構造保証します。
  - 魔法ダメージ（`defenseKind === 'magic'`）で対象敵に `freeze_mark` が `k` 層（`1..5`）付与されている場合は自動的に MDF `-2% × min(k, 5)`（最大 `-10%`）を `defDownPct` へ反映し、物理・防御無視ダメージには誤適用しません。
- `evaluateDamageBreakdown(state, rules, dataset, casterId, actionId, targetEnemyId, options?)` は、`Rules.buckets` の合成則および `Rules.tag_implications`（例：`burn -> magic`, `freeze -> magic`, `wind_erosion -> physical`）に従って各乗区を評価します。
- **乗区合成則**：
  - `sum`：`1 + Σ(active values)`。各有効エントリについて、その項を除いた乗区合算に対する加算希釈後の実質伸び率（`effectiveGainPct`）を算出します。
  - `mul`：`Π(1 + active value)`。
  - `max`：乗区全体（`combine === 'max'`）または同一 `max_group`（および `combine_override === 'max'`）内で最大値のみを `status: 'active'` として採用し、劣後したエントリを `status: 'discarded_by_max'` および比較勝者の理由付きで保持します。
  - `replace`：後続の有効値で上書きし、置換された項を理由付きで保持します。
- **条件未達トレーシング・編成パラメータ連動・他味方刻印の `team` / `other_allies` ＆ `unique_in_team` 評価・空間＆戦闘状態コンテキスト**：条件式を満たさないバフや未ブレイク時の `core_break_mul`（ブレイク時は ×1.5 相当を `active`、未ブレイク時は残コア数等の理由付きで `inactive_condition`）だけでなく、枷数不足や専属未開放（`ecb_level === 0`）により未適用となったパッシブ・専属由来バフも `inactive_condition`（日英理由文付き、`conditionExpr` 非付与で誤ニアミス検出を防止）として保持します。また攻撃者本人の刻印（`scope: 'self' | 'team'`）に加えて、他味方が装備する `scope: 'team' | 'other_allies'`（および敵対象 `enemy` / `all_enemies`）刻印のモディファイアも乗区へ反映し、`unique_in_team: true` の刻印は同 ID を編成内で 1 回のみ適用して二重加算を防止します（`on_enter` およびイベント起動型刻印でも同一制約を適用）。さらに `resolveDamageMultiplier` / `resolveModifierValue` によりオプショナルな Lv 別倍率配列を現在編成から解決し、式評価コンテキストへ `bearer`（装備者スナップショット：`id`, `pos`, `tendency` / `profession`, `ult_cast_count` 等）・`caster`・`target`（`pos`, `footprint` 含む）・`battle`（`last_moved_ally_id`, `potestas_cast_count`, `defeated_enemy_count`, `team_profession_count`, `alive_enemy_count`, `ult_cast_count`）および事前計算プロパティ（`is_in_front_of_bearer`, `caster_in_bearer_3x3`, `enemy_in_bearer_3x3`, `caster_is_last_moved`, `bearer_unique_profession`, `caster_unique_profession`）を公開します。
- **未解析ステータスへの安全フォールバック**：対象敵の `stats.def / mdf / hp` のいずれかが `null` の場合は防御減衰を省略し、`mode: 'multiplier_only'`（実効倍率モード）で返却します。実数値が揃っている場合は `mode: 'estimated_damage'` を返却します。
- **依存由来トレーシング（`dependencies?: DependencyTrace[]`）**：各 `BucketEntryTrace` に後方互換のオプショナル項目 `dependencies` を付与し、`core_break_mul`（ブレイク成立コマンド由来）、マーク条件成立パッシブ／バフ（対象マークの初回付与／スタック由来）、`caster.last_ult_id` 条件成立パッシブ（直前必殺コマンド由来）、`battle.last_moved_ally_id` 条件成立刻印（直近移動コマンド由来）、力場・時限バフ／デバフ・イベント起動型刻印（起動元コマンド由来）、および動的依存を持たない常駐効果（`passive_always`）を自動紐付けします。また `DamageBreakdown.evalMaxPriority` に評価時の優先度上限を記録します。
- **安全な条件・数式評価（`src/engine/expr.ts`）**：トークナイザ＋再帰下降パーサ＋評価器により、`eval()` / `new Function()` を一切使用せず式を評価します。空間判定用のホワイトリスト純粋関数（`manhattan_dist`, `chebyshev_dist`, `is_within_3x3`, `is_within_manhattan`, `is_in_front_of`）を内蔵し、プロトタイプ汚染キー（`__proto__`, `constructor`, `prototype`）・未登録関数・ゼロ除算・`NaN`・`Infinity`・構文エラー・未知識別子はすべて型付きエラー（`{ ok: false, error }`）として安全に遮断します。

### 1.4. ダメージ台帳＆累積集計エンジン（`src/engine/damage_ledger.ts`）
- **`buildDamageLedger(sim, rules, dataset, locale?, evalOptions?)`**：タイムライン上の全 `dmg` 効果イベントを `(abs_f, sub_f, priority, seqOrder)` 順に走査し、出現済み・索敵解禁済みかつ未撃破（`appeared && targetable && !defeated`）の敵インスタンスごとに着弾時点スナップショット（`getStateAt(sim, hit.absF, hit.subF, { maxPriority: 20 })`）で `evaluateDamageBreakdown`（`evalOptions` 連携）を評価し、`effectiveMultiplier` と `estimatedDamage` を併載した `DamageHitRecord[]` および重複排除済みのダメージ発生フレーム一覧（`damageFrames`）を事前構築します。
- **`summarizeEnemyDamageAt(ledger, absF, subF)`**：指定時点 `(absF, subF)` 以前（`<=`）に発生した全ヒットから、敵インスタンスごとに累積実効倍率（`totalEffectiveMultiplier`）・累積推定実ダメージ（`estimatedDamage`）・累積ヒット数（`hitCount`）・味方別寄与内訳（`byCaster`：`sharePct`, `estimatedDamage`, `estimatedDamageSharePct`）・ちょうど現在フレームのヒット一覧（`hitsAtCurrentFrame`）・現在までの履歴（`recentHits`）・譜面全体の履歴（`allHits`）および全体合算（`totalEstimatedDamage`）を算出します。0F や未着弾時点でも NaN なくゼロ値を安全返却します。

### 1.5. 選択ヒット専用・依存因果グラフビルダー（`src/engine/causal_graph.ts`）
- **`buildBreakdownCausalTimeline(sim, rules, dataset, breakdown, options?)`**：選択中（または試算中）の `DamageBreakdown` とタイムライン全体から、React/DOM 非依存で専用フォーカス図データ（`BreakdownCausalTimeline`）を決定論的に生成します。
  - **自動フォーカス時間窓（`windowStartF` / `windowEndF`）**：主攻撃の発動 F〜着弾 F・関与する全依存イベント・直後のニアミスイベントを適切な左右余白付きで収めます。
  - **主攻撃メタデータ（`primaryAttack`）**：実着弾コマンド（`isSimulated: false`、`commandId`・`castAbsF`・`hitAbsF`・`delayF`）と、現在 F に着弾コマンドがない手動／待機試算（`isSimulated: true`）を明確に区分します。
  - **状態成立単位の動的依存グルーピング（`activeDependencies`）**：同一の「発動コマンド → 状態成立（例：`92F` 凍結マーク付与）」に複数の乗区エントリが依存している場合、状態成立ノード単位に集約して `bucketIds` / `entryLabels` / `contributedEntries` を束ね、図の冗長・乱立を防止します。
  - **ニアミス依存検出（`nearMissDependencies`）＆未発動分類（`neverTriggeredEntries`）**：`status === 'inactive_condition'` のエントリに対し、反実仮想評価を伴う未来イベント探索を行い、同フレーム優先度差による未達（`same_frame_after_hit`、例：`pri 20` 着弾直後の同 F `pri 40` マーク付与や `pri 30` コアブレイク）と直近フレーム遅刻（`upcoming_after_hit`、例：あと `+2F` でコアブレイク）を構造化抽出するとともに、着弾直前（`horizonF` 以内）に期限切れとなった時限刻印・バフ／デバフを `expired_before_hit`（例：`1F` 早く切れた）として検出します。未来にも発生しない項目は `never_triggered` として分離します。
  - **常駐効果一覧（`alwaysOnEntries`）**：動的コマンドに依存しない常駐パッシブ・枷効果等を分離整理します。

### 1.6. 最適刻印ファインダー純粋探索エンジン（`src/engine/crimebrand_finder.ts`）
- **合法 3 枠パズル組み合わせ生成（`generateValidCrimebrandLoadouts`）**：刻印マスタからスロット I / II / III（`1 | 2 | 3`）が重複せず同一刻印 ID を重複含まない全合法組み合わせ（`3枠×1`, `2枠+1枠`, `1枠×3`, `2枠のみ`, `1枠×2`, `1枠のみ`, `空手`）を正規化キーで重複なく列挙します。`excludeCrimebrandIds`（他味方装着済み刻印除外）、`allowedRarities?: readonly ('S' | 'A' | 'B')[]`（探索対象レアリティ絞り込み、未指定時は全レアリティ対象）、および `maxLoadouts`（既定 `400`）に対応し、全 104 刻印投入時の組み合わせ爆発（1,800 通り超）を 7 種のスロット型ごとの寄与見込みヒューリスティック（現行チャートで発火不能な構造化トリガーの寄与を 0 評価）による決定論的事前枝刈りで防止しつつ、`wasPruned`・`evaluatedCount`・`totalLegalEstimate` を返却します。枝刈りや除外・レアリティフィルタの有無にかかわらず対象キャラの現行装備（`baseline`）は必ず評価集合へ含めます。
- **一次イベント事前判定による不要フル再シムの安全スキップ＆評価指標切替（推定実ダメ ⇔ 実効倍率）・在庫プール連動グレーアウト保持・未所持除外・多軸ランキング算出（`findOptimalCrimebrands`）**：`mode: 'single_hit' | 'chart_total'`、`evaluationScope: 'self' | 'team_total' | 'target_ally'`、後方互換の評価指標 `scoreMetric?: 'multiplier' | 'estimated_damage'`（既定 `'multiplier'` で既存互換、UI 既定では `'estimated_damage'` かつ `includeCrimebrandSlotStats: true` で部位ステ `ATK+6%` / `与ダメ+10%` や高防御レバレッジ・眼目の鍵緑値希釈まで含めて厳密ランキング評価し、全候補およびベースラインへ `estimatedDamage` と `multiplierScore` の双方を併載、事前枝刈りヒューリスティックにも部位ステを加味）、仮想敵 `enemyDefOverride` / `enemyMdfOverride`、後方互換の `enforceCopyLimit?: boolean`（既定 `true`：対象キャラと**同一 `owner_id` プール**に属する他味方がすでに `max_copies` 以上装着している 1 セット限定刻印を `copyLimitConflictMap` として検出し、探索集合から消去せず評価対象へ残した上で `isCopyLimitBlocked: true`・`availableRank: null`・`copyLimitConflicts` 付きで返却。装備可能な通常候補 `!isCopyLimitBlocked` を確実に最大 `topN` 件確保して `availableRank: 1, 2, ...` を割り当てつつ、その最下位スコア以上に入る上限競合候補を最大 6 件までスコア順の該当位置へ混ぜることで、装備可能 `topN` 枠を一切圧迫せずに占有中の上位限定刻印を可視化する。別在庫プールである助戦⇔自前間は競合扱いしない）、および `excludeCrimebrandIds?: ReadonlySet<string>`（未所持刻印除外：UI 側では助戦キャラ選択時に自前未所持リストを自動バイパス）を受け取り、乗区希釈・条件式・`on_enter`／イベント起動型トリガーの持続期限＆CT＆スタック・編成全体横断の `unique_in_team` 制約を厳密に反映したランキング `CrimebrandFinderResult` を返却します。中立スナップショット高速経路でも `slot_stats`・眼目の鍵緑値・仮想敵防御・`estimated_damage` が手動フル再シミュレーションと 100% 数値一致することを保証します。
- **決定論的ソート・補助参考抽出・日英ローカライズ**：同点時は「現行装備優先 → スロット充足数降順 → ID 辞書順」で完全決定論的に整列し、`baseline.score === 0` 時は `deltaPct` を安全に `null` とします。またエネルギー回復・破核・召喚系（`energy` / `core_break` / `summon` タグ）の刻印を `utilityReferences` としてレアリティフィルタ整合・現行装備とのスロット適合メモおよび一括試着候補付きで別枠返却します。

### 1.7. 計算エンジンのロケール対応（`src/i18n/` 純粋コア連携）
- `getStateAt`・`lintTimeline`・`evaluateDamageBreakdown`・`buildDamageLedger`・`buildBreakdownCausalTimeline`・`findOptimalCrimebrands`・`checkRequires` の各純粋関数は、後方互換のオプショナル引数 `locale?: Locale`（既定 `'ja'`）を受け取ります。
- エンジン本体は React/DOM 非依存の `src/i18n/index.ts` のみを参照し、`LocaleContext.tsx` 等の React 層へは一切依存しません。
- `locale: 'en'` 指定時は、YAML 内の `LocalizedText`（キャラ名・敵名・乗区ラベル・モディファイア名・力場名・`rules.mark_labels`）およびエンジン生成文（リント警告・MAX 破棄理由・条件未達理由・ニアミスバッジ／詳細・最適刻印ハイライト／未発動理由／適合メモ）を英語で返却しつつ、実効倍率・リント診断コード・イベント順・依存件数・刻印ランキング順などの計算結果は `ja` と完全一致します。

### 1.8. 将来拡張アーキテクチャ（スキーマ受け皿対応済み）
- **Event Bus**：`BATTLE_INIT`, `ON_ENTER`, `ON_DEATH`, `ON_REVIVE`, `SKILL_CAST`, `DAMAGE_DEALT`, `CORE_DAMAGE_DEALT`, `CORE_BROKEN`, `MARK_APPLIED`, `FIELD_REMOVED`, `HP_CHANGED`, `SHIELD_CHANGED` を内部キューで配送し、`icd_f`（内部クールダウン）と最大連鎖深度ガードで無限ループを遮断します。
- **1D パス積分**：減速・凝霜・ブロック・恐怖状態による敵移動速度係数をフレームごとに積分し、`enemy_active_f` 停止と連動させます。
- **再構築パッチ動的マージ**：編成で選択された排他 `slot` ごとの `reconstructions` パッチをコンビクト定義へ純粋関数的に合成します。
- **ステータス変換・蘇生ライフサイクル・召喚物継承・エネルギー 4 系統**：
  - `stat_transfer` による発動時スナップショット／動的ステ変換。
  - `battle_init`（戦闘通し管理、`reset_on_enter: false`）と `on_enter`（蘇生時再発火）の厳格分離。
  - 召喚物の `inherit` 設定に基づくステータス・バフのスナップショット継承。
  - 自然回復・即時獲得・周期獲得・回復効率補正の 4 系統エネルギー追跡。

---

## 2. Web UI / UX 仕様

### 2.1. 3 ペイン動的フルハイト構成（`100vh`）とタイポグラフィ／UI 表示倍率基準
固定ピクセル高さによる余白死蔵を避け、ビューポート全体に以下を収めます（`src/ui/styles.css`）。配色はダークテーマ基調の高コントラスト設計、日本語フォントスタックは `'BIZ UDPGothic', 'Meiryo UI', 'Yu Gothic UI', sans-serif` とし、バージョン表記は `src/ui/version.ts` 経由で `package.json` と自動同期します。

- **左右ペイン配置（既定：左インスペクタ 45% ／ 右 2D 盤面 55%）＆ 左右入替永続化（`PaneLayoutOrder`）**：
  - 実機リプレイの視線導線（左にアクション手順・右に盤面・画面右下に大型丸型局長権能ボタン）に合わせて、既定レイアウトを `inspector-left`（左：インスペクタ `minmax(380px, 45fr)` ／ 右：2D タクティカル盤面 `minmax(360px, 55fr)`）とします。
  - `src/ui/view_helpers.ts` の `normalizePaneLayoutOrder` / `togglePaneLayoutOrder` / `loadPaneLayoutOrder` / `savePaneLayoutOrder` により、`PaneLayoutOrder = 'inspector-left' | 'board-left'` を `localStorage` キー `ptn_simulator:pane_layout` へ安全永続化（破損・例外時は `'inspector-left'` へフォールバック）します。ヘッダ右側ユーティリティの **`[⇄ 左右入替]`**（EN: `⇄ Swap Panes`）ボタンから 1 クリックで従来の `board-left` 配置とも相互切替でき、CSS `order` 切替によりコンポーネントの再マウントや内部状態喪失を防ぎます。
  - 盤面の固定高さルールは物理位置クラスではなく意味クラス `.pane-board .pane-header` / `.board-footer` で定義し、左配置・右配置のどちらでも `.board-canvas-wrap` の寸法変動 **0px** を厳密維持します。
- **タイポグラフィ基準と `--ui-scale` 比例制御**：ルート要素に `font-size: calc(14px * var(--ui-scale))` を設定し、既定倍率（`100%`）の時点で本文・ログ行・計算式カード内訳・累積履歴・ボタン・セレクトを `14px〜15px` 相当、補助テキスト・バッジ・タイムライン目盛りおよびピンラベルを原則 `12px〜13px` 以上（`11px` 未満を排除）、メイン時計および実効倍率の主数値を `22px〜26px` 相当で描画します。
- **UI 表示倍率切替（`100% / 115% / 130%`）＆ 多言語切替（`JA / EN`）**：
  - `src/ui/view_helpers.ts` の `cycleUiScale` / `loadUiScale` / `saveUiScale` により UI 表示倍率の 3 段階循環および `localStorage` 永続化を行います（ストレージ利用不可時や破損値・未知の値でも例外を投げず安全に `1.0` へフォールバック）。倍率変更時はヘッダ・右ペイン・タイムラインの文字・トラック高・ルーラー目盛り間隔・コントロール高・カスタムツールチップが破綻なく比例スケールします。
  - `src/i18n/resolve.ts` の `cycleLocale` / `normalizeLocale` / `loadLocale` / `saveLocale` と `src/i18n/LocaleContext.tsx`（`LocaleProvider` / `useLocale`）により、表示言語（`ja` 既定 ⇔ `en`）の即時切替・`localStorage` 永続化（破損／例外時は `'ja'` へ安全フォールバック）・`document.documentElement.lang` 同期を行います。全 UI 文言は `src/i18n/locales/{ja,en}.ts` へ完全集約し、`Record<MessageKey, string>` によるコンパイル時キー一致と単体テストによるプレースホルダ一致を保証します。
- **アプリ共通カスタムツールチップ基盤（`src/ui/TooltipLayer.tsx`, `computeTooltipPosition`）**：ブラウザ標準の `title` 属性および SVG `<title>` による極小・白背景・遅延表示を全 UI で廃止し、React + CSS のみの大型ダークテーマ・カスタムツールチップへ統一します。フォントサイズはルートの `--ui-scale` に連動する `rem` 基準（タイトル `1.02rem` 太字・本文 `0.98rem` 以上＝`100%` 時 `13.7px〜14.3px`）、`pointer-events: none`・最前面 `z-index`・複数行改行および最大幅折り返しを備え、ホバーおよびキーボードフォーカス（`:focus-visible`）で遅延なく即時表示されます。座標は純粋関数 `computeTooltipPosition` がカーソル位置（またはアンカー矩形）と実測寸法から右端左反転・下端上反転・狭ビューポート全辺クランプを算出して画面 4 辺からの 1px はみ出しも防止し、`pointerleave`・スクロール開始（capture 監視）・ホイールズーム・クリック・ウィンドウ `blur`・`Escape` キー・アンマウント要素検出によりゴースト残留を防止します（全グローバルリスナーはアンマウント時に完全解除）。

1. **上部ヘッダ（`src/ui/HeaderBar.tsx`）**：
   - チャート切替（既定：`yakuzo_sample`）、**`[編集モード]` トグル（既定 OFF）** ＆未保存変更時の **`変更あり` バッジ**、**実機準拠 `mm:ss.mm` 残り時間（大表示）**＋副表示 `(abs_f / sub_f / 経過 mm:ss.mm)`（時停 `sub_f > 0` では枠をアクセント強調）、時間表記切替（残り時間 `mm:ss.mm` → 経過時間 `mm:ss.mm` → 整数 F）、**左右ペイン入替ボタン（`⇄ 左右入替` / `⇄ Swap Panes`）**、**UI 表示倍率切替ボタン（`文字 100%` / `Text 100%`）**、および **言語切替ボタン（`言語: 日本語` ⇔ `Lang: EN`）** を配置します。
   - 編集モード ON 時（または未保存変更あり時）は編集ツールバーを展開し、**`Undo`** / **`Redo`** / **`元に戻す（リセット）`** / **`スキルUI: キャラ横 ⇔ 下ドック`**（編集モード ON 時・`localStorage` 永続化） / **`YAMLコピー`**（コピー完了フィードバック付き） / **`YAML保存`**（`URL.createObjectURL` ダウンロード後即時 `revokeObjectURL` 解放）を提供します。別チャートへの切替およびローカル YAML 再読込時は、新しいチャートに対して編集状態・履歴をクリーンにリセットします。
   - `requestAnimationFrame` による 15fps 再生・一時停止（終端自動停止）、再生速度切替（`0.25x / 0.5x / 1.0x`）、前後イベントスナップおよびダメージ発生フレーム専用スナップ（`[◀ 前DMG]` / `[次DMG ▶]`）、**ダメージ表示指標トグル（`倍率` ⇔ `推定ダメ`：`DamageDisplayMode`・`localStorage` キー `ptn_simulator:damage_display` 永続化・タイムラインヒットチップ／盤面敵カード累積値／盤面ダメージポップアップ／かんたんリプレイヒットチップ／ログ DMG バッジを連動切替）**、移動ログフィルタ（既定：モーキャンのみ ⇔ 全移動表示）。
   - **解像度表示切替（初期値 `3`）**：
     - `1: かんたんリプレイ`：高密度アクションストリップで操作手順・残り時間／フレーム・指定マス＆対象・与ダメ倍率／破核／権能成否を一望し、ホバー＆タップで 2D 盤面をライブハイライト連動。
     - `2: バフ帯`：タイムライン上のコア露出・ブレイク・力場／バフ帯を強調し、ログを主要アクションとブレイク節目中心に整理表示。
     - `3: 15fps詳細`：全入力ロック帯・効果保証帯・全着弾ピン・リントマーカー・詳細ログを表示。
   - **ローカル YAML 読込（`src/ui/yaml_upload.ts`）**：ドラッグ＆ドロップまたはファイル選択ボタンからチャート／ステージ／編成／マスタ YAML を読み込み、既存 `safety_guard`＋Zod 検証を通してメモリ上へ反映（同一 ID の上書き読込・バンドル初期データへのリセットに対応）。
2. **2D タクティカル盤面 SVG（既定：右ペイン・左右入替可：`src/ui/TacticalBoard.tsx`）**：
   - `stage.grid` に基づく盤面グリッド（標準サンプルステージは 8×5 盤面、`y = 0..4`。出怪口・通行不可・局長マスを区別）、マルチ Wave ステージ時の盤面ヘッダ **現在 Wave バッジ（例：`Wave 2 / 3`・累積ロス表示・詳細カスタムツールチップ）**、設置中の力場（`fields`）範囲オーバーレイ、現在フレームの発動／着弾矢印と効果範囲ハイライト、味方コンビクト（特化エンブレム円ノード＋下部フルネームピルによる文字切れゼロ表示・発動／遅延着弾／ロック残 F バッジ）、敵インスタンス（`1x1` / `2x2` / `3x3` 等の占有フットプリント全体、動的フォントサイズによるフルネーム表示、未出現および撃破退場済み `defeated === true` は非表示、索敵解禁前は半透明＋未索敵バッジ、コア状態バッジ、マークスタックバッジ、カスタムツールチップへの所属 Wave 名・撃破予定時刻併記）を描画。
   - **巨大ボス重なり配置（`allow_ally_overlap: true`）の 2 層レイヤー分離描画**：`black_abyss_yakuzo.yaml` の `boss_yakuzo`（`4×5`, `x = 4..7, y = 0..4`）のように `allow_ally_overlap: true` が指定された巨大ボスは、①下層（ダメージ判定床レイヤー、`pointer-events: none`：占有フットプリント全マスへ半透明クリムゾン床＋斜線ハッチ＋各マス補助枠＋外枠を描画して範囲攻撃判定域を明示）と、②ボス情報カード（`x = 6..7` 側の上部へコンパクト配置：ボス名・コア状態・累積倍率・マークを表示し、クリックでターゲット選択＆`[計算式]` 連携可能、`x = 4..5` の味方操作域と非干渉）へ 2 層分離します。味方コマおよび通常雑魚敵は常に巨大ボス床より前面（味方コマが最前面）に描画されるため、`x = 4..7` 上での味方 D&D・スワップ・スキルドロップが完全に機能し、`.board-canvas-wrap` の **0px レイアウトシフト不変条件** も厳守します。
   - **「発動」と「遅延着弾」の明確分離と `y = 0` 最上段クリップ防止（`getBoardActorActivitiesAt`, `computeAllyBadgeStackLayout`）**：味方コマの状態を、コマンド入力・発動フレーム（青〜シアン系の **`発動`** バッジ、`delayF === 0` の即時着弾は発動側へ統合）と過去フレーム発動スキルの遅延着弾フレーム（橙〜赤系の **`着弾 (+24F)`** バッジ）へ分離して表示します。発動と別コマンドの遅延着弾が同一フレームに重なった場合（`mode: 'both'`）は両バッジおよび `LOCK NF` バッジを縦に重なりなく積み上げ、`BOARD_PAD_TOP = 38` と `computeAllyBadgeStackLayout` の安全クランプにより `y = 0` 最上段マスでの 3 段同時表示でも SVG `viewBox` 上端（`y >= 2`）でクリップされないことを保証します。また同一コマンド×同一対象の攻撃矢印は最高優先度 1 本へ集約し、中点付近のピルおよびカスタムツールチップにスキル識別＋遅延（例：`#2 +24F` / `seq1 +5F`）を表示するとともに、`hoveredCommandId` 一致時に矢印とコマを強調発光します。
   - **敵サイズ別密度制御と境界収容**：`1×1` コマでも名前・累積 DMG バッジ・付与マークバッジがコマ境界内に収まるよう密度制御し、マーク数が多い場合は最大表示数を制限して `+N` オーバーフローバッジ＋カスタムツールチップ（全付与マーク・残時間・発生源・コア詳細・累積ダメージ内訳）へ集約します。設置中の力場ラベルにもカスタムツールチップを備えつつ、範囲オーバーレイ自体はクリック・ホバー透過を維持します。大サイズ敵を背面・小サイズ敵を前面に描画して重複時のクリック性を保ちつつ、選択・ホバー中の敵輪郭を非遮蔽の前面リングで明示します。
   - **累積ダメージ＆衝突回避ポップアップ（`layoutBoardPopups`）**：各敵コマ上に現在フレームまでの累積実効倍率バッジを常時表示し、当フレームでダメージ着弾中の敵はヒットフラッシュ枠と最前面のダメージポップアップバッジ（例：`DMG +38.55x`、同 F 複数ヒット時は合算＋件数）で強調表示します。敵同士が重複した際も、`layoutBoardPopups` によりポップアップ同士および他敵の重要バッジ領域との矩形衝突を回避して盤面ビューポート内へ自動オフセット配置し、退避時は細い引き出し線とアンカー点で発生元敵と視覚的に結びます。
   - **選択＆ホバー双方向連動（クモの巣防止）**：
     - 未選択時は供給ラインを描画せず視認性を維持。
     - 敵コマをタップすると右ペインを `[計算式]` タブへ自動切替し、有効なバフ／デバフ／マーク／力場の発生源から対象敵への供給ラインを盤面上に描画。
     - 味方コマをタップするとその味方を選択し、関与する対象ライン・力場を強調表示。
     - 計算式インスペクタ内の乗区カード・発生源エントリ・味方別寄与行へホバーすると、対応する `sourceUnitId` の盤面コマおよび下ペインのタイムライントラックが同時に発光します。
   - **レイアウト不変オーバーレイ層・大型丸型局長権能・スキルパレット 2 方式切替・アクティブ化起点オートホールド（`src/ui/TacticalBoard.tsx`, `src/ui/BoardActionDock.tsx`, `src/ui/useChartEditor.ts`, `src/ui/chart_editor.ts`, `src/ui/view_helpers.ts`）**：
     - 盤面ラッパー（`.board-canvas-wrap`）を `position: relative` とし、上部フローティング案内バナー（盤面マス指定中・ターゲティング待機中・操作中ポーズ）、キャラ横スキルポップアップ、および右下固定の大型丸型「局長権能」ボタンをすべて `position: absolute` オーバーレイ層として描画します。さらに `.pane-board .pane-header`（`height: calc(38px * var(--ui-scale))`・中のバッジ／`選択解除` ボタン高も固定枠内へ収容）および `.board-footer`（`height: calc(32px * var(--ui-scale))`・折り返し禁止＋省略時 `useTooltip`）へ厳密な固定高さを設定することで、左配置・右配置を問わず観覧モード・編集モード・キャラアクティブ中・ターゲティング中・座標ピックアップ中・かんたんリプレイハイライト中のすべての状態遷移において 2D 盤面 SVG の描画寸法とタイル位置が **0px 変動** となることを保証します。
     - **かんたんリプレイ連動ライブハイライト層（`highlightedActionPreview`）**：インスペクタの「かんたんリプレイ」ストリップ行へホバー（`source: 'hover'`）またはタップ（`source: 'pin'`）すると、SVG 内部オーバーレイ層（`pointer-events: none`・0px レイアウト不変）に指定マス発光パルス枠＋viewBox 収容ラベルピル（例：`(6,1) 必殺` / `固定 (3,2) 権能`）、効果範囲マス群（`areaCells`）、移動矢印／2人スワップ双方向矢印（`⇄`）、スキル発動元→指定マス補助線、および発動キャラ（＋スワップ交換相手）のリングを即座に描画します。ピン留めは手動シーク・再生再開・盤面クリック・再クリック・`Escape` で自然解除されます。
     - **右下固定・大型丸型「局長権能」ボタン（編集モード ON 時・1 戦闘 1 種類）**：盤面右下に `--ui-scale` 連動の正円ボタン（`60px × var(--ui-scale)`）を現在装備中の 1 種類のみ固定配置します（複数権能の横並び配置は廃止）。象徴アイコン＋短縮名＋下端 `[F]` バッジを備え、ホバー時は共通カスタムツールチップで正式名称・効果説明・操作案内を表示し、クリック待機または `F` キー押下中は発光リング＋パルス強調で待機状態を明示します。装備権能は編成の `roster.chief_potestas`（未指定時はマスタ先頭）で初期化され、右ペイン `[編集]` タブ上部の「装備中の局長権能」セレクトから即座に切替可能です。
     - **コンビクト・スキルパレット 2 方式切替（`SkillPaletteMode = 'popup' | 'dock'`、既定 `'popup'`）**：ヘッダ編集サブ行のワンクリック切替トグルと例外安全な `localStorage` 永続化（`loadSkillPaletteMode` / `saveSkillPaletteMode`、破損・不可時は `'popup'` へ安全フォールバック）を提供します。
       - **`キャラ横ポップアップ`（`popup`・既定）**：編集モード ON かつ味方コンビクトがアクティブな時、純粋座標算出関数 `computeBoardUnitPopupPosition` によりコマの隣（基本は右側、右端近傍は自動左反転、上下端クランプ、右下丸型局長権能ボタン領域との非衝突回避）へ全非移動アクション（必殺技・専属・楽章切替・自己バフ等）をフローティング表示します。スキルボタンから D&D を開始した瞬間またはターゲティング待機に入った瞬間にポップアップを即座に非表示にして盤面と範囲プレビューを完全に解放します。
       - **`盤面下ドック`（`dock`・切替選択時）**：盤面下に固定高さ（`52px × var(--ui-scale)`・横スクロール安全対応）の `BoardActionDock`（コンビクト切替チップ＋アクティブコンビクトの全非移動スキルバー、局長権能重複なし）を表示し、キャラ選択有無による盤面ガタつきを防止します。
     - **味方コマ直接 D&D 移動**：`3px` 以上の移動でドラッグを開始し、SVG 座標逆変換と共通純粋占有解決ヘルパ `resolveBoardOccupantAtTile` により配置可能（緑〜シアン枠）・別味方スワップ（アンバー枠＋双方向 `⇄` 矢印＋交換相手名バッジ）・配置不可（赤枠：`blocked_tiles` / `spawn_tiles` / `chief_pos` / 盤面外）をリアルタイムプレビュー表示します。`0F` では `initial_positions` 更新／初期座標スワップ、`absF > 0` では移動コマンド追加／同 F 上書き（同一フレームの既存スワップ押し出し移動 `sub_f + 1` を含む重複統合クリーンアップ付き）・2 人同時スワップ移動を 1 Undo ステップで確定します（2 人スワップ時は操作主体を先 `sub_f: baseSubF`、押し出された交換相手を後 `sub_f: baseSubF + 1` の順に生成し、`getStateAt` および `deriveAllyPositionsAt` でも同フレーム時点で不可分解決して同マス重複ゼロおよび `lastMovedAllyId === 押し出された側` を保証します）。
     - **キャラアクティブ化起点オートホールド＆一貫自動再開（`transitionLiveAutoHold`）**：再生中（`isPlaying === true`）に「味方キャラのアクティブ化（盤面タップ／ドックチップ）」「コマ D&D 移動開始」「スキル／局長権能 D&D 開始」「ターゲティング待機開始（クリック／`F` 押下）」のいずれかへ入った瞬間に自動一時停止し、盤面上端中央へ控えめな「操作中ポーズ」フローティングピルを表示します。別キャラへの直接切替やポップアップ→D&D／ターゲティング遷移でも元の再生記憶を保持し、スキル発動完了（即時クリック・D&D ドロップ・ターゲティングクリック）またはアクティブ解除（再タップ・空きマス・`Escape`・編集モード OFF）時に自動で非アクティブ化および再生再開を行います。操作開始前から一時停止中だった場合は一時停止を維持し、ユーザーがヘッダ `[再生]` ボタンまたは `Space` キーを明示操作した場合はユーザー操作を最優先してオートホールド記憶をクリーンにクリアします。
   - **盤面クリックによる座標ピックアップ連動（`isPickingTile`）**：`[編集]` タブの **`[盤面でマス指定]`** を押すと盤面上端中央へフローティング案内ピル（`Escape` でキャンセル可）を表示し、最前面にグリッド座標選択オーバーレイを展開します。敵・味方・力場の上にあるマスも含め任意のグリッドタイル `(x, y)` を 1 クリックするだけで選択中コマンドの `target_pos` へ反映し待機状態を解除します。
3. **インスペクタペイン（既定：左ペイン・左右入替可・5 タブ切替・折り返し保護・スクロール対応：`src/ui/InspectorPane.tsx`, `src/ui/easy_replay_feed.ts`, `src/ui/FormulaInspector.tsx`, `src/ui/CommandEditorPane.tsx`, `src/ui/RosterEditorPane.tsx`）**：
   - タブバー（`.tab-bar`）は `ログ`（解像度 1 時は `リプレイ`） / `警告` / `計算式` / `編集` / `編成` の 5 タブをコンパクトなパディング・`white-space: nowrap` で配置し、日英両ロケール・`--ui-scale: 130%` でも 2 段崩れを防止します。
   - **`[ログ]` → `1: かんたんリプレイ`（高密度インタラクティブ・アクションストリップ：`src/ui/easy_replay_feed.ts`）**：
     - 純粋関数 `buildEasyReplayFeed` がチャートの操作コマンドを `(abs_f, sub_f)` 時系列順の `EasyReplayActionItem[]` へ整形し、同一フレーム（または連続 `sub_f`）の 2 人位置交換（`moveUnitOnBoard` 等）を操作主体先頭の **1 行スワップ項目**（`(x1,y1)→(x2,y2) ⇄ 交換相手`）へ自動統合します。`filterEasyReplayFeed`（移動・入替表示切替）および `findActiveEasyReplayIndex`（現在 F 優先・直近通過済みインデックス算出）を提供します。
     - 上部固定 1 行ミニツールバーに件数サマリ、`移動 (N)` トグル（既定 ON・1 クリックでスキル／権能要点のみへ切替）、および `再生追従` トグル（既定 ON・再生中に視界外へ出たアクティブ行へ内部コンテナ限定で滑らか追従）を配置します。
     - 各アクション行は特化カラー／局長ゴールドの `3px` 左アクセントバー、1 行メインライン（モノスペース残り時間 `mm:ss.mm`＋控えめ `NF`、`#連番`＋キャラ名＋種別バッジ［必殺/専属/権能/移動/入替/操作］＋技名、指定マス＆対象チップ、`MISS`/`誤爆` 権能バッジ・合計実効倍率 `×N`・破核 `◆N`・ディレイ `+NF`）と、メモがある行のみ 1 行省略表示する極薄サブラインで構成され、フェーズ切替時のみ極薄インライン区切り線を挿入します。ホバーで 2D 盤面ハイライト＋下段タイムラインピン連動＋全文 `useTooltip` を即時表示し、タップで発動フレームへシーク＆盤面ハイライトをピン留め（編集モード時は `selectedCommandId` にも自動同期）します。
   - **`[ログ]`（解像度 2 / 3）**：マルチ Wave ステージ時は上部に折りたたみ可能な **「Wave 進行＆理論値ロス サマリ」**（Wave 名・開始時刻・移行理由バッジ・単体ロス・累積ロス一覧、クリックで Wave 開始 F へジャンプ）を配置します。ログ本体は残り時間 `mm:ss.mm` デフォルト表示とし、`Wave 開始`・`敵撃破` イベントを専用バッジ付きで表示します。通常移動（`purpose: 'reposition'`）は既定で非表示とし、モーキャン操作（`purpose: 'cancel'`）を専用バッジで強調表示します。`dmg` 着弾イベント行には専用ハイライト・`DMG` バッジ・`DamageLedger` 算出済みの実効倍率バッジ（例：`×14.88`, `×22.35`, `×38.55`）を併記します。さらに遅延着弾行（`delayF > 0`）には通し番号（`#1` / `#2` 等）とクリックで発動元フレームへ直接ジャンプする **発動元時刻チップ（例：`02:24.87発 (+24F)`）** を、遅延着弾を持つコマンド発動行にはクリックで着弾フレームへ直接ジャンプする **着弾時刻チップ（例：`→ 02:23.27着 (+24F)`、多段時は段数付き）** を併記し、`e.stopPropagation()` で親行シークと分離してワンクリック往復できます。現在フレーム行および `hoveredCommandId` 一致行をハイライトします。
   - **`[警告]`**：見出しにリント件数バッジを表示し、`lint.ts` の診断結果一覧（`mm:ss.mm` 時刻表記）からクリックで該当フレームへ即ジャンプします。
   - **`[計算式]`**：対象敵ドロップダウンではマルチ Wave ステージ時に所属 Wave ラベル（例：`[W3] 封印崩しの厄像・極 (w3_boss)`）および未到達 Wave 敵への未到達表記（`（未到達）` / `(Unreached)`）を併記します。操作部直下にコンパクトな **仮想敵 DEF / MDF 試算バー（`ステージ既定` / `400` / `600` / `800` / `1000` クイックプリセット＋DEF/MDF 任意数値入力＋リセット＋`刻印部位ステ (slot_stats) 合算` トグル）** を配置します。続けて **「選択敵の累積ダメージ集計パネル」**（累積推定実ダメージ・累積実効倍率・ヒット数・味方別寄与バー・発動元時刻ジャンプチップ付き履歴一覧）、**推定実ダメージ（例：`142,850`）＆実効倍率（例：`×38.55`）の 2 指標並記サマリカード**（`[この1撃の最適刻印を探す]` 直結ボタン付き）、**選択ヒット専用の「依存因果ミニタイムライン」（`src/ui/BreakdownCausalTimeline.tsx`、折りたたみトグル付き・既定展開）**、**「攻防ステータス内訳（最終ATK − 最終DEF/MDF）」カード**（純粋白値 `Lv + 服従 + 再構築` × 緑値 `ATK%`［バフ＋刻印＋充溢］＝最終 ATK、敵 DEF/MDF × 減防［凍結 MDF `-2%×層` 等］× 貫通＝最終 DEF/MDF、攻防差および最低保証 5% 発動時の **`保底 5%`** 警告バッジ表示）、および乗区カード一覧をリアルタイム表示します。
     - **依存因果ミニタイムライン**：メイン 15fps タイムラインへ他キャラ依存線を詰め込まず、`[計算式]` タブ内の独立フォーカス枠として「上段専用 `★着弾` ピル行（`hitFlagRect`: `y=3..21`＋下向きポインタ）と中段ルーラー目盛りテキスト行（`tickLabelTopY=26..37`、`rulerY=43`）を縦レーン厳密分離して水平近接時の文字重なりを構造的にゼロ化」「レーン 1（主攻撃：`●発動 ──(+NF)──▶ ★着弾` または手動試算の単点）」「レーン 2 以降（状態成立単位でグルーピングされた動的依存：`●発動 → ◆状態成立` から `★着弾` への合流ベジェ曲線＋右列寄与乗区サマリバッジ）」「ニアミス依存（存在時のみ：`◇同F pri40 凍結付与` / `◇+2F ブレイク` を破線・アンバー系で着弾基準線右へ配置し、複数ニアミス行でも下部 `+2F / pri40` ラベルが見切れない `laneHeight=44`・下部余白 `34px` を確保）」「下部コンパクト帯（常駐／未発動チップ）」を 3 カラム構造（`computeCausalMiniTimelineLayout`、`svgWidth=660`）と `--ui-scale` 連動カスタムツールチップ（`useTooltip`）で描画します。ミニ図上の依存ノード・発動ノードへのホバーで下段タイムラインの該当ピン・左ペイン 2D 盤面の発生源コマ・対応する乗区カードが同時発光し、クリックで該当フレームへ即シークします。逆に乗区カード／内訳エントリへホバーすると、ミニ図上でその項を支える依存ノードと合流アークだけが鮮明に発光し無関係なアークが減光されます。
     - 現在フレームのダメージ着弾アクションへの自動フォーカスと、任意の味方・技を選ぶ手動試算ドロップダウン、および評価時点切替（`自動`：着弾フレームは `pri≤20`・非着弾フレームは F 終了時 / `着弾時点 (pri≤20)` / `F終了時 (全pri)`）を備えます。乗区カードごとに合成則・採用値・`active`（複数重畳 `sum` 乗区の `effectiveGainPct` 加算希釈後伸び率）・`discarded_by_max`（取り消し線＋不採用理由）・`inactive_condition`（薄字＋未発動理由）を展開表示します。
   - **`[編集]`（`src/ui/CommandEditorPane.tsx`, `src/ui/chart_editor.ts`, `src/ui/useChartEditor.ts`）**：未保存変更時はタブバッジへインジケータを表示し、新規追加は左ペイン 2D 盤面ダイレクト操作へ一本化しつつ、上部の **「装備中の局長権能」セレクト**（`draftRoster.chief_potestas` と完全単一ソース・右下丸型ボタン＆`F` キー＆`[編成]` タブへ即時同期）および選択コマンド調整・詳細オプション・撃破設定の 3 階層で整理します。
     - **盤面アクティブキャラとの自動同期＆整合案内**：盤面（またはドック）でコンビクト `A` を明示タップしてアクティブ化した瞬間、`findNearestCommandIdForActor` により右ペイン `[編集]` タブの `selectedCommandId` をキャラ `A` に属するコマンドの現在フレーム最寄り（同 F 優先 → 直前 F → 最寄り F、0 件時 `null`）へ自動同期します。キャラ `A` のコマンドが 0 件または別キャラ選択状態の場合は無関係な別キャラの詳細フォームを出さず、整合的な案内パネル＋`[全コマンドから選んで編集]` 切替ボタンを表示します（逆にドロップダウンやタイムラインから明示的に別コマンドを選択した際は盤面ポップアップやオートポーズを誘発しません）。
     - **セクション 1（選択コマンド調整）**：編集対象セレクト、`input_f` 微調整（`-5F / -1F / 数値入力 / +1F / +5F`＋残り時間 `mm:ss.mm` 表示）、対象確認＆`[盤面でマス指定]`（＋座標解除）、`memo`（方式 A 多言語マップを保った現在ロケール安全更新）、および **`[このFへジャンプ]` / `[複製]` / `[削除]`**（削除時は他コマンド `depends_on` の孤立参照を自動クリーンアップ）。
     - **セクション 2（詳細オプション・折りたたみ、既定閉じ）**：`actor`（変更時は先頭の有効アクションへ安全切替）・`action_id`、`target_unit`・`target_pos` 数値入力、`sub_f`、`purpose`、`tier`、`max_seq`、`override_hit_f`、`phase` を折りたたみパネル内へ整理。
     - **セクション 3（敵撃破 ＆ Wave 全滅設定・折りたたみ）**：全敵の `enemy_defeats`（`-1F / 数値 / +1F / 現在Fに設定 / 解除`）およびマルチ Wave 時の各 Wave `wave_clears` を一覧編集可能。
     - **純粋 Draft Chart・盤面操作ロジック＆ラウンドトリップ YAML 出力（`src/ui/chart_editor.ts`, `src/ui/useChartEditor.ts`）**：React/DOM 非依存の純粋モジュールで `ChartEditorState`・Undo/Redo・`canMoveUnitToTile` / `moveUnitOnBoard` / `inspectActionTargeting` / `castSkillOnBoard` / `findNearestCommandIdForActor`・`serializeChartToYaml` を提供し、状態管理とオートホールド制御は `useChartEditor` フックへ集約します。
   - **`[編成]`（`src/ui/RosterEditorPane.tsx`, `src/ui/CrimebrandFinderPane.tsx`, `src/ui/roster_editor.ts`, `src/ui/ownership_store.ts`, `src/ui/useChartEditor.ts`）**：観覧モード（編集モード OFF）のままでも編成変更をリアルタイムに計算エンジンへ反映できる GUI パネルで、変更あり時はタブバッジへ未保存ドット（`●`）を表示します。右ペイン 5 タブ構成を維持しつつ最上部に 2 連サブビュー切替（**`編成パラメータ`** ⇔ **`最適刻印検索`**）を配置します。
     - **編成ヘッダ＆アクションバー＋最大 6 名メンバー管理（`MAX_ROSTER_UNITS = 6`）**：編成名・出撃人数バッジ（例：**`出撃 2 / 6`**）・変更ありバッジ・**`[+ コンビクトを追加]`** ボタン（6 名到達時は無効化＋`useTooltip` 案内）・`[Undo]` / `[Redo]` / `[初期編成へ戻す]`・`[Roster YAMLコピー]`（完了フィードバック付き）・`[Roster YAML保存]`（`URL.createObjectURL` ダウンロード後即時 `revokeObjectURL` 解放）。両サブビュー共通で表示され、`[編成]` タブ表示中は `Ctrl+Z` / `Ctrl+Y` による編成履歴 Undo/Redo（メンバー追加／入替／削除に伴う `draftChart.initial_positions` / `commands` 変更も 1 ステップで同時復元）にも対応します。
     - **展開式コンビクト追加／入替ピッカー**：日英キャラ名・ID・型番検索、レアリティフィルタ（`ALL / S / A / B`）、特化フィルタ（`ALL` / エンデュア・フューリー・アンブラ・レチクル・アーケイン・カタリシス）、**`未所持を隠す`** トグル（`ownershipState.unownedConvictIds` へ直結・各行に所持／未所持トグル併設）、`編成中` バッジ、`frame_accuracy` バッジ（`実測F` / `CN検証F` / `暫定F` ＋ `frame_notes` ツールチップ）、および `[追加]` / `[入替]` ボタンを提供します。追加時は `findAutoPlacementTile` により局長・出怪口・進入不可・既存味方・非 `allow_ally_overlap` 敵マスを避けた空きマス（`x = 1..5, y = 0..4` 優先）へ自動配置します。
     - **`編成パラメータ` サブビュー**：`draftRoster.chief_potestas` 単一ソースの局長権能セレクタ、および各コンビクトの展開編集フォーム（ヘッダに `frame_accuracy` バッジ、ヘッダ右端の非ネスト `<button>` 領域に **`[助戦]`（EN: `Assist`）トグル＆`助戦`バッジ**・**コンビクト所持／未所持トグル**・コンパクトな **`[入替]`** ＆ **`[外す]`** ボタン（最低 1 名保護ガード付き）、枷数 `0〜5`・キャラ Lv `1〜90`・**眼目の鍵（充溢・緑値）ピルセレクタ（`0 / 1 (+3%) / 2 (+6%) / 3 (+10%)`、`Lv < 90` 時は無効＋`useTooltip` 案内）・服従度白値 ATK（`MAX(+38)` ワンクリック切替付き）＆再構築白値 ATK 入力・リアルタイム白値ステータスバー（`白値 HP/ATK/DEF/MDF`＋充溢 1 以上時の緑値バッジ `充溢 +10% 緑値`）**・専属 Lv `0〜3`・スキル Lv `1〜10` ＆ `7/9/10` プリセット・スロット I/II/III 刻印可視化・検索ピッカー＆1限定グレーアウト入替装着）を提供します。
     - **`最適刻印検索` サブビュー（`src/ui/CrimebrandFinderPane.tsx`）**：対象キャラ選択（助戦キャラ選択時は条件カードへ別局長プール案内バッジを表示し、自前未所持除外チェックを自動バイパス）、評価モード（`選択ヒット単発` ⇔ `現行チャート全体`）、評価対象スコープ（`装備キャラ自身` / `チーム全体` / `指定アタッカー`）、**評価指標切替（`推定実ダメ（部位ステ・防御込み）` ⇔ `実効倍率`）・`刻印部位ステ（slot_stats）を合算` トグル・仮想敵 DEF / MDF 試算バー（`[計算式]` タブと同期）**、探索対象レアリティフィルタ（`ALL / S / A / B`）、`未所持刻印を除外`、`1セット限定の上限を考慮`、`他キャラ装着中の刻印を除外`、ベースライン＆ランキングカード（推定実ダメージ＋実効倍率の双方と現行比差分 `%` を併記・同プール上限競合行のグレーアウト＋`[入替試着]` 対応）、および補助参考刻印セクションを備えます。
     - **純粋 Draft Roster コントローラ＆所持管理ストア（`src/ui/roster_editor.ts`, `src/ui/ownership_store.ts`）**：React/DOM 非依存の純粋モジュールとして、`RosterEditorState`・Undo/Redo・助戦在庫プール切替（`setRosterUnitAssist`）・範囲クランプ更新・刻印 I/II/III スロット制約＆同プール他味方入替装着＆一括試着／入替試着（`equipCrimebrand`, `unequipCrimebrand`, `getOtherAlliesEquippingCrimebrand`, `transferCrimebrand`, `replaceUnitCrimebrands`, `replaceUnitCrimebrandsWithTransfer`）・レアリティ＆未所持除外＆日英絞り込み検索（`filterCrimebrands`）・部位最大強化ステ整形（`formatCrimebrandSlotStats`）・`js-yaml` `CORE_SCHEMA` 準拠の `serializeRosterToYaml`（自前時は `owner_id` 省略・助戦時出力、`roster_editor.ts`）、ならびにブラックリスト方式（既定＝全所持）で未所持刻印・未所持コンビクト ID 配列の正規化・個別／一括トグル・リセット・例外安全な `localStorage` 永続化を行う `ownership_store.ts` を提供します。
4. **下ペイン（15fps インタラクティブ・タイムライン：`src/ui/TimelinePane.tsx`）**：
   - 横軸＝15fps 整数フレーム（時間表記モード連動の `mm:ss.mm` / `F` 目盛り、ホイールおよびボタンで 1F 単位まで拡大縮小可能、ルーラー／プレイヘッドのドラッグによる滑らかなスクラブ対応）。ツールバーにも `[編集モード]` トグルを備えます。
   - **編集モード時の直接 1F ドラッグ＆ライブ再シミュレーション**：編集モード ON 時、味方／局長トラックのコマンド発動ピンおよび敵トラックの撃破ピン（`✕`）を水平ドラッグ（閾値 `3px` 未満は通常クリック＝選択＆シークとして維持）することで、現在ズーム倍率に応じた 1F 単位の移動を `previewChartEdit` 経由でリアルタイム再シミュレーションします。ドラッグ中はピン近傍へライブプレビューピル（例：`70F (残 02:25.33) / -2F`）を表示し、因果アーク・ニアミス・累積ダメージ・リント警告・Wave 帯および次 Wave 全敵の出現／コア露出／生存バー・理論値ロスがリアルタイム連動します。解放（`pointerup`）時に 1 ステップとして Undo 履歴へ確定、ドラッグ中の `Escape` キーで開始前へ即時キャンセルし、ドラッグ終了・アンマウント時に `window` リスナーを 100% 解放するとともにプレイヘッド位置・ズーム倍率・スクロール位置を保持します。
   - 縦軸＝マルチ Wave ステージ時は最上段に **「Wave 帯レーン」**（各 Wave の色分け帯・移行理由アイコン・単体ロス・理論最速クリア点マーカー `◆`・ロス区間斜線オーバーレイ・クリックジャンプ・カスタムツールチップ、および全トラック貫通の控えめな **Wave 境界縦破線**）を配置し、続けて **「ダメージ発生（DMG）サマリレーン」**（着弾フレームごとの高コントラストなスパークピン＋実効倍率サマリ）、敵（生存期間バー・コア露出帯・ブレイク帯・対象敵への刻印／スキルデバフ帯・出現／索敵／撃破 `✕` ピン）、局長（権能発動ピン・`+3F` 遅延着弾ピン・着弾結果表示＆発動→着弾因果アーク）、各味方（入力ロック帯・効果保証帯・力場／通常バフ帯・状態／位置連動型の常駐刻印バフ帯・コマンド入力ピンと形状・色区別された `DMG` 着弾ピン）。
   - **状態／位置連動型の常駐刻印バフ区間導出 ＆ 解像度 1/2/3 常時表示（`deriveConditionalCrimebrandBuffSpans`, `filterTimelineBandsForResolution`, `assignBuffBandSubRows`）**：`道の果て`（`caster_is_last_moved`）や `暗潮の灯台`（`is_in_front_of_bearer`）など、`always` 条件式で味方へ動的適用される常駐刻印について、計算イベント列へ `buff_apply` を二重注入せず純粋ヘルパ `deriveConditionalCrimebrandBuffSpans` で `0F`・全 `unit_move`（同 F スワップ不可分解決）・`maxFrame` に沿って有効区間を導出し、`unique_in_team` を尊重して対象味方トラックへ破線枠バフ帯として統合描画します（共通 `useTooltip` で刻印名・装備者・対象味方・発動根拠・効果要約・期間を表示、ダメージ計算の二重加算ゼロ）。また `filterTimelineBandsForResolution` により解像度 `1: かんたんリプレイ` / `2: バフ帯` / `3: 15fps詳細` のすべてで味方／敵のバフ・デバフバー（状態連動刻印バフ含む）・力場・コア帯を省略せず常時表示し、同一トラック上で時間重複するバフ帯は `assignBuffBandSubRows` で縦サブ行へ自動分離します。
   - **発動 ──→ 着弾 SVG 因果アーク＆ 3 ペイン横断ホバー連動（`buildCommandCausalIndex`, `hoveredCommandId`）**：同一アクター・同一 `action_id` が複数回登場するスキルに時系列通し番号（`#1`, `#2`...）を自動採番し、発動ピンおよび着弾ピン（例：`必殺4 #1` ⇔ `×38.6 #1`）へ付記します（単発スキルは省略、多段着弾は `seq1 / seq2` で区別）。各味方トラック内では発動ピンから遅延着弾ピン（`delayF > 0`）へ 2 レイヤー構成の滑らかな SVG 曲線アークを描画し、平常時は背景レイヤーへ低不透明度の細破線で抑えてクモの巣化を防止しつつ、ホバー中（タイムラインピン／右ペインログ／計算式履歴のいずれか）またはプレイヘッドが発動 F／着弾 F 上にある時は前面レイヤーへ高コントラストの発光アークと遅延ピル（例：`+24F`, `seq1 +5F`, `seq2 +7F`）を鮮明表示し、無関係な他コマンドピンを控えめに減光します。
   - **UI 倍率連動の 2 段ピン配置＆目盛り間隔（`layoutTimelinePins`, `chooseTickSteps`）**：拡大後フォント幅と UI 表示倍率（`100% / 115% / 130%`）に応じてピンラベル推定幅・トラック高・ルーラー目盛り間隔を比例制御し、同一トラック内の近接ピンを上下 2 段（`tier 0 / tier 1`）へ自動オフセット配置するとともに `mm:ss.mm` 目盛り同士の接触を防止します（極端な密集時や低ズーム時はマーカー主体＋ホバーツールチップ表示へ自動縮退）。ダメージピンをクリックすると該当フレームへ即ジャンプし、対象敵を選択して `[計算式]` タブへフォーカスします。

### 2.2. 左手完結キーボードショートカット（`src/ui/shortcuts.ts`）
`input` / `textarea` / `select` / `contentEditable` 要素にフォーカスがある間は、ブラウザ標準のテキスト編集およびテキスト Undo/Redo を妨害しないためすべてのショートカットを自動無効化します。`Ctrl` / `Meta` 修飾キー押下時は編集 Undo/Redo（`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` および macOS 向け `Meta` 併用、編集モード ON または変更あり時のみ発火）以外のブラウザ標準ショートカットを透過し、`Alt` 押下時はすべて無効化します。

| キー | 動作 |
| :--- | :--- |
| `Space` | 再生 / 一時停止（`preventDefault` によるスクロール防止） |
| `A` / `D`、`←` / `→`、`,` / `.` | 1 ステップ（時間停止フレームでは `sub_f` 単位）戻る / 進む |
| `Q` / `E`、`Shift+←` / `Shift+→` | 15F（1 秒）戻る / 進む |
| `W` / `S`、`↑` / `↓` | 前 / 次のイベントフレームへスナップ移動 |
| `Shift+W` / `Shift+S`、`Shift+↑` / `Shift+↓`、`K` / `J` | 前 / 次のダメージ発生フレームへスナップ移動 |
| `R`、`Home` | 0F へリセット |
| `M` | 移動ログ表示切替（モーキャンのみ ⇔ 全移動表示） |
| `T` | 時間表記切替（残り時間 `mm:ss.mm` → 経過時間 `mm:ss.mm` → 整数 F） |
| `Z` / `X`、`[` / `]` | 再生速度切替（`0.25x / 0.5x / 1.0x`） |
| `1` / `2` / `3` | 解像度モード切替（かんたんフロー / バフ帯 / 15fps 詳細） |
| `F`（押しっぱなし） | 局長権能ターゲティング待機（編集モード ON 時のみ・マスタップで 1 回即発動し自動解除） |
| `Ctrl+Z` / `Meta+Z` | 編集 Undo（編集モード ON または変更あり時、入力欄フォーカス外） |
| `Ctrl+Y` / `Ctrl+Shift+Z` / `Meta+Shift+Z` | 編集 Redo（編集モード ON または変更あり時、入力欄フォーカス外） |

### 2.3. エラー可視化パネル（`src/ui/ErrorPanel.tsx`）
外部 YAML 読込時やデータ検証時に構文エラー・スキーマ違反・未定義 ID 参照・循環参照などが発生した場合、アプリを白紙クラッシュさせず、直前の正常状態を保ちつつ対象ファイル名・フィールドパス・エラーコード・原因詳細を表示するエラーパネルとワンクリック `[エラー文をコピー]` ボタンを提示します。

### 2.4. 本番バンドル最適化および開発ポート設定（`vite.config.ts`）
- **ローカル開発／プレビュー既定ポート（`5732`）**：`server: { port: 5732, strictPort: false }` および `preview: { port: 5732, strictPort: false }` を設定し、`npm run dev` / `npm run preview` の既定アクセス先を `http://localhost:5732/` へ統一しつつ、ポート競合時は Vite 標準フォールバックで起動不能を回避します。`base: './'` によるサブパス配信・オフライン完結動作は厳守します。
- **単方向依存グラフに基づく責務別チャンク分離（`resolveManualChunk`）**：`build.rollupOptions.output.manualChunks` でパス区切りを `/` へ正規化した上で、サードパーティ依存とアプリ内部モジュールを循環参照のない単方向境界に沿って分離し、500 kB 単一チャンク警告および Circular chunk 警告をゼロに保ちます。
  - **外部依存**：`vendor-react`（`react` / `react-dom` / `scheduler`）、`vendor-zod`（`zod`）、`vendor-yaml`（`js-yaml`）、`vendor`（その他 `node_modules`）。
  - **`app-i18n`**：`src/i18n/` 配下の React 非依存コア（`locales/`, `resolve.ts`, `types.ts`, `index.ts`）。React に依存する `src/i18n/LocaleContext.tsx` は `index` 側へ残し循環チャンクを構造的に防止します。
  - **`app-core`**：`src/schema/`, `src/safety/`, `src/engine/` の純粋 TypeScript スキーマ・安全弁・計算エンジン群。
  - **`app-data`**：`data/` の 5 層 YAML データ資産および `src/data/` ローダ群。将来の実コンビクト・刻印・ステージ YAML 大量追加時にも UI / エンジンチャンクを圧迫しない独立データチャンクとし、ワークスペース上位パスに `/data/` を含む環境での誤分類も正規表現で防止します。
  - **`app-ui-logic`**：React 非依存の純粋 UI コントローラ群（`view_helpers.ts`, `easy_replay_feed.ts`, `playback.ts`, `shortcuts.ts`, `chart_editor.ts`, `roster_editor.ts`, `ownership_store.ts`, `yaml_upload.ts`, `types.ts`, `version.ts`）。
  - **`index`**：残余の React UI コンポーネント群（`App.tsx`, `main.tsx`, `LocaleContext.tsx`, 各ペイン）。
