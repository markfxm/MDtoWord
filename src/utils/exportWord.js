import { saveAs } from 'file-saver';
import { prepareMathForWord } from './mathImageRenderer.js';
import { asWordCompatibleBlob } from './htmlDocxWord.js';
import { replaceTwemojiInHtml } from './emojiUtils.js';

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = reject;
  reader.readAsDataURL(blob);
});

const isFetchableImageSrc = (src) => {
  if (!src || src.startsWith('data:')) return false;
  return /^(https?:|blob:|\/)/i.test(src);
};

const getImageProxyUrl = (absoluteSrc) => {
  const configuredProxy = window.MD_TO_WORD_CONFIG?.imageProxyUrl || import.meta.env.VITE_IMAGE_PROXY_URL;
  const proxyBase = configuredProxy || '/api/image-proxy';
  const separator = proxyBase.includes('?') ? '&' : '?';
  return `${proxyBase}${separator}url=${encodeURIComponent(absoluteSrc)}`;
};

const inferImageMimeType = (src, fallback = 'image/png') => {
  const cleanSrc = src.split('?')[0].toLowerCase();
  if (cleanSrc.endsWith('.jpg') || cleanSrc.endsWith('.jpeg')) return 'image/jpeg';
  if (cleanSrc.endsWith('.gif')) return 'image/gif';
  if (cleanSrc.endsWith('.webp')) return 'image/webp';
  if (cleanSrc.endsWith('.svg')) return 'image/svg+xml';
  if (cleanSrc.endsWith('.bmp')) return 'image/bmp';
  return fallback;
};

const normalizeImageBlob = (blob, src, contentType) => {
  const mimeType = contentType?.split(';')[0] || blob.type;
  if (mimeType?.startsWith('image/')) {
    return blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  }
  return new Blob([blob], { type: inferImageMimeType(src) });
};

const fetchImageBlob = async (absoluteSrc) => {
  try {
    const response = await fetch(absoluteSrc);
    if (!response.ok) throw new Error(`图片下载失败：${response.status}`);
    return normalizeImageBlob(
      await response.blob(),
      absoluteSrc,
      response.headers.get('content-type')
    );
  } catch (directError) {
    if (!/^https?:\/\//i.test(absoluteSrc)) throw directError;

    const proxyUrl = getImageProxyUrl(absoluteSrc);
    const proxyResponse = await fetch(proxyUrl);
    if (!proxyResponse.ok) {
      throw new Error(`图片代理下载失败：${proxyResponse.status}`);
    }

    return normalizeImageBlob(
      await proxyResponse.blob(),
      absoluteSrc,
      proxyResponse.headers.get('content-type')
    );
  }
};

const inlineImagesForWord = async (images, report) => {
  const groups = new Map();
  let completed = 0;
  for (const img of images) {
    const src = img.getAttribute('src');
    if (!isFetchableImageSrc(src)) {
      completed++;
      continue;
    }
    const url = new URL(src, window.location.href).href;
    if (!groups.has(url)) groups.set(url, []);
    groups.get(url).push(img);
  }

  // 同一 URL 只取一次。共享迭代器，最多同时下载六张（含代理重试）。
  report(completed);
  let failed = 0;
  const pending = groups.entries();
  const worker = async () => {
    for (const [url, targets] of pending) {
      try {
        const data = await blobToDataUrl(await fetchImageBlob(url));
        for (const img of targets) {
          img.removeAttribute('srcset');
          img.setAttribute('src', data);
        }
        completed += targets.length;
        report(completed);
      } catch (error) {
        console.warn('图片内嵌失败:', url, error);
        failed += targets.length;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, groups.size) }, worker));
  if (failed) throw new Error(`有 ${failed} 张图片无法内嵌。请检查图片链接或代理服务。`);
};

