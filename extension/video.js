// 動画の拡大：X の動画を、その場で拡大する
// 動画は配信を小分けにして流す方式で再生されていて、URL がページの中だけで使える一時的なものなので、画像のように別の画面には渡せない。
// そのため X のプレイヤーの映像（video 要素）そのものを CSS で拡大し、再生や操作は X のプレイヤーのものをそのまま使う。
//   - Shift を押しながらホイールを回すと、拡大・縮小する（タイムラインや投稿ページでも。カーソルの位置を中心に）
//   - X のビューアの中と、全画面表示中は、ホイールだけで拡大・縮小する（ページがスクロールしないので）
//   - 縮小しきったら元に戻る。拡大中はドラッグで見る位置を動かす
//   - Esc で元に戻す（このときの Esc では X のビューアを閉じない）
// ※ main.js の viewerSelector を使う（manifest で main.js のあとに読み込む）

const videoMaxZoom = 10;
// ホイールを回した量に対する拡大の速さ（1 目盛り＝100 で約 1.2 倍）
const videoZoomSpeed = 0.002;
// これ以上動いたらドラッグとみなす（ドラッグのあとのクリックで、X が再生・一時停止しないようにする）
const videoDragThresholdPx = 4;
// ドラッグを始めない要素（X のプレイヤーの操作部品）
const videoControlsSelector = 'button:not([aria-hidden="true"]), a, input, select, [role="slider"], [role="button"], [role="menu"], [role="menuitem"], [role="progressbar"]';
// ミニマップ（拡大中だけ、プレイヤーの横に出す）の幅：プレイヤーの幅のこの割合で、最小・最大の範囲に収める
const minimapWidthRatio = 0.25;
const minimapMinWidth = 100;
const minimapMaxWidth = 200;
// ミニマップと、プレイヤーや画面の端との間
const minimapMargin = 8;
// ミニマップの枠線の太さ（上下・左右の合計。main.css と合わせる）
const minimapBorder = 2;
// 使い方のヒント（動画の上にマウスをしばらく置いたら、短く出す）
// 動画の拡大は見た目では気づけないため。一度でも拡大したら、または決めた回数を出したら、もう出さない
const hintDelayMs = 1000;
const hintDurationMs = 3500;
const hintMaxCount = 3;
const hintText = (navigator.language || '').startsWith('ja')
    ? 'Shift＋ホイールで動画を拡大できます（ZOOM IMAGE）'
    : 'Shift + scroll to zoom the video (ZOOM IMAGE)';

// 拡大中の動画（video、拡大率 scale、ずらした量 x・y、書き換える前のスタイル saved）
let videoZoom = null;
// ドラッグ中の状態
let videoDrag = null;
// ドラッグのあとのクリックを止める期限
let suppressVideoClickUntil = 0;
// 最後のマウスの位置と Shift の状態（カーソルの形を決めるため）
let lastPointer = null;
// ヒントの状態：出した回数 count、拡大を使ったか used（拡張の保存領域に覚える。読み込むまでは出さない）
let hintState = null;
// ヒントを出す動画と、出すまで・消すまでのタイマー、出しているヒント、最後に調べた時刻
let hintVideo = null;
let hintTimer = 0;
let hintElement = null;
let hintCheckedAt = 0;
let hintCheckPending = 0;

loadHintState();

