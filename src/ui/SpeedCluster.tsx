import React from 'react';
import { Mountain } from 'lucide-react';
import { useSimStore } from '../store/simStore';
import { formatDistanceJa, formatDurationJa } from '../utils/geo';

export const SpeedCluster: React.FC = () => {
  const t = useSimStore((s) => s.telemetry);
  const nav = useSimStore((s) => s.navProgress);
  const autoDrive = useSimStore((s) => s.autoDriveEnabled);

  const overSpeed = t.speedKmh > t.speedLimitKmh + 8;

  return (
    <div className="w-64 rounded-2xl bg-slate-950/88 backdrop-blur-xl border border-slate-700/80 p-3.5 shadow-2xl space-y-2.5">
      {/* Top Row: Speed Limit Sign (Japan Circular Red Ring) + Digital Speed + Gear */}
      <div className="flex items-center justify-between">
        {/* Japan Speed Limit Sign */}
        <div
          className="flex items-center justify-center w-11 h-11 rounded-full bg-white border-[4px] border-red-600 shadow-md shrink-0"
          title="推定制限速度"
        >
          <span className="text-sm font-black text-blue-900 tabular-nums tracking-tighter">
            {t.speedLimitKmh}
          </span>
        </div>

        {/* Speedometer */}
        <div className="text-center">
          <div
            className={`text-4xl font-black tabular-nums leading-none tracking-tight ${
              overSpeed ? 'text-amber-400' : 'text-white'
            }`}
          >
            {t.speedKmh}
          </div>
          <div className="text-[10px] font-semibold text-slate-400 mt-0.5 tracking-widest">
            km/h
          </div>
        </div>

        {/* Gear & Turn Signals */}
        <div className="flex flex-col items-end gap-1">
          <div className="flex items-center gap-1">
            <span
              className={`text-xs font-bold ${
                t.turnSignal === 'left' ? 'text-emerald-400 animate-pulse' : 'text-slate-700'
              }`}
            >
              ◀
            </span>
            <span
              className={`w-7 h-7 flex items-center justify-center rounded-lg font-bold text-sm border ${
                t.gear === 'R'
                  ? 'bg-rose-500/25 border-rose-500/60 text-rose-300'
                  : autoDrive
                    ? 'bg-sky-500/25 border-sky-400/60 text-sky-300'
                    : 'bg-slate-800 border-slate-700 text-white'
              }`}
            >
              {t.gear}
            </span>
            <span
              className={`text-xs font-bold ${
                t.turnSignal === 'right' ? 'text-emerald-400 animate-pulse' : 'text-slate-700'
              }`}
            >
              ▶
            </span>
          </div>
          {autoDrive && (
            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">
              AUTO
            </span>
          )}
        </div>
      </div>

      {/* Elevation & Slope Strip */}
      <div className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-xl bg-slate-900/90 border border-slate-800">
        <span className="flex items-center gap-1 text-slate-400">
          <Mountain className="w-3.5 h-3.5 text-sky-400" />
          標高 <strong className="text-slate-200 tabular-nums">{t.elevationMeters}m</strong>
        </span>
        <span className="text-slate-400">
          勾配{' '}
          <strong
            className={`tabular-nums ${
              Math.abs(t.slopePercent) >= 4
                ? 'text-amber-300'
                : 'text-slate-200'
            }`}
          >
            {t.slopePercent > 0 ? `+${t.slopePercent}%` : `${t.slopePercent}%`}
          </strong>
        </span>
      </div>

      {/* Remaining Route Distance & ETA */}
      {nav.active && (
        <div className="space-y-1.5 pt-0.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">目的地まで</span>
            <div className="flex items-baseline gap-2">
              <span className="font-bold text-white tabular-nums">
                {formatDistanceJa(nav.remainingDistanceM)}
              </span>
              <span className="text-[11px] font-semibold text-sky-300 tabular-nums">
                約{formatDurationJa(nav.remainingDurationS)}
              </span>
            </div>
          </div>
          <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all duration-300"
              style={{ width: `${Math.round(nav.progressRatio * 100)}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
