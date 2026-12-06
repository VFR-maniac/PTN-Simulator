// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  buildTimeline,
  evaluateDamageBreakdown,
  getStateAt,
  lintTimeline,
} from '../../src/engine/index.ts';
import { validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import { StageSchema } from '../../src/schema/index.ts';
import {
  addEnemyExposeEvent,
  addStageEnemy,
  applyStageTilePaint,
  areStagesEqual,
  clampEnemyOriginPos,
  clearStageRestrictedTiles,
  commitStageEdit,
  createStageEditorState,
  detectMoveRestrictionPreset,
  duplicateStageEnemy,
  finalizeStageDragEdit,
  getEnemyMaxCoreCount,
  previewStageEdit,
  redoStageEdit,
  removeEnemyExposeEvent,
  removeStageEnemy,
  resetStageEdits,
  serializeStageToYaml,
  STAGE_MOVE_LIMIT_ABYSS,
  STAGE_MOVE_LIMIT_SHADOW,
  summarizeStageTiles,
  undoStageEdit,
  updateEnemyExposeEvent,
  updateEnemyLocalizedName,
  updateStageEnemy,
  updateStageMeta,
} from '../../src/ui/stage_editor.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('Stage Editor Pure Controller — Tile Paint & Invariants (src/ui/stage_editor.ts)', () => {
  it('enforces mutual exclusion, chief_pos protection, deterministic sorting, and StageSchema validity across all 5 brushes', () => {
    const dataset = loadClonedSampleDataset();
    const baseStage = dataset.stages.black_abyss_yakuzo!;
    expect(baseStage.grid.chief_pos).toEqual({ x: 0, y: 2 });

    // 1. 'none' ブラシは無操作
    const noopRes = applyStageTilePaint(baseStage, 2, 2, 'none');
    expect(noopRes.changed).toBe(false);
    expect(noopRes.reason).toBe('noop_none');

    // 2. 盤面外座標は拒否
    const oobRes = applyStageTilePaint(baseStage, 99, 0, 'blocked');
    expect(oobRes.changed).toBe(false);
    expect(oobRes.reason).toBe('out_of_bounds');

    // 3. chief_pos (0, 2) への 'blocked'（岩）塗布は拒否／無操作で TILE_CONFLICT を構造的防止
    const chiefGuard = applyStageTilePaint(baseStage, 0, 2, 'blocked');
    expect(chiefGuard.changed).toBe(false);
    expect(chiefGuard.reason).toBe('chief_protected');
    expect(chiefGuard.stage.grid.blocked_tiles).toEqual([]);

    // 4. 'blocked' を複数マスへ逆順塗布 → (y, x) 昇順で決定論的整列・重複排除
    let st = applyStageTilePaint(baseStage, 3, 3, 'blocked').stage;
    st = applyStageTilePaint(st, 1, 1, 'blocked').stage;
    st = applyStageTilePaint(st, 2, 1, 'blocked').stage;
    expect(st.grid.blocked_tiles).toEqual([
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 3 },
    ]);

    // 5. 'ally_blocked' を既存 'blocked' マス (2, 1) へ上書き → blocked から除去され相互排他を保持
    st = applyStageTilePaint(st, 2, 1, 'ally_blocked').stage;
    expect(st.grid.blocked_tiles).toEqual([
      { x: 1, y: 1 },
      { x: 3, y: 3 },
    ]);
    expect(st.grid.ally_blocked_tiles).toEqual([{ x: 2, y: 1 }]);

    // 6. 'blocked' を既存 'ally_blocked' マス (2, 1) へ上書き → ally_blocked から除去
    st = applyStageTilePaint(st, 2, 1, 'blocked').stage;
    expect(st.grid.ally_blocked_tiles).toEqual([]);
    expect(st.grid.blocked_tiles).toContainEqual({ x: 2, y: 1 });

    // 7. 'spawn' を既存 'blocked' マス (1, 1) へ塗布 → blocked から除去して spawn 追加、再塗布でトグル解除
    const spawnAdd = applyStageTilePaint(st, 1, 1, 'spawn');
    expect(spawnAdd.changed).toBe(true);
    expect(spawnAdd.resolvedSpawnMode).toBe('add');
    expect(spawnAdd.stage.grid.blocked_tiles).not.toContainEqual({ x: 1, y: 1 });
    expect(spawnAdd.stage.grid.spawn_tiles).toContainEqual({ x: 1, y: 1 });

    const spawnRemove = applyStageTilePaint(spawnAdd.stage, 1, 1, 'spawn');
    expect(spawnRemove.changed).toBe(true);
    expect(spawnRemove.resolvedSpawnMode).toBe('remove');
    expect(spawnRemove.stage.grid.spawn_tiles).not.toContainEqual({ x: 1, y: 1 });

    // 8. 'chief' を既存 'blocked' マス (2, 1) へ移動 → blocked から自動除去して整合維持
    const chiefMoved = applyStageTilePaint(spawnRemove.stage, 2, 1, 'chief');
    expect(chiefMoved.changed).toBe(true);
    expect(chiefMoved.stage.grid.chief_pos).toEqual({ x: 2, y: 1 });
    expect(chiefMoved.stage.grid.blocked_tiles).not.toContainEqual({ x: 2, y: 1 });

    // 9. 'normal' 塗布 → blocked / ally_blocked / spawn のすべてから除去
    st = applyStageTilePaint(chiefMoved.stage, 7, 2, 'normal').stage;
    st = applyStageTilePaint(st, 3, 3, 'normal').stage;
    expect(st.grid.spawn_tiles).not.toContainEqual({ x: 7, y: 2 });
    expect(st.grid.blocked_tiles).not.toContainEqual({ x: 3, y: 3 });

    // 10. StageSchema 検証 100% 通過 ＆ 一括クリア動作確認
    expect(() => StageSchema.parse(st)).not.toThrow();

    const withRestricted = applyStageTilePaint(
      applyStageTilePaint(st, 1, 0, 'blocked').stage,
      1,
      4,
      'ally_blocked'
    ).stage;
    expect(summarizeStageTiles(withRestricted)).toMatchObject({
      blockedCount: 1,
      allyBlockedCount: 1,
    });
    const cleared = clearStageRestrictedTiles(withRestricted);
    expect(cleared.changed).toBe(true);
    expect(cleared.stage.grid.blocked_tiles).toEqual([]);
    expect(cleared.stage.grid.ally_blocked_tiles).toEqual([]);
  });

  it('supports Undo/Redo/Reset and single-step continuous drag strokes', () => {
    const dataset = loadClonedSampleDataset();
    const baseStage = dataset.stages.black_abyss_yakuzo!;
    let state = createStageEditorState(baseStage);
    expect(state.isDirty).toBe(false);

    // 連続ドラッグ塗り: 3 マス塗っても 1 回の Undo で丸ごと戻る
    const beforeStroke = state.draftStage;
    const step1 = applyStageTilePaint(state.draftStage, 1, 0, 'blocked').stage;
    state = previewStageEdit(state, step1);
    const step2 = applyStageTilePaint(state.draftStage, 2, 0, 'blocked').stage;
    state = previewStageEdit(state, step2);
    const step3 = applyStageTilePaint(state.draftStage, 3, 0, 'blocked').stage;
    state = previewStageEdit(state, step3);
    state = finalizeStageDragEdit(state, beforeStroke, state.draftStage);

    expect(state.past).toHaveLength(1);
    expect(state.isDirty).toBe(true);
    expect(state.draftStage.grid.blocked_tiles).toHaveLength(3);

    const undone = undoStageEdit(state);
    expect(undone.past).toHaveLength(0);
    expect(undone.future).toHaveLength(1);
    expect(undone.isDirty).toBe(false);
    expect(undone.draftStage.grid.blocked_tiles).toEqual([]);

    const redone = redoStageEdit(undone);
    expect(redone.isDirty).toBe(true);
    expect(redone.draftStage.grid.blocked_tiles).toHaveLength(3);

    const reset = resetStageEdits(redone);
    expect(reset.isDirty).toBe(false);
    expect(areStagesEqual(reset.draftStage, baseStage)).toBe(true);
  });
});

