import { useCallback, useEffect, useRef, type ButtonHTMLAttributes, type MouseEvent, type PointerEvent, type ReactNode } from "react";

const LONG_PRESS_MS = 450;
const MOVE_TOLERANCE_PX = 10;

interface HoldButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "onContextMenu" | "type"> {
  children: ReactNode;
  /** Normal tap/click behaviour (selection, toggling, etc.). */
  onPress?: () => void;
  /** Fires after holding the button for ~450 ms without moving; the follow-up click is suppressed. */
  onLongPress?: () => void;
}

/**
 * A button where a tap selects/activates and a long press opens a secondary view (e.g. the
 * full card) without triggering the tap action. Works with touch, pen and mouse.
 */
export default function HoldButton({ children, onPress, onLongPress, disabled, ...rest }: HoldButtonProps) {
  const timerRef = useRef<number | null>(null);
  const firedRef = useRef(false);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const pressRef = useRef(onPress);
  const longPressRef = useRef(onLongPress);
  pressRef.current = onPress;
  longPressRef.current = onLongPress;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);
  useEffect(() => clearTimer, [clearTimer]);

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // Reset any stale "long press fired" flag from a previous gesture that never produced a click.
    firedRef.current = false;
    clearTimer();
    const longPress = longPressRef.current;
    if (!longPress) return;
    originRef.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture isn't available in some older browsers; movement tolerance still works.
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      firedRef.current = true;
      longPress();
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!originRef.current || timerRef.current === null) return;
    const dx = e.clientX - originRef.current.x;
    const dy = e.clientY - originRef.current.y;
    if (Math.hypot(dx, dy) > MOVE_TOLERANCE_PX) clearTimer();
  };

  const endPress = () => {
    clearTimer();
    originRef.current = null;
  };

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (firedRef.current) {
      firedRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    pressRef.current?.();
  };

  const handleContextMenu = (e: MouseEvent<HTMLButtonElement>) => {
    if (longPressRef.current) e.preventDefault();
  };

  return (
    <button
      type="button"
      disabled={disabled}
      {...rest}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPress}
      onPointerCancel={endPress}
      onPointerLeave={endPress}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      {children}
    </button>
  );
}
