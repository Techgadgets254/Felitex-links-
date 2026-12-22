import React, { useEffect, useState } from 'react';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useSpring,
  useTransform,
} from 'framer-motion';
import { X } from 'lucide-react';

// Calibrated Apple-inspired elastic liquid motion system
export const LIQUID_SPRING = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 26,
  mass: 0.82,
};

export const ELASTIC_SPRING = {
  type: 'spring' as const,
  stiffness: 220,
  damping: 16,
  mass: 0.9,
};

export const MORPH_SPRING = {
  type: 'spring' as const,
  stiffness: 310,
  damping: 28,
  mass: 0.88,
};

export const SOFT_SPRING = {
  type: 'spring' as const,
  stiffness: 250,
  damping: 24,
  mass: 0.92,
};

// Reusable ambient refractive backdrop with slow-moving light gradients & floating glass shapes
export function AmbientLiquidBackdrop() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
      <div className="ambient-orb-a absolute -top-28 left-[6%] w-[460px] h-[460px] rounded-full bg-blue-500/[0.15] dark:bg-blue-500/[0.19] blur-[110px]" />
      <div className="ambient-orb-b absolute bottom-[-80px] right-[4%] w-[520px] h-[520px] rounded-full bg-sky-400/[0.14] dark:bg-indigo-500/[0.16] blur-[120px]" />
      {/* Subtle floating translucent glass lenses for real refraction depth */}
      <div className="ambient-glass-shape hidden md:block absolute top-[18%] right-[9%] w-40 h-40 rounded-full border border-white/45 dark:border-white/[0.06] bg-white/15 dark:bg-white/[0.02] backdrop-blur-sm" />
      <div className="ambient-glass-shape hidden md:block absolute bottom-[16%] left-[5%] w-28 h-28 rounded-[34px] border border-white/40 dark:border-white/[0.05] bg-sky-200/15 dark:bg-blue-400/[0.025] backdrop-blur-sm" />
    </div>
  );
}

interface LiquidButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'glass' | 'ghost' | 'danger' | 'dark';
  size?: 'sm' | 'md' | 'icon';
}

export function LiquidButton({
  variant = 'glass',
  size = 'md',
  className = '',
  children,
  ...props
}: LiquidButtonProps) {
  const variantClasses = {
    primary:
      'liquid-btn-sheen bg-gradient-to-b from-[#3b82f6] to-[#1d4ed8] text-white shadow-[0_10px_24px_-8px_rgba(37,99,235,0.58),inset_0_1px_0.5px_rgba(255,255,255,0.45),inset_0_-1px_1px_rgba(15,23,42,0.22)]',
    dark: 'liquid-btn-sheen bg-gradient-to-b from-[#1f2636] to-[#0c1018] dark:from-white dark:to-slate-200 text-white dark:text-[#10141c] shadow-[0_10px_26px_-8px_rgba(15,23,42,0.48),inset_0_1px_0.5px_rgba(255,255,255,0.28)]',
    glass:
      'liquid-btn-sheen liquid-pill-track text-[var(--text-primary)] hover:bg-white/90 dark:hover:bg-white/15',
    ghost:
      'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-black/5 dark:hover:bg-white/10',
    danger:
      'liquid-btn-sheen bg-gradient-to-b from-red-500 to-red-700 text-white shadow-[0_10px_22px_-8px_rgba(220,38,38,0.48),inset_0_1px_0.5px_rgba(255,255,255,0.32)]',
  }[variant];

  const sizeClasses = {
    sm: 'px-3.5 py-1.5 text-xs rounded-full',
    md: 'px-4 py-2 text-sm rounded-full',
    icon: 'w-10 h-10 rounded-full flex items-center justify-center',
  }[size];

  return (
    <motion.button
      whileHover={{ scale: 1.03, y: -1.5 }}
      whileTap={{ scale: 0.93, y: 0.5 }}
      transition={LIQUID_SPRING}
      className={`inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 ${variantClasses} ${sizeClasses} ${className}`}
      {...(props as React.ComponentProps<typeof motion.button>)}
    >
      {children}
    </motion.button>
  );
}

