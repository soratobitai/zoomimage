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
  } finally {
    await browser.close();
  }
  return results;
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
    for (const { name: label, ok, detail } of await check(name, server.address().port)) {
      if (!ok) failed++;
      console.log(`  ${ok ? 'OK  ' : 'NG  '}${label}${!ok && detail ? `（${detail}）` : ''}`);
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
