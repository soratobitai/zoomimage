# ZOOM IMAGE for X(Twitter) 開発メモ

X（Twitter）の投稿画像を最大 10 倍まで拡大し、オリジナル画像をダウンロードできるようにするブラウザ拡張。Chrome（Manifest V3）と Firefox（Manifest V2）に対応する。拡大の表示には PhotoSwipe 5.4.3 を使う。

利用者の操作：タイムラインの画像をクリックして X のビューアを開き、その画像をもう一度クリックすると拡大画面（PhotoSwipe）が開く。

## 構成

```
zoomimage/
├─ extension/            拡張本体（Chrome・Firefox 共通）
│  ├─ manifest.json      共通の manifest（Chrome 用の MV3 そのもの）
│  ├─ main.js            画像：クリックの検知、拡大画面、ダウンロード
│  ├─ video.js           動画：その場で拡大する（main.js のあとに読み込む）
│  ├─ main.css           ズームカーソル
│  ├─ icons/
│  └─ photoswipe/        PhotoSwipe 5.4.3 の本体と CSS（npm の dist と同じもの。改変しない）
├─ tools/
│  ├─ chrome.js          Chrome ウェブストア用の ZIP を作る
│  └─ firefox.js         manifest を Firefox 用に変換して、ZIP を作る・ストアに提出する・開発用に起動する
├─ test/
│  ├─ fixture.html       X の画面の構造（旧UI・新UI・タイムライン）を再現したページ
│  └─ run.js             fixture.html で拡張の動きを確かめる（Chrome と Firefox）
├─ docs/handoff.md       このメモ
└─ images/               ストア用の画像の元データ（git に入れない。公開リポジトリで、他人の投稿が写ったキャプチャや PSD を含むため）
```

- Firefox だけの項目（MV2 への変換、pbs.twimg.com への権限、拡張の ID、データ収集の申告）は、共通の manifest には書かず、`tools/firefox.js` がコピーにだけ足す（Chrome で「認識できないキー」の警告が出ないようにするため）
- Firefox 版を MV3 にしないのは、既存の利用者でサイトへのアクセス権限が外れるおそれがあるため。Firefox は MV2 を廃止する予定もない
- 改行は LF にそろえる（`.gitattributes`）。CRLF が混ざると、チェックアウトのたびに ZIP の中身が変わるため

## コマンド

| コマンド | 内容 |
|---|---|
| `npm test` | Chrome と Firefox で、再現したページを使って動きを確かめる（`npm test -- chrome` で Chrome だけ） |
| `npm run dev:firefox` | Firefox で拡張を読み込んで起動する。`extension/` を保存すると自動で読み込み直す。プロフィールは `.dev/firefox-profile` に残るので、X へのログインは次回も保たれる |
| `npm run pack:chrome` | `dist/` に Chrome ウェブストア用の ZIP を作る |
| `npm run pack:firefox` | Mozilla の検査ツールにかけてから、`dist/` に Firefox 用の ZIP を作る |
| `npm run release:firefox` | Firefox 用の ZIP を作って、新しい版として AMO に提出する |

- Chrome で試すときは、`chrome://extensions` でデベロッパーモードをオンにし、「パッケージ化されていない拡張機能を読み込む」で `extension/` を選ぶ。変えたら拡張を再読み込みしてから、X のページも再読み込みする
- `npm test` は、インストール済みの Chrome と Firefox をヘッドレスで使う。場所が違うときは環境変数 `CHROME_PATH` / `FIREFOX_PATH` で指定する

## 動きの仕組み（`extension/main.js`）

- `document` の `click` をキャプチャで受け、クリックされた要素が次をすべて満たせば、PhotoSwipe を開く（`isTargetImage`）
  - `img` 要素
  - `src` が `https://pbs.twimg.com/media/` の画像（投稿の画像。絵文字やアイコンを除く）
  - X の画像ビューアの中（`#layers, [role="dialog"]`。旧UIは `#layers`、新UIは `[role="dialog"]`）
  - `a` 要素の中ではない（ビューア内の返信の画像などを除く）
