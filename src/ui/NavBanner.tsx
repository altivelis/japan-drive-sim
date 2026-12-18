import React from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { useSimStore } from '../store/simStore';
import { formatDistanceJa } from '../utils/geo';
import { LaneDirectionGlyph, ManeuverIcon } from './ManeuverIcon';

export const NavBanner: React.FC = () => {
  const nav = useSimStore((s) => s.navProgress);
  const activeRoute = useSimStore((s) => s.activeRoute);

  if (!activeRoute || !nav.active) {
    return (
      <div className="px-4 py-2.5 rounded-2xl bg-slate-950/80 backdrop-blur-md border border-slate-700/70 shadow-xl">
        <div className="text-[11px] font-medium text-slate-400">フリードライブモード</div>
        <div className="text-xs text-slate-200 mt-0.5">
          <kbd className="px-1.5 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px]">M</kbd>{' '}
          キーで目的地を設定してナビ案内を開始できます
        </div>
      </div>
    );
  }

  if (nav.arrived) {
    return (
      <div className="w-[340px] rounded-2xl bg-emerald-950/92 backdrop-blur-xl border border-emerald-500/70 p-4 shadow-2xl">
        <div className="flex items-center gap-3">
          <CheckCircle2 className="w-9 h-9 text-emerald-400 shrink-0" />
          <div>
            <div className="text-sm font-bold text-white">目的地周辺に到着しました</div>
            <div className="text-xs text-emerald-200 mt-0.5 truncate">
              {activeRoute.destination.label}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const step = nav.nextStep;
  if (!step) return null;

  return (
    <div className="w-[350px] max-w-[calc(100vw-2rem)] rounded-2xl overflow-hidden shadow-2xl border border-slate-700/80 bg-slate-950/90 backdrop-blur-xl">
      {/* Main Maneuver Header (Japanese Car-Navi Emerald / Navy Palette) */}
      <div className="flex items-center gap-3.5 px-4 py-3.5 bg-gradient-to-r from-emerald-900/90 via-teal-900/85 to-slate-900/90">
        <div className="flex items-center justify-center w-14 h-14 rounded-xl bg-slate-950/45 border border-emerald-400/35 text-emerald-300 shrink-0">
          <ManeuverIcon type={step.maneuverType} modifier={step.modifier} className="w-10 h-10" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-extrabold text-white tabular-nums tracking-tight">
              {formatDistanceJa(nav.distanceToNextStepM)}
            </span>
            <span className="text-xs font-semibold text-emerald-200">先</span>
          </div>
          <div className="text-sm font-bold text-white leading-snug line-clamp-2 mt-0.5">
            {step.instructionJa}
          </div>
        </div>
      </div>

      {/* Lane Guidance Strip (when available) */}
      {step.lanes && step.lanes.length > 0 && (
        <div className="px-4 py-2 bg-slate-900/90 border-t border-slate-800 flex items-center justify-between">
          <span className="text-[10px] font-semibold text-slate-400">推奨車線</span>
          <div className="flex items-center gap-1.5">
            {step.lanes.map((lane, idx) => (
              <LaneDirectionGlyph
                key={idx}
                directions={lane.directions}
                recommended={lane.recommended}
              />
            ))}
          </div>
        </div>
      )}

      {/* Off-route / Rerouting warning */}
      {(nav.offRoute || nav.rerouting) && (
        <div className="px-4 py-2 bg-amber-500/20 border-t border-amber-500/40 flex items-center gap-2 text-xs text-amber-200">
          {nav.rerouting ? (
            <>
              <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-300" />
              ルートを再検索中...
            </>
          ) : (
            <>
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
              {activeRoute.provider==='import'?'ルートを外れました。Rキーで元の経路に戻れます':'ルートから外れています（自動で再検索します）'}
            </>
          )}
        </div>
      )}

      {/* Following Step Preview ("その先 ...") */}
      {nav.followingStep && (
        <div className="px-4 py-2 bg-slate-950/90 border-t border-slate-800/90 flex items-center gap-2 text-xs text-slate-300">
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-medium shrink-0">
            その先
          </span>
          <ManeuverIcon
            type={nav.followingStep.maneuverType}
            modifier={nav.followingStep.modifier}
            className="w-4 h-4 text-sky-400 shrink-0"
          />
          <span className="truncate text-[11px]">{nav.followingStep.instructionJa}</span>
        </div>
      )}
    </div>
  );
};
