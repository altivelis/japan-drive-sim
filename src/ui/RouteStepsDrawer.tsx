import React from 'react';
import { FastForward, X } from 'lucide-react';
import { useSimStore } from '../store/simStore';
import { formatDistanceJa } from '../utils/geo';
import { ManeuverIcon } from './ManeuverIcon';

interface RouteStepsDrawerProps {
  onWarpToStep: (stepIndex: number) => void;
}

export const RouteStepsDrawer: React.FC<RouteStepsDrawerProps> = ({ onWarpToStep }) => {
  const open = useSimStore((s) => s.stepsDrawerOpen);
  const setOpen = useSimStore((s) => s.setStepsDrawerOpen);
  const route = useSimStore((s) => s.activeRoute);
  const nav = useSimStore((s) => s.navProgress);

  if (!open || !route) return null;

  return (
    <div className="fixed top-16 right-4 bottom-52 z-20 w-80 max-w-[calc(100vw-2rem)] flex flex-col rounded-2xl bg-slate-950/92 backdrop-blur-xl border border-slate-700/80 shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
        <div>
          <div className="text-xs font-bold text-white">ルート工程表・分岐ワープ</div>
          <div className="text-[10px] text-slate-400">
            クリックで各分岐の約110m手前へ移動して予習できます
          </div>
        </div>
        <button
          onClick={() => setOpen(false)}
          className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-800/80">
        {route.steps.map((step) => {
          const isCurrent = nav.currentStepIndex === step.index;
          const isPast = step.index < nav.currentStepIndex;
          return (
            <button
              key={step.index}
              onClick={() => onWarpToStep(step.index)}
              className={`w-full text-left px-3.5 py-2.5 flex items-start gap-2.5 transition group ${
                isCurrent
                  ? 'bg-sky-500/18 border-l-2 border-sky-400'
                  : isPast
                    ? 'opacity-55 hover:opacity-100 hover:bg-slate-900'
                    : 'hover:bg-slate-900'
              }`}
            >
              <div
                className={`mt-0.5 p-1.5 rounded-lg shrink-0 ${
                  isCurrent ? 'bg-sky-500/25 text-sky-300' : 'bg-slate-800 text-slate-300'
                }`}
              >
                <ManeuverIcon
                  type={step.maneuverType}
                  modifier={step.modifier}
                  className="w-4 h-4"
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-100 leading-snug">
                  {step.instructionJa}
                </div>
                <div className="flex items-center justify-between mt-1 text-[10px] text-slate-400">
                  <span className="truncate">{step.roadName}</span>
                  <span className="tabular-nums shrink-0 ml-2">
                    {formatDistanceJa(step.distanceMeters)}
                  </span>
                </div>
              </div>
              <FastForward className="w-3.5 h-3.5 text-slate-600 group-hover:text-sky-400 mt-1 shrink-0" />
            </button>
          );
        })}
      </div>
    </div>
  );
};
