// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// 全ダメージ着弾イベントの事前集計エンジン（DamageLedger）および任意時点累積集計 API。
// React・DOM に一切依存せず、タイムラインの (abs_f, sub_f, priority, seqOrder) 順に着弾時点 (pri<=20) の
// DamageBreakdown を決定論的に評価・台帳化する。

import { DEFAULT_LOCALE, type Locale } from '../i18n/index.ts';
import type {
  CritEvalMode,
  DamageBreakdown,
  DamageCritContext,
  DamageRouting,
  DamageVerificationSummary,
  GameDataset,
  PeriodicDotEvaluationMode,
  RulesFile,
} from '../schema/index.ts';
import {
  DEFAULT_CRIT_EVAL_MODE,
  evaluateDamageBreakdown,
  type DamageEvalOptions,
  type PeriodicDotEvalContext,
} from './breakdown.ts';
import { simulateBattleHpAndOverflow, type HpSimulationResult } from './hp_tracker.ts';
import { getStateAt, type BattleSnapshot } from './state.ts';
import { compareEventOrder, compareTimePoint, roundTo, type TimePoint } from './time.ts';
import { expandDamageTags, type SimulationTimeline } from './timeline.ts';

export interface DamageHitRecord {
  hitId: string;
  eventId: string;
  absF: number;
  subF: number;
  priority: number;
  seqOrder: number;
  commandId: string;
  casterId: string;
  actionId: string;
  seq: number;
  targetEnemyId: string;
  effectiveMultiplier: number;
  mode: DamageBreakdown['mode'];
  estimatedDamage: number | null;
  isCoreBrokenAtHit: boolean;
  damageTags: string[];
  breakdown: DamageBreakdown;
  /** 周期 DoT ティック由来ヒットか */
  isPeriodicDot?: boolean;
  /** 周期 DoT 定義 ID */
  dotId?: string;
  /** 周期 DoT の発生源マークタグ */
  dotSourceMark?: string;
  /** 当該マーク付与セッション内の 1 始まりティック番号 */
  dotTickIndex?: number;
  /** 周期 DoT のステータス評価方式 */
  dotEvaluationMode?: PeriodicDotEvaluationMode;
  /** このヒットに直接影響した仮置き・推定項目のサマリ（breakdown.verification のミラー） */
  verification?: DamageVerificationSummary;
  /** 敵扱い召喚物向けダメージルーティング区分 */
  damageRouting?: DamageRouting;
  /** true の場合は台帳合計・最適刻印スコアから除外（ヒット内訳のみ透明確認用） */
  excludedFromScore?: boolean;
  /** transfer_to_linked_enemy 時の実効ダメージ計上先敵 ID */
  routedTargetEnemyId?: string;
}

export type DamageLedgerEntry = DamageHitRecord;

export interface MinCritRateHitInfo {
  hitId?: string;
  absF: number;
  subF: number;
  casterId: string;
  actionId: string;
  targetEnemyId: string;
  /** 当該ヒットのクリティカル発生率（確定クリは 1.0、非確定は effectiveCritRate） */
  effectiveCritRate: number;
  rawCritRate: number;
  guaranteedCrit: boolean;
}

export interface CritProbabilitySummary {
  critMode: CritEvalMode;
  totalHitCount: number;
  /** クリティカル可能ヒット総数（canCrit === true） */
  critCapableHitCount: number;
  /** 全クリ対象ヒット数（canCrit && (guaranteedCrit || effectiveCritRate > 0)） */
  critEligibleHitCount: number;
  /** 確定クリまたはクリ率 100% 以上ヒット数 */
  guaranteedOrFullCritHitCount: number;
  /** 非確定クリ可能ヒット数（canCrit && !guaranteedCrit && 0 < effectiveCritRate < 1） */
  uncertainCritHitCount: number;
  /** クリ可能だがクリ率 0% かつ非確定のヒット数 */
  zeroRateCritCapableHitCount: number;
  /** 全クリ達成確率（全クリ対象ヒットの積 Π p_i、対象 0 件なら 1.0） */
  allCritProbability: number;
  /** 全クリ目安試行回数（allCritProbability > 0 ? 1 / allCritProbability : null） */
  expectedAllCritAttempts: number | null;
  /** 非確定ヒット全外れ確率（Π_{0 < p_i < 1} (1 - p_i)、非確定ヒット 0 件なら 1.0） */
  allMissProbability: number;
  /** クリ可能ヒット中の最小 effectiveCritRate ヒット（クリ可能ヒット 0 件なら null） */
  minCritRateHit: MinCritRateHitInfo | null;
}

