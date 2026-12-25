/**
 * "Check workspace": the problems of every Pike file, open or not (ADR 0064).
 *
 * A process of its own finds them (jobProcess.ts). Here they go to the client,
 * for the files that are not open; an open file has its live ones. They stay
 * until a change may have made them untrue. Then those files are checked again.
 */

import { CancellationToken, MessageType, ShowMessageNotification, type WorkDoneProgressReporter } from "vscode-languageserver/node";
import type { FileAnswer, FilesAnswer, WorkspaceJob } from "../check/jobProtocol";
import { isPikeAllowed } from "../features/pikeTrust";
import type { ServerContext } from "../serverContext";
import { logInfo, logWarn } from "../util/errorLog";
import { pathToUri } from "../util/uri";
import { folderOf, foldersOf, shownPath } from "../util/workspaceFolders";
import { startJob, type JobEnd, type JobProcess } from "./jobProcess";
import { ProblemList, realPathOf } from "./problemList";
import { Tally, type CheckAnswer } from "./summary";

/** More than any one Pike project has, as for `check`. */
const FILES_MAX = 10_000;
const TIME_MS_MAX = 15 * 60_000;
/** An editor gives up on a compile early to stay quick. This one waits, as `check` does. */
const COMPILE_MS = 30_000;
/** A save comes twice, from the editor and from the file watcher, and "Save all" is many of them. */
const RECHECK_AFTER_MS = 500;
const REPORT_EVERY_MS = 100;
/** Past these it is simply everything. */
const CHANGES_MAX = 1_000;

type ProgressWithToken = WorkDoneProgressReporter & { token: CancellationToken };

export interface WorkspaceCheckLimits { filesMax: number; timeMs: number }

export class WorkspaceCheck {
  private readonly listed = new ProblemList();
  /** What has changed and was not looked at yet, by real path. */
  private changed = new Set<string>();
  private hasAllChanged = false;
  /** To be checked, whatever has changed. */
  private due = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private job: JobProcess | undefined;
  private isChecking = false;
  /** Whether the user has asked for a check in this session. */
  private isUsed = false;
  private isDisposed = false;

  constructor(
    private readonly context: () => ServerContext,
    private readonly limits: WorkspaceCheckLimits = { filesMax: FILES_MAX, timeMs: TIME_MS_MAX },
  ) {}

  // -------------------------------------------------------------------------
  // The command
  // -------------------------------------------------------------------------

  /** Resolves when it is over and the user was told. */
  async check(token: CancellationToken): Promise<CheckAnswer | { text: string }> {
    if (this.isChecking) {
      const text = "The workspace is being checked already.";
      this.show(MessageType.Info, text);
      return { text };
    }
    this.isChecking = this.isUsed = true;
    const tally = new Tally();
    const progress = await this.beginProgress();
    try {
      // What it was about is checked now anyway.
      this.job?.stop();
      await this.job?.ended;
      const answer = await this.checkAll(tally, progress, [token, progress.token]);
      this.tell(answer);
      return answer;
    } finally {
      progress.done();
      this.isChecking = false;
      this.recheckSoon();
    }
  }

  private async checkAll(tally: Tally, progress: ProgressWithToken, tokens: CancellationToken[]): Promise<CheckAnswer> {
    let isLate = false;
    let reportedAt = 0;
    let all: ReadonlySet<string> = new Set();
    const onFiles = ({ files, notChecked }: FilesAnswer): void => {
      tally.files = files.length;
      for (const entry of notChecked) tally.addNotChecked(entry);
      all = new Set(files.map((path) => realPathOf(pathToUri(path))));
    };
    const onFile = (file: FileAnswer): void => {
      tally.add(file);
      if (!this.take(file)) tally.unlisted++;
      if (performance.now() - reportedAt < REPORT_EVERY_MS) return;
      reportedAt = performance.now();
      progress.report(Math.floor(100 * tally.checked / tally.files), `${tally.checked} of ${tally.files} files`);
    };
    const job = this.run(undefined, onFiles, onFile);
    const stopping = tokens.map((token) => token.isCancellationRequested ? job.stop() : token.onCancellationRequested(() => job.stop()));
    const timer = setTimeout(() => { isLate = true; job.stop(); }, this.limits.timeMs);
    const end = await job.ended;
    clearTimeout(timer);
    for (const stop of stopping) stop?.dispose();
    // A file that is gone, or that the settings leave out now.
    if (end.kind === "done") this.keepOnly((realPath) => all.has(realPath));
    return tally.answer(isLate ? { kind: "late" } : end, { timeMs: this.limits.timeMs, isTrusted: isPikeAllowed() });
  }

