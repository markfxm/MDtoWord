import { ImportedXmlComponent } from 'docx';
import { mml2omml } from 'mathml2omml';

export const importEquation = (mathML) => {
  // 保留 &lt; 和 &amp;，由 XML 解析器统一解码。避免生成无效的 m:t。
  const xml = mml2omml(mathML, { disableDecode: true })
    // mathml2omml 0.5 为 normal 等字体变体生成无效的样式值。保留 m:nor。
    .replaceAll('<m:sty m:val="undefined"/>', '')
    .replaceAll('<w:rPr/>', '')
    .replace(/(<m:argPr><m:scrLvl [^>]*\/><\/m:argPr>)\1+/g, '$1');
  // fromXmlString 的顶层是匿名文档，段落中只能插入实际的 m:oMath 元素。
  const equation = ImportedXmlComponent.fromXmlString(xml).root[0];
  if (equation?.rootKey !== 'm:oMath' || !/<m:(?:t\b[^>]*>[^<]+|chr\b)/.test(xml)
    || /<m:e>[^<]|<m:t\b[^>]*>[^<]*<m:/.test(xml)) {
    throw new Error('OMML 公式内容为空或结构无效');
  }
  return equation;
};

export const toOmml = (math) => {
  const source = math.cloneNode(true);
  source.querySelectorAll('annotation').forEach(node => node.remove());
  if (source.querySelector('menclose, mphantom, mpadded, merror')) {
    throw new Error('特殊布局需要以图片保留');
  }
  // KaTeX 的 \mathbin、\stackrel 等可能将整棵子树放入 mo，不能当纯文本处理。
  for (const token of source.querySelectorAll('mo, mi, mn, mtext')) {
    if (!token.childElementCount) continue;
    const row = document.createElementNS(math.namespaceURI, 'mrow');
    row.append(...token.childNodes);
    token.replaceWith(row);
  }
  // 隔离求和/积分的操作数，避免转换器将其与下一个运算符合并，丢失 m:r。
  for (const op of source.querySelectorAll('munderover, msubsup, munder, mover, msub, msup')) {
    if (!/^[∑∏∐∫-∳⋀-⋃]$/.test(op.firstElementChild?.textContent)) continue;
    const operand = op.nextElementSibling;
    if (!operand || operand.localName === 'mrow') continue;
    const row = document.createElementNS(math.namespaceURI, 'mrow');
    operand.replaceWith(row);
    row.append(operand);
  }
  return importEquation(new XMLSerializer().serializeToString(source));
};
