// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import { loadDatasetWithLegacyFixtures } from '../fixtures/legacy_dataset.ts';
import {
  formatSafetyIssues,
  parseAndValidateYaml,
  validateDatasetIntegrity,
} from '../../src/safety/safety_guard.ts';
import {
  RosterFileSchema,
  RulesFileSchema,
  StageSchema,
  type GameDataset,
} from '../../src/schema/index.ts';

function cloneValidDataset(): GameDataset {
  const loaded = loadDatasetWithLegacyFixtures();
  if (!loaded.ok) {
    throw new Error(`Bundled fixture dataset must be valid: ${formatSafetyIssues(loaded.issues)}`);
  }
  return structuredClone(loaded.data);
}

describe('safety_guard boundary validation', () => {
  it('rejects malformed YAML syntax with line and column context', () => {
    const brokenYaml = 'fps: 15\nbuckets:\n  - { id: atk_pct, label: [unclosed\n';
    const result = parseAndValidateYaml(brokenYaml, RulesFileSchema, {
      source: 'untrusted/broken.yaml',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues[0]?.code).toBe('YAML_SYNTAX_ERROR');
      expect(result.issues[0]?.source).toBe('untrusted/broken.yaml');
      expect(result.issues[0]?.path).toContain('line');
    }
  });

  it('rejects YAML payloads exceeding the configured byte size limit', () => {
    const oversized = `fps: 15\n# ${'x'.repeat(2048)}\n`;
    const result = parseAndValidateYaml(oversized, RulesFileSchema, {
      source: 'untrusted/huge.yaml',
      maxBytes: 256,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues[0]?.code).toBe('YAML_SIZE_EXCEEDED');
      expect(result.issues[0]?.message).toContain('exceeds limit');
    }
  });

  it('formats Zod schema validation errors with human-readable paths', () => {
    const invalidRules = 'fps: "fifteen"\nbuckets: []\n';
    const result = parseAndValidateYaml(invalidRules, RulesFileSchema, {
      source: 'untrusted/rules.yaml',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.every((i) => i.code === 'SCHEMA_VALIDATION_ERROR')).toBe(true);
      const formatted = formatSafetyIssues(result.issues);
      expect(formatted).toContain('untrusted/rules.yaml :: fps');
      expect(formatted).toContain('untrusted/rules.yaml :: buckets');
    }
  });

  it('rejects undefined convict_id, stage_id, roster_id, and action_id references', () => {
    const dataset = cloneValidDataset();
    dataset.rosters.sample_roster.entries.push({
      convict_id: 'ghost_convict',
      level: 90,
      shackle: 0,
      compliance: 100,
      ecb_level: 1,
      skills: [10, 10, 10, 10],
      reconstructions: [],
      crimebrands: [],
    });
    dataset.charts.yakuzo_sample.commands.push({
      id: 'cmd_bad_action',
      input_f: 120,
      sub_f: 0,
      actor: 'requiem',
      action_id: 'nonexistent_skill',
      purpose: 'action',
      depends_on: [],
      tier: 'core',
    });
    dataset.charts.bad_refs = {
      id: 'bad_refs',
      name: '参照切れチャート',
      stage_id: 'missing_stage',
      roster_id: 'missing_roster',
      selected_buffs: [],
      selected_modules: ['missing_module'],
      initial_positions: {},
      lint_config: { min_global_input_gap_f: 2 },
      commands: [],
    };

    const issues = validateDatasetIntegrity(dataset);
    const codesAndMessages = issues.map((i) => `${i.code}:${i.path}:${i.message}`);

    expect(codesAndMessages.some((m) => m.includes('MISSING_REFERENCE') && m.includes('ghost_convict'))).toBe(
      true
    );
    expect(
      codesAndMessages.some((m) => m.includes('MISSING_REFERENCE') && m.includes('nonexistent_skill'))
    ).toBe(true);
    expect(codesAndMessages.some((m) => m.includes('MISSING_REFERENCE') && m.includes('missing_stage'))).toBe(
      true
    );
    expect(codesAndMessages.some((m) => m.includes('MISSING_REFERENCE') && m.includes('missing_roster'))).toBe(
      true
    );
    expect(codesAndMessages.some((m) => m.includes('MISSING_REFERENCE') && m.includes('missing_module'))).toBe(
      true
    );
  });

  it('rejects out-of-bounds coordinates including multi-tile enemy footprints on 8x5 grid', () => {
    const dataset = cloneValidDataset();
    // 8x5 盤面 (y=0..4) では y=4 は盤面内として許容されること
    dataset.charts.yakuzo_sample.commands[0].target_pos = { x: 0, y: 4 };
    expect(validateDatasetIntegrity(dataset)).toEqual([]);

    // 8x5 盤面に対し 2x2 ボスを (7, 4) に置くと (8, 4), (7, 5), (8, 5) が盤面外となる
    dataset.stages.black_abyss_yakuzo.enemies[0].spawn.pos = { x: 7, y: 4 };
    dataset.charts.yakuzo_sample.initial_positions.requiem = { x: 8, y: 0 };
    dataset.charts.yakuzo_sample.commands[0].target_pos = { x: 0, y: 5 };

    const issues = validateDatasetIntegrity(dataset);
    const outOfBounds = issues.filter((i) => i.code === 'OUT_OF_BOUNDS');

    expect(outOfBounds.length).toBeGreaterThanOrEqual(3);
    expect(outOfBounds.some((i) => i.path === 'enemies[0].spawn.pos')).toBe(true);
    expect(outOfBounds.some((i) => i.path === 'initial_positions.requiem')).toBe(true);
    expect(outOfBounds.some((i) => i.path === 'commands[0].target_pos')).toBe(true);
  });

  it('rejects direct and multi-hop depends_on circular references', () => {
    const dataset = cloneValidDataset();
    // cmd_1 -> cmd_2 -> cmd_3 -> cmd_1 の3段ループと、cmd_5 -> cmd_5 の自己ループを作成
    dataset.charts.yakuzo_sample.commands[0].depends_on = ['cmd_3'];
    dataset.charts.yakuzo_sample.commands[4].depends_on = ['cmd_5'];

    const issues = validateDatasetIntegrity(dataset);
    const cycles = issues.filter((i) => i.code === 'CIRCULAR_DEPENDENCY');

    expect(cycles.length).toBeGreaterThanOrEqual(2);
    expect(cycles.some((c) => c.message.includes('cmd_1 -> cmd_3 -> cmd_2 -> cmd_1'))).toBe(true);
    expect(cycles.some((c) => c.message.includes('cmd_5 -> cmd_5'))).toBe(true);
  });

  it('rejects core_spec contradictions (has_core: false with initial_state: exposed) at both schema and integrity layers', () => {
    const contradictoryStageYaml = `
id: broken_core_stage
name: コア仕様矛盾ステージ
grid: { cols: 8, rows: 4 }
enemies:
  - instance_id: paradox_mob
    name: 矛盾個体
    classification: normal
    size: "1x1"
    spawn: { pos: { x: 5, y: 1 }, appear_f: 0, targetable_f: 0 }
    core_spec:
      has_core: false
      initial_state: exposed
`;
    const parseRes = parseAndValidateYaml(contradictoryStageYaml, StageSchema, {
      source: 'untrusted/paradox_stage.yaml',
    });
    expect(parseRes.ok).toBe(false);
    if (!parseRes.ok) {
      expect(parseRes.issues.some((i) => i.code === 'INVALID_CORE_SPEC')).toBe(true);
    }

    // インメモリ改変によるバイパスに対しても validateDatasetIntegrity が確実に棄却することを確認
    const dataset = cloneValidDataset();
    dataset.stages.black_abyss_yakuzo.enemies[1].core_spec = {
      has_core: false,
      initial_state: 'exposed',
      initial_cores: 0,
      break_duration_f: 150,
      expose_events: [],
    };
    const integrityIssues = validateDatasetIntegrity(dataset);
    expect(
      integrityIssues.some(
        (i) => i.code === 'INVALID_CORE_SPEC' && i.path === 'enemies[1].core_spec.initial_state'
      )
    ).toBe(true);
  });

  it('rejects undefined selected_buffs and selected_modules while accepting defined IDs', () => {
    const dataset = cloneValidDataset();
    dataset.stages.black_abyss_yakuzo.stage_modifiers.push({
      id: 'stage_magic_up',
      label: 'ステージ魔法強化',
      source_type: 'stage',
      scope: 'team',
      bucket: 'dmg_up',
      value: 0.15,
    });

    // 正常系: 定義済みの stage_modifiers ID と modules.yaml ID は通過すること
    dataset.charts.yakuzo_sample.selected_buffs = ['stage_magic_up'];
    dataset.charts.yakuzo_sample.selected_modules = ['abyss_magic_surge'];
    expect(validateDatasetIntegrity(dataset)).toEqual([]);

    // 異常系: 未定義の selected_buffs と selected_modules は MISSING_REFERENCE で即時棄却されること
    dataset.charts.yakuzo_sample.selected_buffs = ['stage_magic_up', 'undefined_stage_buff'];
    dataset.charts.yakuzo_sample.selected_modules = ['abyss_magic_surge', 'undefined_module_id'];

    const issues = validateDatasetIntegrity(dataset);
    expect(
      issues.some(
        (i) =>
          i.code === 'MISSING_REFERENCE' &&
          i.path === 'selected_buffs[1]' &&
          i.message.includes('undefined_stage_buff')
      )
    ).toBe(true);
    expect(
      issues.some(
        (i) =>
          i.code === 'MISSING_REFERENCE' &&
          i.path === 'selected_modules[1]' &&
          i.message.includes('undefined_module_id')
      )
    ).toBe(true);
  });

  it('rejects duplicate wave id/order, undefined enemy wave_id, and undefined enemy_defeats / wave_clears keys', () => {
    const dataset = cloneValidDataset();
    const stage = dataset.stages.black_abyss_waves_sample;
    const chart = dataset.charts.waves_sample;
    expect(stage).toBeDefined();
    expect(chart).toBeDefined();

    // 正常系: バンドル済み 3-Wave サンプルはエラーゼロで通過すること
    expect(validateDatasetIntegrity(dataset)).toEqual([]);

    // 異常系1: stage.waves 内の id 重複および order 重複
    stage.waves!.push({
      id: 'wave_1',
      name: { ja: '重複Wave', en: 'Duplicate Wave' },
      order: 2,
      timeout_f: null,
    });
    // 異常系2: stage.enemies[*].wave_id に存在しない Wave ID を指定
    stage.enemies[0]!.wave_id = 'nonexistent_wave';
    // 異常系3: chart.enemy_defeats に存在しない敵 ID を指定
    chart.enemy_defeats = {
      ...(chart.enemy_defeats ?? {}),
      ghost_enemy: 50,
    };
    // 異常系4: chart.wave_clears に存在しない Wave ID を指定
    chart.wave_clears = {
      ghost_wave: 60,
    };

    const issuesEn = validateDatasetIntegrity(dataset);
    expect(
      issuesEn.some((i) => i.code === 'DUPLICATE_ID' && i.path.includes('waves[') && i.path.endsWith('.id'))
    ).toBe(true);
    expect(
      issuesEn.some((i) => i.code === 'DUPLICATE_ID' && i.path.includes('waves[') && i.path.endsWith('.order'))
    ).toBe(true);
    expect(
      issuesEn.some(
        (i) =>
          i.code === 'MISSING_REFERENCE' &&
          i.path === 'enemies[0].wave_id' &&
          i.message.includes('nonexistent_wave')
      )
    ).toBe(true);
    expect(
      issuesEn.some(
        (i) =>
          i.code === 'MISSING_REFERENCE' &&
          i.path === 'enemy_defeats.ghost_enemy' &&
          i.message.includes('ghost_enemy')
      )
    ).toBe(true);
    expect(
      issuesEn.some(
        (i) =>
          i.code === 'MISSING_REFERENCE' &&
          i.path === 'wave_clears.ghost_wave' &&
          i.message.includes('ghost_wave')
      )
    ).toBe(true);

    // 日本語ロケール指定でも正しくローカライズされること
    const issuesJa = validateDatasetIntegrity(dataset, {}, 'ja');
    expect(issuesJa.some((i) => i.path === 'enemy_defeats.ghost_enemy' && i.message.includes('存在しない敵'))).toBe(
      true
    );
    expect(issuesJa.some((i) => i.path === 'wave_clears.ghost_wave' && i.message.includes('存在しない Wave'))).toBe(
      true
    );
  });

  it('validates optional roster.chief_potestas (accepts omitted or valid ID, rejects undefined ID in EN and JA)', () => {
    const dataset = cloneValidDataset();

    // 1. 後方互換: chief_potestas 未指定の既存編成はエラーゼロで通過すること
    expect(dataset.rosters.sample_roster.chief_potestas).toBeUndefined();
    expect(validateDatasetIntegrity(dataset)).toEqual([]);

    // 2. 正常系: マスタに存在する局長権能 ID ('last_stand') を指定した編成 YAML / データセットは通過すること
    const validRosterYaml = `
id: custom_potestas_roster
name: 権能指定編成
chief_potestas: last_stand
entries:
  - { convict_id: requiem, level: 90, shackle: 5, compliance: 100, ecb_level: 3 }
`;
    const parsedRoster = parseAndValidateYaml(validRosterYaml, RosterFileSchema, {
      source: 'rosters/custom_potestas.yaml',
    });
    expect(parsedRoster.ok).toBe(true);
    if (parsedRoster.ok) {
      expect(parsedRoster.data.chief_potestas).toBe('last_stand');
      dataset.rosters.sample_roster.chief_potestas = parsedRoster.data.chief_potestas;
      expect(validateDatasetIntegrity(dataset)).toEqual([]);
    }

    // 3. 異常系: 未定義の chief_potestas ID は MISSING_REFERENCE として英日両ロケールで棄却されること
    dataset.rosters.sample_roster.chief_potestas = 'nonexistent_potestas';
    const issuesEn = validateDatasetIntegrity(dataset);
    expect(
      issuesEn.some(
        (i) =>
          i.code === 'MISSING_REFERENCE' &&
          i.path === 'chief_potestas' &&
          i.message.includes('nonexistent_potestas')
      )
    ).toBe(true);

    const issuesJa = validateDatasetIntegrity(dataset, {}, 'ja');
    expect(
      issuesJa.some(
        (i) =>
          i.code === 'MISSING_REFERENCE' &&
          i.path === 'chief_potestas' &&
          i.message.includes('未定義の局長権能') &&
          i.message.includes('nonexistent_potestas')
      )
    ).toBe(true);
  });

  it('rejects ally_blocked_tiles out-of-bounds, duplicate/conflicting tile coordinates, and chief_pos overlapping blocked_tiles', () => {
    const dataset = cloneValidDataset();
    const stage = dataset.stages.black_abyss_yakuzo!;
    stage.grid.blocked_tiles = [
      { x: 2, y: 1 },
      { x: 2, y: 1 },
      { x: 0, y: 2 }, // chief_pos と重複
    ];
    stage.grid.ally_blocked_tiles = [
      { x: 2, y: 1 }, // blocked_tiles と矛盾
      { x: 8, y: 0 }, // 盤面範囲外
    ];

    const issues = validateDatasetIntegrity(dataset, {}, 'ja');
    expect(
      issues.some((i) => i.code === 'TILE_CONFLICT' && i.path === 'grid.blocked_tiles[1]')
    ).toBe(true);
    expect(
      issues.some((i) => i.code === 'TILE_CONFLICT' && i.path === 'grid.ally_blocked_tiles[0]')
    ).toBe(true);
    expect(
      issues.some((i) => i.code === 'OUT_OF_BOUNDS' && i.path === 'grid.ally_blocked_tiles[1]')
    ).toBe(true);
    expect(
      issues.some((i) => i.code === 'TILE_CONFLICT' && i.path === 'grid.chief_pos')
    ).toBe(true);
  });
});
