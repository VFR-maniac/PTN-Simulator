// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  compareTimePoint,
  DEFAULT_FPS,
  formatElapsedTime,
  formatFrameLabel,
  formatRemainingTime,
  type SameFrameActiveCommandConflict,
  type SimulationTimeline,
  type TimePoint,
} from '../engine/index.ts';
import { DEFAULT_LOCALE, translate, type Locale } from '../i18n/index.ts';
import type { ClockDisplayParts, PlaybackSpeed, TimeDisplayMode } from './types.ts';

export const PLAYBACK_SPEEDS: readonly PlaybackSpeed[] = [0.25, 0.5, 1.0];
export const TIME_DISPLAY_MODES: readonly TimeDisplayMode[] = ['remaining', 'elapsed', 'frame'];

export function clampFrame(absF: number, maxFrame: number): number {
  const safeMax = Math.max(0, Math.floor(maxFrame));
  return Math.max(0, Math.min(safeMax, Math.floor(absF)));
}

// タイムライン内の各フレームに存在する sub_f 値一覧（必ず 0 を含む昇順配列）を抽出する
export function buildSubFrameIndex(sim: SimulationTimeline): Map<number, number[]> {
  const map = new Map<number, Set<number>>();
  for (const ev of sim.events) {
    if (ev.sub_f > 0) {
      let set = map.get(ev.abs_f);
      if (!set) {
        set = new Set<number>([0]);
        map.set(ev.abs_f, set);
      }
      set.add(ev.sub_f);
    }
  }
  const result = new Map<number, number[]>();
  for (const [f, set] of map.entries()) {
    result.set(f, Array.from(set).sort((a, b) => a - b));
  }
  return result;
}

// 重複を除いた昇順イベント時刻リストを算出する（W/S スナップ移動用）
export function extractEventTimePoints(sim: SimulationTimeline): TimePoint[] {
  const unique = new Map<string, TimePoint>();
  for (const ev of sim.events) {
    const key = `${ev.abs_f}:${ev.sub_f}`;
    if (!unique.has(key)) {
      unique.set(key, { abs_f: ev.abs_f, sub_f: ev.sub_f });
    }
  }
  return Array.from(unique.values()).sort(compareTimePoint);
}

// タイムラインの最大表示フレーム（timeLimitF と最終イベント時刻の大きい方）
export function getTimelineMaxFrame(sim: SimulationTimeline): number {
  let maxEvF = 0;
  for (const ev of sim.events) {
    if (ev.abs_f > maxEvF) {
      maxEvF = ev.abs_f;
    }
  }
  return Math.max(sim.timeLimitF, maxEvF, 1);
}

// 初期ズーム表示に適したアクティブ終了フレームを算出する（全イベントが収まりつつ過度な余白を避ける）
export function getRecommendedViewEndFrame(sim: SimulationTimeline): number {
  let lastInterestingF = 0;
  for (const ev of sim.events) {
    if (ev.abs_f > lastInterestingF) {
      lastInterestingF = ev.abs_f;
    }
  }
  const padded = Math.ceil((lastInterestingF + 45) / 15) * 15;
  return Math.min(getTimelineMaxFrame(sim), Math.max(150, padded));
}

// 1ステップ進む（現在フレームに後続 sub_f があれば sub_f を 1 段階進め、無ければ次フレームの sub_f=0 へ）
export function stepForward(
  current: TimePoint,
  maxFrame: number,
  subFrameIndex: ReadonlyMap<number, readonly number[]>
): TimePoint {
  const safeMax = Math.max(0, Math.floor(maxFrame));
  const clampedAbs = clampFrame(current.abs_f, safeMax);
  const subs = subFrameIndex.get(clampedAbs);
  if (subs) {
    const nextSub = subs.find((s) => s > current.sub_f);
    if (nextSub !== undefined) {
      return { abs_f: clampedAbs, sub_f: nextSub };
    }
  }
  if (clampedAbs < safeMax) {
    return { abs_f: clampedAbs + 1, sub_f: 0 };
  }
  const lastSub = subs && subs.length > 0 ? (subs[subs.length - 1] ?? 0) : 0;
  return { abs_f: safeMax, sub_f: Math.min(current.sub_f, lastSub) };
}

