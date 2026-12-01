import React from 'react';
import type { ManeuverModifier, ManeuverType, TurnDirection } from '../types';

export const ManeuverIcon: React.FC<{
  type: ManeuverType;
  modifier: ManeuverModifier;
  className?: string;
}> = ({ type, modifier, className = 'w-9 h-9' }) => {
  if (type === 'arrive') {
    return (
      <svg viewBox="0 0 36 36" fill="none" className={className}>
        <path
          d="M18 5C12.5 5 8 9.5 8 15c0 7.5 10 16 10 16s10-8.5 10-16c0-5.5-4.5-10-10-10z"
          stroke="currentColor"
          strokeWidth="2.8"
          fill="currentColor"
          fillOpacity="0.2"
        />
        <circle cx="18" cy="15" r="3.5" fill="currentColor" />
      </svg>
    );
  }

  if (type === 'roundabout') {
    return (
      <svg viewBox="0 0 36 36" fill="none" className={className}>
        <circle cx="18" cy="18" r="6" stroke="currentColor" strokeWidth="2.8" />
        <path d="M18 31v-7M18 5v7M14 9l4-4 4 4" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  switch (modifier) {
    case 'right':
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M11 30V17a5 5 0 0 1 5-5h11" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M22 7l6 5-6 5" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'sharp_right':
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M11 30V13a4 4 0 0 1 6.8-2.8L27 19" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M20 20h8v-8" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'slight_right':
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M14 30V20l10-11" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M16 9h8v8" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'left':
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M25 30V17a5 5 0 0 0-5-5H9" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M14 7l-6 5 6 5" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'sharp_left':
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M25 30V13a4 4 0 0 0-6.8-2.8L9 19" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M16 20H8v-8" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'slight_left':
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M22 30V20L12 9" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M20 9h-8v8" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'uturn':
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M24 30V14a6 6 0 0 0-12 0v10" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M7 19l5 6 5-6" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 36 36" fill="none" className={className}>
          <path d="M18 30V8" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M11 14l7-7 7 7" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
  }
};

export const LaneDirectionGlyph: React.FC<{
  directions: TurnDirection[];
  recommended: boolean;
}> = ({ directions, recommended }) => {
  const main = directions[0] ?? 'through';
  const mod: ManeuverModifier =
    main === 'left'
      ? 'left'
      : main === 'slight_left'
        ? 'slight_left'
        : main === 'right'
          ? 'right'
          : main === 'slight_right'
            ? 'slight_right'
            : main === 'uturn'
              ? 'uturn'
              : 'straight';

  return (
    <div
      className={`flex items-center justify-center w-8 h-9 rounded border transition-colors ${
        recommended
          ? 'bg-sky-500/30 border-sky-400 text-white shadow-[0_0_10px_rgba(56,189,248,0.45)]'
          : 'bg-slate-800/70 border-slate-700/80 text-slate-500'
      }`}
    >
      <ManeuverIcon type="turn" modifier={mod} className="w-5 h-5" />
    </div>
  );
};
