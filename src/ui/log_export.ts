// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// React / DOM に一切依存しない純粋な構造化戦闘ログフォーマッタおよびファイル名生成ヘルパ。
// 編成・再構築・敵／敵扱い召喚物の出現と消滅・全フレーム時系列イベント（バフ・マーク・破綻連鎖・
// 被ダメ・HP変化・リソース収支・不発・キャンセル）を人間にも外部解析ツールにも読みやすい
// 決定論的プレーンテキストとして出力する。

import {
  analyzeBattleResources,
  buildDamageLedger,
  compareEventOrder,
  DEFAULT_CRIT_EVAL_MODE,
  formatAreaSpecLabel,
  formatCommandActorLabel,
  formatRemainingTime,
  PERMANENT_DURATION_F,
  resolveUnitReforge,
  resolveWaveDisplayName,
  roundTo,
  type DamageHitRecord,
  type DamageLedger,
  type RejectedCommandRecord,
  type ResourceAnalysisResult,
  type ResourceGainEvent,
  type SimulationTimeline,
  type TimelineEvent,
} from '../engine/index.ts';
import {
  DEFAULT_LOCALE,
  resolveLocalizedText,
  resolveMarkLabel,
  translate,
  type Locale,
} from '../i18n/index.ts';
import {
  isAssistRosterUnit,
  type CritEvalMode,
  type DamageRouting,
  type GameDataset,
  type LocalizedText,
  type ModifierSpec,
} from '../schema/index.ts';
import type { ResolutionMode, TimeDisplayMode } from './types.ts';
import { APP_VERSION } from './version.ts';
import {
  formatEstimatedDamage,
  formatMarkConsumeSourceLabel,
  formatWaveAdvanceReason,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';

export type BattleLogExportMode = 'full' | 'filtered';

export interface BattleLogExportOptions {
  sim: SimulationTimeline;
  ledger?: DamageLedger | null;
  resourceAnalysis?: ResourceAnalysisResult | null;
  locale?: Locale;
  critMode?: CritEvalMode;
  timeDisplayMode?: TimeDisplayMode;
  maxFrame?: number;
  /** 既定は 'full'（全イベント完全版）。'filtered' 指定時は UI の移動フィルタ・解像度設定に従う */
  mode?: BattleLogExportMode;
  /** mode === 'filtered' 時に通常移動（reposition）を含めるか（既定 true） */
  showAllMoves?: boolean;
  /** mode === 'filtered' 時の解像度レベル（既定 3） */
  resolutionMode?: ResolutionMode;
}

const ROMAN_NUMERALS: Readonly<Record<number, string>> = {
  1: 'Ⅰ',
  2: 'Ⅱ',
  3: 'Ⅲ',
  4: 'Ⅳ',
};

const MAX_FILENAME_CHART_SEGMENT_LEN = 64;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

/**
 * 任意のチャート ID 等を OS 横断で安全なファイル名セグメントへサニタイズする。
 * Windows / POSIX の禁止文字・制御文字・空白・先頭末尾ドットを `_` へ置換し空文字時は `chart` へフォールバックする。
 */
export function sanitizeExportFilenameSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|\s]+/g, '_')
    .replace(/\.+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_FILENAME_CHART_SEGMENT_LEN)
    .replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'chart';
}

/**
 * 戦闘ログエクスポート用の安全な `.txt` ファイル名を生成する。
 * 例: `ptn_log_yakuzo_requiem6_sample_20261206-123045.txt`
 */
export function buildBattleLogExportFilename(chartId: string, now: Date = new Date()): string {
  const safeId = sanitizeExportFilenameSegment(chartId);
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = pad2(now.getMonth() + 1);
  const day = pad2(now.getDate());
  const hour = pad2(now.getHours());
  const min = pad2(now.getMinutes());
  const sec = pad2(now.getSeconds());
  return `ptn_log_${safeId}_${year}${month}${day}-${hour}${min}${sec}.txt`;
}

function toRoman(num: number): string {
  return ROMAN_NUMERALS[num] ?? String(num);
}

function formatNumCompact(value: number, digits = 2): string {
  const rounded = roundTo(value, digits);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '');
}

function formatMult(value: number): string {
  return `×${roundTo(value, 2).toFixed(2)}`;
}

function formatTimestamp(
  absF: number,
  subF: number,
  timeLimitF: number,
  fps: number,
  locale: Locale
): string {
  const prefix = translate(locale, 'logExport.timeline.remPrefix');
  const rem = formatRemainingTime(absF, timeLimitF, fps);
  const subSuffix = subF > 0 ? `.${subF}` : '';
  return `${prefix} ${rem} (${absF}F${subSuffix})`;
}

function formatCritModeLabel(critMode: CritEvalMode, locale: Locale): string {
  switch (critMode) {
    case 'expected':
      return `${translate(locale, 'crit.modeExpected')} (expected)`;
    case 'guaranteed':
      return `${translate(locale, 'crit.modeGuaranteed')} (guaranteed)`;
    case 'all_crit':
      return `${translate(locale, 'crit.modeAllCrit')} (all_crit)`;
  }
}

function formatTimeDisplayModeLabel(mode: TimeDisplayMode, locale: Locale): string {
  switch (mode) {
    case 'remaining':
      return `${translate(locale, 'header.timeMode.remaining')} (remaining)`;
    case 'elapsed':
      return `${translate(locale, 'header.timeMode.elapsed')} (elapsed)`;
    case 'frame':
      return `${translate(locale, 'header.timeMode.frame')} (frame)`;
  }
}

function formatSummonDespawnReason(
  reason: 'expired' | 'replaced' | 'stack_zero',
  locale: Locale
): string {
  switch (reason) {
    case 'stack_zero':
      return translate(locale, 'logExport.enemies.reasonStackZero');
    case 'expired':
      return translate(locale, 'logExport.enemies.reasonExpired');
    case 'replaced':
      return translate(locale, 'logExport.enemies.reasonReplaced');
  }
}

function formatDamageRoutingFlag(
  routing: DamageRouting,
  linkedEnemyId: string | null,
  locale: Locale
): string {
  switch (routing) {
    case 'ignore_in_score':
      return translate(locale, 'logExport.enemies.scoreExcluded');
    case 'transfer_to_linked_enemy':
      return translate(locale, 'logExport.enemies.scoreTransferred', {
        target: linkedEnemyId ?? '-',
      });
    case 'normal_enemy':
      return translate(locale, 'logExport.enemies.scoreIncluded');
  }
}

function formatModifierValue(mod: ModifierSpec): string {
  if (mod.value !== undefined) {
    return formatNumCompact(mod.value, 3);
  }
  if (mod.formula) {
    return `formula(${mod.formula})`;
  }
  return '-';
}

function formatDurationLabel(durationF: number | undefined, expiresAtF: number | null): string {
  if (expiresAtF === null || (durationF !== undefined && durationF >= PERMANENT_DURATION_F)) {
    return 'perm';
  }
  if (durationF !== undefined) {
    return `${durationF}F->${expiresAtF}F`;
  }
  return `->${expiresAtF}F`;
}

function resolveEntityName(
  sim: SimulationTimeline,
  summonLabelById: ReadonlyMap<string, LocalizedText>,
  entityId: string,
  locale: Locale
): string {
  const summonLabel = summonLabelById.get(entityId);
  if (summonLabel) {
    return resolveLocalizedText(summonLabel, locale, undefined, entityId);
  }
  const enemy = sim.stage.enemies.find((e) => e.instance_id === entityId);
  if (enemy) {
    return resolveLocalizedText(enemy.name, locale, undefined, entityId);
  }
  return resolveActorName(sim.dataset, entityId, locale);
}

function resolveCrimebrandLabel(
  dataset: GameDataset,
  crimebrandId: string,
  locale: Locale
): string {
  const cb = dataset.crimebrands[crimebrandId];
  return cb ? resolveLocalizedText(cb.name, locale, undefined, crimebrandId) : crimebrandId;
}