window.addEventListener('wheel', function (event) {
    lastPointer = { target: event.target, clientX: event.clientX, clientY: event.clientY, shiftKey: event.shiftKey };
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // ホイールだけで拡大するのは、X のビューアの中と全画面表示中だけ。それ以外の普通のスクロールでは、動画を探さずに抜ける
    if (!event.shiftKey && !document.fullscreenElement && !event.target.closest(viewerSelector)) return;

    const video = videoUnder(event);
    if (!video) return;

    let delta;
    if (event.shiftKey) {
        // Shift を押したホイールは、ブラウザによって横向き（deltaX）になる
        delta = event.deltaY || event.deltaX;
    } else {
        // ホイールだけで拡大するのは、X のビューアの中と全画面表示中だけ。横向きのホイール（ビューアの画像の切り替え）はそのままにする
        if (!(isInViewer(video) || isInFullscreen(video)) || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        delta = event.deltaY;
    }
    // 拡大していない動画を、さらに縮小する向きに回したときは何もしない
    if (!delta || ((!videoZoom || videoZoom.video !== video) && delta > 0)) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    zoomVideo(video, event, delta);
    updateVideoCursor();
}, { capture: true, passive: false });

window.addEventListener('pointerdown', function (event) {
    if (!isVideoZoomActive() || event.button !== 0) return;
    if (videoUnder(event) !== videoZoom.video || event.target.closest(videoControlsSelector)) return;

    videoDrag = { startX: event.clientX, startY: event.clientY, x: videoZoom.x, y: videoZoom.y, moved: false };
    updateVideoCursor();
}, true);

window.addEventListener('pointermove', function (event) {
    lastPointer = { target: event.target, clientX: event.clientX, clientY: event.clientY, shiftKey: event.shiftKey };
    updateVideoCursor();
    watchHint();
    // ウィンドウの外でボタンを離すと pointerup が届かないので、ボタンが押されていなければドラッグを終える
    if (videoDrag && event.buttons === 0) endVideoDrag();
    if (!videoDrag || !isVideoZoomActive()) return;

    const dx = event.clientX - videoDrag.startX;
    const dy = event.clientY - videoDrag.startY;
    if (!videoDrag.moved && Math.hypot(dx, dy) < videoDragThresholdPx) return;

    videoDrag.moved = true;
    event.preventDefault();
    event.stopImmediatePropagation();
    moveVideo(videoDrag.x + dx, videoDrag.y + dy);
}, true);

window.addEventListener('pointerup', endVideoDrag, true);
window.addEventListener('pointercancel', endVideoDrag, true);

// ドラッグのあとのクリックで、X が再生・一時停止しないようにする（動かさずにクリックしたときは、X の再生・一時停止のまま）
window.addEventListener('click', function (event) {
    if (performance.now() < suppressVideoClickUntil) {
        event.preventDefault();
        event.stopImmediatePropagation();
        suppressVideoClickUntil = 0;
    }
}, true);

// Shift を押した・離したときに、カーソルの形を変える（マウスを動かさなくても変わるように）
window.addEventListener('keydown', updateShift, true);
window.addEventListener('keyup', updateShift, true);
// ほかのウィンドウに移ると Shift を離したことがわからないので、カーソルを戻す
window.addEventListener('blur', function () {
    if (lastPointer) lastPointer.shiftKey = false;
    updateVideoCursor();
});

window.addEventListener('keydown', function (event) {
    // 文字を入力する場所でのキー（返信の入力欄で Esc を押したときなど）は、X やブラウザのままにする
    if (!videoZoom || isEditable(event.target)) return;
    if (event.key === 'Escape' && isVideoZoomActive()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        resetVideoZoom();
    } else if (['ArrowLeft', 'ArrowRight'].includes(event.key) && isInViewer(videoZoom.video)) {
        // ビューアの画像の切り替えでは、拡大を戻す（タイムラインでは、矢印キーは X のプレイヤーの早送り・巻き戻しなので戻さない）
        resetVideoZoom();
    }
}, true);

// 全画面表示の切り替えでは、映像の大きさが変わるので元に戻す
document.addEventListener('fullscreenchange', resetVideoZoom);
document.addEventListener('fullscreenchange', hideHint);

// マウスの下にある動画を、イベントの対象（映像の上に重なった X の操作部品など）から近い順に探す
// 上に重なったヘッダーなどの上では、下の動画を対象にしない。そのため、動画が見つかった枠（イベントの対象と動画の両方を含む要素）が
// 動画とほぼ同じ大きさ（＝プレイヤーそのもの）のときだけ対象にする。投稿・ビューアの外までは探さない
function videoUnder(event) {
    for (let element = event.target; element && element.querySelectorAll && element !== document.body; element = element.parentElement) {
        const videos = element.localName === 'video' ? [element] : element.querySelectorAll('video');
        for (const video of videos) {
            if (video.closest('[inert]')) continue;

            const rect = videoZoom && videoZoom.video === video ? unzoomedRect(videoZoom) : video.getBoundingClientRect();
            if (event.clientX >= rect.left && event.clientX <= rect.left + rect.width && event.clientY >= rect.top && event.clientY <= rect.top + rect.height) {
                return element === video || isPlayerSized(element.getBoundingClientRect(), rect) ? video : null;
            }
        }
        if (element.matches('article, [role="dialog"], #layers')) break;
    }
    return null;
}

// 枠が、動画とほぼ同じ大きさか（操作部品の分などで、縦横とも 1.5 倍までは許す）
function isPlayerSized(frame, video) {
    return frame.width <= video.width * 1.5 && frame.height <= video.height * 1.5;
}

function isEditable(element) {
    return Boolean(element && (element.isContentEditable || (element.closest && element.closest('input, textarea, select'))));
}

// X のビューアの中の動画か（ビューア内の返信など、投稿の中の動画は除く）
function isInViewer(video) {
    return video.closest(viewerSelector) !== null && video.closest('article') === null;
}

function isInFullscreen(video) {
    return document.fullscreenElement !== null && document.fullscreenElement.contains(video);
}

// 拡大中の動画が、まだ表示されているか（ビューアが閉じられたり、別の画像に切り替わったり、スクロールで消えたりしていないか）
function isVideoZoomActive() {
    if (!videoZoom) return false;
    if (videoZoom.video.isConnected && !videoZoom.video.closest('[inert]')) return true;

    resetVideoZoom();
    return false;
}

function zoomVideo(video, event, delta) {
    if (videoZoom && (videoZoom.video !== video || !isVideoZoomActive())) resetVideoZoom();
    if (!videoZoom) videoZoom = startVideoZoom(video);

    // ホイールの量を画素に直し、1 回で大きく変わりすぎないようにする
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
    const amount = Math.max(-240, Math.min(240, delta * unit));
    const scale = Math.max(1, Math.min(videoMaxZoom, videoZoom.scale * Math.exp(-amount * videoZoomSpeed)));
    if (scale === 1) {
        resetVideoZoom();
        return;
    }

    // カーソルの下の点が動かないように、ずらす量を決める（拡大前の位置は、拡大率を変える前に取る）
    const base = unzoomedRect(videoZoom);
    const pointX = (event.clientX - base.left - videoZoom.x) / videoZoom.scale;
    const pointY = (event.clientY - base.top - videoZoom.y) / videoZoom.scale;
    videoZoom.scale = scale;
    moveVideo(event.clientX - base.left - pointX * scale, event.clientY - base.top - pointY * scale, base);
}

function startVideoZoom(video) {
    markHintUsed();
    const zoom = { video, scale: 1, x: 0, y: 0, saved: [], minimap: createMinimap(), frame: 0 };
    setVideoStyle(zoom, video, 'transform-origin', '0 0');
    setVideoStyle(zoom, video, 'transition', 'none');
    // 拡大した映像が、プレイヤーの枠からはみ出さないようにする
    if (video.parentElement) setVideoStyle(zoom, video.parentElement, 'overflow', 'hidden');
    zoom.frame = requestAnimationFrame(() => renderMinimap(zoom));
    return zoom;
}

// ミニマップ：動画全体の小さな映像（canvas）と、見ている範囲の枠（view）、倍率（scale）
// 見るだけで、クリックは下の X のプレイヤーに届く（pointer-events: none。main.css）
function createMinimap() {
    const element = document.createElement('div');
    element.className = 'zoomimage-minimap';
    const canvas = document.createElement('canvas');
    const view = document.createElement('div');
    view.className = 'zoomimage-minimap-view';
    const scale = document.createElement('span');
    scale.className = 'zoomimage-minimap-scale';
    element.append(canvas, view, scale);
    return { element, canvas, view, scale };
}

// ミニマップを描く。拡大している間、毎フレーム描き直す（映像が動くので）
function renderMinimap(zoom) {
    if (videoZoom !== zoom || !isVideoZoomActive()) return;

    const { video, minimap } = zoom;
    // 拡大前の動画の枠（offset 系の値は、CSS の変形に影響されない）
    const width = video.offsetWidth;
    const height = video.offsetHeight;
    if (width && height && video.parentElement) {
        const mapWidth = Math.round(Math.max(minimapMinWidth, Math.min(minimapMaxWidth, width * minimapWidthRatio)));
        const mapHeight = Math.round(mapWidth * height / width);
        minimap.element.style.width = `${mapWidth}px`;
        minimap.element.style.height = `${mapHeight}px`;
        placeMinimap(video, minimap.element, mapWidth + minimapBorder, mapHeight + minimapBorder);
        drawMinimapFrame(video, minimap.canvas, mapWidth, mapHeight);

        // 見ている範囲（拡大前の枠に対する割合）と倍率
        const size = 100 / zoom.scale;
        Object.assign(minimap.view.style, {
            left: `${-zoom.x / zoom.scale / width * 100}%`,
            top: `${-zoom.y / zoom.scale / height * 100}%`,
            width: `${size}%`,
            height: `${size}%`,
        });
        minimap.scale.textContent = `×${zoom.scale.toFixed(1)}`;

        // マウスがミニマップの上にあるときは薄くして、下にある X のボタンなどを見えるようにする
        const rect = minimap.element.getBoundingClientRect();
        const over = lastPointer && lastPointer.clientX >= rect.left && lastPointer.clientX <= rect.right
            && lastPointer.clientY >= rect.top && lastPointer.clientY <= rect.bottom;
        minimap.element.classList.toggle('zoomimage-minimap-faded', Boolean(over));
    }
    zoom.frame = requestAnimationFrame(() => renderMinimap(zoom));
}

// ミニマップを置く（boxWidth・boxHeight は枠線を含めた大きさ）
// 動画に重ならないよう、プレイヤーの外（右・左・下・上の順に、画面に収まる所）に、ページに固定して置く
// 全画面表示中は外に場所がない（ページの他の部分は表示されない）ので、プレイヤーの中の右上に置く
// X が描き直して置き場所の要素が入れ替わっても、毎フレーム付け直す
function placeMinimap(video, element, boxWidth, boxHeight) {
    if (isInFullscreen(video)) {
        const container = video.offsetParent || video.parentElement;
        if (element.parentElement !== container) container.append(element);
        Object.assign(element.style, {
            display: '',
            position: 'absolute',
            left: `${video.offsetLeft + video.offsetWidth - boxWidth - minimapMargin}px`,
            top: `${video.offsetTop + minimapMargin}px`,
        });
        return;
    }

    if (element.parentElement !== document.body) document.body.append(element);
    // プレイヤー（映像を切り抜いている枠）の画面上の位置
    const player = video.parentElement.getBoundingClientRect();
    const viewWidth = document.documentElement.clientWidth;
    const viewHeight = document.documentElement.clientHeight;
    // プレイヤーがスクロールで画面の外に出ているときは出さない
    if (player.bottom < 0 || player.top > viewHeight || player.right < 0 || player.left > viewWidth) {
        element.style.display = 'none';
        return;
    }

    const margin = minimapMargin;
    const clampTop = (top) => Math.max(margin, Math.min(viewHeight - boxHeight - margin, top));
    const clampLeft = (left) => Math.max(margin, Math.min(viewWidth - boxWidth - margin, left));
    const spots = [
        { left: player.right + margin, top: clampTop(player.top), fits: player.right + margin + boxWidth + margin <= viewWidth },
        { left: player.left - margin - boxWidth, top: clampTop(player.top), fits: player.left - margin - boxWidth >= margin },
        { left: clampLeft(player.right - boxWidth), top: player.bottom + margin, fits: player.bottom + margin + boxHeight + margin <= viewHeight },
        { left: clampLeft(player.right - boxWidth), top: player.top - margin - boxHeight, fits: player.top - margin - boxHeight >= margin },
    ];
    // どこにも収まらないとき（画面いっぱいのプレイヤーなど）は、プレイヤーの中の右上に置く
    const spot = spots.find((s) => s.fits) || { left: player.right - boxWidth - margin, top: player.top + margin };
    Object.assign(element.style, { display: '', position: 'fixed', left: `${spot.left}px`, top: `${spot.top}px` });
}

// 動画の今のフレームを、プレイヤーと同じ収め方（object-fit）で canvas に描く
function drawMinimapFrame(video, canvas, width, height) {
    const ratio = window.devicePixelRatio || 1;
    const canvasWidth = Math.round(width * ratio);
    const canvasHeight = Math.round(height * ratio);
    if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
    }
    const context = canvas.getContext('2d');
    context.fillStyle = '#000';
    context.fillRect(0, 0, canvasWidth, canvasHeight);
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;

    const fit = getComputedStyle(video).objectFit;
    const scaleX = canvasWidth / video.videoWidth;
    const scaleY = canvasHeight / video.videoHeight;
    const scale = fit === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
    const drawWidth = fit === 'fill' ? canvasWidth : video.videoWidth * scale;
    const drawHeight = fit === 'fill' ? canvasHeight : video.videoHeight * scale;
    try {
        context.drawImage(video, (canvasWidth - drawWidth) / 2, (canvasHeight - drawHeight) / 2, drawWidth, drawHeight);
    } catch {
        // 描けないフレーム（読み込みの途中など）は、黒のままにする
    }
}

