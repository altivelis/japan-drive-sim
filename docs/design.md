# 日本の道路3Dドライブシミュレーター 設計書

## 1. プロダクト概要・コンセプト

### 1.1 目的とユースケース
PCブラウザ上で動作し、**実際の地図データから日本の道路・地形・街並みをリアルタイムに3D再現して運転できるドライブシミュレーター**。

主な用途は以下の2つに特化する。
1. **遠方への車旅行の事前予習**: 初めて走る観光地・インターチェンジ・峠道・市街地の分岐や景観を事前に体験する。
2. **特定地域の道覚え（ルート習得）**: 引っ越し先・通勤経路・ペーパードライバー練習など、特定の交差点・車線構成・一方通行・目印となる建物（ランドマーク）を記憶する。

### 1.2 設計方針（レースゲームではなく「実地予習シミュレーター」）
- **日本の道路環境への完全対応**: 左側通行、右ハンドル視点、信号機・交差点名看板、一時停止標識、進行方向別通行区分（右折レーン等）、坂道・高低差、高架・トンネルを標準前提とする。
- **「道を覚える」ための支援機能**: リアルな再現に加えて、カーナビ風の経路ガイド（3D AR矢印＋HUD＋日本語音声）、ランドマーク強調、オートドライブによる下見、長い直線区間を飛ばして分岐点だけ練習できるステップワープ機能を備える。
- **APIキー不要のオープンデータ構成を基本線とする**: 個人開発・PCブラウザでそのまま動かせるよう、OpenStreetMap・国土地理院タイル・Project PLATEAU・OSRM/Valhalla 等のオープンデータをベースにしつつ、データ取得層を抽象化して将来の商用API連携も可能な設計とする。

---

## 2. システム全体アーキテクチャ

### 2.1 コンポーネント構成図

```mermaid
flowchart TB
    subgraph Browser["PC ブラウザ (React + TypeScript + Three.js)"]
        UI["UI / HUD 層 (React + Tailwind)\n・2D地図/ルート設定 (MapLibre GL JS)\n・カーナビHUD / レーンガイド / メーター\n・日本語音声案内 (Web Speech API)"]
        State["状態管理 (Zustand + EventBus)\n・車両テレメトリ / ナビ進行状態 / 設定"]
        Engine["3D シミュレーションエンジン (Three.js)\n・Floating Origin 座標系 (ENU)\n・チャンクストリーミング管理\n・車両物理 (Ackermann + 接地)\n・カメラ制御 / ARナビ描画 / AI交通"]
        Worker["Web Worker 群\n・OSM道路グラフ構築 & 交差点メッシュ生成\n・国土地理院DEM標高サンプリング\n・建物押し出し & ジオメトリ結合"]
        Cache["ローカルキャッシュ (IndexedDB)\n・OSMタイル / DEMタイル / ルート結果 / ユーザーメモ"]
    end

    subgraph External["外部データソース / API (Adapter層で抽象化)"]
        OSM["OpenStreetMap\n(Overpass API / ベクトルタイル)"]
        GSI["国土地理院タイル\n・標高タイル (DEM5A/5B/10B)\n・シームレス空中写真 / 地図タイル\n・住所検索API"]
        PLATEAU["国土交通省 Project PLATEAU\n(3D Tiles: 都市部の実形状建物)"]
        Routing["経路探索エンジン\n(OSRM / Valhalla)"]
        Geo["ジオコーディング\n(GSI住所検索 / Nominatim・Photon)"]
    end

    UI <--> State
    State <--> Engine
    Engine <--> Worker
    Worker <--> Cache
    Worker --> OSM
    Worker --> GSI
    Engine --> PLATEAU
    UI --> Routing
    UI --> Geo
    UI --> GSI
```

### 2.2 技術スタック選定

