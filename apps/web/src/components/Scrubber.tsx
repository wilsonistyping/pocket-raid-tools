import { useEffect, useRef, useState } from 'react';
import { mmssTenths } from '../format.js';

/** Slider step, ms. Arrow keys move by this. */
const STEP_MS = 100;

interface Props {
  startMs: number;
  endMs: number;
  t: number;
  onChange: (t: number) => void;
  /** Play speeds offered inline (e.g. [1, 4]); one speed shows no choice. */
  speeds?: number[];
  /** Bumped by the parent to stop playback (a jump button). */
  stopSeq?: number;
}

/**
 * The review tools' time control: play/pause, a full-width slider with a 44 px hit area and arrow
 * keys, the m:ss.s readout, and an optional inline speed choice. Playback runs on animation frames;
 * the parent owns the time, so only what reads it re-renders.
 */
export function Scrubber({ startMs, endMs, t, onChange, speeds = [1], stopSeq = 0 }: Props) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(speeds[0] ?? 1);
  // The refs mirror the props so a frame reads the latest time and handler.
  const tRef = useRef(t);
  tRef.current = t;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => setPlaying(false), [stopSeq]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let prev = performance.now();
    const tick = (now: number) => {
      const next = Math.min(tRef.current + (now - prev) * speed, endMs);
      prev = now;
      onChangeRef.current(next);
      if (next >= endMs) setPlaying(false);
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, endMs]);

  return (
    <div className="scrub">
      <button
        type="button"
        className="scrub-play"
        aria-label={playing ? 'Pause' : 'Play'}
        onClick={() => {
          if (!playing && t >= endMs) onChange(startMs);
          setPlaying((v) => !v);
        }}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
          {playing ? <path d="M2 1h3v10H2ZM7 1h3v10H7Z" /> : <path d="M2 1l9 5-9 5Z" />}
        </svg>
      </button>
      <input
        className="scrub-range"
        type="range"
        aria-label="Time"
        min={startMs}
        max={endMs}
        step={STEP_MS}
        value={t}
        onChange={(e) => {
          setPlaying(false);
          onChange(Number(e.currentTarget.value));
        }}
      />
      <span className="scrub-t">{mmssTenths(t)}</span>
      {speeds.length > 1 && (
        <div className="seg scrub-speed" role="group" aria-label="Speed">
          {speeds.map((s) => (
            <button
              key={s}
              type="button"
              className={speed === s ? 'is-active' : ''}
              aria-pressed={speed === s}
              onClick={() => setSpeed(s)}
            >
              {s}x
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
