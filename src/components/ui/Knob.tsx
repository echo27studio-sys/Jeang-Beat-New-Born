import React, { useRef } from 'react';

interface KnobProps {
  value: number;
  min?: number;
  max?: number;
  defaultValue?: number;
  size?: number;
  bipolar?: boolean;
  accentColor?: string;
  label?: string;
  ariaLabel?: string;
  ariaValueText?: string;
  valueDisplay?: string;
  onChange: (value: number) => void;
  title?: string;
}

export const Knob: React.FC<KnobProps> = ({
  value,
  min = 0,
  max = 1,
  defaultValue,
  size = 28,
  bipolar = false,
  accentColor = '#F2B33D',
  label,
  ariaLabel,
  ariaValueText,
  valueDisplay,
  onChange,
  title,
}) => {
  const dragRef = useRef<{ startY: number; startVal: number } | null>(null);
  const span = Math.max(0.0001, max - min);
  const norm = Math.max(0, Math.min(1, (value - min) / span));

  const startAngle = -135;
  const endAngle = 135;
  const angle = startAngle + norm * (endAngle - startAngle);

  const cx = 20;
  const cy = 20;
  const r = 15;

  const polar = (deg: number, radius: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) };
  };

  const describeArc = (a1: number, a2: number) => {
    const start = polar(a1, r);
    const end = polar(a2, r);
    const largeArc = Math.abs(a2 - a1) > 180 ? 1 : 0;
    const sweep = a2 >= a1 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  };

  const arcStart = bipolar ? 0 : startAngle;
  const arcEnd = angle;
  const pointer = polar(angle, 10.5);

  const clampValue = (v: number) => Math.max(min, Math.min(max, v));

  const resetToDefault = () => {
    if (defaultValue !== undefined) {
      onChange(clampValue(defaultValue));
    } else if (bipolar) {
      onChange((min + max) / 2);
    } else {
      onChange(min);
    }
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.focus();
    el.setPointerCapture(e.pointerId);
    dragRef.current = { startY: e.clientY, startVal: value };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const dy = dragRef.current.startY - e.clientY;
    const sensitivity = e.shiftKey ? 360 : 120;
    const delta = (dy / sensitivity) * span;
    onChange(clampValue(dragRef.current.startVal + delta));
  };

  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    resetToDefault();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const fineStep = span * 0.01;
    const coarseStep = span * 0.05;
    const pageStep = span * 0.1;
    const step = e.shiftKey ? fineStep : coarseStep;

    let next: number | null = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      next = clampValue(value + step);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      next = clampValue(value - step);
    } else if (e.key === 'PageUp') {
      next = clampValue(value + pageStep);
    } else if (e.key === 'PageDown') {
      next = clampValue(value - pageStep);
    } else if (e.key === 'Home') {
      next = min;
    } else if (e.key === 'End') {
      next = max;
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      resetToDefault();
      return;
    }

    if (next !== null) {
      e.preventDefault();
      e.stopPropagation();
      onChange(next);
    }
  };

  const computedAriaLabel = ariaLabel ?? label ?? title ?? 'Control';
  const computedValueText =
    ariaValueText ??
    valueDisplay ??
    (bipolar
      ? value === 0
        ? 'Center'
        : `${Math.round(Math.abs(value) * 100)}% ${value < 0 ? 'Left' : 'Right'}`
      : `${Math.round(norm * 100)}%`);

  return (
    <div
      className="inline-flex flex-col items-center gap-0.5 select-none shrink-0"
      title={title ?? (label ? `${label}: ${valueDisplay ?? computedValueText}` : computedAriaLabel)}
    >
      <div
        role="slider"
        tabIndex={0}
        aria-label={computedAriaLabel}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(3))}
        aria-valuetext={computedValueText}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        style={{ width: size, height: size }}
        className="cursor-ns-resize touch-none rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F2B33D] focus-visible:ring-offset-1 focus-visible:ring-offset-[#14171D] transition-transform active:scale-95"
      >
        <svg viewBox="0 0 40 40" className="w-full h-full overflow-visible" aria-hidden="true">
          {/* Background track arc */}
          <path
            d={describeArc(startAngle, endAngle)}
            fill="none"
            stroke="#2E3342"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          {/* Value arc */}
          {Math.abs(arcEnd - arcStart) > 1 && (
            <path
              d={describeArc(arcStart, arcEnd)}
              fill="none"
              stroke={accentColor}
              strokeWidth="3.2"
              strokeLinecap="round"
            />
          )}
          {/* Inner hardware cap */}
          <circle
            cx={cx}
            cy={cy}
            r="11"
            fill="#1D212C"
            stroke="#353B4C"
            strokeWidth="1.2"
          />
          {/* Indicator notch */}
          <line
            x1={cx}
            y1={cy}
            x2={pointer.x}
            y2={pointer.y}
            stroke="#E8EAF0"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      </div>
      {label && (
        <span className="text-[10px] leading-none text-[#9AA1B2] whitespace-nowrap">
          {label}
        </span>
      )}
      {valueDisplay && (
        <span className="text-[10px] leading-none font-mono tabular-nums text-[#E8EAF0]/80 whitespace-nowrap">
          {valueDisplay}
        </span>
      )}
    </div>
  );
};