  private async beginProgress(): Promise<ProgressWithToken> {
    const { window } = this.context().connection;
    const progress = await window.createWorkDoneProgress()
      .catch(() => Object.assign(window.attachWorkDoneProgress(undefined), { token: CancellationToken.None }));
    progress.begin("Checking workspace", 0, "looking for Pike files", true);
    return progress;
  }

  /** Not `connection.window.show…Message`: those are questions, and Emacs waits for an answer to one without any choice. */
  private show(type: MessageType, message: string): void {
    void this.context().connection.sendNotification(ShowMessageNotification.type, { type, message });
  }

  /** To every client in the way all of them have, and the files by name in the log. */
  private tell({ text, isComplete, notChecked }: CheckAnswer): void {
    if (this.isDisposed) return;
    this.show(isComplete ? MessageType.Info : MessageType.Warning, text);
    if (notChecked.length === 0) return;
    const { connection, index } = this.context();
    // Pike's own words can be a whole backtrace.
    const lines = notChecked.map(({ path, reason }) => `  ${shownPath(index.workspaceRoot, path)}: ${reason.split("\n", 1)[0]}`);
    connection.console.warn(`Check workspace: not looked at in full:\n${lines.join("\n")}`);
  }

  // -------------------------------------------------------------------------
  // What it found
  // -------------------------------------------------------------------------

  /** False when the list is full. */
  private take({ path, uri, diagnostics, notChecked, uses }: FileAnswer): boolean {
    const realPath = realPathOf(uri);
    // The folder was closed meanwhile.
    if (folderOf(this.context().index.workspaceRoot, path) === undefined) return true;
    // No answer is no news. What it had stays.
    if (notChecked?.kind === "failed" && this.listed.get(realPath)) return true;
    if (diagnostics.length === 0) {
      this.drop(realPath);
      return true;
    }
    if (!this.listed.set(realPath, { path, uri, diagnostics, uses })) {
      this.publish(realPath, uri, []);
      return false;
    }
    this.publish(realPath, uri, diagnostics);
    return true;
  }

  private publish(realPath: string, uri: string, diagnostics: FileAnswer["diagnostics"]): void {
    // An open file has its live ones, for the text in the editor.
    if (this.isDisposed || this.openPaths().has(realPath)) return;
    void this.context().diagnosticDelivery.send({ uri, diagnostics });
  }

  private drop(realPath: string): void {
    const file = this.listed.delete(realPath);
    if (file) this.publish(realPath, file.uri, []);
  }

  private keepOnly(isKept: (realPath: string, path: string) => boolean): void {
    for (const [realPath, { path }] of this.listed.entries()) {
      if (!isKept(realPath, path)) this.drop(realPath);
    }
  }

  private openPaths(): Set<string> {
    return new Set(this.context().documents.all().map(({ uri }) => realPathOf(uri)));
  }

  // -------------------------------------------------------------------------
  // What makes it untrue
  // -------------------------------------------------------------------------

  /** The files have other text on disk now. */
  filesChanged(uris: readonly string[]): void {
    if (!this.isListening()) return;
    for (const uri of uris) this.changed.add(realPathOf(uri));
    if (this.changed.size > CHANGES_MAX) this.hasAllChanged = true;
    this.recheckSoon();
  }

  /** A name may lead elsewhere now, or a setting is another. */
  everythingChanged(): void {
    if (!this.isListening()) return;
    this.hasAllChanged = true;
    this.recheckSoon();
  }

  /** What was found in a folder that is closed is gone with it. */
  foldersChanged(): void {
    const { workspaceRoot } = this.context().index;
    this.keepOnly((_, path) => folderOf(workspaceRoot, path) !== undefined);
    this.everythingChanged();
  }

