// Xの画像ビューア（旧UI: #layers / 新UI: [role="dialog"]）
// ※ main.css のカーソル指定も同じ条件を使用
const viewerSelector = '#layers, [role="dialog"]';
const photoSwipeOptions = {
    wheelToZoom: true,
    initialZoomLevel: 1,
    maxZoomLevel: 10,
    imageClickAction: 'close',
    loop: false,
};
// 画像のサイズ（URLの name）ごとの、長いほうの辺の上限（これより小さければ縮小されていない）
const sizeLimits = { small: 680, medium: 1200, large: 2048 };
// オリジナル画像の大きさがわかるまで待つ時間（過ぎたら、表示中の画像で開く）
const originalSizeTimeoutMs = 3000;
// ダウンロードに失敗したことをボタンで知らせる時間
const downloadErrorMs = 3000;
// 保存に使った一時URLを解放するまでの時間（すぐに解放すると、ブラウザによっては保存が始まる前に消えてしまう）
const revokeDelayMs = 60 * 1000;

// 開いている拡大画面
let pswp = null;
// 拡大画面を開く準備中か（オリジナル画像の大きさを待っている間に、もう一度開かないため）
let opening = false;

// ビューアの画像をクリックしたら拡大画面を開く
document.addEventListener('click', function (event) {
    if (isTargetImage(event.target)) {
        openPhotoSwipe(event.target);
    }
}, true);

function isTargetImage(node) {
    // 投稿の画像（pbs.twimg.com/media/）のimg要素
    if (node.localName !== 'img' || !isPostImageUrl(node.src)) return false;

    // 画像ビューア内にあり、リンクの中ではない（ビューア内の返信の画像などを除く）
    return node.closest(viewerSelector) !== null && node.closest('a') === null;
}

function isPostImageUrl(src) {
    try {
        const url = new URL(src);
        return url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/');
    } catch {
        return false;
    }
}

async function openPhotoSwipe(image) {
    // すでに開いている・開く準備中のとき、読み込み中の画像（サイズが取れない）のときは開かない
    if (pswp || opening || !image.naturalWidth) return;

    opening = true;
    const cursor = image.style.cursor;
    image.style.cursor = 'progress';
    try {
        const slide = await slideData(image);
        // 待っている間に X のビューアが閉じられていたら開かない
        if (!image.isConnected) return;

        pswp = new PhotoSwipe({ ...photoSwipeOptions, dataSource: [slide] });
    } finally {
        opening = false;
        image.style.cursor = cursor;
    }
    pswp.on('uiRegister', function () {
        pswp.ui.registerElement({
            name: 'download-button',
            order: 8,
            isButton: true,
            title: 'Download',
            html: {
                isCustomSVG: true,
                inner: '<path d="M20.5 14.3 17.1 18V10h-2.2v7.9l-3.4-3.6L10 16l6 6.1 6-6.1ZM23 23H9v2h14Z" id="pswp__icn-download"/>',
                outlineID: 'pswp__icn-download',
            },
            onClick: (event, button) => downloadOriginal(pswp.currSlide.data.src, button),
        });
    });
    pswp.on('destroy', function () {
        pswp = null;
    });
    pswp.init();
}

// 拡大画面に出す画像
// 新UIは画面の大きさに合わせて縮小した画像を表示している（srcset）ので、縮小されていればオリジナルを出す
// オリジナルを読み込んでいる間は、表示中の画像を仮に出す（msrc）。オリジナルが取れなければ表示中の画像を出す
async function slideData(image) {
    const deadline = performance.now() + originalSizeTimeoutMs;
    const src = image.currentSrc || image.src;
    // srcset で選ばれた画像の naturalWidth は、表示の大きさに合わせて補正された値で、実際の画素数ではない
    // そのため src だけで読み込み直して、実際の大きさを取る（表示中の画像なので、すぐに取れる）
    const size = await imageSize(src, deadline) || { width: image.naturalWidth, height: image.naturalHeight };
    const shown = { src, ...size };
    if (!isDownscaled(shown)) return shown;

    const url = new URL(src);
    for (const format of originalFormats(url)) {
        if (performance.now() > deadline) break;

        const originalSrc = originalUrl(url, format);
        const originalSize = await imageSize(originalSrc, deadline);
        if (originalSize) return { src: originalSrc, ...originalSize, msrc: src };
    }
    return shown;
}