| レイヤー | 採用技術 | 選定理由 |
|---|---|---|
| ビルド / 言語 | **Vite + TypeScript** | 高速なHMR、厳密な型定義による地理座標・物理計算のバグ防止 |
| UI / HUD | **React 19 + Tailwind CSS** | 地図検索・ナビパネル・設定UIの高速構築 |
| 状態管理 | **Zustand** | 3Dループ外からの購読が軽量。高頻度更新（速度・座標等）はスロットルまたは購読分離でReact再描画を最小化 |
| 3Dレンダリング | **Three.js (直接クラス設計)** | 60fpsの物理/レンダーループ・動的チャンク破棄・WorkerからのBufferGeometry転送をReactライフサイクルから完全分離して安定化 |
| 2D地図 / ミニマップ | **MapLibre GL JS** | 軽快なWebGL 2D地図。国土地理院タイル・OSM・ルートポリライン・Heading-upミニマップを容易に実装可能 |
| 3D都市モデル (Phase 3) | **3d-tiles-renderer (NASA-AMMOS)** | Three.js上でProject PLATEAUの3D TilesをLOD付きでストリーミング描画 |
| 非同期計算 | **Web Workers** | 道路リボン生成・交差点テッセレーション・標高デコードを別スレッド化し、走行中のフレーム落ちを防止 |
| キャッシュ | **IndexedDB (`idb`)** | 公開API（Overpass / 国土地理院）への負荷軽減と、同じルートの再走行・復習の高速化 |
| 入力 | **Keyboard + Gamepad API** | PCキーボード標準対応に加え、コントローラー/ハンコンのアナログ操作へ拡張可能 |
| 音声案内 | **Web Speech API (`ja-JP`)** | 追加サーバー・課金なしで日本語ターンバイターン音声案内を実現 |

> **公開API運用上の注意とキャッシュプロキシ設計**
> Overpass API・国土地理院タイル・公開OSRMサーバーにはレート制限や大量リクエスト禁止規定がある。フロントエンド側で **(1) IndexedDBキャッシュ (2) 同時リクエスト数制限キュー (3) タイル単位の空間クエリ** を必須実装とし、本格運用時は軽量キャッシュプロキシ（Node.js / Cloudflare Workers）またはDockerで自前構築した `japan-latest.osm.pbf` ベースのOSRM/Valhallaに切り替える構成とする。

---

## 3. データソース設計（日本の道路・地形・街並み）

### 3.1 ハイブリッド・マップデータ構成

| データ種別 | プライマリソース | フォールバック / 補足 | 用途 |
|---|---|---|---|
| **道路ネットワーク・属性** | OpenFreeMap ベクトルタイル (OSMベース MVT / Z14, CDN高速配信) | 必要に応じ Overpass API で信号機・詳細レーン情報を補完可能 | 3D道路形状、左側通行車線、交差点、立体交差、道路名 |
| **交差点・信号・標識** | OSMノード (`highway=traffic_signals`, `highway=stop`, `crossing`, `name`) | 交差点名がない場合は道路名・方面(`destination`)で補完 | 3D信号機、交差点名看板、停止線・横断歩道、止まれ標識 |
| **標高・起伏（坂道）** | 国土地理院 標高タイル (`dem5a_png` / ZL15) | 無効値領域は `dem5b_png` → `dem10b_png` へ自動フォールバック | 坂道・峠の勾配、橋梁との高低差、地形メッシュ |
| **地面・景観テクスチャ** | 国土地理院 シームレス空中写真 (`seamlessphoto`) | 切り替え可：淡色地図 (`pale`) / 標準地図 (`std`) / OSM | 道路周囲の田畑・駐車場・河川・海・公園の実景再現 |
| **3D建物（都市部）** | Project PLATEAU 3D Tiles (Phase 3) | 未整備エリア・軽量モード時はOSM建物押し出し | ランドマーク視認性・リアルな街並み |
| **3D建物（全国共通）** | OSM `building` ポリゴン + `height` / `building:levels` | 階数不明時は用途別デフォルト高（住宅7m、商業12m等） | 全国すべての地域で建物形状・圧迫感を再現 |
| **目印POI** | OSM `amenity`, `shop`, `brand`, `railway=station` | コンビニ・GS・駅・大型施設を優先抽出 | 「角のコンビニを左折」等の視覚的ランドマーク表示 |
| **経路探索（ナビ）** | OSRM (`/route/v1/driving`) または Valhalla | インターフェース抽象化により切替可能 | ターンバイターン案内、推奨レーン、所要時間、リルート |
| **場所検索** | 国土地理院 住所検索API + Photon/Nominatim | 緯度経度直接入力・2D地図クリックにも対応 | 出発地・目的地・経由地の指定 |

### 3.2 標高タイルデコード仕様（国土地理院PNG形式）
国土地理院標高PNGタイルは各ピクセル `(R, G, B)` から標高 $h$ [m] を以下で算出する。