export type PlaybackGuardStopReason =
  | 'none'
  | 'reached_end'
  | 'same_frame_conflict_reached'
  | 'same_frame_conflict_at_start';

export interface PlaybackStepGuardResult {
  nextPoint: TimePoint;
  playing: boolean;
  stopReason: PlaybackGuardStopReason;
  stoppedAtConflictFrame: number | null;
}

// 再生開始（Play / Space）時の衝突フレームガード判定を行う純粋関数。
// 終端到達時は 0F から再開する既存仕様を維持しつつ、開始フレーム自体が重複フレームに該当する場合は
// 進行させずにその場で強制停止（playing = false）を返す。
export function evaluatePlayStartWithConflictGuard(
  current: TimePoint,
  maxFrame: number,
  conflictFrames: readonly number[]
): PlaybackStepGuardResult {
  const safeMax = Math.max(0, Math.floor(maxFrame));
  const startPoint: TimePoint =
    current.abs_f >= safeMax
      ? { abs_f: 0, sub_f: 0 }
      : { abs_f: clampFrame(current.abs_f, safeMax), sub_f: Math.max(0, Math.floor(current.sub_f)) };

  if (conflictFrames.includes(startPoint.abs_f)) {
    return {
      nextPoint: startPoint,
      playing: false,
      stopReason: 'same_frame_conflict_at_start',
      stoppedAtConflictFrame: startPoint.abs_f,
    };
  }

  return {
    nextPoint: startPoint,
    playing: true,
    stopReason: 'none',
    stoppedAtConflictFrame: null,
  };
}

// 再生ループ（playing 中）のフレーム進行＋同フレーム能動コマンド重複による強制停止ガード純粋関数。
// - 現在フレーム自体が衝突フレーム上の場合は進行させず即停止する。
// - currentFrame < conflictF <= nextFrame を満たす最小の衝突フレーム conflictF がある場合は、
//   再生位置を conflictF（sub_f = 0）で止め、playing = false および停止理由を返す。
// - 手動コマ送り・シーク・イベントジャンプは本関数を通さず従来通り自由に移動できる。
export function stepPlaybackFrameWithConflictGuard(
  current: TimePoint,
  steps: number,
  maxFrame: number,
  subFrameIndex: ReadonlyMap<number, readonly number[]>,
  conflictFrames: readonly number[]
): PlaybackStepGuardResult {
  const safeSteps = Math.max(0, Math.floor(steps));
  const safeMax = Math.max(0, Math.floor(maxFrame));
  const normalizedCurrent: TimePoint = {
    abs_f: clampFrame(current.abs_f, safeMax),
    sub_f: Math.max(0, Math.floor(current.sub_f)),
  };

  if (conflictFrames.includes(normalizedCurrent.abs_f)) {
    return {
      nextPoint: normalizedCurrent,
      playing: false,
      stopReason: 'same_frame_conflict_at_start',
      stoppedAtConflictFrame: normalizedCurrent.abs_f,
    };
  }

  if (safeSteps === 0) {
    return {
      nextPoint: normalizedCurrent,
      playing: true,
      stopReason: 'none',
      stoppedAtConflictFrame: null,
    };
  }

  let next = normalizedCurrent;
  let reachedEnd = false;
  for (let i = 0; i < safeSteps; i += 1) {
    const candidate = stepForward(next, safeMax, subFrameIndex);
    if (candidate.abs_f === next.abs_f && candidate.sub_f === next.sub_f) {
      reachedEnd = true;
      break;
    }
    next = candidate;
  }

  let earliestCrossedConflict: number | null = null;
  for (const cf of conflictFrames) {
    if (cf > normalizedCurrent.abs_f && cf <= next.abs_f) {
      if (earliestCrossedConflict === null || cf < earliestCrossedConflict) {
        earliestCrossedConflict = cf;
      }
    }
  }

  if (earliestCrossedConflict !== null) {
    return {
      nextPoint: { abs_f: earliestCrossedConflict, sub_f: 0 },
      playing: false,
      stopReason: 'same_frame_conflict_reached',
      stoppedAtConflictFrame: earliestCrossedConflict,
    };
  }

  if (reachedEnd) {
    return {
      nextPoint: next,
      playing: false,
      stopReason: 'reached_end',
      stoppedAtConflictFrame: null,
    };
  }

  return {
    nextPoint: next,
    playing: true,
    stopReason: 'none',
    stoppedAtConflictFrame: null,
  };
}

