// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import type { SimulationTimeline } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import {
  resolveEnemyFootprintDims,
  type Convict,
  type EnemyInstance,
} from '../schema/index.ts';
import { getSkillCategoryTagKey } from './BoardActionDock.tsx';
import {
  formatHudNumber,
  getOverlimitBuffBadgeGeometry,
  OVERLIMIT_HUD_VIEWBOX_SIZE,
  type ChiefPotestasHudLayout,
  type ChiefPotestasHudModel,
  type StageMoveHudModel,
} from './board_hud.ts';
import { inspectActionTargeting } from './chart_editor.ts';
import { getStagePaintToolLabelKey, type StagePaintTool } from './stage_editor.ts';
import type { BoardActiveUnitDragState } from './TacticalBoardOverlays.tsx';
import { useTooltip } from './TooltipLayer.tsx';
import type {
  BoardSkillDragState,
  BoardTargetingState,
  BoardUnitPopupPositionResult,
} from './types.ts';
import {
  getTendencyColor,
  makeCompactActionName,
  resolveActionLabel,
  resolveActorName,
} from './view_helpers.ts';

export interface TacticalBoardHudOverlaysProps {
  sim: SimulationTimeline;
  isEditMode: boolean;
  isMobileViewport: boolean;
  isAutoHoldPaused: boolean;
  isPickingTile: boolean;
  pickingTargetLabel?: string;
  onCancelPickTile?: () => void;
  targetingAction: BoardTargetingState | null;
  onCancelTargeting?: () => void;
  stagePaintTool: StagePaintTool;
  onExitStagePaint?: () => void;
  isPickingStageEnemyPos: boolean;
  pickingStageEnemy: EnemyInstance | null;
  onCancelPickStageEnemyPos?: () => void;
  stagePreviewEnemy: EnemyInstance | null;
  isPickingStagePathPoint: boolean;
  onCancelPickStagePathPoint?: () => void;
  isStageBoardModeActive: boolean;
  unitDrag: BoardActiveUnitDragState | null;
  shouldShowUnitSkillPopup: boolean;
  unitSkillPopupPos: BoardUnitPopupPositionResult | null;
  popupRef: RefObject<HTMLDivElement | null>;
  activeEditorActorId: string | null;
  activeConvict: Convict | undefined;
  activePopupSkills: readonly Convict['actions'][number][];
  onDeactivateEditorActor?: () => void;
  onClearSelection: () => void;
  onStartSkillButtonDrag: (
    e: ReactPointerEvent<HTMLButtonElement>,
    actorId: string,
    actionId: string,
    actionLabel: string,
    actorName: string,
    accentColor: string
  ) => void;
  onActionButtonClick: (actorId: string, actionId: string) => void;
  stageMoveHud: StageMoveHudModel;
  stageMoveTipLines: readonly string[];
  showPotestasOrb: boolean;
  activePotestas: SimulationTimeline['dataset']['chiefPotestas'][string] | undefined;
  chiefPotestasHud: ChiefPotestasHudModel | null;
  chiefPotestasHudLayout: ChiefPotestasHudLayout | null;
}