- PhotoSwipe は本体（`photoswipe.umd.min.js`）だけを使う。PhotoSwipe Lightbox（ページの画像の一覧と結びつける部品）は、1 枚を開くだけなので使わない（v1.1.4 までは使っていた）
- 拡大画面が開いている・開く準備中のとき、読み込み中（`naturalWidth` が 0）のときは開かない
- 拡大する画像（`slideData`）
  - 新UIのビューアは、画面を埋める大きさに縮小した画像を表示している（`srcset`。下の「X の画面の構造」を参照）。表示中の画像（`currentSrc`）が縮小されていれば、オリジナル（`name=orig`）を出す
  - 縮小されているかは、表示中の画像の実際の大きさが、URL の `name` の上限（small 680、medium 1200、large 2048、`<数>x<数>` はその数）に届いているかで決める。上限がわからない `name` は、縮小されているものとして扱う
  - `srcset` で選ばれた画像の `naturalWidth` は、表示の大きさに合わせて補正された値で、実際の画素数ではない（680px の候補を 640px で表示すると 640）。そのため、表示中の画像を `src` だけで読み込み直して実際の大きさを取る（キャッシュにあるので、すぐに取れる）
  - オリジナルの大きさは、読み込み終わる前（大きさがわかった時点）に取って、すぐに開く。読み込み中は表示中の画像を仮に出す（PhotoSwipe の `msrc`）。大きさを測る読み込みと PhotoSwipe の読み込みは、ブラウザが 1 回の通信にまとめる（Chrome と Firefox で確かめた）
  - オリジナルは、表示中の形式 → jpg → png の順に試す。3 秒以内に大きさが取れなければ、その読み込みを止めて（使わない画像を裏で読み込み続けないため）、表示中の画像を出す。待っている間は、画像のカーソルを `progress` にする
  - 待っている間に X のビューアが閉じられた（クリックした画像がページから消えた）ら、拡大画面を開かない
  - 大きさは読み込みの途中でわかる。2026-12 に、実際のオリジナル（2880×2160、約 520KB）を 2Mbps 相当で読み込んで計ったところ、大きさがわかったのは Chrome で約 0.3 秒、Firefox で約 0.1 秒後で、読み込み終わったのは約 2.2 秒後だった
  - v1.1.4 までは表示中の画像をそのまま、補正された `naturalWidth` で出していたため、新UIでは縮小された画像が、等倍より小さく表示されていた
- ズームカーソルは `main.css` で付ける。条件は `isTargetImage` と同じ（変えるときは両方変える）
- ダウンロード：画像の URL を `?format=<形式>&name=orig` にしてオリジナルを取得する。形式は URL の `format` を先に試し、取れなければ jpg、png の順に試す
  - 取得中はボタンを押せない（連打で何度も保存しないため）。取れなかったら、ボタンを 3 秒間赤くし、`title` を「Download failed」にする
  - 保存に使った一時 URL は 60 秒後に解放する（すぐに解放すると、ブラウザによっては保存が始まる前に消えてしまうため）
- 保存するファイル名は、ページの URL から作る

  | ページの URL | ファイル名 |
  |---|---|
  | `/<ユーザー>/status/<投稿ID>/photo/<番号>` | `<ユーザー>_<投稿ID>_<番号>.<取れた形式>` |
  | `/<ユーザー>/status/<投稿ID>/…`（番号なし。新UIの `/mediaviewer` など） | `<ユーザー>_<投稿ID>_<画像のID>.<取れた形式>` |
  | それ以外 | `<画像のID>.<取れた形式>` |

  画像の ID は、画像の URL（`pbs.twimg.com/media/<画像のID>`）から取る。v1.1.4 までは、数字だけのユーザー名で投稿 ID を取り違えたり、取れない部分が空になったりしていた

## 動画の拡大（`extension/video.js`）

- 動画は、配信を小分けにして流す方式（HLS を Media Source Extensions で再生）で、`video` の URL はページの中だけで使える一時的なもの（`blob:`）。元の動画ファイルの URL は X の内部データにしかなく、拡張からは安全に取り出せない。そのため画像のように PhotoSwipe には渡さず、X のプレイヤーの映像（`video` 要素）そのものを CSS で拡大する。再生や操作は X のプレイヤーのものをそのまま使う
- 新UIでは、動画をクリックしてもビューアは開かず、タイムラインや投稿ページの中でその場で再生される。そのため、ビューアの中だけでなく、タイムラインや投稿ページの動画も対象にする
- 操作（最大 10 倍、カーソルの位置を中心に拡大・縮小。縮小しきったら元に戻す）

  | 場所 | 拡大の操作 |
  |---|---|
  | タイムライン・投稿ページ | Shift+ホイール（ホイールだけではページのスクロールのまま） |
  | X のビューアの中（投稿＝ビューア内の返信の中は除く） | ホイールだけ（ビューアではページがスクロールしないため） |
  | 全画面表示中（X のプレイヤーの全画面ボタン） | ホイールだけ |

  - Shift を押したホイールは、ブラウザによって横向き（`deltaX`）になるので、`deltaY` が 0 なら `deltaX` を使う
  - Ctrl・Alt・Meta を押したホイールは、ブラウザの機能（ページの拡大など）のままにする。Alt は、Windows で離したときにブラウザのメニューにフォーカスが移ることがあるので使わない
  - ホイールだけのときも、横向きのホイール（ビューアの画像の切り替え）と、拡大していない動画を縮小する向きのホイールは、そのまま X に渡す
