import { expect, test } from "@playwright/test";
import { EditorState, ExternalChange } from "@uiw/react-codemirror";
import { functionFrame, hasFrame } from "../../src/editor/sandbox/functionFrame";
import { CODE_LANGUAGES, FRAMES, STARTER_CODE, traverseOpening } from "../../src/editor/sandbox/languages";
import { REFERENCE_ALGORITHMS, REFERENCE_PROGRAMS } from "./referencePrograms";

// The editor's locked frame: traverse()'s header, the discovered and finished arrays with their
// comments, and C++/Java's closing braces can't be changed; everything else can.

const editorWith = (language: (typeof CODE_LANGUAGES)[number], doc: string) => EditorState.create({ doc, extensions: functionFrame(language) });

// the document after a user edit: unchanged if the frame refused it
function edit(state: EditorState, change: (doc: string) => { from: number; to?: number; insert?: string }) {
  return state.update({ changes: change(state.doc.toString()) }).state.doc.toString();
}

for (const language of CODE_LANGUAGES) {
  test.describe(`${language}`, () => {
    const source = STARTER_CODE[language];
    const opening = traverseOpening(language);
    const lockedLines = opening.split("\n");

    test("the starter code and every reference program have the frame", () => {
      expect(hasFrame(language, source)).toBe(true);
      for (const algorithm of REFERENCE_ALGORITHMS) expect(hasFrame(language, REFERENCE_PROGRAMS[language][algorithm]), algorithm).toBe(true);
    });

    test("the starter is the frame with an empty body", () => {
      expect(source).toContain(opening);
      for (const line of FRAMES[language].footer) expect(source).toContain(line);
    });

    test("the body and the code above the function can be edited", () => {
      const state = editorWith(language, source);
      const bodyStart = source.indexOf(opening) + opening.length + 1;
      const indent = language === "python" ? "    " : language === "cpp" ? "  " : "    ";
      expect(edit(state, () => ({ from: bodyStart, insert: `${indent}// a note\n` }))).toContain("// a note");
      expect(edit(state, () => ({ from: 0, insert: "// at the top\n" }))).toMatch(/^\/\/ at the top/);
    });

    test("no locked line can be edited or deleted: the header, the arrays and their comments", () => {
      const state = editorWith(language, source);
      for (const line of lockedLines) {
        const at = source.indexOf(line);
        expect(edit(state, () => ({ from: at + Math.min(6, line.length), insert: "x" })), line).toBe(source);
        expect(edit(state, () => ({ from: at, to: at + line.length + 1 })), line).toBe(source);
      }
      // selecting everything and deleting it
      expect(edit(state, (doc) => ({ from: 0, to: doc.length }))).toBe(source);
    });

    test("nothing can be slipped in between the locked lines, only before and after them", () => {
      const state = editorWith(language, source);
      const at = source.indexOf(opening);
      const afterHeader = at + lockedLines[0].length;
      expect(edit(state, () => ({ from: afterHeader, insert: "\n" }))).toBe(source);
      expect(edit(state, () => ({ from: at, insert: "\n" }))).toContain(`\n\n${lockedLines[0]}`);
      expect(edit(state, () => ({ from: at + opening.length, insert: "\n" }))).toContain(`${opening}\n\n`);
    });

    test("the app may still load other code that has the frame", () => {
      const state = editorWith(language, source);
      const other = REFERENCE_PROGRAMS[language].dfs;
      const replaced = state.update({ changes: { from: 0, to: source.length, insert: other }, annotations: ExternalChange.of(true) });
      expect(replaced.state.doc.toString()).toBe(other);
    });
  });
}

test("the closing braces of C++ and Java end the code and can't be removed", () => {
  for (const language of ["cpp", "java"] as const) {
    const source = STARTER_CODE[language];
    const state = editorWith(language, source);
    const lastBrace = source.lastIndexOf("}");
    expect(edit(state, () => ({ from: lastBrace, to: lastBrace + 1 }))).toBe(source);
    // nothing may follow them, but blank lines may
    expect(edit(state, (doc) => ({ from: doc.length, insert: "int helper() { return 1; }\n" }))).toBe(source);
    expect(edit(state, (doc) => ({ from: doc.length, insert: "\n" }))).toBe(`${source}\n`);
  }
});

test("a draft without the frame is recognised, so the editor can start over", () => {
  expect(hasFrame("python", "print('old style')\n")).toBe(false);
  // the old frame: the header without the arrays
  expect(hasFrame("python", "def traverse(graph, start):\n    pass\n")).toBe(false);
  expect(hasFrame("cpp", "int main() {}\n")).toBe(false);
  expect(hasFrame("java", "public class Main {\n  public static void main(String[] a) {}\n}\n")).toBe(false);
});
