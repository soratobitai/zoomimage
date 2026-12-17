// X の画面の構造を再現したページ（test/fixture.html）で、拡張の動きを確かめる。
//
// extension/ の manifest に書いた content script と CSS を、ページにそのまま読み込んで動かす（拡張としては読み込まない）。
// pbs.twimg.com の画像はダミーを返し、X にはアクセスしない。
// インストール済みの Chrome と Firefox をヘッドレスで使う（場所が違うときは環境変数 CHROME_PATH / FIREFOX_PATH で指定する）。
//
// 使い方:
//   npm test               Chrome と Firefox で確かめる
//   npm test -- chrome     Chrome だけ（firefox なら Firefox だけ）
//   環境変数 EXTENSION_DIR を付けると、extension/ の代わりにそのフォルダ（前の版など）で確かめる
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION = path.resolve(process.env.EXTENSION_DIR || path.join(ROOT, 'extension'));
const BROWSERS = {
  chrome: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  firefox: process.env.FIREFOX_PATH || 'C:/Program Files/Mozilla Firefox/firefox.exe',
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// fixture.html に、manifest の content script と CSS を差し込む
function fixture() {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8'));
  const [script] = manifest.content_scripts;
  return fs.readFileSync(path.join(ROOT, 'test/fixture.html'), 'utf8')
    .replace('<!-- EXTENSION_CSS -->', script.css.map((f) => `<link rel="stylesheet" href="/extension/${f}">`).join('\n'))
    .replace('<!-- EXTENSION_JS -->', script.js.map((f) => `<script src="/extension/${f}"></script>`).join('\n'));
}

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/extension/')) {
      const file = path.join(EXTENSION, decodeURIComponent(url.pathname.slice('/extension/'.length)));
      if (!file.startsWith(EXTENSION) || !fs.existsSync(file)) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'content-type': file.endsWith('.css') ? 'text/css' : 'text/javascript' });
      return res.end(fs.readFileSync(file));
    }
    // 投稿のページの URL（ダウンロードのファイル名に使われる）で開く
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixture());
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// 画像ごとの元の大きさ（name=orig の大きさ。書いていないものは 2048×1365）
// NEWUI は、新UIで縮小された画像が表示される場合（元の画像が 2048px より大きい）を確かめるためのもの
// SMALLPIC は、元の画像が小さく、どの name でも同じ大きさになる場合
const ORIGINAL_SIZES = { NEWUI: [2880, 2160], SMALLPIC: [600, 400] };
// name ごとの、長いほうの辺の上限（pbs.twimg.com で確かめた値）
const SIZE_LIMITS = { small: 680, medium: 1200, large: 2048, '4096x4096': 4096 };

// pbs.twimg.com の画像の大きさ：元の大きさを、name の上限まで縮小したもの（拡大はしない）
function imageSize(id, name) {
  const [w, h] = ORIGINAL_SIZES[id] || [2048, 1365];
  const scale = Math.min(1, (SIZE_LIMITS[name] || Infinity) / Math.max(w, h));
  return [Math.round(w * scale), Math.round(h * scale)];
}

// オリジナルが遅れて届く画像（ミリ秒）。拡張は 3 秒まで待つ
const ORIGINAL_DELAYS = { SLOW: 1500, TIMEOUT: 5000 };

// pbs.twimg.com への要求に、ダミーの画像を返す
// 表示用の形式（webp）のオリジナルは無いものとして 404 を返し、jpg を取り直すかを確かめる
// 画像の ID が BROKEN のものは、オリジナルがどの形式でも取れない（失敗したときの動きを確かめる）
function answerImage(request, requests) {
  const url = new URL(request.url());
  requests.push(request.url());
  const id = url.pathname.split('/').pop();
  const format = url.searchParams.get('format');
  const name = url.searchParams.get('name');
  const headers = { 'Access-Control-Allow-Origin': '*' };
  if (name === 'orig' && (format === 'webp' || id === 'BROKEN')) return request.respond({ status: 404, headers, body: '' });
  const [w, h] = imageSize(id, name);
  const respond = async () => {
    try {
      await request.respond({
        status: 200,
        contentType: 'image/svg+xml',
        headers,
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#468"/></svg>`,
      });
    } catch {
      // 遅れて返すまでに、ページが読み込みをやめていることがある
    }
  };
  const delay = name === 'orig' ? ORIGINAL_DELAYS[id] || 0 : 0;
  return delay ? setTimeout(respond, delay) : respond();
}

