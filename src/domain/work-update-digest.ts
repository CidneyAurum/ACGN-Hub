export const digestIntervals = [0, 1, 3, 6, 12, 24] as const;
export type DigestInterval = typeof digestIntervals[number];

export interface DigestFinding {
  mediaId: string;
  title: string;
  source: string;
  names: string[];
  added: number;
  failed: boolean;
}

export interface WorkUpdateDigest {
  checkedAt: number;
  checked: number;
  added: number;
  failed: number;
  findings: DigestFinding[];
}

export function createWorkUpdateDigest(checked: number, findings: readonly DigestFinding[], checkedAt: number): WorkUpdateDigest {
  return {
    checkedAt, checked,
    added: findings.reduce((total, finding) => total + finding.added, 0),
    failed: findings.filter((finding) => finding.failed).length,
    findings: [...findings].sort((a, b) => Number(a.failed) - Number(b.failed) || a.title.localeCompare(b.title)).slice(0, 60),
  };
}

export function nextDigestCheck(interval: DigestInterval, lastCheck: number, now: number): number | undefined {
  if (!interval) return;
  return Math.min(lastCheck || now, now) + interval * 60 * 60 * 1000;
}
