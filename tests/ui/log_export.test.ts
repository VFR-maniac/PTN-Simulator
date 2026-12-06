// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { describe, expect, it } from 'vitest';
import {
  analyzeBattleResources,
  buildDamageLedger,
  buildTimeline,
  getResourceSnapshotAt,
  type SimulationTimeline,
} from '../../src/engine/index.ts';
import type {
  ChartFile,
  EnemyInstance,
  GameDataset,
  RosterEntry,
  RosterFile,
  Stage,
} from '../../src/schema/index.ts';
import {
  buildBattleLogExportFilename,
  buildBattleLogExportText,
  sanitizeExportFilenameSegment,
} from '../../src/ui/log_export.ts';
import { APP_VERSION } from '../../src/ui/version.ts';
import { buildLogRows } from '../../src/ui/view_helpers.ts';
import { loadClonedSampleDataset } from '../engine/fixtures.ts';

function buildBiancaMargaretExportScenario(options?: {
  reforge?: RosterEntry['reforge'];
  enemies?: EnemyInstance[];
  extraCommands?: ChartFile['commands'];
  durationF?: number;
}): { dataset: GameDataset; sim: SimulationTimeline } {
  const dataset = loadClonedSampleDataset();
  const stageId = 'stage_log_export_bianca_margaret';
  const rosterId = 'roster_log_export_bianca_margaret';
  const chartId = 'chart_log_export_bianca_margaret';

  const stage: Stage = {
    id: stageId,
    name: { ja: 'ビアンカ×マルガリータ検証ステージ', en: 'Bianca x Margaret Export Stage' },
    grid: {
      cols: 8,
      rows: 5,
      chief_pos: { x: 0, y: 2 },
      spawn_tiles: [{ x: 7, y: 2 }],
      blocked_tiles: [],
      ally_blocked_tiles: [],
    },
    time_limit_f: 2700,
    chief_enabled: true,
    stage_modifiers: [],
    enemies: options?.enemies ?? [
      {
        instance_id: 'boss_main',
        name: { ja: 'メインボス', en: 'Main Boss' },
        classification: 'boss',
        size: '1x1',
        allow_ally_overlap: false,
        stats: { hp: 200000, def: 200, mdf: 200 },
        spawn: { pos: { x: 4, y: 2 }, appear_f: 0, targetable_f: 0 },
        core_spec: {
          has_core: true,
          initial_state: 'exposed',
          initial_cores: 2,
          break_duration_f: 150,
          expose_events: [],
        },
        path: [],
      },
      {
        instance_id: 'far_elite',
        name: { ja: '遠隔エリート', en: 'Far Elite' },
        classification: 'elite',
        size: '1x1',
        allow_ally_overlap: false,
        stats: { hp: null, def: null, mdf: null },
        spawn: { pos: { x: 7, y: 0 }, appear_f: 0, targetable_f: 0 },
        core_spec: {
          has_core: false,
          initial_state: 'none',
          initial_cores: 0,
          break_duration_f: 150,
          expose_events: [],
        },
        path: [],
      },
    ],
  };

  dataset.reforgeExAnchors = {
    ...(dataset.reforgeExAnchors ?? {}),
    ex_reticle_test: {
      id: 'ex_reticle_test',
      name: { ja: 'テストEX・狙撃強化', en: 'Test EX Precision' },
      summary: { ja: 'レチクル専用テストEX', en: 'Reticle test EX anchor' },
      cost: 2,
      min_stage: 1,
      allowed_tendencies: ['reticle'],
      modifiers: [],
      action_patches: [],
      unlock_action_ids: [],
      on_mark_reactions: [],
    },
  };

  const reforgeConfig: RosterEntry['reforge'] = options?.reforge ?? {
    stage: 4,
    disabled_stat_node_ids: ['stage_2_stat'],
    disabled_jump_stages: [4],
    selected_anchor_ids: ['bianca_s4_public_opinion'],
    selected_ex_anchor_ids: ['ex_reticle_test'],
  };

  const roster: RosterFile = {
    id: rosterId,
    name: { ja: 'ログ出力検証編成', en: 'Log Export Test Roster' },
    chief_potestas: 'empower',
    entries: [
      {
        convict_id: 'bianca',
        level: 90,
        shackle: 4,
        ecb_level: 3,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: ['inversion_slash'],
        reforge: reforgeConfig,
      },
      {
        convict_id: 'margaret',
        level: 90,
        shackle: 5,
        ecb_level: 1,
        skills: [10, 10, 10, 10],
        reconstructions: [],
        crimebrands: [],
      },
    ],
  };

  const chart: ChartFile = {
    id: chartId,
    name: { ja: 'ビアンカ×マルガリータログ出力テスト', en: 'Bianca x Margaret Export Chart' },
    stage_id: stageId,
    roster_id: rosterId,
    selected_buffs: [],
    selected_modules: [],
    initial_positions: {
      bianca: { x: 3, y: 2 },
      margaret: { x: 2, y: 2 },
    },
    lint_config: { min_global_input_gap_f: 2 },
    duration_f: options?.durationF ?? 450,
    commands: [
      {
        id: 'cmd_marg_reposition',
        input_f: 10,
        sub_f: 0,
        actor: 'margaret',
        action_id: 'move',
        purpose: 'reposition',
        target_pos: { x: 2, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_marg_ult',
        input_f: 150,
        sub_f: 0,
        actor: 'margaret',
        action_id: 'margaret_ult',
        purpose: 'action',
        target_pos: { x: 4, y: 2 },
        depends_on: [],
        tier: 'core',
      },
      {
        id: 'cmd_bianca_ult',
        input_f: 160,
        sub_f: 0,
        actor: 'bianca',
        action_id: 'bianca_ult',
        purpose: 'action',
        depends_on: ['cmd_marg_ult'],
        tier: 'core',
      },
      ...(options?.extraCommands ?? []),
    ],
  };

  dataset.stages[stageId] = stage;
  dataset.rosters[rosterId] = roster;
  dataset.charts[chartId] = chart;

  const sim = buildTimeline(dataset, chartId, 'ja');
  return { dataset, sim };
}

describe('Structured battle log export (src/ui/log_export.ts)', () => {
  it('outputs all 4 sections ([META], [ROSTER], [ENEMIES & SUMMONS], [TIMELINE LOG]) with Bianca Reforge anchors, statue_of_peace#1 lifecycle, damage/HP changes, and weakspot marks', () => {
    const { sim } = buildBiancaMargaretExportScenario();
    const ledger = buildDamageLedger(sim, sim.dataset.rules, sim.dataset, 'ja', {
      critMode: 'expected',
    });

    const text = buildBattleLogExportText({
      sim,
      ledger,
      locale: 'ja',
      critMode: 'expected',
      timeDisplayMode: 'remaining',
      maxFrame: 450,
    });

    // 4 セクション見出しの存在と順序を検証
    const idxMeta = text.indexOf('[META]');
    const idxRoster = text.indexOf('[ROSTER]');
    const idxEnemies = text.indexOf('[ENEMIES & SUMMONS]');
    const idxTimeline = text.indexOf('[TIMELINE LOG]');
    expect(idxMeta).toBeGreaterThanOrEqual(0);
    expect(idxRoster).toBeGreaterThan(idxMeta);
    expect(idxEnemies).toBeGreaterThan(idxRoster);
    expect(idxTimeline).toBeGreaterThan(idxEnemies);

    const metaSection = text.slice(idxMeta, idxRoster);
    const rosterSection = text.slice(idxRoster, idxEnemies);
    const enemiesSection = text.slice(idxEnemies, idxTimeline);
    const timelineSection = text.slice(idxTimeline);

    // [META]: バージョン・チャート・言語・クリ評価・時間表記・フレーム・集計対象/除外召喚物内訳
    expect(metaSection).toContain(`v${APP_VERSION}`);
    expect(metaSection).toContain('chart_log_export_bianca_margaret');
    expect(metaSection).toContain('ja');
    expect(metaSection).toContain('expected');
    expect(metaSection).toContain('remaining');
    expect(metaSection).toContain('450F');
    expect(metaSection).toContain('集計対象');
    expect(metaSection).toContain('除外召喚物');

    // [ROSTER]: コンビクト基本情報 ＋ ビアンカ再構築 1 行サマリ（選択アンカー・EX・未解放深化/ジャンプ）
    expect(rosterSection).toContain('bianca (ビアンカ)');
    expect(rosterSection).toContain('Lv.90');
    expect(rosterSection).toContain('4枷');
    expect(rosterSection).toContain('専属Lv.3');
    expect(rosterSection).toContain('10/10/10/10');
    expect(rosterSection).toContain('[再構築]');
    expect(rosterSection).toContain('段階Ⅳ (4)');
    expect(rosterSection).toContain('コスト 5/18');
    expect(rosterSection).toContain('世論の場・選択');
    expect(rosterSection).toContain('テストEX・狙撃強化');
    expect(rosterSection).toContain('深化Ⅱ');
    expect(rosterSection).toContain('ジャンプⅡ');

    // [ENEMIES & SUMMONS]: 通常敵（数値HP/不明HP）および敵扱い召喚物 statue_of_peace#1 の出現・終了・被ヒット・除外フラグ
    expect(enemiesSection).toContain('boss_main');
    expect(enemiesSection).toContain('HP=200000');
    expect(enemiesSection).toContain('far_elite');
    expect(enemiesSection).toContain('不明(null)');
    expect(enemiesSection).toContain('statue_of_peace#1');
    expect(enemiesSection).toContain('集計除外(ignore_in_score)');
    // 彫像が破壊(stack_zero)または時間切れ(expired)で消滅した時刻・理由が記録されていること
    expect(enemiesSection).toMatch(/statue_of_peace#1.*終了=残 \d{2}:\d{2}\.\d{2} \(\d+F\)/);
    expect(enemiesSection).toMatch(/statue_of_peace#1.*(破壊\(stack_zero\)|時間切れ\(expired\))/);
    expect(enemiesSection).toContain('終了=alive');

    // [TIMELINE LOG]: 全イベント時刻表記「残 mm:ss.mm (xxxF)」、種別タグ、ダメージ対象別倍率・HP変化・マーク付与/消去・召喚生成/消滅・通常移動
    expect(timelineSection).toMatch(/残 \d{2}:\d{2}\.\d{2} \(10F\) \[CMD\]/);
    expect(timelineSection).toMatch(/残 \d{2}:\d{2}\.\d{2} \(10F\) \[MOVE\]/);
    expect(timelineSection).toMatch(/\[SUMMON\].*statue_of_peace#1/);
    expect(timelineSection).toContain('[DMG]');
    expect(timelineSection).toContain('HP 200000->');
    expect(timelineSection).toContain('[MARK]');
    expect(timelineSection).toContain('weakspot');
    expect(timelineSection).toContain('[BUFF]');
    expect(timelineSection).toContain('[EG]');
  });

  it('clearly distinguishes Bianca Reforge Stage IV exclusive choice anchors in [ROSTER]', () => {
    const scenPublic = buildBiancaMargaretExportScenario({
      reforge: {
        stage: 4,
        selected_anchor_ids: ['bianca_s4_public_opinion'],
      },
    });
    const scenInterview = buildBiancaMargaretExportScenario({
      reforge: {
        stage: 4,
        selected_anchor_ids: ['bianca_s4_exclusive_interview'],
      },
    });

    const outPublic = buildBattleLogExportText({ sim: scenPublic.sim, locale: 'ja' });
    const outInterview = buildBattleLogExportText({ sim: scenInterview.sim, locale: 'ja' });

    expect(outPublic).toContain('世論の場・選択');
    expect(outPublic).not.toContain('独占インタビュー・選択');
    expect(outInterview).toContain('独占インタビュー・選択');
    expect(outInterview).not.toContain('世論の場・選択');
  });

  it('supports both JA and EN locales deterministically and keeps full vs filtered mode behavior', () => {
    const { sim } = buildBiancaMargaretExportScenario();

    const jaFull = buildBattleLogExportText({ sim, locale: 'ja', mode: 'full' });
    const jaFullRepeat = buildBattleLogExportText({ sim, locale: 'ja', mode: 'full' });
    expect(jaFull).toBe(jaFullRepeat);

    const enFull = buildBattleLogExportText({ sim, locale: 'en', mode: 'full' });
    expect(enFull).toContain('[META]');
    expect(enFull).toContain('[ROSTER]');
    expect(enFull).toContain('[ENEMIES & SUMMONS]');
    expect(enFull).toContain('[TIMELINE LOG]');
    expect(enFull).toContain('Language: en');
    expect(enFull).toContain('Court of Public Opinion (Choice)');
    expect(enFull).toContain('excluded(ignore_in_score)');
    expect(enFull).toMatch(/Rem \d{2}:\d{2}\.\d{2} \(\d+F\)/);

    // full モードは通常移動(reposition)も含むが、filtered + showAllMoves: false では省略される
    expect(jaFull).toContain('cmd=cmd_marg_reposition');
    const jaFiltered = buildBattleLogExportText({
      sim,
      locale: 'ja',
      mode: 'filtered',
      showAllMoves: false,
      resolutionMode: 2,
    });
    expect(jaFiltered).not.toContain('cmd=cmd_marg_reposition');
    expect(jaFiltered).toContain('cmd=cmd_marg_ult');
  });

  it('produces complete export for bundled sample chart including core breaks and defeats', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'starter6_sample', 'ja');
    const text = buildBattleLogExportText({ sim, locale: 'ja' });

    expect(text).toContain('[META]');
    expect(text).toContain('starter6_sample');
    expect(text).toContain('[ROSTER]');
    expect(text).toContain('[ENEMIES & SUMMONS]');
    expect(text).toContain('[TIMELINE LOG]');
    expect(text).toContain('[CORE]');
    expect(text).toContain('[DMG]');
  });

  it('sanitizes chart IDs and formats timestamped filenames safely', () => {
    const fixedDate = new Date(2026, 11, 6, 9, 5, 42); // 2026-12-06 09:05:42 local
    expect(buildBattleLogExportFilename('yakuzo_requiem6_sample', fixedDate)).toBe(
      'ptn_log_yakuzo_requiem6_sample_20261206-090542.txt'
    );
    expect(buildBattleLogExportFilename('bad/name:with*chars?<>|"  ..v1', fixedDate)).toBe(
      'ptn_log_bad_name_with_chars_v1_20261206-090542.txt'
    );
    expect(sanitizeExportFilenameSegment('   ///:::...   ')).toBe('chart');
    expect(buildBattleLogExportFilename('   ', fixedDate)).toBe(
      'ptn_log_chart_20261206-090542.txt'
    );
  });

  it('outputs ally recipients (never enemies) on team/ally [BUFF] apply logs in both export and UI rows', () => {
    const dataset = loadClonedSampleDataset();
    const sim = buildTimeline(dataset, 'yakuzo_requiem6_sample', 'ja');
    const logText = buildBattleLogExportText({ sim, locale: 'ja' });
    const uiRows = buildLogRows(sim, undefined, undefined, 'ja');

    // 霽川『天道陣』や離塵 1 枷など味方全体バフ（scope: 'team'）の [BUFF] 行は味方名のみを出力し、敵名を含まないこと
    const jichuanBuffLines = logText
      .split('\n')
      .filter((line) => line.includes('[BUFF] 霽川') && line.includes('天道陣'));
    expect(jichuanBuffLines.length).toBeGreaterThan(0);
    for (const line of jichuanBuffLines) {
      expect(line).toContain('-> ');
      expect(line).toContain('レクイエム');
      expect(line).toContain('霽川');
      expect(line).not.toContain('封印崩しの厄像');
      expect(line).not.toContain('雑魚A');
    }

    const lichenS1BuffLines = logText
      .split('\n')
      .filter((line) => line.includes('[BUFF] 離塵') && line.includes('1枷'));
    expect(lichenS1BuffLines.length).toBeGreaterThan(0);
    for (const line of lichenS1BuffLines) {
      expect(line).toContain('レクイエム');
      expect(line).not.toContain('封印崩しの厄像');
      expect(line).not.toContain('雑魚A');
    }

    // 詳細ログ UI 行（buildLogRows）でも味方全体バフの targetLabel に敵名が混入しないこと
    const jichuanUiBuffRows = uiRows.filter(
      (row) =>
        row.detailBadge === 'BUFF' &&
        row.actorId === 'jichuan' &&
        row.actionLabel.includes('天道陣')
    );
    expect(jichuanUiBuffRows.length).toBeGreaterThan(0);
    for (const row of jichuanUiBuffRows) {
      expect(row.targetLabel).toContain('レクイエム');
      expect(row.targetLabel).not.toContain('封印崩しの厄像');
      expect(row.targetLabel).not.toContain('雑魚A');
    }
  });

  it('consolidates same-unit 0F opening EG bonuses (Margaret S5 +10 +10 => single +20 event) without reducing total', () => {
    const { sim } = buildBiancaMargaretExportScenario();
    const res = analyzeBattleResources(sim);

    // 5 枷マルガリータは 2 枷 (+10) ＋ 5 枷 (+10) ＝ 合計 +20 を維持しつつ、0F opening_convict は 1 イベントへ統合される
    expect(getResourceSnapshotAt(res, 0).units.margaret?.current).toBe(20);
    const margOpeningEvents = res.gainEvents.filter(
      (e) =>
        e.kind === 'opening_convict' &&
        e.abs_f === 0 &&
        e.targetUnitId === 'margaret' &&
        e.resource === 'energy'
    );
    expect(margOpeningEvents).toHaveLength(1);
    expect(margOpeningEvents[0]?.amount).toBe(20);
    expect(margOpeningEvents[0]?.appliedAmount).toBe(20);
    expect(margOpeningEvents[0]?.specBreakdown).toHaveLength(2);

    // 構造化戦闘ログでも +10 が 2 行に分裂せず、+20 の 1 行へ統合出力されること
    const logText = buildBattleLogExportText({ sim, resourceAnalysis: res, locale: 'ja' });
    const margOpeningLines = logText
      .split('\n')
      .filter((line) => line.includes('(0F) [EG] マルガリータ') && line.includes('-> マルガリータ'));
    expect(margOpeningLines).toHaveLength(1);
    expect(margOpeningLines[0]).toContain('energy +20');
    expect(margOpeningLines[0]).not.toContain('energy +10');
  });

  it('distinguishes Bianca P1 vs Margaret [Escort] periodic_auto mark_consume sources in engine events, UI log rows, and JA/EN structured logs', () => {
    const { sim } = buildBiancaMargaretExportScenario();

    const periodicConsumes = sim.events.filter(
      (ev): ev is Extract<typeof ev, { kind: 'mark_consume' }> =>
        ev.kind === 'mark_consume' && ev.triggerKind === 'periodic_auto'
    );
    const biancaP1Events = periodicConsumes.filter(
      (ev) => ev.sourceUnitId === 'bianca' && ev.actionId === 'bianca_p1_auto_weakspot'
    );
    const margaretEscortEvents = periodicConsumes.filter(
      (ev) => ev.sourceUnitId === 'margaret' && ev.actionId === 'margaret_trait_auto_weakspot'
    );

    expect(biancaP1Events.length).toBeGreaterThan(0);
    expect(margaretEscortEvents.length).toBeGreaterThan(0);

    // 実行アクター（consumerUnitId）はいずれもビアンカのまま不変、由来メタ情報で明確に区別されること
    for (const ev of biancaP1Events) {
      expect(ev.consumerUnitId).toBe('bianca');
      expect(ev.sourceModifierId).toBe('bianca_ult_focus_state');
      expect(ev.sourceLabel).toEqual({ ja: 'P1『#タグを追記する』', en: "P1 '#AddTag'" });
    }
    for (const ev of margaretEscortEvents) {
      expect(ev.consumerUnitId).toBe('bianca');
      expect(ev.sourceModifierId).toBe('margaret_escort_stacks');
      expect(ev.sourceLabel).toEqual({ ja: '【護衛】', en: '[Escort]' });
    }

    // 構造化ログ出力（日本語・英語双方）で由来ソース名が区別して出力されること
    const jaLog = buildBattleLogExportText({ sim, locale: 'ja', mode: 'full' });
    const enLog = buildBattleLogExportText({ sim, locale: 'en', mode: 'full' });

    const jaBiancaP1Lines = jaLog
      .split('\n')
      .filter((line) =>
        line.includes('[MARK] ビアンカ | マーク消去:') &&
        line.includes('(-1, periodic_auto / ビアンカ P1『#タグを追記する』)')
      );
    const jaMargaretEscortLines = jaLog
      .split('\n')
      .filter((line) =>
        line.includes('[MARK] ビアンカ | マーク消去:') &&
        line.includes('(-1, periodic_auto / マルガリータ【護衛】)') &&
        line.includes('statue_of_peace#1')
      );
    expect(jaBiancaP1Lines.length).toBe(biancaP1Events.length);
    expect(jaMargaretEscortLines.length).toBe(margaretEscortEvents.length);

    const enBiancaP1Lines = enLog
      .split('\n')
      .filter((line) =>
        line.includes('[MARK] Bianca | consume mark:') &&
        line.includes("(-1, periodic_auto / Bianca P1 '#AddTag')")
      );
    const enMargaretEscortLines = enLog
      .split('\n')
      .filter((line) =>
        line.includes('[MARK] Bianca | consume mark:') &&
        line.includes('(-1, periodic_auto / Margaret [Escort])') &&
        line.includes('statue_of_peace#1')
      );
    expect(enBiancaP1Lines.length).toBe(biancaP1Events.length);
    expect(enMargaretEscortLines.length).toBe(margaretEscortEvents.length);

    // UI 詳細ログ（buildLogRows）でも日本語・英語双方で両由来が明確に区別されること
    const jaUiRows = buildLogRows(sim, undefined, undefined, 'ja');
    const enUiRows = buildLogRows(sim, undefined, undefined, 'en');

    const jaUiBiancaP1 = jaUiRows.filter(
      (r) =>
        r.detailBadge === 'MARK' &&
        r.markConsumeTriggerKind === 'periodic_auto' &&
        r.markConsumeSourceUnitId === 'bianca'
    );
    const jaUiMargaretEscort = jaUiRows.filter(
      (r) =>
        r.detailBadge === 'MARK' &&
        r.markConsumeTriggerKind === 'periodic_auto' &&
        r.markConsumeSourceUnitId === 'margaret'
    );
    expect(jaUiBiancaP1.length).toBe(biancaP1Events.length);
    expect(jaUiMargaretEscort.length).toBe(margaretEscortEvents.length);
    expect(jaUiBiancaP1[0]?.actorId).toBe('bianca');
    expect(jaUiBiancaP1[0]?.actionLabel).toContain('ビアンカ P1『#タグを追記する』');
    expect(jaUiMargaretEscort[0]?.actorId).toBe('bianca');
    expect(jaUiMargaretEscort[0]?.actionLabel).toContain('マルガリータ【護衛】');

    const enUiBiancaP1 = enUiRows.filter(
      (r) =>
        r.detailBadge === 'MARK' &&
        r.markConsumeTriggerKind === 'periodic_auto' &&
        r.markConsumeSourceUnitId === 'bianca'
    );
    const enUiMargaretEscort = enUiRows.filter(
      (r) =>
        r.detailBadge === 'MARK' &&
        r.markConsumeTriggerKind === 'periodic_auto' &&
        r.markConsumeSourceUnitId === 'margaret'
    );
    expect(enUiBiancaP1[0]?.actionLabel).toContain("Bianca P1 '#AddTag'");
    expect(enUiMargaretEscort[0]?.actionLabel).toContain('Margaret [Escort]');
  });

  it('automatically derives periodic_auto sourceLabel from referenced modifier label when spec.label is omitted', () => {
    const { dataset, sim: baseSim } = buildBiancaMargaretExportScenario();
    // 明示的 label を意図的に削除して、データ駆動フォールバック（required_self_buff_id / required_stack_buff_id の modifier.label 解決）を検証
    const bianca = dataset.convicts.bianca;
    const margaret = dataset.convicts.margaret;
    expect(bianca?.periodic_mark_consumers?.[0]).toBeDefined();
    expect(margaret?.periodic_mark_consumers?.[0]).toBeDefined();
    delete bianca!.periodic_mark_consumers![0]!.label;
    delete margaret!.periodic_mark_consumers![0]!.label;

    const sim = buildTimeline(dataset, baseSim.chart.id, 'ja');
    const jaLog = buildBattleLogExportText({ sim, locale: 'ja', mode: 'full' });
    const enLog = buildBattleLogExportText({ sim, locale: 'en', mode: 'full' });

    // label 未指定時は required_self_buff_id / required_stack_buff_id に対応する modifier.label が自動採用されること
    expect(jaLog).toContain('periodic_auto / ビアンカ 必殺『焦点』（【フォーカス】変身・180F）');
    expect(jaLog).toContain('periodic_auto / マルガリータ【護衛】（残スタック・300F）');
    expect(enLog).toContain("periodic_auto / Bianca Ult 'Focus' ([Focus] State, 180F)");
    expect(enLog).toContain('periodic_auto / Margaret [Escort] (Stacks, 300F)');
  });
});
