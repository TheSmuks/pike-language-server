export interface SessionRun { cpuMs: number; heapPeakMb: number; heapRetainedMb: number; rssPeakMb: number }
export interface Row { key: keyof SessionRun; unit: string; base: number; head: number; ratio: number; ratioMax: number; isRegression: boolean }
export const LIMITS: { key: keyof SessionRun; unit: string; ratioMax: number; slack: number }[];
export function median(values: number[]): number;
export function compare(baseRuns: SessionRun[], headRuns: SessionRun[]): Row[];
