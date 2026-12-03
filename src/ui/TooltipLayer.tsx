// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import type { TooltipAnchorRect, TooltipContent, TooltipInput } from './types.ts';
import { computeTooltipPosition, normalizeTooltipContent } from './view_helpers.ts';

export interface TooltipBindOptions {
  // ネスト要素（例: ログ行内のジャンプチップ、敵コマ内のマーク帯）で親ツールチップへの伝播を止める
  stopPropagation?: boolean;
  // キーボードフォーカス時にもツールチップを表示するか（既定: true）
  includeFocus?: boolean;
}

export interface TooltipEventHandlers<T extends Element = Element> {
  onPointerEnter: (e: PointerEvent<T>) => void;
  onPointerMove: (e: PointerEvent<T>) => void;
  onPointerLeave: (e: PointerEvent<T>) => void;
  onFocus?: (e: FocusEvent<T>) => void;
  onBlur?: (e: FocusEvent<T>) => void;
}

export interface TooltipController {
  show: (input: TooltipInput, clientX: number, clientY: number, ownerEl?: Element | null) => void;
  move: (
    clientX: number,
    clientY: number,
    fallbackInput?: TooltipInput,
    ownerEl?: Element | null
  ) => void;
  showForElement: (input: TooltipInput, element: Element) => void;
  hide: (ownerEl?: Element | null) => void;
  hideAll: () => void;
  bind: <T extends Element = Element>(
    input: TooltipInput | null | undefined,
    options?: TooltipBindOptions
  ) => Partial<TooltipEventHandlers<T>>;
}

interface ActiveTooltipState {
  content: TooltipContent;
  pointerX: number;
  pointerY: number;
  anchorRect?: TooltipAnchorRect;
}

const NOOP_CONTROLLER: TooltipController = {
  show: () => {},
  move: () => {},
  showForElement: () => {},
  hide: () => {},
  hideAll: () => {},
  bind: () => ({}),
};

const TooltipContext = createContext<TooltipController>(NOOP_CONTROLLER);

export function useTooltip(): TooltipController {
  return useContext(TooltipContext);
}