async function check(browserName, port) {
  const results = [];
  const expect = (name, ok, detail) => results.push({ name, ok, detail });
  const browser = await puppeteer.launch({
    browser: browserName,
    executablePath: BROWSERS[browserName],
    headless: true,
    defaultViewport: { width: 1280, height: 800 },
  });
  try {
    const page = await browser.newPage();
    const requests = [];
    await page.setRequestInterception(true);
    page.on('request', (request) => (request.url().startsWith('https://pbs.twimg.com/') ? answerImage(request, requests) : request.continue()));
    await page.goto(`http://127.0.0.1:${port}/someuser/status/1234567890/photo/1`);
    await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0));

    const cursor = (id) => page.$eval(`#${id}`, (el) => getComputedStyle(el).cursor);
    const isOpen = () => page.evaluate(() => !!document.querySelector('.pswp.pswp--open'));
    // 画像をクリックする。拡大画面を開くまでに取得したオリジナルの URL を返す
    const clickCenter = async (id) => {
      requests.length = 0;
      const box = await page.$eval(`#${id}`, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await page.mouse.click(box.x, box.y);
      await sleep(1000);
      return requests.filter((u) => u.includes('name=orig'));
    };
    // 拡大画面に表示している画像（読み込み中の仮の画像ではないもの）。displayedWidth は画面上の幅（開いた直後は等倍）
    const shownInViewer = () => page.evaluate(() => {
      const img = document.querySelector('.pswp__img:not(.pswp__img--placeholder)');
      return img && { src: img.getAttribute('src'), width: img.naturalWidth, height: img.naturalHeight, displayedWidth: Math.round(img.getBoundingClientRect().width) };
    });
    // ダウンロードボタンを押す（clicks 回続けて押す）。取得したオリジナルの URL と、保存したファイル名を返す
    const download = async (clicks = 1) => {
      requests.length = 0;
      const before = await page.evaluate(() => window.__downloads.length);
      await page.$eval('.pswp__button--download-button', (el, clicks) => { for (let i = 0; i < clicks; i++) el.click(); }, clicks);
      await sleep(1000);
      return {
        originals: requests.filter((u) => u.includes('name=orig')),
        files: await page.evaluate((before) => window.__downloads.slice(before), before),
      };
    };
    const goTo = (pathname) => page.evaluate((pathname) => history.pushState(null, '', pathname), pathname);
    const close = async () => {
      await page.$eval('.pswp__button--close', (el) => el.click());
      await sleep(800);
    };

    expect('新UIのビューアの画像はズームカーソル', (await cursor('new-viewer')) === 'zoom-in', await cursor('new-viewer'));
    expect('旧UIのビューアの画像はズームカーソル', (await cursor('old-viewer')) === 'zoom-in', await cursor('old-viewer'));
    expect('タイムラインの画像はカーソルを変えない', (await cursor('timeline')) !== 'zoom-in', await cursor('timeline'));
    expect('リンクの中の画像はカーソルを変えない', (await cursor('reply')) !== 'zoom-in', await cursor('reply'));

    // 新UIのビューアは、画面の大きさに合わせて縮小した画像（srcset の small。680×510）を表示している
    // srcset で選ばれた画像の naturalWidth は、表示の大きさ（sizes の 640px）に補正されて 640 になる
    const viewerImage = await page.$eval('#new-viewer', (img) => ({ src: img.currentSrc, width: img.naturalWidth }));
    expect('（前提）新UIのビューアは縮小した画像を表示し、naturalWidth は実際の画素数ではない', viewerImage.src.includes('name=small') && viewerImage.width === 640, JSON.stringify(viewerImage));
    // 拡大画面が開かなかったときは、その中での確認（ダウンロードなど）を飛ばす
    const newOpening = await clickCenter('new-viewer');
    const newOpened = await isOpen();
    expect('新UI：クリックで拡大画面が開く', newOpened);
    if (newOpened) {
      const shown = await shownInViewer();
      expect('新UI：縮小された画像ではなく、オリジナル（2880×2160）を等倍で拡大する', shown?.src === 'https://pbs.twimg.com/media/NEWUI?format=jpg&name=orig' && shown.width === 2880 && shown.height === 2160 && shown.displayedWidth === 2880, JSON.stringify(shown));
      // 大きさを測る読み込みと PhotoSwipe の読み込みは、ふつうはブラウザが 1 回の通信にまとめる
      // （Firefox では、このテストの通信の横取りでキャッシュが効かず 2 回になるので、重複を除いて比べる）
      expect('新UI：webp のオリジナルが無ければ jpg を取り直す', JSON.stringify([...new Set(newOpening)]) === JSON.stringify([
        'https://pbs.twimg.com/media/NEWUI?format=webp&name=orig',
        'https://pbs.twimg.com/media/NEWUI?format=jpg&name=orig',
      ]), newOpening.join(' , '));
      const newUi = await download();
      expect('新UI：オリジナルをダウンロードする', JSON.stringify(newUi.originals) === JSON.stringify([
        'https://pbs.twimg.com/media/NEWUI?format=jpg&name=orig',
      ]), newUi.originals.join(' , '));
      expect('ファイル名は「ユーザー_投稿ID_番号.取れた形式」', newUi.files[0] === 'someuser_1234567890_1.jpg', newUi.files[0]);
      expect('保存に使った一時URLを、すぐには解放しない', (await page.evaluate(() => window.__revoked.length)) === 0);

      // ファイル名は、ページの URL から作る
      for (const [pathname, expected, label] of [
        ['/1234567/status/1234567890/photo/2', '1234567_1234567890_2.jpg', '数字だけのユーザー名でも、投稿IDを取り違えない'],
        ['/someuser/status/1234567890/mediaviewer', 'someuser_1234567890_NEWUI.jpg', '画像の番号が無いページでは、番号の代わりに画像のID'],
        ['/home', 'NEWUI.jpg', '投稿のページでなければ、画像のIDだけ'],
      ]) {
        await goTo(pathname);
        const { files } = await download();
        expect(`ファイル名：${label}`, files[0] === expected, files[0]);
      }
      await goTo('/someuser/status/1234567890/photo/1');

      const repeated = await download(3);
      expect('ダウンロードボタンを連打しても、保存は 1 回', repeated.files.length === 1 && repeated.originals.length === 1, `保存 ${repeated.files.length} 回、取得 ${repeated.originals.length} 回`);
      await close();
      expect('新UI：閉じるボタンで閉じる', !(await isOpen()));
    }

    // 元の画像が小さく（600×400）、srcset で選ばれた画像が縮小されていない場合
    await page.$eval('#new-viewer', (img) => {
      img.srcset = ['small 680w', 'medium 1200w', 'large 2048w'].map((c) => `https://pbs.twimg.com/media/SMALLPIC?format=jpg&name=${c}`).join(', ');
      img.src = 'https://pbs.twimg.com/media/SMALLPIC?format=jpg&name=large';
    });
    await page.waitForFunction(() => { const img = document.getElementById('new-viewer'); return img.currentSrc.includes('SMALLPIC') && img.complete && img.naturalWidth > 0; });
    const smallOpening = await clickCenter('new-viewer');
    if (await isOpen()) {
      const shown = await shownInViewer();
      expect('新UI：縮小されていない画像は、オリジナルを取りに行かずに実際の大きさ（600px）で拡大する', smallOpening.length === 0 && shown?.src === 'https://pbs.twimg.com/media/SMALLPIC?format=jpg&name=small' && shown.displayedWidth === 600, `${JSON.stringify(shown)} / ${smallOpening.join(' , ')}`);
      await close();
    } else {
      expect('新UI：縮小されていない画像は、オリジナルを取りに行かずに実際の大きさ（600px）で拡大する', false, '拡大画面が開かなかった');
    }

    // 旧UIのビューアは、縮小されていない画像（name=4096x4096 で 2048×1365）を表示している
    const oldOpening = await clickCenter('old-viewer');
    const oldOpened = await isOpen();
    expect('旧UI：クリックで拡大画面が開く', oldOpened);
    if (oldOpened) {
      const shown = await shownInViewer();
      expect('旧UI：縮小されていない画像は、オリジナルを取りに行かずにそのまま拡大する', oldOpening.length === 0 && shown?.src === 'https://pbs.twimg.com/media/OLDUI?format=jpg&name=4096x4096', `${JSON.stringify(shown)} / ${oldOpening.join(' , ')}`);
      const oldUi = await download();
      expect('旧UI：オリジナルを 1 回で取得する', JSON.stringify(oldUi.originals) === JSON.stringify([
        'https://pbs.twimg.com/media/OLDUI?format=jpg&name=orig',
      ]), oldUi.originals.join(' , '));
      await close();
    }

    // オリジナルがどの形式でも取れない画像（縮小された webp を表示している）
    const broken = 'https://pbs.twimg.com/media/BROKEN?format=webp&name=large';
    await page.$eval('#old-viewer', (img, src) => { img.src = src; }, broken);
    await page.waitForFunction(() => document.getElementById('old-viewer').naturalWidth > 0);
    const brokenOpening = await clickCenter('old-viewer');
    if (await isOpen()) {
      const shown = await shownInViewer();
      expect('オリジナルが取れなければ、表示中の画像を拡大する', shown?.src === broken && brokenOpening.length === 3, `${JSON.stringify(shown)} / ${brokenOpening.join(' , ')}`);
      const failed = await download();
      expect('ダウンロードは webp → jpg → png の順に試す', JSON.stringify(failed.originals) === JSON.stringify(['webp', 'jpg', 'png'].map((f) => `https://pbs.twimg.com/media/BROKEN?format=${f}&name=orig`)), failed.originals.join(' , '));
      const button = await page.$eval('.pswp__button--download-button', (el) => ({ failed: el.classList.contains('zoomimage-download-failed'), title: el.title, disabled: el.disabled }));
      expect('ダウンロードに失敗したら、保存せずにボタンで知らせる', failed.files.length === 0 && button.failed && button.title === 'Download failed' && !button.disabled, JSON.stringify(button));
      await close();
    } else {
      expect('オリジナルが取れなくても拡大画面が開く', false, '拡大画面が開かなかった');
    }

    // オリジナルの大きさが 3 秒以内にわからない画像（5 秒遅れて届く）
    const timeoutSrc = 'https://pbs.twimg.com/media/TIMEOUT?format=jpg&name=large';
    await page.$eval('#old-viewer', (img, src) => { img.src = src; }, timeoutSrc);
    await page.waitForFunction(() => document.getElementById('old-viewer').naturalWidth > 0);
    await clickCenter('old-viewer');
    await sleep(2800);
    if (await isOpen()) {
      const shown = await shownInViewer();
      const originals = [...new Set(requests.filter((u) => u.includes('name=orig')))];
      const stillLoading = await page.evaluate(() => window.__probes.some((img) => (img.getAttribute('src') || '').includes('TIMEOUT?format=jpg&name=orig')));
      expect('オリジナルの大きさが 3 秒でわからなければ、表示中の画像で開き、オリジナルの読み込みを止める',
        shown?.src === timeoutSrc && JSON.stringify(originals) === JSON.stringify(['https://pbs.twimg.com/media/TIMEOUT?format=jpg&name=orig']) && !stillLoading,
        `${JSON.stringify(shown)} / ${originals.join(' , ')} / 読み込み中のまま: ${stillLoading}`);
      await close();
    } else {
      expect('オリジナルの大きさが 3 秒でわからなければ、表示中の画像で開き、オリジナルの読み込みを止める', false, '拡大画面が開かなかった');
    }

    // オリジナルを待っている間に、X のビューアが閉じられた（オリジナルは 1.5 秒遅れて届く）
    await page.$eval('#old-viewer', (img) => { img.src = 'https://pbs.twimg.com/media/SLOW?format=jpg&name=large'; });
    await page.waitForFunction(() => document.getElementById('old-viewer').naturalWidth > 0);
    const slowBox = await page.$eval('#old-viewer', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.mouse.click(slowBox.x, slowBox.y);
    await page.evaluate(() => { window.__layers = document.getElementById('layers'); window.__layers.remove(); });
    await sleep(2500);
    expect('オリジナルを待っている間に X のビューアが閉じられたら、拡大画面を開かない', !(await isOpen()));
    if (await isOpen()) await close();
    await page.evaluate(() => document.body.append(window.__layers));

    await clickCenter('timeline');
    expect('タイムラインの画像（リンクが重なっている）では開かない', !(await isOpen()));
    await clickCenter('reply');
    expect('リンクの中の画像では開かない', !(await isOpen()));

    // ヒントは、動画を一度も拡大していないうちに確かめる（拡大すると出なくなる）
    await checkHint(page, expect);
    await checkVideo(page, expect);
    await checkTimelineVideo(page, expect, results);
    await checkVideoCursor(page, expect);
    await checkMinimap(page, expect);
    // ページを読み込み直すので最後に確かめる
    await checkStorageBroken(page, expect);
  } finally {
    await browser.close();
  }
  return results;
}