- 動画の探し方：マウスの下の要素（映像の上に重なった X の操作部品。新UIでは `button[aria-hidden=true]`）から祖先へたどり、その中にあって、マウスの位置にある `video` を探す。投稿（`article`）・ビューア（`[role="dialog"]`・`#layers`）の外までは探さない。`inert` の中の動画（ビューアの表示していない画像）は除く
  - 動画が見つかった枠（マウスの下の要素と動画の両方を含む要素）が、動画とほぼ同じ大きさ（縦横とも 1.5 倍まで＝プレイヤーそのもの）のときだけ対象にする。実際の X では、固定表示のヘッダーとタイムラインが同じ大きな枠の中にあるので、こうしないとヘッダーの上で下の動画を拡大してしまう（リリース前のレビューで見つけた。再現ページも、ヘッダーと投稿の一覧を同じ枠に入れる形にした）
  - Shift を押していない普通のスクロールでは、ビューアの中か全画面表示中でなければ、動画を探さずに抜ける（タイムラインのスクロールのたびに探さないように）
- 拡大のしかた：`video` に `transform-origin: 0 0` と、`translate`・`scale`（個別の変形のプロパティ）を付ける。映像がプレイヤーの枠を埋めたままの範囲でしか動かさない。はみ出さないよう、親要素を `overflow: hidden` にする。書き換えたスタイルは覚えておき、元に戻すときに戻す。拡大前の位置と大きさは、今の位置と拡大率から毎回計算する（タイムラインはスクロールするので、覚えておくとずれる）
- ドラッグ：拡大中は、映像の上のドラッグで見る位置を動かす。操作部品（ボタン（映像の上に重なった `aria-hidden` のものを除く）、シークバー `[role="slider"]` など）の上ではドラッグしない。4px 以上動いたらドラッグとみなし、そのあとのクリックを止める（X が再生・一時停止しないように）。動かさずにクリックしたときは、X の再生・一時停止のまま。ウィンドウの外でボタンを離すと `pointerup` が届かないので、ボタンが押されていない `pointermove` が来たらドラッグを終える
- 元に戻す：Esc（このときの Esc は止めて、X のビューアを閉じない。入力欄など文字を入力する場所で押した Esc は、拡大を戻さずに X に届ける）、全画面表示の切り替え、ビューアの中の動画では左右の矢印キー（ビューアの切り替え。タイムラインでは矢印キーは X の早送り・巻き戻しなので戻さない）。拡大した動画がページから消えたり、`inert` の中に入ったりしたら（ビューアを閉じた・切り替えた・スクロールで消えた）、次の操作のときに元に戻す
- カーソル：Shift を押している間は動画の上で虫眼鏡（`zoom-in`）、拡大中の動画の上ではつかむ手（`grab`。操作部品の上では X のカーソルのまま）、ドラッグ中はつかんでいる手（`grabbing`）にする
  - 映像の上には X の操作部品が重なっていて、カーソルはそれで決まる。X の要素を書き換えないよう、マウスが動画の上にあるときだけ `html` 要素に `data-zoomimage-cursor` を付け、`main.css` で全要素のカーソルを上書きする（カーソルはマウスの下の要素のものしか見えないので、全要素でも困らない）
  - Shift を押した・離したときは、マウスを動かさなくても変える（最後のマウスの位置を覚えておく）。ほかのウィンドウに移ったら（Shift を離したことがわからないので）元に戻す
  - 拡大中の全画面表示では、X がマウスを止めているとカーソルを隠す動きより、つかむ手が優先される