```ts
const x = (r << 16) + (g << 8) + b;
if (x === 8388608) return null; // 2^23 はデータなし（海面または欠損）
const elevationMeters = x < 8388608 ? x * 0.01 : (x - 16777216) * 0.01;
```

※ `dem5a_png` で `null` になったピクセルは `dem5b_png` → `dem10b_png` の順で補完し、それでも `null`（海域等）は `0m` とする。

---

## 4. 3Dワールド生成・座標系・ストリーミング設計

### 4.1 座標系と浮動原点（Floating Origin）
WebGLの32bit浮動小数点精度による長距離走行時のポリゴン揺れ（ジッター）を防ぐため、**ローカル接平面（ENU: East-North-Up）＋浮動原点方式**を採用する。

- **Three.js座標軸**:
  - `+X`: 東（East）
  - `+Y`: 上（Up / 標高 m）
  - `-Z`: 北（North）
- **原点基準の変換**:
  - 原点 `(originLat, originLng)` からの距離 `[m]` を算出し、常に原点付近に車両が存在する状態を保つ。
- **リセンタリング処理**:
  - 車両の原点からの水平距離 $\sqrt{x^2 + z^2} > 500\text{m}$ に達したフレームの末尾で、全チャンクのルートグループ・車両・カメラ・ナビガイド・AI車両を一括で `(-dx, 0, -dz)` 平行移動し、`originLat, originLng` を更新する。
  - これにより東京〜箱根など100km超のドライブでもサブミリ精度で描画できる。

### 4.2 チャンクストリーミング管理
Slippy Map タイル座標の **Zoom 16（緯度35°付近で約500m × 500m）** を1チャンクの単位とする。

```mermaid
stateDiagram-v2
    [*] --> Unloaded
    Unloaded --> Fetching : 車両から距離2タイル以内 または ルート先読み範囲
    Fetching --> Building : OSM/DEMデータ取得完了 (Cache Hit含む)
    Building --> Active : Web Worker でメッシュ生成完了・シーン追加
    Active --> Cached : 距離3タイル超 (シーンから除外、LRUメモリ保持)
    Cached --> Active : 再進入
    Cached --> Unloaded : LRU上限超過 (GPUバッファ dispose)
```

- **ルート先読み（Corridor Prefetch）**: ナビ経路設定時は、現在地周囲の `3×3` チャンクに加えて、進行方向のルート上前方 `1.5km` 分のチャンクを優先プリフェッチする。
- **タイル境界の継ぎ目処理**:
  - 地形メッシュは隣接タイルと辺の頂点標高を共有する（`N+1 × N+1` グリッドで境界サンプルを一致させる）。
  - タイル境界を跨ぐOSM道路Wayは、OSMの `wayId` をキーに重複生成を防ぎ、代表タイル（始点またはバウンディングボックス中心が属するタイル）が所有権を持つ方式にする。

### 4.3 日本の道路・交差点プロシージャル3D生成アルゴリズム

単なる帯の押し出しでは交差点の重なり（Zファイティング）や坂道の段差が発生するため、以下の5段階で高品質な道路メッシュを生成する。

1. **車線数・幅員の推論（日本の道路基準）**
   - `width` タグがあれば優先。
   - `lanes` がある場合：`lanes * laneWidth`（高速/国道 `3.5m`、一般道 `3.25m`、生活道路 `2.75m`）＋路肩 `0.5m × 2`。
   - タグ欠損時のデフォルトテーブル：
     - `motorway`: 片側2車線（一方通行扱い、幅 `8.5m`）
     - `trunk` / `primary`: 往復2車線（幅 `8.0m`）
     - `secondary` / `tertiary`: 往復2車線（幅 `6.5m`）
     - `residential` / `unclassified`: センターラインなし（幅 `4.5m`）
2. **標高サンプリングと縦断平滑化（Smooth Elevation Profile）**
   - 5mメッシュDEMをそのまま頂点高さに使うと微小な階段状ノイズで車が跳ねる。
   - 道路中心線を一定間隔（`4m〜8m`）でリサンプリングし、移動平均 / Catmull-Rom スプラインで縦断勾配を平滑化。
   - 路面は地形より `+0.08m` オフセットし、地形側のZファイティングを防ぐ（さらに道路法線に沿った簡易法面スカートを下方向に伸ばす）。
