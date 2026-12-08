// @uiw/react-codemirror re-exports @codemirror/state and @codemirror/view: one version for all
import {
  Decoration,
  EditorState,
  EditorView,
  ExternalChange,
  RangeSetBuilder,
  StateField,
  type DecorationSet,
  type Extension,
  type Text,
} from "@uiw/react-codemirror";
import { FRAMES, type CodeLanguage, type Frame } from "./languages";

// The function the sandbox calls, locked in the editor: its header, the discovered and finished
// arrays with their comments, and (for C++ and Java) the closing braces can't be edited or
// deleted (FRAMES in templates.ts). Code goes in the body, and imports and helpers above it. An
// edit is allowed as long as the frame is still whole afterwards, wherever the cursor was, so
// typing, pasting and undo all follow one rule.

const LOCKED_TITLE = "Locked: the sandbox calls this function with the graph you drew";

// the 1-based numbers of the frame's lines, or null when the frame isn't whole
export function frameLines(doc: Text, frame: Frame): number[] | null {
  const locked: number[] = [];
  let line = 1;
  // each group's lines stand together, in order; code may go between groups
  for (const group of frame.header) {
    const fits = (first: number) => group.every((text, offset) => first + offset <= doc.lines && doc.line(first + offset).text === text);
    while (line <= doc.lines && !fits(line)) line++;
    if (line > doc.lines) return null;
    for (let offset = 0; offset < group.length; offset++) locked.push(line + offset);
    line += group.length;
  }
  // the footer ends the code; blank lines after it don't count
  let last = doc.lines;
  while (last > 0 && doc.line(last).text.trim() === "") last--;
  const firstFooter = last - frame.footer.length + 1;
  if (firstFooter < line) return null;
  for (const [offset, footer] of frame.footer.entries()) {
    if (doc.line(firstFooter + offset).text !== footer) return null;
    locked.push(firstFooter + offset);
  }
  return locked;
}

export const hasFrame = (language: CodeLanguage, source: string) => frameLines(EditorState.create({ doc: source }).doc, FRAMES[language]) !== null;

export function functionFrame(language: CodeLanguage): Extension {
  const frame = FRAMES[language];

  const lockedLines = (doc: Text): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    for (const number of frameLines(doc, frame) ?? []) {
      builder.add(doc.line(number).from, doc.line(number).from, Decoration.line({ class: "cm-locked-line", attributes: { title: LOCKED_TITLE } }));
    }
    return builder.finish();
  };

  return [
    // a user edit that would break the frame doesn't happen; code loaded by the app (a template,
    // another language's draft) replaces the whole document and is checked when it's loaded
    EditorState.transactionFilter.of((transaction) => {
      if (!transaction.docChanged || transaction.annotation(ExternalChange)) return transaction;
      return frameLines(transaction.newDoc, frame) ? transaction : [];
    }),
    StateField.define<DecorationSet>({
      create: (state) => lockedLines(state.doc),
      update: (decorations, transaction) => (transaction.docChanged ? lockedLines(transaction.newDoc) : decorations),
      provide: (field) => EditorView.decorations.from(field),
    }),
    EditorView.baseTheme({
      ".cm-locked-line": { backgroundColor: "#f1f5f9", color: "#64748b" },
      ".cm-locked-line::after": { content: '"🔒"', float: "right", fontSize: "10px", opacity: "0.6", paddingRight: "4px" },
    }),
  ];
}
