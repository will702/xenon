# Attack classes

**Injection**
Build a meaning that the interpreter of the value cannot tell from the one the writer meant.
Signals: exec, eval, query

**Access control**
A decision on trust that the code of the unit makes, and who can reach it.
Signals: admin, role

**Resource and file handling**
Paths, sizes, and counts that the code of the unit trusts or limits.
Signals: file, path

**Cryptography and secrets**
Keys, hashes, and randomness that the code of the unit makes or keeps.
Signals: key, token

**Business logic**
Steps that the code of the unit takes in an order a caller can break.
Signals: pay, order

**Feature abuse and data leakage**
Data that the code of the unit gives out, and to whom.
Signals: export, email

**Chained vulnerabilities and trust boundaries**
Where the code of the unit takes the word of another party.
Signals: parse, forward

**Absent and uneven controls**
A check that one entry point of the unit has and its peers lack.
Signals: check, verify

## More attack classes
