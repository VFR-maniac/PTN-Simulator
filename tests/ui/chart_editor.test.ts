// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadDatasetFromRawFiles } from '../../src/data/loader.ts';
import { getRawFilesWithLegacyFixtures } from '../fixtures/legacy_dataset.ts';
import {
  buildTimeline,
  detectSameFrameActiveCommandConflicts,
  getStateAt,
} from '../../src/engine/index.ts';
import { parseAndValidateYaml, validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import { ChartFileSchema } from '../../src/schema/index.ts';
import {
  addCommand,
  areChartsEqual,
  canMoveUnitToTile,
  canPickTileForCommand,
  castSkillOnBoard,
  commitChartEdit,
  createChartEditorState,
  deleteCommand,
  deriveAllyPositionsAt,
  duplicateCommand,
  finalizeChartDragEdit,
  findNearestCommandIdForActor,
  INITIAL_LIVE_AUTO_HOLD_STATE,
  inspectActionTargeting,
  moveAllySummonOnBoard,
  moveCommandFrame,
  moveUnitOnBoard,
  previewChartEdit,
  redoChartEdit,
  resetChartEdits,
  resolveAllSameFrameConflicts,
  resolveBoardOccupantAtTile,
  resolveSameFrameConflict,
  serializeChartToYaml,
  setEnemyDefeatFrame,
  setWaveClearFrame,
  sortChartCommandsStable,
  transitionLiveAutoHold,
  undoChartEdit,
  updateCommand,
  updateCommandMemo,
  updateLocalizedTextField,
} from '../../src/ui/chart_editor.ts';
import { buildEasyReplayFeed } from '../../src/ui/easy_replay_feed.ts';
import { buildBattleLogExportText } from '../../src/ui/log_export.ts';
import {
  cycleSkillPaletteMode,
  DEFAULT_SKILL_PALETTE_MODE,
  formatEnemySelectOptionLabel,
  loadSkillPaletteMode,
  normalizeSkillPaletteMode,
  resolveDefaultPotestasId,
  saveSkillPaletteMode,
  SKILL_PALETTE_STORAGE_KEY,
  type StorageLike,
} from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('Chart editor state & Undo/Redo invariants (src/ui/chart_editor.ts)', () => {
  it('maintains isDirty recovery, non-bloating drag previews, future clearing, and reset', () => {
    const dataset = loadClonedSampleDataset();
    const base = dataset.charts.yakuzo_sample!;

    let state = createChartEditorState(base, 5);
    expect(state.isDirty).toBe(false);
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(0);

    // No-op commit leaves state unchanged
    const sameState = commitChartEdit(state, moveCommandFrame(state.draftChart, 'cmd_3', 72, 2250));
    expect(sameState).toBe(state);
    expect(sameState.isDirty).toBe(false);

    // 1. Regular commit pushes 1 entry and sets isDirty
    const moved1 = moveCommandFrame(state.draftChart, 'cmd_3', 70, 2250);
    state = commitChartEdit(state, moved1);
    expect(state.isDirty).toBe(true);
    expect(state.past).toHaveLength(1);
    expect(state.draftChart.commands.find((c) => c.id === 'cmd_3')?.input_f).toBe(70);

    // 2. High-frequency drag preview does NOT bloat past stack
    const beforeDrag = state.draftChart;
    for (let f = 69; f >= 64; f -= 1) {
      state = previewChartEdit(state, moveCommandFrame(state.draftChart, 'cmd_3', f, 2250));
    }
    expect(state.past).toHaveLength(1);
    expect(state.draftChart.commands.find((c) => c.id === 'cmd_3')?.input_f).toBe(64);

    // 3. Finalizing drag pushes exactly 1 step from beforeDrag
    state = finalizeChartDragEdit(state, beforeDrag, state.draftChart);
    expect(state.past).toHaveLength(2);
    expect(state.future).toHaveLength(0);

    // 4. Undo steps back to 70F -> then 72F (isDirty becomes false again!)
    state = undoChartEdit(state);
    expect(state.draftChart.commands.find((c) => c.id === 'cmd_3')?.input_f).toBe(70);
    expect(state.isDirty).toBe(true);
    expect(state.future).toHaveLength(1);

    state = undoChartEdit(state);
    expect(state.draftChart.commands.find((c) => c.id === 'cmd_3')?.input_f).toBe(72);
    expect(state.isDirty).toBe(false);
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(2);

    // 5. Redo restores 70F, then new commit clears future stack
    state = redoChartEdit(state);
    expect(state.draftChart.commands.find((c) => c.id === 'cmd_3')?.input_f).toBe(70);
    expect(state.future).toHaveLength(1);

    const movedAlt = moveCommandFrame(state.draftChart, 'cmd_3', 75, 2250);
    state = commitChartEdit(state, movedAlt);
    expect(state.future).toHaveLength(0);
    expect(state.isDirty).toBe(true);

    // 6. Reset restores baseChart cleanly and empties past/future
    state = resetChartEdits(state);
    expect(state.isDirty).toBe(false);
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(0);
    expect(areChartsEqual(state.draftChart, base)).toBe(true);
  });

  it('clamps command frames to 0..maxFrame, auto-generates unique IDs, duplicates, and cleans depends_on on delete', () => {
    const dataset = loadClonedSampleDataset();
    let chart = dataset.charts.yakuzo_sample!;

    // Clamping lower & upper bounds
    chart = moveCommandFrame(chart, 'cmd_3', -25, 2250);
    expect(chart.commands.find((c) => c.id === 'cmd_3')?.input_f).toBe(0);
    chart = moveCommandFrame(chart, 'cmd_3', 9999, 2250);
    expect(chart.commands.find((c) => c.id === 'cmd_3')?.input_f).toBe(2250);

    // Auto-generate non-colliding ID (cmd_1..cmd_5 -> cmd_6)
    const added = addCommand(
      chart,
      {
        input_f: 45,
        actor: 'requiem',
        action_id: 'req_ult1',
        memo: { ja: '追加テスト', en: 'Added test' },
      },
      2250
    );
    expect(added.command.id).toBe('cmd_6');
    expect(added.chart.commands).toHaveLength(chart.commands.length + 1);

    // Duplicate command (+1F default offset, auto-assigns cmd_7)
    const dup = duplicateCommand(added.chart, 'cmd_6', 1, 2250);
    expect(dup).not.toBeNull();
    expect(dup!.command.id).toBe('cmd_7');
    expect(dup!.command.input_f).toBe(46);

    // Update command clears empty optional fields and preserves multi-locale maps
    const updated = updateCommand(
      dup!.chart,
      'cmd_6',
      {
        memo: updateLocalizedTextField(added.command.memo, '更新後メモ', 'ja') ?? null,
        target_unit: '   ',
        max_seq: null,
        override_hit_f: 55,
      },
      2250
    );
    const cmd6 = updated.commands.find((c) => c.id === 'cmd_6')!;
    expect(cmd6.memo).toEqual({ ja: '更新後メモ', en: 'Added test' });
    expect('target_unit' in cmd6).toBe(false);
    expect('max_seq' in cmd6).toBe(false);
    expect(cmd6.override_hit_f).toBe(55);

    // Deleting cmd_2 automatically strips 'cmd_2' from cmd_3.depends_on (preserving safety_guard integrity)
    expect(updated.commands.find((c) => c.id === 'cmd_3')?.depends_on).toContain('cmd_2');
    const afterDelete = deleteCommand(updated, 'cmd_2');
    expect(afterDelete.commands.some((c) => c.id === 'cmd_2')).toBe(false);
    expect(afterDelete.commands.find((c) => c.id === 'cmd_3')?.depends_on).not.toContain('cmd_2');

    // Resulting chart passes full dataset cross-reference integrity check with zero issues
    const nextDataset = {
      ...dataset,
      charts: {
        ...dataset.charts,
        yakuzo_sample: afterDelete,
      },
    };
    expect(validateDatasetIntegrity(nextDataset)).toEqual([]);
  });

  it('slides Wave 2 startF and theoretical lossF by -5F in real time when shifting Wave 1 enemy defeat pin earlier', () => {
    const dataset = loadClonedSampleDataset();
    const baseWavesChart = dataset.charts.waves_sample!;

    // Baseline waves_sample: w1_scout_b defeated at 35F (+5F over 30F optimal -> Wave 2 starts at 50F)
    const baselineSim = buildTimeline(dataset, 'waves_sample');
    const baselineW1 = baselineSim.waveResolution.waveById.wave_1!;
    const baselineW2 = baselineSim.waveResolution.waveById.wave_2!;
    expect(baselineW1.lossF).toBe(5);
    expect(baselineW2.startF).toBe(50);

    // Pull w1_scout_b defeat frame earlier by -5F (35F -> 30F)
    const editedChart = setEnemyDefeatFrame(baseWavesChart, 'w1_scout_b', 30, 2250);
    const editedDataset = {
      ...dataset,
      charts: {
        ...dataset.charts,
        waves_sample: editedChart,
      },
    };
    const editedSim = buildTimeline(editedDataset, 'waves_sample');
    const editedW1 = editedSim.waveResolution.waveById.wave_1!;
    const editedW2 = editedSim.waveResolution.waveById.wave_2!;
    expect(editedW1.lossF).toBe(0);
    expect(editedW2.startF).toBe(45);

    // Removing all wave_clears / enemy_defeats cleans up empty objects cleanly
    let cleared = setWaveClearFrame(editedChart, 'wave_1', 32, 2250);
    expect(cleared.wave_clears).toEqual({ wave_1: 32 });
    cleared = setWaveClearFrame(cleared, 'wave_1', null, 2250);
    expect(cleared.wave_clears).toBeUndefined();
  });

  it('round-trips edited yakuzo_sample and waves_sample cleanly through serializeChartToYaml and loadDatasetFromRawFiles', () => {
    const baseRaw = getRawFilesWithLegacyFixtures();
    const loaded = loadDatasetFromRawFiles(baseRaw);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    // 1. Edit yakuzo_sample (move, add, delete with depends_on cleanup, set defeat)
    let editedYakuzo = moveCommandFrame(loaded.data.charts.yakuzo_sample!, 'cmd_3', 70, 2250);
    const addedYakuzo = addCommand(
      editedYakuzo,
      {
        input_f: 105,
        actor: 'falulu',
        action_id: 'fal_ult',
        target_pos: { x: 5, y: 2 },
        memo: '追記スキル',
      },
      2250
    );
    editedYakuzo = deleteCommand(addedYakuzo.chart, 'cmd_1');
    editedYakuzo = setEnemyDefeatFrame(editedYakuzo, 'boss_yakuzo', 140, 2250);

    const yakuzoYaml = serializeChartToYaml(editedYakuzo);
    const yakuzoParsed = parseAndValidateYaml(yakuzoYaml, ChartFileSchema, {
      source: 'yakuzo_sample.yaml',
    });
    expect(yakuzoParsed.ok).toBe(true);
    if (yakuzoParsed.ok) {
      expect(
        areChartsEqual(yakuzoParsed.data, {
          ...editedYakuzo,
          commands: sortChartCommandsStable(editedYakuzo.commands),
        })
      ).toBe(true);
    }

    // 2. Edit waves_sample (shift enemy_defeat, set wave_clear, duplicate command)
    let editedWaves = setEnemyDefeatFrame(loaded.data.charts.waves_sample!, 'w1_scout_b', 30, 2250);
    editedWaves = setWaveClearFrame(editedWaves, 'wave_2', 120, 2250);
    const dupWaves = duplicateCommand(editedWaves, 'wcmd_9', 2, 2250);
    expect(dupWaves).not.toBeNull();
    editedWaves = dupWaves!.chart;

    const wavesYaml = serializeChartToYaml(editedWaves);
    const wavesParsed = parseAndValidateYaml(wavesYaml, ChartFileSchema, {
      source: 'waves_sample.yaml',
    });
    expect(wavesParsed.ok).toBe(true);
    if (wavesParsed.ok) {
      expect(
        areChartsEqual(wavesParsed.data, {
          ...editedWaves,
          commands: sortChartCommandsStable(editedWaves.commands),
        })
      ).toBe(true);
    }

    // 3. Re-feed both serialized YAMLs into loadDatasetFromRawFiles -> zero errors & exact match
    const mergedRaw: Record<string, string> = {
      ...baseRaw,
      '/data/charts/yakuzo_sample.yaml': yakuzoYaml,
      '/data/charts/waves_sample.yaml': wavesYaml,
    };
    const reloaded = loadDatasetFromRawFiles(mergedRaw);
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      expect(
        areChartsEqual(reloaded.data.charts.yakuzo_sample, {
          ...editedYakuzo,
          commands: sortChartCommandsStable(editedYakuzo.commands),
        })
      ).toBe(true);
      expect(
        areChartsEqual(reloaded.data.charts.waves_sample, {
          ...editedWaves,
          commands: sortChartCommandsStable(editedWaves.commands),
        })
      ).toBe(true);
    }
  });

  it('formats multi-wave enemy select labels with Wave prefix and unreached suffix in ja and en', () => {
    const dataset = loadClonedSampleDataset();
    // Single-wave stage stays backward-compatible without [W#] prefix
    const yakuzoSim = buildTimeline(dataset, 'yakuzo_sample');
    const yakuzoBoss = yakuzoSim.stage.enemies[0]!;
    expect(formatEnemySelectOptionLabel(yakuzoSim, yakuzoBoss, 'ja')).not.toContain('[W');

    // Multi-wave stage shows [W#] prefix, and unreached wave enemies include localized unreached label
    const wavesStage = dataset.stages.black_abyss_waves_sample!;
    const w2 = wavesStage.waves!.find((w) => w.id === 'wave_2')!;
    w2.timeout_f = null; // Without clearing wave_2 escort, wave_3 becomes unreached
    const wavesSim = buildTimeline(dataset, 'waves_sample');
    const w1Enemy = wavesSim.stage.enemies.find((e) => e.instance_id === 'w1_scout_a')!;
    const w3Boss = wavesSim.stage.enemies.find((e) => e.instance_id === 'w3_boss')!;

    expect(formatEnemySelectOptionLabel(wavesSim, w1Enemy, 'ja')).toContain('[W1]');
    expect(formatEnemySelectOptionLabel(wavesSim, w1Enemy, 'ja')).not.toContain('未到達');
    expect(formatEnemySelectOptionLabel(wavesSim, w3Boss, 'ja')).toContain('[W3]');
    expect(formatEnemySelectOptionLabel(wavesSim, w3Boss, 'ja')).toContain('（未到達）');
    expect(formatEnemySelectOptionLabel(wavesSim, w3Boss, 'en')).toContain('[W3]');
    expect(formatEnemySelectOptionLabel(wavesSim, w3Boss, 'en')).toContain('(Unreached)');
  });

  it('guards blocked, spawn, chief, and out-of-bounds tiles with canMoveUnitToTile', () => {
    const dataset = loadClonedSampleDataset();
    const stage = dataset.stages.black_abyss_yakuzo!;
    // blocked_tiles を明示追加して全ガード条件を網羅検証
    const stageWithBlocked = {
      ...stage,
      grid: {
        ...stage.grid,
        blocked_tiles: [{ x: 2, y: 0 }],
      },
    };

    // 盤面範囲外・非整数は拒否
    expect(canMoveUnitToTile(stageWithBlocked, { x: -1, y: 2 })).toBe(false);
    expect(canMoveUnitToTile(stageWithBlocked, { x: stage.grid.cols, y: 2 })).toBe(false);
    expect(canMoveUnitToTile(stageWithBlocked, { x: 2, y: stage.grid.rows })).toBe(false);
    expect(canMoveUnitToTile(stageWithBlocked, { x: 1.5, y: 2 })).toBe(false);

    // 通行不可マス・出怪口・局長マスは拒否
    expect(canMoveUnitToTile(stageWithBlocked, { x: 2, y: 0 })).toBe(false);
    const spawnTile = stage.grid.spawn_tiles[0]!;
    expect(canMoveUnitToTile(stageWithBlocked, spawnTile)).toBe(false);
    expect(stage.grid.chief_pos).toBeDefined();
    expect(canMoveUnitToTile(stageWithBlocked, stage.grid.chief_pos!)).toBe(false);

    // 通常の配置可能マスは許可
    expect(canMoveUnitToTile(stageWithBlocked, { x: 3, y: 2 })).toBe(true);
    expect(canMoveUnitToTile(stageWithBlocked, { x: 4, y: 2 })).toBe(true);
  });

  it('supports 0F initial position move/swap and combat-frame move/overwrite/2-unit swap in 1 Undo step', () => {
    const dataset = loadClonedSampleDataset();
    const stage = dataset.stages.black_abyss_yakuzo!;
    const baseChart = dataset.charts.yakuzo_sample!;

    // 初期配置: requiem=(3,2), falulu=(4,1)
    expect(baseChart.initial_positions.requiem).toEqual({ x: 3, y: 2 });
    expect(baseChart.initial_positions.falulu).toEqual({ x: 4, y: 1 });

    // 1. 0F での無効マス（局長マス）へのドロップは変更なし
    const rejected = moveUnitOnBoard(baseChart, stage, 'requiem', stage.grid.chief_pos!, {
      absF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(rejected.changed).toBe(false);
    expect(rejected.chart).toBe(baseChart);

    // 2. 0F での空きマス移動: initial_positions のみ直接更新（コマンド追加なし）
    const moved0F = moveUnitOnBoard(baseChart, stage, 'requiem', { x: 3, y: 3 }, {
      absF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(moved0F.changed).toBe(true);
    expect(moved0F.swappedWithUnitId).toBeNull();
    expect(moved0F.commandIds).toHaveLength(0);
    expect(moved0F.chart.initial_positions.requiem).toEqual({ x: 3, y: 3 });
    expect(moved0F.chart.commands).toHaveLength(baseChart.commands.length);

    // 3. 0F での別味方マスへのドロップ: 2 ユニットの初期座標をスワップ
    const swapped0F = moveUnitOnBoard(moved0F.chart, stage, 'requiem', { x: 4, y: 1 }, {
      absF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(swapped0F.changed).toBe(true);
    expect(swapped0F.swappedWithUnitId).toBe('falulu');
    expect(swapped0F.chart.initial_positions.requiem).toEqual({ x: 4, y: 1 });
    expect(swapped0F.chart.initial_positions.falulu).toEqual({ x: 3, y: 3 });

    // 4. 戦闘中 (absF = 50) の移動コマンド追加＆同F再移動による上書き更新（コマンド増殖なし）
    let editorState = createChartEditorState(baseChart);
    const move50 = moveUnitOnBoard(editorState.draftChart, stage, 'requiem', { x: 2, y: 2 }, {
      absF: 50,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(move50.changed).toBe(true);
    expect(move50.commandIds).toHaveLength(1);
    const firstMoveId = move50.commandIds[0]!;
    expect(move50.chart.commands.find((c) => c.id === firstMoveId)?.target_pos).toEqual({
      x: 2,
      y: 2,
    });

    // 同フレーム 50F でさらに (2, 3) へ移動すると、同じコマンドを上書き更新する
    const overwrite50 = moveUnitOnBoard(move50.chart, stage, 'requiem', { x: 2, y: 3 }, {
      absF: 50,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(overwrite50.changed).toBe(true);
    expect(overwrite50.commandIds).toEqual([firstMoveId]);
    expect(
      overwrite50.chart.commands.filter((c) => c.actor === 'requiem' && c.input_f === 50)
    ).toHaveLength(1);
    expect(overwrite50.chart.commands.find((c) => c.id === firstMoveId)?.target_pos).toEqual({
      x: 2,
      y: 3,
    });

    // 5. 戦闘中 (absF = 60) で別味方マス (falulu: 4,1) へドロップ → 2人同時スワップ移動が 1 Undo ステップに収まる
    editorState = commitChartEdit(editorState, overwrite50.chart);
    const swap60 = moveUnitOnBoard(editorState.draftChart, stage, 'requiem', { x: 4, y: 1 }, {
      absF: 60,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(swap60.changed).toBe(true);
    expect(swap60.swappedWithUnitId).toBe('falulu');
    expect(swap60.commandIds).toHaveLength(2);

    const reqMove60 = swap60.chart.commands.find((c) => c.id === swap60.commandIds[0])!;
    const falMove60 = swap60.chart.commands.find((c) => c.id === swap60.commandIds[1])!;
    expect(reqMove60.actor).toBe('requiem');
    expect(reqMove60.target_pos).toEqual({ x: 4, y: 1 });
    expect(falMove60.actor).toBe('falulu');
    expect(falMove60.target_pos).toEqual({ x: 2, y: 3 });

    // 1 回の commit & undo で 2 人分のスワップ移動が丸ごと戻ることを保証
    editorState = commitChartEdit(editorState, swap60.chart);
    expect(editorState.past).toHaveLength(2);
    const undone = undoChartEdit(editorState);
    expect(undone.draftChart.commands.some((c) => c.input_f === 60)).toBe(false);
  });

  it('auto-resolves enemy/ally targets in castSkillOnBoard and round-trips through YAML & safety_guard', () => {
    const baseRaw = getRawFilesWithLegacyFixtures();
    const loaded = loadDatasetFromRawFiles(baseRaw);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;

    const dataset = loaded.data;
    const sim = buildTimeline(dataset, 'yakuzo_sample');
    // 60F 時点: boss_yakuzo は (6,1)〜(7,2) に出現・生存中、requiem=(3,2), falulu=(4,1)
    const snap60 = getStateAt(sim, 60, 0);

    expect(inspectActionTargeting(dataset, 'chief', 'empower').isAllyTargeted).toBe(true);
    expect(inspectActionTargeting(dataset, 'chief', 'last_stand').requiresTile).toBe(false);
    expect(inspectActionTargeting(dataset, 'falulu', 'fal_ult').previewArea).toBe('row_col');
    expect(inspectActionTargeting(dataset, 'requiem', 'req_switch').defaultPurpose).toBe('cancel');

    // 1. 敵対象スキル (fal_ecb) を生存敵マス (6,1) へドロップ → target_unit=boss_yakuzo & target_pos=(6,1)
    const castEnemy = castSkillOnBoard(dataset.charts.yakuzo_sample!, {
      actorId: 'falulu',
      actionId: 'fal_ecb',
      absF: 60,
      maxFrame: sim.timeLimitF,
      targetPos: { x: 6, y: 1 },
      dataset,
      snapshot: snap60,
    });
    expect(castEnemy.command.target_unit).toBe('boss_yakuzo');
    expect(castEnemy.command.target_pos).toEqual({ x: 6, y: 1 });

    // 2. 味方対象局長権能 (empower) を味方 requiem のマス (3,2) へドロップ → target_unit=requiem
    const castAllyEmpower = castSkillOnBoard(castEnemy.chart, {
      actorId: 'chief',
      actionId: 'empower',
      absF: 62,
      maxFrame: sim.timeLimitF,
      targetPos: { x: 3, y: 2 },
      dataset,
      snapshot: snap60,
    });
    expect(castAllyEmpower.command.actor).toBe('chief');
    expect(castAllyEmpower.command.action_id).toBe('empower');
    expect(castAllyEmpower.command.target_unit).toBe('requiem');

    // 3. 味方対象局長権能 (empower) を味方がいない空きマス (1,1) へドロップ → target_pos のみ付与
    const castEmptyEmpower = castSkillOnBoard(castAllyEmpower.chart, {
      actorId: 'chief',
      actionId: 'empower',
      absF: 64,
      maxFrame: sim.timeLimitF,
      targetPos: { x: 1, y: 1 },
      dataset,
      snapshot: snap60,
    });
    expect(castEmptyEmpower.command.target_unit).toBeUndefined();
    expect(castEmptyEmpower.command.target_pos).toEqual({ x: 1, y: 1 });

    // 4. 撃破済み敵のマスへドロップしても target_unit に誤補完されないこと
    const castOnDefeated = castSkillOnBoard(castEmptyEmpower.chart, {
      actorId: 'falulu',
      actionId: 'fal_ecb',
      absF: 120,
      maxFrame: sim.timeLimitF,
      targetPos: { x: 6, y: 1 },
      dataset,
      enemies: [
        {
          instanceId: 'boss_yakuzo',
          appeared: true,
          defeated: true,
          footprint: [
            { x: 6, y: 1 },
            { x: 7, y: 1 },
          ],
        },
      ],
    });
    expect(castOnDefeated.command.target_unit).toBeUndefined();
    expect(castOnDefeated.command.target_pos).toEqual({ x: 6, y: 1 });

    // 5. 盤面操作で生成したチャートを YAML 化 → 再読込し、safety_guard ゼロエラー＆完全等価復元を検証
    const yamlOut = serializeChartToYaml(castOnDefeated.chart);
    const parsed = parseAndValidateYaml(yamlOut, ChartFileSchema, {
      source: 'yakuzo_board_edited.yaml',
    });
    const expectedSortedCastChart = {
      ...castOnDefeated.chart,
      commands: sortChartCommandsStable(castOnDefeated.chart.commands),
    };
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(areChartsEqual(parsed.data, expectedSortedCastChart)).toBe(true);
    }

    const reloaded = loadDatasetFromRawFiles({
      ...baseRaw,
      '/data/charts/yakuzo_sample.yaml': yamlOut,
    });
    expect(reloaded.ok).toBe(true);
    if (reloaded.ok) {
      expect(areChartsEqual(reloaded.data.charts.yakuzo_sample, expectedSortedCastChart)).toBe(
        true
      );
    }
  });

  it('normalizes, cycles, and safely persists SkillPaletteMode with popup fallback on corrupt or throwing storage', () => {
    expect(DEFAULT_SKILL_PALETTE_MODE).toBe('popup');
    expect(normalizeSkillPaletteMode('popup')).toBe('popup');
    expect(normalizeSkillPaletteMode('dock')).toBe('dock');
    expect(normalizeSkillPaletteMode(' dock ')).toBe('dock');
    for (const bad of [null, undefined, '', 'unknown', 123, {}, 'POPUP']) {
      expect(normalizeSkillPaletteMode(bad)).toBe('popup');
    }

    expect(cycleSkillPaletteMode('popup')).toBe('dock');
    expect(cycleSkillPaletteMode('dock')).toBe('popup');

    const store = new Map<string, string>();
    const mem: StorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    expect(loadSkillPaletteMode(mem)).toBe('popup');
    expect(saveSkillPaletteMode('dock', mem)).toBe(true);
    expect(store.get(SKILL_PALETTE_STORAGE_KEY)).toBe('dock');
    expect(loadSkillPaletteMode(mem)).toBe('dock');

    // 破損値や利用不可・例外送出ストレージでも例外を投げず 'popup' へフォールバック
    store.set(SKILL_PALETTE_STORAGE_KEY, '{broken');
    expect(loadSkillPaletteMode(mem)).toBe('popup');
    expect(loadSkillPaletteMode(null)).toBe('popup');
    expect(saveSkillPaletteMode('dock', null)).toBe(false);

    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadSkillPaletteMode(throwing)).toBe('popup');
    expect(saveSkillPaletteMode('dock', throwing)).toBe(false);
  });

  it('resolves default Chief Potestas from roster.chief_potestas with fallback to first master entry', () => {
    const dataset = loadClonedSampleDataset();
    const roster = dataset.rosters.sample_roster!;

    // 未指定時はマスタ先頭 ('empower')
    expect(roster.chief_potestas).toBeUndefined();
    expect(resolveDefaultPotestasId(dataset, roster)).toBe('empower');

    // 編成で 'last_stand' を指定していればそれを既定採用
    const withLastStand = { ...roster, chief_potestas: 'last_stand' };
    expect(resolveDefaultPotestasId(dataset, withLastStand)).toBe('last_stand');

    // 未定義 ID が紛れ込んでもマスタ先頭へ安全フォールバック
    const withInvalid = { ...roster, chief_potestas: 'missing_potestas' };
    expect(resolveDefaultPotestasId(dataset, withInvalid)).toBe('empower');
  });

  it('manages activation-triggered live auto-hold lifecycle across actor switches, casts, cancels, paused start, and explicit playback', () => {
    // 1. 再生中にキャラ A をアクティブ化 → 即一時停止＆再生記憶
    let tr = transitionLiveAutoHold(INITIAL_LIVE_AUTO_HOLD_STATE, {
      type: 'activate_actor',
      actorId: 'requiem',
      isPlaying: true,
    });
    expect(tr.playbackCommand).toBe('pause');
    expect(tr.state.activeActorId).toBe('requiem');
    expect(tr.state.isHoldPaused).toBe(true);
    expect(tr.state.resumePlaybackAfterOp).toBe(true);

    // 2. オートホールド中のまま別キャラ B へ直接タップ切替 → 元の「再生中だった」記憶を維持
    tr = transitionLiveAutoHold(tr.state, {
      type: 'activate_actor',
      actorId: 'falulu',
      isPlaying: false,
    });
    expect(tr.playbackCommand).toBe('none');
    expect(tr.state.activeActorId).toBe('falulu');
    expect(tr.state.isHoldPaused).toBe(true);
    expect(tr.state.resumePlaybackAfterOp).toBe(true);

    // 3. スキルドラッグ開始→盤面外キャンセルしても、キャラ B がアクティブの間はホールド維持
    tr = transitionLiveAutoHold(tr.state, { type: 'begin_drag', isPlaying: false });
    expect(tr.state.isDragging).toBe(true);
    expect(tr.state.resumePlaybackAfterOp).toBe(true);
    tr = transitionLiveAutoHold(tr.state, { type: 'end_drag' });
    expect(tr.playbackCommand).toBe('none');
    expect(tr.state.isHoldPaused).toBe(true);
    expect(tr.state.resumePlaybackAfterOp).toBe(true);

    // 4. スキル発動完了 → 自動非アクティブ解除＆自動再生再開
    tr = transitionLiveAutoHold(tr.state, { type: 'cast_complete' });
    expect(tr.playbackCommand).toBe('resume');
    expect(tr.state.activeActorId).toBeNull();
    expect(tr.state.isHoldPaused).toBe(false);
    expect(tr.state.resumePlaybackAfterOp).toBe(false);

    // 5. 再生中にアクティブ化 → 同キャラ再タップ（または Esc / 空きマス / 編集OFF）で自動再開
    tr = transitionLiveAutoHold(INITIAL_LIVE_AUTO_HOLD_STATE, {
      type: 'activate_actor',
      actorId: 'requiem',
      isPlaying: true,
    });
    expect(tr.playbackCommand).toBe('pause');
    tr = transitionLiveAutoHold(tr.state, {
      type: 'activate_actor',
      actorId: 'requiem',
      isPlaying: false,
    });
    expect(tr.playbackCommand).toBe('resume');
    expect(tr.state.activeActorId).toBeNull();

    tr = transitionLiveAutoHold(INITIAL_LIVE_AUTO_HOLD_STATE, {
      type: 'activate_actor',
      actorId: 'falulu',
      isPlaying: true,
    });
    tr = transitionLiveAutoHold(tr.state, { type: 'deactivate_actor' });
    expect(tr.playbackCommand).toBe('resume');
    expect(tr.state.activeActorId).toBeNull();

    // 6. 一時停止起点（isPlaying: false）時は発動しても解除しても自動再開しない
    tr = transitionLiveAutoHold(INITIAL_LIVE_AUTO_HOLD_STATE, {
      type: 'activate_actor',
      actorId: 'requiem',
      isPlaying: false,
    });
    expect(tr.playbackCommand).toBe('none');
    expect(tr.state.isHoldPaused).toBe(false);
    expect(tr.state.resumePlaybackAfterOp).toBe(false);
    tr = transitionLiveAutoHold(tr.state, { type: 'cast_complete' });
    expect(tr.playbackCommand).toBe('none');
    expect(tr.state.activeActorId).toBeNull();

    // 7. ユーザーが明示的に [再生] / Space を押した場合はオートホールド記憶をクリーンにクリア
    tr = transitionLiveAutoHold(INITIAL_LIVE_AUTO_HOLD_STATE, {
      type: 'activate_actor',
      actorId: 'requiem',
      isPlaying: true,
    });
    expect(tr.state.resumePlaybackAfterOp).toBe(true);
    tr = transitionLiveAutoHold(tr.state, { type: 'user_explicit_playback' });
    expect(tr.playbackCommand).toBe('none');
    expect(tr.state.isHoldPaused).toBe(false);
    expect(tr.state.resumePlaybackAfterOp).toBe(false);
    // その後解除しても勝手に再生コマンドを出さない
    tr = transitionLiveAutoHold(tr.state, { type: 'deactivate_actor' });
    expect(tr.playbackCommand).toBe('none');
  });

  it('syncs right-pane selectedCommandId to active actor nearest command (same F -> preceding F -> nearest F, null if 0)', () => {
    const dataset = loadClonedSampleDataset();
    const commands = dataset.charts.yakuzo_sample!.commands;
    // yakuzo_sample commands:
    // falulu: cmd_1 (30F), cmd_2 (87F)
    // requiem: cmd_3 (72F), cmd_4 (76F), cmd_5 (77F)

    // 1. 同 F 優先
    expect(findNearestCommandIdForActor(commands, 'requiem', 76, 0)).toBe('cmd_4');
    expect(findNearestCommandIdForActor(commands, 'falulu', 87, 0)).toBe('cmd_2');

    // 2. 直前 F 優先（75F では直前の 72F cmd_3 を選ぶ）
    expect(findNearestCommandIdForActor(commands, 'requiem', 75, 0)).toBe('cmd_3');
    // 100F では最後の 77F cmd_5 を選ぶ
    expect(findNearestCommandIdForActor(commands, 'requiem', 100, 0)).toBe('cmd_5');

    // 3. 直前がない 0F では最寄り（先頭の未来コマンド）を選ぶ
    expect(findNearestCommandIdForActor(commands, 'requiem', 0, 0)).toBe('cmd_3');
    expect(findNearestCommandIdForActor(commands, 'falulu', 0, 0)).toBe('cmd_1');

    // 4. 該当キャラのコマンドが 0 件なら null
    expect(findNearestCommandIdForActor(commands, 'chief', 50, 0)).toBeNull();
    expect(findNearestCommandIdForActor([], 'requiem', 50, 0)).toBeNull();
  });

  it('resolves 54F yakuzo_sample falulu->requiem swap atomically without same-tile overlap, updates lastMovedAllyId, and handles 0F / re-swap / sequential moves', () => {
    const dataset = loadClonedSampleDataset();
    const stage = dataset.stages.black_abyss_yakuzo!;
    const baseChart = dataset.charts.yakuzo_sample!;

    // 初期配置確認: requiem=(3,2), falulu=(4,1)
    expect(baseChart.initial_positions.requiem).toEqual({ x: 3, y: 2 });
    expect(baseChart.initial_positions.falulu).toEqual({ x: 4, y: 1 });

    // 純粋占有解決ヘルパの単体ロック
    expect(
      resolveBoardOccupantAtTile(baseChart.initial_positions, { x: 3, y: 2 }, 'falulu')
    ).toBe('requiem');
    expect(
      resolveBoardOccupantAtTile(baseChart.initial_positions, { x: 3, y: 2 }, 'requiem')
    ).toBeNull();
    expect(
      resolveBoardOccupantAtTile(baseChart.initial_positions, { x: 2, y: 2 }, 'falulu')
    ).toBeNull();

    // 1. 再現シナリオ: 54F で falulu(4,1) を requiem(3,2) のマスへドロップ
    let editorState = createChartEditorState(baseChart);
    const swap54 = moveUnitOnBoard(editorState.draftChart, stage, 'falulu', { x: 3, y: 2 }, {
      absF: 54,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(swap54.changed).toBe(true);
    expect(swap54.swappedWithUnitId).toBe('requiem');
    expect(swap54.commandIds).toHaveLength(2);

    const falCmd = swap54.chart.commands.find((c) => c.id === swap54.commandIds[0])!;
    const reqCmd = swap54.chart.commands.find((c) => c.id === swap54.commandIds[1])!;
    expect(falCmd.actor).toBe('falulu');
    expect(falCmd.input_f).toBe(54);
    expect(falCmd.sub_f).toBe(0);
    expect(falCmd.target_pos).toEqual({ x: 3, y: 2 });
    expect(reqCmd.actor).toBe('requiem');
    expect(reqCmd.input_f).toBe(54);
    expect(reqCmd.sub_f).toBe(1);
    expect(reqCmd.target_pos).toEqual({ x: 4, y: 1 });

    // 2. タイムライン解決後 getStateAt(sim, 54)（既定 subF=0）で同マス重複ゼロ＆ lastMovedAllyId === 'requiem'
    const swappedDataset = {
      ...dataset,
      charts: { ...dataset.charts, yakuzo_sample: swap54.chart },
    };
    const sim54 = buildTimeline(swappedDataset, 'yakuzo_sample');
    const st54 = getStateAt(sim54, 54);
    expect(st54.allies.falulu?.pos).toEqual({ x: 3, y: 2 });
    expect(st54.allies.requiem?.pos).toEqual({ x: 4, y: 1 });
    expect(st54.allies.falulu?.pos).not.toEqual(st54.allies.requiem?.pos);
    expect(st54.lastMovedAllyId).toBe('requiem');

    // subF=1 および次フレーム 55F でも同様に重複ゼロ・整合一致
    const st54s1 = getStateAt(sim54, 54, 1);
    expect(st54s1.allies.falulu?.pos).toEqual({ x: 3, y: 2 });
    expect(st54s1.allies.requiem?.pos).toEqual({ x: 4, y: 1 });
    expect(st54s1.lastMovedAllyId).toBe('requiem');
    const st55 = getStateAt(sim54, 55);
    expect(st55.allies.falulu?.pos).toEqual({ x: 3, y: 2 });
    expect(st55.allies.requiem?.pos).toEqual({ x: 4, y: 1 });

    // deriveAllyPositionsAt(chart, 54, 0) も不可分スワップを解決して重複ゼロ
    const derived54 = deriveAllyPositionsAt(swap54.chart, 54, 0, dataset);
    expect(derived54.falulu).toEqual({ x: 3, y: 2 });
    expect(derived54.requiem).toEqual({ x: 4, y: 1 });

    // 3. 1 回の Undo で 2 人分の移動コマンドが丸ごと元に戻る
    editorState = commitChartEdit(editorState, swap54.chart);
    const undone = undoChartEdit(editorState);
    expect(areChartsEqual(undone.draftChart, baseChart)).toBe(true);
    expect(undone.draftChart.commands.some((c) => c.input_f === 54)).toBe(false);

    // 4. 同一フレーム (54F) でスワップ後にさらに再スワップ（requiem -> falulu）しても孤立コマンドや重複が出ない
    const reSwap54 = moveUnitOnBoard(swap54.chart, stage, 'requiem', { x: 3, y: 2 }, {
      absF: 54,
      subF: 0,
      maxFrame: 2250,
      currentAllyPositions: { falulu: st54.allies.falulu!.pos, requiem: st54.allies.requiem!.pos },
      dataset,
    });
    expect(reSwap54.changed).toBe(true);
    expect(reSwap54.swappedWithUnitId).toBe('falulu');
    expect(reSwap54.chart.commands.filter((c) => c.input_f === 54 && c.action_id === 'move')).toHaveLength(2);
    const reSwapSim = buildTimeline(
      { ...dataset, charts: { ...dataset.charts, yakuzo_sample: reSwap54.chart } },
      'yakuzo_sample'
    );
    const reSwapSt54 = getStateAt(reSwapSim, 54);
    expect(reSwapSt54.allies.requiem?.pos).toEqual({ x: 3, y: 2 });
    expect(reSwapSt54.allies.falulu?.pos).toEqual({ x: 4, y: 1 });
    expect(reSwapSt54.lastMovedAllyId).toBe('falulu');

    // 5. 途中フレーム移動後の現在占有座標ベースでのスワップ（30F で requiem->(2,2), 54F で falulu->(2,2)）
    const move30 = moveUnitOnBoard(baseChart, stage, 'requiem', { x: 2, y: 2 }, {
      absF: 30,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    const simAfter30 = buildTimeline(
      { ...dataset, charts: { ...dataset.charts, yakuzo_sample: move30.chart } },
      'yakuzo_sample'
    );
    const pre54 = getStateAt(simAfter30, 54);
    expect(pre54.allies.requiem?.pos).toEqual({ x: 2, y: 2 });
    const swapAfterMove = moveUnitOnBoard(move30.chart, stage, 'falulu', { x: 2, y: 2 }, {
      absF: 54,
      subF: 0,
      maxFrame: 2250,
      currentAllyPositions: {
        falulu: pre54.allies.falulu!.pos,
        requiem: pre54.allies.requiem!.pos,
      },
      dataset,
    });
    expect(swapAfterMove.swappedWithUnitId).toBe('requiem');
    const simAfterSeqSwap = buildTimeline(
      { ...dataset, charts: { ...dataset.charts, yakuzo_sample: swapAfterMove.chart } },
      'yakuzo_sample'
    );
    const stSeq54 = getStateAt(simAfterSeqSwap, 54);
    expect(stSeq54.allies.falulu?.pos).toEqual({ x: 2, y: 2 });
    expect(stSeq54.allies.requiem?.pos).toEqual({ x: 4, y: 1 });
    expect(stSeq54.lastMovedAllyId).toBe('requiem');

    // 6. 0F 初期配置スワップでも同マス重複ゼロ
    const swap0F = moveUnitOnBoard(baseChart, stage, 'falulu', { x: 3, y: 2 }, {
      absF: 0,
      subF: 0,
      maxFrame: 2250,
      dataset,
    });
    expect(swap0F.changed).toBe(true);
    expect(swap0F.swappedWithUnitId).toBe('requiem');
    expect(swap0F.chart.initial_positions.falulu).toEqual({ x: 3, y: 2 });
    expect(swap0F.chart.initial_positions.requiem).toEqual({ x: 4, y: 1 });
    const sim0F = buildTimeline(
      { ...dataset, charts: { ...dataset.charts, yakuzo_sample: swap0F.chart } },
      'yakuzo_sample'
    );
    const st0F = getStateAt(sim0F, 0);
    expect(st0F.allies.falulu?.pos).toEqual({ x: 3, y: 2 });
    expect(st0F.allies.requiem?.pos).toEqual({ x: 4, y: 1 });
  });

  it('guards ally move destinations on blocked and ally_blocked tiles while allowing skill targeting on ally_blocked tiles', () => {
    const dataset = loadClonedSampleDataset();
    const baseStage = dataset.stages.black_abyss_yakuzo!;
    const stageWithTiles = {
      ...baseStage,
      grid: {
        ...baseStage.grid,
        blocked_tiles: [{ x: 1, y: 1 }],
        ally_blocked_tiles: [{ x: 6, y: 2 }],
      },
    };
    const baseChart = dataset.charts.yakuzo_sample!;

    // 1. canMoveUnitToTile は blocked と ally_blocked の双方を拒否し、通常マスは許可
    expect(canMoveUnitToTile(stageWithTiles, { x: 1, y: 1 })).toBe(false);
    expect(canMoveUnitToTile(stageWithTiles, { x: 6, y: 2 })).toBe(false);
    expect(canMoveUnitToTile(stageWithTiles, { x: 3, y: 2 })).toBe(true);

    // 2. moveUnitOnBoard は blocked / ally_blocked への移動を無変更で抑止する
    const rejectedBlocked = moveUnitOnBoard(baseChart, stageWithTiles, 'requiem', { x: 1, y: 1 }, {
      absF: 30,
      maxFrame: 2250,
      dataset,
    });
    expect(rejectedBlocked.changed).toBe(false);
    expect(rejectedBlocked.chart).toBe(baseChart);

    const rejectedAllyBlocked = moveUnitOnBoard(
      baseChart,
      stageWithTiles,
      'requiem',
      { x: 6, y: 2 },
      { absF: 30, maxFrame: 2250, dataset }
    );
    expect(rejectedAllyBlocked.changed).toBe(false);
    expect(rejectedAllyBlocked.chart).toBe(baseChart);

    // 3. canPickTileForCommand: 移動コマンドでは blocked / ally_blocked を拒否
    const moveCmd = { actor: 'requiem', action_id: 'move' };
    expect(canPickTileForCommand(stageWithTiles, dataset, moveCmd, { x: 1, y: 1 })).toBe(false);
    expect(canPickTileForCommand(stageWithTiles, dataset, moveCmd, { x: 6, y: 2 })).toBe(false);
    expect(canPickTileForCommand(stageWithTiles, dataset, moveCmd, { x: 2, y: 2 })).toBe(true);

    // 4. canPickTileForCommand: スキル／局長権能の対象マス指定では ally_blocked（敵が存在しうるマス）も許可
    const skillCmd = { actor: 'requiem', action_id: 'req_ult4' };
    const potestasCmd = { actor: 'chief', action_id: 'empower' };
    expect(canPickTileForCommand(stageWithTiles, dataset, skillCmd, { x: 6, y: 2 })).toBe(true);
    expect(canPickTileForCommand(stageWithTiles, dataset, skillCmd, { x: 1, y: 1 })).toBe(true);
    expect(canPickTileForCommand(stageWithTiles, dataset, potestasCmd, { x: 6, y: 2 })).toBe(true);
    // ただし盤面範囲外はスキルであっても拒否
    expect(canPickTileForCommand(stageWithTiles, dataset, skillCmd, { x: 8, y: 0 })).toBe(false);
  });

  it('resolves single and all same-frame active command conflicts by cascading into free active frames and preserving Undo/sort invariants', () => {
    const loaded = loadDatasetFromRawFiles(getRawFilesWithLegacyFixtures());
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error('Expected valid dataset');

    const dataset = loaded.data;
    const baseChart = dataset.charts.yakuzo_sample!;
    const chartWithConflicts = {
      ...baseChart,
      commands: [
        // 20F に 3 件重複（かつ 21F は既に別コマンドで埋まっており、22F には AA のみ存在する状態）
        {
          id: 'c20_a',
          input_f: 20,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult4',
          purpose: 'action' as const,
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core' as const,
        },
        {
          id: 'c20_b',
          input_f: 20,
          sub_f: 0,
          actor: 'falulu',
          action_id: 'fal_ult',
          purpose: 'action' as const,
          target_pos: { x: 5, y: 1 },
          depends_on: [],
          tier: 'core' as const,
        },
        {
          id: 'c20_c',
          input_f: 20,
          sub_f: 0,
          actor: 'chief',
          action_id: 'empower',
          purpose: 'action' as const,
          target_unit: 'requiem',
          target_pos: { x: 3, y: 2 },
          depends_on: [],
          tier: 'core' as const,
        },
        // 21F は既に使用中（連鎖回避で飛ばされること）
        {
          id: 'c21_existing',
          input_f: 21,
          sub_f: 0,
          actor: 'falulu',
          action_id: 'fal_ecb',
          purpose: 'action' as const,
          target_pos: { x: 5, y: 1 },
          depends_on: [],
          tier: 'core' as const,
        },
        // 22F は AA（非能動）のみ存在するため能動フレームとしては空き扱い
        {
          id: 'c22_aa',
          input_f: 22,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_normal',
          purpose: 'action' as const,
          target_unit: 'boss_yakuzo',
          depends_on: [],
          tier: 'core' as const,
        },
        // 50F にも 2 件重複（一括解消の検証用）
        {
          id: 'c50_a',
          input_f: 50,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_switch',
          purpose: 'cancel' as const,
          depends_on: [],
          tier: 'core' as const,
        },
        {
          id: 'c50_b',
          input_f: 50,
          sub_f: 0,
          actor: 'chief',
          action_id: 'empower',
          purpose: 'action' as const,
          target_unit: 'falulu',
          target_pos: { x: 4, y: 1 },
          depends_on: [],
          tier: 'core' as const,
        },
      ],
    };

    // 1. 単一フレーム (20F) 解消: c20_a は 20F に残り、c20_b -> 22F (21F 回避)、c20_c -> 23F へずれる
    const resolved20 = resolveSameFrameConflict(chartWithConflicts, 20, dataset, {
      maxFrame: 2250,
    });
    const byId20 = new Map(resolved20.commands.map((c) => [c.id, c.input_f]));
    expect(byId20.get('c20_a')).toBe(20);
    expect(byId20.get('c21_existing')).toBe(21);
    expect(byId20.get('c20_b')).toBe(22);
    expect(byId20.get('c20_c')).toBe(23);
    // 50F の衝突はまだ残っている
    expect(detectSameFrameActiveCommandConflicts(resolved20, dataset).map((c) => c.frame)).toEqual([
      50,
    ]);
    // input_f 昇順ソートが維持されていること
    for (let i = 1; i < resolved20.commands.length; i += 1) {
      expect(resolved20.commands[i]!.input_f).toBeGreaterThanOrEqual(
        resolved20.commands[i - 1]!.input_f
      );
    }

    // 2. 一括解消 + Undo 1 操作で完全復元
    const editorState = createChartEditorState(chartWithConflicts);
    const resolvedAll = resolveAllSameFrameConflicts(chartWithConflicts, dataset, {
      maxFrame: 2250,
    });
    expect(detectSameFrameActiveCommandConflicts(resolvedAll, dataset)).toEqual([]);
    const byIdAll = new Map(resolvedAll.commands.map((c) => [c.id, c.input_f]));
    expect(byIdAll.get('c50_a')).toBe(50);
    expect(byIdAll.get('c50_b')).toBe(51);

    const committed = commitChartEdit(editorState, resolvedAll);
    expect(committed.past).toHaveLength(1);
    const undone = undoChartEdit(committed);
    expect(detectSameFrameActiveCommandConflicts(undone.draftChart, dataset).map((c) => c.frame)).toEqual([
      20, 50,
    ]);

    // 3. ステージ制限時間上限 (maxFrame) を超過しない安全フォールバック
    const atLimitChart = {
      ...baseChart,
      commands: [
        {
          id: 'limit_a',
          input_f: 100,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult4',
          purpose: 'action' as const,
          target_pos: { x: 5, y: 2 },
          depends_on: [],
          tier: 'core' as const,
        },
        {
          id: 'limit_b',
          input_f: 100,
          sub_f: 0,
          actor: 'falulu',
          action_id: 'fal_ult',
          purpose: 'action' as const,
          target_pos: { x: 5, y: 1 },
          depends_on: [],
          tier: 'core' as const,
        },
      ],
    };
    const resolvedAtLimit = resolveSameFrameConflict(atLimitChart, 100, dataset, {
      maxFrame: 100,
    });
    expect(detectSameFrameActiveCommandConflicts(resolvedAtLimit, dataset)).toEqual([]);
    expect(resolvedAtLimit.commands.every((c) => c.input_f >= 0 && c.input_f <= 100)).toBe(true);
  });

  it('treats OwO Ult (area_anchor: caster) as instant-cast without tile selection and supports Qixing board D&D move, swaps, Undo/Redo, YAML round-trip, easy replay, and log export', () => {
    const baseRaw = getRawFilesWithLegacyFixtures();
    const loaded = loadDatasetFromRawFiles(baseRaw);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const dataset = structuredClone(loaded.data);

    // 1. OwO Ult is instant-cast (requiresTile: false, targetMode: 'instant', previewArea: 'grid_3x3')
    const owoUltTargeting = inspectActionTargeting(dataset, 'owo', 'owo_ult');
    expect(owoUltTargeting.targetMode).toBe('instant');
    expect(owoUltTargeting.requiresTile).toBe(false);
    expect(owoUltTargeting.previewArea).toBe('grid_3x3');
    // OwO ECB remains ally-targeted (requiresTile: true)
    const owoEcbTargeting = inspectActionTargeting(dataset, 'owo', 'owo_ecb');
    expect(owoEcbTargeting.targetMode).toBe('ally_tile');
    expect(owoEcbTargeting.requiresTile).toBe(true);

    const stage = dataset.stages[dataset.charts.yakuzo_sample!.stage_id]!;
    const owoRoster = {
      id: 'owo_edit_roster',
      name: { ja: 'ガオ編集テスト編成', en: 'OwO Edit Roster' },
      entries: [
        {
          convict_id: 'owo',
          level: 90,
          shackle: 4,
          ecb_level: 3,
          skills: [10, 10, 10, 10] as [number, number, number, number],
          crimebrands: [],
          reconstructions: [],
        },
        {
          convict_id: 'bianca',
          level: 90,
          shackle: 0,
          ecb_level: 0,
          skills: [10, 10, 10, 10] as [number, number, number, number],
          crimebrands: [],
          reconstructions: [],
        },
      ],
    };
    const baseOwoChart = {
      id: 'owo_edit_chart',
      name: { ja: 'ガオ編集テスト', en: 'OwO Edit Test' },
      stage_id: stage.id,
      roster_id: owoRoster.id,
      roster: owoRoster,
      selected_buffs: [],
      selected_modules: [],
      initial_positions: {
        owo: { x: 2, y: 2 },
        bianca: { x: 4, y: 2 },
      },
      lint_config: { min_global_input_gap_f: 2 },
      commands: [],
    };
    dataset.rosters[owoRoster.id] = owoRoster;
    dataset.charts[baseOwoChart.id] = baseOwoChart;

    // 2. castSkillOnBoard on OwO Ult omits target_pos and target_unit even if a tile was passed
    const castUlt = castSkillOnBoard(baseOwoChart, {
      actorId: 'owo',
      actionId: 'owo_ult',
      absF: 420,
      maxFrame: stage.time_limit_f,
      targetPos: { x: 6, y: 1 },
      dataset,
    });
    expect(castUlt.command.target_pos).toBeUndefined();
    expect(castUlt.command.target_unit).toBeUndefined();

    // 3. Move OwO at 15F -> spawns Qixing at (2,2), then D&D Qixing solo at 30F, then D&D Qixing onto Bianca (swap) at 45F, then D&D OwO onto Qixing (swap) at 60F
    const editor0 = createChartEditorState(castUlt.chart);
    const step1 = moveUnitOnBoard(editor0.draftChart, stage, 'owo', { x: 3, y: 2 }, {
      absF: 15,
      dataset,
    });
    expect(step1.changed).toBe(true);
    const editor1 = commitChartEdit(editor0, step1.chart);

    const step2 = moveAllySummonOnBoard(
      editor1.draftChart,
      stage,
      'owo',
      'qixing',
      { x: 2, y: 2 },
      { x: 2, y: 3 },
      {
        absF: 30,
        currentAllyPositions: { owo: { x: 3, y: 2 }, bianca: { x: 4, y: 2 } },
        currentAllySummons: [
          { ownerUnitId: 'owo', summonId: 'qixing', pos: { x: 2, y: 2 }, movable: true },
        ],
        dataset,
      }
    );
    expect(step2.changed).toBe(true);
    expect(step2.swappedWithUnitId).toBeNull();
    expect(step2.commandIds).toHaveLength(1);
    const qSoloCmd = step2.chart.commands.find((c) => c.id === step2.commandIds[0])!;
    expect(qSoloCmd.actor).toBe('owo');
    expect(qSoloCmd.summon_id).toBe('qixing');
    expect(qSoloCmd.action_id).toBe('move');
    expect(qSoloCmd.target_pos).toEqual({ x: 2, y: 3 });

    // deriveAllyPositionsAt must ignore summon_id moves so OwO remains at (3,2)
    expect(deriveAllyPositionsAt(step2.chart, 30, 0, dataset).owo).toEqual({ x: 3, y: 2 });

    const editor2 = commitChartEdit(editor1, step2.chart);

    // Drag Qixing (2,3) onto Bianca (4,2) -> atomic 2-way swap (1 Undo step)
    const step3 = moveAllySummonOnBoard(
      editor2.draftChart,
      stage,
      'owo',
      'qixing',
      { x: 2, y: 3 },
      { x: 4, y: 2 },
      {
        absF: 45,
        currentAllyPositions: { owo: { x: 3, y: 2 }, bianca: { x: 4, y: 2 } },
        currentAllySummons: [
          { ownerUnitId: 'owo', summonId: 'qixing', pos: { x: 2, y: 3 }, movable: true },
        ],
        dataset,
      }
    );
    expect(step3.changed).toBe(true);
    expect(step3.swappedWithUnitId).toBe('bianca');
    expect(step3.commandIds).toHaveLength(2);
    const editor3 = commitChartEdit(editor2, step3.chart);

    // Undo restores before the swap in 1 operation; Redo restores the swap
    const undoneSwap = undoChartEdit(editor3);
    expect(undoneSwap.draftChart.commands.length).toBe(editor2.draftChart.commands.length);
    const redoneSwap = redoChartEdit(undoneSwap);
    expect(redoneSwap.draftChart.commands.length).toBe(editor3.draftChart.commands.length);

    // Drag OwO (3,2) onto Qixing (4,2) at 60F -> convict-to-summon atomic swap!
    const step4 = moveUnitOnBoard(redoneSwap.draftChart, stage, 'owo', { x: 4, y: 2 }, {
      absF: 60,
      currentAllyPositions: { owo: { x: 3, y: 2 }, bianca: { x: 2, y: 3 } },
      currentAllySummons: [
        { ownerUnitId: 'owo', summonId: 'qixing', pos: { x: 4, y: 2 }, movable: true },
      ],
      dataset,
    });
    expect(step4.changed).toBe(true);
    expect(step4.swappedWithSummon).toEqual({ ownerUnitId: 'owo', summonId: 'qixing' });
    expect(step4.commandIds).toHaveLength(2);

    // 4. YAML round-trip + safety_guard validation + Timeline + EasyReplay + LogExport
    const yamlText = serializeChartToYaml(step4.chart, { activeRoster: owoRoster });
    expect(yamlText).toContain('summon_id: qixing');

    const parsed = parseAndValidateYaml(yamlText, ChartFileSchema, { source: 'owo_edit_chart.yaml' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const expectedSorted = {
      ...step4.chart,
      commands: sortChartCommandsStable(step4.chart.commands),
    };
    expect(areChartsEqual(parsed.data.commands, expectedSorted.commands)).toBe(true);
    expect(areChartsEqual(parsed.data.initial_positions, expectedSorted.initial_positions)).toBe(
      true
    );

    const reloaded = loadDatasetFromRawFiles({
      ...baseRaw,
      '/data/charts/owo_edit_chart.yaml': yamlText,
    });
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    expect(reloaded.data.charts.owo_edit_chart).toBeDefined();

    const sim = buildTimeline(reloaded.data, 'owo_edit_chart');
    expect(sim.rejectedCommands).toHaveLength(0);
    expect(getStateAt(sim, 60, 0).allies.owo!.pos).toEqual({ x: 4, y: 2 });
    expect(getStateAt(sim, 60, 0).allySummons[0]!.pos).toEqual({ x: 3, y: 2 });

    const replayItems = buildEasyReplayFeed(sim, null, null, 'ja');
    expect(replayItems.some((item) => item.kind === 'move' && item.actorLabel.includes('七星'))).toBe(
      true
    );
    expect(
      replayItems.some(
        (item) =>
          item.kind === 'swap' &&
          (item.actorLabel.includes('七星') || item.swapPartnerLabel?.includes('七星'))
      )
    ).toBe(true);

    const logText = buildBattleLogExportText({ sim, locale: 'en', mode: 'full' });
    expect(logText).toContain('OwO [Qixing]');
    expect(logText).toContain('summon=qixing');
  });

  it('supports pure updateCommandMemo with trimming, empty removal, no-op preservation, Undo/Redo, swap secondary sync, YAML round-trip, and log export', () => {
    const dataset = loadClonedSampleDataset();
    const baseChart = dataset.charts.yakuzo_sample!;
    const targetId = 'cmd_3';

    // 1. 初期状態から空白のみのメモ更新は無変化（同一参照・履歴を積まない）
    const chartWithoutMemo = updateCommand(baseChart, targetId, { memo: null });
    let state = createChartEditorState(chartWithoutMemo);
    const noopBlank = updateCommandMemo(state.draftChart, targetId, '   ', 'ja');
    expect(noopBlank).toBe(state.draftChart);
    state = commitChartEdit(state, noopBlank);
    expect(state.past).toHaveLength(0);
    expect(state.isDirty).toBe(false);

    // 2. 前後空白付きテキストをトリムして設定（Undo 履歴に 1 件積まれる）
    const withMemo = updateCommandMemo(state.draftChart, targetId, '  2コア破壊後に即発動  ', 'ja');
    expect(withMemo).not.toBe(state.draftChart);
    expect(withMemo.commands.find((c) => c.id === targetId)?.memo).toBe('2コア破壊後に即発動');
    state = commitChartEdit(state, withMemo);
    expect(state.past).toHaveLength(1);
    expect(state.isDirty).toBe(true);

    // 3. トリム後同値の再更新は無変化（不要な Undo 履歴を積まない）
    const noopSame = updateCommandMemo(state.draftChart, targetId, ' 2コア破壊後に即発動 ', 'ja');
    expect(noopSame).toBe(state.draftChart);
    state = commitChartEdit(state, noopSame);
    expect(state.past).toHaveLength(1);

    // 4. Chart YAML シリアライズ＆再パース、かんたんリプレイ、構造化ログへ自動反映される
    const yamlWithMemo = serializeChartToYaml(state.draftChart);
    expect(yamlWithMemo).toContain('memo: 2コア破壊後に即発動');
    const parsedWithMemo = parseAndValidateYaml(yamlWithMemo, ChartFileSchema, {
      source: 'memo_roundtrip.yaml',
    });
    expect(parsedWithMemo.ok).toBe(true);
    if (!parsedWithMemo.ok) return;
    expect(parsedWithMemo.data.commands.find((c) => c.id === targetId)?.memo).toBe(
      '2コア破壊後に即発動'
    );

    const simWithMemo = buildTimeline(
      { ...dataset, charts: { ...dataset.charts, yakuzo_sample: state.draftChart } },
      'yakuzo_sample',
      'ja'
    );
    const feedWithMemo = buildEasyReplayFeed(simWithMemo, null, null, 'ja');
    expect(feedWithMemo.find((item) => item.commandId === targetId)?.note).toBe(
      '2コア破壊後に即発動'
    );
    const logWithMemo = buildBattleLogExportText({ sim: simWithMemo, locale: 'ja', mode: 'full' });
    expect(logWithMemo).toContain('memo="2コア破壊後に即発動"');

    // 5. 空文字（空白のみ含む）で memo プロパティを完全削除し、YAML 出力・フィードからも除去される
    const cleared = updateCommandMemo(state.draftChart, targetId, '   ', 'ja');
    const clearedCmd = cleared.commands.find((c) => c.id === targetId)!;
    expect(clearedCmd.memo).toBeUndefined();
    expect('memo' in clearedCmd).toBe(false);
    state = commitChartEdit(state, cleared);
    expect(state.past).toHaveLength(2);
    expect(state.isDirty).toBe(false);

    const yamlCleared = serializeChartToYaml(state.draftChart);
    const parsedCleared = parseAndValidateYaml(yamlCleared, ChartFileSchema, {
      source: 'memo_cleared.yaml',
    });
    expect(parsedCleared.ok).toBe(true);
    if (!parsedCleared.ok) return;
    expect(parsedCleared.data.commands.find((c) => c.id === targetId)?.memo).toBeUndefined();
    const simCleared = buildTimeline(
      { ...dataset, charts: { ...dataset.charts, yakuzo_sample: state.draftChart } },
      'yakuzo_sample',
      'ja'
    );
    const feedCleared = buildEasyReplayFeed(simCleared, null, null, 'ja');
    expect(feedCleared.find((item) => item.commandId === targetId)?.note).toBeUndefined();

    // 6. Undo / Redo でメモ設定・削除が完全復元される
    state = undoChartEdit(state);
    expect(state.draftChart.commands.find((c) => c.id === targetId)?.memo).toBe(
      '2コア破壊後に即発動'
    );
    state = redoChartEdit(state);
    expect(state.draftChart.commands.find((c) => c.id === targetId)?.memo).toBeUndefined();

    // 7. LocalizedText マップ保持更新および空文字での完全削除
    const multiChart = updateCommand(chartWithoutMemo, targetId, {
      memo: { ja: '日本語メモ', en: 'English note' },
    });
    const multiUpdated = updateCommandMemo(multiChart, targetId, '  更新後  ', 'ja');
    expect(multiUpdated.commands.find((c) => c.id === targetId)?.memo).toEqual({
      ja: '更新後',
      en: 'English note',
    });
    const multiCleared = updateCommandMemo(multiUpdated, targetId, '', 'ja');
    expect(multiCleared.commands.find((c) => c.id === targetId)?.memo).toBeUndefined();

    // 8. 2人スワップ統合行: 副コマンド側のみメモを持つ場合も重複せず更新・空確定で双方クリアされる
    const secondId = 'cmd_4';
    let swapChart = updateCommand(chartWithoutMemo, secondId, { memo: '副側メモ' });
    swapChart = updateCommandMemo(swapChart, targetId, 'スワップ更新', 'ja', secondId);
    expect(swapChart.commands.find((c) => c.id === targetId)?.memo).toBeUndefined();
    expect(swapChart.commands.find((c) => c.id === secondId)?.memo).toBe('スワップ更新');

    const swapCleared = updateCommandMemo(swapChart, targetId, '', 'ja', secondId);
    expect(swapCleared.commands.find((c) => c.id === targetId)?.memo).toBeUndefined();
    expect(swapCleared.commands.find((c) => c.id === secondId)?.memo).toBeUndefined();

    // 9. 存在しないコマンド ID は同一参照を返却
    expect(updateCommandMemo(chartWithoutMemo, 'non_existent_cmd', 'test', 'ja')).toBe(
      chartWithoutMemo
    );
  });
});