// 表示中の画像が、元の画像より縮小されているか
// 長いほうの辺が、URL の name の上限に届いていれば縮小されているとみなす（上限がわからない name も同じ）
function isDownscaled({ src, width, height }) {
    const name = new URL(src).searchParams.get('name');
    if (name === 'orig') return false;

    const limit = sizeLimits[name] || Number((name || '').split('x')[0]);
    return !limit || Math.max(width, height) >= limit;
}

// 画像の大きさを、読み込み終わる前（大きさがわかった時点）に取る。deadline までに取れなければ null
function imageSize(src, deadline) {
    return new Promise((resolve) => {
        const img = new Image();
        const check = () => {
            if (img.naturalWidth) {
                resolve({ width: img.naturalWidth, height: img.naturalHeight });
            } else if (img.complete) {
                resolve(null);
            } else if (performance.now() > deadline) {
                // 使わない画像を裏で読み込み続けないよう、読み込みを止める
                img.removeAttribute('src');
                resolve(null);
            } else {
                requestAnimationFrame(check);
            }
        };
        img.src = src;
        check();
    });
}

// オリジナル画像を試す形式の順
// 表示用の形式（webp等）でオリジナルが取得できない場合に備え、jpg・pngも試す
function originalFormats(url) {
    return [...new Set([url.searchParams.get('format') || 'jpg', 'jpg', 'png'])];
}

function originalUrl(url, format) {
    return `${url.origin}${url.pathname}?format=${format}&name=orig`;
}

// オリジナル画像を保存する
// 取得中はボタンを押せないようにし（連打で何度も保存しないため）、失敗したらボタンで知らせる
async function downloadOriginal(src, button) {
    button.disabled = true;
    try {
        const url = new URL(src);
        const { blob, format } = await fetchOriginal(url);
        saveBlob(blob, `${fileBaseName(url)}.${format}`);
    } catch (error) {
        console.error('ZOOM IMAGE: ダウンロードに失敗しました', error);
        showDownloadError(button);
    } finally {
        button.disabled = false;
    }
}

async function fetchOriginal(url) {
    const formats = originalFormats(url);
    for (const format of formats) {
        const response = await fetch(originalUrl(url, format));
        if (response.ok) {
            return { blob: await response.blob(), format };
        }
    }
    throw new Error(`オリジナル画像を取得できませんでした（${formats.join(', ')}）: ${url.pathname}`);
}

// 保存するファイル名（拡張子なし）
// 投稿の画像のページ（/ユーザー/status/投稿ID/photo/番号）なら「ユーザー_投稿ID_番号」
// 番号が取れなければ番号の代わりに画像のID、投稿のページでなければ画像のIDだけにする
function fileBaseName(imageUrl) {
    const mediaId = imageUrl.pathname.split('/').pop();
    const match = location.pathname.match(/^\/([^/]+)\/status\/(\d+)(?:\/photo\/(\d+))?/);
    if (!match) return mediaId;

    const [, user, post, order] = match;
    return [user, post, order || mediaId].join('_');
}

function saveBlob(blob, filename) {
    const link = document.createElement('a');
    link.download = filename;
    link.href = URL.createObjectURL(blob);

    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), revokeDelayMs);
}

function showDownloadError(button) {
    button.classList.add('zoomimage-download-failed');
    button.title = 'Download failed';
    setTimeout(() => {
        button.classList.remove('zoomimage-download-failed');
        button.title = 'Download';
    }, downloadErrorMs);
}
