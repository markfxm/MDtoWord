const entities = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", '#39': "'", '#x27': "'" };

export const cleanupMathContent = (latex) => {
  if (!latex) return '';
  const decoded = latex.replace(/&(lt|gt|amp|quot|apos|#39|#x27);/gi,
    (_, entity) => entities[entity.toLowerCase()]);
  // 环境中的双反斜杠是换行，可能紧跟等号、字母或行距参数。
  const cleaned = decoded.replace(/(?<!\\)\\([=+\-\[\]().*_])/g, '$1');
  return cleaned.includes('\\begin{') ? cleaned : cleaned.replace(/\\\\([a-zA-Z])/g, '\\$1');
};

// 仅将简单行内公式转成可选文本。读取 KaTeX 已解析的符号和上下标，避免自行猜测命令边界。
export const simpleMathSpan = (math) => {
  const row = math.querySelector('semantics')?.firstElementChild;
  if (!row || row.localName !== 'mrow') return null;

  const span = document.createElement('span');
  span.style.fontFamily = '"Times New Roman", serif';
  const append = (node, parent, script = false) => {
    const name = node.localName;
    if (name === 'mrow') return Array.from(node.children).every(child => append(child, parent, script));
    if (!script && (name === 'msub' || name === 'msup')) {
      const [base, index] = node.children;
      if (!base || !index || !append(base, parent, true)) return false;
      const sub = document.createElement(name === 'msub' ? 'sub' : 'sup');
      parent.append(sub);
      return append(index, sub, true);
    }
    if (!['mi', 'mn', 'mo', 'mtext'].includes(name) || node.childElementCount) return false;
    const variant = node.getAttribute('mathvariant');
    if (variant && variant !== 'normal' && variant !== 'italic') return false;
    if (name === 'mi' && variant !== 'normal') {
      const italic = document.createElement('i');
      italic.textContent = node.textContent;
      parent.append(italic);
    } else {
      parent.append(node.textContent);
    }
    return true;
  };
  return append(row, span) && span.textContent.trim() ? span : null;
};
