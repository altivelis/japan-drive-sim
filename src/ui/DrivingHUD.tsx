import React from 'react';
import {
  Bot,
  Building2,
  Camera,
  Eye,
  HelpCircle,
  Layers,
  ListOrdered,
  Loader2,
  Map as MapIcon,
  MapPin,
  Moon,
  Navigation,
  RotateCcw,
  Sun,
  Sunset,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useSimStore } from '../store/simStore';
import type { CameraMode, GroundMapStyle, TimeOfDay } from '../types';
import { MapillaryPanel } from './MapillaryPanel';
import { MiniMap } from './MiniMap';
import { NavBanner } from './NavBanner';
import { RouteStepsDrawer } from './RouteStepsDrawer';
import { SpeedCluster } from './SpeedCluster';

interface DrivingHUDProps {
  onQualityChange: (low: boolean) => void;
  onCycleCamera: () => void;
  onSetTimeOfDay: (time: TimeOfDay) => void;
  onSetGroundStyle: (style: GroundMapStyle) => void;
  onToggleLandmarks: () => void;
  onTogglePlateau: () => void;
  onToggleArGuide: () => void;
  onToggleVoice: () => void;
  onToggleAutoDrive: () => void;
  onSetAutoSpeed: (mult: number) => void;
  onRespawn: () => void;
  onWarpToStep: (stepIndex: number) => void;
}

const CAMERA_LABEL: Record<CameraMode, string> = {
  driver: '運転席(右)',
  hood: 'ボンネット',
  chase: '後方視点',
  overhead: '俯瞰',
};

const GROUND_LABEL: Record<GroundMapStyle, string> = {
  photo: '航空写真',
  pale: '淡色地図',
  std: '標準地図',
};