export function TacticalBoardHudOverlays({
  sim,
  isEditMode,
  isMobileViewport,
  isAutoHoldPaused,
  isPickingTile,
  pickingTargetLabel,
  onCancelPickTile,
  targetingAction,
  onCancelTargeting,
  stagePaintTool,
  onExitStagePaint,
  isPickingStageEnemyPos,
  pickingStageEnemy,
  onCancelPickStageEnemyPos,
  stagePreviewEnemy,
  isPickingStagePathPoint,
  onCancelPickStagePathPoint,
  isStageBoardModeActive,
  unitDrag,
  shouldShowUnitSkillPopup,
  unitSkillPopupPos,
  popupRef,
  activeEditorActorId,
  activeConvict,
  activePopupSkills,
  onDeactivateEditorActor,
  onClearSelection,
  onStartSkillButtonDrag,
  onActionButtonClick,
  stageMoveHud,
  stageMoveTipLines,
  showPotestasOrb,
  activePotestas,
  chiefPotestasHud,
  chiefPotestasHudLayout,
}: TacticalBoardHudOverlaysProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();

  return (
    <>
      {/* オーバーレイ層 1: 上端中央フローティング案内バナー（座標指定 / ターゲティング / ステージペイント / 経路追加 / 操作中ポーズ） */}
      {(isPickingTile ||
        targetingAction !== null ||
        stagePaintTool !== 'none' ||
        isPickingStageEnemyPos ||
        isPickingStagePathPoint ||
        isAutoHoldPaused) && (
        <div className="board-overlay-top" role="status" aria-live="polite">
          {isPickingTile && (
            <div className="board-floating-pill is-pick">
              <span className="badge badge-warning">{t('board.pickBannerTitle')}</span>
              <span className="board-floating-text">
                {t('board.pickBannerDesc', { target: pickingTargetLabel ?? 'command' })}
              </span>
              {onCancelPickTile && (
                <button type="button" className="btn btn-sm" onClick={onCancelPickTile}>
                  {t('board.pickCancelBtn')}
                </button>
              )}
            </div>
          )}

          {!isPickingTile && !targetingAction && stagePaintTool !== 'none' && (
            <div className="board-floating-pill is-stage-paint">
              <span className="badge badge-info">{t('board.stagePaintBannerBadge')}</span>
              <span className="board-floating-text">
                {t('board.stagePaintBannerDesc', {
                  tool: t(getStagePaintToolLabelKey(stagePaintTool)),
                })}
              </span>
              {onExitStagePaint && (
                <button type="button" className="btn btn-sm" onClick={onExitStagePaint}>
                  {t('board.stagePaintExitBtn')}
                </button>
              )}
            </div>
          )}

          {!isPickingTile &&
            !targetingAction &&
            stagePaintTool === 'none' &&
            isPickingStageEnemyPos &&
            pickingStageEnemy && (
              <div className="board-floating-pill is-pick">
                <span className="badge badge-warning">
                  {t('board.stageEnemyPickBannerTitle')}
                </span>
                <span className="board-floating-text">
                  {t('board.stageEnemyPickBannerDesc', {
                    name: resolveText(pickingStageEnemy.name, pickingStageEnemy.instance_id),
                    size: `${resolveEnemyFootprintDims(pickingStageEnemy).w}×${resolveEnemyFootprintDims(pickingStageEnemy).h}`,
                  })}
                </span>
                {onCancelPickStageEnemyPos && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onCancelPickStageEnemyPos}
                  >
                    {t('board.pickCancelBtn')}
                  </button>
                )}
              </div>
            )}

          {!isPickingTile &&
            !targetingAction &&
            stagePaintTool === 'none' &&
            !isPickingStageEnemyPos &&
            isPickingStagePathPoint &&
            stagePreviewEnemy && (
              <div className="board-floating-pill is-stage-paint">
                <span className="badge badge-info">
                  {t('board.stagePathPickBannerTitle')}
                </span>
                <span className="board-floating-text">
                  {t('board.stagePathPickBannerDesc', {
                    name: resolveText(stagePreviewEnemy.name, stagePreviewEnemy.instance_id),
                    count: stagePreviewEnemy.path.length,
                  })}
                </span>
                {onCancelPickStagePathPoint && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onCancelPickStagePathPoint}
                  >
                    {t('board.stagePaintExitBtn')}
                  </button>
                )}
              </div>
            )}

          {!isPickingTile && targetingAction && (
            <div
              className={`board-floating-pill${
                targetingAction.source === 'hotkey_f' ? ' is-hotkey-f' : ' is-targeting'
              }`}
            >
              <span className="badge badge-warning">
                {targetingAction.source === 'hotkey_f' ? '★ F' : '⌖'}{' '}
                {t('board.targetingBannerTitle')}
              </span>
              <span className="board-floating-text">
                {targetingAction.source === 'hotkey_f'
                  ? t('board.targetingBannerFHint')
                  : t('board.targetingBannerDesc', {
                      actor: resolveActorName(sim.dataset, targetingAction.actorId, locale),
                      action: resolveActionLabel(
                        sim.dataset,
                        targetingAction.actorId,
                        targetingAction.actionId,
                        locale
                      ),
                    })}
              </span>
              {isAutoHoldPaused && (
                <span className="badge board-autohold-badge">
                  ❚❚ {t('board.autoHoldBadge')}
                </span>
              )}
              {onCancelTargeting && (
                <button type="button" className="btn btn-sm" onClick={onCancelTargeting}>
                  {t('board.targetingCancelBtn')}
                </button>
              )}
            </div>
          )}

          {!isPickingTile &&
            !targetingAction &&
            stagePaintTool === 'none' &&
            !isPickingStageEnemyPos &&
            !isPickingStagePathPoint &&
            isAutoHoldPaused && (
              <div
                className="board-floating-pill is-autohold"
                {...tooltip.bind(
                  {
                    title: t('board.autoHoldTipTitle'),
                    lines: [t('board.autoHoldTipLine')],
                    accent: 'amber',
                  },
                  { includeFocus: false }
                )}
              >
                <span className="board-autohold-dot" aria-hidden="true" />
                <span>❚❚ {t('board.autoHoldBadge')}</span>
              </div>
            )}
        </div>
      )}

      {/* オーバーレイ層 2: キャラ横スキルポップアップ（popup 方式・既定、ドラッグ／ターゲティング中は即非表示） */}
      {shouldShowUnitSkillPopup &&
        unitSkillPopupPos &&
        activeEditorActorId &&
        activeConvict && (
          <div
            ref={popupRef}
            className={`board-unit-skill-popup place-${unitSkillPopupPos.placement}`}
            role="dialog"
            aria-label={t('board.popupAria', {
              name: resolveActorName(sim.dataset, activeEditorActorId, locale),
            })}
            style={{
              left: `${unitSkillPopupPos.left}px`,
              top: `${unitSkillPopupPos.top}px`,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="board-unit-popup-head">
              <span className="board-unit-popup-actor">
                <span
                  className="dock-actor-dot"
                  style={{ background: getTendencyColor(activeConvict.tendency) }}
                />
                <strong>{resolveActorName(sim.dataset, activeEditorActorId, locale)}</strong>
              </span>
              <button
                type="button"
                className="board-unit-popup-close"
                aria-label={t('board.popupCloseAria')}
                onClick={() => (onDeactivateEditorActor ?? onClearSelection)()}
                {...tooltip.bind({
                  title: t('board.popupCloseTip'),
                  accent: 'cyan',
                })}
              >
                ×
              </button>
            </div>
            <div className="board-unit-popup-list">
              {activePopupSkills.length === 0 ? (
                <span className="dock-guide">{t('dock.noSkills')}</span>
              ) : (
                activePopupSkills.map((action) => {
                  const actorName = resolveActorName(sim.dataset, activeEditorActorId, locale);
                  const actorColor = getTendencyColor(activeConvict.tendency);
                  const fullLabel = resolveText(action.name, action.id);
                  const shortLabel = makeCompactActionName(fullLabel);
                  const targeting = inspectActionTargeting(
                    sim.dataset,
                    activeEditorActorId,
                    action.id
                  );
                  const catLabel = t(getSkillCategoryTagKey(action.category));
                  const hintLine = targeting.requiresTile
                    ? t('dock.skillTargetHint')
                    : t('dock.skillInstantHint');
                  const noteText = resolveText(action.notes);

                  return (
                    <button
                      key={action.id}
                      type="button"
                      className={`board-popup-skill-btn cat-${action.category}`}
                      onPointerDown={(e) => {
                        if (!targeting.requiresTile) {
                          return;
                        }
                        onStartSkillButtonDrag(
                          e,
                          activeEditorActorId,
                          action.id,
                          fullLabel,
                          actorName,
                          actorColor
                        );
                      }}
                      onClick={() => onActionButtonClick(activeEditorActorId, action.id)}
                      {...tooltip.bind({
                        title: `${actorName} — ${fullLabel}`,
                        badge: catLabel,
                        lines: [hintLine, ...(noteText ? [noteText] : [])],
                        accent: action.category === 'switch' ? 'violet' : 'cyan',
                      })}
                    >
                      <span className="dock-skill-cat">{catLabel}</span>
                      <span className="board-popup-skill-name">{shortLabel}</span>
                      <span className="dock-skill-mode" aria-hidden="true">
                        {targeting.requiresTile ? '⌖' : '⚡'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

      {/* オーバーレイ層 2.5: モバイル専用・残移動回数＆移動制限コンパクトピル（ヘッダ非表示環境でも 0px シフトで常時視認） */}
      {isMobileViewport && (stageMoveHud.hasMoveLimit || stageMoveHud.hasRestriction) && (
        <div className="board-mobile-move-hud">
          {stageMoveHud.hasMoveLimit &&
            stageMoveHud.remainingMoves !== null &&
            stageMoveHud.maxMoves !== null && (
              <span
                className={`badge board-move-badge${
                  stageMoveHud.isExhausted
                    ? ' is-exhausted'
                    : stageMoveHud.isLow
                      ? ' is-low'
                      : ' is-normal'
                }`}
                {...tooltip.bind(
                  {
                    title: t('board.moveBadgeTipTitle'),
                    badge: `${stageMoveHud.remainingMoves} / ${stageMoveHud.maxMoves}`,
                    lines: [...stageMoveTipLines],
                    accent: stageMoveHud.isExhausted
                      ? 'dmg'
                      : stageMoveHud.isLow
                        ? 'amber'
                        : 'cyan',
                  },
                  { includeFocus: false }
                )}
              >
                <svg
                  className="board-move-icon"
                  viewBox="0 0 16 16"
                  width="11"
                  height="11"
                  aria-hidden="true"
                >
                  <path
                    d="M3 5h8.5M9.5 2.5L12 5l-2.5 2.5M13 11H4.5M6.5 8.5L4 11l2.5 2.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>
                  {stageMoveHud.remainingMoves}/{stageMoveHud.maxMoves}
                </span>
              </span>
            )}
          {stageMoveHud.hasRestriction &&
            stageMoveHud.restrictionShortLabel &&
            stageMoveHud.restrictionAnchorLabel && (
              <span
                className="badge board-move-restrict-badge"
                {...tooltip.bind(
                  {
                    title: t('board.moveRestrictTipTitle'),
                    badge: stageMoveHud.restrictionShortLabel,
                    lines: [
                      t('board.moveRestrictTipArea', {
                        area:
                          stageMoveHud.restrictionAreaLabel ?? stageMoveHud.restrictionShortLabel,
                      }),
                      t('board.moveRestrictTipAnchor', {
                        anchor: stageMoveHud.restrictionAnchorLabel,
                      }),
                      t('board.moveRestrictTipDesc'),
                    ],
                    accent: 'amber',
                  },
                  { includeFocus: false }
                )}
              >
                <span aria-hidden="true">◇</span>
                <span>{stageMoveHud.restrictionShortLabel}</span>
              </span>
            )}
        </div>
      )}

      {/* オーバーレイ層 3: 盤面右下寄り・大型丸型局長権能 HUD（閲覧・編集モード共通常時表示／0px シフト・通常＆限界突破の 2 モード自動切替） */}
      {showPotestasOrb && activePotestas && chiefPotestasHud && (
        <div
          className={`board-potestas-orb-wrap${isEditMode ? ' is-edit-mode' : ' is-view-mode'}${
            isMobileViewport ? ' is-mobile-compact' : ''
          }${
            unitDrag ||
            isStageBoardModeActive ||
            isPickingTile ||
            (targetingAction && targetingAction.actorId !== 'chief')
              ? ' is-board-passthrough'
              : ''
          }`}
          style={
            chiefPotestasHudLayout
              ? ({
                  left: `${chiefPotestasHudLayout.left}px`,
                  top: `${chiefPotestasHudLayout.top}px`,
                  width: `${chiefPotestasHudLayout.width}px`,
                  right: 'auto',
                  bottom: 'auto',
                  '--potestas-hud-scale': String(chiefPotestasHudLayout.hudScale),
                } as CSSProperties)
              : undefined
          }
        >
          {(() => {
            const chiefName = resolveActorName(sim.dataset, 'chief', locale);
            const potName = chiefPotestasHud.fullName;
            const potNotes = resolveText(activePotestas.notes ?? activePotestas.description);
            const potInfo = inspectActionTargeting(sim.dataset, 'chief', activePotestas.id);
            const isTargetingPotestas =
              isEditMode &&
              targetingAction?.actorId === 'chief' &&
              targetingAction?.actionId === activePotestas.id;
            const isHotkeyHeld = isTargetingPotestas && targetingAction?.source === 'hotkey_f';
            const isOverlimit = chiefPotestasHud.mode === 'overlimit';
            const ol = chiefPotestasHud.overlimit;

            const potTooltipLines: string[] = [
              t('board.potestasHudEgLine', {
                current: formatHudNumber(chiefPotestasHud.currentEnergy),
                max: chiefPotestasHud.maxEnergy,
                cost: chiefPotestasHud.energyCost,
              }),
            ];
            if (ol) {
              potTooltipLines.push(
                t('board.potestasHudOverlimitPoolLine', {
                  gauge: formatHudNumber(ol.gaugeValue),
                  total: formatHudNumber(ol.totalGained),
                  conversions: ol.conversions,
                })
              );
              if (ol.isEnergyCapReached) {
                potTooltipLines.push(
                  t('board.potestasHudOverlimitCapLine', {
                    max: chiefPotestasHud.maxEnergy,
                  })
                );
              }
              if (ol.isBuffActive) {
                potTooltipLines.push(
                  t('board.potestasHudOverlimitBuffLine', {
                    stacks: ol.buffStacks,
                    maxStacks: ol.buffMaxStacks,
                    atkPct: ol.buffStacks * 4,
                    remF: ol.buffRemainingF,
                    sec: (ol.buffRemainingF / Math.max(1, sim.fps)).toFixed(1),
                  })
                );
              } else {
                potTooltipLines.push(
                  t('board.potestasHudOverlimitBuffNone', {
                    maxStacks: ol.buffMaxStacks,
                  })
                );
              }
            }
            if (potNotes) {
              potTooltipLines.push(potNotes);
            }
            if (isEditMode) {
              potTooltipLines.push(
                potInfo.requiresTile
                  ? t('board.potestasOrbHintTarget')
                  : t('board.potestasOrbHintInstant'),
                t('board.potestasOrbChangeHint')
              );
            } else {
              potTooltipLines.push(t('board.potestasHudViewHint'));
            }

            // 左上〜真上の限界突破部分弧アーク＆右下【深層狂瞳】バッジの純粋ジオメトリ参照
            const olArc = ol?.arc ?? null;
            const buffGeo = getOverlimitBuffBadgeGeometry();
            const buffOffset = ol
              ? buffGeo.ringCircumference * (1 - ol.buffRemainingRatio)
              : buffGeo.ringCircumference;

            return (
              <div className={`board-potestas-hud${isOverlimit ? ' is-overlimit' : ' is-standard'}`}>
                <button
                  type="button"
                  className={`board-potestas-orb${isOverlimit ? ' is-overlimit' : ''}${
                    isEditMode ? ' is-editable' : ' is-readonly'
                  }${!chiefPotestasHud.canAfford ? ' is-insufficient' : ''}${
                    isTargetingPotestas ? ' is-targeting' : ''
                  }${isHotkeyHeld ? ' is-hotkey-held' : ''}`}
                  aria-pressed={isEditMode ? isTargetingPotestas : undefined}
                  aria-label={
                    isEditMode
                      ? t('board.potestasOrbAria', { name: potName })
                      : t('board.potestasHudViewAria', {
                          name: potName,
                          current: formatHudNumber(chiefPotestasHud.currentEnergy),
                          max: chiefPotestasHud.maxEnergy,
                        })
                  }
                  onPointerDown={(e) => {
                    if (!isEditMode) return;
                    onStartSkillButtonDrag(
                      e,
                      'chief',
                      activePotestas.id,
                      potName,
                      chiefName,
                      isOverlimit ? '#f87171' : '#fbbf24'
                    );
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!isEditMode) return;
                    onActionButtonClick('chief', activePotestas.id);
                  }}
                  {...tooltip.bind({
                    title: `${chiefName}「${potName}」`,
                    badge: isEditMode
                      ? 'F'
                      : `${formatHudNumber(chiefPotestasHud.currentEnergy)}/${chiefPotestasHud.maxEnergy}`,
                    lines: potTooltipLines,
                    accent: isOverlimit ? 'dmg' : 'amber',
                  })}
                >
                  {/* 左上部分弧（8時→12時）＆右下赤丸バフ SVG オーバーレイ（限界突破モード専用・幾何学的非交差） */}
                  {isOverlimit && ol && olArc && (
                    <svg
                      className="board-potestas-overlimit-svg"
                      viewBox={`0 0 ${OVERLIMIT_HUD_VIEWBOX_SIZE} ${OVERLIMIT_HUD_VIEWBOX_SIZE}`}
                      aria-hidden="true"
                    >
                      <defs>
                        <linearGradient
                          id="overlimit-arc-grad"
                          gradientUnits="userSpaceOnUse"
                          x1={olArc.startPoint.x.toFixed(2)}
                          y1={olArc.startPoint.y.toFixed(2)}
                          x2={olArc.endPoint.x.toFixed(2)}
                          y2={olArc.endPoint.y.toFixed(2)}
                        >
                          {ol.isEnergyCapReached ? (
                            <>
                              <stop offset="0%" stopColor="#f97316" />
                              <stop offset="55%" stopColor="#fbbf24" />
                              <stop offset="100%" stopColor="#fef08a" />
                            </>
                          ) : (
                            <>
                              <stop offset="0%" stopColor="#dc2626" />
                              <stop offset="48%" stopColor="#ef4444" />
                              <stop offset="82%" stopColor="#f97316" />
                              <stop offset="100%" stopColor="#fbbf24" />
                            </>
                          )}
                        </linearGradient>
                      </defs>
                      {/* 0..100 部分弧ベース（暗色ベゼル＋半透明ダークトラックで始点〜終点レールを明示） */}
                      <path
                        d={olArc.trackPath}
                        fill="none"
                        stroke="rgba(9, 13, 22, 0.9)"
                        strokeWidth="9.2"
                        strokeLinecap="round"
                      />
                      <path
                        d={olArc.trackPath}
                        fill="none"
                        stroke="rgba(127, 29, 29, 0.54)"
                        strokeWidth="6.4"
                        strokeLinecap="round"
                      />
                      {/* 始点（0%・8時方向）と終点（100%・12時方向）の極小アンカー目盛り */}
                      <circle
                        cx={olArc.startPoint.x}
                        cy={olArc.startPoint.y}
                        r="1.6"
                        fill="rgba(254, 202, 202, 0.55)"
                      />
                      <circle
                        cx={olArc.endPoint.x}
                        cy={olArc.endPoint.y}
                        r="1.6"
                        fill="rgba(254, 240, 138, 0.65)"
                      />
                      {/* 0..100 部分弧進捗（発光ベース＋赤〜橙グラデーション本体＋先端ハイライト） */}
                      {olArc.progressPath && (
                        <>
                          <path
                            d={olArc.progressPath}
                            fill="none"
                            stroke={
                              ol.isEnergyCapReached
                                ? 'rgba(251, 191, 36, 0.42)'
                                : 'rgba(248, 113, 113, 0.44)'
                            }
                            strokeWidth="10.2"
                            strokeLinecap="round"
                          />
                          <path
                            d={olArc.progressPath}
                            fill="none"
                            stroke="url(#overlimit-arc-grad)"
                            strokeWidth="6.2"
                            strokeLinecap="round"
                          />
                          <circle
                            cx={olArc.progressEndPoint.x}
                            cy={olArc.progressEndPoint.y}
                            r="2.2"
                            fill={ol.isEnergyCapReached ? '#fef9c3' : '#ffedd5'}
                          />
                        </>
                      )}
                      {/* 右下赤丸バフバッジ＋外周残り時間リング（【深層狂瞳】・4時半方向で部分弧と完全分離） */}
                      <g transform={`translate(${buffGeo.cx.toFixed(2)}, ${buffGeo.cy.toFixed(2)})`}>
                        <circle cx="0" cy="0" r={buffGeo.outerRadius} fill="#090d16" />
                        <circle
                          cx="0"
                          cy="0"
                          r={buffGeo.ringRadius}
                          fill={ol.isBuffActive ? '#b91c1c' : '#1e293b'}
                          stroke={
                            ol.isBuffActive
                              ? 'rgba(254, 202, 202, 0.38)'
                              : 'rgba(148, 163, 184, 0.34)'
                          }
                          strokeWidth="2.6"
                        />
                        {ol.isBuffActive && (
                          <circle
                            cx="0"
                            cy="0"
                            r={buffGeo.ringRadius}
                            fill="none"
                            stroke="#fde047"
                            strokeWidth="2.8"
                            strokeLinecap="round"
                            strokeDasharray={`${buffGeo.ringCircumference.toFixed(2)} ${buffGeo.ringCircumference.toFixed(2)}`}
                            strokeDashoffset={buffOffset.toFixed(2)}
                            transform="rotate(-90)"
                          />
                        )}
                        <text
                          x="0"
                          y="4.8"
                          textAnchor="middle"
                          fontSize="13.5"
                          fontWeight="800"
                          fill={ol.isBuffActive ? '#ffffff' : '#94a3b8'}
                        >
                          {ol.buffStacks}
                        </text>
                      </g>
                    </svg>
                  )}

                  <span className="board-potestas-orb-symbol" aria-hidden="true">
                    {chiefPotestasHud.symbol}
                  </span>
                  <span className="board-potestas-orb-label">{chiefPotestasHud.shortLabel}</span>

                  {isEditMode && (
                    <span className="board-potestas-orb-fkey" aria-hidden="true">
                      F
                    </span>
                  )}
                </button>

                {/* アイコン直下の局長 EG インジケータ（通常権能: ひし形ドット / 限界突破: ◆ 数字） */}
                <div
                  className={`board-potestas-eg-bar${isOverlimit ? ' is-overlimit' : ' is-standard'}`}
                  aria-hidden="true"
                >
                  {isOverlimit && ol ? (
                    <span className="board-potestas-diamond-count">
                      <span className="board-potestas-diamond-glyph">◆</span>
                      <span>{formatHudNumber(chiefPotestasHud.currentEnergy)}</span>
                    </span>
                  ) : (
                    <span className="board-potestas-dots">
                      {chiefPotestasHud.dots.map((dot) => (
                        <span
                          key={dot.index}
                          className={`board-potestas-dot${
                            dot.filled
                              ? ' is-filled'
                              : dot.fillRatio > 0.05
                                ? ' is-partial'
                                : ' is-empty'
                          }`}
                        >
                          {dot.filled ? '◆' : '◇'}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </>
  );
}

export interface TacticalBoardDragGhostProps {
  skillDrag: BoardSkillDragState | null;
}

export function TacticalBoardDragGhost({ skillDrag }: TacticalBoardDragGhostProps) {
  const { t } = useLocale();
  if (!skillDrag) {
    return null;
  }
  return (
    <div
      className="board-skill-drag-ghost"
      style={{
        left: `${skillDrag.clientX + 14}px`,
        top: `${skillDrag.clientY - 14}px`,
        borderColor: skillDrag.accentColor,
      }}
    >
      <span className="board-skill-drag-dot" style={{ background: skillDrag.accentColor }} />
      <strong>
        {skillDrag.actorName}「{skillDrag.actionLabel}」
      </strong>
      <span className="board-skill-drag-coord">
        {skillDrag.hoveredTile
          ? `(${skillDrag.hoveredTile.x}, ${skillDrag.hoveredTile.y})`
          : t('board.dragCancelOutside')}
      </span>
    </div>
  );
}