export interface CritProbabilityHitInput {
  hitId?: string;
  absF: number;
  subF: number;
  casterId: string;
  actionId: string;
  targetEnemyId: string;
  critContext?: DamageCritContext | null;
  /** 同一状態の集約ヒット件数（既定 1。ファインダー高速経路での repeatCount 厳密冪乗対応） */
  repeatCount?: number;
}

/**
 * ヒット列の動的クリティカル情報から、全クリ達成確率・目安試行回数・非確定全外れ確率・最低クリ率ヒットを厳密算出する純粋関数。
 * repeatCount > 1 の集約ヒットに対しても Math.pow(p, repeatCount) で 100% 同一の厳密値を返す。
 */
export function summarizeCritProbabilities(
  hits: readonly CritProbabilityHitInput[],
  critMode: CritEvalMode = DEFAULT_CRIT_EVAL_MODE
): CritProbabilitySummary {
  let totalHitCount = 0;
  let critCapableHitCount = 0;
  let critEligibleHitCount = 0;
  let guaranteedOrFullCritHitCount = 0;
  let uncertainCritHitCount = 0;
  let zeroRateCritCapableHitCount = 0;
  let allCritProb = 1.0;
  let allMissProb = 1.0;
  let minCritRateHit: MinCritRateHitInfo | null = null;

  for (const h of hits) {
    const count = Math.max(1, h.repeatCount ?? 1);
    totalHitCount += count;
    const cc = h.critContext;
    if (!cc || !cc.canCrit) {
      continue;
    }
    critCapableHitCount += count;

    const hitProb = cc.hitCritProbability;
    if (
      minCritRateHit === null ||
      hitProb < minCritRateHit.effectiveCritRate - 1e-9 ||
      (Math.abs(hitProb - minCritRateHit.effectiveCritRate) <= 1e-9 &&
        (h.absF < minCritRateHit.absF ||
          (h.absF === minCritRateHit.absF && h.subF < minCritRateHit.subF)))
    ) {
      minCritRateHit = {
        ...(h.hitId !== undefined ? { hitId: h.hitId } : {}),
        absF: h.absF,
        subF: h.subF,
        casterId: h.casterId,
        actionId: h.actionId,
        targetEnemyId: h.targetEnemyId,
        effectiveCritRate: hitProb,
        rawCritRate: cc.rawCritRate,
        guaranteedCrit: cc.guaranteedCrit,
      };
    }

    if (cc.isGuaranteedOrFullCritHit) {
      critEligibleHitCount += count;
      guaranteedOrFullCritHitCount += count;
      // 確定/100% ヒットは全クリ積 × 1.0、非確定全外れ積へは含めない
    } else if (cc.isUncertainCritHit) {
      critEligibleHitCount += count;
      uncertainCritHitCount += count;
      allCritProb *= count === 1 ? hitProb : Math.pow(hitProb, count);
      allMissProb *= count === 1 ? 1 - hitProb : Math.pow(1 - hitProb, count);
    } else {
      zeroRateCritCapableHitCount += count;
    }
  }

  const clampedAllCrit = Math.max(0, Math.min(1, allCritProb));
  const clampedAllMiss = Math.max(0, Math.min(1, allMissProb));
  const expectedAllCritAttempts =
    clampedAllCrit > 0 ? roundTo(1 / clampedAllCrit, 2) : null;

  return {
    critMode,
    totalHitCount,
    critCapableHitCount,
    critEligibleHitCount,
    guaranteedOrFullCritHitCount,
    uncertainCritHitCount,
    zeroRateCritCapableHitCount,
    allCritProbability: clampedAllCrit,
    expectedAllCritAttempts,
    allMissProbability: clampedAllMiss,
    minCritRateHit,
  };
}

export interface DamageLedger {
  chartId: string;
  stageId: string;
  fps: number;
  timeLimitF: number;
  critMode: CritEvalMode;
  hits: DamageHitRecord[];
  damageFrames: TimePoint[];
  enemyIds: string[];
  /** チャート全ヒットに対する厳密クリティカル確率サマリ */
  critSummary: CritProbabilitySummary;
  /** HP 自傷・吸血・溢れ回復シミュレーション結果（評価オプション連動・非対象編成は undefined） */
  hpSimulation?: HpSimulationResult;
}

