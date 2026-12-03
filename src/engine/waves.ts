// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// 動的 Wave 進行・湧き早め／タイムアウト移行・理論最速ロス算出・敵の絶対フレーム解決を行う純粋計算モジュール。
// React / DOM に一切依存せず、Stage と Chart から決定論的に全 Wave・全敵の解決済みタイミングを算出する。

import {
  DEFAULT_LOCALE,
  resolveLocalizedText,
  translate,
  type Locale,
} from '../i18n/index.ts';
import type {
  ChartFile,
  EnemyExposeEvent,
  EnemyInstance,
  GridPos,
  LocalizedText,
  Stage,
} from '../schema/index.ts';

export type WaveAdvanceReason = 'cleared' | 'timeout' | 'final' | 'unreached';

export interface ResolvedWaveInfo {
  id: string;
  name?: LocalizedText;
  order: number;
  index: number;
  isImplicit: boolean;
  enemyIds: string[];
  initialDelayF: number;
  timeoutF: number | null;
  nextWaveDelayF: number;
  // 実開始フレーム（前 Wave 未到達により開始されない場合は null）
  startF: number | null;
  // 毎 Wave を理論最速（全敵出現即全滅）で突破し続けた場合の理想開始フレーム
  theoreticalStartF: number;
  // 当該 Wave 内で最も遅く出現する敵の相対出現フレーム（敵0体なら 0）
  lastSpawnOffsetF: number;
  // 理論最速全滅フレーム（startF + lastSpawnOffsetF、未到達なら null）
  theoreticalEarliestClearF: number | null;
  // チャート指定から得たクランプ前の生全滅フレーム（リント矛盾検出用）
  rawActualClearF: number | null;
  // 物理的下限（theoreticalEarliestClearF）へ安全クランプした全滅フレーム
  actualClearF: number | null;
  // タイマー満了フレーム（startF + timeout_f、無制限または未到達なら null）
  timeoutAtF: number | null;
  // 当該 Wave の実移行確定フレーム（最終 Wave は全滅していれば actualClearF、未全滅なら null）
  effectiveEndF: number | null;
  // 次 Wave の実開始フレーム（最終または未到達なら null）
  nextWaveStartF: number | null;
  advanceReason: WaveAdvanceReason;
  // 当該 Wave の単体ロス（effectiveEndF - theoreticalEarliestClearF）
  lossF: number | null;
  // 当該 Wave 開始時点での理論値に対する累積ロス（startF - theoreticalStartF）
  cumulativeLossF: number | null;
  // wave_clears 等が theoreticalEarliestClearF より前に設定されていた矛盾フラグ
  hasClearBeforeSpawnAnomaly: boolean;
}

export interface ResolvedEnemyExposeEvent {
  clock: EnemyExposeEvent['clock'];
  absF?: number;
  count: number;
  note?: LocalizedText;
}

export interface ResolvedEnemyTiming {
  enemy: EnemyInstance;
  instanceId: string;
  waveId?: string;
  waveStartF: number | null;
  reachable: boolean;
  appearF: number;
  targetableF: number;
  path: Array<{ f: number; pos: GridPos }>;
  exposeEvents: ResolvedEnemyExposeEvent[];
  rawDefeatedF: number | null;
  defeatedF: number | null;
  defeatSource: 'enemy_defeats' | 'wave_clears' | null;
  hasDefeatBeforeAppearAnomaly: boolean;
}

export interface StageWaveResolution {
  hasExplicitWaves: boolean;
  waves: ResolvedWaveInfo[];
  waveById: Record<string, ResolvedWaveInfo>;
  enemies: ResolvedEnemyTiming[];
  enemyById: Record<string, ResolvedEnemyTiming>;
  totalLossF: number;
}

// Wave の表示名を多言語解決する（name 未指定時は "Wave {order}" へフォールバック）
export function resolveWaveDisplayName(
  wave: Pick<ResolvedWaveInfo, 'order' | 'name'>,
  locale: Locale = DEFAULT_LOCALE
): string {
  const fallback = translate(locale, 'wave.defaultName', { order: wave.order });
  return resolveLocalizedText(wave.name, locale, undefined, fallback);
}