export function LiquidCard({
  className = '',
  interactive = false,
  tier = 'card',
  onClick,
  children,
}: {
  className?: string;
  interactive?: boolean;
  tier?: 'card' | 'package' | 'payment';
  onClick?: () => void;
  children: React.ReactNode;
}) {
  const tierClass =
    tier === 'package'
      ? 'liquid-package-card'
      : tier === 'payment'
        ? 'liquid-payment-panel'
        : 'liquid-card';

  return (
    <motion.div
      onClick={onClick}
      whileHover={interactive ? { y: -4, scale: 1.012 } : undefined}
      whileTap={interactive ? { scale: 0.985, y: -1 } : undefined}
      transition={MORPH_SPRING}
      className={`${tierClass} rounded-[26px] ${interactive ? 'cursor-pointer' : ''} ${className}`}
    >
      <div className="relative z-10 h-full">{children}</div>
    </motion.div>
  );
}

// True spring-based elastic numeric counter (gentle overshoot & organic settle)
export function AnimatedNumber({
  value,
  decimals = 0,
  prefix = '',
  suffix = '',
  elastic = false,
}: {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  elastic?: boolean;
}) {
  const motionVal = useMotionValue(value);
  const springVal = useSpring(motionVal, elastic ? ELASTIC_SPRING : { stiffness: 160, damping: 22, mass: 0.85 });
  const roundedText = useTransform(springVal, (latest) => {
    const clamped = Math.max(0, latest);
    const numStr =
      decimals > 0
        ? clamped.toLocaleString('en-KE', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
          })
        : Math.round(clamped).toLocaleString('en-KE');
    return `${prefix}${numStr}${suffix}`;
  });
  const [text, setText] = useState(() => {
    const numStr =
      decimals > 0
        ? value.toLocaleString('en-KE', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
          })
        : Math.round(value).toLocaleString('en-KE');
    return `${prefix}${numStr}${suffix}`;
  });

  useEffect(() => {
    motionVal.set(value);
  }, [value, motionVal]);

  useEffect(() => {
    const unsubscribe = roundedText.on('change', (v) => setText(v));
    return unsubscribe;
  }, [roundedText]);

  return <span className="tabular-nums">{text}</span>;
}