- ミニマップ：拡大中だけ、プレイヤーの横に、動画全体の小さな映像と、見ている範囲の枠（枠の外は暗くする）、倍率（「×2.5」など）を出す。どこをどれだけ拡大しているか分かりにくい（動画では写っている物も動く）という声から足した
  - 置き場所：動画に重ならないよう、プレイヤーの外に置く（最初はプレイヤーの中の右上だったが、動画に重なるのを避けたいという声から変えた）。右・左・下・上の順に、画面に収まる所を選ぶ（右と左は、プレイヤーの上端にそろえる）。`body` に付けて `position: fixed` にし、毎フレーム、プレイヤー（映像を切り抜いている親要素）の今の位置に合わせる。プレイヤーがスクロールで画面の外に出たら隠す。どこにも収まらないとき（画面いっぱいのプレイヤー）は、プレイヤーの中の右上に置く
  - 全画面表示中は、全画面の要素の外は表示されないので、プレイヤーの中（`video` の `offsetParent`）の右上に置く（動画に重なる）
  - 小さな映像は、拡大している間、毎フレーム `canvas` に描き直す。動画の収め方（`object-fit`）に合わせて描く
  - 見るだけで、クリックは下の要素に届く（`pointer-events: none`）。マウスを上に置くと薄くして、下にあるものを見えるようにする
  - X が描き直して置き場所の要素が入れ替わっても、毎フレーム付け直す。大きさはプレイヤーの幅の 1/4（100〜200px）
- 使い方のヒント：動画の拡大は見た目では気づけないので、動画の上にマウスを 1 秒置いたら、マウスの右下に「Shift＋ホイールで動画を拡大できます（ZOOM IMAGE）」と 3.5 秒出す（ブラウザの言語が日本語でなければ英語）
  - 一度でも動画を拡大したら、または 3 回出したら、もう出さない。回数（`count`）と拡大を使ったか（`used`）は、拡張の保存領域（`chrome.storage.local` の `videoHint`）に覚える。このため manifest に `storage` 権限を足した（インストール時の警告は出ない権限なので、更新しても利用者に確認は出ない）
  - マウスが動画から離れたら消す。マウスが動くたびに動画を探すので、調べるのは 0.1 秒に 1 回までにし、間引いた分はあとで最後の位置で調べる
  - 拡張が更新されると、開いたままのタブに残った古いコードからは保存領域が使えず、呼ぶとエラーになる（Chrome の「Extension context invalidated」）。何もしないと、そのタブで最初に拡大するときのホイール 1 回分が効かなくなるので、保存領域のエラーは無視する
  - 回数はタブごとに読み込むので、複数のタブを開いていると合計で 3 回より多く出ることがある（実害が小さいので、そのままにしている）
- 画質は X が流している画質のまま（拡大しても高画質版には切り替わらない）
- X のプレイヤー（新UI）は、`div[role=group]` の中で `video` を `absolute inset-0 size-full` で領域いっぱいに広げ、その上に X 独自の操作部品を重ねている（ブラウザ標準の操作ボタンは使っていない）。2026-12 に、X の配信している JS と、開発者の環境でのホイールの対象の調査で確かめた。旧UIのプレイヤーの構造は確かめていない

## X の画面の構造（2026-11 時点）

X は 2026-11-05 から、作り直した新しい Web 版（新UI）を出している。ログインしている人には国ごとに順次切り替えていて（2026 年末までに全世界の目標）、ログアウト状態では全員が新UIになる。開発者の環境（日本）には 2026-12-17 までに来た。旧UIと新UIが混在するので、拡張は両方に対応している。

### 見分け方

- 新UIでは `document.documentElement.dataset.appVersion` に値がある（旧UIは `undefined`）
- 新UIの JS は `https://abs.twimg.com/x-web/x-web/entry-client*.js`、旧UIは `https://abs.twimg.com/responsive-web/client-web*/main.*.js`

### 旧UI

- ルートは `#react-root`。ビューアなどのモーダルは `#layers` の中に出る
- ビューアの画像は `img` で、クリックするとその `img` に当たる

### 新UI