// 警告バーに表示する優先衝突フレームを選定する純粋ヘルパ：
// 1. 直近の強制停止フレーム（未解消のまま残っている場合）
// 2. 現在の再生位置が一致している衝突フレーム
// 3. 先頭（最小フレーム）の衝突フレーム
export function selectPrimarySameFrameConflict(
  conflicts: readonly SameFrameActiveCommandConflict[],
  currentFrame: number,
  stoppedConflictFrame: number | null
): SameFrameActiveCommandConflict | null {
  if (conflicts.length === 0) {
    return null;
  }
  if (stoppedConflictFrame !== null) {
    const stoppedMatch = conflicts.find((c) => c.frame === stoppedConflictFrame);
    if (stoppedMatch) {
      return stoppedMatch;
    }
  }
  const currentMatch = conflicts.find((c) => c.frame === currentFrame);
  if (currentMatch) {
    return currentMatch;
  }
  return conflicts[0] ?? null;
}

// 1ステップ戻る（現在フレームに手前の sub_f があれば戻り、無ければ前フレームの最大 sub_f へ）
export function stepBackward(
  current: TimePoint,
  subFrameIndex: ReadonlyMap<number, readonly number[]>
): TimePoint {
  const clampedAbs = Math.max(0, Math.floor(current.abs_f));
  const subs = subFrameIndex.get(clampedAbs);
  if (subs) {
    for (let i = subs.length - 1; i >= 0; i -= 1) {
      const candidate = subs[i];
      if (candidate !== undefined && candidate < current.sub_f) {
        return { abs_f: clampedAbs, sub_f: candidate };
      }
    }
  } else if (current.sub_f > 0) {
    return { abs_f: clampedAbs, sub_f: 0 };
  }

  if (clampedAbs <= 0) {
    return { abs_f: 0, sub_f: 0 };
  }

  const prevAbs = clampedAbs - 1;
  const prevSubs = subFrameIndex.get(prevAbs);
  const prevMaxSub = prevSubs && prevSubs.length > 0 ? (prevSubs[prevSubs.length - 1] ?? 0) : 0;
  return { abs_f: prevAbs, sub_f: prevMaxSub };
}

// 指定フレーム数ジャンプ（Q/E: ±15F など）。境界 [0, maxFrame] でクランプし sub_f=0 へ正規化
export function jumpFrames(current: TimePoint, deltaF: number, maxFrame: number): TimePoint {
  return {
    abs_f: clampFrame(current.abs_f + deltaF, maxFrame),
    sub_f: 0,
  };
}

// 前後のイベント時刻へスナップ移動（W/S・↑/↓）
export function snapToAdjacentEvent(
  current: TimePoint,
  eventPoints: readonly TimePoint[],
  direction: 'prev' | 'next'
): TimePoint {
  if (direction === 'next') {
    for (const pt of eventPoints) {
      if (compareTimePoint(pt, current) > 0) {
        return { abs_f: pt.abs_f, sub_f: pt.sub_f };
      }
    }
    return { abs_f: current.abs_f, sub_f: current.sub_f };
  }

  for (let i = eventPoints.length - 1; i >= 0; i -= 1) {
    const pt = eventPoints[i];
    if (pt && compareTimePoint(pt, current) < 0) {
      return { abs_f: pt.abs_f, sub_f: pt.sub_f };
    }
  }
  return { abs_f: 0, sub_f: 0 };
}

