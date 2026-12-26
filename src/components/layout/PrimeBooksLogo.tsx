import React from 'react';
import { motion } from 'motion/react';

export interface PrimeBooksLogoProps {
  /** Render immediately in final resting state when the user prefers reduced motion. */
  reducedMotion?: boolean;
  /** Optional wrapper class name. */
  className?: string;
}

const TEAL = '#07414C';
const TEAL_LIGHT = '#0B5361';
const AMBER = '#EE9800';
const AMBER_DEEP = '#D98200';
const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
const EASE_DRAW: [number, number, number, number] = [0.22, 1, 0.36, 1];

const LEDGER_LINES = [
  'M 122 86 C 145 81, 168 83, 186 91',
  'M 120 103 C 143 98, 166 100, 184 108',
  'M 118 120 C 141 115, 164 117, 182 125',
  'M 116 137 C 139 132, 162 134, 180 142',
];

const CHART_BARS = [
  { x: 229, y: 120, width: 10, height: 21, delay: 0.92 },
  { x: 244, y: 112, width: 10, height: 29, delay: 1.0 },
  { x: 259, y: 102, width: 10, height: 39, delay: 1.08 },
  { x: 274, y: 91, width: 10, height: 50, delay: 1.16 },
];

const PRIME_PREFIX = 'Pr';
const PRIME_SUFFIX = 'me';
const BOOKS_TEXT = 'Books';

/**
 * Animated PrimeBooks brand lockup reproducing the uploaded logo reveal:
 * 1. Open book pages unfold from the central spine (teal left, amber right).
 * 2. Outer amber cradle and sweeping deep-teal crescent arc wrap around it.
 * 3. White ledger lines draw on the left page; bar chart & growth arrow rise on the right.
 * 4. "PrimeBooks" reveals with a miniature open-book mark replacing the dot on "i".
 * 5. Amber rules expand outward framing "Printing Financial System".
 *
 * Uses compositor-safe transforms, opacity, and SVG pathLength only.
 */
