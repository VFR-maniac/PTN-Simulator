// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useEffect, useMemo, useRef } from 'react';
import type { SimulationTimeline } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { ActionSpec, GridPos } from '../schema/index.ts';
import { inspectActionTargeting } from './chart_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { BoardSkillDragState, BoardTargetingState } from './types.ts';
import {
  getTendencyColor,
  makeCompactActionName,
  resolveActorName,
} from './view_helpers.ts';

const SKILL_DRAG_THRESHOLD_PX = 3;

export interface BoardActionDockProps {
  sim: SimulationTimeline;
  activeEditorActorId: string | null;
  onToggleActiveActor: (actorId: string) => void;
  activePotestasId: string;
  onSelectPotestas: (potestasId: string) => void;
  targetingAction: BoardTargetingState | null;
  onToggleClickTargeting: (actorId: string, actionId: string) => void;
  onCastSkillOnBoard: (actorId: string, actionId: string, targetPos?: GridPos) => void;
  onBeginLiveHold: () => void;
  onEndLiveHold: () => void;
  onClearTargetingSilent: () => void;
  resolveTileAtClientPoint: (clientX: number, clientY: number) => GridPos | null;
  onSkillDragChange: (drag: BoardSkillDragState | null) => void;
}

function getCategoryTagKey(category: ActionSpec['category']) {
  switch (category) {
    case 'ult':
      return 'dock.catUlt' as const;
    case 'ecb':
      return 'dock.catEcb' as const;
    case 'switch':
      return 'dock.catSwitch' as const;
    case 'normal':
      return 'dock.catNormal' as const;
    default:
      return 'dock.catSkill' as const;
  }
}

