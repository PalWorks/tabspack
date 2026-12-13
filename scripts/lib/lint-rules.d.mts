export interface Finding {
  line: number;
  rule: string;
  detail: string;
}
export function stripComments(source: string): string;
export function lineOf(source: string, index: number): number;
export function networkFindings(
  file: string,
  raw: string,
  options: { fetchFiles: Record<string, string>; allowlist: string[] },
): Finding[];
export function countedLinkFindings(file: string, source: string): Finding[];
export function hostPermissionFindings(
  manifest: { host_permissions?: string[]; optional_host_permissions?: string[] },
  origins: string[],
): Finding[];
export function wranglerFindings(toml: string, options: { host: string; placeholders: string[]; rule: string }): Finding[];
