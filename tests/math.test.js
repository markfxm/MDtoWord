import test from 'node:test';
import assert from 'node:assert/strict';
import { Document, Packer, Paragraph } from 'docx';
import JSZip from 'jszip';
import katex from 'katex';
import { importEquation } from '../src/utils/mathOmml.js';
import { renderMarkdownWithMath } from '../src/utils/markdownUtils.js';
import { cleanupMathContent } from '../src/utils/mathUtils.js';

test('each distinct formula and display mode renders once per document', (t) => {
  const render = t.mock.method(katex, 'renderToString');
  const input = '$x$ $ x $\n\n$$x$$\n\n@@@MATHBLOCK0@@@';
  const html = renderMarkdownWithMath(input, { isForWord: true });
  assert.equal(render.mock.callCount(), 2);
  assert.equal(html.match(/<math\b/g).length, 3);
  assert.equal(html.match(/display="block"/g).length, 1);
  assert.match(html, /@@@MATHBLOCK0@@@/);
  renderMarkdownWithMath('$x$', { isForWord: true });
  assert.equal(render.mock.callCount(), 3);
});

test('OCR entities are decoded once inside formulas', () => {
  assert.equal(cleanupMathContent('20 &lt; S &gt; K&#x27; + T&#39;'), "20 < S > K' + T'");
  assert.equal(cleanupMathContent('&amp;lt;'), '&lt;');
});

test('Word stores native equations, escaped comparisons and structured fractions', async () => {
  const equation = importEquation(
    '<math><mrow><mi mathvariant="normal">S</mi><mo>&lt;</mo>' +
    '<mfrac><mn>1</mn><mn>2</mn></mfrac><mo>≤</mo><msqrt><mi>x</mi></msqrt></mrow></math>'
  );
  const paragraph = new Paragraph({ children: [equation] });
  const doc = new Document({ sections: [{ children: [paragraph] }] });
  const zip = await JSZip.loadAsync(await Packer.toBuffer(doc));
  const xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /<w:p><m:oMath\b/);
  assert.match(xml, /&lt;.*<m:f>.*≤.*<m:rad>/);
  assert.doesNotMatch(xml, /undefined|altChunk|&amp;lt;/);
});

test('empty OMML triggers fallback instead of silently losing a formula', () => {
  assert.throws(() => importEquation('<math><mrow/></math>'), /OMML/);
});

test('aligned and matrix rows survive Markdown cleanup', () => {
  const aligned = String.raw`\begin{aligned}a=&b\\=&c\end{aligned}`;
  const matrix = String.raw`\begin{matrix}a&b\\c&d\end{matrix}`;
  for (const expr of [aligned, matrix]) {
    assert.equal(cleanupMathContent(expr), expr);
    const rendered = renderMarkdownWithMath('$$' + expr + '$$', { isForWord: true });
    assert.equal(rendered.match(/<mtr>/g)?.length, 2);
  }
  assert.equal(cleanupMathContent(String.raw`x\_1 \= \\alpha`), String.raw`x_1 = \alpha`);
});