export const DrivingHUD: React.FC<DrivingHUDProps> = ({
  onQualityChange,
  onCycleCamera,
  onSetTimeOfDay,
  onSetGroundStyle,
  onToggleLandmarks,
  onTogglePlateau,
  onToggleArGuide,
  onToggleVoice,
  onToggleAutoDrive,
  onSetAutoSpeed,
  onRespawn,
  onWarpToStep,
}) => {
  const [low, setLow] = React.useState(false);
  const {
    hasStartedDrive,
    isSetupOpen,
    telemetry,
    activeRoute,
    cameraMode,
    timeOfDay,
    groundStyle,
    landmarksVisible,
    plateauEnabled,
    plateauAreas,
    arGuideVisible,
    voiceEnabled,
    autoDriveEnabled,
    autoDriveSpeed,
    stepsDrawerOpen,
    mapillaryOpen,
    controlsHelpOpen,
    loadingChunks,
    toastMessage,
    setSetupOpen,
    setStepsDrawerOpen,
    setMapillaryOpen,
    setControlsHelpOpen,
  } = useSimStore();

  if (!hasStartedDrive || isSetupOpen) return null;

  const cycleTime = () => {
    const order: TimeOfDay[] = ['day', 'evening', 'night'];
    onSetTimeOfDay(order[(order.indexOf(timeOfDay) + 1) % order.length]);
  };

  const cycleGround = () => {
    const order: GroundMapStyle[] = ['photo', 'pale', 'std'];
    onSetGroundStyle(order[(order.indexOf(groundStyle) + 1) % order.length]);
  };

  const cycleAutoSpeed = () => {
    const speeds = [1.0, 1.5, 2.0, 3.0];
    const next = speeds[(speeds.indexOf(autoDriveSpeed) + 1) % speeds.length];
    onSetAutoSpeed(next);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4">
      {/* Top Row */}
      <div className="flex items-start justify-between gap-3">
        {/* Top-Left: Car-Navi Turn Banner */}
        <div className="pointer-events-auto">
          <NavBanner />
        </div>

        {/* Top-Center: Current Road Pill */}
        <div className="hidden lg:flex flex-col items-center gap-1.5">
          <div className="px-4 py-1.5 rounded-full bg-slate-950/80 backdrop-blur-md border border-slate-700/80 text-xs font-semibold text-slate-100 shadow-lg flex items-center gap-2">
            <span>{telemetry.currentRoadName || '日本の一般道'}</span>
            {telemetry.isInTunnel && <span className="text-sky-300">トンネル</span>}
            {telemetry.isOnBridge && (
              <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px]">
                橋梁・高架
              </span>
            )}
            {loadingChunks > 0 && (
              <span className="flex items-center gap-1 text-[10px] text-sky-400">
                <Loader2 className="w-3 h-3 animate-spin" />
                読込中
              </span>
            )}
          </div>
        </div>

        {/* Top-Right: Quick Control Toolbar */}
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-1.5 max-w-[460px]">
          {/* Auto-Drive Toggle + Speed Multiplier */}
          {activeRoute && (
            <div className="flex items-center rounded-xl bg-slate-950/85 backdrop-blur-md border border-slate-700/80 p-0.5 shadow-lg">
              <button
                onClick={onToggleAutoDrive}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                  autoDriveEnabled ? 'bg-sky-500 text-slate-950' : 'text-slate-200 hover:bg-slate-800'
                }`}
                title="オートドライブ切替 (P)"
              >
                <Bot className="w-3.5 h-3.5" />
                自動運転
              </button>
              {autoDriveEnabled && (
                <button
                  onClick={cycleAutoSpeed}
                  className="px-2 py-1.5 text-[11px] font-bold text-sky-300 hover:text-white tabular-nums"
                  title="オートドライブ倍速切替"
                >
                  {autoDriveSpeed}x
                </button>
              )}
            </div>
          )}

          {/* Camera Mode */}
          <button
            onClick={onCycleCamera}
            className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-slate-950/85 hover:bg-slate-900 backdrop-blur-md border border-slate-700/80 text-xs font-medium text-slate-200 shadow-lg"
            title="視点切替 (C)"
          >
            <Camera className="w-3.5 h-3.5 text-sky-400" />
            <span>{CAMERA_LABEL[cameraMode]}</span>
          </button>

          {/* Time of Day */}
          <button
            onClick={cycleTime}
            className="p-2 rounded-xl bg-slate-950/85 hover:bg-slate-900 backdrop-blur-md border border-slate-700/80 text-slate-200 shadow-lg"
            title="時間帯切替（昼 / 夕 / 夜）"
          >
            {timeOfDay === 'day' ? (
              <Sun className="w-4 h-4 text-amber-300" />
            ) : timeOfDay === 'evening' ? (
              <Sunset className="w-4 h-4 text-orange-400" />
            ) : (
              <Moon className="w-4 h-4 text-indigo-300" />
            )}
          </button>

          {/* Ground Imagery Style */}
          <button
            onClick={cycleGround}
            className="flex items-center gap-1 px-2.5 py-2 rounded-xl bg-slate-950/85 hover:bg-slate-900 backdrop-blur-md border border-slate-700/80 text-xs font-medium text-slate-200 shadow-lg"
            title="地面表示切替（航空写真 / 淡色地図 / 標準地図）"
          >
            <Layers className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden sm:inline">{GROUND_LABEL[groundStyle]}</span>
          </button>

          {/* Project PLATEAU 3D Buildings Toggle */}
          <button
            onClick={onTogglePlateau}
            className={`flex items-center gap-1 px-2.5 py-2 rounded-xl backdrop-blur-md border text-xs font-medium shadow-lg transition ${
              plateauEnabled
                ? plateauAreas.length > 0
                  ? 'bg-emerald-950/85 border-emerald-500/60 text-emerald-200'
                  : 'bg-slate-950/85 border-sky-500/50 text-sky-200'
                : 'bg-slate-950/70 border-slate-700/80 text-slate-500'
            }`}
            title={
              plateauAreas.length > 0
                ? `Project PLATEAU LOD2 表示中 (${plateauAreas.join('・')})`
                : 'Project PLATEAU 実形状3D建物 ON/OFF（未整備エリアは国土地理院3D建物で自動補完）'
            }
          >
            <Building2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {plateauEnabled && plateauAreas.length > 0 ? `PLATEAU (${plateauAreas[0]})` : 'PLATEAU'}
            </span>
          </button>

          {/* Mapillary Real Street-View Preview Toggle */}
          <button
            onClick={() => setMapillaryOpen(!mapillaryOpen)}
            className={`flex items-center gap-1 px-2.5 py-2 rounded-xl backdrop-blur-md border text-xs font-medium shadow-lg transition ${
              mapillaryOpen
                ? 'bg-emerald-950/90 border-emerald-400/70 text-emerald-200'
                : 'bg-slate-950/85 border-slate-700/80 text-slate-200 hover:bg-slate-900'
            }`}
            title="Mapillary 実写ストリート写真プレビュー ON/OFF"
          >
            <Eye className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden sm:inline">実写</span>
          </button>

          {/* Landmark POI Signs Toggle */}
          <button
            onClick={onToggleLandmarks}
            className={`p-2 rounded-xl backdrop-blur-md border shadow-lg transition ${
              landmarksVisible
                ? 'bg-slate-950/85 border-emerald-500/50 text-emerald-300'
                : 'bg-slate-950/70 border-slate-700/80 text-slate-500'
            }`}
            title="目印ランドマーク看板 ON/OFF"
          >
            <MapPin className="w-4 h-4" />
          </button>

          {/* 3D AR Guide Toggle */}
          {activeRoute && (
            <button
              onClick={onToggleArGuide}
              className={`p-2 rounded-xl backdrop-blur-md border shadow-lg transition ${
                arGuideVisible
                  ? 'bg-slate-950/85 border-sky-500/50 text-sky-300'
                  : 'bg-slate-950/70 border-slate-700/80 text-slate-500'
              }`}
              title="3D路面ARナビガイド ON/OFF"
            >
              <Navigation className="w-4 h-4" />
            </button>
          )}

          {/* Voice Guidance Toggle */}
          <button
            onClick={onToggleVoice}
            className={`p-2 rounded-xl backdrop-blur-md border shadow-lg transition ${
              voiceEnabled
                ? 'bg-slate-950/85 border-slate-700/80 text-slate-200'
                : 'bg-slate-950/70 border-slate-700/80 text-slate-500'
            }`}
            title="日本語音声案内 ON/OFF"
          >
            {voiceEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          {/* Route Steps Warp Drawer */}
          {activeRoute && (
            <button
              onClick={() => setStepsDrawerOpen(!stepsDrawerOpen)}
              className={`flex items-center gap-1 px-2.5 py-2 rounded-xl backdrop-blur-md border text-xs font-medium shadow-lg transition ${
                stepsDrawerOpen
                  ? 'bg-sky-500/25 border-sky-400 text-sky-200'
                  : 'bg-slate-950/85 border-slate-700/80 text-slate-200 hover:bg-slate-900'
              }`}
              title="ルート工程表・分岐ワープ"
            >
              <ListOrdered className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">工程</span>
            </button>
          )}

          {/* Road Respawn */}
          <button
            onClick={onRespawn}
            className="p-2 rounded-xl bg-slate-950/85 hover:bg-slate-900 backdrop-blur-md border border-slate-700/80 text-slate-200 shadow-lg"
            title={activeRoute?.provider==='import'?'読み込んだルートへ復帰 (R)':'最寄り道路の左車線へ復帰 (R)'}
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          {/* Open Navigation Map Setup */}
          <button
            onClick={() => setSetupOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs shadow-lg transition"
            title="地図・目的地設定を開く (M)"
          >
            <MapIcon className="w-3.5 h-3.5" />
            地図・ナビ
          </button>

          <button
            className="rounded-xl bg-slate-950/85 border border-slate-700 px-2 py-2 text-xs text-slate-200"
            title="描画解像度・描画距離・PLATEAUの精度を切替"
            onClick={() => {
              setLow(!low);
              onQualityChange(!low);
            }}
          >
            画質 {low ? '軽量' : '標準'}
          </button>
          {/* Controls Help */}
          <button
            onClick={() => setControlsHelpOpen(!controlsHelpOpen)}
            className="p-2 rounded-xl bg-slate-950/85 hover:bg-slate-900 backdrop-blur-md border border-slate-700/80 text-slate-300 shadow-lg"
            title="操作ガイド"
          >
            <HelpCircle className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Center Toast Notification */}
      {toastMessage && (
        <div className="self-center px-4 py-2 rounded-full bg-slate-950/90 backdrop-blur-md border border-sky-500/50 text-xs font-medium text-sky-100 shadow-2xl">
          {toastMessage}
        </div>
      )}

      {/* Controls Help Overlay Card */}
      {controlsHelpOpen && (
        <div className="pointer-events-auto self-center w-[420px] max-w-[calc(100vw-2rem)] rounded-2xl bg-slate-950/95 backdrop-blur-xl border border-slate-700 p-4 shadow-2xl text-xs">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-bold text-sm text-white">キーボード・マウス操作ガイド</h2>
            <button
              onClick={() => setControlsHelpOpen(false)}
              className="text-slate-400 hover:text-white text-xs"
            >
              閉じる
            </button>
          </div>
          <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-slate-300">
            <div>
              <kbd className="kbd">W</kbd> / <kbd className="kbd">↑</kbd> アクセル
            </div>
            <div>
              <kbd className="kbd">S</kbd> / <kbd className="kbd">↓</kbd> ブレーキ・バック
            </div>
            <div>
              <kbd className="kbd">A</kbd> <kbd className="kbd">D</kbd> / <kbd className="kbd">←</kbd>{' '}
              <kbd className="kbd">→</kbd> ハンドル
            </div>
            <div>
              <kbd className="kbd">Space</kbd> サイドブレーキ
            </div>
            <div>
              <kbd className="kbd">Q</kbd> / <kbd className="kbd">E</kbd> ウインカー 左/右
            </div>
            <div>
              <kbd className="kbd">C</kbd> カメラ視点切替
            </div>
            <div>
              <kbd className="kbd">P</kbd> オートドライブ ON/OFF
            </div>
            <div>
              <kbd className="kbd">R</kbd> {activeRoute?.provider==='import'?'読み込んだルートへ復帰':'最寄り道路へ復帰'}
            </div>
            <div>
              <kbd className="kbd">[</kbd> / <kbd className="kbd">]</kbd> 前/次の分岐へワープ
            </div>
            <div>
              <kbd className="kbd">M</kbd> 地図・目的地変更
            </div>
            <div className="col-span-2 text-slate-400 pt-1 border-t border-slate-800">
              マウスドラッグ: 左右の安全確認（離すと正面へ戻ります）・ゲームパッド対応
            </div>
          </div>
        </div>
      )}

      {/* Right Route Steps Drawer */}
      <div className="pointer-events-auto">
        <RouteStepsDrawer onWarpToStep={onWarpToStep} />
      </div>

      {/* Bottom Row: Mapillary PiP + MiniMap + Attribution + SpeedCluster */}
      <div className="flex items-end justify-between gap-4">
        <div className="pointer-events-auto flex flex-col gap-2.5 items-start">
          <MapillaryPanel />
          <MiniMap />
        </div>

        <div className="pointer-events-auto text-center text-[10px] text-slate-200 bg-slate-950/60 backdrop-blur px-2.5 py-1 rounded-full border border-slate-800/70">
          <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">
            地理院タイル（国土地理院）
          </a>
          ・Project PLATEAU（国土交通省）を加工
          <br />
          <a href="https://openfreemap.org/" target="_blank" rel="noreferrer">
            OpenFreeMap
          </a>{' '}
          ·{' '}
          <a href="https://openmaptiles.org/" target="_blank" rel="noreferrer">
            © OpenMapTiles
          </a>{' '}
          ·{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
            © OpenStreetMap contributors
          </a>
          {activeRoute && (activeRoute.provider==='import'?' · インポート経路':activeRoute.provider === 'osm' ? ' · 端末内ナビ' : ' · 簡易ナビ')}
          <br />
          信号・標識・制限速度は推定
        </div>

        <div className="pointer-events-auto">
          <SpeedCluster />
        </div>
      </div>
    </div>
  );
};
