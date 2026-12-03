// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { getBundledRawFiles, loadDatasetFromRawFiles } from '../../src/data/loader.ts';
import { buildTimeline } from '../../src/engine/index.ts';
import { parseAndValidateYaml, validateDatasetIntegrity } from '../../src/safety/safety_guard.ts';
import { ChartFileSchema } from '../../src/schema/index.ts';
import {
  addCommand,
  areChartsEqual,
  commitChartEdit,
  createChartEditorState,
  deleteCommand,
  duplicateCommand,
  finalizeChartDragEdit,
  moveCommandFrame,
  previewChartEdit,
  redoChartEdit,
  resetChartEdits,
  serializeChartToYaml,
  setEnemyDefeatFrame,
  setWaveClearFrame,
  undoChartEdit,
  updateCommand,
  updateLocalizedTextField,
} from '../../src/ui/chart_editor.ts';
import { formatEnemySelectOptionLabel } from '../../src/ui/view_helpers.ts';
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
    const baseRaw = getBundledRawFiles();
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
      expect(areChartsEqual(yakuzoParsed.data, editedYakuzo)).toBe(true);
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
      expect(areChartsEqual(wavesParsed.data, editedWaves)).toBe(true);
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
      expect(areChartsEqual(reloaded.data.charts.yakuzo_sample, editedYakuzo)).toBe(true);
      expect(areChartsEqual(reloaded.data.charts.waves_sample, editedWaves)).toBe(true);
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
});
