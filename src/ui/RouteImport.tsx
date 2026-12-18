import { useMemo, useRef, useState } from 'react';
import { Download, FileUp, Loader2, Route, X } from 'lucide-react';
import { readTracks, importedPlan, type Track } from '../data/routing/importRoute';
import { formatDistanceJa, formatDurationJa, distanceMeters } from '../utils/geo';

export function useRouteImport() {
  const [file, setFile] = useState<{ name: string; tracks: Track[] } | null>(null);
  const [index, setIndex] = useState(0);
  const [reverse, setReverse] = useState(false);
  const [align, setAlign] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(0);
  const track = file?.tracks[index];
  const result = useMemo(() => {
    if (!track) return null;
    try {
      const plan = importedPlan(track, reverse, align);
      const sparse = track.points.some(
        (point, i) => i > 0 && distanceMeters(point, track.points[i - 1]) > 200,
      );
      return { plan, sparse };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [track, reverse, align]);
  function clear() {
    request.current++;
    setBusy(false);
    setFile(null);
    setIndex(0);
    setReverse(false);
    setError('');
  }
  async function load(files: FileList) {
    const selected = files.item(0);
    if (!selected) return;
    clear();
    if (files.length !== 1) {
      setError('ファイルは1つずつ選択してください。');
      return;
    }
    const id = request.current;
    setBusy(true);
    try {
      const tracks = await readTracks(selected);
      if (request.current === id) setFile({ name: selected.name, tracks });
    } catch (e) {
      if (request.current === id)
        setError(
          e instanceof Error && /[ぁ-龠]/.test(e.message)
            ? e.message
            : 'ファイルを開けません。形式や破損を確認してください。',
        );
    } finally {
      if (request.current === id) setBusy(false);
    }
  }
  return {
    file,
    index,
    setIndex,
    reverse,
    setReverse,
    align,
    setAlign,
    clear,
    load,
    busy,
    error: error || result?.error,
    plan: result?.plan ?? null,
    sparse: result?.sparse,
  };
}

export function RouteImport({
  data,
  voiceEnabled,
  onToggleVoice,
}: {
  data: ReturnType<typeof useRouteImport>;
  voiceEnabled: boolean;
  onToggleVoice: () => void;
}) {
  const { plan, file } = data;
  const input = useRef<HTMLInputElement>(null);
  const [hover, setHover] = useState(false);
  return (
    <div className="space-y-4 text-xs text-slate-300">
      <input
        ref={input}
        type="file"
        aria-label="ルートファイル"
        className="hidden"
        accept=".gpx,.kml,.kmz,.geojson,.json"
        onChange={(e) => {
          if (e.target.files) void data.load(e.target.files);
          e.target.value = '';
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setHover(true);
        }}
        onDragLeave={() => setHover(false)}
        onDrop={(e) => {
          e.preventDefault();
          setHover(false);
          void data.load(e.dataTransfer.files);
        }}
        className={`w-full rounded-xl border border-dashed flex flex-col items-center gap-2 py-5 transition [&>*]:pointer-events-none ${hover ? 'border-sky-300 bg-sky-900/50' : 'border-slate-600 bg-slate-900/70 hover:border-sky-400'}`}
      >
        {data.busy ? (
          <Loader2 className="animate-spin" />
        ) : (
          <FileUp className="text-sky-300" size={26} />
        )}
        <span className="font-semibold text-slate-100">
          {data.busy ? '読み込み中…' : 'ファイルを選択、またはここにドロップ'}
        </span>
        <span className="text-[11px] text-slate-400">GPX / KML / KMZ / GeoJSON　最大12MB</span>
      </button>
      {!file && !data.busy && (
        <a
          href={import.meta.env.BASE_URL + 'examples/shibuya-tokyo.gpx'}
          download
          className="flex items-center gap-1.5 text-sky-300 hover:underline"
        >
          <Download size={14} />
          サンプルGPXをダウンロード（渋谷 → 東京駅）
        </a>
      )}
      {file && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Route size={16} className="shrink-0 text-sky-400" />
            <span className="flex-1 truncate font-medium text-white">{file.name}</span>
            <button onClick={data.clear} aria-label="ファイルを解除" className="p-1 hover:text-white">
              <X size={16} />
            </button>
          </div>
          {file.tracks.length > 1 && (
            <label className="block text-slate-400">
              走行する区間
              <select
                value={data.index}
                onChange={(e) => data.setIndex(Number(e.target.value))}
                className="block mt-1 w-full rounded-lg p-2 bg-slate-900 border border-slate-700 text-white"
              >
                {file.tracks.map((t, i) => (
                  <option key={i} value={i}>
                    {i + 1}. {t.name}（{t.points.length}点）
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {data.error && (
        <p role="alert" className="text-amber-300 leading-relaxed">
          {data.error}
        </p>
      )}
      {plan && (
        <>
          <div className="rounded-xl border border-slate-800 p-3 bg-slate-900/80 space-y-2">
            <div className="flex items-baseline gap-2">
              <strong className="text-lg text-white">
                {formatDistanceJa(plan.totalDistanceMeters)}
              </strong>
              <span className="text-sky-300">{formatDurationJa(plan.totalDurationSeconds)}</span>
              <span className="ml-auto text-slate-400">時速40km換算</span>
            </div>
            {[plan.origin, plan.destination].map(({ coord }, i) => (
              <div key={i} className="flex items-center gap-2 tabular-nums">
                <span className={i ? 'text-rose-400' : 'text-emerald-400'}>
                  {i ? 'G 終点' : 'S 始点'}
                </span>
                {coord.lat.toFixed(5)}, {coord.lng.toFixed(5)}
              </div>
            ))}
            <p className="text-[11px] text-slate-400">
              軌跡 {plan.geometry.length.toLocaleString()}点 ・ 推定した曲がり角 {plan.steps.length - 2}
              か所
            </p>
          </div>
          {data.sparse && (
            <p className="text-amber-300">
              200m以上離れた点を直線で結ぶ区間があります。地図で経路を確認してください。
            </p>
          )}
          <div className="space-y-3">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={data.align}
                onChange={(e) => data.setAlign(e.target.checked)}
              />
              3D案内と自動運転の位置を道路に合わせる
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={voiceEnabled} onChange={onToggleVoice} />
              日本語音声案内
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={data.reverse}
                onChange={(e) => data.setReverse(e.target.checked)}
              />
              逆方向に走行
            </label>
          </div>
          <p className="text-[11px] text-amber-200 leading-relaxed">
            右左折は軌跡から推定します。一方通行などの通行規制は確認できません。
          </p>
        </>
      )}
      <p className="text-slate-400 leading-relaxed">
        道路に沿った軌跡を使用してください。ファイルは端末内で読み込みます。地図の表示には通信が必要です。
      </p>
    </div>
  );
}
