// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// 15fps 整数フレーム基準の時間ユーティリティおよび 3層+順序 厳密比較関数。
// 内部計算はすべて整数フレームで行い、秒変換は表示用の純粋関数のみに閉じ込める。

export const DEFAULT_FPS = 15;

export interface TimePoint {
  abs_f: number;
  sub_f: number;
}

export interface EventOrderKey extends TimePoint {
  priority: number;
  seqOrder: number;
}

// 浮動小数点丸め誤差を抑えて指定小数桁へ四捨五入する
export function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round((value + Math.sign(value) * Number.EPSILON) * factor) / factor;
}

// 残り時間秒: round((time_limit_f - abs_f) / fps, 2)
export function getRemainingSeconds(absF: number, timeLimitF: number, fps = DEFAULT_FPS): number {
  const safeFps = fps > 0 ? fps : DEFAULT_FPS;
  return roundTo((timeLimitF - absF) / safeFps, 2);
}

// 経過時間秒: round(abs_f / fps, 2)
export function getElapsedSeconds(absF: number, fps = DEFAULT_FPS): number {
  const safeFps = fps > 0 ? fps : DEFAULT_FPS;
  return roundTo(absF / safeFps, 2);
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

// 整数センチ秒分解により実機タイマー準拠の mm:ss.mm を厳密生成する。
// 浮動小数点丸めで 01:60.00 のような不正表記が出ないよう、先に整数センチ秒へ丸めてから分・秒・センチ秒へ分解する。
// 負フレームは実機カウントダウン準拠で 00:00.00 にクランプする（オプションで負符号出力も可能）。
export function formatFramesAsClock(
  frames: number,
  fps = DEFAULT_FPS,
  options: { allowNegative?: boolean } = {}
): string {
  const safeFps = fps > 0 ? fps : DEFAULT_FPS;
  const rawCs = Math.round(((frames / safeFps) + Math.sign(frames) * Number.EPSILON) * 100);
  const isNegative = options.allowNegative === true && rawCs < 0;
  const totalCs = isNegative ? Math.abs(rawCs) : Math.max(0, rawCs);

  const minutes = Math.floor(totalCs / 6000);
  const seconds = Math.floor((totalCs % 6000) / 100);
  const centis = totalCs % 100;

  return `${isNegative ? '-' : ''}${pad2(minutes)}:${pad2(seconds)}.${pad2(centis)}`;
}

export function formatRemainingTime(absF: number, timeLimitF: number, fps = DEFAULT_FPS): string {
  return formatFramesAsClock(timeLimitF - absF, fps);
}

export function formatElapsedTime(absF: number, fps = DEFAULT_FPS): string {
  return formatFramesAsClock(absF, fps);
}

export function formatFrameLabel(absF: number, subF = 0): string {
  return subF > 0 ? `${absF}F.${subF}` : `${absF}F`;
}

// (abs_f, sub_f) の厳密比較
export function compareTimePoint(a: TimePoint, b: TimePoint): number {
  if (a.abs_f !== b.abs_f) {
    return a.abs_f - b.abs_f;
  }
  return a.sub_f - b.sub_f;
}

// (abs_f, sub_f, priority, seqOrder) の厳密昇順比較
export function compareEventOrder(a: EventOrderKey, b: EventOrderKey): number {
  if (a.abs_f !== b.abs_f) {
    return a.abs_f - b.abs_f;
  }
  if (a.sub_f !== b.sub_f) {
    return a.sub_f - b.sub_f;
  }
  if (a.priority !== b.priority) {
    return a.priority - b.priority;
  }
  return a.seqOrder - b.seqOrder;
}