describe('Stage Editor Pure Controller — Enemy CRUD, Specs & YAML Round-Trip', () => {
  it('adds, duplicates, updates specs/cores/footprint/spawn, clamps positions, and safely removes enemies', () => {
    const dataset = loadClonedSampleDataset();
    const baseStage = dataset.stages.black_abyss_yakuzo!;

    // 1. 新規敵追加（一意ID採番・1x1・実用的な既定 DEF/MDF・空きマス配置）
    const added = addStageEnemy(baseStage);
    expect(added.enemy.instance_id).toBe('enemy_1');
    expect(added.enemy.size).toBe('1x1');
    expect(added.enemy.stats).toEqual({ hp: null, def: 300, mdf: 300 });
    expect(added.stage.enemies).toHaveLength(baseStage.enemies.length + 1);

    // 2. 複製（元敵の直後に一意 ID で挿入）
    const duplicated = duplicateStageEnemy(added.stage, 'enemy_1');
    expect(duplicated).not.toBeNull();
    expect(duplicated!.enemy.instance_id).toBe('enemy_1_copy');
    expect(duplicated!.stage.enemies).toHaveLength(added.stage.enemies.length + 1);

    // 3. スペック更新: HP 数値⇔null 切替、DEF/MDF、名前多言語更新、占有サイズ＆盤面クランプ、allow_ally_overlap、出現/消滅F
    const updatedName = updateEnemyLocalizedName(duplicated!.enemy.name, 'ja', 'カスタム中ボス');
    const specUpdated = updateStageEnemy(duplicated!.stage, 'enemy_1', {
      name: updatedName,
      classification: 'boss',
      stats: { hp: 250000, def: 520, mdf: 480 },
      footprint: { w: 3, h: 3 },
      allow_ally_overlap: true,
      spawn: {
        pos: { x: 7, y: 4 }, // 8x5 盤面で 3x3 は (5, 2) へ安全クランプされること
        appear_f: 30,
        targetable_f: 36,
        despawn_f: 1800,
      },
    });
    expect(specUpdated.changed).toBe(true);
    const editedEnemy = specUpdated.stage.enemies.find((e) => e.instance_id === 'enemy_1')!;
    expect(editedEnemy.stats).toEqual({ hp: 250000, def: 520, mdf: 480 });
    expect(editedEnemy.size).toBe('3x3');
    expect(editedEnemy.footprint).toEqual({ w: 3, h: 3 });
    expect(editedEnemy.allow_ally_overlap).toBe(true);
    expect(editedEnemy.spawn).toEqual({
      pos: { x: 5, y: 2 },
      appear_f: 30,
      targetable_f: 36,
      despawn_f: 1800,
    });
    expect(clampEnemyOriginPos(baseStage, { x: 99, y: 99 }, { w: 4, h: 5 })).toEqual({
      x: 4,
      y: 0,
    });

    // HP null 切替 ＆ despawn_f 解除
    const hpNullRes = updateStageEnemy(specUpdated.stage, 'enemy_1', {
      stats: { hp: null },
      spawn: { despawn_f: null },
    });
    const hpNullEnemy = hpNullRes.stage.enemies.find((e) => e.instance_id === 'enemy_1')!;
    expect(hpNullEnemy.stats.hp).toBeNull();
    expect(hpNullEnemy.spawn.despawn_f).toBeUndefined();

    // 4. コア仕様＆コア露出スケジュール CRUD（StageSchema superRefine 不変条件維持）
    let st = addEnemyExposeEvent(hpNullRes.stage, 'enemy_1', {
      clock: 'stage_f',
      at_f: 120,
      count: 3,
    }).stage;
    st = updateEnemyExposeEvent(st, 'enemy_1', 0, { at_f: 135, count: 5 }).stage;
    const coreEnemy = st.enemies.find((e) => e.instance_id === 'enemy_1')!;
    expect(coreEnemy.core_spec.has_core).toBe(true);
    expect(coreEnemy.core_spec.initial_state).toBe('hidden');
    expect(coreEnemy.core_spec.expose_events).toHaveLength(1);
    expect(coreEnemy.core_spec.expose_events[0]).toMatchObject({
      clock: 'stage_f',
      at_f: 135,
      count: 5,
    });
    expect(getEnemyMaxCoreCount(coreEnemy)).toBe(5);

    st = removeEnemyExposeEvent(st, 'enemy_1', 0).stage;
    expect(st.enemies.find((e) => e.instance_id === 'enemy_1')!.core_spec.expose_events).toEqual(
      []
    );

    // has_core: false へ戻した時は initial_state: 'none' / initial_cores: 0 / expose_events: [] へ自動正規化
    st = updateStageEnemy(st, 'enemy_1', { core_spec: { has_core: false } }).stage;
    expect(st.enemies.find((e) => e.instance_id === 'enemy_1')!.core_spec).toMatchObject({
      has_core: false,
      initial_state: 'none',
      initial_cores: 0,
      expose_events: [],
    });

    // 5. 既存ボス (path[0] が spawn.pos と一致) の座標移動時は path[0].pos も同期されること
    const movedBoss = updateStageEnemy(st, 'boss_yakuzo', {
      spawn: { pos: { x: 3, y: 0 } },
    });
    const bossAfter = movedBoss.stage.enemies.find((e) => e.instance_id === 'boss_yakuzo')!;
    expect(bossAfter.spawn.pos).toEqual({ x: 3, y: 0 });
    expect(bossAfter.path[0]?.pos).toEqual({ x: 3, y: 0 });

    // 6. 敵削除時は pending_verifications の対象敵スコープ参照も安全掃除
    const removedMob = removeStageEnemy(movedBoss.stage, 'mob_1');
    expect(removedMob.changed).toBe(true);
    expect(removedMob.stage.enemies.some((e) => e.instance_id === 'mob_1')).toBe(false);
    expect(
      removedMob.stage.pending_verifications?.some((pv) => pv.scope?.enemy_ids?.includes('mob_1'))
    ).toBe(false);

    // 7. serializeStageToYaml ラウンドトリップ（CORE_SCHEMA + StageSchema.parse 100% 通過）
    const paintedAndEdited = applyStageTilePaint(
      applyStageTilePaint(removedMob.stage, 1, 0, 'blocked').stage,
      1,
      4,
      'ally_blocked'
    ).stage;
    const yamlText = serializeStageToYaml(paintedAndEdited);
    const parsedRaw = yaml.load(yamlText, { schema: yaml.CORE_SCHEMA });
    const reparsed = StageSchema.parse(parsedRaw);

    expect(reparsed.id).toBe(paintedAndEdited.id);
    expect(reparsed.grid.blocked_tiles).toEqual([{ x: 1, y: 0 }]);
    expect(reparsed.grid.ally_blocked_tiles).toEqual([{ x: 1, y: 4 }]);
    expect(reparsed.enemies.map((e) => e.instance_id)).toEqual(
      paintedAndEdited.enemies.map((e) => e.instance_id)
    );
    expect(areStagesEqual(reparsed, paintedAndEdited)).toBe(true);

    // safety_guard クロスリファレンス検証も完全通過（エラーゼロ）
    const dsCheck = loadClonedSampleDataset();
    dsCheck.stages[reparsed.id] = reparsed;
    const issues = validateDatasetIntegrity(dsCheck, {}, 'en').filter(
      (i) => i.source === `stage:${reparsed.id}`
    );
    expect(issues).toEqual([]);
  });

  it('propagates stage DEF/MDF edits to evaluateDamageBreakdown and rock tile edits to lintTimeline immediately', () => {
    const dataset = loadClonedSampleDataset();
    const chartId = 'yakuzo_sample';
    const stageId = dataset.charts[chartId]!.stage_id;
    const baseStage = dataset.stages[stageId]!;

    // 1. ベース状態の推定ダメージ計測
    const simBefore = buildTimeline(dataset, chartId);
    const snapBefore = getStateAt(simBefore, 96, 0, { maxPriority: 20 });
    const bdBefore = evaluateDamageBreakdown(
      snapBefore,
      dataset.rules,
      dataset,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(bdBefore.estimatedDamage).not.toBeNull();

    // 2. Stage Editor 経由でボスの MDF を 600 -> 1200 へ引き上げ → 推定実ダメージが即座に低下
    let editorState = createStageEditorState(baseStage);
    const higherMdf = updateStageEnemy(editorState.draftStage, 'boss_yakuzo', {
      stats: { mdf: 1200 },
    });
    editorState = commitStageEdit(editorState, higherMdf.stage);
    expect(editorState.isDirty).toBe(true);

    const dsHigherMdf = {
      ...dataset,
      stages: { ...dataset.stages, [stageId]: editorState.draftStage },
    };
    const simAfterDef = buildTimeline(dsHigherMdf, chartId);
    const snapAfterDef = getStateAt(simAfterDef, 96, 0, { maxPriority: 20 });
    const bdAfterDef = evaluateDamageBreakdown(
      snapAfterDef,
      dsHigherMdf.rules,
      dsHigherMdf,
      'requiem',
      'req_ult4',
      'boss_yakuzo'
    );
    expect(bdAfterDef.estimatedDamage).not.toBeNull();
    expect(bdAfterDef.estimatedDamage!).toBeLessThan(bdBefore.estimatedDamage!);

    // 3. Stage Editor 経由で味方初期配置マスおよび敵出現マスへ岩('blocked')を塗布 → lintTimeline が即座に違反検出
    const allyPos = dataset.charts[chartId]!.initial_positions.requiem!;
    const bossPos = baseStage.enemies.find((e) => e.instance_id === 'boss_yakuzo')!.spawn.pos;
    let paintedStage = applyStageTilePaint(
      editorState.draftStage,
      allyPos.x,
      allyPos.y,
      'blocked'
    ).stage;
    paintedStage = applyStageTilePaint(paintedStage, bossPos.x, bossPos.y, 'blocked').stage;

    const dsPainted = {
      ...dataset,
      stages: { ...dataset.stages, [stageId]: paintedStage },
    };
    const simPainted = buildTimeline(dsPainted, chartId);
    const diags = lintTimeline(simPainted, 'ja');
    expect(diags.some((d) => d.code === 'ALLY_ON_BLOCKED_TILE')).toBe(true);
    expect(diags.some((d) => d.code === 'ENEMY_ON_BLOCKED_TILE')).toBe(true);
  });

  it('edits move_limit presets (unlimited / Abyss 35 / Shadow 50), move_restriction presets, custom AreaSpec preservation, and YAML round-trip', () => {
    const baseStage = loadClonedSampleDataset().stages.black_abyss_yakuzo!;
    expect(baseStage.move_limit).toBe(STAGE_MOVE_LIMIT_ABYSS);

    // 1. Preset switching: Abyss 35 -> Shadow 50 -> Unlimited -> Abyss 35
    let res = updateStageMeta(baseStage, { move_limit: STAGE_MOVE_LIMIT_SHADOW });
    expect(res.changed).toBe(true);
    expect(res.stage.move_limit).toBe(50);

    res = updateStageMeta(res.stage, { move_limit: null });
    expect(res.changed).toBe(true);
    expect(res.stage.move_limit).toBeUndefined();
    expect(res.stage.initial_moves).toBeUndefined();

    res = updateStageMeta(res.stage, {
      move_limit: STAGE_MOVE_LIMIT_ABYSS,
      move_restriction: 'diamond',
      move_restriction_anchor: 'unit',
    });
    expect(res.stage.move_limit).toBe(35);
    expect(res.stage.move_restriction).toBe('diamond');
    expect(res.stage.move_restriction_anchor).toBe('unit');
    expect(detectMoveRestrictionPreset(res.stage.move_restriction)).toBe('diamond');

    // YAML round-trip preserves move_limit, move_restriction, and move_restriction_anchor
    const yamlText = serializeStageToYaml(res.stage);
    const parsed = StageSchema.parse(yaml.load(yamlText));
    expect(parsed.move_limit).toBe(35);
    expect(parsed.move_restriction).toBe('diamond');
    expect(parsed.move_restriction_anchor).toBe('unit');

    // 2. Preserves custom AreaSpec (e.g. offsets) loaded from YAML when editing other fields
    const withCustom = updateStageMeta(res.stage, {
      move_restriction: { offsets: [[1, 0], [-1, 0], [0, 1], [0, -1]] },
      move_restriction_anchor: 'unit',
    }).stage;
    expect(detectMoveRestrictionPreset(withCustom.move_restriction)).toBe('custom');

    const afterOtherEdit = updateStageMeta(withCustom, {
      time_limit_f: 1800,
      move_restriction_anchor: 'board',
    }).stage;
    expect(afterOtherEdit.move_restriction).toEqual({
      offsets: [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ],
    });
    expect(afterOtherEdit.move_restriction_anchor).toBe('board');

    const customYaml = serializeStageToYaml(afterOtherEdit);
    const parsedCustom = StageSchema.parse(yaml.load(customYaml));
    expect(parsedCustom.move_restriction).toEqual({
      offsets: [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ],
    });
    expect(parsedCustom.move_restriction_anchor).toBe('board');
  });
});
