// The two element helpers that the tabs of the admins share. A string handed to them becomes a
// text node or an attribute value, never markup: whatever came from a member, a file or the
// database is shown as the characters it is.

export type Attrs = Record<string, string | boolean | undefined>;

/** An element with its attributes and children. `false` and `null` children are left out. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Attrs = {}, ...kids: Array<Node | string | null | false>
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') e.className = String(v);
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  }
  for (const kid of kids) if (kid) e.append(kid);
  return e;
}

/** A button that is never a submit button. */
export function button(label: string, cls: string, fn: () => void) {
  const b = h('button', { type: 'button', class: cls }, label);
  b.addEventListener('click', fn);
  return b;
}