3. **立体交差（高架・橋梁・トンネル）の表現**
   - `layer` タグ（`-2` 〜 `+3`）と `bridge=yes`, `tunnel=yes` を解析。
   - `layer > 0` の高架は、前後の地上接続ノード（`layer=0`）から緩やかなランプ勾配（S字イージング）で `layer * 5.0m` の高さへ滑らかに接続し、側壁・ガードレール・一定間隔の橋脚を生成。
   - `tunnel=yes` は入口・出口のポータル構造とトンネル内壁・天井照明を生成し、走行中はトンネル内専用ライティングに切り替える。
4. **交差点メッシュの統合生成（Junction Tessellation）**
   - 次数3以上（または2本以上の異なる道路が交わる）ノードを交差点として抽出。
   - 接続する各道路の端点を交差点中心から道路幅に応じてセットバック（後退）させ、各道路の左右の路肩端点を角度順に結んで隅切りR付きの単一ポリゴンを生成。
   - 交差点内の標高は中心ノード標高と各接続端点の補間平面に合わせ、段差・Zファイティングを解消する。
5. **左側通行の路面標示＆道路付属物の自動配置**
   - **路面標示（UV + プロシージャルCanvas/シェーダー）**:
     - 中央線（黄実線 / 白破線 / 中央分離帯）
     - 外側線（白実線）、車線境界線（白破線）
     - 交差点手前の**停止線**および**横断歩道**
     - `turn:lanes` に基づく路面矢印（左折・直進・右折）を**左側通行順（左から順に進行車線）**で配置
   - **信号機・標識・青看**:
     - `highway=traffic_signals`: 交差点手前左側に日本式3灯信号機＋交差点名プレート（`name` タグをCanvasテクスチャ化）を配置。東西/南北方向で青・黄・赤のサイクルを同期制御。
     - `highway=stop`: 逆三角形の「止まれ」標識＋路面「止まれ」文字。
     - 主要交差点手前（50m〜100m）: 方面案内標識（青看）に路線番号（`ref`: 国道〇号）と接続道路名を自動描画。
   - **ランドマークPOI**:
     - コンビニ、ガソリンスタンド、駅、大型商業施設などのPOI位置に、特徴色のアクセント建物または視認可能な店舗名ラベル（距離フェード＆ON/OFF切替対応）を配置。

---

## 5. 車両物理・操作系・カメラ設計

### 5.1 車両物理モデル（安定性と実車感の両立）
広域ストリーミング環境で「チャンク境界で車が床下に落ちる」「歩道の微小な段差で吹き飛ぶ」といったゲームエンジンの典型的破綻を防ぐため、**路面高さフィールド直結型 Ackermann 車両物理**を採用する。

- **運動モデル**:
  - Bicycle / Ackermann モデルをベースに、ホイールベース `2.7m`、トレッド `1.55m`、最小回転半径 `5.2m`（日本の一般的な普通乗用車サイズ：全長4.5m × 全幅1.75m）を再現。
  - **速度感応ステアリング**: 低速時は最大舵角 `35°`（交差点の鋭角左折・車庫入れ感覚）、高速走行時（80km/h〜）は舵角を自動制限してキーボード操作でもふらつかない設計。
  - **勾配抵抗・エンジンブレーキ**: 路面の縦断勾配 $\theta$ から重力成分 $-mg\sin\theta$ を加味し、上り坂での減速感・下り坂での加速感を体感可能にする。
  - **姿勢表現**: 4輪位置の路面標高から車両のピッチ・ロール角を算出し、加速時のノーズアップ・制動時のノーズダイブ・旋回時のボディロールをバネダンパモデルで補間。
- **衝突・路外制御**:
  - 建物ポリゴンおよびガードレール/高架側壁に対して2.5Dの軽量コリジョン判定（押し戻し＋減速）を行う。
  - 道路から大きく逸脱しても操作不能にならないよう、ワンキー（`R`）で直近の道路の左側車線へ安全復帰できる。

### 5.2 PC操作系（キーボード / マウス / ゲームパッド）