// 敵ごとの解決済み絶対フレーム（出現・索敵・移動経路・コア露出・撃破）を確定する
export function resolveEnemyAbsoluteTimings(
  stage: Stage,
  chart: ChartFile,
  waveById: Readonly<Record<string, ResolvedWaveInfo>>
): ResolvedEnemyTiming[] {
  const defeats = chart.enemy_defeats ?? {};
  const waveClears = chart.wave_clears ?? {};

  return stage.enemies.map((enemy) => {
    const waveInfo = enemy.wave_id !== undefined ? waveById[enemy.wave_id] : undefined;
    // wave_id 未指定（既存ステージ）は戦闘開始 0F 基準の絶対フレームとして 100% 後方互換を維持する
    const waveStartF = enemy.wave_id !== undefined ? (waveInfo?.startF ?? null) : 0;
    const reachable = waveStartF !== null;
    const offset = waveStartF ?? 0;

    const appearF = offset + enemy.spawn.appear_f;
    const targetableF = offset + enemy.spawn.targetable_f;
    const path = enemy.path.map((kf) => ({
      f: offset + kf.f,
      pos: { x: kf.pos.x, y: kf.pos.y },
    }));

    const exposeEvents: ResolvedEnemyExposeEvent[] = enemy.core_spec.expose_events.map((expose) => {
      let absF: number | undefined;
      if (expose.clock === 'stage_f') {
        absF = expose.at_f !== undefined ? offset + expose.at_f : undefined;
      } else if (expose.clock === 'enemy_active_f') {
        // enemy_active_f は敵出現からの経過時間のため、すでに offset が加算された appearF 基準とする（二重加算防止）
        absF = expose.at_f !== undefined ? appearF + expose.at_f : undefined;
      } else if (expose.clock === 'hp_pct') {
        absF = expose.fallback_f !== undefined ? offset + expose.fallback_f : undefined;
      }
      return {
        clock: expose.clock,
        absF,
        count: expose.count,
        note: expose.note,
      };
    });

    const explicitDefeat = defeats[enemy.instance_id];
    const fallbackWaveClear =
      explicitDefeat === undefined && enemy.wave_id !== undefined
        ? waveClears[enemy.wave_id]
        : undefined;

    let rawDefeatedF: number | null = null;
    let defeatSource: 'enemy_defeats' | 'wave_clears' | null = null;
    if (explicitDefeat !== undefined) {
      rawDefeatedF = explicitDefeat;
      defeatSource = 'enemy_defeats';
    } else if (fallbackWaveClear !== undefined) {
      rawDefeatedF = fallbackWaveClear;
      defeatSource = 'wave_clears';
    }

    const hasDefeatBeforeAppearAnomaly =
      reachable && defeatSource === 'enemy_defeats' && rawDefeatedF !== null && rawDefeatedF < appearF;

    // wave_clears フォールバック時は出現前退場を防ぐため appearF へ下限クランプする（矛盾自体は Wave 側リントで警告）
    const defeatedF = !reachable
      ? null
      : rawDefeatedF === null
        ? null
        : defeatSource === 'wave_clears'
          ? Math.max(appearF, rawDefeatedF)
          : rawDefeatedF;

    return {
      enemy,
      instanceId: enemy.instance_id,
      waveId: enemy.wave_id,
      waveStartF,
      reachable,
      appearF,
      targetableF,
      path,
      exposeEvents,
      rawDefeatedF,
      defeatedF,
      defeatSource,
      hasDefeatBeforeAppearAnomaly,
    };
  });
}

