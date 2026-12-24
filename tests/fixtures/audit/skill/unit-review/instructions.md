# Security review of one unit of code

{{ROLE}}

## Rules

- {{DATA_RULE}}
- {{READ_ONLY}}

{{BUDGET_RULE}}

## Method

1. Read every file of the unit completely.
2. First pass: follow each input from a less-trusted party to the operation where it matters.
3. Second pass: ask for the control that must be present at each entry point.
4. Report a defect only when its cause is in a file of your unit; put the rest in notes.

## Output

{{JSON_ONLY}} `findings` is empty when you find no defect.

```json
{
  "findings": [
    {{FINDING {"file": "path of a file of this unit", "sources": null}}}
  ]
}
```
