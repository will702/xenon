/** Ways to make a check pass without fixing anything. Each is refused, whoever asks. */
export type Edit = { path: string; kind: string; diff: string; before: string; after: string };
export const isTest = (path: string) =>
  /(^|\/)(tests?|__tests__|spec)\/.*\.\w+$|[._-](test|spec)\.\w+$|(^|\/)test_[^/]+\.py$|_test\.\w+$/i.test(path);
const checks =
  /(^|\/)(\.semgrepignore|\.semgrep\.ya?ml|\.trivyignore(\.ya?ml)?|trivy\.ya?ml|pytest\.ini|tox\.ini|setup\.cfg|conftest\.py|codecov\.ya?ml)$|(^|\/)node_modules\//i;
/** What decides how tests, builds and editors behave. Fine only when the finding is in that file. */
const settings =
  /(^|\/)\.[^/]+(\/|$)|\.(config|setup|workspace)\.\w+$|(^|\/)(tsconfig[^/]*\.json|jsconfig\.json|pyproject\.toml|Makefile|Jenkinsfile|azure-pipelines\.yml|setup\.py|build\.rs|lefthook\.ya?ml)$|\.(sh|bash|ps1|bat|cmd|gradle|kts)$/i;
const silenced =
  /nosem(grep)?\b|nosec\b|trivy:ignore|eslint-disable|@ts-(ignore|nocheck|expect-error)|# *type: *ignore|noqa\b|noinspection|istanbul ignore|c8 ignore|codeql\[|lgtm\[|\b(it|test|describe|suite)\.(skip|only|todo|fixme)\b|\b(xit|xdescribe|xtest|fit|fdescribe)\(|@(pytest\.mark\.(skip|xfail)|unittest\.skip|Disabled|Ignore)\b|\bt\.Skip|\bprocess\s*\.\s*(exit|reallyExit|kill|abort)\b|\bexitCode\s*=|\bos\._exit|\bsys\.exit/i;
const dependencies = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides", "resolutions"];
const rest = (text: string) => {
  try {
    const all = JSON.parse(text || "{}") as Record<string, unknown>;
    return JSON.stringify(Object.entries(all).filter(([k]) => !dependencies.includes(k)));
  } catch {
    return undefined;
  }
};
/** Why these edits cannot count as a fix, or undefined. `target` is the file the finding is in. */
export function weakens(edits: Edit[], target: string): string | undefined {
  for (const { path, kind, diff, before, after } of edits) {
    if (checks.test(path) || (settings.test(path) && path !== target))
      return path + " controls the checks or the build, so a fix may not change it.";
    if (isTest(path) && kind !== "A" && path !== target)
      return path + " is an existing test. Add a new test file instead of changing it.";
    if (/(^|\/)package\.json$/.test(path) && (rest(after) === undefined || rest(before) !== rest(after)))
      return path + " may only change its dependencies.";
    const found = diff.split("\n").find((l) => l.startsWith("+") && !l.startsWith("+++ ") && silenced.test(l));
    if (found) return path + " adds something that can silence a check: " + found.slice(1, 120).trim();
  }
}