// ステージの Wave 進行・移行理由・理論最速ロス・全敵絶対フレームを一括解決する純粋関数
export function resolveStageWaves(stage: Stage, chart: ChartFile): StageWaveResolution {
  const rawWaves = stage.waves;
  const hasExplicitWaves = Array.isArray(rawWaves) && rawWaves.length > 0;
  const defeats = chart.enemy_defeats ?? {};
  const waveClears = chart.wave_clears ?? {};

  const waves: ResolvedWaveInfo[] = [];
  const waveById: Record<string, ResolvedWaveInfo> = {};

  if (!hasExplicitWaves) {
    // 暗黙の単一 Wave（既存ステージ完全互換: 全敵 startF = 0）
    const lastSpawnOffsetF =
      stage.enemies.length > 0
        ? Math.max(...stage.enemies.map((e) => e.spawn.appear_f))
        : 0;
    const individualDefeats = stage.enemies
      .map((e) => defeats[e.instance_id])
      .filter((v): v is number => v !== undefined);
    const rawActualClearF =
      stage.enemies.length > 0 && individualDefeats.length === stage.enemies.length
        ? Math.max(...individualDefeats)
        : null;
    const actualClearF =
      rawActualClearF !== null ? Math.max(lastSpawnOffsetF, rawActualClearF) : null;
    const implicitWave: ResolvedWaveInfo = {
      id: '__implicit_wave_1__',
      order: 1,
      index: 0,
      isImplicit: true,
      enemyIds: stage.enemies.map((e) => e.instance_id),
      initialDelayF: 0,
      timeoutF: null,
      nextWaveDelayF: 0,
      startF: 0,
      theoreticalStartF: 0,
      lastSpawnOffsetF,
      theoreticalEarliestClearF: lastSpawnOffsetF,
      rawActualClearF,
      actualClearF,
      timeoutAtF: null,
      effectiveEndF: actualClearF,
      nextWaveStartF: null,
      advanceReason: 'final',
      lossF: actualClearF !== null ? Math.max(0, actualClearF - lastSpawnOffsetF) : null,
      cumulativeLossF: 0,
      hasClearBeforeSpawnAnomaly: rawActualClearF !== null && rawActualClearF < lastSpawnOffsetF,
    };
    waves.push(implicitWave);
    waveById[implicitWave.id] = implicitWave;
  } else {
    const sortedWaves = [...rawWaves].sort((a, b) => a.order - b.order);

    for (let idx = 0; idx < sortedWaves.length; idx += 1) {
      const wave = sortedWaves[idx];
      if (!wave) continue;
      const prevWave = idx > 0 ? waves[idx - 1] : undefined;
      const isFinal = idx === sortedWaves.length - 1;

      const waveEnemies = stage.enemies.filter((e) => e.wave_id === wave.id);
      const lastSpawnOffsetF =
        waveEnemies.length > 0
          ? Math.max(...waveEnemies.map((e) => e.spawn.appear_f))
          : 0;

      const initialDelayF = wave.initial_delay_f ?? 0;
      const timeoutF = wave.timeout_f ?? null;
      const nextWaveDelayF = wave.next_wave_delay_f ?? 0;

      const startF = idx === 0 ? initialDelayF : (prevWave?.nextWaveStartF ?? null);
      const theoreticalStartF =
        idx === 0
          ? initialDelayF
          : (prevWave?.theoreticalStartF ?? 0) +
            (prevWave?.lastSpawnOffsetF ?? 0) +
            (prevWave?.nextWaveDelayF ?? 0);

      if (startF === null) {
        const unreached: ResolvedWaveInfo = {
          id: wave.id,
          name: wave.name,
          order: wave.order,
          index: idx,
          isImplicit: false,
          enemyIds: waveEnemies.map((e) => e.instance_id),
          initialDelayF,
          timeoutF,
          nextWaveDelayF,
          startF: null,
          theoreticalStartF,
          lastSpawnOffsetF,
          theoreticalEarliestClearF: null,
          rawActualClearF: null,
          actualClearF: null,
          timeoutAtF: null,
          effectiveEndF: null,
          nextWaveStartF: null,
          advanceReason: 'unreached',
          lossF: null,
          cumulativeLossF: null,
          hasClearBeforeSpawnAnomaly: false,
        };
        waves.push(unreached);
        waveById[unreached.id] = unreached;
        continue;
      }

      const theoreticalEarliestClearF = startF + lastSpawnOffsetF;
      const cumulativeLossF = Math.max(0, startF - theoreticalStartF);

      const individualDefeats: number[] = [];
      for (const e of waveEnemies) {
        const d = defeats[e.instance_id];
        if (d !== undefined) {
          individualDefeats.push(d);
        }
      }

      const explicitWaveClear = waveClears[wave.id];
      let rawActualClearF: number | null = null;
      if (waveEnemies.length > 0 && individualDefeats.length === waveEnemies.length) {
        rawActualClearF = Math.max(...individualDefeats);
      } else if (explicitWaveClear !== undefined) {
        rawActualClearF =
          individualDefeats.length > 0
            ? Math.max(explicitWaveClear, ...individualDefeats)
            : explicitWaveClear;
      }

      const hasClearBeforeSpawnAnomaly =
        rawActualClearF !== null && rawActualClearF < theoreticalEarliestClearF;
      const actualClearF =
        rawActualClearF !== null ? Math.max(theoreticalEarliestClearF, rawActualClearF) : null;
      const timeoutAtF = timeoutF !== null ? startF + timeoutF : null;

      let advanceReason: WaveAdvanceReason;
      let effectiveEndF: number | null;
      let nextWaveStartF: number | null;

      if (isFinal) {
        advanceReason = 'final';
        effectiveEndF = actualClearF;
        nextWaveStartF = null;
      } else if (actualClearF !== null && timeoutAtF !== null) {
        // 全滅とタイムアウトが同値の場合は全滅湧き ('cleared') を優先する
        if (actualClearF <= timeoutAtF) {
          advanceReason = 'cleared';
          effectiveEndF = actualClearF;
        } else {
          advanceReason = 'timeout';
          effectiveEndF = timeoutAtF;
        }
        nextWaveStartF = effectiveEndF + nextWaveDelayF;
      } else if (actualClearF !== null) {
        advanceReason = 'cleared';
        effectiveEndF = actualClearF;
        nextWaveStartF = effectiveEndF + nextWaveDelayF;
      } else if (timeoutAtF !== null) {
        advanceReason = 'timeout';
        effectiveEndF = timeoutAtF;
        nextWaveStartF = effectiveEndF + nextWaveDelayF;
      } else {
        advanceReason = 'unreached';
        effectiveEndF = null;
        nextWaveStartF = null;
      }

      const lossF =
        effectiveEndF !== null ? Math.max(0, effectiveEndF - theoreticalEarliestClearF) : null;

      const resolved: ResolvedWaveInfo = {
        id: wave.id,
        name: wave.name,
        order: wave.order,
        index: idx,
        isImplicit: false,
        enemyIds: waveEnemies.map((e) => e.instance_id),
        initialDelayF,
        timeoutF,
        nextWaveDelayF,
        startF,
        theoreticalStartF,
        lastSpawnOffsetF,
        theoreticalEarliestClearF,
        rawActualClearF,
        actualClearF,
        timeoutAtF,
        effectiveEndF,
        nextWaveStartF,
        advanceReason,
        lossF,
        cumulativeLossF,
        hasClearBeforeSpawnAnomaly,
      };
      waves.push(resolved);
      waveById[resolved.id] = resolved;
    }
  }

  const enemies = resolveEnemyAbsoluteTimings(stage, chart, waveById);
  const enemyById: Record<string, ResolvedEnemyTiming> = {};
  for (const e of enemies) {
    enemyById[e.instanceId] = e;
  }

  let totalLossF = 0;
  for (const w of waves) {
    if (w.lossF !== null) {
      totalLossF += w.lossF;
    }
  }

  return {
    hasExplicitWaves,
    waves,
    waveById,
    enemies,
    enemyById,
    totalLossF,
  };
}

// 指定フレーム absF において現在進行中の Wave を取得する（先頭 Wave 開始前の場合は先頭 Wave を返す）
export function getCurrentWaveAt(
  resolution: StageWaveResolution,
  absF: number
): ResolvedWaveInfo | null {
  if (resolution.waves.length === 0) {
    return null;
  }
  let current: ResolvedWaveInfo | null = null;
  for (const w of resolution.waves) {
    if (w.startF !== null && w.startF <= absF) {
      current = w;
    }
  }
  return current ?? resolution.waves[0] ?? null;
}