// 拡大する前の位置と大きさ（今の位置から計算するので、ページがスクロールしてもずれない）
function unzoomedRect(zoom) {
    const rect = zoom.video.getBoundingClientRect();
    return { left: rect.left - zoom.x, top: rect.top - zoom.y, width: rect.width / zoom.scale, height: rect.height / zoom.scale };
}

// 映像をずらす。映像がプレイヤーの枠を埋めたままになる範囲に収める
function moveVideo(x, y, base = unzoomedRect(videoZoom)) {
    const { scale, video } = videoZoom;
    videoZoom.x = Math.max(base.width * (1 - scale), Math.min(0, x));
    videoZoom.y = Math.max(base.height * (1 - scale), Math.min(0, y));
    setVideoStyle(videoZoom, video, 'translate', `${videoZoom.x}px ${videoZoom.y}px`);
    setVideoStyle(videoZoom, video, 'scale', String(scale));
}

// スタイルを書き換える。元に戻せるよう、最初に書き換えるときの値を覚えておく
function setVideoStyle(zoom, element, name, value) {
    if (!zoom.saved.some((s) => s.element === element && s.name === name)) {
        zoom.saved.push({ element, name, value: element.style.getPropertyValue(name), priority: element.style.getPropertyPriority(name) });
    }
    element.style.setProperty(name, value, 'important');
}