| 操作 | キーボード (標準) | ゲームパッド (Gamepad API) | 備考 |
|---|---|---|---|
| アクセル | `W` / `↑` | RT (R2) | 押し続けで滑らかに加速 |
| ブレーキ / バック | `S` / `↓` | LT (L2) | 停車後さらに押し続けで自動リバース（AT車挙動） |
| ステアリング | `A` `D` / `←` `→` | 左スティック X | キー入力にランプ平滑化＋自動セルフセンタリング |
| サイドブレーキ | `Space` | B / ○ | 急停車・坂道停車 |
| ウインカー（左/右） | `Q` / `E` | LB / RB | 交差点での右左折練習用（旋回完了で自動キャンセル） |
| カメラ視点切替 | `C` | Y / △ | 運転席(右ハンドル) → ボンネット → 後方追従 → 俯瞰 |
| オートドライブ切替 | `P` | Start | ナビ経路に沿って自動運転（予習・下見モード） |
| 道路復帰 (リスポーン) | `R` | Select | 最寄り道路の左車線へ復帰 |
| 次の/前の分岐へワープ | `]` / `[` | 十字キー 右/左 | ナビ中の長距離スキップ予習用 |
| 2D全体地図オーバーレイ | `M` | — | 現在地確認・目的地変更 |
| 視点見回し (停止/走行中) | マウスドラッグ | 右スティック | 左右の安全確認・周囲の建物確認 |

### 5.3 カメラ視点モード
1. **運転席視点（デフォルト推奨 / 右ハンドル）**: 実際の国産車と同じ右側ドライバー位置（車体中心から右 `+0.38m`、高さ `1.22m`）。簡易ダッシュボード・ステアリング回転・Aピラー（透明度調整可）・画面上部ルームミラー（簡易後方ビュー）により、実車での視界・左折巻き込み感覚・標識の見え方をそのまま予習可能。
2. **ボンネット視点**: ピラーの遮蔽なく路面と車幅感覚を広く把握。
3. **後方追従視点（チェイスカメラ）**: 交差点全体の形状や自車の車線位置を客観的に把握。
4. **バードアイ視点（高角度俯瞰）**: 複雑な多差路・首都高ジャンクション等の構造理解用。

### 5.4 「道覚え・旅行予習」特化モード
- **オートドライブ（自動運転プレビュー）**: ルートポリラインに沿って左側車線・法定速度付近で自動走行。倍速（`1x` / `1.5x` / `2x` / `3x`）にも対応し、まずは流し見でルート全体を掴める。
- **分岐ポイント・ワープ**: ナビのターンバイターン一覧から任意の曲がり角をクリックすると、その交差点の `150m` 手前に即座にテレポートして練習開始できる。
- **時間帯・視界切替**: 昼（晴天） / 夕方（西日） / 夜間（ヘッドライト＋信号機・街灯発光）のプリセット切替。

---

## 6. カーナビ・経路ガイド機能設計

### 6.1 スタート地点＆目的地設定フロー
1. **マップ選択画面（起動時 または `M` キー）**:
   - 全画面の2D地図（MapLibre GL JS）を表示。
   - 検索バーから地名・住所・駅名・観光スポットを検索、または地図上を直接クリックして **出発地（S）**・**目的地（G）**・任意で **経由地** を指定。
   - **ルートモード選択**: おすすめ / 高速道路優先 / 一般道優先。
   - ルート計算結果（総距離・予想時間・主要通過道路・ステップ一覧）を地図上にプレビュー。
2. **ドライブ開始（スナップ処理）**:
   - 出発地が指定されたら、直近の道路セグメントへ車両をスナップ。
   - 目的地がある場合はルート第1セグメントの進行方向へ車両向きを自動設定し、**左側車線の中央**に配置。
   - 目的地なしの「フリードライブ」もワンクリックで開始可能。

### 6.2 経路ガイド表現（3D AR + 2D HUD + 音声）

#### PC画面 HUD レイアウト設計

```text
+-------------------------------------------------------------------------+
| [ ↗ 300m先 右折 ]                 [ 現在の道路: 国道246号 (青山通り) ]   |
| [ 表参道交差点 ]                  [ ☀昼 | Auto:OFF | 1.0x | ⚙設定 ]    |
| [ ← | ↑ | (↗) ] ← 推奨車線ガイド                                        |
|  その先 180m 左折                                                        |
|                                                                         |
|                           ( 3D ドライブビュー )                          |
|                    路面に発光ARガイドライン >>> と                       |
|                    交差点手前に3D右左折ガイドマーカー                     |
|                                                                         |
| +-------------------+                             +-------------------+ |
| |  2D ミニマップ     |                             |  [50]  42 km/h    | |
| |  (Heading-Up)     |                             |  ギア: D   勾配+3% | |
| |  ルート線 + 自車   |                             |  残 12.4km / 24分 | |
| +-------------------+                             +-------------------+ |
+-------------------------------------------------------------------------+
```

