// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import { useMemo, type PointerEvent as ReactPointerEvent } from 'react';
import { isActionLockedByReforge, type SimulationTimeline } from '../engine/index.ts';
import { useLocale } from '../i18n/LocaleContext.tsx';
import type { ActionSpec } from '../schema/index.ts';
import { inspectActionTargeting } from './chart_editor.ts';
import { useTooltip } from './TooltipLayer.tsx';
import type { BoardTargetingState } from './types.ts';
import {
  getTendencyColor,
  makeCompactActionName,
  resolveActorName,
} from './view_helpers.ts';

export interface BoardActionDockProps {
  sim: SimulationTimeline;
  isEditMode?: boolean;
  activeEditorActorId: string | null;
  onToggleActiveActor: (actorId: string) => void;
  targetingAction: BoardTargetingState | null;
  onStartSkillDrag: (
    e: ReactPointerEvent<HTMLButtonElement>,
    actorId: string,
    actionId: string,
    actionLabel: string,
    actorName: string,
    accentColor: string
  ) => void;
  onActionButtonClick: (actorId: string, actionId: string) => void;
}

export function getSkillCategoryTagKey(category: ActionSpec['category']) {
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

// 盤面下ドック方式（skillPaletteMode === 'dock' 選択時のみ表示）。
// 局長権能は盤面右下の大型丸型オーバーレイボタンへ統一しているため重複表示せず、
// 固定高さレイアウトによりキャラ選択の有無で盤面サイズが変動しない設計とする。
export function BoardActionDock({
  sim,
  isEditMode = true,
  activeEditorActorId,
  onToggleActiveActor,
  targetingAction,
  onStartSkillDrag,
  onActionButtonClick,
}: BoardActionDockProps) {
  const { locale, t, resolveText } = useLocale();
  const tooltip = useTooltip();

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
  const activeRosterEntry = activeEditorActorId
    ? sim.roster.entries.find((e) => e.convict_id === activeEditorActorId)
    : undefined;
  const activeSkills = useMemo(() => {
    if (!activeConvict) return [];
    return activeConvict.actions.filter(
      (action) =>
        action.category !== 'move' &&
        !isActionLockedByReforge(
          activeConvict,
          activeRosterEntry,
          action.id,
          sim.dataset.reforgeExAnchors
        ).locked
    );
  }, [activeConvict, activeRosterEntry, sim.dataset.reforgeExAnchors]);

  const activeActorName = activeEditorActorId
    ? resolveActorName(sim.dataset, activeEditorActorId, locale)
    : '';
  const activeActorColor = getTendencyColor(activeConvict?.tendency);

  if (!isEditMode) {
    return (
      <div
        className="board-action-dock is-view-mode"
        role="region"
        aria-label={t('dock.aria')}
      >
        <span className="dock-guide">{t('dock.viewModeGuide')}</span>
      </div>
    );
  }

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

      {/* 右エリア: アクティブコンビクトの全非移動スキルバー（固定高・横スクロール安全対応） */}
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
            const catLabel = t(getSkillCategoryTagKey(action.category));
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
                onPointerDown={(e) => {
                  if (!targeting.requiresTile) {
                    return;
                  }
                  onStartSkillDrag(
                    e,
                    activeEditorActorId,
                    action.id,
                    fullLabel,
                    activeActorName,
                    activeActorColor
                  );
                }}
                onClick={() => onActionButtonClick(activeEditorActorId, action.id)}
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
    </div>
  );
}