function isFocusVisibleSafe(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

export interface TooltipProviderProps {
  children: ReactNode;
}

// アプリ共通の大型ダークテーマ・カスタムツールチップ基盤。
// ルート --ui-scale (100% / 115% / 130%) に比例する rem 基準サイズで即時表示し、
// pointer-events: none とグローバル終了イベント監視によりホバー干渉・ゴースト残留を防止する。
export function TooltipProvider({ children }: TooltipProviderProps) {
  const [activeTooltip, setActiveTooltip] = useState<ActiveTooltipState | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const ownerElRef = useRef<Element | null>(null);
  const activeRef = useRef<ActiveTooltipState | null>(null);
  const lastInputWasKeyboardRef = useRef<boolean>(false);

  const applyPosition = useCallback((state: ActiveTooltipState) => {
    const el = tooltipRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pos = computeTooltipPosition({
      pointerX: state.pointerX,
      pointerY: state.pointerY,
      anchorRect: state.anchorRect,
      tooltipWidth: rect.width,
      tooltipHeight: rect.height,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight,
    });
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    el.style.visibility = 'visible';
  }, []);

  const hideAll = useCallback(() => {
    if (activeRef.current === null && ownerElRef.current === null) {
      return;
    }
    ownerElRef.current = null;
    activeRef.current = null;
    setActiveTooltip(null);
  }, []);

  const hide = useCallback(
    (ownerEl?: Element | null) => {
      // 別要素へ既にホバー所有権が移っている場合は旧要素の leave で消さない
      if (ownerEl !== undefined && ownerEl !== null && ownerElRef.current !== ownerEl) {
        return;
      }
      hideAll();
    },
    [hideAll]
  );

  const show = useCallback(
    (input: TooltipInput, clientX: number, clientY: number, ownerEl?: Element | null) => {
      const content = normalizeTooltipContent(input);
      if (!content.title && (!content.lines || content.lines.length === 0)) {
        hide(ownerEl);
        return;
      }
      const next: ActiveTooltipState = {
        content,
        pointerX: clientX,
        pointerY: clientY,
      };
      ownerElRef.current = ownerEl ?? null;
      activeRef.current = next;
      setActiveTooltip(next);
    },
    [hide]
  );

  const move = useCallback(
    (
      clientX: number,
      clientY: number,
      fallbackInput?: TooltipInput,
      ownerEl?: Element | null
    ) => {
      const current = activeRef.current;
      // 子要素から親要素へ戻った直後など、所有権が外れている場合は即座に再表示してチラつきを防ぐ
      if (!current || (ownerEl && ownerElRef.current !== ownerEl)) {
        if (fallbackInput !== undefined) {
          show(fallbackInput, clientX, clientY, ownerEl);
        }
        return;
      }
      current.pointerX = clientX;
      current.pointerY = clientY;
      current.anchorRect = undefined;
      applyPosition(current);
    },
    [applyPosition, show]
  );

  const showForElement = useCallback(
    (input: TooltipInput, element: Element) => {
      // マウスクリック由来の focus でツールチップが残留しないようキーボード遷移時のみ表示する
      if (!lastInputWasKeyboardRef.current && !isFocusVisibleSafe(element)) {
        return;
      }
      const content = normalizeTooltipContent(input);
      if (!content.title && (!content.lines || content.lines.length === 0)) {
        return;
      }
      const r = element.getBoundingClientRect();
      const next: ActiveTooltipState = {
        content,
        pointerX: r.left + r.width / 2,
        pointerY: r.bottom,
        anchorRect: {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        },
      };
      ownerElRef.current = element;
      activeRef.current = next;
      setActiveTooltip(next);
    },
    []
  );

  const bind = useCallback(
    <T extends Element = Element>(
      input: TooltipInput | null | undefined,
      options?: TooltipBindOptions
    ): Partial<TooltipEventHandlers<T>> => {
      if (!input) {
        return {};
      }
      const stopProp = options?.stopPropagation === true;
      const includeFocus = options?.includeFocus !== false;

      const handlers: Partial<TooltipEventHandlers<T>> = {
        onPointerEnter: (e: PointerEvent<T>) => {
          if (e.pointerType === 'touch') return;
          if (stopProp) e.stopPropagation();
          show(input, e.clientX, e.clientY, e.currentTarget);
        },
        onPointerMove: (e: PointerEvent<T>) => {
          if (e.pointerType === 'touch') return;
          if (stopProp) e.stopPropagation();
          move(e.clientX, e.clientY, input, e.currentTarget);
        },
        onPointerLeave: (e: PointerEvent<T>) => {
          if (stopProp) e.stopPropagation();
          hide(e.currentTarget);
        },
      };

      if (includeFocus) {
        handlers.onFocus = (e: FocusEvent<T>) => {
          if (stopProp) e.stopPropagation();
          showForElement(input, e.currentTarget);
        };
        handlers.onBlur = (e: FocusEvent<T>) => {
          if (stopProp) e.stopPropagation();
          hide(e.currentTarget);
        };
      }

      return handlers;
    },
    [show, move, hide, showForElement]
  );

  // ペイント前に実測サイズで4辺はみ出しゼロ位置へ確定し、初回フレームの飛びを防止する
  useLayoutEffect(() => {
    if (!activeTooltip) return;
    applyPosition(activeTooltip);
  }, [activeTooltip, applyPosition]);

  // スクロール・ホイールズーム・ウィンドウ非アクティブ・Escape・クリック・アンマウント要素残留を確実に閉じる
  useEffect(() => {
    const onGlobalHide = () => {
      hideAll();
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        hideAll();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        hideAll();
        return;
      }
      if (
        e.key === 'Tab' ||
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight'
      ) {
        lastInputWasKeyboardRef.current = true;
      }
    };
    const onPointerDown = () => {
      lastInputWasKeyboardRef.current = false;
      hideAll();
    };
    const onWindowPointerMove = () => {
      if (activeRef.current !== null && ownerElRef.current && !ownerElRef.current.isConnected) {
        hideAll();
      }
    };

    // capture: true によりペイン内の全スクロールコンテナでのスクロール開始も漏れなく捕捉する
    window.addEventListener('scroll', onGlobalHide, true);
    window.addEventListener('wheel', onGlobalHide, { passive: true });
    window.addEventListener('blur', onGlobalHide);
    window.addEventListener('resize', onGlobalHide);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onWindowPointerMove, { passive: true });

    return () => {
      window.removeEventListener('scroll', onGlobalHide, true);
      window.removeEventListener('wheel', onGlobalHide);
      window.removeEventListener('blur', onGlobalHide);
      window.removeEventListener('resize', onGlobalHide);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onWindowPointerMove);
    };
  }, [hideAll]);

  const controller = useMemo<TooltipController>(
    () => ({
      show,
      move,
      showForElement,
      hide,
      hideAll,
      bind,
    }),
    [show, move, showForElement, hide, hideAll, bind]
  );

  const accentClass = activeTooltip?.content.accent
    ? ` accent-${activeTooltip.content.accent}`
    : '';

  return (
    <TooltipContext.Provider value={controller}>
      {children}
      {activeTooltip && (
        <div
          ref={tooltipRef}
          role="tooltip"
          className={`app-tooltip${accentClass}`}
          style={{ left: 0, top: 0, visibility: 'hidden' }}
        >
          <div className="app-tooltip-header">
            {activeTooltip.content.badge && (
              <span className="app-tooltip-badge">{activeTooltip.content.badge}</span>
            )}
            <div className="app-tooltip-title">{activeTooltip.content.title}</div>
          </div>
          {activeTooltip.content.lines && activeTooltip.content.lines.length > 0 && (
            <div className="app-tooltip-body">
              {activeTooltip.content.lines.map((line, idx) => (
                <div key={`${idx}-${line.slice(0, 24)}`} className="app-tooltip-line">
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </TooltipContext.Provider>
  );
}