- **3D ARナビガイド（路面投影＆空間マーカー）**:
  - 車両前方 `5m`〜`150m` のルート上に、半透明のシアン/ブルー系シェブロン帯（アニメーションする流れ矢印）を描画。
  - 右左折・分岐ポイントの地点には、上空に浮かぶ方向矢印マーカーと交差点距離ラベルを表示（視界の邪魔にならないようON/OFF・不透明度設定可）。
  - OSM/ルーティング結果に `lanes` 情報がある場合は、推奨車線側の路面にハイライトを表示。
- **日本語音声ガイダンス（Web Speech API）**:
  - 発話タイミングのステートマシン管理（重複発話防止）：
    - `500m手前`（幹線・高速）: 「およそ500メートル先、〇〇交差点を右折です」
    - `150m手前`（一般道）: 「まもなく、右方向です」
    - `通過後`: 次のステップ距離が近い場合のみ連続案内（「続いて100メートル先、左折です」）
    - `目的地到着（30m以内）`: 「目的地周辺に到着しました」
- **ルート逸脱検知＆自動リルート**:
  - 車両位置とアクティブなルートポリラインとの最短距離を毎秒評価。
  - `45m` 以上の逸脱が `3秒` 継続した場合（または逆走検知時）、現在位置と進行方位（`bearings`）をパラメータにルーティングAPIを再呼び出しして自動リルート。
- **ステップ一覧＆予習メモ（サイドドロワー）**:
  - 右サイドに開閉可能な「ルート工程表」を配置し、任意の分岐ステップへワンクリックでワープ可能。
  - ユーザーが特定地点に「ここは左車線維持」「右折矢印信号あり」等のカスタムメモピンを登録でき、`IndexedDB` に永続化。3D走行中に近づくとトースト通知・3Dピンでリマインドする。

---

## 7. コアデータモデル定義（TypeScript設計）

```ts
// 地理座標
export interface GeoCoord {
  lat: number;
  lng: number;
  alt?: number; // 標高 [m]
}

// 道路種別
export type RoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'residential'
  | 'unclassified'
  | 'service';

// レーン進行方向 (OSM turn:lanes 準拠)
export type TurnDirection =
  | 'left'
  | 'slight_left'
  | 'through'
  | 'slight_right'
  | 'right'
  | 'reverse'
  | 'none';

// 道路セグメント (チャンク内グラフのエッジ)
export interface RoadSegment {
  id: string;                 // OSM wayId + split index
  osmWayId: number;
  name?: string;              // 例: "国道246号", "明治通り"
  ref?: string;               // 例: "246"
  roadClass: RoadClass;
  points: GeoCoord[];         // 中心線ポリライン (標高補間済み)
  oneway: boolean;
  totalLanes: number;
  forwardLanes: number;       // 進行方向車線数
  backwardLanes: number;      // 対向車線数
  widthMeters: number;
  turnLanesForward?: TurnDirection[][];
  turnLanesBackward?: TurnDirection[][];
  maxSpeedKmh?: number;
  layer: number;              // 0: 地上, >0: 高架/橋, <0: 地下/トンネル
  isBridge: boolean;
  isTunnel: boolean;
}

// 交差点ノード
export interface IntersectionNode {
  id: string;
  osmNodeId: number;
  coord: GeoCoord;
  connectedSegmentIds: string[];
  hasTrafficSignal: boolean;
  signalName?: string;        // 例: "渋谷駅前"
  hasStopSign: boolean;
}

// ナビゲーション1ステップ
export interface NavStep {
  index: number;
  maneuverType:
    | 'depart'
    | 'turn'
    | 'merge'
    | 'fork'
    | 'roundabout'
    | 'off_ramp'
    | 'arrive';
  modifier?: 'left' | 'slight_left' | 'straight' | 'slight_right' | 'right' | 'uturn';
  location: GeoCoord;
  distanceMeters: number;
  durationSeconds: number;
  roadName: string;
  intersectionName?: string;
  lanes?: Array<{
    indications: TurnDirection[];
    valid: boolean;           // 推奨車線かどうか
  }>;
  instructionJa: string;      // 日本語表示・音声テキスト
}

// ルート全体
export interface RoutePlan {
  id: string;
  origin: { coord: GeoCoord; label: string };
  destination: { coord: GeoCoord; label: string };
  waypoints: Array<{ coord: GeoCoord; label: string }>;
  geometry: GeoCoord[];       // 高解像度ルートポリライン
  totalDistanceMeters: number;
  totalDurationSeconds: number;
  steps: NavStep[];
}

// 車両ランタイム状態
export interface VehicleState {
  localPos: [number, number, number];
  geoCoord: GeoCoord;
  headingRad: number;         // 北=0, 時計回り正
  speedMs: number;
  steerAngleRad: number;
  gear: 'P' | 'D' | 'R';
  turnSignal: 'off' | 'left' | 'right';
  slopePercent: number;
  currentRoadName?: string;
  speedLimitKmh?: number;
  autoDriveEnabled: boolean;
}
```