export interface CasterDamageContribution {
  casterId: string;
  totalEffectiveMultiplier: number;
  estimatedDamage: number | null;
  hitCount: number;
  sharePct: number;
  estimatedDamageSharePct?: number;
}

export interface EnemyDamageSummary {
  enemyId: string;
  totalEffectiveMultiplier: number;
  estimatedDamage: number | null;
  hitCount: number;
  byCaster: CasterDamageContribution[];
  hitsAtCurrentFrame: DamageHitRecord[];
  recentHits: DamageHitRecord[];
  allHits: DamageHitRecord[];
  /** この敵に対するチャート全ヒットのクリティカル確率サマリ */
  critSummary: CritProbabilitySummary;
  /** この敵に対する現在時点（<= absF）までのクリティカル確率サマリ */
  recentCritSummary: CritProbabilitySummary;
}

export interface DamageSummaryAtTime {
  absF: number;
  subF: number;
  critMode: CritEvalMode;
  byEnemy: Record<string, EnemyDamageSummary>;
  totalEffectiveMultiplier: number;
  totalEstimatedDamage: number | null;
  totalHitCount: number;
  hitsAtCurrentFrame: DamageHitRecord[];
  damageFrames: TimePoint[];
  /** 現在時点（<= absF）までの全敵合算クリティカル確率サマリ */
  critSummary: CritProbabilitySummary;
}

