// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { getBundledRawFiles, loadBundledDataset } from '../../src/data/loader.ts';
import { buildDamageLedger, buildTimeline } from '../../src/engine/index.ts';
import {
  ChartFileSchema,
  resolveChartRoster,
  type ChartFile,
  type GameDataset,
  type RosterFile,
} from '../../src/schema/index.ts';
import {
  addCommand,
  serializeChartToYaml,
} from '../../src/ui/chart_editor.ts';
import {
  replaceConvictInRoster,
  replaceUnitCrimebrands,
  setRosterUnitReforgeStage,
  toggleRosterUnitReforgeAnchor,
  updateRosterUnitParams,
} from '../../src/ui/roster_editor.ts';
import { applyUploadedYamlFiles } from '../../src/ui/yaml_upload.ts';

function loadClonedBundledDataset(): GameDataset {
  const loaded = loadBundledDataset();
  if (!loaded.ok) {
    throw new Error(`Bundled dataset failed: ${JSON.stringify(loaded.issues)}`);
  }
  return structuredClone(loaded.data);
}

describe('Chart YAML 1-file complete reproduction (inline roster + stable command sorting)', () => {
  it('omits roster block when unedited and stably sorts commands by input_f ascending', () => {
    const dataset = loadClonedBundledDataset();
    const baseChart = dataset.charts.yakuzo_requiem6_sample!;
    const baseRoster = dataset.rosters[baseChart.roster_id]!;

    // 末尾へ早いフレームおよび同一フレームの複数コマンドを追加して安定ソートを検証
    const unsortedChart: ChartFile = {
      ...structuredClone(baseChart),
      commands: [
        ...baseChart.commands,
        {
          id: 'cmd_tie_first',
          input_f: 30,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'requiem_normal',
          purpose: 'action',
          target_unit: 'yakuzo',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_tie_second',
          input_f: 30,
          sub_f: 0,
          actor: 'falulu',
          action_id: 'falulu_normal',
          purpose: 'action',
          target_unit: 'yakuzo',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
        {
          id: 'cmd_early_tail',
          input_f: 5,
          sub_f: 0,
          actor: 'requiem',
          action_id: 'requiem_normal',
          purpose: 'action',
          target_unit: 'yakuzo',
          target_pos: { x: 4, y: 2 },
          depends_on: [],
          tier: 'core',
        },
      ],
    };

    const exported = serializeChartToYaml(unsortedChart, {
      activeRoster: baseRoster,
      baseRoster,
      convictMaster: dataset.convicts,
    });

    const parsed = ChartFileSchema.parse(yaml.load(exported, { schema: yaml.CORE_SCHEMA }));
    // 未編集編成では冗長な roster ブロックを省略する
    expect(parsed.roster).toBeUndefined();

    // commands が input_f 昇順に整列されていること
    for (let i = 1; i < parsed.commands.length; i += 1) {
      expect(parsed.commands[i]!.input_f).toBeGreaterThanOrEqual(parsed.commands[i - 1]!.input_f);
    }
    // 末尾へ追加した 5F コマンドが先頭側へ移動していること
    const idxEarly = parsed.commands.findIndex((c) => c.id === 'cmd_early_tail');
    const idxFirst30 = parsed.commands.findIndex((c) => c.id === 'cmd_tie_first');
    const idxSecond30 = parsed.commands.findIndex((c) => c.id === 'cmd_tie_second');
    expect(idxEarly).toBeGreaterThanOrEqual(0);
    expect(idxEarly).toBeLessThan(idxFirst30);
    // 同フレーム 30F の出現順（cmd_tie_first -> cmd_tie_second）が維持されること（安定ソート）
    expect(idxFirst30).toBeLessThan(idxSecond30);
  });

  it('embeds edited roster (member swap + Bianca Reforge Stage IV + crimebrands) and reproduces 100% on fresh import without breaking shared-roster charts', () => {
    const dataset = loadClonedBundledDataset();
    const baseChart = structuredClone(dataset.charts.yakuzo_requiem6_sample!);
    const baseRoster = structuredClone(dataset.rosters[baseChart.roster_id]!);

    // 1. レクイエムをビアンカへ、ファルルをマルガリータへ差し替え（チャート初期配置＆コマンドも連動更新）
    const repBianca = replaceConvictInRoster(
      baseRoster,
      baseChart,
      'requiem',
      'bianca',
      dataset.convicts
    );
    expect(repBianca.changed).toBe(true);

    const repMargaret = replaceConvictInRoster(
      repBianca.roster,
      repBianca.chart,
      'falulu',
      'margaret',
      dataset.convicts
    );
    expect(repMargaret.changed).toBe(true);

    let editedRoster: RosterFile = repMargaret.roster;
    let editedChart: ChartFile = {
      ...repMargaret.chart,
      initial_positions: {
        ...repMargaret.chart.initial_positions,
        margaret: { x: 1, y: 2 },
        bianca: { x: 2, y: 2 },
      },
      commands: [],
      duration_f: 450,
    };

    // 2. ビアンカの枷・専属・刻印・再構築（段階Ⅳ・アンカー選択）およびマルガリータ5枷を編集
    editedRoster = updateRosterUnitParams(
      editedRoster,
      'bianca',
      { shackle: 4, ecb_level: 3, level: 90, skills: [10, 10, 10, 10] },
      dataset.convicts
    );
    editedRoster = replaceUnitCrimebrands(
      editedRoster,
      'bianca',
      ['tuning_zero', 'hope', 'corridor_echo'],
      dataset.crimebrands
    ).roster;
    editedRoster = setRosterUnitReforgeStage(
      editedRoster,
      'bianca',
      4,
      dataset.convicts,
      dataset.reforgeExAnchors
    );
    editedRoster = toggleRosterUnitReforgeAnchor(
      editedRoster,
      'bianca',
      'bianca_s2_shutter_burst',
      dataset.convicts,
      dataset.reforgeExAnchors
    ).roster;
    editedRoster = toggleRosterUnitReforgeAnchor(
      editedRoster,
      'bianca',
      'bianca_s4_hot_topic',
      dataset.convicts,
      dataset.reforgeExAnchors
    ).roster;
    editedRoster = toggleRosterUnitReforgeAnchor(
      editedRoster,
      'bianca',
      'bianca_s4_public_opinion',
      dataset.convicts,
      dataset.reforgeExAnchors
    ).roster;
    editedRoster = updateRosterUnitParams(
      editedRoster,
      'margaret',
      { shackle: 5, ecb_level: 1, level: 90, skills: [10, 10, 10, 10] },
      dataset.convicts
    );

    // 3. 意図的に時系列逆順（175F -> 160F -> 150F）でコマンドを末尾追加
    editedChart = addCommand(editedChart, {
      id: 'cmd_bianca_hot_topic',
      input_f: 175,
      actor: 'bianca',
      action_id: 'bianca_reforge_hot_topic',
      target_pos: { x: 4, y: 2 },
    }).chart;
    editedChart = addCommand(editedChart, {
      id: 'cmd_bianca_ult',
      input_f: 160,
      actor: 'bianca',
      action_id: 'bianca_ult',
    }).chart;
    editedChart = addCommand(editedChart, {
      id: 'cmd_marg_ult',
      input_f: 150,
      actor: 'margaret',
      action_id: 'margaret_ult',
      target_pos: { x: 4, y: 2 },
    }).chart;

    // 4. 編集直後の基準シミュレーション結果を取得
    const refDataset: GameDataset = {
      ...dataset,
      charts: { ...dataset.charts, [editedChart.id]: editedChart },
      rosters: { ...dataset.rosters, [editedChart.roster_id]: editedRoster },
    };
    const refSim = buildTimeline(refDataset, editedChart.id, 'ja');
    const refLedger = buildDamageLedger(refSim);
    expect(refLedger.hits.length).toBeGreaterThan(0);

    // 5. Chart YAML へエクスポート（編成変更あり -> roster 同梱 ＆ commands 昇順整列）
    const exportedYaml = serializeChartToYaml(editedChart, {
      activeRoster: editedRoster,
      baseRoster,
      convictMaster: dataset.convicts,
    });
    const parsedChart = ChartFileSchema.parse(
      yaml.load(exportedYaml, { schema: yaml.CORE_SCHEMA })
    );
    expect(parsedChart.roster).toBeDefined();
    expect(parsedChart.commands.map((c) => c.input_f)).toEqual([150, 160, 175]);
    expect(parsedChart.commands.map((c) => c.id)).toEqual([
      'cmd_marg_ult',
      'cmd_bianca_ult',
      'cmd_bianca_hot_topic',
    ]);

    // 6. 新規バンドルデータセットへこの Chart YAML 1 本のみをインポート
    const mergeOutcome = applyUploadedYamlFiles(
      getBundledRawFiles(),
      [{ name: 'yakuzo_bianca_exported.yaml', content: exportedYaml }],
      'ja'
    );
    expect(mergeOutcome.result.ok).toBe(true);
    if (!mergeOutcome.result.ok) return;

    const importedDataset = mergeOutcome.result.data;
    expect(mergeOutcome.preferredChartId).toBe(editedChart.id);

    // インライン編成が解決され、メンバー・再構築段階Ⅳ・アンカー・刻印が 100% 復元されること
    const restoredChart = importedDataset.charts[editedChart.id]!;
    const restoredRoster = resolveChartRoster(importedDataset, restoredChart);
    expect(restoredRoster).toBeDefined();
    const biancaEntry = restoredRoster?.entries.find((e) => e.convict_id === 'bianca');
    expect(biancaEntry).toBeDefined();
    expect(biancaEntry?.shackle).toBe(4);
    expect(biancaEntry?.ecb_level).toBe(3);
    expect(biancaEntry?.crimebrands).toEqual(['tuning_zero', 'hope', 'corridor_echo']);
    expect(biancaEntry?.reforge?.stage).toBe(4);
    expect(biancaEntry?.reforge?.selected_anchor_ids).toEqual(
      expect.arrayContaining([
        'bianca_s2_shutter_burst',
        'bianca_s4_hot_topic',
        'bianca_s4_public_opinion',
      ])
    );

    // 7. インポート後のシミュレーション結果（ヒット件数・倍率・推定実ダメージ）が編集元と 100% 一致すること
    const importedSim = buildTimeline(importedDataset, editedChart.id, 'ja');
    const importedLedger = buildDamageLedger(importedSim);
    expect(importedLedger.hits).toHaveLength(refLedger.hits.length);
    for (let i = 0; i < refLedger.hits.length; i += 1) {
      expect(importedLedger.hits[i]!.actionId).toBe(refLedger.hits[i]!.actionId);
      expect(importedLedger.hits[i]!.targetEnemyId).toBe(refLedger.hits[i]!.targetEnemyId);
      expect(importedLedger.hits[i]!.effectiveMultiplier).toBeCloseTo(
        refLedger.hits[i]!.effectiveMultiplier,
        6
      );
      expect(importedLedger.hits[i]!.estimatedDamage ?? 0).toBeCloseTo(
        refLedger.hits[i]!.estimatedDamage ?? 0,
        4
      );
    }

    // 8. 同一 roster_id を参照する別チャート（waves_sample）が破壊されていないこと
    const wavesSim = buildTimeline(importedDataset, 'waves_sample', 'ja');
    expect(wavesSim.roster.entries.some((e) => e.convict_id === 'requiem')).toBe(true);
  });

  it('supports standalone Chart YAML with brand-new custom roster_id and strictly rejects invalid inline roster', () => {
    const dataset = loadClonedBundledDataset();
    const baseChart = structuredClone(dataset.charts.starter6_sample!);
    const baseRoster = structuredClone(dataset.rosters[baseChart.roster_id]!);

    const customRosterId = 'custom_inline_only_roster';
    const customChart: ChartFile = {
      ...baseChart,
      id: 'custom_inline_only_chart',
      roster_id: customRosterId,
    };
    const customRoster: RosterFile = {
      ...baseRoster,
      id: customRosterId,
    };

    const exportedYaml = serializeChartToYaml(customChart, {
      activeRoster: customRoster,
      convictMaster: dataset.convicts,
    });
    const mergeOk = applyUploadedYamlFiles(
      getBundledRawFiles(),
      [{ name: 'custom_inline_only.yaml', content: exportedYaml }],
      'ja'
    );
    expect(mergeOk.result.ok).toBe(true);
    if (mergeOk.result.ok) {
      expect(mergeOk.result.data.rosters[customRosterId]).toBeDefined();
      const sim = buildTimeline(mergeOk.result.data, customChart.id, 'ja');
      expect(sim.roster.id).toBe(customRosterId);
    }

    // 不正なコンビクト ID を含むインライン roster は厳格棄却され、roster. パスと実ファイル名が報告されること
    const invalidYaml = exportedYaml.replace('convict_id: hella', 'convict_id: unknown_convict_xyz');
    const mergeBad = applyUploadedYamlFiles(
      getBundledRawFiles(),
      [{ name: 'bad_inline_roster.yaml', content: invalidYaml }],
      'ja'
    );
    expect(mergeBad.result.ok).toBe(false);
    if (!mergeBad.result.ok) {
      expect(
        mergeBad.result.issues.some(
          (issue) =>
            issue.source === 'bad_inline_roster.yaml' &&
            issue.code === 'MISSING_REFERENCE' &&
            issue.path.startsWith('roster.entries[')
        )
      ).toBe(true);
    }
  });
});
