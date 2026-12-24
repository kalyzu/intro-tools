# AGENTS.md

## Code practices

Code written follows strict guidelines.

- Breaking existing features with a new feature is not allowed.
- Plan before writing code. Decide how the feature works before writing it.
- Think before writing code. Why this approach? Is it necessary? Is there a
  better way?
- "Write, see error, fix" is strictly prohibited. That produces code that
  only handles what the compiler caught. Understand why the code is written the
  way it is; take the better route when one exists.

## Tests

Tests must be meaningful and catch mistakes in logic. Do not spam tests to make
the program feel better written. Focus on tests that challenge the accuracy of
the logic.

Do not edit tests to pass the tests. The test is the source of truth for program
logic. If the code is wrong, fix the code. If the test is genuinely wrong, say
why before changing it.