---

## 8. ディレクトリ構成案

```text
project/
├── docs/
│   └── design.md                  # 本設計書
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── src/
    ├── main.tsx
    ├── App.tsx
    ├── types/                     # 共通型定義 (geo, road, nav, vehicle)
    ├── config/                    # エンドポイント設定・日本道路デフォルト定数
    ├── data/                      # 外部データ取得・抽象化レイヤー (Adapters)
    │   ├── cache/                 # IndexedDB キャッシュ管理
    │   ├── osm/                   # Overpass クライアント & OSMパーサー
    │   ├── elevation/             # 国土地理院 DEM タイルデコーダ & 補間器
    │   ├── routing/               # OSRM / Valhalla ルーティング Adapter & 日本語案内生成器
    │   ├── geocoding/             # 国土地理院住所検索 / Nominatim Adapter
    │   └── plateau/               # Project PLATEAU 3D Tiles カタログ解決 (Phase 3)
    ├── workers/                   # Web Workers
    │   ├── chunkBuilder.worker.ts # タイル単位の道路・交差点・地形・建物ジオメトリ生成
    │   └── geometry/              # 道路リボン、交差点テッセレーション、建物押し出し、標高平滑化
    ├── engine/                    # Three.js シミュレーションコア (React非依存)
    │   ├── SimEngine.ts           # メインループ (固定タイムステップ物理 + 描画)
    │   ├── GeoOrigin.ts           # ENU 座標変換 & Floating Origin リセンタリング
    │   ├── ChunkManager.ts        # 動的ロード/アンロード・ルート先読み管理
    │   ├── VehicleController.ts   # Ackermann 車両物理・路面接地・コリジョン
    │   ├── AutoDriver.ts          # ルート追従オートドライブ制御
    │   ├── CameraRig.ts           # 運転席/ボンネット/追従/俯瞰カメラ制御
    │   ├── InputManager.ts        # Keyboard / Mouse / Gamepad API 統合
    │   ├── NavOverlay3D.ts        # 3D路面AR矢印・交差点マーカー描画
    │   ├── TrafficManager.ts      # 信号サイクル・AI一般車 (Phase 3-4)
    │   └── EnvironmentRig.ts      # 空・太陽光・昼夕夜プリセット・ヘッドライト
    ├── navigation/                # カーナビロジック
    │   ├── NavTracker.ts          # ルート上の進捗追跡・ステップ遷移・逸脱検知
    │   └── VoiceGuide.ts          # Web Speech API 日本語音声キュー
    ├── store/                     # Zustand ストア (simStore, navStore, settingsStore, memoStore)
    └── ui/                        # React UI / HUD コンポーネント
        ├── MapSelectorModal.tsx   # 出発地・目的地検索 & MapLibre ルート選択画面
        ├── DrivingHUD.tsx         # 走行中HUDルートコンテナ
        ├── NavBanner.tsx          # 左上 ターンバイターン & レーンガイド
        ├── MiniMap.tsx            # 左下 Heading-up ミニマップ
        ├── SpeedCluster.tsx       # 右下 速度計・制限速度・勾配・到着予測
        ├── RouteStepsDrawer.tsx   # 右開閉 工程一覧・分岐ワープ・メモピン管理
        └── SettingsPanel.tsx      # 視点・時間帯・航空写真/地図切替・操作ガイド
```

---

## 9. パフォーマンス・品質設計目標（PCブラウザ）

