// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type {
  DamageHitRecord,
  PeriodicDotEvalContext,
  PotestasImpactOutcome,
  WaveAdvanceReason,
} from '../engine/index.ts';
import type {
  ActionSpec,
  ChartCommand,
  DamageBreakdown,
  DefenseKind,
  GridPos,
  Tendency,
} from '../schema/index.ts';

export type TimeDisplayMode = 'remaining' | 'elapsed' | 'frame';
export type ResolutionMode = 1 | 2 | 3;
export type InspectorTab = 'log' | 'lint' | 'formula' | 'edit' | 'roster' | 'stage';
export type RosterSubView = 'params' | 'finder';

export interface CrimebrandFinderPresetRequest {
  seq: number;
  unitId: string;
  mode: 'single_hit' | 'chart_total';
  evaluationScope?: 'self' | 'team_total' | 'target_ally';
  hitTarget?: {
    enemyId: string;
    absF: number;
    subF?: number;
    casterId?: string;
    actionId?: string;
    commandId?: string;
    stepIndex?: number;
    maxPriority?: number;
  };
}
export type PlaybackSpeed = 0.25 | 0.5 | 1.0;
export type EvalMomentMode = 'auto' | 'hit_pri20' | 'frame_end';
export type UiScale = 1.0 | 1.15 | 1.3;
export type SkillPaletteMode = 'popup' | 'dock';
export type PaneLayoutOrder = 'inspector-left' | 'board-left';
export type DamageDisplayMode = 'multiplier' | 'estimated_damage';

export type EasyReplayActionKind = 'ult' | 'ecb' | 'potestas' | 'move' | 'swap' | 'other';

export interface EasyReplayActionItem {
  id: string;
  index: number;
  commandId: string;
  secondaryCommandId?: string;
  absF: number;
  subF: number;
  kind: EasyReplayActionKind;
  actorId: string;
  actorLabel: string;
  actorColor: string;
  actionId: string;
  actionLabel: string;
  phaseTag?: string;
  targetPos: GridPos | null;
  fromPos?: GridPos | null;
  targetLabel?: string;
  swapPartnerId?: string;
  swapPartnerLabel?: string;
  areaCells: GridPos[];
  impactDelayF?: number;
  totalDamageMultiplier?: number | null;
  totalEstimatedDamage?: number | null;
  coreBreakCount?: number;
  potestasOutcome?: PotestasImpactOutcome | null;
  cancelBadge?: boolean;
  tier?: ChartCommand['tier'];
  instanceLabel?: string;
  note?: string;
}

export interface HighlightedActionPreview {
  source: 'hover' | 'pin';
  item: EasyReplayActionItem;
}

export interface BoardUnitPopupPositionInput {
  unitX: number;
  unitY: number;
  unitRadius?: number;
  popupWidth: number;
  popupHeight: number;
  boardWidth: number;
  boardHeight: number;
  margin?: number;
  gap?: number;
  avoidRects?: readonly BoardRect[];
}

export interface BoardUnitPopupPositionResult {
  left: number;
  top: number;
  placement: 'right' | 'left';
  clampedY: boolean;
  avoidedCollision: boolean;
}

export interface BoardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BoardPopupInput {
  id: string;
  anchorX: number;
  anchorY: number;
  sourceRect: BoardRect;
  width: number;
  height: number;
  text: string;
}

export interface PositionedBoardPopup {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  anchorX: number;
  anchorY: number;
  displaced: boolean;
  leaderFromX: number;
  leaderFromY: number;
}

export interface BoardViewport {
  width: number;
  height: number;
  margin?: number;
}

export type TooltipAccent = 'cyan' | 'dmg' | 'amber' | 'violet' | 'emerald';

export interface TooltipContent {
  title: string;
  lines?: readonly string[];
  badge?: string;
  accent?: TooltipAccent;
}

export type TooltipInput = string | TooltipContent;

export interface TooltipAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface TooltipPositionInput {
  pointerX: number;
  pointerY: number;
  tooltipWidth: number;
  tooltipHeight: number;
  viewportW: number;
  viewportH: number;
  offsetX?: number;
  offsetY?: number;
  margin?: number;
  anchorRect?: TooltipAnchorRect;
}

export interface TooltipPositionResult {
  left: number;
  top: number;
  flippedX: boolean;
  flippedY: boolean;
}