- `#react-root` も `#layers` もない
- ビューアは `[data-base-ui-portal]` の中の `[role="dialog"][data-slot="xds-modal-surface"]`。`aria-label` は言語ごとに違う（英語は "Media viewer"）。Base UI のダイアログで、フォーカスの閉じ込めや、外側のクリックで閉じる仕組みがある
- ビューアの画像は `img`（クラス `absolute inset-0 size-full object-contain …`）。領域いっぱいに広がり、`object-fit: contain` で表示されるので、余白をクリックしても `img` に当たる。`src` は `name=large`。`srcset` は small 680w、medium 1200w、large 2048w で、元の画像が 2048px より大きいときは `name=4096x4096` 4096w も入る。`sizes` は画面を埋める大きさ（`min(<長辺/幅×100>vw, <長辺/高さ×100>vh)`）なので、ブラウザはそれに足りる一番小さい候補を選ぶ。等倍の画面では多くの場合 large 以下になり、元の画像が 2048px より大きくても縮小された画像が表示される（2026-12 に確かめた）
- 読み込み中は、小さいプレビューの `img`（`aria-hidden`）が下に出て、本体の `img` は透明になる
- タイムラインの画像は `img` の上に `a[aria-label="View media"]`（`absolute inset-0`）が重なっている。`img` は `a` の中ではない。クリックはリンクに当たる
- 画像の URL：`https://pbs.twimg.com/media/<ID>?format=<jpg|png|webp>&name=<240x240|360x360|small|900x900|medium|large|4096x4096|orig>`。`format` は元の画像の形式（API の `media_url_https` の拡張子）から決まる
- `name` ごとの大きさは、元の画像を長いほうの辺が上限（small 680、medium 1200、large 2048、4096x4096 は 4096）になるまで縮小したもので、拡大はしない。`orig` は元の画像。2026-12 に確かめた例：元が 2880×2160 なら large は 2048×1536、4096x4096 と orig は 2880×2160（同じファイル）。元が 1920×1080 なら large・4096x4096・orig はすべて 1920×1080
- 画像を左右に切り替える部品（ページャー）は、矢印キーを `window` のキャプチャで受けられる作りになっている（ビューアでその設定が使われているかは未確認）
- 重なり順：X の CSS の `z-index` は最大 9999（アプリ内ブラウザ用の要素を除く）。PhotoSwipe は 100000 なので、ビューアより前に出る

### 調べ方

- 新UIの JS は公開されている。ログアウト状態の `x.com` の HTML から `entry-client-logged-out-*.js` を取得し、中に書かれた `assets/*.js` を辿って取得できる（2026-11-26 には約 1400 個あった）。ビューアは `tweetMediaViewer` などの文字列で探せる
- 新UIに対応済みの拡張 Control Panel for Twitter（https://github.com/insin/control-panel-for-twitter ）の `script.js` の `xweb` の部分に、新UIのセレクタがまとまっている
- ヘッドレスの Chrome で `x.com` を開くと 403（ボット判定）になる。回避はしない
- ログアウト状態では、画像をクリックするとログインを求められ、ビューアは開けない

### ログインしたまま新UIを試す方法（未確認）

Control Panel for Twitter と同じ方法。2026-11-26 時点で、開発者の環境ではまだ成功を確かめていない。

1. ログインした状態で `https://x.com/i/oauth2/authorize`（`?` 以降は付けない）を開く。「問題が発生しました」と表示される
2. コンソールで `document.documentElement.dataset.appVersion` を実行する。値が返れば、このページは新UIで描画されている（`undefined` なら、この方法は使えない）
3. コンソールで次を実行すると、新UIのままホームに移動する。再読み込みすると旧UIに戻る

```js
(async () => {
  const visited = new Set();
  let router = null;
  for (const el of [document.querySelector('main'), document.querySelector('article'), document]) {
    if (!el || router) continue;
    for (const key of Object.keys(el).filter((k) => /^__react(?:Fiber|Container)\$/.test(k))) {
      let fiber = el[key];
      while (fiber?.return) fiber = fiber.return;
      const stack = [fiber?.stateNode?.current];
      while (stack.length && !router) {
        const node = stack.pop();
        if (!node || visited.has(node)) continue;
        visited.add(node);
        for (const c of [node.memoizedProps?.router, node.memoizedProps?.value]) {
          if (typeof c?.navigate === 'function' && typeof c?.subscribe === 'function' &&
              typeof c?.options?.context?.relayEnvironment?.getStore === 'function') router = c;
        }
        if (node.sibling) stack.push(node.sibling);
        if (node.child) stack.push(node.child);
      }
    }
  }
  if (!router) return console.log('ルーターが見つかりません（このページは新UIではない可能性があります）');
  await router.navigate({ to: '/home', replace: true });
})();
```

## テスト（`test/`）