| 項目 | 目標値 / 基準 | 実現手段 |
|---|---|---|
| フレームレート | **60 FPS 維持**（一般的な内蔵GPU搭載PCでも 30〜60 FPS） | Web Worker でのメッシュ生成、チャンク単位のマテリアル統合（DrawCall削減：`InstancedMesh` を信号機・標識・街灯・樹木に活用） |
| 初回開始待ち時間 | 地点指定後 **2〜4秒以内** で走行開始 | 出発地タイル（1枚）と標高を最優先ロードし、周辺8タイルを非同期ストリーミング |
| メモリ使用量 | ブラウザタブ **1GB 未満** | アクティブ範囲外のチャンクは `geometry.dispose()` / `material.dispose()` / `texture.dispose()` を徹底 |
| 長距離走行精度 | 100km走行でもジッターなし | 500m閾値の Floating Origin リセンタリング |
| API礼儀・安定性 | 同一領域の再取得ゼロ | IndexedDB 永続キャッシュ + 同時リクエスト並列数上限（例: 2〜4並列）+ リトライ制御 |

---

## 10. リスクと技術的課題への対策

1. **Overpass API の混雑・レート制限（429 / 504）**
   - 対策: 複数の公開Overpassミラーエンドポイントのフォールバック＋リクエスト間隔スロットリング＋IndexedDBキャッシュを初期実装。本格運用時はOSMベクトルタイル（OpenFreeMap / 自前PMTiles）または軽量キャッシュサーバーへ差し替えられるAdapter構造にする。
2. **OSMの車線・標識データの地域差（都市部は詳細、地方は疎）**
   - 対策: `lanes` や `turn:lanes` がない道路でも破綻しない推論ルール（日本基準幅員＋交差点角度からの標準矢印補完）を用意し、ナビUIもレーン情報がない場合は通常の右左折案内へ自然にフォールバックする。
3. **複雑な立体交差（首都高・ジャンクション）の重なり・接続エラー**
   - 対策: 車両は「現在走行中の道路セグメントID＋`layer`」を記憶し、高架上を走行中は地上道路の標高へ吸着せず、接続ノードを共有する同一/連続レイヤーの道路のみへ遷移するグラフベース接地を採用する。
4. **著作権・出典表記の遵守**
   - 対策: 画面隅および情報モーダルに、使用しているデータソース（`© OpenStreetMap contributors`, `地理院タイル（国土地理院）`, `Project PLATEAU（国土交通省）` 等）の出典クレジットを規約通り常時表示する。

---

## 11. 段階的開発ロードマップ

### Phase 1: MVP — 地図・ナビ設定付き 3Dドライブシミュレーター
- Vite + React + TypeScript + Three.js + MapLibre GL JS の基盤構築
- 2D地図上で場所検索/クリックによる出発地・目的地設定と経路探索（Valhalla / OSRM、おすすめ・高速・一般道切替）
- 国土地理院 標高タイル（DEM5A/5B/10B）＋ 空中写真/地図テクスチャによる3D地形チャンク生成
- OpenFreeMap OSMベクトルタイルからの左側通行道路・交差点・建物・ランドマークPOIの高速3D生成
- Floating Origin による連続チャンクストリーミングと路面接地 Ackermann 車両物理（キーボード・Gamepad対応）
- 運転席（右ハンドル）/ ボンネット / 後方追従 / 俯瞰カメラ切替
- 3D路面ARガイドライン・交差点マーカー・ターンバイターンHUD・Heading-upミニマップ・日本語音声案内・自動リルート
- オートドライブ（倍速プレビュー）＆ 任意の分岐点へワープする予習機能・昼夕夜プリセット

### Phase 2: 日本の街並みリアリティ＆ランドマーク強化
- Overpass補完またはカスタムタイルによる実信号機サイクル・交差点名看板・止まれ標識・青看の精緻化
- Project PLATEAU 3D Tiles 統合（都市部実形状建物＋未整備エリア自動フォールバック）
- レーン別矢印標示の強化とバックミラー表示

### Phase 3: 交通流＆学習パーソナライズ
- 左側通行AI一般車両（先行車・対向車、信号停止・車間維持）
- ユーザー独自メモピン（「右折注意」等）の保存と走行中リマインド
- ルートのお気に入り保存・共有（JSON / GPXインポート・エクスポート）