function resolveMarkDisplay(
  sim: SimulationTimeline,
  tag: string,
  locale: Locale
): string {
  const label = resolveMarkLabel(tag, locale, sim.dataset.rules.mark_labels);
  return label !== tag ? `${label}(${tag})` : tag;
}

function resolveResourceGainLabel(
  sim: SimulationTimeline,
  ev: ResourceGainEvent,
  locale: Locale
): string {
  switch (ev.kind) {
    case 'opening_convict':
      return locale === 'ja' ? '開幕自身/局長EGボーナス' : 'Opening Convict EG Bonus';
    case 'opening_crimebrand': {
      const cbName = ev.crimebrandId
        ? resolveCrimebrandLabel(sim.dataset, ev.crimebrandId, locale)
        : '';
      return locale === 'ja'
        ? `開幕刻印EG (${cbName || ev.crimebrandId || '-'})`
        : `Opening Crimebrand EG (${cbName || ev.crimebrandId || '-'})`;
    }
    case 'overlimit_crimebrand': {
      const cbName = ev.crimebrandId
        ? resolveCrimebrandLabel(sim.dataset, ev.crimebrandId, locale)
        : '';
      return locale === 'ja'
        ? `限界突破累計トリガー (${cbName || ev.crimebrandId || '-'})`
        : `Overlimit Cumulative Trigger (${cbName || ev.crimebrandId || '-'})`;
    }
    case 'ult_energy_refund':
      return locale === 'ja' ? '必殺エネルギー返還' : 'Ult Energy Refund';
    case 'normal_attack_energy':
      return locale === 'ja' ? '通常攻撃命中EG回復' : 'Normal Attack Hit EG Gain';
    case 'core_break_refund':
      return locale === 'ja' ? 'コア破壊EGリチャージ' : 'Core Break EG Recharge';
    case 'crimebrand_trigger': {
      const cbName = ev.crimebrandId
        ? resolveCrimebrandLabel(sim.dataset, ev.crimebrandId, locale)
        : '';
      return locale === 'ja'
        ? `刻印トリガーEG (${cbName || ev.crimebrandId || '-'})`
        : `Crimebrand Trigger EG (${cbName || ev.crimebrandId || '-'})`;
    }
    case 'effect_energy':
      return ev.triggerActionId
        ? resolveActionLabel(sim.dataset, ev.sourceUnitId, ev.triggerActionId, locale)
        : translate(locale, 'logExport.timeline.egGain');
  }
}

interface ExportTimelineEntry {
  abs_f: number;
  sub_f: number;
  priority: number;
  seqOrder: number;
  sortTieBreak: number;
  kind:
    | 'timeline_event'
    | 'resource_gain'
    | 'rejected_command'
    | 'opening_summon_cancel'
    | 'summon_tile_blocked'
    | 'auto_attack_diag'
    | 'cast_lock_cancel';
  event?: TimelineEvent;
  resourceGain?: ResourceGainEvent;
  rejected?: RejectedCommandRecord;
  openingSummonCancel?: SimulationTimeline['cancelledOpeningSummons'][number];
  summonTileBlocked?: SimulationTimeline['summonOnAllyTileWarnings'][number];
  autoAttackSpan?: SimulationTimeline['autoAttackSpans'][number];
  castCancelSpan?: SimulationTimeline['castCancelSpans'][number];
}

function shouldIncludeInFilteredMode(
  entry: ExportTimelineEntry,
  showAllMoves: boolean,
  resolutionMode: ResolutionMode
): boolean {
  if (entry.kind === 'timeline_event' && entry.event) {
    const ev = entry.event;
    if (
      !showAllMoves &&
      ((ev.kind === 'command_input' &&
        ev.actionCategory === 'move' &&
        ev.command.purpose === 'reposition') ||
        (ev.kind === 'unit_move' && ev.purpose === 'reposition'))
    ) {
      return false;
    }
    if (resolutionMode === 1) {
      return (
        ev.kind === 'wave_start' ||
        ev.kind === 'enemy_defeat' ||
        ev.kind === 'command_input' ||
        ev.kind === 'unit_move' ||
        ev.kind === 'core_expose' ||
        ev.kind === 'core_break_start' ||
        ev.kind === 'core_break_end' ||
        ev.kind === 'enemy_summon_spawn' ||
        ev.kind === 'enemy_summon_despawn' ||
        ev.kind === 'cast_cancelled'
      );
    }
    if (resolutionMode === 2) {
      if (
        ev.kind === 'buff_expire' ||
        ev.kind === 'mark_expire' ||
        ev.kind === 'field_expire' ||
        ev.kind === 'enemy_appear' ||
        ev.kind === 'enemy_targetable'
      ) {
        return false;
      }
      return true;
    }
    return true;
  }

  if (entry.kind === 'resource_gain') {
    return resolutionMode === 3;
  }
  return true;
}

/**
 * シミュレーション結果から構造化戦闘ログ文字列（[META] / [ROSTER] / [ENEMIES & SUMMONS] / [TIMELINE LOG]）を生成する。
 * 既定（mode: 'full'）では UI フィルタで隠れている通常移動やリソース詳細も含め全イベントを欠落なく出力する。
 */