// 前後のダメージ発生フレームへスナップ移動（前DMG / 次DMG ボタンおよび Shift+W/S, K/J 用）
export function snapToAdjacentDamageFrame(
  current: TimePoint,
  damageFrames: readonly TimePoint[],
  direction: 'prev' | 'next'
): TimePoint {
  if (damageFrames.length === 0) {
    return { abs_f: current.abs_f, sub_f: current.sub_f };
  }

  if (direction === 'next') {
    for (const pt of damageFrames) {
      if (compareTimePoint(pt, current) > 0) {
        return { abs_f: pt.abs_f, sub_f: pt.sub_f };
      }
    }
    return { abs_f: current.abs_f, sub_f: current.sub_f };
  }

  for (let i = damageFrames.length - 1; i >= 0; i -= 1) {
    const pt = damageFrames[i];
    if (pt && compareTimePoint(pt, current) < 0) {
      return { abs_f: pt.abs_f, sub_f: pt.sub_f };
    }
  }
  return { abs_f: current.abs_f, sub_f: current.sub_f };
}

export function resetToStart(): TimePoint {
  return { abs_f: 0, sub_f: 0 };
}

export function cycleTimeDisplayMode(mode: TimeDisplayMode): TimeDisplayMode {
  const idx = TIME_DISPLAY_MODES.indexOf(mode);
  const nextIdx = (idx + 1) % TIME_DISPLAY_MODES.length;
  return TIME_DISPLAY_MODES[nextIdx] ?? 'remaining';
}

export function stepPlaybackSpeed(
  current: PlaybackSpeed,
  direction: 'down' | 'up'
): PlaybackSpeed {
  const idx = PLAYBACK_SPEEDS.indexOf(current);
  const safeIdx = idx < 0 ? PLAYBACK_SPEEDS.length - 1 : idx;
  const nextIdx =
    direction === 'down'
      ? Math.max(0, safeIdx - 1)
      : Math.min(PLAYBACK_SPEEDS.length - 1, safeIdx + 1);
  return PLAYBACK_SPEEDS[nextIdx] ?? 1.0;
}

export function getTimeDisplayModeLabel(
  mode: TimeDisplayMode,
  locale: Locale = DEFAULT_LOCALE
): string {
  switch (mode) {
    case 'remaining':
      return translate(locale, 'header.timeMode.remaining');
    case 'elapsed':
      return translate(locale, 'header.timeMode.elapsed');
    case 'frame':
      return translate(locale, 'header.timeMode.frame');
  }
}

export function formatShortTime(
  absF: number,
  subF: number,
  timeLimitF: number,
  fps: number,
  mode: TimeDisplayMode,
  locale: Locale = DEFAULT_LOCALE
): string {
  const safeFps = fps > 0 ? fps : DEFAULT_FPS;
  const subSuffix = subF > 0 ? ` [s${subF}]` : '';
  const remPrefix = translate(locale, 'header.clockRemPrefix');
  const elapPrefix = translate(locale, 'header.clockElapPrefix');
  switch (mode) {
    case 'remaining':
      return `${remPrefix} ${formatRemainingTime(absF, timeLimitF, safeFps)}${subSuffix}`;
    case 'elapsed':
      return `${elapPrefix} ${formatElapsedTime(absF, safeFps)}${subSuffix}`;
    case 'frame':
      return formatFrameLabel(absF, subF);
  }
}

export function formatClockDisplay(
  absF: number,
  subF: number,
  timeLimitF: number,
  fps: number,
  mode: TimeDisplayMode,
  locale: Locale = DEFAULT_LOCALE
): ClockDisplayParts {
  const safeFps = fps > 0 ? fps : DEFAULT_FPS;
  const rem = formatRemainingTime(absF, timeLimitF, safeFps);
  const elp = formatElapsedTime(absF, safeFps);
  const frameLbl = formatFrameLabel(absF, subF);
  const isTimeStop = subF > 0;
  const remPrefix = translate(locale, 'header.clockRemPrefix');
  const elapPrefix = translate(locale, 'header.clockElapPrefix');

  switch (mode) {
    case 'remaining':
      return {
        primary: `${remPrefix} ${rem}`,
        secondary: `(${absF}F / sub:${subF} / ${elapPrefix} ${elp})`,
        isTimeStop,
      };
    case 'elapsed':
      return {
        primary: `${elapPrefix} ${elp}`,
        secondary: `(${absF}F / sub:${subF} / ${remPrefix} ${rem})`,
        isTimeStop,
      };
    case 'frame':
      return {
        primary: frameLbl,
        secondary: `(sub:${subF} / ${remPrefix} ${rem} / ${elapPrefix} ${elp})`,
        isTimeStop,
      };
  }
}