function resetVideoZoom() {
    if (!videoZoom) return;

    cancelAnimationFrame(videoZoom.frame);
    videoZoom.minimap.element.remove();
    for (const { element, name, value, priority } of videoZoom.saved) {
        if (value) {
            element.style.setProperty(name, value, priority);
        } else {
            element.style.removeProperty(name);
        }
    }
    videoZoom = null;
    videoDrag = null;
    updateVideoCursor();
}

function endVideoDrag() {
    if (videoDrag && videoDrag.moved) {
        suppressVideoClickUntil = performance.now() + 300;
    }
    videoDrag = null;
    updateVideoCursor();
}

function updateShift(event) {
    if (event.key !== 'Shift' || !lastPointer) return;

    lastPointer.shiftKey = event.shiftKey;
    updateVideoCursor();
}

// カーソルの形を決める。マウスが動画の上にあるときだけ html 要素に付け、main.css で全要素のカーソルを上書きする
// （映像の上には X の操作部品が重なっていて、カーソルはそれで決まるため）
//   - ドラッグ中：つかんでいる手
//   - Shift を押している：虫眼鏡（Shift+ホイールで拡大できる）
//   - 拡大中の動画の上：つかむ手（ドラッグで動かせる）。操作部品の上では X のカーソルのまま
function updateVideoCursor() {
    let cursor = null;
    if (videoDrag) {
        cursor = 'grabbing';
    } else if (lastPointer && (lastPointer.shiftKey || videoZoom)) {
        const video = videoUnder(lastPointer);
        if (video && lastPointer.shiftKey) {
            cursor = 'zoom-in';
        } else if (video && isVideoZoomActive() && video === videoZoom.video && !lastPointer.target.closest(videoControlsSelector)) {
            cursor = 'grab';
        }
    }

    const root = document.documentElement;
    if (cursor) {
        root.dataset.zoomimageCursor = cursor;
    } else if (root.dataset.zoomimageCursor) {
        delete root.dataset.zoomimageCursor;
    }
}

