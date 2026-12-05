import React, { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo } from 'react';
import { Keyboard } from 'lucide-react';

interface WheelPickerProps {
  items?: Array<{ value: number; label: string }>;
  selectedValue: number;
  onChange: (value: number) => void;
  label?: string;
  itemHeight?: number;
  visibleCount?: number;
  min?: number;
  max?: number;
}

const CYCLE_COUNT = 7;
const MID_CYCLE = 3;

export const WheelPicker: React.FC<WheelPickerProps> = ({
  items,
  selectedValue,
  onChange,
  label,
  itemHeight = 76,
  visibleCount = 3,
  min = 0,
  max = 59,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isScrollingRef = useRef(false);
  const scrollDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const postAnimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasInitializedScrollRef = useRef(false);
  const hasUserInteractedRef = useRef(false);
  const lastEmittedValueRef = useRef<number>(selectedValue);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Mouse drag-to-roll refs (desktop pointer support)
  const isMouseDraggingRef = useRef(false);
  const mouseDragStartYRef = useRef(0);
  const mouseDragStartScrollTopRef = useRef(0);
  const didMouseDragRef = useRef(false);

  // Live visual center value updated immediately on scroll so whichever number sits in the middle
  // always turns pure white and enlarged in real time while rolling.
  const [activeCenterValue, setActiveCenterValue] = useState<number>(selectedValue);
  const [isTypingMode, setIsTypingMode] = useState(false);
  const [typedInput, setTypedInput] = useState(selectedValue.toString().padStart(2, '0'));
  const inputRef = useRef<HTMLInputElement | null>(null);

  const itemsSignature = items && items.length > 0 ? `${items.length}:${items[0].value}:${items[items.length - 1].value}` : '';

  const effectiveItems = useMemo(() => {
    if (items && items.length > 0) return items;
    const count = Math.max(1, max - min + 1);
    return Array.from({ length: count }, (_, i) => {
      const val = min + i;
      return {
        value: val,
        label: val.toString().padStart(2, '0'),
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsSignature, min, max]);

  const itemCount = effectiveItems.length;

  // Generate cyclical repeated items for seamless infinite wheel rolling
  const repeatedItems = useMemo(() => {
    const list: Array<{
      key: string;
      value: number;
      label: string;
      originalIndex: number;
      globalIndex: number;
    }> = [];

    for (let c = 0; c < CYCLE_COUNT; c++) {
      for (let i = 0; i < itemCount; i++) {
        list.push({
          key: `${c}-${effectiveItems[i].value}`,
          value: effectiveItems[i].value,
          label: effectiveItems[i].label,
          originalIndex: i,
          globalIndex: c * itemCount + i,
        });
      }
    }
    return list;
  }, [effectiveItems, itemCount]);

  // Find index in items for the currently selected value
  const selectedOriginalIndex = useMemo(() => {
    const idx = effectiveItems.findIndex((it) => it.value === selectedValue);
    return idx >= 0 ? idx : 0;
  }, [effectiveItems, selectedValue]);

  const clearProgrammaticGuard = useCallback(() => {
    if (programmaticTimerRef.current) {
      clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
    isProgrammaticScrollRef.current = false;
  }, []);

  // Scroll to a specific global index in the repeated list
  const scrollToGlobalIndex = useCallback(
    (globalIdx: number, smooth = true) => {
      const el = containerRef.current;
      if (!el) return;
      isProgrammaticScrollRef.current = true;
      hasUserInteractedRef.current = false;
      if (programmaticTimerRef.current) {
        clearTimeout(programmaticTimerRef.current);
      }
      const targetScrollTop = globalIdx * itemHeight;

      if (smooth) {
        el.scrollTo({ top: targetScrollTop, behavior: 'smooth' });
      } else {
        el.style.scrollSnapType = 'none';
        el.scrollTop = targetScrollTop;
        requestAnimationFrame(() => {
          if (containerRef.current && !isMouseDraggingRef.current) {
            containerRef.current.style.scrollSnapType = 'y mandatory';
          }
        });
      }

      programmaticTimerRef.current = setTimeout(() => {
        isProgrammaticScrollRef.current = false;
        programmaticTimerRef.current = null;
      }, smooth ? 260 : 80);
    },
    [itemHeight]
  );

  // Sync centered value directly from container scrollTop
  const syncCenterFromScrollTop = useCallback(
    (el: HTMLDivElement) => {
      if (itemCount <= 0 || itemHeight <= 0) return null;
      const scrollTop = el.scrollTop;
      const nearestGlobalIndex = Math.round(scrollTop / itemHeight);
      const wrappedIndex = ((nearestGlobalIndex % itemCount) + itemCount) % itemCount;
      const targetItem = effectiveItems[wrappedIndex];

      if (targetItem) {
        setActiveCenterValue((prev) => (prev !== targetItem.value ? targetItem.value : prev));
        if (targetItem.value !== lastEmittedValueRef.current) {
          lastEmittedValueRef.current = targetItem.value;
          onChangeRef.current(targetItem.value);
        }
      }
      return { nearestGlobalIndex, wrappedIndex, targetItem };
    },
    [effectiveItems, itemCount, itemHeight]
  );

  // Center scroll on selectedValue upon mount or when changed externally (e.g. +5m preset or editing reminder)
  useLayoutEffect(() => {
    if (isTypingMode) return;
    const isInitial = !hasInitializedScrollRef.current;
    const isExternalChange = selectedValue !== lastEmittedValueRef.current;

    if (isInitial || (!isScrollingRef.current && isExternalChange)) {
      hasInitializedScrollRef.current = true;
      hasUserInteractedRef.current = false;
      lastEmittedValueRef.current = selectedValue;
      setActiveCenterValue(selectedValue);
      const targetGlobalIndex = MID_CYCLE * itemCount + selectedOriginalIndex;
      const targetTop = targetGlobalIndex * itemHeight;

      const applySnaplessTop = () => {
        const el = containerRef.current;
        if (!el || isScrollingRef.current || hasUserInteractedRef.current) return;
        isProgrammaticScrollRef.current = true;
        if (programmaticTimerRef.current) {
          clearTimeout(programmaticTimerRef.current);
        }
        el.style.scrollSnapType = 'none';
        el.scrollTop = targetTop;
        programmaticTimerRef.current = setTimeout(() => {
          if (containerRef.current && !isMouseDraggingRef.current) {
            containerRef.current.style.scrollSnapType = 'y mandatory';
          }
          isProgrammaticScrollRef.current = false;
          programmaticTimerRef.current = null;
        }, 80);
      };

      applySnaplessTop();
      const rafId = requestAnimationFrame(() => {
        applySnaplessTop();
      });
      if (postAnimTimerRef.current) {
        clearTimeout(postAnimTimerRef.current);
      }
      postAnimTimerRef.current = setTimeout(() => {
        postAnimTimerRef.current = null;
        applySnaplessTop();
      }, 240);

      return () => {
        cancelAnimationFrame(rafId);
        if (postAnimTimerRef.current) {
          clearTimeout(postAnimTimerRef.current);
          postAnimTimerRef.current = null;
        }
      };
    }
  }, [selectedValue, selectedOriginalIndex, itemCount, itemHeight, isTypingMode]);

  // Listen to native scrollend event so momentum / CSS scroll-snap settling always syncs the center item
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleScrollEnd = () => {
      if (isMouseDraggingRef.current) return;
      if (isProgrammaticScrollRef.current || !hasUserInteractedRef.current) {
        clearProgrammaticGuard();
        isScrollingRef.current = false;
        return;
      }
      clearProgrammaticGuard();
      isScrollingRef.current = false;
      const res = syncCenterFromScrollTop(el);
      if (!res) return;
      if (res.nearestGlobalIndex < 2 * itemCount || res.nearestGlobalIndex >= 5 * itemCount) {
        const normalizedIndex = MID_CYCLE * itemCount + res.wrappedIndex;
        scrollToGlobalIndex(normalizedIndex, false);
      }
    };

    el.addEventListener('scrollend', handleScrollEnd);
    return () => {
      el.removeEventListener('scrollend', handleScrollEnd);
    };
  }, [clearProgrammaticGuard, itemCount, scrollToGlobalIndex, syncCenterFromScrollTop]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (scrollDebounceTimerRef.current) clearTimeout(scrollDebounceTimerRef.current);
      if (programmaticTimerRef.current) clearTimeout(programmaticTimerRef.current);
      if (postAnimTimerRef.current) clearTimeout(postAnimTimerRef.current);
    };
  }, []);

  // Handle typing mode autofocus
  useEffect(() => {
    if (isTypingMode) {
      setTypedInput(selectedValue.toString().padStart(2, '0'));
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        }
      }, 50);
    }
  }, [isTypingMode, selectedValue]);

  const finalizeSnapAndCycle = useCallback(() => {
    isScrollingRef.current = false;
    const currentEl = containerRef.current;
    if (!currentEl) return;

    const res = syncCenterFromScrollTop(currentEl);
    if (!res) return;

    // If user has scrolled far up into cycle 0/1 or far down into cycle 5/6, silently re-center
    if (res.nearestGlobalIndex < 2 * itemCount || res.nearestGlobalIndex >= 5 * itemCount) {
      const normalizedIndex = MID_CYCLE * itemCount + res.wrappedIndex;
      scrollToGlobalIndex(normalizedIndex, false);
    } else {
      const exactTop = res.nearestGlobalIndex * itemHeight;
      if (Math.abs(currentEl.scrollTop - exactTop) > 1) {
        scrollToGlobalIndex(res.nearestGlobalIndex, true);
      }
    }
  }, [itemCount, itemHeight, scrollToGlobalIndex, syncCenterFromScrollTop]);

  // Rolling / scrolling handler with live center value sync & cyclical wrap
  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;

    if (isProgrammaticScrollRef.current || !hasUserInteractedRef.current) {
      return;
    }

    isScrollingRef.current = true;
    if (scrollDebounceTimerRef.current) {
      clearTimeout(scrollDebounceTimerRef.current);
    }

    syncCenterFromScrollTop(el);

    // When scrolling stops, snap to exact item and silently normalize to center cycle if near edges
    scrollDebounceTimerRef.current = setTimeout(() => {
      if (!isMouseDraggingRef.current) {
        finalizeSnapAndCycle();
      }
    }, 115);
  };

  // User touch / wheel interaction immediately yields control back from any smooth scroll animation
  const handleUserInteractionStart = () => {
    hasUserInteractedRef.current = true;
    if (postAnimTimerRef.current) {
      clearTimeout(postAnimTimerRef.current);
      postAnimTimerRef.current = null;
    }
    clearProgrammaticGuard();
    const el = containerRef.current;
    if (el && !isMouseDraggingRef.current) {
      el.style.scrollSnapType = 'y mandatory';
    }
  };

  // Desktop mouse drag-to-roll handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    handleUserInteractionStart();
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = containerRef.current;
    if (!el) return;
    isMouseDraggingRef.current = true;
    didMouseDragRef.current = false;
    mouseDragStartYRef.current = e.clientY;
    mouseDragStartScrollTopRef.current = el.scrollTop;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isMouseDraggingRef.current) return;
    const el = containerRef.current;
    if (!el) return;
    const deltaY = e.clientY - mouseDragStartYRef.current;
    if (!didMouseDragRef.current && Math.abs(deltaY) > 4) {
      didMouseDragRef.current = true;
      el.style.scrollSnapType = 'none';
    }
    if (didMouseDragRef.current) {
      el.scrollTop = mouseDragStartScrollTopRef.current - deltaY;
      syncCenterFromScrollTop(el);
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isMouseDraggingRef.current) return;
    isMouseDraggingRef.current = false;
    const el = containerRef.current;
    if (el) {
      el.style.scrollSnapType = 'y mandatory';
      try {
        if (el.hasPointerCapture(e.pointerId)) {
          el.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
    }
    if (didMouseDragRef.current) {
      finalizeSnapAndCycle();
      setTimeout(() => {
        didMouseDragRef.current = false;
      }, 40);
    }
  };

  // Submit direct typed number
  const handleTypedSubmit = () => {
    const parsed = parseInt(typedInput, 10);
    if (!isNaN(parsed)) {
      const clamped = Math.max(min, Math.min(max, parsed));
      lastEmittedValueRef.current = clamped;
      setActiveCenterValue(clamped);
      onChangeRef.current(clamped);
      const newOrigIdx = effectiveItems.findIndex((it) => it.value === clamped);
      if (newOrigIdx >= 0) {
        const targetGlobalIdx = MID_CYCLE * itemCount + newOrigIdx;
        setTimeout(() => scrollToGlobalIndex(targetGlobalIdx, false), 30);
      }
    }
    setIsTypingMode(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleTypedSubmit();
    } else if (e.key === 'Escape') {
      setIsTypingMode(false);
    }
  };

  const totalHeight = Math.round(itemHeight * visibleCount);
  const paddingY = Math.max(0, Math.round((totalHeight - itemHeight) / 2));
  const selectedFontSize = itemHeight >= 70 ? '36px' : '32px';
  const unselectedFontSize = itemHeight >= 70 ? '16px' : '14px';

  return (
    <div className="flex flex-col items-center select-none w-full px-0 mx-0">
      {/* Header Label and Quick Type Button (only rendered if label is explicitly provided) */}
      {label ? (
        <div className="w-full flex items-center justify-between px-1 mb-1.5">
          <span className="text-xs sm:text-sm font-bold text-stone-200">{label}</span>
          <button
            type="button"
            onClick={() => {
              if (isTypingMode) {
                handleTypedSubmit();
              } else {
                setIsTypingMode(true);
              }
            }}
            className={`p-1 rounded-lg text-xs flex items-center gap-1 transition-all cursor-pointer ${
              isTypingMode
                ? 'bg-teal-500/20 text-teal-300 font-bold border border-teal-500/30'
                : 'text-stone-400 hover:text-stone-200 hover:bg-stone-800'
            }`}
            title="تایپ مستقیم عدد با کیبورد"
          >
            <Keyboard className="w-3.5 h-3.5" />
            <span className="text-[10px] hidden sm:inline">
              {isTypingMode ? 'بستن' : 'تایپ'}
            </span>
          </button>
        </div>
      ) : null}

      {/* Main Wheel Cylinder Area (Always dark cylinder so centered white number stays radiant in every theme) */}
      <div
        onDoubleClick={() => setIsTypingMode(true)}
        className="relative w-full overflow-hidden rounded-2xl border border-teal-500/40 shadow-inner group cursor-grab active:cursor-grabbing"
        style={{ height: totalHeight, backgroundColor: '#090D14' }}
      >
        {/* Quick Keyboard Direct Typing Icon at top corner */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (isTypingMode) {
              handleTypedSubmit();
            } else {
              setIsTypingMode(true);
            }
          }}
          className={`absolute top-1.5 right-1.5 z-20 p-1 rounded-md transition-colors cursor-pointer ${
            isTypingMode ? 'bg-teal-500/30 text-teal-200' : 'text-stone-500 hover:text-teal-300 opacity-60 hover:opacity-100'
          }`}
          title="تایپ مستقیم عدد"
        >
          <Keyboard className="w-3 h-3" />
        </button>

        {/* Top Dim & Fade Gradient over upper row */}
        <div
          className="absolute top-0 inset-x-0 pointer-events-none z-10"
          style={{
            height: paddingY,
            background: 'linear-gradient(to bottom, rgba(9, 13, 20, 0.56) 0%, rgba(9, 13, 20, 0.22) 55%, rgba(9, 13, 20, 0) 100%)',
          }}
        />

        {/* Center Illuminated Magnification Lens Bar */}
        <div
          className="absolute inset-x-0 border-y-[1.5px] border-teal-300/80 bg-gradient-to-b from-teal-400/15 via-teal-300/25 to-teal-400/15 shadow-[inset_0_0_18px_rgba(45,212,191,0.24),0_0_14px_rgba(20,184,166,0.2)] pointer-events-none z-0"
          style={{
            top: paddingY,
            height: itemHeight,
          }}
        />

        {/* Direct typing overlay input: auto-submits on blur or clicking outside */}
        {isTypingMode ? (
          <div
            className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-stone-950/95 backdrop-blur-md p-1"
            style={{ backgroundColor: 'rgba(9, 13, 20, 0.96)' }}
            onClick={handleTypedSubmit}
          >
            <div className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
              <input
                ref={inputRef}
                type="number"
                inputMode="numeric"
                pattern="[0-9]*"
                min={min}
                max={max}
                value={typedInput}
                onChange={(e) => {
                  setTypedInput(e.target.value);
                  const parsed = parseInt(e.target.value, 10);
                  if (!isNaN(parsed) && parsed >= min && parsed <= max) {
                    setActiveCenterValue(parsed);
                    onChange(parsed);
                  }
                }}
                onBlur={handleTypedSubmit}
                onKeyDown={handleKeyDown}
                style={{ color: '#FFFFFF', backgroundColor: '#111827' }}
                className="w-16 text-center py-0.5 text-2xl sm:text-3xl font-mono font-black border-2 border-teal-500 rounded-xl focus:outline-none leading-none shadow-md shadow-teal-500/20"
              />
            </div>
          </div>
        ) : null}

        {/* Scrollable List with Smooth Infinite Looped Rolling */}
        <div
          ref={containerRef}
          onScroll={handleScroll}
          onTouchStart={handleUserInteractionStart}
          onWheel={handleUserInteractionStart}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
          style={{
            height: totalHeight,
            paddingTop: paddingY,
            paddingBottom: paddingY,
            scrollSnapType: 'y mandatory',
          }}
          className="overflow-y-auto no-scrollbar relative w-full touch-pan-y"
        >
          {repeatedItems.map((item) => {
            const isSelected = item.value === activeCenterValue;

            return (
              <div
                key={item.key}
                onClick={() => {
                  if (didMouseDragRef.current) return;
                  lastEmittedValueRef.current = item.value;
                  setActiveCenterValue(item.value);
                  onChangeRef.current(item.value);
                  scrollToGlobalIndex(item.globalIndex, true);
                }}
                style={{
                  height: itemHeight,
                  scrollSnapAlign: 'center',
                  color: isSelected ? '#FFFFFF' : '#CBD5E1',
                  fontSize: isSelected ? selectedFontSize : unselectedFontSize,
                  fontWeight: isSelected ? 900 : 600,
                  opacity: isSelected ? 1 : 0.52,
                  transform: isSelected ? 'scale(1.12)' : 'scale(0.9)',
                  textShadow: isSelected ? '0 0 14px rgba(255, 255, 255, 0.55)' : 'none',
                  transition: 'color 90ms ease-out, opacity 90ms ease-out, transform 110ms ease-out, font-size 110ms ease-out',
                }}
                className="flex items-center justify-center cursor-pointer font-mono tracking-tight leading-none select-none w-full"
              >
                {item.label}
              </div>
            );
          })}
        </div>

        {/* Bottom Dim & Fade Gradient over lower row */}
        <div
          className="absolute bottom-0 inset-x-0 pointer-events-none z-10"
          style={{
            height: paddingY,
            background: 'linear-gradient(to top, rgba(9, 13, 20, 0.56) 0%, rgba(9, 13, 20, 0.22) 55%, rgba(9, 13, 20, 0) 100%)',
          }}
        />
      </div>
    </div>
  );
};
