import {
  Document, ExternalHyperlink, ImageRun, Packer, Paragraph,
  Table, TableCell, TableRow, TextRun, WidthType
} from 'docx';
export { toOmml } from './mathOmml.js';

// Letter 纸张，左右各一英寸页边距。
const contentWidth = 624;

const imageRun = async (source) => {
  if (!source.src.startsWith('data:image/')) throw new Error('图片未能内嵌：' + source.alt);
  // 导出副本中的图片不自动加载，仅在需要尺寸时解码已内嵌的数据。
  const img = new Image();
  img.src = source.src;
  await img.decode();
  const widthAttr = source.style.width || source.getAttribute('width') || '';
  const requested = widthAttr.endsWith('%')
    ? contentWidth * parseFloat(widthAttr) / 100
    : parseFloat(widthAttr);
  const width = Math.min(contentWidth, requested || img.naturalWidth);
  const height = width * img.naturalHeight / img.naturalWidth;
  let data = img.src;
  let type = data.match(/^data:image\/(png|jpeg|jpg|gif|bmp);base64,/i)?.[1].toLowerCase();
  if (!type) {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    data = canvas.toDataURL('image/png');
    type = 'png';
  }
  return new ImageRun({
    type: type === 'jpeg' ? 'jpg' : type, data, transformation: { width, height },
    altText: { name: source.alt, description: source.alt, title: source.alt }
  });
};

export const nativeDocxBlob = async (root, equations) => {
  const images = new WeakMap();
  for (const img of root.querySelectorAll('img')) images.set(img, await imageRun(img));

  const blocks = (container, inherited = {}, prefix = '', depth = 0) => {
    const result = [];
    const tag = container.tagName;
    const props = {};
    if (/^H[1-6]$/.test(tag)) props.heading = 'Heading' + tag[1];
    const align = container.style.textAlign || container.getAttribute('align');
    if (['center', 'right', 'left', 'justify'].includes(align)) {
      props.alignment = align === 'justify' ? 'both' : align;
    }
    if (tag === 'BLOCKQUOTE' || depth) props.indent = { left: 360 * Math.max(depth, 1) };
    if (tag === 'TH') inherited = { ...inherited, bold: true };
    let runs = prefix ? [new TextRun(prefix)] : [];
    const flush = () => {
      if (runs.length) result.push(new Paragraph({ ...props, children: runs }));
      runs = [];
    };

    const visit = (node, style) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.nodeValue;
        if (!text.trim() && (!runs.length || text.includes('\n'))) return;
        runs.push(new TextRun({ ...style, text }));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const name = node.tagName;
      if (equations.has(node)) {
        runs.push(equations.get(node));
      } else if (name === 'IMG') {
        runs.push(images.get(node));
      } else if (name === 'BR') {
        runs.push(new TextRun({ break: 1 }));
      } else if (name === 'TABLE') {
        flush();
        if (!node.rows.length) return;
        const rows = Array.from(node.rows, row => new TableRow({
          tableHeader: row.parentElement.tagName === 'THEAD',
          children: Array.from(row.cells, cell => {
            const children = blocks(cell, style);
            return new TableCell({
              columnSpan: cell.colSpan, rowSpan: cell.rowSpan,
              children: children.length ? children : [new Paragraph('')]
            });
          })
        }));
        result.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
      } else if (name === 'UL' || name === 'OL') {
        flush();
        let number = node.start || 1;
        for (const li of node.children) {
          const marker = name === 'OL' ? number++ + '. ' : '• ';
          result.push(...blocks(li, style, marker, depth + 1));
        }
      } else if (/^(P|DIV|H[1-6]|BLOCKQUOTE|PRE|HR)$/.test(name)) {
        if (name === 'P' && tag === 'LI' && !result.length && runs.length === 1) {
          node.childNodes.forEach(child => visit(child, style));
          flush();
          return;
        }
        flush();
        if (name === 'PRE') {
          for (const text of node.textContent.split('\n')) {
            result.push(new Paragraph({ children: [new TextRun({ text, font: 'Consolas' })] }));
          }
        } else if (name === 'HR') {
          result.push(new Paragraph({ thematicBreak: true }));
        } else {
          result.push(...blocks(node, style, '', depth));
        }
      } else if (!['SCRIPT', 'STYLE', 'TEMPLATE'].includes(name)) {
        const nested = { ...style };
        if (name === 'STRONG' || name === 'B') nested.bold = true;
        if (name === 'EM' || name === 'I') nested.italics = true;
        if (name === 'DEL' || name === 'S') nested.strike = true;
        if (name === 'SUP') nested.superScript = true;
        if (name === 'SUB') nested.subScript = true;
        if (name === 'CODE') nested.font = 'Consolas';
        const link = name === 'A' && /^(https?:|mailto:)/i.test(node.getAttribute('href'));
        if (link) nested.style = 'Hyperlink';
        const start = runs.length;
        node.childNodes.forEach(child => visit(child, nested));
        if (link) runs.push(new ExternalHyperlink({ link: node.href, children: runs.splice(start) }));
      }
    };
    container.childNodes.forEach(node => visit(node, inherited));
    flush();
    return result;
  };

  const doc = new Document({
    sections: [{
      properties: { page: {
        size: { width: 12240, height: 15840 },
        margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 }
      } },
      children: blocks(root)
    }]
  });
  return Packer.toBlob(doc);
};
