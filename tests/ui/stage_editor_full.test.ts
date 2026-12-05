// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { getBundledRawFiles } from '../../src/data/loader.ts';
import {
  buildTimeline,
  getEnemyPositionAt,
  lintTimeline,
  resolveStageWaves,
} from '../../src/engine/index.ts';
import { validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import { StageSchema, type ChartFile } from '../../src/schema/index.ts';
import {
  addEnemyPathPoint,
  addStageEnemy,
  addStageWave,
  applyStageTilePaint,
  checkEnemyPathBlockedCollision,
  clearEnemyPath,
  commitStageEdit,
  createBlankStage,
  createStageEditorState,
  getStageWaveTriggerMode,
  moveStageWave,
  reconcileChartForStage,
  redoStageEdit,
  removeEnemyPathPoint,
  removeStageEnemy,
  removeStageWave,
  serializeStageToYaml,
  setStageEnemyWave,
  undoStageEdit,
  updateEnemyLocalizedName,
  updateEnemyPathPoint,
  updateStageMeta,
  updateStageWave,
} from '../../src/ui/stage_editor.ts';
import { applyUploadedYamlFiles } from '../../src/ui/yaml_upload.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

describe('Stage Editor Full Features — Enemy Movement Path (src/ui/stage_editor.ts)', () => {
  it('seeds spawn origin on empty path, clamps coordinates, sorts ascending without duplicate frames, and stays consistent with getEnemyPositionAt', () => {
    const base = createBlankStage([], { includeDummyEnemy: true });
    const enemyId = base.enemies[0]!.instance_id;
    const origPos = { ...base.enemies[0]!.spawn.pos };
    expect(base.enemies[0]!.path).toEqual([]);

    // 1. 空パスへの最初の経由地追加 → spawn.pos / appear_f を始点として自動固定し、指定座標へ移動する 2 地点を生成
    let st = addEnemyPathPoint(base, enemyId, { pos: { x: 5, y: 2 }, f: 30 }).stage;
    let enemy = st.enemies.find((e) => e.instance_id === enemyId)!;
    expect(enemy.path).toEqual([
      { f: 0, pos: origPos },
      { f: 30, pos: { x: 5, y: 2 } },
    ]);
    expect(getEnemyPositionAt(enemy, 0)).toEqual(origPos);
    expect(getEnemyPositionAt(enemy, 15)).toEqual({
      x: (origPos.x + 5) / 2,
      y: (origPos.y + 2) / 2,
    });
    expect(getEnemyPositionAt(enemy, 30)).toEqual({ x: 5, y: 2 });

    // 2. 重複フレームおよび盤面外座標での追加 → 重複回避 + 盤面内クランプ + 昇順整列
    st = addEnemyPathPoint(st, enemyId, { pos: { x: 99, y: -5 }, f: 30 }).stage;
    enemy = st.enemies.find((e) => e.instance_id === enemyId)!;
    expect(enemy.path).toHaveLength(3);
    expect(enemy.path[1]!.f).toBe(30);
    expect(enemy.path[2]!.f).toBe(31);
    expect(enemy.path[2]!.pos).toEqual({ x: 7, y: 0 });

    // 3. path[0] の座標更新 → spawn.pos も同期され getEnemyPositionAt と乖離しない
    st = updateEnemyPathPoint(st, enemyId, 0, { pos: { x: 6, y: 1 } }).stage;
    enemy = st.enemies.find((e) => e.instance_id === enemyId)!;
    expect(enemy.path[0]!.pos).toEqual({ x: 6, y: 1 });
    expect(enemy.spawn.pos).toEqual({ x: 6, y: 1 });
    expect(getEnemyPositionAt(enemy, 0)).toEqual({ x: 6, y: 1 });

    // 4. フレーム変更による順序入替 ＆ 重複フレーム衝突の安全回避（他地点が消えない）
    st = updateEnemyPathPoint(st, enemyId, 2, { f: 15 }).stage;
    enemy = st.enemies.find((e) => e.instance_id === enemyId)!;
    expect(enemy.path.map((p) => p.f)).toEqual([0, 15, 30]);

    // 5. path[0] 削除 → 新しい path[0] へ spawn.pos が追従、全削除で spawn.pos フォールバック
    st = removeEnemyPathPoint(st, enemyId, 0).stage;
    enemy = st.enemies.find((e) => e.instance_id === enemyId)!;
    expect(enemy.path.map((p) => p.f)).toEqual([15, 30]);
    expect(enemy.spawn.pos).toEqual(enemy.path[0]!.pos);

    st = clearEnemyPath(st, enemyId).stage;
    enemy = st.enemies.find((e) => e.instance_id === enemyId)!;
    expect(enemy.path).toEqual([]);
    expect(getEnemyPositionAt(enemy, 0)).toEqual(enemy.spawn.pos);
    expect(() => StageSchema.parse(st)).not.toThrow();
  });

  it('detects ENEMY_ON_BLOCKED_TILE immediately when enemy path crosses a rock tile', () => {
    const dataset = loadClonedSampleDataset();
    const chartId = 'yakuzo_requiem6_sample';
    const stageId = dataset.charts[chartId]!.stage_id;
    let stage = dataset.stages[stageId]!;

    // (5, 2) に岩（完全侵入不可）を設置し、mob_1 の移動経路を (7, 2) -> (3, 2) で岩を貫通させる
    stage = applyStageTilePaint(stage, 5, 2, 'blocked').stage;
    stage = clearEnemyPath(stage, 'mob_1').stage;
    stage = addEnemyPathPoint(stage, 'mob_1', { f: 90, pos: { x: 3, y: 2 } }).stage;

    const mob = stage.enemies.find((e) => e.instance_id === 'mob_1')!;
    const check = checkEnemyPathBlockedCollision(stage, mob);
    expect(check.hasBlockedCollision).toBe(true);
    expect(check.blockedSegmentIndices).toContain(0);

    const ds = { ...dataset, stages: { ...dataset.stages, [stageId]: stage } };
    const sim = buildTimeline(ds, chartId, 'ja');
    const diags = lintTimeline(sim, 'ja');
    expect(
      diags.some((d) => d.code === 'ENEMY_ON_BLOCKED_TILE' && d.targetId === 'mob_1')
    ).toBe(true);
  });
});

describe('Stage Editor Full Features — Waves & Triggers CRUD (src/ui/stage_editor.ts)', () => {
  it('supports adding, updating all trigger modes, reordering, enemy assignment, safe deletion cleanup, and live wave simulation', () => {
    const dataset = loadClonedSampleDataset();
    let stage = createBlankStage(Object.keys(dataset.stages), {
      includeDefaultSpawns: true,
      includeDummyEnemy: false,
    });

    // 1. Wave 1 / Wave 2 / Wave 3 を追加（一意 ID 自動採番・order 連番）
    const w1Res = addStageWave(stage, {
      name: { ja: '第1波', en: 'Wave 1' },
      initial_delay_f: 15,
      triggerMode: 'clear_or_timeout',
      timeout_f: 120,
      next_wave_delay_f: 10,
    });
    stage = w1Res.stage;
    const w2Res = addStageWave(stage, {
      name: { ja: '第2波', en: 'Wave 2' },
      triggerMode: 'clear_only',
      next_wave_delay_f: 15,
    });
    stage = w2Res.stage;
    const w3Res = addStageWave(stage, {
      name: { ja: '最終波', en: 'Final Wave' },
    });
    stage = w3Res.stage;

    expect(stage.waves?.map((w) => [w.id, w.order])).toEqual([
      ['wave_1', 1],
      ['wave_2', 2],
      ['wave_3', 3],
    ]);
    expect(getStageWaveTriggerMode(stage.waves![0]!)).toBe('clear_or_timeout');
    expect(getStageWaveTriggerMode(stage.waves![1]!)).toBe('clear_only');

    // 2. 各 Wave へ敵を配置・帰属設定
    const e1 = addStageEnemy(stage, { name: { ja: 'W1敵', en: 'W1 Mob' } });
    stage = setStageEnemyWave(e1.stage, e1.enemy.instance_id, 'wave_1').stage;
    const e2 = addStageEnemy(stage, { name: { ja: 'W2敵', en: 'W2 Mob' } });
    stage = setStageEnemyWave(e2.stage, e2.enemy.instance_id, 'wave_2').stage;
    const e3 = addStageEnemy(stage, { name: { ja: 'W3敵', en: 'W3 Boss' } });
    stage = setStageEnemyWave(e3.stage, e3.enemy.instance_id, 'wave_3').stage;

    // 3. Wave 1 のタイムアウト移行 ＆ Wave 2 の全滅待ちのみ（未全滅なら Wave 3 は未到達）をシミュレーション検証
    const baseChart = dataset.charts.yakuzo_requiem6_sample!;
    const chartNoClears = reconcileChartForStage(baseChart, stage);
    const resNoClears = resolveStageWaves(stage, chartNoClears);
    expect(resNoClears.waveById.wave_1?.startF).toBe(15);
    expect(resNoClears.waveById.wave_1?.advanceReason).toBe('timeout');
    expect(resNoClears.waveById.wave_2?.startF).toBe(15 + 120 + 10); // 145F
    expect(resNoClears.waveById.wave_2?.advanceReason).toBe('unreached');
    expect(resNoClears.waveById.wave_3?.startF).toBeNull();

    // Wave 2 を全滅させると Wave 3 が開始される
    const chartWithW2Clear: ChartFile = {
      ...chartNoClears,
      enemy_defeats: { [e2.enemy.instance_id]: 200 },
    };
    const resCleared = resolveStageWaves(stage, chartWithW2Clear);
    expect(resCleared.waveById.wave_2?.advanceReason).toBe('cleared');
    expect(resCleared.waveById.wave_3?.startF).toBe(200 + 15); // 215F

    // 4. トリガー種別切替（clear_only -> clear_or_timeout）および順序入替
    stage = updateStageWave(stage, 'wave_2', {
      triggerMode: 'clear_or_timeout',
      timeout_f: 90,
    }).stage;
    expect(stage.waves![1]!.timeout_f).toBe(90);

    stage = moveStageWave(stage, 'wave_2', 'up').stage;
    expect(stage.waves?.map((w) => [w.id, w.order])).toEqual([
      ['wave_2', 1],
      ['wave_1', 2],
      ['wave_3', 3],
    ]);
    // 先頭 Wave のみ initial_delay_f を保持する
    expect(stage.waves![0]!.initial_delay_f).toBeDefined();
    expect(stage.waves![1]!.initial_delay_f).toBeUndefined();

    // 5. Wave 削除 → 所属していた敵の wave_id が安全解除され、safety_guard 検証とシミュレーションを通過する
    stage = removeStageWave(stage, 'wave_2').stage;
    expect(stage.waves?.map((w) => [w.id, w.order])).toEqual([
      ['wave_1', 1],
      ['wave_3', 2],
    ]);
    expect(stage.enemies.find((e) => e.instance_id === e2.enemy.instance_id)?.wave_id).toBeUndefined();

    const dsValid = {
      ...dataset,
      stages: { ...dataset.stages, [stage.id]: stage },
      charts: {
        ...dataset.charts,
        [baseChart.id]: reconcileChartForStage(baseChart, stage),
      },
    };
    expect(validateDatasetIntegrity(dsValid, {}, 'ja')).toEqual([]);
    const sim = buildTimeline(dsValid, baseChart.id, 'ja');
    expect(sim.waveResolution.hasExplicitWaves).toBe(true);
    expect(sim.waveResolution.waves).toHaveLength(2);

    // 最後の Wave も全削除すると stage.waves が undefined になり単一 Wave モードへ復帰
    stage = removeStageWave(stage, 'wave_1').stage;
    stage = removeStageWave(stage, 'wave_3').stage;
    expect(stage.waves).toBeUndefined();
    expect(() => StageSchema.parse(stage)).not.toThrow();
  });
});

describe('Stage Editor Full Features — Blank Stage, YAML Round-Trip & Cross-Editor Safety', () => {
  it('generates unique blank stages, supports metadata editing & Undo/Redo, and round-trips through YAML upload', () => {
    const dataset = loadClonedSampleDataset();
    const existingIds = Object.keys(dataset.stages);

    const blank1 = createBlankStage(existingIds, {
      includeDefaultSpawns: true,
      includeDummyEnemy: false,
    });
    expect(blank1.id).toBe('custom_stage_1');
    expect(blank1.grid.cols).toBe(8);
    expect(blank1.grid.rows).toBe(5);
    expect(blank1.grid.chief_pos).toEqual({ x: 0, y: 2 });
    expect(blank1.grid.spawn_tiles).toHaveLength(3);
    expect(blank1.enemies).toHaveLength(0);
    expect(() => StageSchema.parse(blank1)).not.toThrow();

    const blank2 = createBlankStage([...existingIds, blank1.id], {
      includeDefaultSpawns: false,
      includeDummyEnemy: true,
    });
    expect(blank2.id).toBe('custom_stage_2');
    expect(blank2.grid.spawn_tiles).toHaveLength(0);
    expect(blank2.enemies).toHaveLength(1);
    expect(() => StageSchema.parse(blank2)).not.toThrow();

    // メタ編集（空文字フォーカス保護含む）＆ Undo/Redo 整合
    let editorState = createStageEditorState(blank2);
    const unchangedEmptyName = updateEnemyLocalizedName(editorState.draftStage.name, 'ja', '   ');
    expect(unchangedEmptyName).toBe(editorState.draftStage.name);

    const metaUpdated = updateStageMeta(editorState.draftStage, {
      name: { ja: '独自テスト盤面', en: 'My Custom Stage' },
      description: { ja: 'カスタム検証用', en: 'Custom verification' },
      time_limit_f: 1800,
      chief_enabled: false,
    });
    expect(metaUpdated.changed).toBe(true);
    editorState = commitStageEdit(editorState, metaUpdated.stage);
    expect(editorState.isDirty).toBe(true);
    expect(editorState.draftStage.time_limit_f).toBe(1800);
    expect(editorState.draftStage.chief_enabled).toBe(false);

    // YAML シリアライズ → 再パース → 100% ラウンドトリップ ＆ アップロード再読込対応
    const dumpedYaml = serializeStageToYaml(editorState.draftStage);
    const parsedStage = StageSchema.parse(yaml.load(dumpedYaml, { schema: yaml.CORE_SCHEMA }));
    expect(parsedStage.id).toBe('custom_stage_2');
    expect(parsedStage.time_limit_f).toBe(1800);
    expect(parsedStage.chief_enabled).toBe(false);
    expect(parsedStage.enemies).toHaveLength(1);

    const uploadOutcome = applyUploadedYamlFiles(getBundledRawFiles(), [
      { name: 'custom_stage_2.yaml', content: dumpedYaml },
    ]);
    expect(uploadOutcome.result.ok).toBe(true);
    expect(uploadOutcome.preferredStageId).toBe('custom_stage_2');
    if (uploadOutcome.result.ok) {
      expect(uploadOutcome.result.data.stages.custom_stage_2?.time_limit_f).toBe(1800);
    }

    // Undo / Redo で完全復元
    editorState = undoStageEdit(editorState);
    expect(editorState.isDirty).toBe(false);
    expect(editorState.draftStage.time_limit_f).toBe(2250);
    editorState = redoStageEdit(editorState);
    expect(editorState.isDirty).toBe(true);
    expect(editorState.draftStage.time_limit_f).toBe(1800);
  });

  it('handles deleted enemies and blank-stage switching safely without crashing simulation, lint, or safety_guard', () => {
    const dataset = loadClonedSampleDataset();
    const chartId = 'waves_sample';
    const baseChart = dataset.charts[chartId]!;
    const baseStage = dataset.stages[baseChart.stage_id]!;
    const roster = dataset.rosters[baseChart.roster_id]!;
    const validAllyIds = new Set(roster.entries.map((e) => e.convict_id));

    // 1. 敵を削除し、チャート側へ削除済み敵 ID（enemy_defeats / target_unit）が残存したまま直接エンジンへ渡してもクラッシュしない
    const stageMissingEnemy = removeStageEnemy(baseStage, 'w1_scout_a').stage;
    const chartWithStaleRefs: ChartFile = {
      ...baseChart,
      enemy_defeats: {
        ...(baseChart.enemy_defeats ?? {}),
        w1_scout_a: 45,
        ghost_enemy_99: 90,
      },
      commands: [
        ...baseChart.commands,
        {
          id: 'cmd_stale_target',
          input_f: 30,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'req_ult4',
          purpose: 'action',
          target_unit: 'w1_scout_a',
          depends_on: [],
          tier: 'core',
        },
      ],
    };

    const rawDs = {
      ...dataset,
      stages: { ...dataset.stages, [stageMissingEnemy.id]: stageMissingEnemy },
      charts: { ...dataset.charts, [chartId]: chartWithStaleRefs },
    };
    expect(() => {
      const sim = buildTimeline(rawDs, chartId, 'ja');
      lintTimeline(sim, 'ja');
    }).not.toThrow();

    // 2. reconcileChartForStage で非破壊整合すると、味方 target_unit は保持しつつ削除済み敵・Wave 参照を安全整理し safety_guard 0 エラー
    const blankStage = createBlankStage(Object.keys(dataset.stages), {
      includeDefaultSpawns: true,
      includeDummyEnemy: false,
    });
    const reconciled = reconcileChartForStage(chartWithStaleRefs, blankStage, validAllyIds);
    expect(reconciled.stage_id).toBe(blankStage.id);
    expect(reconciled.enemy_defeats).toBeUndefined();
    expect(reconciled.wave_clears).toBeUndefined();
    // 元のチャートオブジェクトは破壊されていない
    expect(chartWithStaleRefs.stage_id).toBe(baseChart.stage_id);
    expect(chartWithStaleRefs.enemy_defeats?.w1_scout_a).toBe(45);
    // 削除済み敵を指していた target_unit は解除され、味方を指すコマンド（局長権能等）は維持される
    const staleCmd = reconciled.commands.find((c) => c.id === 'cmd_stale_target');
    expect(staleCmd?.target_unit).toBeUndefined();

    const safeDs = {
      ...dataset,
      stages: { ...dataset.stages, [blankStage.id]: blankStage },
      charts: { ...dataset.charts, [chartId]: reconciled },
    };
    expect(validateDatasetIntegrity(safeDs, {}, 'ja')).toEqual([]);
    const simBlank = buildTimeline(safeDs, chartId, 'ja');
    expect(simBlank.stage.id).toBe(blankStage.id);
    expect(() => lintTimeline(simBlank, 'ja')).not.toThrow();
  });
});