  /** From now on the file has its live problems. */
  opened(uri: string): void {
    const file = this.listed.get(realPathOf(uri));
    // Under the same name the live ones take their place.
    if (file && file.uri !== uri) void this.context().diagnosticDelivery.send({ uri: file.uri, diagnostics: [] });
  }

  /** The live problems are gone, which were about a text that may never have been saved. */
  closed(uri: string, hadProblems: boolean): void {
    if (!this.isUsed || !uri.startsWith("file:")) return;
    const realPath = realPathOf(uri);
    if (!hadProblems && !this.listed.get(realPath)) return;
    this.due.add(realPath);
    this.recheckSoon();
  }

  private isListening(): boolean {
    return this.listed.size > 0 || this.job !== undefined;
  }

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.timer);
    this.job?.stop();
  }

  private recheckSoon(): void {
    if (this.isDisposed || (this.changed.size === 0 && !this.hasAllChanged && this.due.size === 0)) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.recheck(); }, RECHECK_AFTER_MS);
    this.timer.unref?.();
  }

  private async recheck(): Promise<void> {
    // Whoever is at it asks again at the end.
    if (this.job || this.isChecking) return;
    const paths = this.takeDue();
    if (paths.size === 0) return;
    const left = new Set(paths.values());
    let found: ReadonlySet<string> | undefined;
    const job = this.run([...left], ({ files }) => { found = new Set(files); }, (file) => {
      left.delete(file.path);
      this.take(file);
    });
    const end = await job.ended;
    for (const [realPath, path] of paths) {
      // Deleted, or left out now.
      if (found && !found.has(path)) this.drop(realPath);
      else if (end.kind === "stopped" && left.has(path)) this.due.add(realPath);
    }
    if (end.kind === "cannot") logWarn(this.context().connection, `[check] ${left.size} files were not checked again: ${end.reason}`);
    this.recheckSoon();
  }

  /** The paths to check again, by real path. An open file waits until it is closed. */
  private takeDue(): Map<string, string> {
    const depending = this.hasAllChanged ? this.listed.entries() : this.listed.dependingOn(this.changed);
    const paths = new Map(depending.map(([realPath, { path }]) => [realPath, path]));
    for (const realPath of this.due) paths.set(realPath, this.listed.get(realPath)?.path ?? realPath);
    for (const realPath of this.openPaths()) paths.delete(realPath);
    this.changed = new Set();
    this.due = new Set();
    this.hasAllChanged = false;
    return paths;
  }

  private run(paths: string[] | undefined, onFiles: (answer: FilesAnswer) => void, onFile: (answer: FileAnswer) => void): JobProcess {
    const job = startJob(this.jobFor(paths), (answer) => answer.kind === "files" ? onFiles(answer) : onFile(answer));
    this.job = job;
    const startedAt = performance.now();
    void job.ended.then((end: JobEnd) => {
      this.job = undefined;
      if (!this.isDisposed) logInfo(this.context().connection, `[check] ${paths ? `${paths.length} files again` : "workspace"}: ${end.kind} after ${Math.round(performance.now() - startedAt)} ms`);
    });
    return job;
  }

  private jobFor(paths: string[] | undefined): WorkspaceJob {
    const { index, settings: { current }, clientFeatures } = this.context();
    return {
      folders: foldersOf(index.workspaceRoot).filter(Boolean),
      paths,
      filesMax: this.limits.filesMax,
      isTrusted: isPikeAllowed(),
      settings: {
        ...current,
        workerRequestTimeoutMs: Math.max(COMPILE_MS, current.workerRequestTimeoutMs),
        // The check says when to compile, and which files to read.
        diagnosticMode: "saveOnly",
        indexingMode: "openFiles",
        logPathRedactionEnabled: false,
      },
      shows: {
        relatedInformation: clientFeatures.diagnosticRelatedInformation,
        codeDescriptionSupport: clientFeatures.diagnosticCodeDescription,
        tagSupport: { valueSet: [...clientFeatures.diagnosticTags] as never },
      },
    };
  }
}