// Elastic MikroTik CPU / Memory circular micro-gauge with spring arc & number overshoot
export function ElasticResourceGauge({
  label,
  value,
  sublabel,
  size = 'md',
}: {
  label: string;
  value: number;
  sublabel?: string;
  size?: 'sm' | 'md';
}) {
  const pct = Math.max(0, Math.min(100, value));
  const motionPct = useMotionValue(0);
  const springPct = useSpring(motionPct, ELASTIC_SPRING);
  const dim = size === 'sm' ? 68 : 92;
  const stroke = size === 'sm' ? 5.5 : 7;
  const r = (dim - stroke * 2) / 2;
  const circumference = 2 * Math.PI * r;
  const dashOffset = useTransform(springPct, (v) => circumference * (1 - Math.max(0, Math.min(100, v)) / 100));

  useEffect(() => {
    motionPct.set(pct);
  }, [pct, motionPct]);

  const colorClass =
    pct >= 85
      ? { stroke: '#ef4444', text: 'text-red-600 dark:text-red-400', glow: 'rgba(239,68,68,0.28)' }
      : pct >= 70
        ? { stroke: '#f59e0b', text: 'text-amber-600 dark:text-amber-400', glow: 'rgba(245,158,11,0.26)' }
        : label.toLowerCase().includes('ram') || label.toLowerCase().includes('mem')
          ? { stroke: '#0ea5e9', text: 'text-sky-600 dark:text-sky-400', glow: 'rgba(14,165,233,0.24)' }
          : { stroke: '#2563eb', text: 'text-blue-600 dark:text-blue-400', glow: 'rgba(37,99,235,0.26)' };

  return (
    <div className="flex flex-col items-center justify-center text-center">
      <div className="relative" style={{ width: dim, height: dim }}>
        <svg viewBox={`0 0 ${dim} ${dim}`} className="w-full h-full -rotate-90 overflow-visible">
          <circle
            cx={dim / 2}
            cy={dim / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={stroke}
            className="text-slate-300/45 dark:text-white/10"
          />
          <motion.circle
            cx={dim / 2}
            cy={dim / 2}
            r={r}
            fill="none"
            stroke={colorClass.stroke}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            style={{
              strokeDashoffset: dashOffset,
              filter: `drop-shadow(0 0 6px ${colorClass.glow})`,
            }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <motion.span
            key={Math.round(pct)}
            initial={{ scale: 0.9 }}
            animate={{ scale: 1 }}
            transition={ELASTIC_SPRING}
            className={`font-display font-bold font-mono-num leading-none ${
              size === 'sm' ? 'text-sm' : 'text-lg'
            } ${colorClass.text}`}
          >
            <AnimatedNumber value={pct} suffix="%" elastic />
          </motion.span>
        </div>
      </div>
      <span className="mt-1.5 text-[11px] font-medium text-[var(--text-primary)] leading-tight">{label}</span>
      {sublabel && <span className="text-[10px] text-[var(--text-muted)] font-mono-num leading-tight">{sublabel}</span>}
    </div>
  );
}

// Reference Video 1 signature semicircular radial tick-mark performance gauge
export function PerformanceRadialGauge({
  value,
  max = 150,
  unit = 'Mbps',
  caption = 'Combined JTL throughput',
}: {
  value: number;
  max?: number;
  unit?: string;
  caption?: string;
}) {
  const totalTicks = 44;
  const pct = Math.max(0, Math.min(1, value / max));
  const activeCount = Math.round(pct * totalTicks);
  const cx = 140;
  const cy = 132;
  const rInner = 84;
  const rOuter = 114;

  return (
    <div className="relative flex flex-col items-center justify-center w-full select-none">
      <svg viewBox="0 0 280 156" className="w-full max-w-[290px] overflow-visible">
        <defs>
          <linearGradient id="gaugeTickActive" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#1d4ed8" />
            <stop offset="60%" stopColor="#2563eb" />
            <stop offset="100%" stopColor="#38bdf8" />
          </linearGradient>
        </defs>
        {Array.from({ length: totalTicks }).map((_, i) => {
          const angleDeg = 180 + (i / (totalTicks - 1)) * 180;
          const angle = (angleDeg * Math.PI) / 180;
          const x1 = cx + rInner * Math.cos(angle);
          const y1 = cy + rInner * Math.sin(angle);
          const x2 = cx + rOuter * Math.cos(angle);
          const y2 = cy + rOuter * Math.sin(angle);
          const active = i < activeCount;

          return (
            <motion.line
              key={i}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              strokeWidth={active ? 4.4 : 3.2}
              strokeLinecap="round"
              initial={{ opacity: 0.25 }}
              animate={{
                opacity: active ? 1 : 0.34,
                stroke: active ? 'url(#gaugeTickActive)' : 'currentColor',
              }}
              transition={{ type: 'spring', stiffness: 260, damping: 20, delay: i * 0.007 }}
              className={active ? '' : 'text-slate-400 dark:text-slate-600'}
            />
          );
        })}
      </svg>

      <div className="absolute bottom-3 flex flex-col items-center text-center pointer-events-none">
        <span className="font-display text-5xl font-bold tracking-tight text-[var(--text-primary)] leading-none tabular-nums">
          <AnimatedNumber value={value} decimals={0} elastic />
        </span>
        <span className="mt-1.5 text-xs font-medium text-[var(--text-secondary)]">
          {unit} · {caption}
        </span>
      </div>
    </div>
  );
}

// Reference Video 1 signature stadium/capsule bar chart with hatched inactive bars
export interface CapsuleBarItem {
  label: string;
  value: number;
  secondary?: number;
}

export function CapsuleBarChart({
  items,
  selectedIndex,
  onSelect,
  unit = 'Mbps',
}: {
  items: CapsuleBarItem[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  unit?: string;
}) {
  const maxValue = Math.max(10, ...items.map((d) => d.value)) * 1.15;

  return (
    <div className="relative flex flex-col h-full min-h-[240px]">
      <div className="relative flex-1 flex items-end justify-between gap-2.5 sm:gap-3.5 pt-10 pb-2 px-1">
        {[0.25, 0.5, 0.75, 1].map((line) => (
          <div
            key={line}
            className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-slate-300/60 dark:border-white/10"
            style={{ bottom: `${line * 78 + 8}%` }}
          />
        ))}

        {items.map((item, idx) => {
          const heightPct = Math.max(16, (item.value / maxValue) * 100);
          const isActive = idx === selectedIndex;

          return (
            <button
              key={item.label}
              type="button"
              onClick={() => onSelect(idx)}
              className="group relative flex-1 flex flex-col items-center justify-end h-full min-w-[28px] cursor-pointer focus-visible:outline-none"
              aria-label={`${item.label}: ${item.value} ${unit}`}
            >
              <AnimatePresence>
                {isActive && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.88 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.9 }}
                    transition={ELASTIC_SPRING}
                    className="absolute -top-2 z-20 px-2.5 py-1 rounded-full text-[11px] font-mono-num font-semibold bg-[#10141c] text-white dark:bg-white dark:text-[#10141c] shadow-lg whitespace-nowrap"
                  >
                    {item.value.toFixed(1)} {unit}
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="relative w-full max-w-[44px] h-[185px] flex items-end justify-center">
                <motion.div
                  initial={{ scaleY: 0.15, opacity: 0.4 }}
                  animate={{
                    height: `${heightPct}%`,
                    scaleY: 1,
                    opacity: 1,
                  }}
                  whileHover={{ scaleX: 1.07 }}
                  whileTap={{ scaleY: 0.96, scaleX: 1.04 }}
                  transition={SOFT_SPRING}
                  style={{ originY: 1 }}
                  className={`relative w-full rounded-full transition-colors overflow-hidden ${
                    isActive
                      ? 'bg-gradient-to-t from-[#1d4ed8] via-[#2563eb] to-[#38bdf8] shadow-[0_14px_30px_-8px_rgba(37,99,235,0.58),inset_0_1px_1px_rgba(255,255,255,0.6)]'
                      : 'bar-hatch border border-slate-300/45 dark:border-white/10 group-hover:border-blue-400/60'
                  }`}
                >
                  {isActive && (
                    <span className="absolute top-3 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-white shadow-[0_0_0_3px_rgba(255,255,255,0.38)]" />
                  )}
                </motion.div>
              </div>

              <span
                className={`mt-2.5 text-xs tabular-nums transition-colors ${
                  isActive
                    ? 'font-semibold text-[var(--text-primary)]'
                    : 'font-medium text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function LiquidModal({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidth = 'max-w-xl',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/38 dark:bg-black/68 backdrop-blur-md"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.91, y: 22 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 12 }}
            transition={LIQUID_SPRING}
            onClick={(e) => e.stopPropagation()}
            className={`liquid-popover w-full ${maxWidth} max-h-[90vh] overflow-y-auto rounded-[30px] p-6 text-[var(--text-primary)]`}
          >
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h2 className="font-display text-lg font-semibold tracking-tight">{title}</h2>
                {subtitle && <p className="text-xs text-[var(--text-secondary)] mt-0.5">{subtitle}</p>}
              </div>
              <LiquidButton variant="ghost" size="icon" onClick={onClose} aria-label="Close modal" className="w-9 h-9">
                <X className="w-4 h-4" />
              </LiquidButton>
            </div>
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function StatusText({ status }: { status: string }) {
  const tone =
    status === 'active' || status === 'completed' || status === 'online' || status === 'resolved' || status === 'up'
      ? 'text-emerald-600 dark:text-emerald-400'
      : status === 'pending' || status === 'in_progress' || status === 'degraded' || status === 'unverified'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-red-600 dark:text-red-400';

  const label = status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  return <span className={`font-medium text-xs ${tone}`}>{label}</span>;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'An unexpected error occurred.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[var(--bg-canvas)] text-[var(--text-primary)]">
          <div className="liquid-card rounded-[28px] p-8 max-w-md w-full text-center">
            <h2 className="font-display text-lg font-semibold mb-2">Something went wrong</h2>
            <p className="text-sm text-[var(--text-secondary)] mb-5 break-words">{this.state.message}</p>
            <LiquidButton variant="primary" onClick={() => window.location.reload()}>
              Reload Workspace
            </LiquidButton>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
