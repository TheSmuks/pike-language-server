/**
 * "Check workspace": the problems of every Pike file, open or not (ADR 0065).
 *
 * A process of its own finds them (jobProcess.ts). Here they go to the client,
 * for the files that are not open; an open file has its live ones. After any
 * change all of these files are checked again, so that what is listed is true.
 */

import { CancellationToken, MessageType, ShowMessageNotification, type WorkDoneProgressReporter } from "vscode-languageserver/node";
import type { FileAnswer, FilesAnswer, WorkspaceJob } from "../check/jobProtocol";
import type { ServerCode } from "../features/diagnosticCodes";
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

type ProgressWithToken = WorkDoneProgressReporter & { token: CancellationToken };

/** That Pike has not compiled the file is no problem that was found in it. */
const problemCount = ({ diagnostics }: Pick<FileAnswer, "diagnostics">): number =>
  diagnostics.filter(({ code }) => code !== ("file-not-compiled" satisfies ServerCode)).length;

export interface WorkspaceCheckLimits { filesMax: number; timeMs: number }

export class WorkspaceCheck {
  private readonly listed = new ProblemList();
  /** Whether something has changed since the listed files were last asked about. */
  private isOutdated = false;
  /** To be checked, listed or not, by real path. */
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
    /** A test ends the time itself. */
    private readonly startTimer: (end: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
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
      all = new Set(files.flatMap((path) => realPathOf(pathToUri(path)) ?? []));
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
    const timer = this.startTimer(() => { isLate = true; job.stop(); }, this.limits.timeMs);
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
  private take({ path, uri, diagnostics }: FileAnswer): boolean {
    const realPath = realPathOf(uri);
    // The folder was closed meanwhile.
    if (realPath === undefined || folderOf(this.context().index.workspaceRoot, path) === undefined) return true;
    if (diagnostics.length === 0) {
      this.drop(realPath);
      return true;
    }
    if (!this.listed.set(realPath, { path, uri, diagnostics })) {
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
    return new Set(this.context().documents.all().flatMap(({ uri }) => realPathOf(uri) ?? []));
  }

  // -------------------------------------------------------------------------
  // What makes it untrue
  // -------------------------------------------------------------------------

  /**
   * A file has other text on disk now, or a setting is another. Which file is
   * not asked: a mistake can come from another file in more ways than the index
   * follows, such as a name in a module that inherits the file (`Dep.g()`).
   */
  changed(): void {
    if (this.listed.size === 0 && this.job === undefined) return;
    this.isOutdated = true;
    this.recheckSoon();
  }

  /** What was found in a folder that is closed is gone with it. */
  foldersChanged(): void {
    const { workspaceRoot } = this.context().index;
    this.keepOnly((_, path) => folderOf(workspaceRoot, path) !== undefined);
    this.changed();
  }

  /** From now on the file has its live problems. */
  opened(uri: string): void {
    const file = this.listed.get(realPathOf(uri) ?? "");
    // Under the same name the live ones take their place.
    if (file && file.uri !== uri) void this.context().diagnosticDelivery.send({ uri: file.uri, diagnostics: [] });
  }

  /** The live problems are gone, which were about a text that may never have been saved. */
  closed(uri: string, hadProblems: boolean): void {
    const realPath = realPathOf(uri);
    if (!this.isUsed || realPath === undefined) return;
    if (!hadProblems && !this.listed.get(realPath)) return;
    this.due.add(realPath);
    this.recheckSoon();
  }

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.timer);
    this.job?.stop();
  }

  private recheckSoon(): void {
    if (this.isDisposed || (!this.isOutdated && this.due.size === 0)) return;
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
    let found: ReadonlySet<string> = left;
    let unanswered = 0;
    const job = this.run([...left], ({ files }) => { found = new Set(files); }, (file) => {
      left.delete(file.path);
      // The server finds some problems without Pike. With fewer than before, some of the others are lost.
      const listed = this.listed.get(realPathOf(file.uri) ?? "");
      const before = listed ? problemCount(listed) : 1;
      if (file.notChecked?.kind === "failed" && problemCount(file) < before) unanswered++;
      this.take(file);
    });
    const end = await job.ended;
    for (const [realPath, path] of paths) {
      if (!left.has(path)) continue;
      if (end.kind === "stopped") this.due.add(realPath);
      else {
        // Deleted, or left out now. Or without an answer: what was true before the change may not be.
        this.drop(realPath);
        if (found.has(path)) unanswered++;
      }
    }
    if (unanswered > 0) this.tellUnanswered(unanswered, end);
    this.recheckSoon();
  }

  /** What Pike found in them is not listed any more, which must not look as if it were fixed. */
  private tellUnanswered(files: number, end: JobEnd): void {
    if (this.isDisposed) return;
    const reason = end.kind === "cannot" ? end.reason : "Pike gave no answer";
    logWarn(this.context().connection, `[check] ${files} files were not checked again: ${reason}`);
    this.show(MessageType.Warning, `${files} Pike ${files === 1 ? "file" : "files"} with problems could not be checked again after a change: what Pike had found there is not listed any more. "Check Workspace" looks at all files again.`);
  }

  /** The paths to check again, by real path. An open file waits until it is closed. */
  private takeDue(): Map<string, string> {
    const outdated = this.isOutdated ? this.listed.worstFirst() : [];
    const paths = new Map(outdated.map(([realPath, { path }]) => [realPath, path]));
    for (const realPath of this.due) paths.set(realPath, this.listed.get(realPath)?.path ?? realPath);
    for (const realPath of this.openPaths()) paths.delete(realPath);
    this.isOutdated = false;
    this.due = new Set();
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
