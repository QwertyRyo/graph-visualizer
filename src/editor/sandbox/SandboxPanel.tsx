import { cpp } from "@codemirror/lang-cpp";
import { java } from "@codemirror/lang-java";
import { python } from "@codemirror/lang-python";
import CodeMirror, { type ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { useEffect, useMemo, useRef, useState } from "react";
import { openAuthDialog } from "../../auth/authDialogStore";
import { useAuth } from "../../data/auth";
import { buttonClass, floatingCard, primaryButton } from "../layout/styles";
import { WindowBar } from "../layout/WindowBar";
import {
  closeCodePanel,
  DRAWER_WIDTH,
  isCodeLanguage,
  LIMITS_TEXT,
  loadCode,
  runCode,
  saveCode,
  setCodeLanguage,
  stopCode,
  toggleCodePanel,
  useCodePanel,
  type Report,
} from "./codeRunner";
import { functionFrame } from "./functionFrame";
import { CODE_LANGUAGES, LANGUAGE_LABELS, SIGNATURES, type CodeLanguage } from "./languages";

const SAVE_DELAY_MS = 400;
const SLIDE_MS = 200;

const LANGUAGE_SUPPORT: Record<CodeLanguage, ReturnType<typeof python>> = {
  python: python(),
  cpp: cpp(),
  java: java(),
};

const PHASE_TEXT = { loading: "Loading Python…", queued: "Waiting for the judge…", running: "Running…" } as const;

const TRACE_HELP: Record<CodeLanguage, string> = {
  python:
    "from graph import discover, visit, finish, back_edge, tree_edge, reject_edge, relax, set_distance, log",
  cpp: '#include "graph.h", then trace::discover, visit, finish, back_edge, tree_edge, reject_edge, relax, set_distance, log',
  java: "import judge.Graph; import judge.Trace; then Trace.discover, visit, finish, backEdge, treeEdge, rejectEdge, relax, setDistance, log",
};

const TONE_CLASSES: Record<Report["tone"], string> = {
  ok: "border-emerald-600 bg-emerald-50 text-emerald-900",
  warning: "border-amber-500 bg-amber-50 text-amber-900",
  error: "border-danger bg-red-50 text-danger-strong",
};

// the code editor, the Run button and what the program printed
function CodePanel() {
  const language = useCodePanel((s) => s.language);
  const phase = useCodePanel((s) => s.phase);
  const report = useCodePanel((s) => s.report);
  const signedIn = useAuth((s) => s.user !== null);
  const [source, setSource] = useState(() => loadCode(language));
  const editor = useRef<ReactCodeMirrorRef>(null);
  const busy = phase !== "idle";
  const needsSignIn = language !== "python" && !signedIn;

  useEffect(() => {
    const timer = setTimeout(() => saveCode(language, source), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [language, source]);

  // the syntax, and the locked traverse() frame, for this language
  const extensions = useMemo(() => [LANGUAGE_SUPPORT[language], functionFrame(language)], [language]);

  function chooseLanguage(next: string) {
    if (!isCodeLanguage(next) || next === language) return;
    // each language keeps its own draft
    saveCode(language, source);
    setCodeLanguage(next);
    setSource(loadCode(next));
  }

  function goToLine(line: number) {
    const view = editor.current?.view;
    if (!view || line > view.state.doc.lines) return;
    view.dispatch({ selection: { anchor: view.state.doc.line(line).from }, scrollIntoView: true });
    view.focus();
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-2">
        <div role="radiogroup" aria-label="Language" className="flex">
          {CODE_LANGUAGES.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={id === language}
              disabled={busy}
              onClick={() => chooseLanguage(id)}
              className={buttonClass(id === language)}
            >
              {LANGUAGE_LABELS[id]}
            </button>
          ))}
        </div>
        <span className="ml-auto flex items-center gap-2">
          {busy ? (
            <button type="button" onClick={stopCode} className={`${primaryButton} bg-danger hover:bg-danger-strong`}>
              Stop
            </button>
          ) : (
            <button
              type="button"
              disabled={needsSignIn}
              title={needsSignIn ? "Sign in to run C++ and Java" : `Run on your graph (${LIMITS_TEXT[language]})`}
              onClick={() => void runCode(language, source)}
              className={primaryButton}
            >
              Run
            </button>
          )}
        </span>
      </div>

      <div className="min-h-40 flex-1 overflow-hidden border-b border-slate-200 text-[13px] normal-case">
        <CodeMirror
          // a fresh editor per language, so the locked frame always matches the code it holds
          key={language}
          ref={editor}
          value={source}
          onChange={setSource}
          extensions={extensions}
          height="100%"
          className="h-full"
          aria-label={`${LANGUAGE_LABELS[language]} code`}
          basicSetup={{ foldGutter: false, highlightActiveLineGutter: false }}
        />
      </div>

      <div className="max-h-[40%] shrink-0 space-y-2 overflow-y-auto p-2 text-sm" aria-live="polite">
        {needsSignIn && (
          <p className="text-slate-600">
            C++ and Java run on our server.{" "}
            <button type="button" className="text-accent-strong underline" onClick={() => openAuthDialog("signIn")}>
              Sign in
            </button>{" "}
            to run them.
          </p>
        )}
        {busy && <p className="font-mono text-xs text-slate-500">{PHASE_TEXT[phase]}</p>}
        {report && !busy && (
          <div className={`border-l-4 px-2 py-1 ${TONE_CLASSES[report.tone]}`}>
            <p className="font-semibold">
              {report.title}
              {report.steps > 0 && <span className="font-normal"> · {report.steps.toLocaleString("en-US")} steps</span>}
              {report.errorLine !== null && (
                <button type="button" className="ml-2 text-xs underline" onClick={() => goToLine(report.errorLine!)}>
                  go to line {report.errorLine}
                </button>
              )}
            </p>
            {report.detail && <pre className="mt-1 max-h-48 overflow-auto font-mono text-xs whitespace-pre-wrap normal-case">{report.detail}</pre>}
          </div>
        )}
        {report && report.console.length > 0 && !busy && (
          <section aria-label="Console output">
            <h3 className="font-mono text-xs font-semibold tracking-wide text-slate-500 uppercase">Console</h3>
            <pre className="mt-1 max-h-40 overflow-auto bg-slate-50 p-1.5 font-mono text-xs whitespace-pre-wrap normal-case">{report.console.join("\n")}</pre>
          </section>
        )}
        {!report && !busy && !needsSignIn && (
          <p className="text-xs text-slate-500">
            The locked <code className="normal-case">{SIGNATURES[language]}</code> runs on the graph you drew, from its root: write its
            body, and each trace call becomes a step. {TRACE_HELP[language]}. Limits: {LIMITS_TEXT[language]}.
          </p>
        )}
      </div>
    </>
  );
}

// a tab on the right edge; clicking it slides the code panel out to the left
export function CodeDrawer() {
  const open = useCodePanel((s) => s.open);
  const slide = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  return (
    <div className="pointer-events-auto flex h-full items-start">
      <button
        type="button"
        onClick={toggleCodePanel}
        aria-expanded={open}
        aria-controls="code-drawer"
        title={open ? "Hide the code" : "Write your own algorithm"}
        className={`z-10 -mr-px flex items-center gap-2 border border-ink px-2 py-3 font-mono text-xs font-bold tracking-widest uppercase [writing-mode:vertical-rl] ${
          open ? "border-r-0 bg-ink text-accent-bright" : "bg-white text-ink shadow-[4px_4px_0_0_var(--color-ink)] hover:bg-accent-soft"
        }`}
      >
        {/* upright, pointing the way the drawer moves */}
        <span aria-hidden className="text-sm [writing-mode:horizontal-tb]">
          {open ? "›" : "‹"}
        </span>
        Code
      </button>
      <div
        className="h-full overflow-hidden"
        style={{
          width: open ? DRAWER_WIDTH : 0,
          // hidden once it has slid shut, so nothing behind the tab can be seen or reached
          visibility: open ? "visible" : "hidden",
          transition: slide ? `width ${SLIDE_MS}ms ease-out, visibility 0s linear ${open ? 0 : SLIDE_MS}ms` : "none",
        }}
      >
        {/* kept mounted while hidden, so the code and the editor's undo history survive */}
        <aside
          id="code-drawer"
          aria-label="Custom code"
          inert={!open}
          className={`flex h-full flex-col overflow-hidden ${floatingCard}`}
          style={{ width: DRAWER_WIDTH }}
        >
          <WindowBar title="Custom code">
            <button type="button" aria-label="Hide the code" title="Hide the code" onClick={closeCodePanel} className="px-1 text-slate-400 hover:text-white">
              »
            </button>
          </WindowBar>
          <CodePanel />
        </aside>
      </div>
    </div>
  );
}