export interface AllyBadgeStackInput {
  tileY: number;
  hasDelayedHit: boolean;
  hasCast: boolean;
  hasLock: boolean;
  cellSize?: number;
  padTop?: number;
  minTopY?: number;
}

export interface AllyBadgeStackLayout {
  hitBadgeY: number | null;
  castBadgeY: number | null;
  lockBadgeY: number | null;
  topmostY: number | null;
}

export interface ClockDisplayParts {
  primary: string;
  secondary: string;
  isTimeStop: boolean;
}

export interface LogRow {
  id: string;
  abs_f: number;
  sub_f: number;
  priority: number;
  kind:
    | 'wave_start'
    | 'enemy_defeat'
    | 'command'
    | 'hit'
    | 'core_expose'
    | 'core_break_start'
    | 'core_break_end';
  actorId: string;
  actorName: string;
  actionId: string;
  actionLabel: string;
  targetLabel: string;
  memo?: string;
  phase?: string;
  tier?: ChartCommand['tier'];
  purpose?: ChartCommand['purpose'];
  isMove: boolean;
  isCancel: boolean;
  actionCategory?: ActionSpec['category'] | 'move';
  commandId?: string;
  detailBadge?: string;
  isDamageHit?: boolean;
  hitKey?: string;
  effectiveMultiplier?: number;
  estimatedDamage?: number | null;
  damageHitCount?: number;
  targetEnemyId?: string;
  seq?: number;
  instanceLabel?: string;
  castAbsF?: number;
  castSubF?: number;
  delayF?: number;
  isMultiHit?: boolean;
  markConsumeSourceUnitId?: string;
  markConsumeSourceDisplay?: string;
  markConsumeSourceModifierId?: string;
  markConsumeTriggerKind?: 'periodic_auto' | 'action' | 'manual';
}

export type CausalEffectKind = 'dmg' | 'core' | 'mark' | 'field' | 'buff' | 'energy';

export interface CausalHitPoint {
  eventId: string;
  hitAbsF: number;
  hitSubF: number;
  delayF: number;
  seq: number;
  effectTypes: CausalEffectKind[];
  hasDamage: boolean;
  targetEnemyIds: string[];
  representativeMultiplier?: number;
}

export interface CommandCausalEntry {
  commandId: string;
  actorId: string;
  actionId: string;
  actionName: string;
  castAbsF: number;
  castSubF: number;
  occurrenceIndex: number;
  totalOccurrences: number;
  instanceLabel: string;
  hasDelayedHit: boolean;
  hits: CausalHitPoint[];
  damageHits: CausalHitPoint[];
  maxDelayF: number;
}

export interface CommandCausalIndex {
  byCommandId: ReadonlyMap<string, CommandCausalEntry>;
  entries: readonly CommandCausalEntry[];
}

export interface BoardActorCastActivity {
  commandId: string;
  actionId: string;
  actionName: string;
  instanceLabel: string;
  isMove: boolean;
  isCancel: boolean;
  hasInstantHit: boolean;
}

export interface BoardActorDelayedHitActivity {
  commandId: string;
  actionId: string;
  actionName: string;
  instanceLabel: string;
  castAbsF: number;
  castSubF: number;
  delayF: number;
  seq: number;
  hasDamage: boolean;
  effectTypes: CausalEffectKind[];
  targetEnemyIds: string[];
}

export type BoardActorActivityMode = 'idle' | 'casting' | 'resolving_hit' | 'both';

export interface BoardActorActivityState {
  actorId: string;
  mode: BoardActorActivityMode;
  casts: BoardActorCastActivity[];
  delayedHits: BoardActorDelayedHitActivity[];
}

export interface PhaseFlowCard {
  order: number;
  command: ChartCommand;
  actorName: string;
  tendency?: Tendency;
  actionLabel: string;
  targetLabel: string;
  dependencyLabels: string[];
  isCancel: boolean;
}

export interface PhaseFlowMilestone {
  id: string;
  kind: 'wave_start' | 'enemy_defeat';
  abs_f: number;
  sub_f: number;
  label: string;
  badge: string;
  detail?: string;
}

export interface PhaseFlowGroup {
  phase: string;
  cards: PhaseFlowCard[];
  milestones?: PhaseFlowMilestone[];
}