export function BoardActionDock({
  sim,
  activeEditorActorId,
  onToggleActiveActor,
  activePotestasId,
  onSelectPotestas,
  targetingAction,
  onToggleClickTargeting,
  onCastSkillOnBoard,
  onBeginLiveHold,
  onEndLiveHold,
  onClearTargetingSilent,
  resolveTileAtClientPoint,
  onSkillDragChange,
}: BoardActionDockProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();
  const suppressNextClickRef = useRef<boolean>(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const rosterActors = useMemo(
    () =>
      sim.roster.entries.map((entry) => {
        const convict = sim.dataset.convicts[entry.convict_id];
        return {
          id: entry.convict_id,
          name: resolveActorName(sim.dataset, entry.convict_id, locale),
          color: getTendencyColor(convict?.tendency),
        };
      }),
    [sim.roster.entries, sim.dataset, locale]
  );

  const activeConvict = activeEditorActorId ? sim.dataset.convicts[activeEditorActorId] : undefined;
  const activeSkills = useMemo(() => {
    if (!activeConvict) return [];
    return activeConvict.actions.filter((action) => action.category !== 'move');
  }, [activeConvict]);

  const potestasList = useMemo(
    () => Object.values(sim.dataset.chiefPotestas),
    [sim.dataset.chiefPotestas]
  );

  const startButtonDrag = (
    e: React.PointerEvent<HTMLButtonElement>,
    actorId: string,
    actionId: string,
    actionLabel: string,
    actorName: string,
    accentColor: string
  ) => {
    if (e.button !== 0) return;

    cleanupDragRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let hasDragged = false;

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      cleanupDragRef.current = null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!hasDragged) {
        if (dist < SKILL_DRAG_THRESHOLD_PX) {
          return;
        }
        hasDragged = true;
        onBeginLiveHold();
        onClearTargetingSilent();
      }
      const hoveredTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
      onSkillDragChange({
        actorId,
        actionId,
        actionLabel,
        actorName,
        accentColor,
        clientX: ev.clientX,
        clientY: ev.clientY,
        hoveredTile,
      });
    };

    const onPointerUp = (ev: PointerEvent) => {
      cleanup();
      if (!hasDragged) {
        return;
      }
      suppressNextClickRef.current = true;
      const dropTile = resolveTileAtClientPoint(ev.clientX, ev.clientY);
      onSkillDragChange(null);
      if (dropTile) {
        if (actorId === 'chief') {
          onSelectPotestas(actionId);
        }
        onCastSkillOnBoard(actorId, actionId, dropTile);
      }
      onEndLiveHold();
    };

    const onCancel = () => {
      cleanup();
      if (hasDragged) {
        suppressNextClickRef.current = true;
        onSkillDragChange(null);
        onEndLiveHold();
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && hasDragged) {
        ev.preventDefault();
        onCancel();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
    cleanupDragRef.current = cleanup;
  };

  const handleActionClick = (actorId: string, actionId: string) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (actorId === 'chief') {
      onSelectPotestas(actionId);
    }
    const info = inspectActionTargeting(sim.dataset, actorId, actionId);
    if (!info.requiresTile) {
      onCastSkillOnBoard(actorId, actionId);
      return;
    }
    onToggleClickTargeting(actorId, actionId);
  };

  const activeActorName = activeEditorActorId
    ? resolveActorName(sim.dataset, activeEditorActorId, locale)
    : '';
  const activeActorColor = getTendencyColor(activeConvict?.tendency);
  const chiefName = resolveActorName(sim.dataset, 'chief', locale);

  return (
    <div className="board-action-dock" role="region" aria-label={t('dock.aria')}>
      {/* 左エリア: コンビクト切替チップ（再タップで解除） */}
      <div className="dock-actors" role="group" aria-label={t('dock.actorsAria')}>
        {rosterActors.map((actor) => {
          const isActive = activeEditorActorId === actor.id;
          return (
            <button
              key={actor.id}
              type="button"
              className={`dock-actor-chip${isActive ? ' is-active' : ''}`}
              aria-pressed={isActive}
              style={
                isActive
                  ? { borderColor: actor.color, boxShadow: `0 0 0 1px ${actor.color}` }
                  : undefined
              }
              onClick={() => onToggleActiveActor(actor.id)}
              {...tooltip.bind({
                title: actor.name,
                lines: [t('dock.actorChipTip')],
                accent: isActive ? 'cyan' : 'emerald',
              })}
            >
              <span className="dock-actor-dot" style={{ background: actor.color }} />
              <span>{actor.name}</span>
            </button>
          );
        })}
      </div>

      {/* 中央エリア: アクティブコンビクトのスキルバー */}
      <div className="dock-skills" role="group" aria-label={t('dock.skillsAria')}>
        {!activeEditorActorId || !activeConvict ? (
          <span className="dock-guide">{t('dock.selectGuide')}</span>
        ) : activeSkills.length === 0 ? (
          <span className="dock-guide">{t('dock.noSkills')}</span>
        ) : (
          activeSkills.map((action) => {
            const fullLabel = resolveText(action.name, action.id);
            const shortLabel = makeCompactActionName(fullLabel);
            const targeting = inspectActionTargeting(sim.dataset, activeEditorActorId, action.id);
            const isTargetingThis =
              targetingAction?.actorId === activeEditorActorId &&
              targetingAction?.actionId === action.id;
            const catLabel = t(getCategoryTagKey(action.category));
            const hintLine = isTargetingThis
              ? t('dock.skillTargetingActive')
              : targeting.requiresTile
                ? t('dock.skillTargetHint')
                : t('dock.skillInstantHint');
            const noteText = resolveText(action.notes);

            return (
              <button
                key={action.id}
                type="button"
                className={`dock-skill-btn cat-${action.category}${
                  isTargetingThis ? ' is-targeting' : ''
                }`}
                aria-pressed={isTargetingThis}
                onPointerDown={(e) =>
                  startButtonDrag(
                    e,
                    activeEditorActorId,
                    action.id,
                    fullLabel,
                    activeActorName,
                    activeActorColor
                  )
                }
                onClick={() => handleActionClick(activeEditorActorId, action.id)}
                {...tooltip.bind({
                  title: `${activeActorName} — ${fullLabel}`,
                  badge: catLabel,
                  lines: [hintLine, ...(noteText ? [noteText] : [])],
                  accent: isTargetingThis
                    ? 'amber'
                    : action.category === 'switch'
                      ? 'violet'
                      : 'cyan',
                })}
              >
                <span className="dock-skill-cat">{catLabel}</span>
                <span className="dock-skill-name">{shortLabel}</span>
                <span className="dock-skill-mode" aria-hidden="true">
                  {targeting.requiresTile ? '⌖' : '⚡'}
                </span>
              </button>
            );
          })
        )}
      </div>

      {/* 右端固定エリア: 局長権能（コンビクト選択状態に関わらず常時発動可能・Fキー対応） */}
      {sim.stage.chief_enabled && potestasList.length > 0 && (
        <div className="dock-potestas" role="group" aria-label={t('dock.potestasAria')}>
          <span className="dock-potestas-heading">★ {t('dock.potestasLabel')}</span>
          {potestasList.length <= 3 ? (
            <div className="dock-potestas-buttons">
              {potestasList.map((pot) => {
                const potName = resolveText(pot.name, pot.id);
                const isSelectedF = activePotestasId === pot.id;
                const isTargetingThis =
                  targetingAction?.actorId === 'chief' && targetingAction?.actionId === pot.id;
                const isHotkeyActive = isTargetingThis && targetingAction?.source === 'hotkey_f';
                const potInfo = inspectActionTargeting(sim.dataset, 'chief', pot.id);
                const potNotes = resolveText(pot.notes);

                return (
                  <button
                    key={pot.id}
                    type="button"
                    className={`dock-potestas-btn${isSelectedF ? ' is-equipped' : ''}${
                      isTargetingThis ? ' is-targeting' : ''
                    }${isHotkeyActive ? ' is-hotkey-held' : ''}`}
                    aria-pressed={isTargetingThis}
                    onPointerDown={(e) =>
                      startButtonDrag(e, 'chief', pot.id, potName, chiefName, '#fbbf24')
                    }
                    onClick={() => handleActionClick('chief', pot.id)}
                    {...tooltip.bind({
                      title: `${chiefName}「${potName}」`,
                      badge: isSelectedF ? 'F' : potInfo.requiresTile ? '⌖' : '⚡',
                      lines: [
                        t('dock.potestasHotkeyHint'),
                        ...(potNotes ? [potNotes] : []),
                      ],
                      accent: 'amber',
                    })}
                  >
                    <span className="dock-potestas-name">{potName}</span>
                    {isSelectedF && <span className="dock-fkey-badge">F</span>}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="dock-potestas-buttons">
              <select
                className="ui-select dock-potestas-select"
                aria-label={t('dock.potestasSelectAria')}
                value={activePotestasId}
                onChange={(e) => onSelectPotestas(e.target.value)}
              >
                {potestasList.map((pot) => (
                  <option key={pot.id} value={pot.id}>
                    {resolveText(pot.name, pot.id)}
                  </option>
                ))}
              </select>
              {(() => {
                const pot = sim.dataset.chiefPotestas[activePotestasId] ?? potestasList[0]!;
                const potName = resolveText(pot.name, pot.id);
                const isTargetingThis =
                  targetingAction?.actorId === 'chief' && targetingAction?.actionId === pot.id;
                return (
                  <button
                    type="button"
                    className={`dock-potestas-btn is-equipped${
                      isTargetingThis ? ' is-targeting' : ''
                    }`}
                    aria-pressed={isTargetingThis}
                    onPointerDown={(e) =>
                      startButtonDrag(e, 'chief', pot.id, potName, chiefName, '#fbbf24')
                    }
                    onClick={() => handleActionClick('chief', pot.id)}
                    {...tooltip.bind({
                      title: `${chiefName}「${potName}」`,
                      badge: 'F',
                      lines: [t('dock.potestasHotkeyHint')],
                      accent: 'amber',
                    })}
                  >
                    <span className="dock-potestas-name">{potName}</span>
                    <span className="dock-fkey-badge">F</span>
                  </button>
                );
              })()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
