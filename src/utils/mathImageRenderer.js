import html2canvas from 'html2canvas';
import katex from 'katex';
import katexCss from 'katex/dist/katex.min.css?inline';
import { simpleMathSpan } from './mathUtils.js';

// html2canvas 克隆目标所在的整份 document。让它只看到一批公式和 KaTeX 样式。
const createCaptureFrame = () => {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0';
  document.body.append(frame);
  const doc = frame.contentDocument;
  const style = doc.createElement('style');
  style.textContent = katexCss + `
    body { margin: 0; }
    #formula { width: max-content; }
    #formula > div { width: max-content; box-sizing: border-box; overflow: hidden; white-space: nowrap; padding: 3px 3px 6px; }
    .katex-display { margin: 0; }
    .katex-display > .katex > .katex-html > .tag { position: static; margin-left: 1em; }
  `;
  doc.head.append(style);
  const target = doc.createElement('div');
  target.id = 'formula';
  doc.body.append(target);
  return frame;
};

// 每次调用 html2canvas 都会创建一个 iframe 并轮询加载状态。
// 同批公式共用一次截图，按整数像素边界裁切，避免相邻公式串入图片。
const scale = 3;
const batchSize = 24;
const maxPixels = 8_000_000;

const capture = async (doc, batch) => {
  const target = doc.getElementById('formula');
  const rows = batch.map(({ latex, display, fontSize, color }) => {
    const row = doc.createElement('div');
    row.style.fontSize = fontSize;
    row.style.color = color;
    row.innerHTML = katex.renderToString(latex, { displayMode: display, output: 'html' });
    return row;
  });
  target.replaceChildren(...rows);
  target.getBoundingClientRect();
  await doc.fonts.ready;
  const sizes = rows.map(row => {
    const rect = row.getBoundingClientRect();
    return { width: Math.ceil(rect.width), height: Math.ceil(rect.height) };
  });
  const width = Math.max(...sizes.map(size => size.width));
  const height = sizes.reduce((sum, size) => sum + size.height, 0);
  if (batch.length > 1 && (width * height * scale ** 2 > maxPixels || height * scale > 8192)) {
    return null;
  }
  rows.forEach((row, i) => { row.style.height = sizes[i].height + 'px'; });

  const canvas = await html2canvas(target, {
    backgroundColor: null, scale, width, height, logging: false
  });
  const crop = doc.createElement('canvas');
  const context = crop.getContext('2d');
  try {
    let y = 0;
    return sizes.map(({ width, height }) => {
      crop.width = width * scale;
      crop.height = height * scale;
      context.drawImage(canvas, 0, y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      y += crop.height;
      const src = crop.toDataURL('image/png');
      if (src === 'data:,') throw new Error('公式图片超出画布范围');
      const ratio = Math.min(1, 624 / width);
      return { src, width: Math.round(width * ratio), height: Math.round(height * ratio) };
    });
  } finally {
    canvas.width = canvas.height = crop.width = crop.height = 0;
  }
};

// 超出画布预算或有公式无法渲染时拆批重试，单个失败只影响该公式。
const renderBatch = async (doc, batch) => {
  let results;
  try {
    results = await capture(doc, batch);
  } catch (error) {
    if (batch.length === 1) {
      console.warn('公式图片生成失败，已保留 LaTeX', batch[0].latex, error);
      results = [null];
    }
  }
  if (!results) {
    const mid = Math.floor(batch.length / 2);
    await renderBatch(doc, batch.slice(0, mid));
    await renderBatch(doc, batch.slice(mid));
    return;
  }
  batch.forEach((entry, index) => {
    entry.image = results[index];
    for (const node of entry.nodes) replaceWithImage(node, entry);
    entry.nodes.length = 0;
  });
};

const replaceWithImage = (node, { image, latex }) => {
  if (!image) {
    node.replaceWith(latex);
    return;
  }
  const img = node.ownerDocument.createElement('img');
  Object.assign(img, image, { alt: latex });
  img.style.verticalAlign = 'middle';
  node.replaceWith(img);
};

export const prepareMathForWord = async (formulas, clone, toOmml, report) => {
  const nodes = clone.querySelectorAll('.katex');
  const equations = new WeakMap();
  const images = new Map();
  const batch = [];
  let frame;
  let pending = 0;
  const flush = async () => {
    if (!batch.length) return;
    frame ??= createCaptureFrame();
    await renderBatch(frame.contentDocument, batch);
    batch.length = 0;
    pending = 0;
  };
  try {
    for (let i = 0; i < nodes.length; i++) {
      report(i - pending);
      // 连续转换大量纯文本或原生公式时也定期交还主线程。
      if (!document.hidden && i && i % 100 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      const node = nodes[i];
      const { math, latex, fontSize, color } = formulas[i];
      if (!latex) continue;
      const display = node.parentElement.classList.contains('katex-display');
      if (display && node.closest('p')) node.closest('p').style.textAlign = 'center';

      if (toOmml) {
        try {
          const equation = toOmml(math);
          equations.set(node, equation);
          continue;
        } catch (error) {
          console.warn('公式转为 OMML 失败，尝试图片', latex, error);
        }
      } else if (!display && latex.length < 80) {
        const text = simpleMathSpan(math);
        if (text) {
          node.replaceWith(text);
          continue;
        }
      }

      const key = JSON.stringify([latex, display, fontSize, color]);
      let entry = images.get(key);
      if (!entry) {
        entry = { latex, display, fontSize, color, nodes: [] };
        images.set(key, entry);
        batch.push(entry);
      }
      if (entry.image !== undefined) {
        replaceWithImage(node, entry);
      } else {
        entry.nodes.push(node);
        pending++;
        if (batch.length === batchSize) await flush();
      }
    }
    await flush();
    if (nodes.length) report(nodes.length);
    return equations;
  } finally {
    frame?.remove();
    images.clear();
  }
};
