// The names that the texts of the home and Research pages set in italics.
// Pure functions, no import: the tests and the portal load this file as it is.
// Comments in src/ say "italics", never the bare name of the utility: Tailwind reads this folder
// and adds a rule to the stylesheet for every utility name it meets, in a comment too.

// ---------------------------------------------------------------------------------- names in italics

/** A run of a page text. `latin`: the run is the Latin name of a species, which a page sets in italics. */
export interface Piece {
  text: string;
  latin: boolean;
}

/**
 * A text of the home or the Research page as runs, with every one of `names` in italics
 * wherever it stands. A star around a name (*Hordeum spontaneum*) is how a text marks one; the
 * stars are dropped. The names are those of all the texts together (italicNames() in
 * sitecontent.ts), so a name that is in italics in one place is in italics in every place.
 * A page writes a run that is a Latin name as <i> and the rest as text.
 */
export function pieces(text: string, names: Iterable<string>): Piece[] {
  const plain = text.replace(/\*([^*]+)\*/g, '$1');
  // The longest name first, so that a name inside a longer one does not cut it.
  const wanted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  const out: Piece[] = [];
  let rest = plain;
  while (rest !== '') {
    let at = -1;
    let found = '';
    for (const name of wanted) {
      const i = rest.indexOf(name);
      if (i !== -1 && (at === -1 || i < at)) {
        at = i;
        found = name;
      }
    }
    if (at === -1) break;
    if (at > 0) out.push({ text: rest.slice(0, at), latin: false });
    out.push({ text: found, latin: true });
    rest = rest.slice(at + found.length);
  }
  if (rest !== '') out.push({ text: rest, latin: false });
  return out;
}
