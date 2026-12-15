import html2canvas from 'html2canvas';
import katex from 'katex';
import katexCss from 'katex/dist/katex.min.css?inline';
import { simpleMathSpan } from './mathUtils.js';

// html2canvas 克隆目标所在的整份 document。让它只看到单个公式和 KaTeX 样式。
const createCaptureFrame = () => {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0';
  document.body.append(frame);
  const doc = frame.contentDocument;
  const style = doc.createElement('style');
  style.textContent = katexCss + `
    body { margin: 0; }
    #formula { width: max-content; white-space: nowrap; padding: 3px 3px 6px; }
    .katex-display { margin: 0; }
    .katex-display > .katex > .katex-html > .tag { position: static; margin-left: 1em; }
  `;
  doc.head.append(style);
  const target = doc.createElement('div');
  target.id = 'formula';
  doc.body.append(target);
  return frame;
};

const capture = async (doc, latex, display, fontSize, color) => {
  const target = doc.getElementById('formula');
  target.style.fontSize = fontSize;
  target.style.color = color;
  target.innerHTML = katex.renderToString(latex, { displayMode: display, output: 'html' });
  // 在字体加载后测量，否则分式、根号可能在画布边缘被截断。
  target.getBoundingClientRect();
  await doc.fonts.ready;
  const rect = target.getBoundingClientRect();
  const scale = 3;
  const width = Math.ceil(rect.width);
  const height = Math.ceil(rect.height);
  const canvas = await html2canvas(target, {
    backgroundColor: null, scale, width, height, logging: false
  });
  try {
    const src = canvas.toDataURL('image/png');
    if (src === 'data:,') throw new Error('公式图片超出画布范围');
    const ratio = Math.min(1, 624 / width);
    return { src, width: Math.round(width * ratio), height: Math.round(height * ratio) };
  } finally {
    canvas.width = canvas.height = 0;
  }
};

export const prepareMathForWord = async (formulas, clone, toOmml, report) => {
  const nodes = clone.querySelectorAll('.katex');
  const equations = new WeakMap();
  const images = new Map();
  let frame;
  try {
    for (let i = 0; i < nodes.length; i++) {
      report(i);
      // 连续转换大量纯文本或原生公式时也定期交还主线程。
      if (i && i % 100 === 0) await new Promise(resolve => setTimeout(resolve, 0));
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

      try {
        const key = JSON.stringify([latex, display, fontSize, color]);
        if (!images.has(key)) {
          frame ??= createCaptureFrame();
          images.set(key, await capture(frame.contentDocument, latex, display, fontSize, color));
        }
        const img = node.ownerDocument.createElement('img');
        Object.assign(img, images.get(key), { alt: latex });
        img.style.verticalAlign = 'middle';
        node.replaceWith(img);
      } catch (error) {
        console.warn('公式图片生成失败，已保留 LaTeX', latex, error);
        node.replaceWith(latex);
      }
    }
    if (nodes.length) report(nodes.length);
    return equations;
  } finally {
    frame?.remove();
    images.clear();
  }
};
