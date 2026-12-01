import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../../audio/audioEngine';

interface StereoMeterProps {
  trackIndex: number;
  height?: number;
  width?: number;
  ariaLabel?: string;
}

export const StereoMeter: React.FC<StereoMeterProps> = ({
  trackIndex,
  height = 128,
  width = 14,
  ariaLabel = 'Stereo channel level meter',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const leftMeterRef = useRef<HTMLSpanElement | null>(null);
  const rightMeterRef = useRef<HTMLSpanElement | null>(null);
  const peakHoldRef = useRef({ l: 0, r: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastAccessibleUpdate = 0;
    let lastDraw = 0;
    let lastPeakUpdate = 0;
    const dpr = window.devicePixelRatio || 1;
    const w = width * dpr;
    const h = height * dpr;
    canvas.width = w;
    canvas.height = h;
    const meterGradient = ctx.createLinearGradient(0, h, 0, 0);
    meterGradient.addColorStop(0, '#3DD6C6');
    meterGradient.addColorStop(0.62, '#4CD964');
    meterGradient.addColorStop(0.84, '#F2B33D');
    meterGradient.addColorStop(1, '#E5484D');

    const draw = (frameTime: number) => {
      if (frameTime - lastDraw < 33) {
        rafId = requestAnimationFrame(draw);
        return;
      }
      const peakDecay = Math.pow(0.96, (frameTime - lastPeakUpdate) / 16.67);
      lastDraw = frameTime;
      lastPeakUpdate = frameTime;
      const { left, right } = audioEngine.getTrackMeter(trackIndex);
      const lNorm = Math.min(1, Math.pow(left, 0.65));
      const rNorm = Math.min(1, Math.pow(right, 0.65));

      const now = performance.now();
      if (now - lastAccessibleUpdate >= 500) {
        const leftPercent = Math.round(lNorm * 100);
        const rightPercent = Math.round(rNorm * 100);
        leftMeterRef.current?.setAttribute('aria-valuenow', String(leftPercent));
        leftMeterRef.current?.setAttribute('aria-valuetext', `Left channel ${leftPercent}%`);
        rightMeterRef.current?.setAttribute('aria-valuenow', String(rightPercent));
        rightMeterRef.current?.setAttribute('aria-valuetext', `Right channel ${rightPercent}%`);
        lastAccessibleUpdate = now;
      }

      peakHoldRef.current.l = Math.max(lNorm, peakHoldRef.current.l * peakDecay);
      peakHoldRef.current.r = Math.max(rNorm, peakHoldRef.current.r * peakDecay);

      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#0F1115';
      ctx.fillRect(0, 0, w, h);

      const barW = Math.floor((w - 3 * dpr) / 2);
      const drawBar = (x: number, level: number, hold: number) => {
        const fillH = Math.round(level * h);
        ctx.fillStyle = meterGradient;
        ctx.fillRect(x, h - fillH, barW, fillH);

        // Segment grooves
        ctx.fillStyle = 'rgba(15, 17, 21, 0.55)';
        const step = 4 * dpr;
        for (let y = 0; y < h; y += step) {
          ctx.fillRect(x, y, barW, 1 * dpr);
        }

        // Peak hold bar
        if (hold > 0.03) {
          const py = Math.max(0, h - Math.round(hold * h));
          ctx.fillStyle = hold > 0.9 ? '#E5484D' : '#F2B33D';
          ctx.fillRect(x, py, barW, 2 * dpr);
        }
      };

      drawBar(dpr, lNorm, peakHoldRef.current.l);
      drawBar(dpr * 2 + barW, rNorm, peakHoldRef.current.r);

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [height, trackIndex, width]);

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{ width, height }}
        className="rounded-sm border border-[#2E3342]/80 bg-[#0F1115] shrink-0"
      />
      <span
        className="sr-only"
        role="meter"
        aria-label={`${ariaLabel}, left channel`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        aria-valuetext="Left channel 0%"
        ref={leftMeterRef}
      />
      <span
        className="sr-only"
        role="meter"
        aria-label={`${ariaLabel}, right channel`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        aria-valuetext="Right channel 0%"
        ref={rightMeterRef}
      />
    </>
  );
};