// 動画の使い方のヒント（動画の上にマウスを 1 秒置くと出す。3 回まで、拡大したらもう出さない）
async function checkHint(page, expect) {
  const hint = () => page.evaluate(() => document.querySelector('.zoomimage-hint')?.textContent || null);
  const saved = () => page.evaluate(() => window.__storage.videoHint || null);
  const center = (selector) => page.$eval(selector, (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 4, y: r.top + r.height / 2 }; });
  const timeline = await center('#tl-video');
  const viewer = await center('#video');
  // 動画のない所（下の空いている所）
  const leave = async () => {
    await page.mouse.move(600, 760, { steps: 3 });
    await sleep(400);
  };
  const rest = async (point) => {
    await page.mouse.move(point.x, point.y, { steps: 3 });
    await sleep(1400);
  };

  await page.mouse.move(timeline.x, timeline.y, { steps: 3 });
  await sleep(300);
  expect('ヒント：動画の上にマウスを置いてすぐには出さない', (await hint()) === null);
  await sleep(1100);
  const text = await hint();
  expect('ヒント：動画の上にマウスを 1 秒置くと、Shift＋ホイールの使い方を出し、回数を覚える', Boolean(text?.includes('Shift')) && (await saved())?.count === 1, `${text} / ${JSON.stringify(await saved())}`);
  await leave();
  expect('ヒント：マウスが動画から離れたら消す', (await hint()) === null);

  await rest(viewer);
  await leave();
  await rest(timeline);
  await leave();
  await rest(timeline);
  expect('ヒント：3 回出したら、もう出さない', (await hint()) === null && (await saved())?.count === 3, JSON.stringify(await saved()));
  await leave();

  await page.mouse.move(timeline.x, timeline.y);
  await page.keyboard.down('Shift');
  await page.mouse.wheel({ deltaY: -100 });
  await page.keyboard.up('Shift');
  await sleep(200);
  expect('ヒント：動画を拡大したら、使ったことを覚える（もう出さない）', (await saved())?.used === true, JSON.stringify(await saved()));
  await page.keyboard.press('Escape');
  await sleep(200);
  await leave();
}

