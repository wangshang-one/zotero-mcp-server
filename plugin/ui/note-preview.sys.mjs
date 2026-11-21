const hidden = new Set(['script', 'style', 'template', 'iframe', 'object', 'noscript']);
const block = /^(?:p|div|ul|ol|li|tr|blockquote|pre|h[1-6])$/;

/**
 * @typedef {{nodeType: number, nodeValue?: string | null, localName?: string, childNodes: ArrayLike<PreviewNode>}} PreviewNode
 * @param {string} html
 * @param {(html: string) => {childNodes: ArrayLike<PreviewNode>}} parseBody
 * @returns {string}
 */
export function notePreviewText(html, parseBody) {
  const parts = [];
  /** @type {(PreviewNode | '\n' | '\t')[]} */
  const stack = [];
  /** @param {{childNodes: ArrayLike<PreviewNode>}} node */
  function pushChildren(node) {
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  function blockBreak() {
    if (parts.length && !parts.at(-1).endsWith('\n')) parts.push('\n');
  }
  pushChildren(parseBody(html));
  while (stack.length) {
    const node = stack.pop();
    if (node === '\n') blockBreak();
    else if (node === '\t') parts.push('\t');
    else if (node.nodeType === 3 && node.nodeValue) parts.push(node.nodeValue);
    else if (node.nodeType === 1 && !hidden.has(node.localName)) {
      const tag = node.localName;
      if (tag === 'br') {
        parts.push('\n');
        continue;
      }
      if (block.test(tag)) {
        blockBreak();
        stack.push('\n');
      } else if (tag === 'td' || tag === 'th') {
        stack.push('\t');
      }
      pushChildren(node);
    }
  }
  return parts.join('').trimEnd();
}

/**
 * @param {Pick<Document, 'createElementNS'>} doc
 * @param {string} html
 */
export function documentNotePreview(doc, html) {
  return notePreviewText(html, (body) => {
    const template = /** @type {HTMLTemplateElement} */ (
      doc.createElementNS('http://www.w3.org/1999/xhtml', 'template')
    );
    // Template contents stay inert. Only extracted text enters the chrome document.
    template.innerHTML = body;
    return template.content;
  });
}