export const PrimeBooksLogo: React.FC<PrimeBooksLogoProps> = ({
  reducedMotion = false,
  className = '',
}) => {
  const Instant = reducedMotion;

  return (
    <div className={`flex flex-col items-center text-center select-none ${className}`}>
      {/* Emblem SVG */}
      <svg
        viewBox="0 0 420 198"
        className="h-auto w-full max-w-[330px] overflow-visible sm:max-w-[380px]"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id="pb-teal-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={TEAL_LIGHT} />
            <stop offset="100%" stopColor={TEAL} />
          </linearGradient>
          <linearGradient id="pb-amber-grad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#F5AA12" />
            <stop offset="100%" stopColor={AMBER_DEEP} />
          </linearGradient>
        </defs>

        {/* Outer amber book back cover jacket (left & right wings) */}
        <motion.path
          d="M 86 149 L 94 56 L 106 53 L 98 143 Z"
          fill="url(#pb-amber-grad)"
          initial={Instant ? { opacity: 1 } : { opacity: 0, x: 10 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.42, delay: Instant ? 0 : 0.32, ease: EASE_OUT_EXPO }}
        />
        <motion.path
          d="M 326 143 L 312 52 L 300 55 L 312 138 Z"
          fill="url(#pb-amber-grad)"
          initial={Instant ? { opacity: 1 } : { opacity: 0, x: -10 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.42, delay: Instant ? 0 : 0.32, ease: EASE_OUT_EXPO }}
        />

        {/* Lower amber spine wing swooping right */}
        <motion.path
          d="M 205 170 C 242 152, 286 146, 336 150 C 318 134, 294 128, 266 130 L 210 156 Z"
          fill="url(#pb-amber-grad)"
          initial={Instant ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.85 }}
          animate={{ opacity: 1, scale: 1 }}
          style={{ transformOrigin: '215px 158px' }}
          transition={{ duration: 0.55, delay: Instant ? 0 : 0.46, ease: EASE_OUT_EXPO }}
        />

        {/* Left open page (deep petrol teal) unfolding from spine */}
        <motion.g
          style={{ transformOrigin: '201px 160px' }}
          initial={
            Instant
              ? { opacity: 1, scaleX: 1, rotate: 0 }
              : { opacity: 0, scaleX: 0.08, rotate: 14 }
          }
          animate={{ opacity: 1, scaleX: 1, rotate: 0 }}
          transition={{ duration: 0.62, delay: Instant ? 0 : 0.04, ease: EASE_OUT_EXPO }}
        >
          <path
            d="M 103 141 C 138 133, 174 140, 201 163 L 198 76 C 172 52, 138 42, 107 49 Z"
            fill="url(#pb-teal-grad)"
          />
          {/* Subtle inner crease highlight */}
          <path
            d="M 192 78 C 194 105, 196 131, 198 156"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="2"
            strokeLinecap="round"
            fill="none"
          />
        </motion.g>

        {/* Right open page (warm amber gold) unfolding from spine */}
        <motion.g
          style={{ transformOrigin: '208px 160px' }}
          initial={
            Instant
              ? { opacity: 1, scaleX: 1, rotate: 0 }
              : { opacity: 0, scaleX: 0.08, rotate: -14 }
          }
          animate={{ opacity: 1, scaleX: 1, rotate: 0 }}
          transition={{ duration: 0.62, delay: Instant ? 0 : 0.08, ease: EASE_OUT_EXPO }}
        >
          <path
            d="M 208 163 C 236 140, 272 133, 307 141 L 301 49 C 270 42, 236 52, 211 76 Z"
            fill="url(#pb-amber-grad)"
          />
          {/* Subtle inner crease highlight */}
          <path
            d="M 217 78 C 215 105, 213 131, 211 156"
            stroke="rgba(255,255,255,0.3)"
            strokeWidth="2"
            strokeLinecap="round"
            fill="none"
          />
        </motion.g>

        {/* Secondary thin teal rim peeking along right outer edge */}
        <motion.path
          d="M 307 58 C 316 86, 323 116, 327 142 C 331 143, 336 146, 340 150 C 334 114, 326 82, 315 55 Z"
          fill={TEAL}
          initial={Instant ? { opacity: 1 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.4, delay: Instant ? 0 : 0.52 }}
        />

        {/* Dynamic sweeping deep-teal crescent swoosh wrapping under spine & up over right */}
        <motion.path
          d="M 56 156 C 122 184, 240 189, 322 150 C 384 121, 391 54, 318 22 C 369 57, 361 112, 309 140 C 238 178, 128 178, 56 156 Z"
          fill="url(#pb-teal-grad)"
          initial={Instant ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.88 }}
          animate={{ opacity: 1, scale: 1 }}
          style={{ transformOrigin: '218px 140px' }}
          transition={{ duration: 0.72, delay: Instant ? 0 : 0.42, ease: EASE_OUT_EXPO }}
        />
        {/* Crisp drawn highlight stroke traveling along the swoosh arc */}
        {!Instant && (
          <motion.path
            d="M 60 157 C 130 183, 244 185, 320 147 C 374 119, 378 59, 322 26"
            stroke="rgba(255,255,255,0.42)"
            strokeWidth="2.2"
            strokeLinecap="round"
            fill="none"
            initial={{ pathLength: 0, opacity: 0 }}
            animate={{ pathLength: [0, 1, 1], opacity: [0, 0.9, 0] }}
            transition={{
              duration: 1.05,
              delay: 0.45,
              times: [0, 0.65, 1],
              ease: EASE_DRAW,
            }}
          />
        )}

        {/* Left page ledger lines drawing in sequentially */}
        {LEDGER_LINES.map((d, idx) => (
          <motion.path
            key={d}
            d={d}
            stroke="#FFFFFF"
            strokeWidth="5.2"
            strokeLinecap="round"
            fill="none"
            initial={Instant ? { pathLength: 1, opacity: 0.94 } : { pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 0.94 }}
            transition={{
              duration: 0.42,
              delay: Instant ? 0 : 0.74 + idx * 0.08,
              ease: EASE_DRAW,
            }}
          />
        ))}

        {/* Right page bar chart rising from baseline */}
        {CHART_BARS.map(bar => (
          <motion.rect
            key={bar.x}
            x={bar.x}
            y={bar.y}
            width={bar.width}
            height={bar.height}
            rx="1.5"
            fill="#FFFFFF"
            style={{ transformOrigin: `${bar.x + bar.width / 2}px ${bar.y + bar.height}px` }}
            initial={Instant ? { scaleY: 1, opacity: 1 } : { scaleY: 0, opacity: 0 }}
            animate={{ scaleY: 1, opacity: 1 }}
            transition={{
              duration: 0.44,
              delay: Instant ? 0 : bar.delay,
              ease: EASE_OUT_EXPO,
            }}
          />
        ))}

        {/* Curved growth arrow sweeping upward across the bars */}
        <motion.path
          d="M 225 110 C 245 104, 261 92, 276 74"
          stroke="#FFFFFF"
          strokeWidth="5"
          strokeLinecap="round"
          fill="none"
          initial={Instant ? { pathLength: 1, opacity: 1 } : { pathLength: 0, opacity: 0 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ duration: 0.48, delay: Instant ? 0 : 1.05, ease: EASE_DRAW }}
        />
        <motion.path
          d="M 264 74 L 281 67 L 279 86 Z"
          fill="#FFFFFF"
          initial={Instant ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.4 }}
          animate={{ opacity: 1, scale: 1 }}
          style={{ transformOrigin: '275px 74px' }}
          transition={{ duration: 0.28, delay: Instant ? 0 : 1.38, ease: EASE_OUT_EXPO }}
        />
      </svg>

      {/* Wordmark: PrimeBooks (dot on "i" crowned with miniature open book) */}
      <h1
        aria-label="PrimeBooks"
        className="mt-1 flex items-baseline justify-center font-extrabold leading-none tracking-[-0.03em] text-[2.85rem] sm:text-[3.85rem]"
        style={{ fontFamily: "'Plus Jakarta Sans', var(--font-sans)" }}
      >
        <span className="inline-flex items-baseline" style={{ color: TEAL }}>
          {PRIME_PREFIX.split('').map((ch, idx) => (
            <motion.span
              key={`pr-${idx}`}
              aria-hidden="true"
              initial={Instant ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.42,
                delay: Instant ? 0 : 1.05 + idx * 0.055,
                ease: EASE_OUT_EXPO,
              }}
              className="inline-block"
            >
              {ch}
            </motion.span>
          ))}

          {/* Dotless "ı" crowned by a tiny two-tone open book */}
          <motion.span
            aria-hidden="true"
            initial={Instant ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.42, delay: Instant ? 0 : 1.16, ease: EASE_OUT_EXPO }}
            className="relative inline-flex flex-col items-center"
          >
            <motion.svg
              viewBox="0 0 36 22"
              aria-hidden="true"
              className="absolute -top-[0.1em] left-1/2 h-[0.42em] w-[0.68em] -translate-x-1/2 overflow-visible"
              initial={Instant ? { opacity: 1, scale: 1, y: 0 } : { opacity: 0, scale: 0.4, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.42, delay: Instant ? 0 : 1.38, ease: EASE_OUT_EXPO }}
            >
              <path d="M 3 16 L 17 20 L 17 6 L 5 2 Z" fill={AMBER} />
              <path d="M 33 16 L 19 20 L 19 6 L 31 2 Z" fill={AMBER} />
              <path d="M 1 17 L 3 6 L 5 6 L 3 15 Z" fill={TEAL} />
              <path d="M 35 17 L 33 6 L 31 6 L 33 15 Z" fill={TEAL} />
            </motion.svg>
            <span>{'\u0131'}</span>
          </motion.span>

          {PRIME_SUFFIX.split('').map((ch, idx) => (
            <motion.span
              key={`me-${idx}`}
              aria-hidden="true"
              initial={Instant ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.42,
                delay: Instant ? 0 : 1.22 + idx * 0.055,
                ease: EASE_OUT_EXPO,
              }}
              className="inline-block"
            >
              {ch}
            </motion.span>
          ))}
        </span>

        <span className="inline-flex items-baseline" style={{ color: AMBER }}>
          {BOOKS_TEXT.split('').map((ch, idx) => (
            <motion.span
              key={`bk-${idx}`}
              aria-hidden="true"
              initial={Instant ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.42,
                delay: Instant ? 0 : 1.33 + idx * 0.055,
                ease: EASE_OUT_EXPO,
              }}
              className="inline-block"
            >
              {ch}
            </motion.span>
          ))}
        </span>
      </h1>

      {/* Flanking amber rules + "Printing Financial System" tagline */}
      <div className="mt-2.5 flex w-full max-w-[390px] items-center justify-center gap-2.5 sm:max-w-[445px] sm:gap-3">
        <motion.span
          aria-hidden="true"
          className="h-[3px] flex-1 origin-right rounded-full"
          style={{ backgroundColor: AMBER }}
          initial={Instant ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
          animate={{ scaleX: 1, opacity: 1 }}
          transition={{ duration: 0.5, delay: Instant ? 0 : 1.72, ease: EASE_OUT_EXPO }}
        />
        <motion.p
          initial={Instant ? { opacity: 1, y: 0 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: Instant ? 0 : 1.66, ease: EASE_OUT_EXPO }}
          className="whitespace-nowrap shrink-0 text-[0.95rem] font-bold italic tracking-tight sm:text-[1.22rem]"
          style={{ color: TEAL, fontFamily: "'Plus Jakarta Sans', var(--font-sans)" }}
        >
          Printing Financial System
        </motion.p>
        <motion.span
          aria-hidden="true"
          className="h-[3px] flex-1 origin-left rounded-full"
          style={{ backgroundColor: AMBER }}
          initial={Instant ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
          animate={{ scaleX: 1, opacity: 1 }}
          transition={{ duration: 0.5, delay: Instant ? 0 : 1.72, ease: EASE_OUT_EXPO }}
        />
      </div>
    </div>
  );
};

export default PrimeBooksLogo;