// タイムライン上の全 dmg 着弾イベントを時系列順に評価し、ヒット台帳（DamageLedger）を事前構築する
export function buildDamageLedger(
  sim: SimulationTimeline,
  rules: RulesFile = sim.dataset.rules,
  dataset: GameDataset = sim.dataset,
  locale: Locale = DEFAULT_LOCALE,
  evalOptions?: DamageEvalOptions
): DamageLedger {
  const sortedEvents = [...sim.events].sort(compareEventOrder);
  const snapshotCache = new Map<string, BattleSnapshot>();
  const applySnapshotCache = new Map<number, BattleSnapshot>();
  const hits: DamageHitRecord[] = [];
  const damageFrameMap = new Map<string, TimePoint>();
  const critMode: CritEvalMode = evalOptions?.critMode ?? DEFAULT_CRIT_EVAL_MODE;

  // HP トラッカー稼働編成では、現在評価オプション（critMode / 仮想DEF・MDF / 部位ステ）に同期した逐次溢れ回復 ATK を取得
  let activeHpSim: HpSimulationResult | undefined = sim.hpSimulation;
  if (
    sim.hpSimulation &&
    evalOptions &&
    (critMode !== DEFAULT_CRIT_EVAL_MODE ||
      evalOptions.enemyDefOverride !== undefined ||
      evalOptions.enemyMdfOverride !== undefined ||
      evalOptions.includeCrimebrandSlotStats === true)
  ) {
    activeHpSim = simulateBattleHpAndOverflow(sim, {
      ...evalOptions,
      locale,
      skipGeneratedEvents: true,
    });
  }

  for (const ev of sortedEvents) {
    if (ev.kind !== 'effect_hit' || ev.effect.type !== 'dmg') {
      continue;
    }

    const evalPriority = ev.priority;
    const timeKey = `${ev.abs_f}:${ev.sub_f}`;
    const snapCacheKey = `${timeKey}:${evalPriority}`;
    let hitSnapshot = snapshotCache.get(snapCacheKey);
    if (!hitSnapshot) {
      // pri<=evalPriority（既定 20）で着弾瞬間の状態を厳密復元する
      hitSnapshot = getStateAt(sim, ev.abs_f, ev.sub_f, {
        maxPriority: evalPriority,
        locale,
        ...(activeHpSim ? { hpSnapshotsOverride: activeHpSim.frameSnapshots.get(ev.abs_f) } : {}),
      });
      snapshotCache.set(snapCacheKey, hitSnapshot);
    }

    let periodicDotCtx: PeriodicDotEvalContext | undefined;
    if (ev.isPeriodicDot && ev.dotId && ev.dotSourceMark) {
      let applySnapshot: BattleSnapshot | undefined;
      if (ev.dotEvaluationMode === 'snapshot_on_apply' && ev.dotAppliedAtF !== undefined) {
        applySnapshot = applySnapshotCache.get(ev.dotAppliedAtF);
        if (!applySnapshot) {
          applySnapshot = getStateAt(sim, ev.dotAppliedAtF, 0, { locale });
          applySnapshotCache.set(ev.dotAppliedAtF, applySnapshot);
        }
      }
      periodicDotCtx = {
        dotId: ev.dotId,
        sourceMark: ev.dotSourceMark,
        tickIndex: ev.dotTickIndex ?? ev.seq,
        stacksAtTick: ev.dotStacksAtTick ?? 1,
        appliedAtF: ev.dotAppliedAtF ?? ev.castAbsF,
        evaluationMode: ev.dotEvaluationMode ?? 'dynamic',
        multFormula: ev.dotMultFormula,
        verificationIds: ev.dotVerificationIds,
        applySnapshot,
      };
    }

    const { tags: expandedTags } = expandDamageTags(
      ev.effect.damage_tags,
      rules,
      ev.effect.defense_kind
    );

    for (const targetEnemyId of ev.targetEnemyIds) {
      const enemySnap = hitSnapshot.enemies[targetEnemyId];
      // 未出現・索敵解禁前・撃破退場済みの敵には実ダメージが着弾しないため除外する
      if (!enemySnap || !enemySnap.appeared || !enemySnap.targetable || enemySnap.defeated) {
        continue;
      }

      const damageRouting = enemySnap.isSummon ? enemySnap.damageRouting : undefined;
      const excludedFromScore = damageRouting === 'ignore_in_score';
      let routedTargetEnemyId: string | undefined;
      if (damageRouting === 'transfer_to_linked_enemy' && enemySnap.linkedEnemyId) {
        const linkedSnap = hitSnapshot.enemies[enemySnap.linkedEnemyId];
        if (!linkedSnap || !linkedSnap.appeared || linkedSnap.defeated) {
          continue;
        }
        routedTargetEnemyId = enemySnap.linkedEnemyId;
      }

      const hitKey = `${ev.id}::${targetEnemyId}`;
      const preHitOverflowAtk = activeHpSim?.preHitOverflowAtkByHitKey.get(hitKey);
      const breakdown = evaluateDamageBreakdown(
        hitSnapshot,
        rules,
        dataset,
        ev.actor,
        ev.actionId,
        targetEnemyId,
        {
          seq: ev.seq,
          damageTagsOverride: ev.effect.damage_tags,
          defenseKindOverride: ev.effect.defense_kind,
          baseMultiplierOverride: ev.effect.mult,
          locale,
          enemyDefOverride: evalOptions?.enemyDefOverride,
          enemyMdfOverride: evalOptions?.enemyMdfOverride,
          includeCrimebrandSlotStats: evalOptions?.includeCrimebrandSlotStats,
          critMode,
          ...(ev.effect.can_crit !== undefined ? { canCritOverride: ev.effect.can_crit } : {}),
          ...(ev.effect.guaranteed_crit !== undefined
            ? { guaranteedCritOverride: ev.effect.guaranteed_crit }
            : {}),
          critModeSpecOverride: ev.effect.crit_mode,
          ...(periodicDotCtx ? { periodicDot: periodicDotCtx } : {}),
          ...(preHitOverflowAtk ? { overflowHealAtkOverrides: preHitOverflowAtk } : {}),
        }
      );

      hits.push({
        hitId: `${ev.id}::${targetEnemyId}`,
        eventId: ev.id,
        absF: ev.abs_f,
        subF: ev.sub_f,
        priority: ev.priority,
        seqOrder: ev.seqOrder,
        commandId: ev.commandId,
        casterId: ev.actor,
        actionId: ev.actionId,
        seq: ev.seq,
        targetEnemyId,
        effectiveMultiplier: breakdown.totalEffectiveMultiplier,
        mode: breakdown.mode,
        estimatedDamage: breakdown.estimatedDamage ?? null,
        isCoreBrokenAtHit: enemySnap.coreState === 'broken',
        damageTags: [...expandedTags],
        breakdown,
        ...(periodicDotCtx
          ? {
              isPeriodicDot: true,
              dotId: periodicDotCtx.dotId,
              dotSourceMark: periodicDotCtx.sourceMark,
              dotTickIndex: periodicDotCtx.tickIndex,
              dotEvaluationMode: periodicDotCtx.evaluationMode,
            }
          : {}),
        ...(breakdown.verification !== undefined ? { verification: breakdown.verification } : {}),
        ...(damageRouting !== undefined ? { damageRouting } : {}),
        ...(excludedFromScore ? { excludedFromScore: true } : {}),
        ...(routedTargetEnemyId !== undefined ? { routedTargetEnemyId } : {}),
      });

      if (!damageFrameMap.has(timeKey)) {
        damageFrameMap.set(timeKey, { abs_f: ev.abs_f, sub_f: ev.sub_f });
      }
    }
  }

  const damageFrames = Array.from(damageFrameMap.values()).sort(compareTimePoint);
  const enemyIds = sim.stage.enemies.map((e) => e.instance_id);
  const scoredHits = hits.filter((h) => !h.excludedFromScore);
  const critSummary = summarizeCritProbabilities(
    scoredHits.map((h) => ({
      hitId: h.hitId,
      absF: h.absF,
      subF: h.subF,
      casterId: h.casterId,
      actionId: h.actionId,
      targetEnemyId: h.routedTargetEnemyId ?? h.targetEnemyId,
      critContext: h.breakdown.critContext,
    })),
    critMode
  );

  return {
    chartId: sim.chartId,
    stageId: sim.stageId,
    fps: sim.fps,
    timeLimitF: sim.timeLimitF,
    critMode,
    hits,
    damageFrames,
    enemyIds,
    critSummary,
    ...(activeHpSim ? { hpSimulation: activeHpSim } : {}),
  };
}