// 動画の拡大（ビューアの中の動画を、その場で拡大する）
async function checkVideo(page, expect) {
  const video = () => page.$eval('#video', (v) => {
    const r = v.getBoundingClientRect();
    const style = getComputedStyle(v);
    return { scale: style.scale, translate: style.translate, left: r.left, top: r.top, width: r.width, height: r.height, overflow: v.parentElement.style.overflow };
  });
  const counts = () => page.evaluate(() => ({ wheels: window.__wheels, escapes: window.__escapes, toggles: window.__videoToggles }));
  const wheel = async (x, y, deltaY, times = 1, deltaX = 0) => {
    await page.mouse.move(x, y);
    for (let i = 0; i < times; i++) {
      await page.mouse.wheel({ deltaX, deltaY });
      await sleep(50);
    }
    await sleep(200);
  };
  const drag = async (from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(from.x + (to.x - from.x) * i / 5, from.y + (to.y - from.y) * i / 5);
    await page.mouse.up();
    await sleep(200);
  };
  // translate の値（縦が 0 のときは「0px」のように 1 つだけになる）
  const translate = (v) => {
    const [x = '0', y = '0'] = v.translate === 'none' ? [] : v.translate.split(' ');
    return [parseFloat(x), parseFloat(y)];
  };

  // 動画の枠（480×270）の、左から 1/4・上から 1/3 の点
  const before = await video();
  const point = { x: before.left + before.width / 4, y: before.top + before.height / 3 };

  let start = await counts();
  await wheel(point.x, point.y, -100, 3);
  let v = await video();
  const anchored = Math.abs((point.x - v.left) / v.width - 0.25) < 0.01 && Math.abs((point.y - v.top) / v.height - 1 / 3) < 0.01;
  expect('動画：ホイールで、カーソルの位置を中心に拡大する', parseFloat(v.scale) > 1.5 && anchored && (await counts()).wheels === start.wheels, JSON.stringify(v));
  expect('動画：拡大した映像は、プレイヤーの枠からはみ出さない（枠の overflow を hidden にする）', v.overflow === 'hidden', v.overflow);

  // ドラッグで見る位置を動かす（ドラッグのあとのクリックでは、再生・一時停止しない）
  start = await counts();
  const [x0, y0] = translate(v);
  await drag(point, { x: point.x + 40, y: point.y + 30 });
  v = await video();
  const [x1, y1] = translate(v);
  expect('動画：拡大中はドラッグで見る位置を動かす', Math.round(x1 - x0) === 40 && Math.round(y1 - y0) === 30, `${x0},${y0} → ${x1},${y1}`);
  expect('動画：ドラッグのあとのクリックでは、再生・一時停止しない', (await counts()).toggles === start.toggles, JSON.stringify(await counts()));

  await page.mouse.click(point.x, point.y);
  await sleep(200);
  expect('動画：拡大中も、動かさずにクリックすれば再生・一時停止する', (await counts()).toggles === start.toggles + 1 && (await video()).translate === v.translate, JSON.stringify(await counts()));

  const seek = await page.$eval('#video-seek', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await drag(seek, { x: seek.x + 80, y: seek.y });
  expect('動画：シークバーなどの操作部品の上ではドラッグしない', (await video()).translate === v.translate, (await video()).translate);

  // 右下いっぱいまでドラッグする（画面の外へは動かせないので、画面の右下の端まで）
  await drag(point, { x: 1270, y: 790 });
  const [x2, y2] = translate(await video());
  expect('動画：映像が枠を埋めたままの範囲までしか動かない', x2 === 0 && y2 === 0, `${x2},${y2}`);

  // Esc で元に戻す（このときの Esc は X まで届けない。拡大していないときの Esc は届ける）
  start = await counts();
  await page.keyboard.press('Escape');
  await sleep(200);
  v = await video();
  expect('動画：Esc で元に戻し、その Esc では X のビューアを閉じない', v.scale === 'none' && v.translate === 'none' && v.overflow === '' && (await counts()).escapes === start.escapes, JSON.stringify({ ...v, ...(await counts()) }));
  await page.keyboard.press('Escape');
  await sleep(200);
  expect('動画：拡大していないときの Esc は、そのまま X に届ける', (await counts()).escapes === start.escapes + 1);

  // 縮小しきったら元に戻り、それ以上のホイールは X に届ける
  await wheel(point.x, point.y, -100, 2);
  start = await counts();
  await wheel(point.x, point.y, 100, 6);
  v = await video();
  expect('動画：縮小しきったら元に戻り、それ以上のホイールはそのまま X に届ける', v.scale === 'none' && v.overflow === '' && (await counts()).wheels > start.wheels, JSON.stringify({ ...v, ...(await counts()) }));

  start = await counts();
  await wheel(point.x, point.y, 0, 1, -100);
  expect('動画：横向きのホイール（画像の切り替え）では拡大せず、そのまま X に届ける', (await video()).scale === 'none' && (await counts()).wheels === start.wheels + 1);

  const reply = await page.$eval('#reply-video', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  start = await counts();
  await wheel(reply.x, reply.y, -100);
  expect('動画：ビューア内の返信（投稿）の動画は拡大しない', (await page.$eval('#reply-video', (el) => getComputedStyle(el).scale)) === 'none' && (await counts()).wheels === start.wheels + 1);
}

// タイムラインの動画（Shift+ホイールで拡大する。全画面表示中はホイールだけで拡大する）
async function checkTimelineVideo(page, expect, results) {
  const state = (id) => page.$eval(`#${id}`, (v) => {
    const r = v.getBoundingClientRect();
    return { scale: getComputedStyle(v).scale, left: r.left, top: r.top, width: r.width, height: r.height };
  });
  const counts = () => page.evaluate(() => ({ wheels: window.__wheels, toggles: window.__videoToggles }));
  const wheel = async (x, y, { deltaX = 0, deltaY = 0, shift = false, times = 1 } = {}) => {
    await page.mouse.move(x, y);
    if (shift) await page.keyboard.down('Shift');
    for (let i = 0; i < times; i++) {
      await page.mouse.wheel({ deltaX, deltaY });
      await sleep(50);
    }
    if (shift) await page.keyboard.up('Shift');
    await sleep(200);
  };
  // カーソルの下の点が、拡大しても同じ割合の位置にあるか
  const anchored = (v, point, rx, ry) => Math.abs((point.x - v.left) / v.width - rx) < 0.01 && Math.abs((point.y - v.top) / v.height - ry) < 0.01;

  const before = await state('tl-video');
  // 動画（320×180）の、左から 1/4・上から 1/2 の点（上に重なったヘッダーの下ではない所）
  const point = { x: before.left + before.width / 4, y: before.top + before.height / 2 };

  let start = await counts();
  await wheel(point.x, point.y, { deltaY: -100 });
  expect('タイムラインの動画：ホイールだけでは拡大せず、ページのスクロールのまま', (await state('tl-video')).scale === 'none' && (await counts()).wheels === start.wheels + 1);

  start = await counts();
  await wheel(point.x, point.y, { deltaY: -100, shift: true, times: 3 });
  let v = await state('tl-video');
  expect('タイムラインの動画：Shift+ホイールで、カーソルの位置を中心に拡大する', parseFloat(v.scale) > 1.5 && anchored(v, point, 0.25, 0.5) && (await counts()).wheels === start.wheels, JSON.stringify(v));

  // ページがスクロールしても、続けて正しい位置で拡大できる
  await page.evaluate(() => window.scrollTo(0, 40));
  await sleep(200);
  const scrolled = { x: point.x, y: point.y - 40 };
  const ratio = await page.$eval('#tl-video', (el, p) => { const r = el.getBoundingClientRect(); return { x: (p.x - r.left) / r.width, y: (p.y - r.top) / r.height }; }, scrolled);
  await wheel(scrolled.x, scrolled.y, { deltaY: -100, shift: true });
  v = await state('tl-video');
  expect('タイムラインの動画：ページをスクロールしたあとも、カーソルの位置を中心に拡大する', anchored(v, scrolled, ratio.x, ratio.y), `${JSON.stringify(ratio)} / ${JSON.stringify(v)}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(200);

  await page.keyboard.press('ArrowRight');
  await sleep(100);
  expect('タイムラインの動画：矢印キー（X の早送り・巻き戻し）では拡大を戻さない', (await state('tl-video')).scale !== 'none');
  // 返信の入力欄などで押した Esc は、拡大を戻さずに、そのまま X に届ける
  const escapes = await page.evaluate(() => window.__escapes);
  await page.focus('#reply-input');
  await page.keyboard.press('Escape');
  await sleep(100);
  expect('タイムラインの動画：入力欄で押した Esc は、拡大を戻さずにそのまま X に届ける', (await state('tl-video')).scale !== 'none' && (await page.evaluate(() => window.__escapes)) === escapes + 1);
  await page.$eval('#reply-input', (el) => el.blur());

  // ウィンドウの外でボタンを離して、pointerup が届かなかったとき（拡大した状態から確かめる）
  await wheel(point.x, point.y, { deltaY: -100, shift: true });
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 10, point.y + 10, { steps: 3 });
  const dragged = await state('tl-video');
  await page.$eval('#tl-overlay', (el, p) => {
    for (const d of [30, 60]) el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: p.x + d, clientY: p.y + d, buttons: 0 }));
  }, point);
  await sleep(100);
  const released = await state('tl-video');
  await page.mouse.up();
  expect('タイムラインの動画：ボタンを押していないのにマウスが動いたら、ドラッグを終える（ウィンドウの外で離したとき）', dragged.scale !== 'none' && released.left === dragged.left && released.top === dragged.top, `${JSON.stringify(dragged)} → ${released.left},${released.top}`);

  await page.keyboard.press('Escape');
  await sleep(100);
  expect('タイムラインの動画：Esc で元に戻す', (await state('tl-video')).scale === 'none');

  // Shift を押したホイールが横向き（deltaX）になるブラウザ
  await wheel(point.x, point.y, { deltaX: -100, shift: true, times: 2 });
  expect('タイムラインの動画：Shift+ホイールが横向きになっても拡大する', parseFloat((await state('tl-video')).scale) > 1.2);
  await page.keyboard.press('Escape');
  await sleep(100);

  const header = await page.$eval('#sticky-header', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await wheel(header.x, header.y, { deltaY: -100, shift: true });
  expect('タイムラインの動画：上に重なったヘッダーの上では、下の動画を拡大しない', (await state('tl-video')).scale === 'none');

  // 全画面表示中は、ホイールだけで拡大する（ヘッドレスのブラウザで全画面にできないときは確かめない）
  const fullscreenButton = await page.$eval('#tl-fullscreen', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.click(fullscreenButton.x, fullscreenButton.y);
  await sleep(800);
  if (await page.evaluate(() => document.fullscreenElement?.id === 'tl-player')) {
    const full = await state('tl-video');
    const center = { x: full.left + full.width / 2, y: full.top + full.height / 2 };
    await wheel(center.x, center.y, { deltaY: -100, times: 2 });
    v = await state('tl-video');
    expect('全画面表示中の動画：ホイールだけで拡大する', parseFloat(v.scale) > 1.2 && anchored(v, center, 0.5, 0.5), JSON.stringify(v));
    await sleep(300);
    expect('全画面表示中の動画：ミニマップも全画面の中に出す', await page.evaluate(() => Boolean(document.fullscreenElement?.contains(document.querySelector('.zoomimage-minimap')))));
    await page.evaluate(() => document.exitFullscreen());
    await sleep(800);
    expect('全画面表示をやめたら、元に戻す', (await state('tl-video')).scale === 'none');
  } else {
    results.push({ name: '全画面表示中の動画：ホイールだけで拡大する（ヘッドレスで全画面にできないため確かめていない）', ok: true, skipped: true });
  }
}

// 動画の上のカーソルの形（映像の上に重なった X の操作部品のカーソルで確かめる）
async function checkVideoCursor(page, expect) {
  const cursor = (id) => page.$eval(`#${id}`, (el) => getComputedStyle(el).cursor);
  const box = await page.$eval('#tl-video', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 4, y: r.top + r.height / 2 }; });
  const seek = await page.$eval('#tl-seek', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  const settle = () => sleep(150);

  const header = await page.$eval('#sticky-header', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(header.x, header.y);
  await page.keyboard.down('Shift');
  await settle();
  expect('カーソル：動画の上に重なったヘッダーの上では、Shift を押しても虫眼鏡にしない', (await cursor('sticky-header')) !== 'zoom-in', await cursor('sticky-header'));
  await page.keyboard.up('Shift');

  await page.mouse.move(box.x, box.y);
  await settle();
  expect('カーソル：Shift を押していないときは変えない', (await cursor('tl-overlay')) !== 'zoom-in', await cursor('tl-overlay'));
  await page.keyboard.down('Shift');
  await settle();
  expect('カーソル：動画の上で Shift を押すと虫眼鏡になる', (await cursor('tl-overlay')) === 'zoom-in', await cursor('tl-overlay'));
  await page.mouse.wheel({ deltaY: -100 });
  await page.mouse.wheel({ deltaY: -100 });
  await page.keyboard.up('Shift');
  await settle();
  expect('カーソル：拡大中の動画の上では、つかむ手になる', (await cursor('tl-overlay')) === 'grab', await cursor('tl-overlay'));

  await page.mouse.down();
  await page.mouse.move(box.x + 10, box.y + 10);
  await settle();
  const dragging = await cursor('tl-overlay');
  await page.mouse.up();
  await settle();
  expect('カーソル：ドラッグ中はつかんでいる手になり、離すとつかむ手に戻る', dragging === 'grabbing' && (await cursor('tl-overlay')) === 'grab', `${dragging} → ${await cursor('tl-overlay')}`);

  await page.mouse.move(seek.x, seek.y);
  await settle();
  expect('カーソル：拡大中でも、シークバーなどの操作部品の上では変えない', (await cursor('tl-seek')) !== 'grab', await cursor('tl-seek'));
  await page.mouse.move(1200, 700);
  await settle();
  expect('カーソル：動画の外では変えない', (await page.evaluate(() => document.documentElement.dataset.zoomimageCursor)) === undefined);

  await page.mouse.move(box.x, box.y);
  await page.keyboard.press('Escape');
  await settle();
  expect('カーソル：元に戻したら、つかむ手をやめる', (await cursor('tl-overlay')) !== 'grab' && (await cursor('tl-overlay')) !== 'zoom-in', await cursor('tl-overlay'));
}

// 拡張が更新されて、開いたままのタブの古いコードから保存領域が使えなくなったとき（呼ぶとエラーになる）
// 一度も拡大していない状態から、最初のホイール 1 回（「使った」と保存する）で拡大できるかを確かめる
async function checkStorageBroken(page, expect) {
  await page.reload();
  await sleep(800);
  await page.evaluate(() => { window.__storageBroken = true; });
  const point = await page.$eval('#tl-video', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 4, y: r.top + r.height / 2 }; });
  await page.mouse.move(point.x, point.y);
  await page.keyboard.down('Shift');
  await page.mouse.wheel({ deltaY: -100 });
  await page.keyboard.up('Shift');
  await sleep(200);
  const scale = await page.$eval('#tl-video', (v) => getComputedStyle(v).scale);
  expect('保存領域が使えなくなっても（拡張の更新のあと）、最初のホイールから動画を拡大できる', parseFloat(scale) > 1.1, scale);
  await page.keyboard.press('Escape');
}

// 動画の拡大中のミニマップ（タイムラインの動画には、赤一色の映像が流れている）
async function checkMinimap(page, expect) {
  const minimap = () => page.evaluate(() => {
    const map = document.querySelector('.zoomimage-minimap');
    if (!map) return null;
    const player = document.getElementById('tl-player');
    const video = document.getElementById('tl-video');
    const m = map.getBoundingClientRect();
    const p = player.getBoundingClientRect();
    const view = map.querySelector('.zoomimage-minimap-view');
    const style = getComputedStyle(video);
    const [tx = '0', ty = '0'] = style.translate === 'none' ? [] : style.translate.split(' ');
    const canvas = map.querySelector('canvas');
    const pixel = [...canvas.getContext('2d').getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data];
    return {
      leftGap: Math.round(m.left - p.right), rightGap: Math.round(p.left - m.right), topGap: Math.round(m.top - p.top), width: Math.round(m.width),
      overlaps: m.left < p.right && m.right > p.left && m.top < p.bottom && m.bottom > p.top, hidden: getComputedStyle(map).display === 'none',
      label: map.querySelector('.zoomimage-minimap-scale').textContent, scale: parseFloat(style.scale), tx: parseFloat(tx), ty: parseFloat(ty),
      view: { left: parseFloat(view.style.left), top: parseFloat(view.style.top), width: parseFloat(view.style.width) },
      videoWidth: video.offsetWidth, videoHeight: video.offsetHeight, pointerEvents: getComputedStyle(map).pointerEvents,
      faded: map.classList.contains('zoomimage-minimap-faded'), pixel,
    };
  });
  const box = await page.$eval('#tl-video', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 4, y: r.top + r.height / 2 }; });

  await page.mouse.move(box.x, box.y);
  expect('ミニマップ：拡大していないときは出さない', (await minimap()) === null);
  await page.keyboard.down('Shift');
  for (let i = 0; i < 4; i++) await page.mouse.wheel({ deltaY: -100 });
  await page.keyboard.up('Shift');
  await sleep(500);

  let m = await minimap();
  // プレイヤーは画面の上端にあるので、ミニマップの上端は画面の端から 8px の所になる
  expect('ミニマップ：拡大中は、動画に重ならないようプレイヤーの右に出す', m && !m.overlaps && !m.hidden && m.leftGap === 8 && m.topGap === 8 && m.width >= 100 && m.width <= 204, JSON.stringify(m));
  expect('ミニマップ：倍率を表示する', m?.label === `×${m?.scale.toFixed(1)}`, `${m?.label} / ${m?.scale}`);
  const expectedLeft = (-m.tx / m.scale / m.videoWidth) * 100;
  const expectedTop = (-m.ty / m.scale / m.videoHeight) * 100;
  expect('ミニマップ：見ている範囲を枠で示す', Math.abs(m.view.left - expectedLeft) < 0.5 && Math.abs(m.view.top - expectedTop) < 0.5 && Math.abs(m.view.width - 100 / m.scale) < 0.5, `${JSON.stringify(m.view)} / 期待 ${expectedLeft.toFixed(1)}, ${expectedTop.toFixed(1)}, ${(100 / m.scale).toFixed(1)}`);
  expect('ミニマップ：動画の今のフレームを描く', m.pixel[0] > 150 && m.pixel[1] < 80 && m.pixel[2] < 80, JSON.stringify(m.pixel));
  expect('ミニマップ：マウスの操作は受け取らない', m.pointerEvents === 'none');

  // ドラッグで見る位置を動かすと、枠も動く
  await page.mouse.down();
  await page.mouse.move(box.x + 30, box.y + 20, { steps: 5 });
  await page.mouse.up();
  await sleep(300);
  const moved = await minimap();
  expect('ミニマップ：見る位置を動かすと、枠も動く', moved.view.left < m.view.left && moved.view.top < m.view.top, `${JSON.stringify(m.view)} → ${JSON.stringify(moved.view)}`);

  const mapCenter = await page.$eval('.zoomimage-minimap', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(mapCenter.x, mapCenter.y);
  await sleep(300);
  expect('ミニマップ：マウスを上に置くと薄くなる', (await minimap()).faded);
  const beneath = await page.evaluate((p) => Boolean(document.elementFromPoint(p.x, p.y)?.closest('.zoomimage-minimap')), mapCenter);
  expect('ミニマップ：クリックは、ミニマップの下の要素に届く', !beneath);

  // 画面の右に入りきらないときは、プレイヤーの左に出す
  await page.setViewport({ width: 1000, height: 800 });
  await sleep(300);
  m = await minimap();
  expect('ミニマップ：画面の右に入りきらないときは、プレイヤーの左に出す', m && !m.overlaps && m.rightGap === 8, JSON.stringify(m));
  await page.setViewport({ width: 1280, height: 800 });
  await sleep(300);

  // プレイヤーがスクロールで画面の外に出たら隠す
  await page.evaluate(() => window.scrollTo(0, 400));
  await sleep(300);
  const offscreen = await minimap();
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(300);
  expect('ミニマップ：プレイヤーが画面の外に出たら隠し、戻ったらまた出す', offscreen?.hidden && !(await minimap()).hidden, JSON.stringify(offscreen));

  await page.keyboard.press('Escape');
  await sleep(300);
  expect('ミニマップ：元に戻したら消す', (await minimap()) === null);
}

const targets = process.argv[2] ? [process.argv[2]] : Object.keys(BROWSERS);
if (targets.some((name) => !BROWSERS[name])) {
  console.error('使い方: node test/run.js [chrome | firefox]');
  process.exit(1);
}
const server = await startServer();
let failed = 0;
try {
  for (const name of targets) {
    console.log(`■ ${name}`);
    // 「--」は、その環境では確かめられなかった項目
    for (const { name: label, ok, skipped, detail } of await check(name, server.address().port)) {
      if (!ok) failed++;
      console.log(`  ${skipped ? '--  ' : ok ? 'OK  ' : 'NG  '}${label}${!ok && detail ? `（${detail}）` : ''}`);
    }
  }
} catch (e) {
  failed++;
  console.error(e);
} finally {
  server.close();
}
console.log(failed ? `\n${failed} 件失敗しました` : '\nすべて OK');
process.exitCode = failed ? 1 : 0;
