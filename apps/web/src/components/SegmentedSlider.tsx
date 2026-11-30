import { useLayoutEffect, useRef, useState } from 'react';

/**
 * A two-or-more option segmented control with a thumb that slides between
 * the options.
 *
 * The thumb is positioned from the measured button widths rather than a
 * fixed fraction, because the labels are not the same width ("Month" is
 * wider than "Year") and a 50% thumb would sit off-centre on both.
 *
 * The buttons keep their own `aria-pressed` state, so assistive technology
 * sees the same control it saw before the animation was added.
 */
export function SegmentedSlider<T extends string>({
  options,
  value,
  onChange,
  label,
  className = '',
}: {
  options: { key: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  /** Group label for assistive technology. */
  label: string;
  className?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<{ fill: number; offset: number; track: number }>({
    fill: 1 / Math.max(options.length, 1),
    offset: 0,
    track: 0,
  });

  const index = Math.max(0, options.findIndex((o) => o.key === value));

  // Measure after layout and whenever the labels or the window change: the
  // thumb has to match the real buttons, not an assumption about them.
  useLayoutEffect(() => {
    function measure() {
      const track = trackRef.current;
      if (!track) return;
      const buttons = Array.from(track.querySelectorAll('button'));
      const active = buttons[index];
      if (!active) return;

      // offsetLeft is relative to the nearest positioned ancestor, which is
      // not necessarily the track — measure from the rectangles instead.
      const trackBox = track.getBoundingClientRect();
      const activeBox = active.getBoundingClientRect();
      // The track's content box excludes its 2px padding on each side.
      const inner = track.clientWidth - 4;
      if (inner <= 0) return;

      setGeometry({
        fill: activeBox.width / inner,
        // Left edge of the active button, relative to the content box.
        offset: (activeBox.left - trackBox.left - 2) / inner,
        // Passed through so the CSS percentages resolve against the track.
        track: track.clientWidth,
      });
    }

    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [index, options, value]);

  return (
    <div
      ref={trackRef}
      className={`segmented ${className}`.trim()}
      role="group"
      aria-label={label}
      style={
        {
          '--range-fill': geometry.fill,
          '--range-offset': geometry.offset,
          '--range-track': `${geometry.track}px`,
        } as React.CSSProperties
      }
    >
      <span className="segmented-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          className={o.key === value ? 'is-active' : ''}
          aria-pressed={o.key === value}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