// 指定時点 (absF, subF) 以前（<=）に発生した全ヒットから、敵ごとの累積値・味方別寄与・当Fヒット一覧を集計する
export function summarizeEnemyDamageAt(
  ledger: DamageLedger,
  absF: number,
  subF = 0
): DamageSummaryAtTime {
  const targetPoint: TimePoint = { abs_f: absF, sub_f: subF };

  interface EnemyAccumulator {
    totalMultiplier: number;
    estimatedDamageSum: number;
    hasEstimatedDamage: boolean;
    hitCount: number;
    casters: Map<
      string,
      {
        totalMultiplier: number;
        estimatedDamageSum: number;
        hasEstimatedDamage: boolean;
        hitCount: number;
      }
    >;
    hitsAtCurrentFrame: DamageHitRecord[];
    recentHits: DamageHitRecord[];
    allHits: DamageHitRecord[];
  }

  const accumulators = new Map<string, EnemyAccumulator>();
  const ensureEnemy = (enemyId: string): EnemyAccumulator => {
    let acc = accumulators.get(enemyId);
    if (!acc) {
      acc = {
        totalMultiplier: 0,
        estimatedDamageSum: 0,
        hasEstimatedDamage: false,
        hitCount: 0,
        casters: new Map(),
        hitsAtCurrentFrame: [],
        recentHits: [],
        allHits: [],
      };
      accumulators.set(enemyId, acc);
    }
    return acc;
  };

  for (const enemyId of ledger.enemyIds) {
    ensureEnemy(enemyId);
  }

  let totalEffectiveMultiplier = 0;
  let totalEstimatedDamageSum = 0;
  let hasAnyEstimatedDamage = false;
  let totalHitCount = 0;
  const globalHitsAtCurrentFrame: DamageHitRecord[] = [];
  const globalRecentHits: DamageHitRecord[] = [];

  for (const hit of ledger.hits) {
    const scoreEnemyId = hit.routedTargetEnemyId ?? hit.targetEnemyId;
    const enemyAcc = ensureEnemy(scoreEnemyId);
    enemyAcc.allHits.push(hit);

    const cmp = compareTimePoint({ abs_f: hit.absF, sub_f: hit.subF }, targetPoint);
    if (cmp > 0) {
      continue;
    }

    enemyAcc.recentHits.push(hit);
    if (cmp === 0) {
      enemyAcc.hitsAtCurrentFrame.push(hit);
      globalHitsAtCurrentFrame.push(hit);
    }

    // ignore_in_score（例: 【平和の彫像】）はヒット・内訳を透明保持しつつ実効ダメージ合計・クリ確率集計から除外
    if (hit.excludedFromScore) {
      continue;
    }

    globalRecentHits.push(hit);
    enemyAcc.totalMultiplier += hit.effectiveMultiplier;
    enemyAcc.hitCount += 1;
    if (hit.estimatedDamage !== null) {
      enemyAcc.estimatedDamageSum += hit.estimatedDamage;
      enemyAcc.hasEstimatedDamage = true;
    }

    let casterAcc = enemyAcc.casters.get(hit.casterId);
    if (!casterAcc) {
      casterAcc = {
        totalMultiplier: 0,
        estimatedDamageSum: 0,
        hasEstimatedDamage: false,
        hitCount: 0,
      };
      enemyAcc.casters.set(hit.casterId, casterAcc);
    }
    casterAcc.totalMultiplier += hit.effectiveMultiplier;
    casterAcc.hitCount += 1;
    if (hit.estimatedDamage !== null) {
      casterAcc.estimatedDamageSum += hit.estimatedDamage;
      casterAcc.hasEstimatedDamage = true;
    }

    totalEffectiveMultiplier += hit.effectiveMultiplier;
    totalHitCount += 1;
    if (hit.estimatedDamage !== null) {
      totalEstimatedDamageSum += hit.estimatedDamage;
      hasAnyEstimatedDamage = true;
    }
  }

  const byEnemy: Record<string, EnemyDamageSummary> = {};
  for (const [enemyId, acc] of accumulators.entries()) {
    const roundedEnemyTotal = roundTo(acc.totalMultiplier, 6);
    const roundedEnemyEstDmg = acc.hasEstimatedDamage ? roundTo(acc.estimatedDamageSum, 2) : null;
    const byCaster: CasterDamageContribution[] = Array.from(acc.casters.entries())
      .map(([casterId, cAcc]) => {
        const roundedCasterTotal = roundTo(cAcc.totalMultiplier, 6);
        const roundedCasterEstDmg = cAcc.hasEstimatedDamage
          ? roundTo(cAcc.estimatedDamageSum, 2)
          : null;
        const sharePct =
          roundedEnemyTotal > 0 ? roundTo((roundedCasterTotal / roundedEnemyTotal) * 100, 2) : 0;
        const estimatedDamageSharePct =
          roundedEnemyEstDmg !== null && roundedEnemyEstDmg > 0 && roundedCasterEstDmg !== null
            ? roundTo((roundedCasterEstDmg / roundedEnemyEstDmg) * 100, 2)
            : undefined;
        return {
          casterId,
          totalEffectiveMultiplier: roundedCasterTotal,
          estimatedDamage: roundedCasterEstDmg,
          hitCount: cAcc.hitCount,
          sharePct,
          ...(estimatedDamageSharePct !== undefined ? { estimatedDamageSharePct } : {}),
        };
      })
      .sort((a, b) => {
        if (b.totalEffectiveMultiplier !== a.totalEffectiveMultiplier) {
          return b.totalEffectiveMultiplier - a.totalEffectiveMultiplier;
        }
        return a.casterId.localeCompare(b.casterId);
      });

    const toCritInput = (h: DamageHitRecord): CritProbabilityHitInput => ({
      hitId: h.hitId,
      absF: h.absF,
      subF: h.subF,
      casterId: h.casterId,
      actionId: h.actionId,
      targetEnemyId: h.targetEnemyId,
      critContext: h.breakdown.critContext,
    });

    byEnemy[enemyId] = {
      enemyId,
      totalEffectiveMultiplier: roundedEnemyTotal,
      estimatedDamage: roundedEnemyEstDmg,
      hitCount: acc.hitCount,
      byCaster,
      hitsAtCurrentFrame: acc.hitsAtCurrentFrame,
      recentHits: acc.recentHits,
      allHits: acc.allHits,
      critSummary: summarizeCritProbabilities(
        acc.allHits.filter((h) => !h.excludedFromScore).map(toCritInput),
        ledger.critMode
      ),
      recentCritSummary: summarizeCritProbabilities(
        acc.recentHits.filter((h) => !h.excludedFromScore).map(toCritInput),
        ledger.critMode
      ),
    };
  }

  const critSummary = summarizeCritProbabilities(
    globalRecentHits.map((h) => ({
      hitId: h.hitId,
      absF: h.absF,
      subF: h.subF,
      casterId: h.casterId,
      actionId: h.actionId,
      targetEnemyId: h.targetEnemyId,
      critContext: h.breakdown.critContext,
    })),
    ledger.critMode
  );

  return {
    absF,
    subF,
    critMode: ledger.critMode,
    byEnemy,
    totalEffectiveMultiplier: roundTo(totalEffectiveMultiplier, 6),
    totalEstimatedDamage: hasAnyEstimatedDamage ? roundTo(totalEstimatedDamageSum, 2) : null,
    totalHitCount,
    hitsAtCurrentFrame: globalHitsAtCurrentFrame,
    damageFrames: ledger.damageFrames,
    critSummary,
  };
}