- `test/fixture.html` は、X の画面のうち拡張が関わる部分（旧UIのビューア、新UIのビューア、新UIのタイムライン、ビューア内の返信、新UIの動画のプレイヤー（タイムラインとビューア）、重なったヘッダー、全画面ボタン）を再現したページ。X が UI を変えたら、ここも合わせる
- 動画は、中身のない `video` で確かめる（拡大は CSS なので、再生していなくても確かめられる）。再生・一時停止は、映像の上に重ねた要素のクリックの回数で、X まで届いたホイールと Esc は、ページに付けた受け取りの回数で確かめる
- `test/run.js` は、manifest に書いた content script と CSS をページにそのまま読み込み、ヘッドレスの Chrome と Firefox でクリックやダウンロードを確かめる。pbs.twimg.com への要求はダミーで返し、X にはアクセスしない
- 拡張としては読み込んでいない。content script の分離された環境での違いは確かめていない
- 環境変数 `EXTENSION_DIR` で、`extension/` の代わりに別のフォルダ（前の版を `git archive` で取り出したものなど）を確かめられる。テストを足したら、前の版で NG になることも確かめる
  - 1.1.3 では、新UIの「クリックで拡大画面が開く」が NG になる
  - 1.1.4 では、ファイル名（3 項目）、連打、失敗の知らせ、一時 URL の解放の 6 項目が NG になる

## ストアでの公開

### 決めてあること

| 項目 | 内容 |
|---|---|
| 拡張の ID（Firefox） | `{03b385b9-8afe-469a-8657-1146a2f5de1f}`。AMO が付けたもの（以前は manifest に書いていなかったが、配布されたファイルには入っていた）。変えると別の拡張として扱われ、更新できなくなる |
| データ収集の申告（Firefox） | 集めない（`none`）。v1.1.4 から |
| 対応する Firefox | AMO が 58 以上にした（v1.1.3 までは 48 以上） |
| AMO のページ | https://addons.mozilla.org/ja/firefox/addon/zoom-image-for-x-twitter/ （作者 MynicoTools） |
| 権限 | `storage`（動画のヒントの回数などを覚える。v1.2.0 から）。Firefox 版は、これに `https://pbs.twimg.com/media/*`（ダウンロード）を足す |
| ストアの説明文 | README の「# description」の内容をもとにする（AMO は日本語が既定。開発者がストアで直接書き換えることもある） |

### 新しい版を出す手順

1. `extension/manifest.json` の `version` を上げる
2. README の更新履歴に「`<版>　<説明>`」の行を足す（Firefox のストアの「この版の変更点」にも使う）
3. `npm test` がすべて OK になることを確かめる
4. `npm run release:firefox` で AMO に提出する
   - AMO の API キーは、Windows のユーザーの環境変数 `WEB_EXT_API_KEY`（JWT issuer）と `WEB_EXT_API_SECRET`（JWT secret）に入れてある。リポジトリには書かない。なくしたら https://addons.mozilla.org/developers/addon/api/key/ で作り直す
   - 提出のあと、README の行を「この版の変更点」として API で書き込む。API で読むときは `?lang=ja` を付けないと `null` に見える
5. `npm run pack:chrome` で ZIP を作り、Chrome ウェブストアのデベロッパー ダッシュボードからアップロードする（API は使っていない）
6. 機能を足したときは、両方のストアの説明文も README に合わせて書き換える（AMO は API でも書き換えられる。Chrome ウェブストアはダッシュボードで）。スクリーンショットも足すと伝わりやすい
7. 「`<版>　<説明>`」の形でコミットする

### 経過

- v1.1.4（新UIに対応）：2026-11-26 10:40 ごろ AMO に提出し、約 6 分後に自動で公開された。Chrome ウェブストアには同じ日に申請した
- v1.1.5（新UIで縮小された画像ではなくオリジナルを等倍で拡大する、保存するファイル名の改善、ダウンロード失敗時の表示、PhotoSwipe Lightbox をやめる）：1.1.4 から間をあけ、新UIが開発者の環境に来て実機で確かめてから出した。2026-12-17 11:30 ごろ AMO に提出し、11:32 までに自動で公開された。Chrome ウェブストア用の ZIP も同じ日に作った（アップロードは開発者）。Chrome ウェブストアには同じ日に申請した
- v1.2.0（動画の拡大機能を追加：Shift＋ホイール、全画面・ビューアではホイールだけ、ドラッグ、ミニマップ、カーソル、使い方のヒント）：版と更新履歴まで整えた。新UIで開発者が実機で確かめた（ヒントはまだ）

## 残課題

- 今のところなし
- 新UIでの実機確認は、2026-12-17 に開発者が v1.1.5 で行った。大きな画像が原寸で拡大されること、拡大画面を閉じると X のビューアに戻ること（Base UI のダイアログが閉じてしまうことはない）、拡大画面を開いている間に矢印キーで裏の画像が切り替わらないことを確かめた
