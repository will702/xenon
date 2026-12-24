# Sample reports from real tools

Used by `tests/reports.test.ts` to check that reports in the shapes these tools
really produce can be imported, or are refused with a reason.

| File | Source | Licence |
|---|---|---|
| `codeql.sarif` | `src/testdata/valid-sarif.sarif` in [github/codeql-action](https://github.com/github/codeql-action) | MIT, © GitHub |
| `codeql-artifact-index.sarif` | `src/testdata/fingerprinting.input.sarif` in github/codeql-action. One result names its file only through `artifactLocation.index` | MIT, © GitHub |
| `trivy.sarif` | `integration/testdata/alpine-310.sarif.golden` in [aquasecurity/trivy](https://github.com/aquasecurity/trivy) | Apache-2.0, © Aqua Security |
| `semgrep.sarif` | Made for this repository: Semgrep 1.189.0 (`semgrep/semgrep@sha256:2408c330…`) run offline with two local rules on a three-line file | This repository |
| `nuclei.sarif` | **Not a real scan.** Written by hand in the shape `pkg/reporting/exporters/sarif/sarif.go` in [projectdiscovery/nuclei](https://github.com/projectdiscovery/nuclei) produces, including the `curl` command with a synthetic cookie that Nuclei puts in each message unless run with `-omit-raw` | This repository |
| `zap.sarif` | **Not a real scan.** Written by hand in the shape of ZAP's own SARIF report template (`addOns/reports/src/main/zapHomeFiles/reports/sarif-json/report.json` in [zaproxy/zap-extensions](https://github.com/zaproxy/zap-extensions)), with a synthetic cookie | This repository |

All data is synthetic or comes from the tools' own test data. Fetched 21 December 2026.