export function buildBattleLogExportText(options: BattleLogExportOptions): string {
  const { sim } = options;
  const locale: Locale = options.locale ?? DEFAULT_LOCALE;
  const critMode: CritEvalMode = options.critMode ?? options.ledger?.critMode ?? DEFAULT_CRIT_EVAL_MODE;
  const timeDisplayMode: TimeDisplayMode = options.timeDisplayMode ?? 'remaining';
  const mode: BattleLogExportMode = options.mode ?? 'full';
  const showAllMoves = mode === 'full' ? true : (options.showAllMoves ?? true);
  const resolutionMode: ResolutionMode = mode === 'full' ? 3 : (options.resolutionMode ?? 3);
  const maxFrame = options.maxFrame ?? sim.chart.duration_f ?? sim.timeLimitF;

  const ledger: DamageLedger =
    options.ledger ??
    buildDamageLedger(sim, sim.dataset.rules, sim.dataset, locale, { critMode });
  const resourceAnalysis: ResourceAnalysisResult =
    options.resourceAnalysis ?? sim.resourceAnalysis ?? analyzeBattleResources(sim);

  const lines: string[] = [];

  // 召喚物インスタンスのメタデータを時系列イベントから収集
  const summonSpawnById = new Map<
    string,
    Extract<TimelineEvent, { kind: 'enemy_summon_spawn' }>
  >();
  const summonDespawnById = new Map<
    string,
    Extract<TimelineEvent, { kind: 'enemy_summon_despawn' }>
  >();
  const summonLabelById = new Map<string, LocalizedText>();
  const sortedEvents = [...sim.events].sort(compareEventOrder);

  for (const ev of sortedEvents) {
    if (ev.kind === 'enemy_summon_spawn') {
      summonSpawnById.set(ev.summonInstanceId, ev);
      summonLabelById.set(ev.summonInstanceId, ev.label);
    } else if (ev.kind === 'enemy_summon_despawn') {
      summonDespawnById.set(ev.summonInstanceId, ev);
    }
  }

  // DamageHitRecord を eventId 別・対象敵別に索引化
  const hitsByEventId = new Map<string, DamageHitRecord[]>();
  const directHitsByEnemyId = new Map<string, DamageHitRecord[]>();
  const routedHitsByTargetId = new Map<string, DamageHitRecord[]>();

  let scoredHitCount = 0;
  let scoredTotalMult = 0;
  let scoredEstDmgSum = 0;
  let scoredAllHaveEstDmg = true;
  let excludedHitCount = 0;
  let excludedTotalMult = 0;

  for (const hit of ledger.hits) {
    const evList = hitsByEventId.get(hit.eventId) ?? [];
    evList.push(hit);
    hitsByEventId.set(hit.eventId, evList);

    const directList = directHitsByEnemyId.get(hit.targetEnemyId) ?? [];
    directList.push(hit);
    directHitsByEnemyId.set(hit.targetEnemyId, directList);

    if (hit.routedTargetEnemyId && hit.routedTargetEnemyId !== hit.targetEnemyId) {
      const routedList = routedHitsByTargetId.get(hit.routedTargetEnemyId) ?? [];
      routedList.push(hit);
      routedHitsByTargetId.set(hit.routedTargetEnemyId, routedList);
    }

    if (hit.excludedFromScore) {
      excludedHitCount += 1;
      excludedTotalMult += hit.effectiveMultiplier;
    } else {
      scoredHitCount += 1;
      scoredTotalMult += hit.effectiveMultiplier;
      if (hit.estimatedDamage !== null) {
        scoredEstDmgSum += hit.estimatedDamage;
      } else {
        scoredAllHaveEstDmg = false;
      }
    }
  }

  // =========================================================================
  // 1. [META] セクション
  // =========================================================================
  const chartTitle = resolveLocalizedText(sim.chart.name, locale, undefined, sim.chart.id);
  const stageTitle = resolveLocalizedText(sim.stage.name, locale, undefined, sim.stage.id);
  const rosterTitle = resolveLocalizedText(sim.roster.name, locale, undefined, sim.roster.id);
  const potestasId = resourceAnalysis.equippedPotestasId;
  const potestasName = resolveLocalizedText(
    sim.dataset.chiefPotestas[potestasId]?.name,
    locale,
    undefined,
    potestasId
  );
  const exportModeLabel =
    mode === 'full'
      ? translate(locale, 'logExport.meta.exportModeFull')
      : translate(locale, 'logExport.meta.exportModeFiltered');

  const scoredEstPart =
    scoredHitCount > 0 && scoredAllHaveEstDmg
      ? ` / ${translate(locale, 'logExport.meta.estDamage')} ${formatEstimatedDamage(scoredEstDmgSum)}`
      : '';
  const totalScoreLine =
    `${translate(locale, 'logExport.meta.scoredHits')}: ${formatMult(scoredTotalMult)} (${scoredHitCount} hits${scoredEstPart})` +
    ` | ${translate(locale, 'logExport.meta.excludedSummonHits')}: ${formatMult(excludedTotalMult)} (${excludedHitCount} hits)`;

  lines.push('[META]');
  lines.push(`${translate(locale, 'logExport.meta.appVersion')}: v${APP_VERSION}`);
  lines.push(`${translate(locale, 'logExport.meta.chart')}: ${sim.chart.id} (${chartTitle})`);
  lines.push(`${translate(locale, 'logExport.meta.stage')}: ${sim.stage.id} (${stageTitle})`);
  lines.push(`${translate(locale, 'logExport.meta.roster')}: ${sim.roster.id} (${rosterTitle})`);
  lines.push(`${translate(locale, 'logExport.meta.chiefPotestas')}: ${potestasId} (${potestasName})`);
  lines.push(`${translate(locale, 'logExport.meta.language')}: ${locale}`);
  lines.push(`${translate(locale, 'logExport.meta.critMode')}: ${formatCritModeLabel(critMode, locale)}`);
  lines.push(
    `${translate(locale, 'logExport.meta.timeMode')}: ${formatTimeDisplayModeLabel(timeDisplayMode, locale)}`
  );
  lines.push(`${translate(locale, 'logExport.meta.exportMode')}: ${exportModeLabel}`);
  lines.push(
    `${translate(locale, 'logExport.meta.simFrames')}: ${maxFrame}F (timeLimit=${sim.timeLimitF}F, ${sim.fps}fps)`
  );
  if (resourceAnalysis.maxMoves !== null) {
    const initialPart =
      resourceAnalysis.initialMoves !== null &&
      resourceAnalysis.initialMoves !== resourceAnalysis.maxMoves
        ? `, initial=${resourceAnalysis.initialMoves}`
        : '';
    const recoveredPart =
      resourceAnalysis.totalRecoveredMoves > 0
        ? `, recovered=+${resourceAnalysis.totalRecoveredMoves}`
        : '';
    lines.push(
      `${translate(locale, 'logExport.meta.moveLimit')}: ${resourceAnalysis.maxMoves} (used=${resourceAnalysis.totalUsedMoves}${initialPart}${recoveredPart})`
    );
  }
  if (resourceAnalysis.moveRestriction) {
    lines.push(
      `${translate(locale, 'logExport.meta.moveRestriction')}: ${formatAreaSpecLabel(
        resourceAnalysis.moveRestriction.area
      )} (anchor=${resourceAnalysis.moveRestriction.anchor})`
    );
  }
  lines.push(`${translate(locale, 'logExport.meta.totalScore')}: ${totalScoreLine}`);
  if (sim.chart.auto_attack_mode === 'on') {
    const acCount = sim.autoAttackSpans.filter((s) => s.status === 'ac_canceled').length;
    const earlyCount = sim.autoAttackSpans.filter((s) => s.status === 'early_canceled').length;
    const savedTotal =
      sim.autoAttackSpans.reduce((acc, s) => acc + s.savedFrames, 0) +
      sim.castCancelSpans.reduce((acc, s) => acc + s.savedFrames, 0);
    lines.push(
      `${translate(locale, 'logExport.meta.autoAttackMode')}: on (spans=${sim.autoAttackSpans.length}, ac=${acCount}, earlyCancel=${earlyCount}, castAc=${sim.castCancelSpans.length}, saved=${savedTotal}F)`
    );
  }
  if (sim.rejectedCommands.length > 0) {
    lines.push(
      `${translate(locale, 'logExport.meta.rejectedCount')}: ${sim.rejectedCommands.length}`
    );
  }
  if (sim.cancelledCasts.length > 0) {
    lines.push(
      `${translate(locale, 'logExport.meta.cancelledCasts')}: ${sim.cancelledCasts.length}`
    );
  }

  // =========================================================================
  // 2. [ROSTER] セクション
  // =========================================================================
  lines.push('');
  lines.push('[ROSTER]');
  const noneText = translate(locale, 'logExport.roster.none');
  for (const entry of sim.roster.entries) {
    const convict = sim.dataset.convicts[entry.convict_id];
    const unitName = resolveLocalizedText(convict?.name, locale, undefined, entry.convict_id);
    const pos = sim.chart.initial_positions[entry.convict_id];
    const posStr = pos ? `(${pos.x},${pos.y})` : '-';
    const shackleStr = translate(locale, 'logExport.roster.shackle', { count: entry.shackle });
    const ecbStr = translate(locale, 'logExport.roster.ecb', { level: entry.ecb_level });
    const skillsStr = `${translate(locale, 'logExport.roster.skills')}=${entry.skills.join('/')}`;
    const cbNames =
      entry.crimebrands.length > 0
        ? entry.crimebrands
            .map((cbId) => `${resolveCrimebrandLabel(sim.dataset, cbId, locale)}(${cbId})`)
            .join(', ')
        : noneText;
    const assistTag = isAssistRosterUnit(entry)
      ? ` [${translate(locale, 'logExport.roster.assist')}]`
      : '';

    lines.push(
      `- ${entry.convict_id} (${unitName})${assistTag} | ${translate(locale, 'logExport.roster.pos')}=${posStr} | Lv.${entry.level} | ${shackleStr} | ${ecbStr} | ${skillsStr} | ${translate(locale, 'logExport.roster.crimebrands')}=[${cbNames}]`
    );

    const resolvedReforge = resolveUnitReforge(
      convict,
      entry,
      sim.dataset.reforgeExAnchors
    );
    if (resolvedReforge.supported && resolvedReforge.stage > 0) {
      const stageLabel = translate(locale, 'logExport.roster.reforgeStage', {
        roman: toRoman(resolvedReforge.stage),
      });
      const costLabel = translate(locale, 'logExport.roster.reforgeCost', {
        used: resolvedReforge.usedCost,
        max: resolvedReforge.maxCost,
      });
      const anchorNames =
        resolvedReforge.selectedAnchors.length > 0
          ? resolvedReforge.selectedAnchors
              .map((a) => resolveLocalizedText(a.name, locale, undefined, a.id))
              .join(', ')
          : noneText;
      const exNames =
        resolvedReforge.selectedExAnchors.length > 0
          ? resolvedReforge.selectedExAnchors
              .map((ex) => resolveLocalizedText(ex.name, locale, undefined, ex.id))
              .join(', ')
          : noneText;
      const disabledLabels: string[] = [];
      for (const sn of resolvedReforge.statNodes) {
        if (!sn.enabled) {
          disabledLabels.push(
            translate(locale, 'logExport.roster.deepenNode', { roman: toRoman(sn.stage) })
          );
        }
      }
      for (const jn of resolvedReforge.jumpNodes) {
        if (!jn.enabled) {
          disabledLabels.push(
            translate(locale, 'logExport.roster.jumpNode', { roman: toRoman(jn.jumpIndex) })
          );
        }
      }
      const disabledStr =
        disabledLabels.length > 0
          ? disabledLabels.join(', ')
          : translate(locale, 'logExport.roster.reforgeAllUnlocked');

      lines.push(
        `  [${translate(locale, 'logExport.roster.reforgePrefix')}] ${stageLabel} (${resolvedReforge.stage}) | ${costLabel} | ${translate(locale, 'logExport.roster.reforgeAnchors')}: [${anchorNames}] | ${translate(locale, 'logExport.roster.reforgeEx')}: [${exNames}] | ${translate(locale, 'logExport.roster.reforgeDisabled')}: [${disabledStr}]`
      );
    }
  }

  // =========================================================================
  // 3. [ENEMIES & SUMMONS] セクション
  // =========================================================================
  lines.push('');
  lines.push('[ENEMIES & SUMMONS]');
  const hpUnknown = translate(locale, 'logExport.enemies.hpUnknown');

  for (const enemy of sim.stage.enemies) {
    const enemyName = resolveLocalizedText(enemy.name, locale, undefined, enemy.instance_id);
    const timing = sim.waveResolution.enemyById[enemy.instance_id];
    const hpText = enemy.stats.hp !== null ? String(enemy.stats.hp) : hpUnknown;
    const appearText =
      timing && !timing.reachable
        ? translate(locale, 'logExport.enemies.unreached')
        : formatTimestamp(timing ? timing.appearF : enemy.spawn.appear_f, 0, sim.timeLimitF, sim.fps, locale);

    let endText = 'alive';
    if (timing?.defeatedF !== null && timing?.defeatedF !== undefined) {
      endText = `${formatTimestamp(timing.defeatedF, 0, sim.timeLimitF, sim.fps, locale)} (${translate(
        locale,
        'logExport.enemies.defeated'
      )})`;
    } else if (enemy.spawn.despawn_f !== undefined && enemy.spawn.despawn_f <= maxFrame) {
      endText = `${formatTimestamp(enemy.spawn.despawn_f, 0, sim.timeLimitF, sim.fps, locale)} (${translate(
        locale,
        'logExport.enemies.despawned'
      )})`;
    }

    const directHits = directHitsByEnemyId.get(enemy.instance_id) ?? [];
    const routedHits = routedHitsByTargetId.get(enemy.instance_id) ?? [];
    const totalHitsForEnemy = directHits.length + routedHits.length;
    const totalMultForEnemy =
      directHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0) +
      routedHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    const wavePart = timing?.waveId ? ` | wave=${timing.waveId}` : '';

    lines.push(
      `- [${translate(locale, 'logExport.enemies.kindEnemy')}] ${enemy.instance_id} (${enemyName}, ${enemy.classification}${wavePart}) | HP=${hpText} | ${translate(locale, 'logExport.enemies.appear')}=${appearText} | ${translate(locale, 'logExport.enemies.end')}=${endText} | ${translate(locale, 'logExport.enemies.hits')}=${totalHitsForEnemy} | ${translate(locale, 'logExport.enemies.cumMult')}=${formatMult(totalMultForEnemy)} | ${translate(locale, 'logExport.enemies.scoreIncluded')}`
    );
  }

  for (const [summonInstanceId, spawnEv] of summonSpawnById.entries()) {
    const summonName = resolveLocalizedText(spawnEv.label, locale, undefined, spawnEv.summonId);
    const sourceName = resolveActorName(sim.dataset, spawnEv.sourceUnitId, locale);
    const hpVal = spawnEv.inheritedStats?.hp ?? null;
    const hpText = hpVal !== null ? String(hpVal) : hpUnknown;
    const appearText = formatTimestamp(
      spawnEv.abs_f,
      spawnEv.sub_f,
      sim.timeLimitF,
      sim.fps,
      locale
    );
    const despawnEv = summonDespawnById.get(summonInstanceId);
    const endText = despawnEv
      ? `${formatTimestamp(
          despawnEv.abs_f,
          despawnEv.sub_f,
          sim.timeLimitF,
          sim.fps,
          locale
        )} (${formatSummonDespawnReason(despawnEv.reason, locale)})`
      : 'alive';

    const summonHits = directHitsByEnemyId.get(summonInstanceId) ?? [];
    const summonMult = summonHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
    const routingFlag = formatDamageRoutingFlag(
      spawnEv.damageRouting,
      spawnEv.linkedEnemyId,
      locale
    );

    lines.push(
      `- [${translate(locale, 'logExport.enemies.kindSummon')}] ${summonInstanceId} (${summonName}, by ${sourceName} @(${spawnEv.pos.x},${spawnEv.pos.y})) | HP=${hpText} | ${translate(locale, 'logExport.enemies.appear')}=${appearText} | ${translate(locale, 'logExport.enemies.end')}=${endText} | ${translate(locale, 'logExport.enemies.hits')}=${summonHits.length} | ${translate(locale, 'logExport.enemies.cumMult')}=${formatMult(summonMult)} | ${routingFlag}`
    );
  }

  // =========================================================================
  // 4. [TIMELINE LOG] セクション
  // =========================================================================
  lines.push('');
  lines.push('[TIMELINE LOG]');

  // 残 HP 追跡マップ（数値 HP が設定された敵・召喚物のみ）
  const remainingHpByEnemyId = new Map<string, number>();
  for (const enemy of sim.stage.enemies) {
    if (enemy.stats.hp !== null) {
      remainingHpByEnemyId.set(enemy.instance_id, enemy.stats.hp);
    }
  }

  // 統合イベント列を構築（sim.events + 補完リソース収支 + 不発コマンド + 開幕召喚キャンセル + 占有召喚スキップ）
  const combined: ExportTimelineEntry[] = [];
  let tieCounter = 0;

  for (const ev of sortedEvents) {
    combined.push({
      abs_f: ev.abs_f,
      sub_f: ev.sub_f,
      priority: ev.priority,
      seqOrder: ev.seqOrder,
      sortTieBreak: tieCounter++,
      kind: 'timeline_event',
      event: ev,
    });
  }

  // TimelineEvent（effect_hit(energy) / energy_gain）と重複しないリソース収支イベントのみ追加
  for (const gain of resourceAnalysis.gainEvents) {
    if (gain.kind === 'effect_energy' || gain.kind === 'crimebrand_trigger') {
      continue;
    }
    combined.push({
      abs_f: gain.abs_f,
      sub_f: gain.sub_f,
      priority: gain.priority,
      seqOrder: 9000 + tieCounter,
      sortTieBreak: tieCounter++,
      kind: 'resource_gain',
      resourceGain: gain,
    });
  }

  for (const rej of sim.rejectedCommands) {
    combined.push({
      abs_f: rej.abs_f,
      sub_f: rej.sub_f,
      priority: 15,
      seqOrder: 9500 + tieCounter,
      sortTieBreak: tieCounter++,
      kind: 'rejected_command',
      rejected: rej,
    });
  }

  for (const cancel of sim.cancelledOpeningSummons) {
    combined.push({
      abs_f: cancel.cancelledAtF,
      sub_f: cancel.cancelledAtSubF,
      priority: 45,
      seqOrder: 9600 + tieCounter,
      sortTieBreak: tieCounter++,
      kind: 'opening_summon_cancel',
      openingSummonCancel: cancel,
    });
  }

  for (const warn of sim.summonOnAllyTileWarnings) {
    combined.push({
      abs_f: warn.absF,
      sub_f: warn.subF,
      priority: 55,
      seqOrder: 9700 + tieCounter,
      sortTieBreak: tieCounter++,
      kind: 'summon_tile_blocked',
      summonTileBlocked: warn,
    });
  }

  for (const span of sim.autoAttackSpans) {
    if (span.status !== 'ac_canceled' && span.status !== 'early_canceled') {
      continue;
    }
    combined.push({
      abs_f: span.actualEndF,
      sub_f: 0,
      priority: 12,
      seqOrder: 9800 + tieCounter,
      sortTieBreak: tieCounter++,
      kind: 'auto_attack_diag',
      autoAttackSpan: span,
    });
  }

  for (const cc of sim.castCancelSpans) {
    combined.push({
      abs_f: cc.cancelF,
      sub_f: 0,
      priority: 12,
      seqOrder: 9850 + tieCounter,
      sortTieBreak: tieCounter++,
      kind: 'cast_lock_cancel',
      castCancelSpan: cc,
    });
  }

  combined.sort((a, b) => {
    const base = compareEventOrder(a, b);
    return base !== 0 ? base : a.sortTieBreak - b.sortTieBreak;
  });

  const filteredEntries =
    mode === 'full'
      ? combined
      : combined.filter((entry) =>
          shouldIncludeInFilteredMode(entry, showAllMoves, resolutionMode)
        );

  if (filteredEntries.length === 0) {
    lines.push(translate(locale, 'logExport.timeline.empty'));
    return lines.join('\n');
  }

  const ts = (absF: number, subF: number) =>
    formatTimestamp(absF, subF, sim.timeLimitF, sim.fps, locale);

  for (const entry of filteredEntries) {
    if (entry.kind === 'resource_gain' && entry.resourceGain) {
      const g = entry.resourceGain;
      const srcName = resolveActorName(sim.dataset, g.sourceUnitId, locale);
      const tgtName = resolveActorName(sim.dataset, g.targetUnitId, locale);
      const label = resolveResourceGainLabel(sim, g, locale);
      const overflowPart =
        g.overflowReleased && g.overflowReleased > 0
          ? ` (overflow +${formatNumCompact(g.overflowReleased, 1)})`
          : '';
      const appliedPart =
        Math.abs(g.appliedAmount - g.amount) > 1e-6
          ? ` (applied +${formatNumCompact(g.appliedAmount, 1)})`
          : '';
      const breakdownPart =
        g.specBreakdown && g.specBreakdown.length > 1
          ? ` [${g.specBreakdown
              .map((part) => {
                const partLabel = part.label
                  ? resolveLocalizedText(part.label, locale, undefined, part.specId)
                  : part.specId;
                return `${partLabel}: +${formatNumCompact(part.amount, 1)}`;
              })
              .join(' + ')}]`
          : '';
      lines.push(
        `${ts(g.abs_f, g.sub_f)} [EG] ${srcName} | ${label} | -> ${tgtName} (${g.resource} +${formatNumCompact(g.amount, 1)}${appliedPart}${overflowPart}${breakdownPart})`
      );
      continue;
    }

    if (entry.kind === 'rejected_command' && entry.rejected) {
      const r = entry.rejected;
      const actorName = formatCommandActorLabel(sim.dataset, r.actor, r.summonId, locale);
      const actionLabel = resolveActionLabel(sim.dataset, r.actor, r.actionId, locale);
      if (r.kind === 'summon_move_invalid') {
        const reasonKey =
          r.reason === 'summon_not_movable'
            ? 'logExport.timeline.rejectedSummonNotMovable'
            : 'logExport.timeline.rejectedSummonNotActive';
        lines.push(
          `${ts(r.abs_f, r.sub_f)} [REJECT] ${actorName} | ${actionLabel} | ${translate(
            locale,
            reasonKey
          )} (summon=${r.summonId ?? ''}, cmd=${r.commandId})`
        );
      } else if (r.kind === 'move_count') {
        lines.push(
          `${ts(r.abs_f, r.sub_f)} [REJECT] ${actorName} | ${actionLabel} | ${translate(
            locale,
            'logExport.timeline.rejectedMoveCount'
          )} (remaining=${formatNumCompact(r.available, 1)}, need=1, cmd=${r.commandId})`
        );
      } else if (r.kind === 'move_restriction') {
        const areaText = r.moveRestriction ? formatAreaSpecLabel(r.moveRestriction.area) : '';
        lines.push(
          `${ts(r.abs_f, r.sub_f)} [REJECT] ${actorName} | ${actionLabel} | ${translate(
            locale,
            'logExport.timeline.rejectedMoveRestrict'
          )} (${r.fromPos?.x ?? 0},${r.fromPos?.y ?? 0}->${r.toPos?.x ?? 0},${r.toPos?.y ?? 0}, area=${areaText}, cmd=${r.commandId})`
        );
      } else {
        lines.push(
          `${ts(r.abs_f, r.sub_f)} [REJECT] ${actorName} | ${actionLabel} | ${translate(
            locale,
            'logExport.timeline.rejected'
          )} (${r.resource}: need ${formatNumCompact(r.required, 1)}, have ${formatNumCompact(r.available, 1)}, cmd=${r.commandId})`
        );
      }
      continue;
    }

    if (entry.kind === 'opening_summon_cancel' && entry.openingSummonCancel) {
      const c = entry.openingSummonCancel;
      const actorName = resolveActorName(sim.dataset, c.unitId, locale);
      const summonName = resolveLocalizedText(c.summonName, locale, undefined, c.summonId);
      lines.push(
        `${ts(c.cancelledAtF, c.cancelledAtSubF)} [SUMMON] ${actorName} | ${summonName} | ${translate(
          locale,
          'logExport.timeline.summonCancelled'
        )} (guard<=${c.cancelUntilF}F, cmd=${c.commandId})`
      );
      continue;
    }

    if (entry.kind === 'summon_tile_blocked' && entry.summonTileBlocked) {
      const w = entry.summonTileBlocked;
      const actorName = resolveActorName(sim.dataset, w.actor, locale);
      const summonName = resolveLocalizedText(w.summonLabel, locale, undefined, w.summonId);
      const occupantName = resolveActorName(sim.dataset, w.occupantAllyId, locale);
      lines.push(
        `${ts(w.absF, w.subF)} [SUMMON] ${actorName} | ${summonName} | ${translate(
          locale,
          'logExport.timeline.summonBlocked'
        )} @(${w.pos.x},${w.pos.y}) occupiedBy=${occupantName}(${w.occupantAllyId})`
      );
      continue;
    }

    if (entry.kind === 'auto_attack_diag' && entry.autoAttackSpan) {
      const sp = entry.autoAttackSpan;
      const actorName = resolveActorName(sim.dataset, sp.unitId, locale);
      const actionLabel = resolveActionLabel(sim.dataset, sp.unitId, sp.actionId, locale);
      if (sp.status === 'ac_canceled') {
        lines.push(
          `${ts(sp.actualEndF, 0)} [AA] ${actorName} | ${actionLabel} [${sp.motionId}] | ${translate(
            locale,
            'logExport.timeline.aaAcCancel'
          )} (-${sp.savedFrames}F, start=${sp.startF}F, guar=${sp.guaranteeF}F, end=${sp.actualEndF}/${sp.plannedEndF}F, cmd=${sp.cancelCommandId ?? ''})`
        );
      } else {
        lines.push(
          `${ts(sp.actualEndF, 0)} [AA] ${actorName} | ${actionLabel} [${sp.motionId}] | ${translate(
            locale,
            'logExport.timeline.aaEarlyCancel'
          )} (cancel=${sp.actualEndF}F < guar=${sp.guaranteeF}F, motionIdx=${sp.motionIndex}, cmd=${sp.cancelCommandId ?? ''})`
        );
      }
      continue;
    }

    if (entry.kind === 'cast_lock_cancel' && entry.castCancelSpan) {
      const cc = entry.castCancelSpan;
      const actorName = resolveActorName(sim.dataset, cc.unitId, locale);
      const actionLabel = resolveActionLabel(sim.dataset, cc.unitId, cc.actionId, locale);
      lines.push(
        `${ts(cc.cancelF, 0)} [AA] ${actorName} | ${actionLabel} | ${translate(
          locale,
          'logExport.timeline.castLockCancel'
        )} (-${cc.savedFrames}F, lock=${cc.castStartF}..${cc.plannedLockEndF}F, cmd=${cc.cancelCommandId})`
      );
      continue;
    }

    const ev = entry.event;
    if (!ev) continue;

    switch (ev.kind) {
      case 'wave_start': {
        const waveName = resolveWaveDisplayName(
          { order: ev.waveOrder, name: ev.waveName },
          locale
        );
        const reasonText = ev.advanceReasonFromPrev
          ? formatWaveAdvanceReason(ev.advanceReasonFromPrev, locale)
          : '-';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [WAVE] ${translate(locale, 'actor.stage')} | ${translate(
            locale,
            'logExport.timeline.waveStart'
          )}: ${waveName} (${ev.waveId}) | prev=${reasonText}, cumLoss=${ev.cumulativeLossF}F`
        );
        break;
      }

      case 'enemy_appear': {
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [SPAWN] ${translate(locale, 'actor.stage')} | ${translate(
            locale,
            'logExport.timeline.enemyAppear'
          )} | ${enemyName}(${ev.enemyId})`
        );
        break;
      }

      case 'enemy_targetable': {
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [TARGET] ${translate(locale, 'actor.stage')} | ${translate(
            locale,
            'logExport.timeline.enemyTargetable'
          )} | ${enemyName}(${ev.enemyId})`
        );
        break;
      }

      case 'enemy_defeat': {
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        const wavePart = ev.waveId ? ` wave=${ev.waveId}` : '';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [DEFEAT] ${enemyName} | ${translate(
            locale,
            'logExport.timeline.enemyDefeat'
          )} | ${enemyName}(${ev.enemyId})${wavePart}`
        );
        break;
      }

      case 'core_expose': {
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        const noteStr = ev.note ? ` (${resolveLocalizedText(ev.note, locale)})` : '';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [CORE] ${enemyName} | ${translate(
            locale,
            'logExport.timeline.coreExpose'
          )} | ${enemyName}(${ev.enemyId}) cores=${ev.count}${noteStr}`
        );
        break;
      }

      case 'core_break_start': {
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        const srcName = resolveActorName(sim.dataset, ev.sourceActor, locale);
        const actionPart = ev.sourceActionId
          ? ` / ${resolveActionLabel(sim.dataset, ev.sourceActor, ev.sourceActionId, locale)}`
          : '';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [CORE] ${srcName} | ${translate(
            locale,
            'logExport.timeline.coreBreakStart'
          )}${actionPart} | -> ${enemyName}(${ev.enemyId}) duration=${ev.breakDurationF}F`
        );
        break;
      }

      case 'core_break_end': {
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [CORE] ${enemyName} | ${translate(
            locale,
            'logExport.timeline.coreBreakEnd'
          )} | ${enemyName}(${ev.enemyId})`
        );
        break;
      }

      case 'command_input': {
        const cmd = ev.command;
        const actorName = formatCommandActorLabel(sim.dataset, cmd.actor, cmd.summon_id, locale);
        const actionLabel = resolveActionLabel(sim.dataset, cmd.actor, cmd.action_id, locale);
        const details: string[] = [`cmd=${cmd.id}`];
        if (cmd.summon_id) {
          details.push(`summon=${cmd.summon_id}`);
        }
        if (cmd.action_id === 'move') {
          details.push(
            cmd.purpose === 'cancel'
              ? translate(locale, 'logExport.timeline.movePurposeCancel')
              : translate(locale, 'logExport.timeline.movePurposeReposition')
          );
        }
        if (cmd.target_unit) {
          details.push(
            `target=${resolveEntityName(sim, summonLabelById, cmd.target_unit, locale)}(${cmd.target_unit})`
          );
        }
        if (cmd.target_pos) {
          details.push(`pos=(${cmd.target_pos.x},${cmd.target_pos.y})`);
        }
        if (cmd.potestas_spend_eg !== undefined) {
          details.push(`spendEG=${cmd.potestas_spend_eg}`);
        }
        if (cmd.memo) {
          details.push(`memo="${resolveLocalizedText(cmd.memo, locale)}"`);
        }
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [CMD] ${actorName} | ${actionLabel} (${cmd.action_id}) | ${details.join(', ')}`
        );
        break;
      }

      case 'unit_move': {
        const actorName = formatCommandActorLabel(sim.dataset, ev.actor, ev.summonId, locale);
        const purposeLabel =
          ev.purpose === 'cancel'
            ? translate(locale, 'logExport.timeline.movePurposeCancel')
            : translate(locale, 'logExport.timeline.movePurposeReposition');
        const summonMeta = ev.summonId ? `, summon=${ev.summonId}` : '';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [MOVE] ${actorName} | ${purposeLabel} | (${ev.fromPos.x},${ev.fromPos.y})->(${ev.toPos.x},${ev.toPos.y}) (cmd=${ev.commandId}${summonMeta})`
        );
        break;
      }

      case 'effect_hit': {
        const actorName = resolveActorName(sim.dataset, ev.actor, locale);
        const actionLabel = resolveActionLabel(sim.dataset, ev.actor, ev.actionId, locale);
        const eff = ev.effect;

        if (eff.type === 'dmg') {
          const matchedHits = hitsByEventId.get(ev.id) ?? [];
          const dotPrefix = ev.isPeriodicDot
            ? `[${translate(locale, 'logExport.timeline.periodicDot')}${ev.dotTickIndex ? `#${ev.dotTickIndex}` : ''}] `
            : ev.isAutoAttack
              ? `[${translate(locale, 'logExport.timeline.aaPrefix')}:${ev.autoAttackMotionId ?? `m${(ev.autoAttackMotionIndex ?? 0) + 1}`}] `
              : '';

          if (matchedHits.length === 0) {
            lines.push(
              `${ts(ev.abs_f, ev.sub_f)} [DMG] ${actorName} | ${dotPrefix}${actionLabel} [seq${ev.seq}] | ${translate(
                locale,
                'logExport.timeline.missNoTarget'
              )}`
            );
          } else if (matchedHits.length === 1) {
            const hit = matchedHits[0]!;
            const targetDetail = formatDamageHitTargetDetail(
              sim,
              summonLabelById,
              remainingHpByEnemyId,
              hit,
              locale
            );
            lines.push(
              `${ts(ev.abs_f, ev.sub_f)} [DMG] ${actorName} | ${dotPrefix}${actionLabel} [seq${ev.seq}] | ${targetDetail}`
            );
          } else {
            const sumMult = matchedHits.reduce((acc, h) => acc + h.effectiveMultiplier, 0);
            lines.push(
              `${ts(ev.abs_f, ev.sub_f)} [DMG] ${actorName} | ${dotPrefix}${actionLabel} [seq${ev.seq}] | ${matchedHits.length} targets, sum=${formatMult(sumMult)}`
            );
            for (const hit of matchedHits) {
              const targetDetail = formatDamageHitTargetDetail(
                sim,
                summonLabelById,
                remainingHpByEnemyId,
                hit,
                locale
              );
              lines.push(`  -> ${targetDetail}`);
            }
          }
          break;
        }

        if (eff.type === 'core') {
          const targets = formatTargetIdList(sim, summonLabelById, ev.targetEnemyIds, locale);
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [CORE] ${actorName} | ${actionLabel} (${translate(
              locale,
              'logExport.timeline.coreDamage'
            )} -${eff.value}) | -> ${targets}`
          );
          break;
        }

        if (eff.type === 'mark') {
          const targets = formatTargetIdList(sim, summonLabelById, ev.targetEnemyIds, locale);
          const markStr = resolveMarkDisplay(sim, eff.tag, locale);
          const durStr = eff.duration_f >= PERMANENT_DURATION_F ? 'perm' : `${eff.duration_f}F`;
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [MARK] ${actorName} | ${actionLabel} (${translate(
              locale,
              'logExport.timeline.markApply'
            )}: ${markStr}) | -> ${targets} (max=${eff.max_stacks}, dur=${durStr})`
          );
          break;
        }

        if (eff.type === 'mark_consume') {
          const targets = formatTargetIdList(sim, summonLabelById, ev.targetEnemyIds, locale);
          const markStr = resolveMarkDisplay(sim, eff.tag, locale);
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [MARK] ${actorName} | ${actionLabel} (${translate(
              locale,
              'logExport.timeline.markConsume'
            )}: ${markStr} -${eff.stacks}) | -> ${targets}`
          );
          break;
        }

        if (eff.type === 'buff') {
          const modLabel = resolveLocalizedText(eff.modifier.label, locale, undefined, eff.modifier.id);
          const resolvedTargets =
            ev.resolvedBuffTargetIds ??
            (() => {
              const scope = eff.modifier.scope;
              if (scope === 'self') return [ev.actor];
              if (scope === 'team') return sim.roster.entries.map((r) => r.convict_id);
              if (scope === 'other_allies') {
                return sim.roster.entries
                  .filter((r) => r.convict_id !== ev.actor)
                  .map((r) => r.convict_id);
              }
              if (scope === 'ally') {
                if (ev.lockedPos) return ev.resolvedAllyId ? [ev.resolvedAllyId] : [];
                return ev.targetUnit ? [ev.targetUnit] : [ev.actor];
              }
              return ev.targetEnemyIds;
            })();
          const targetDesc =
            resolvedTargets.length > 0
              ? formatTargetIdList(sim, summonLabelById, resolvedTargets, locale)
              : eff.modifier.scope;
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [BUFF] ${actorName} | ${actionLabel}: ${modLabel} (${eff.modifier.bucket}=${formatModifierValue(eff.modifier)}) | -> ${targetDesc}`
          );
          break;
        }

        if (eff.type === 'field') {
          const fieldLabel = resolveLocalizedText(eff.label, locale, undefined, eff.field_id);
          const durStr = eff.duration_f >= PERMANENT_DURATION_F ? 'perm' : `${eff.duration_f}F`;
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [FIELD] ${actorName} | ${actionLabel} (${translate(
              locale,
              'logExport.timeline.fieldDeploy'
            )}: ${fieldLabel}) | area=${formatAreaSpecLabel(eff.area)}, dur=${durStr}, tiles=${ev.affectedTiles.length}`
          );
          break;
        }

        if (eff.type === 'summon') {
          const summonLabel = resolveLocalizedText(eff.label, locale, undefined, eff.summon_id);
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [SUMMON] ${actorName} | ${actionLabel}: ${summonLabel} (${eff.summon_id}) | faction=${eff.faction}, pos=(${ev.targetPos.x},${ev.targetPos.y})`
          );
          break;
        }

        if (eff.type === 'energy') {
          let detail = `+${formatNumCompact(eff.amount, 1)}`;
          if (ev.potestasOutcome === 'missed') {
            detail = `${translate(locale, 'logExport.timeline.missNoTarget')} (missed)`;
          } else if (ev.potestasOutcome === 'retargeted') {
            const actual = ev.resolvedAllyId
              ? resolveActorName(sim.dataset, ev.resolvedAllyId, locale)
              : '?';
            const intended = ev.intendedTargetUnit
              ? resolveActorName(sim.dataset, ev.intendedTargetUnit, locale)
              : '?';
            detail = `retargeted -> ${actual} (intended=${intended}, +${formatNumCompact(eff.amount, 1)})`;
          } else if (ev.resolvedAllyId) {
            detail = `-> ${resolveActorName(sim.dataset, ev.resolvedAllyId, locale)} (+${formatNumCompact(eff.amount, 1)})`;
          } else if (ev.targetUnit) {
            detail = `-> ${resolveActorName(sim.dataset, ev.targetUnit, locale)} (+${formatNumCompact(eff.amount, 1)})`;
          } else {
            detail = `-> ${eff.target} (+${formatNumCompact(eff.amount, 1)})`;
          }
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [EG] ${actorName} | ${actionLabel} | ${detail}`
          );
          break;
        }

        if (eff.type === 'time_stop') {
          lines.push(
            `${ts(ev.abs_f, ev.sub_f)} [TIME] ${actorName} | ${actionLabel} (${translate(
              locale,
              'logExport.timeline.timeStop'
            )}) | scale=${eff.scale}`
          );
          break;
        }
        break;
      }

      case 'buff_apply': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const modLabel = resolveLocalizedText(ev.modifier.label, locale, undefined, ev.modifier.id);
        const targets =
          ev.targetUnitIds.length > 0
            ? ev.targetUnitIds
                .map((id) => `${resolveEntityName(sim, summonLabelById, id, locale)}(${id})`)
                .join(', ')
            : ev.targetScope;
        const durStr = formatDurationLabel(ev.modifier.duration_f, ev.expiresAtF);
        const cbPart = ev.crimebrandId
          ? ` cb=${resolveCrimebrandLabel(sim.dataset, ev.crimebrandId, locale)}`
          : '';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [BUFF] ${srcName} | ${translate(
            locale,
            'logExport.timeline.buffApply'
          )}: ${modLabel} (${ev.modifier.bucket}=${formatModifierValue(ev.modifier)}, ${durStr}${cbPart}) | -> ${targets}`
        );
        break;
      }

      case 'buff_expire': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const tgtName = resolveEntityName(sim, summonLabelById, ev.targetUnitId, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [BUFF] ${srcName} | ${translate(
            locale,
            'logExport.timeline.buffExpire'
          )}: ${ev.modifierId} | -> ${tgtName}(${ev.targetUnitId})`
        );
        break;
      }

      case 'buff_stack_consume': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const tgtName = resolveEntityName(sim, summonLabelById, ev.targetUnitId, locale);
        const triggerPart = ev.triggerMarkTag
          ? `, mark=${resolveMarkDisplay(sim, ev.triggerMarkTag, locale)}`
          : '';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [BUFF] ${srcName} | ${translate(
            locale,
            'logExport.timeline.buffStackConsume'
          )}: ${ev.modifierId} (-${ev.amount}, rem=${ev.remainingStacks}${triggerPart}) | -> ${tgtName}(${ev.targetUnitId})`
        );
        break;
      }

      case 'energy_gain': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const label = ev.label
          ? resolveLocalizedText(ev.label, locale)
          : ev.crimebrandId
            ? resolveCrimebrandLabel(sim.dataset, ev.crimebrandId, locale)
            : translate(locale, 'logExport.timeline.egGain');
        const targets =
          ev.targetUnitIds.length > 0
            ? ev.targetUnitIds
                .map((id) => resolveActorName(sim.dataset, id, locale))
                .join(', ')
            : srcName;
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [EG] ${srcName} | ${label} | -> ${targets} (+${formatNumCompact(ev.amount, 1)})`
        );
        break;
      }

      case 'move_count_gain': {
        const srcName = ev.sourceUnitId
          ? resolveActorName(sim.dataset, ev.sourceUnitId, locale)
          : resolveLocalizedText(sim.stage.name, locale, undefined, sim.stage.id);
        const label = ev.label
          ? resolveLocalizedText(ev.label, locale)
          : ev.crimebrandId
            ? resolveCrimebrandLabel(sim.dataset, ev.crimebrandId, locale)
            : translate(locale, 'logExport.timeline.moveCountGain');
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [MOVE] ${srcName} | ${label} | +${ev.amount}${
            ev.allowOverflow ? ' (overflow)' : ''
          }`
        );
        break;
      }

      case 'mark_consume': {
        const consumerName = resolveActorName(sim.dataset, ev.consumerUnitId, locale);
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        const markStr = resolveMarkDisplay(sim, ev.tag, locale);
        const sourceDisplay = formatMarkConsumeSourceLabel(sim.dataset, ev, locale);
        const triggerDetail = sourceDisplay
          ? `${ev.triggerKind} / ${sourceDisplay}`
          : ev.triggerKind;
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [MARK] ${consumerName} | ${translate(
            locale,
            'logExport.timeline.markConsume'
          )}: ${markStr} (-${ev.stacksConsumed}, ${triggerDetail}) | -> ${enemyName}(${ev.enemyId})`
        );
        break;
      }

      case 'mark_expire': {
        const enemyName = resolveEntityName(sim, summonLabelById, ev.enemyId, locale);
        const markStr = resolveMarkDisplay(sim, ev.tag, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [MARK] ${enemyName} | ${translate(
            locale,
            'logExport.timeline.markExpire'
          )}: ${markStr} | ${enemyName}(${ev.enemyId})`
        );
        break;
      }

      case 'field_expire': {
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [FIELD] ${translate(locale, 'actor.stage')} | ${translate(
            locale,
            'logExport.timeline.fieldExpire'
          )}: ${ev.fieldId} | instance=${ev.fieldInstanceId}`
        );
        break;
      }

      case 'cast_cancelled': {
        const actorName = resolveActorName(sim.dataset, ev.actor, locale);
        const actionLabel = resolveActionLabel(sim.dataset, ev.actor, ev.actionId, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [CANCEL] ${actorName} | ${actionLabel} | ${translate(
            locale,
            'logExport.timeline.castCancelled'
          )} (cast=${ev.castAbsF}F, delay=${ev.castDelayFrames}F, moveCmd=${ev.moveCommandId})`
        );
        break;
      }

      case 'enemy_summon_spawn': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const summonName = resolveLocalizedText(ev.label, locale, undefined, ev.summonId);
        if (ev.inheritedStats?.hp != null) {
          remainingHpByEnemyId.set(ev.summonInstanceId, ev.inheritedStats.hp);
        }
        const routingFlag = formatDamageRoutingFlag(
          ev.damageRouting,
          ev.linkedEnemyId,
          locale
        );
        const durStr = ev.expiresAtF !== null ? `${ev.durationF}F->${ev.expiresAtF}F` : 'perm';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [SUMMON] ${srcName} | ${translate(
            locale,
            'logExport.timeline.summonSpawn'
          )}: ${summonName} (${ev.summonInstanceId}) | pos=(${ev.pos.x},${ev.pos.y}), dur=${durStr}, ${routingFlag}`
        );
        break;
      }

      case 'enemy_summon_despawn': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const summonName = resolveEntityName(sim, summonLabelById, ev.summonInstanceId, locale);
        const reasonStr = formatSummonDespawnReason(ev.reason, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [SUMMON] ${srcName} | ${translate(
            locale,
            'logExport.timeline.summonDespawn'
          )}: ${summonName} (${ev.summonInstanceId}) | reason=${reasonStr}, pos=(${ev.pos.x},${ev.pos.y})`
        );
        break;
      }

      case 'ally_summon_spawn': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const summonName = resolveLocalizedText(ev.label, locale, undefined, ev.summonId);
        const durStr = ev.expiresAtF !== null ? `${ev.durationF}F->${ev.expiresAtF}F` : 'perm';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [SUMMON] ${srcName} | ${translate(
            locale,
            'logExport.timeline.summonSpawn'
          )}: ${summonName} (${ev.summonInstanceId}) | pos=(${ev.pos.x},${ev.pos.y}), dur=${durStr}`
        );
        break;
      }

      case 'ally_summon_despawn': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const reasonStr = formatSummonDespawnReason(ev.reason, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [SUMMON] ${srcName} | ${translate(
            locale,
            'logExport.timeline.summonDespawn'
          )}: ${ev.summonId} (${ev.summonInstanceId}) | reason=${reasonStr}, pos=(${ev.pos.x},${ev.pos.y})`
        );
        break;
      }

      case 'ground_drop_spawn': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        const dropName = resolveLocalizedText(ev.label, locale, undefined, ev.dropId);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [DROP] ${srcName} | ${translate(
            locale,
            'logExport.timeline.dropSpawn'
          )}: ${dropName} (${ev.dropInstanceId}) | pos=(${ev.pos.x},${ev.pos.y})`
        );
        break;
      }

      case 'ground_drop_collect': {
        const collectorName = resolveActorName(sim.dataset, ev.collectorUnitId, locale);
        const dropName = resolveLocalizedText(ev.label, locale, undefined, ev.dropId);
        const corePart =
          ev.coreTargetEnemyId && ev.coreDamageDealt > 0
            ? `, coreDMG -${ev.coreDamageDealt} -> ${resolveEntityName(
                sim,
                summonLabelById,
                ev.coreTargetEnemyId,
                locale
              )}(${ev.coreTargetEnemyId})`
            : '';
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [DROP] ${collectorName} | ${translate(
            locale,
            'logExport.timeline.dropCollect'
          )}: ${dropName} (${ev.dropInstanceId}) | pos=(${ev.pos.x},${ev.pos.y})${corePart}`
        );
        break;
      }

      case 'ground_drop_despawn': {
        const srcName = resolveActorName(sim.dataset, ev.sourceUnitId, locale);
        lines.push(
          `${ts(ev.abs_f, ev.sub_f)} [DROP] ${srcName} | ${translate(
            locale,
            'logExport.timeline.dropDespawn'
          )}: ${ev.dropInstanceId} | reason=${ev.reason}, pos=(${ev.pos.x},${ev.pos.y})`
        );
        break;
      }
    }
  }

  return lines.join('\n');
}

function formatTargetIdList(
  sim: SimulationTimeline,
  summonLabelById: ReadonlyMap<string, LocalizedText>,
  targetIds: readonly string[],
  locale: Locale
): string {
  if (targetIds.length === 0) {
    return translate(locale, 'logExport.timeline.missNoTarget');
  }
  return targetIds
    .map((id) => `${resolveEntityName(sim, summonLabelById, id, locale)}(${id})`)
    .join(', ');
}

function formatDamageHitTargetDetail(
  sim: SimulationTimeline,
  summonLabelById: ReadonlyMap<string, LocalizedText>,
  remainingHpByEnemyId: Map<string, number>,
  hit: DamageHitRecord,
  locale: Locale
): string {
  const targetName = resolveEntityName(sim, summonLabelById, hit.targetEnemyId, locale);
  const parts: string[] = [
    `${targetName}(${hit.targetEnemyId}): ${formatMult(hit.effectiveMultiplier)}`,
  ];

  if (hit.estimatedDamage !== null) {
    parts.push(`est=${formatEstimatedDamage(hit.estimatedDamage)}`);
    const curHp = remainingHpByEnemyId.get(hit.targetEnemyId);
    if (curHp !== undefined) {
      const nextHp = Math.max(0, Math.round(curHp - hit.estimatedDamage));
      parts.push(`HP ${Math.round(curHp)}->${nextHp}`);
      remainingHpByEnemyId.set(hit.targetEnemyId, nextHp);
    }
  }

  if (hit.isCoreBrokenAtHit) {
    parts.push('coreBroken');
  }

  const crit = hit.breakdown.critContext;
  if (crit && crit.canCrit) {
    const ratePct = Math.round(crit.effectiveCritRate * 100);
    parts.push(`crit=${ratePct}%/×${roundTo(crit.appliedCritMultiplier, 2).toFixed(2)}`);
  }

  if (hit.excludedFromScore) {
    parts.push('excluded(ignore_in_score)');
  } else if (hit.routedTargetEnemyId && hit.routedTargetEnemyId !== hit.targetEnemyId) {
    parts.push(`transfer->${hit.routedTargetEnemyId}`);
  }

  return parts.join(', ');
}