export type ConditionalCrimebrandConditionKind = 'last_moved' | 'in_front_of_bearer';

export interface ConditionalCrimebrandBuffSpan {
  id: string;
  crimebrandId: string;
  crimebrandName: string;
  modifierId: string;
  bearerUnitId: string;
  targetUnitId: string;
  conditionKind: ConditionalCrimebrandConditionKind;
  startF: number;
  endF: number;
  label: string;
  effectSummary: string;
  tooltip: string;
}

export interface TimelineBand {
  id: string;
  kind:
    | 'wave'
    | 'enemy_alive'
    | 'core_expose'
    | 'core_break'
    | 'input_lock'
    | 'cancel_guard'
    | 'field'
    | 'buff';
  startF: number;
  endF: number;
  label: string;
  tooltip: string;
  sourceUnitId?: string;
  targetUnitId?: string;
  crimebrandId?: string;
  buffId?: string;
  buffGroupKey?: string;
  stackAdd?: number;
  stackMax?: number;
  resetStacksOnApply?: boolean;
  stackCount?: number;
  maxStackCount?: number;
  refreshCount?: number;
  isConditionalCrimebrand?: boolean;
  isDebuff?: boolean;
  conditionKind?: ConditionalCrimebrandConditionKind;
  waveId?: string;
  waveOrder?: number;
  waveAdvanceReason?: WaveAdvanceReason;
  waveTheoreticalClearF?: number | null;
  waveEffectiveEndF?: number | null;
  waveLossF?: number | null;
  waveCumulativeLossF?: number | null;
}

export interface TimelinePin {
  id: string;
  abs_f: number;
  sub_f: number;
  kind:
    | 'damage_summary'
    | 'command'
    | 'hit_dmg'
    | 'hit_core'
    | 'hit_mark'
    | 'hit_buff'
    | 'hit_field'
    | 'hit_energy'
    | 'cancel'
    | 'move'
    | 'appear'
    | 'targetable'
    | 'enemy_defeat'
    | 'chief';
  label: string;
  shortLabel?: string;
  tooltip: string;
  commandId?: string;
  commandIds?: string[];
  hitKey?: string;
  sourceUnitId?: string;
  targetEnemyId?: string;
  actionId?: string;
  seq?: number;
  instanceLabel?: string;
  castAbsF?: number;
  delayF?: number;
  effectiveMultiplier?: number;
  estimatedDamage?: number | null;
  hitCount?: number;
  /** DMG サマリピンの表示指標（クラスタリング時のラベル再構築で使用） */
  damageDisplayMode?: DamageDisplayMode;
  /** DMG サマリピンのユニット別寄与内訳（クラスタリング時の代表ユニット・内訳表示用） */
  sourceUnitCounts?: ReadonlyArray<{
    unitId: string;
    unitName: string;
    hitCount: number;
    multiplierSum: number;
  }>;
  /** ズーム連動 DMG クラスタの開始フレーム */
  clusterStartF?: number;
  /** ズーム連動 DMG クラスタの終了フレーム */
  clusterEndF?: number;
  /** クラスタに含まれる独立ダメージフレーム数 */
  clusterFrameCount?: number;
  /** クラスタに含まれる全ダメージ時刻一覧（現在フレームのハイライト追従用） */
  clusterFrames?: ReadonlyArray<{ abs_f: number; sub_f: number }>;
  /** 複数ダメージフレームが 1 ピンへ集約されたクラスタピンか */
  isClustered?: boolean;
  isPeriodicDot?: boolean;
  dotSourceMark?: string;
  dotTickIndex?: number;
  /** リソース不足により不発となったコマンドの控えめなタイムライン装飾フラグ */
  isRejected?: boolean;
  /** 詠唱遅延中の移動によりキャンセルされたコマンドの装飾フラグ */
  isCastCancelled?: boolean;
  pendingVerificationCount?: number;
  pendingVerificationAssumedCount?: number;
  pendingVerificationEstimatedCount?: number;
  pendingVerificationLabels?: string[];
}

export interface PositionedTimelinePin {
  pin: TimelinePin;
  leftPx: number;
  tier: 0 | 1;
  displayText: string;
  showLabel: boolean;
}

export interface TimelineLane {
  id: string;
  unitId: string;
  kind: 'wave' | 'damage_summary' | 'enemy' | 'chief' | 'ally';
  label: string;
  sublabel?: string;
  accentColor: string;
  bands: TimelineBand[];
  pins: TimelinePin[];
}

