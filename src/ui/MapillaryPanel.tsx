import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Loader2,
  Maximize2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  buildMapillaryWebUrl,
  findNearbyMapillaryCandidates,
  getMapillaryToken,
  hydrateMapillaryPhoto,
  MapillaryApiError,
  saveMapillaryToken,
  validToken,
  mapillaryRetryMs,
  type MapillaryCandidate,
  type MapillaryPhoto,
} from '../data/mapillary/mapillaryService';
import { useSimStore } from '../store/simStore';
import { distanceMeters } from '../utils/geo';

// Auto-sync throttling (cuts Mapillary API calls by ~20-40x for safe public deployment)
const AUTO_SYNC_MIN_COOLDOWN_MS = 5000;

function getAutoSyncDistanceMeters(speedKmh: number): number {
  if (speedKmh >= 130) return 350;
  if (speedKmh >= 80) return 200;
  return 100;
}

function formatCapturedDate(ts: number | null): string {
  if (!ts) return '撮影日不明';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '撮影日不明';
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export const MapillaryPanel: React.FC = () => {
  const open = useSimStore((s) => s.mapillaryOpen);
  const setOpen = useSimStore((s) => s.setMapillaryOpen);
  const telemetry = useSimStore((s) => s.telemetry);
  const nav = useSimStore((s) => s.navProgress);

  const [token, setToken] = useState<string>(() => getMapillaryToken());
  const [tokenInput, setTokenInput] = useState<string>(() => getMapillaryToken());
  const [showSettings, setShowSettings] = useState<boolean>(() => !getMapillaryToken());
  const [targetMode, setTargetMode] = useState<'car' | 'next_turn'>('car');
  const [autoSync, setAutoSync] = useState<boolean>(true);
  const [fetchNonce, setFetchNonce] = useState(0);

  // Lazy hydration state: keep lightweight candidates and hydrate ONLY the single viewed photo!
  const [candidates, setCandidates] = useState<MapillaryCandidate[]>([]);
  const [hydratedById, setHydratedById] = useState<Record<string, MapillaryPhoto>>({});
  const [photoIdx, setPhotoIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingPhotoSwitch, setLoadingPhotoSwitch] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const lastQueryCoordRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastQueryModeRef = useRef<string>('');
  const lastFetchTsRef = useRef<number>(0);
  const lastHandledNonceRef = useRef<number>(0);
  const sequence = useRef(0);
  const photoSequence = useRef(0);
  const [retryAt, setRetryAt] = useState(0);
  useEffect(() => {
    if (!retryAt || !open || !autoSync) return;
    const timer = setTimeout(
      () => {
        setRetryAt(0);
        setFetchNonce((n) => n + 1);
      },
      Math.max(0, retryAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [retryAt, open, autoSync]);
  useEffect(
    () => () => {
      sequence.current++;
      photoSequence.current++;
      inFlightRef.current = false;
      lastQueryCoordRef.current = null;
    },
    [open, token, showSettings, targetMode],
  );
  const inFlightRef = useRef<boolean>(false);

  const targetCoord =
    targetMode === 'next_turn' && nav.active && nav.nextStep
      ? nav.nextStep.location
      : telemetry.geoCoord;

  const loadCandidatesAndFirstPhoto = useCallback(
    async (force = false) => {
      const currentToken = getMapillaryToken();
      if (!currentToken) {
        setShowSettings(true);
        return;
      }
      if (inFlightRef.current && !force) return;

      const now = Date.now();
      if (!force && lastQueryCoordRef.current && lastQueryModeRef.current === targetMode) {
        // 1) Enforce minimum 5-second cooldown between auto-sync fetches
        if (now - lastFetchTsRef.current < AUTO_SYNC_MIN_COOLDOWN_MS) return;
        // 2) Enforce speed-adaptive travel distance (100m city / 200m highway / 350m high-speed)
        const minDistM = targetMode === 'next_turn' ? 20 : getAutoSyncDistanceMeters(telemetry.speedKmh);
        const moved = distanceMeters(lastQueryCoordRef.current, targetCoord);
        if (moved < minDistM) return;
      }

      setRetryAt(0);
      const id = ++sequence.current;
      photoSequence.current++;
      setLoadingPhotoSwitch(false);
      setHydratedById({});
      setCandidates([]);
      inFlightRef.current = true;
      lastQueryCoordRef.current = { ...targetCoord };
      lastQueryModeRef.current = targetMode;
      lastFetchTsRef.current = now;
      setLoading(true);
      setErrorMsg(null);
      setErrorDetail(null);

      try {
        const list = await findNearbyMapillaryCandidates(
          targetCoord,
          telemetry.headingDeg,
          currentToken,
        );

        if (sequence.current !== id) return;
        if (list.length === 0) {
          setCandidates([]);
          setPhotoIdx(0);
          setErrorMsg('この地点の周辺にMapillary写真が見つかりませんでした');
          return;
        }

        // Lazy hydration: fetch ONLY the first valid photo (1 Entity API call instead of 8!)
        let firstPhoto: MapillaryPhoto | null = null;
        let firstValidIdx = 0;
        for (let i = 0; i < Math.min(3, list.length); i++) {
          const p = await hydrateMapillaryPhoto(list[i], currentToken);
          if (sequence.current !== id) return;
          if (p) {
            firstPhoto = p;
            firstValidIdx = i;
            break;
          }
        }

        setCandidates(list);
        setPhotoIdx(firstValidIdx);
        if (firstPhoto) {
          setHydratedById((prev) => ({ ...prev, [firstPhoto!.id]: firstPhoto! }));
        } else {
          setErrorMsg('周辺候補のサムネイルを取得できませんでした');
        }
      } catch (err) {
        if (sequence.current !== id) return;
        setCandidates([]);
        if (err instanceof MapillaryApiError) {
          setErrorDetail(err.detail);
          if (err.kind === 'rate_limit') {
            setErrorMsg('Mapillary の利用制限により取得を一時停止中です');
            setRetryAt(Date.now() + mapillaryRetryMs());
          } else if (err.kind === 'invalid_token') {
            setErrorMsg(
              '認証エラー：Client secret ではなく「Client Token / Access Token（MLY|...）」を入力してください（アプリ作成時の read 権限も要確認）',
            );
            setShowSettings(true);
          } else if (err.kind === 'api_error') {
            setErrorMsg('Mapillary API がエラーを返しました');
          } else {
            setErrorMsg('Mapillary への通信に失敗しました');
          }
        } else {
          setErrorMsg('Mapillary写真の取得に失敗しました');
          setErrorDetail(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (sequence.current === id) {
          inFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [targetCoord.lat, targetCoord.lng, telemetry.headingDeg, telemetry.speedKmh, targetMode],
  );

  // Trigger auto-sync / manual refresh (consume fetchNonce once so cooldown is never bypassed!)
  useEffect(() => {
    if (!open || !token || showSettings) return;
    const isForced = fetchNonce !== lastHandledNonceRef.current;
    if (isForced) {
      lastHandledNonceRef.current = fetchNonce;
    } else if (!autoSync && lastQueryCoordRef.current && lastQueryModeRef.current === targetMode) {
      return;
    }
    loadCandidatesAndFirstPhoto(isForced);
  }, [open, token, showSettings, autoSync, targetMode, fetchNonce, loadCandidatesAndFirstPhoto]);

  // Lazy-hydrate photo ONLY when user switches to an unhydrated index via < / >
  const selectPhotoIndex = async (nextIdx: number) => {
    if (candidates.length === 0) return;
    const wrapped = ((nextIdx % candidates.length) + candidates.length) % candidates.length;
    const requestId = ++photoSequence.current;
    setLoadingPhotoSwitch(false);
    setPhotoIdx(wrapped);
    const cand = candidates[wrapped];
    if (!cand || hydratedById[cand.id]) return;

    const currentToken = getMapillaryToken();
    if (!currentToken) return;
    setLoadingPhotoSwitch(true);
    try {
      const photo = await hydrateMapillaryPhoto(cand, currentToken);
      if (requestId !== photoSequence.current) return;
      if (photo) {
        setHydratedById((prev) => ({ ...prev, [photo.id]: photo }));
      }
    } catch (err) {
      if (requestId !== photoSequence.current) return;
      if (mapillaryRetryMs()) setRetryAt(Date.now() + mapillaryRetryMs());
      setErrorMsg(
        mapillaryRetryMs()
          ? '利用制限のため取得を一時停止中です'
          : '写真の取得に失敗しました。再試行してください。',
      );
    } finally {
      if (requestId === photoSequence.current) setLoadingPhotoSwitch(false);
    }
  };

  if (!open) return null;

  const activeCandidate = candidates[photoIdx] ?? null;
  const activePhoto = activeCandidate ? (hydratedById[activeCandidate.id] ?? null) : null;
  const trimmedInput = tokenInput.trim().replace(/^["']|["']$/g, '');
  const looksWrongFormat = trimmedInput.length > 0 && !validToken(trimmedInput);

  const handleSaveToken = (e: React.FormEvent) => {
    e.preventDefault();
    if (looksWrongFormat) return;
    saveMapillaryToken(tokenInput);
    const updated = getMapillaryToken();
    setToken(updated);
    setHydratedById({});
    setCandidates([]);
    setErrorMsg(null);
    setErrorDetail(null);
    if (updated) {
      lastQueryCoordRef.current = null;
      lastFetchTsRef.current = 0;
      setShowSettings(false);
      setFetchNonce((n) => n + 1);
    }
  };

  return (
    <>
      <div className="w-76 rounded-2xl overflow-hidden bg-slate-950/92 backdrop-blur-xl border border-slate-700/80 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800 bg-slate-900/70">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-100">
            <Camera className="w-3.5 h-3.5 text-emerald-400" />
            <span>実写プレビュー</span>
            <span className="text-[9px] font-medium px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
              Mapillary
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setShowSettings((v) => !v)}
              className={`p-1 rounded-md transition ${
                showSettings ? 'bg-sky-500/25 text-sky-300' : 'text-slate-400 hover:text-white'
              }`}
              title="Mapillaryトークン設定"
            >
              <KeyRound className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => loadCandidatesAndFirstPhoto(true)}
              disabled={loading || !token}
              className="p-1 rounded-md text-slate-400 hover:text-white disabled:opacity-40"
              title="現在地の写真を今すぐ再取得"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={() => setOpen(false)}
              className="p-1 rounded-md text-slate-400 hover:text-white"
              title="閉じる"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Target Switcher */}
        {!showSettings && token && (
          <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-slate-800/80 text-[10px]">
            <div className="flex gap-1">
              <button
                onClick={() => {
                  setTargetMode('car');
                  lastFetchTsRef.current = 0;
                  setFetchNonce((n) => n + 1);
                }}
                className={`px-2 py-0.5 rounded-md font-medium transition ${
                  targetMode === 'car'
                    ? 'bg-sky-500 text-slate-950'
                    : 'bg-slate-900 text-slate-400 hover:text-white'
                }`}
              >
                現在地
              </button>
              {nav.active && nav.nextStep && (
                <button
                  onClick={() => {
                    setTargetMode('next_turn');
                    lastFetchTsRef.current = 0;
                    setFetchNonce((n) => n + 1);
                  }}
                  className={`px-2 py-0.5 rounded-md font-medium transition ${
                    targetMode === 'next_turn'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-900 text-slate-400 hover:text-white'
                  }`}
                >
                  次の交差点
                </button>
              )}
            </div>
            <label
              className="flex items-center gap-1 text-slate-400 cursor-pointer"
              title="省通信モード：最低5秒間隔かつ100〜350m移動ごとに自動更新"
            >
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => setAutoSync(e.target.checked)}
                className="accent-sky-500 w-3 h-3"
              />
              自動追従
            </label>
          </div>
        )}

        {/* Body */}
        {showSettings || !token ? (
          <div className="p-3 space-y-2.5 text-[11px]">
            {errorMsg && (
              <div className="rounded-lg bg-rose-950/70 border border-rose-500/50 p-2 space-y-1 text-rose-200">
                <div className="flex items-start gap-1.5 leading-snug">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
                {errorDetail && (
                  <div className="font-mono text-[9px] text-rose-300/90 break-all pl-5">
                    詳細: {errorDetail}
                  </div>
                )}
              </div>
            )}

            <p className="text-slate-300 leading-relaxed">
              Developers 画面の{' '}
              <strong className="text-emerald-300">Access Token（MLY|... で始まる方）</strong>{' '}
              を入力してください。
              <span className="text-slate-400">（※ Client secret は不要です）</span>
            </p>

            <form onSubmit={handleSaveToken} className="space-y-2">
              <input
                type="password"
                autoComplete="off"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="MLY|1234567890|abcdef..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
              />
              {looksWrongFormat && (
                <div className="text-[10px] text-amber-300">
                  ※ 通常は <code className="font-mono">MLY|...</code> で始まります（Client secret
                  ではなく Access Token をコピーしてください）
                </div>
              )}
              <div className="flex gap-1.5">
                <button
                  type="submit"
                  disabled={looksWrongFormat}
                  className="flex-1 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs transition"
                >
                  保存して接続テスト
                </button>
                <a
                  href="https://www.mapillary.com/dashboard/developers"
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1 text-[10px]"
                >
                  取得画面
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </form>

            <a
              href={buildMapillaryWebUrl(targetCoord)}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-center gap-1.5 w-full py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-sky-300 text-[11px] font-medium transition"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              トークンなしで Mapillary Web を開く
            </a>
          </div>
        ) : (
          <div className="relative">
            {(loading || loadingPhotoSwitch) && !activePhoto ? (
              <div className="h-44 flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
                実写ストリート写真を読み込み中...
              </div>
            ) : activePhoto ? (
              <div className="relative h-44 bg-slate-900 overflow-hidden group">
                <img
                  src={activePhoto.thumb1024Url}
                  alt="Mapillary 実写ストリートビュー"
                  className="w-full h-full object-cover cursor-pointer"
                  onClick={() => setLightboxOpen(true)}
                />
                {loadingPhotoSwitch && (
                  <div className="absolute inset-0 bg-slate-950/50 flex items-center justify-center">
                    <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
                  </div>
                )}
                <button
                  onClick={() => setLightboxOpen(true)}
                  className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-950/75 hover:bg-slate-950 text-white opacity-85 group-hover:opacity-100 transition"
                  title="大きく表示"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>

                {candidates.length > 1 && (
                  <>
                    <button
                      onClick={() => selectPhotoIndex(photoIdx - 1)}
                      className="absolute left-1.5 top-1/2 -translate-y-1/2 p-1 rounded-full bg-slate-950/70 hover:bg-slate-950 text-white"
                      title="前の写真（クリック時に1枚取得）"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => selectPhotoIndex(photoIdx + 1)}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-full bg-slate-950/70 hover:bg-slate-950 text-white"
                      title="次の写真（クリック時に1枚取得）"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </>
                )}

                <div className="absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between text-[10px] px-2 py-1 rounded-lg bg-slate-950/75 backdrop-blur text-slate-200">
                  <span>
                    約{activePhoto.distanceM}m・{formatCapturedDate(activePhoto.capturedAt)}
                    {candidates.length > 1 ? ` (${photoIdx + 1}/${candidates.length})` : ''}
                  </span>
                  <a
                    href={activePhoto.viewerUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-emerald-300 hover:underline flex items-center gap-0.5 font-semibold"
                  >
                    © Mapillary
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </div>
              </div>
            ) : (
              <div className="p-3.5 text-center space-y-2">
                <p className="text-[11px] text-slate-300">
                  {errorMsg || '周辺の投稿写真が見つかりませんでした'}
                </p>
                {errorDetail && (
                  <p className="font-mono text-[9px] text-amber-300/90 break-all">詳細: {errorDetail}</p>
                )}
                <div className="flex items-center justify-center gap-3 pt-1">
                  <button
                    onClick={() => setShowSettings(true)}
                    className="text-[11px] text-slate-400 hover:text-white underline"
                  >
                    トークン確認
                  </button>
                  <a
                    href={buildMapillaryWebUrl(targetCoord)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:underline"
                  >
                    Mapillary Webで確認
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Fullscreen Lightbox Modal */}
      {lightboxOpen && activePhoto && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-6 pointer-events-auto"
          onClick={() => setLightboxOpen(false)}
        >
          <div
            className="relative max-w-4xl w-full rounded-2xl overflow-hidden border border-slate-700 bg-slate-900 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={activePhoto.thumb1024Url}
              alt="Mapillary 拡大実写ビュー"
              className="w-full max-h-[78vh] object-contain bg-black"
            />
            <div className="flex items-center justify-between px-4 py-2.5 text-xs text-slate-200 bg-slate-950">
              <span>
                撮影: {formatCapturedDate(activePhoto.capturedAt)} ・ 距離 約{activePhoto.distanceM}m ・
                方位 {activePhoto.compassAngle}° ({photoIdx + 1}/{candidates.length})
              </span>
              <div className="flex items-center gap-3">
                <a
                  href={activePhoto.viewerUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-400 hover:underline flex items-center gap-1"
                >
                  Mapillary公式ビューアで開く
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  onClick={() => setLightboxOpen(false)}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-white"
                >
                  閉じる
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