const getSafeDocxFilename = (documentTitle) => {
  const fallbackName = '文档导出';
  const baseName = (documentTitle || fallbackName)
    .replace(/\.md$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();

  return `${baseName || fallbackName}.docx`;
};

// 在无浏览上下文的文档中复制正文，避免副本自动下载图片。KaTeX 只留位置。
const copyForExport = (preview) => {
  const doc = document.implementation.createHTMLDocument('');
  const formulas = [];
  const copy = (source) => {
    const target = doc.importNode(source, false);
    if (source.classList?.contains('katex')) {
      const math = source.querySelector('math');
      const latex = math?.querySelector('annotation')?.textContent;
      const { fontSize, color } = getComputedStyle(source.parentElement);
      formulas.push({ math, latex, fontSize, color });
      if (!latex) target.textContent = source.textContent;
    } else {
      for (const child of source.childNodes) target.appendChild(copy(child));
    }
    return target;
  };
  return { clone: copy(preview), formulas };
};

const prepareHtml = (clone) => {
  // 通用清理：修复 WPS 项目符号问题
  clone.querySelectorAll('li').forEach(li => {
    li.querySelectorAll('p, div').forEach(p => {
      const span = clone.ownerDocument.createElement('span');
      while (p.firstChild) span.appendChild(p.firstChild);
      p.parentNode.replaceChild(span, p);
    });
    li.innerHTML = li.innerHTML.trim().replace(/\n/g, ' ');
  });

  const html = clone.innerHTML;
  const withEmoji = replaceTwemojiInHtml(html);
  if (withEmoji !== html) clone.innerHTML = withEmoji;
};

const htmlWordBlob = (clone) => {
  const finalHtmlBody = clone.innerHTML;

  // 注入 Word 专用样式（优化 MathML 显示）
  const documentHtml = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
    <head>
        <meta charset="utf-8">
        <!--[if gte mso 9]>
        <xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom></w:WordDocument></xml>
        <![endif]-->
        <style>
            body { font-family: "Microsoft YaHei", "SimSun", "Calibri", serif; line-height: 1.6; }
            h1, h2, h3 { color: #1f2937; margin: 20px 0 12px; font-weight: bold; }
            p { margin-bottom: 14px; }
            img { max-width: 100%; height: auto; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #d1d5db; padding: 8px 12px; }
            .katex { margin: 0.5em 0; }
            math { font-size: 1.1em; } /* 让 MathML 在 Word 里更清晰 */
        </style>
    </head>
    <body>${finalHtmlBody}</body>
    </html>
  `;

  return asWordCompatibleBlob(documentHtml, {
    orientation: 'portrait',
    margins: { top: 1440, right: 1440, bottom: 1440, left: 1440 }
  });
};

export const downloadWord = async ({
  previewEl,
  markdownContent,
  isWpsCompatible,
  documentTitle,
  onDownloadStart,
  onProgress,
  onDownloadEnd
}) => {
  if (!markdownContent.trim()) {
    alert("请输入或粘贴一些 Markdown 内容！");
    return;
  }

  if (onDownloadStart) onDownloadStart();

  try {
    if (!previewEl) throw new Error('找不到预览容器');

    const { clone, formulas } = copyForExport(previewEl);
    const native = !isWpsCompatible && formulas.length
      ? await import('./nativeDocxWord.js')
      : null;
    if (!native) prepareHtml(clone);
    // 在公式转图之前记录原文插图，避免同一公式重复计数。
    const images = clone.querySelectorAll('img');
    const report = (stage, mathDone, imagesDone) => onProgress?.({
      stage, mathDone, mathTotal: formulas.length, imagesDone, imagesTotal: images.length
    });
    const equations = await prepareMathForWord(formulas, clone, native?.toOmml,
      done => report('math', done, 0));
    if (images.length) {
      await inlineImagesForWord(images, done => report('images', formulas.length, done));
    }
    report('packing', formulas.length, images.length);
    if (!document.hidden) await new Promise(resolve => setTimeout(resolve, 0));
    const convertedDocx = native
      ? await native.nativeDocxBlob(clone, equations)
      : await htmlWordBlob(clone);
    saveAs(convertedDocx, getSafeDocxFilename(documentTitle));
    report('done', formulas.length, images.length);
  } catch (error) {
    console.error('导出 Word 出错（请打开 F12 看详细错误）:', error);
    alert(error?.message || '导出失败，请刷新页面重试（或勾选“公式转为图片”获得最高兼容）');
  } finally {
    if (onDownloadEnd) onDownloadEnd();
  }
};