export interface DamageActionOption {
  casterId: string;
  casterName: string;
  actionId: string;
  actionName: string;
  label: string;
}

export interface FormulaTargetSelection {
  casterId: string;
  actionId: string;
  seq?: number;
  commandId?: string;
  eventId?: string;
  hitKey?: string;
  isAutoHit: boolean;
  baseMultiplierOverride?: number;
  damageTagsOverride?: readonly string[];
  defenseKindOverride?: DefenseKind;
  periodicDot?: Omit<PeriodicDotEvalContext, 'applySnapshot'>;
}

/** 同一フレーム（abs_f）に存在する個別ダメージヒットの切替候補（決定論的順序） */
export interface SameFrameDamageHitOption {
  /** DamageHitRecord.hitId (`${eventId}::${targetEnemyId}`) と一致する一意キー */
  hitKey: string;
  hitId: string;
  eventId: string;
  absF: number;
  subF: number;
  priority: number;
  seqOrder: number;
  commandId: string;
  unitId: string;
  unitName: string;
  unitColor: string;
  actionId: string;
  actionName: string;
  compactActionName: string;
  seq: number;
  instanceLabel?: string;
  targetEnemyId: string;
  targetEnemyName: string;
  routedTargetEnemyId?: string;
  routedTargetEnemyName?: string;
  effectiveMultiplier: number;
  estimatedDamage: number | null;
  mode: DamageBreakdown['mode'];
  isCoreBrokenAtHit: boolean;
  isPeriodicDot: boolean;
  dotTickIndex?: number;
  excludedFromScore: boolean;
  pendingVerificationCount: number;
  /** 元の DamageHitRecord 参照 */
  record: DamageHitRecord;
}

export interface ResolveSameFrameHitSelectionResult {
  /** 当該 abs_f に存在する全ダメージヒット（決定論的順序） */
  hits: readonly SameFrameDamageHitOption[];
  /** 解決された選択中ヒット（該当なし時は null） */
  selectedHit: SameFrameDamageHitOption | null;
  /** 正規化済みの選択ヒットキー（未選択時は null） */
  selectedHitKey: string | null;
  /** 対象敵が複数混在しているか */
  hasMultipleTargets: boolean;
  /** 同一 abs_f 内に複数 sub_f が混在しているか */
  hasMultipleSubFrames: boolean;
  /** 切替ストリップを表示すべきか（2ヒット以上同時発生時のみ true） */
  shouldShowSwitcher: boolean;
}

export interface FormulaHoverFocus {
  bucketId?: string;
  entryLabel?: string;
  sourceUnitId?: string;
}

export interface CausalNodeHoverFocus {
  nodeId: string;
  bucketIds: readonly string[];
  entryLabels: readonly string[];
}

export interface CausalMiniTimelineLayoutInput {
  windowStartF: number;
  windowEndF: number;
  hitAbsF: number;
  activeCount: number;
  nearMissCount: number;
  hasSameFrameNearMiss?: boolean;
  svgWidth?: number;
  uiScale?: number;
}

export interface CausalMiniTimelineLayout {
  svgWidth: number;
  svgHeight: number;
  leftLabelWidth: number;
  plotStartX: number;
  plotEndX: number;
  plotWidth: number;
  rightBadgeX: number;
  rightBadgeWidth: number;
  hitFlagRect: BoardRect;
  tickLabelTopY: number;
  tickLabelBottomY: number;
  rulerY: number;
  primaryLaneY: number;
  laneHeight: number;
  activeLaneYs: number[];
  nearMissDividerY: number | null;
  nearMissLaneYs: number[];
  ticks: number[];
  hitX: number;
  sameFrameNearMissX: number;
  frameToX: (absF: number) => number;
}

export interface UploadedYamlFile {
  name: string;
  content: string;
}

export type BoardTargetingSource = 'click' | 'hotkey_f';

export interface BoardTargetingState {
  actorId: string;
  actionId: string;
  source: BoardTargetingSource;
}

export interface BoardSkillDragState {
  actorId: string;
  actionId: string;
  actionLabel: string;
  actorName: string;
  accentColor: string;
  clientX: number;
  clientY: number;
  hoveredTile: { x: number; y: number } | null;
}