// ヒントの状態を、拡張の保存領域から読み込む
// 保存領域が使えないとき（テストのページなど）は、このページの中だけで数える
// 拡張が更新されると、開いたままのタブに残った古いコードからは保存領域が使えず、呼ぶとエラーになる
// （Chrome の「Extension context invalidated」）。ヒントのために動画の拡大が止まらないよう、エラーは無視する
function loadHintState() {
    const storage = hintStorage();
    if (!storage) {
        hintState = { count: 0, used: false };
        return;
    }
    try {
        storage.get('videoHint', (items) => {
            hintState = (items && items.videoHint) || { count: 0, used: false };
        });
    } catch {
        hintState = { count: 0, used: false };
    }
}

function saveHintState() {
    const storage = hintStorage();
    if (!storage) return;
    try {
        storage.set({ videoHint: hintState });
    } catch {
        // 保存できなくても、このページの中では覚えている
    }
}

function hintStorage() {
    return (globalThis.chrome && chrome.storage && chrome.storage.local) || null;
}

// マウスが動画の上にしばらくとどまったら、ヒントを出す。出しているヒントは、マウスが動画から離れたら消す
// （マウスが動くたびに動画を探すので、調べるのは 0.1 秒に 1 回まで。間引いた分は、あとで最後の位置で調べる）
function watchHint() {
    if (!hintState || hintState.used || (hintState.count >= hintMaxCount && !hintElement)) return;

    const wait = 100 - (performance.now() - hintCheckedAt);
    if (wait > 0) {
        if (!hintCheckPending) {
            hintCheckPending = setTimeout(() => {
                hintCheckPending = 0;
                watchHint();
            }, wait);
        }
        return;
    }
    hintCheckedAt = performance.now();

    const video = lastPointer && !lastPointer.shiftKey && !videoZoom ? videoUnder(lastPointer) : null;
    if (hintElement) {
        if (video !== hintVideo) hideHint();
        return;
    }
    if (video === hintVideo) return;

    clearTimeout(hintTimer);
    hintVideo = video;
    if (video) hintTimer = setTimeout(showHint, hintDelayMs);
}

function showHint() {
    if (!hintVideo || videoZoom || !lastPointer || videoUnder(lastPointer) !== hintVideo) return;

    hintState.count++;
    saveHintState();
    const element = document.createElement('div');
    element.className = 'zoomimage-hint';
    element.textContent = hintText;
    // 全画面表示中は、全画面の要素の中に置く（外は表示されない）
    (document.fullscreenElement || document.body).append(element);
    // マウスの少し右下に、画面からはみ出さないように出す
    const left = Math.min(lastPointer.clientX + 16, document.documentElement.clientWidth - element.offsetWidth - 8);
    const top = Math.min(lastPointer.clientY + 20, document.documentElement.clientHeight - element.offsetHeight - 8);
    Object.assign(element.style, { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` });
    hintElement = element;
    hintTimer = setTimeout(hideHint, hintDurationMs);
}

function hideHint() {
    clearTimeout(hintTimer);
    if (hintElement) hintElement.remove();
    hintElement = null;
    hintVideo = null;
}

// 一度でも拡大したら、使い方は分かっているので、もうヒントを出さない
function markHintUsed() {
    hideHint();
    if (!hintState || hintState.used) return;

    hintState.used = true;
    saveHintState();
}
