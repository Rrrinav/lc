# Lambda calculus

A simple lambda calculus library for learning purposes.

## Build

```sh
# Build ./bin/lc and run the test suite (Python 3, standard library only)
python3 build.py

# Build or test separately
python3 build.py --build-only
python3 build.py --test-only
```

The default build also smoke-tests every file in `examples/` through all three
evaluators, so a green build covers crashes, hangs, and evaluator disagreement
in the teaching examples as well as the exact cases in `tests/`.

`build.py` discovers cases in `tests/` as flat `<name>.lc` / `<name>.res`
pairs (see `tests/README.md`). It accepts `--compiler`, `--std`,
`--bin-dir`, and `--filter`. The binary is written to `bin/lc` by default.

## Usage

```sh
./bin/lc ./file.lc
./bin/lc ./file.lc --evaluator stack
./bin/lc ./file.lc --evaluator cek
./bin/lc ./file.lc --trace
./bin/lc
```

- The default evaluator is `cek`, the call-by-name CEK machine.
- `--evaluator recursive` selects the original recursive tree walker.
- `--evaluator stack` uses the explicit-stack reducer.
- `--evaluator cek` uses a call-by-name CEK machine.
- `--trace` uses the stack reducer and prints every whole-term reduction step:

```text
(\x.\y.x) y
-> \y'.y   (α: y -> y')
```

The final line is the normal form. `print` steps are annotated with `(print)`.
Tracing is only available for the stack reducer, so combining `--trace` with
`--evaluator cek` is an error.

## Evaluators

All three backends compute the same normal form, but they get there differently.

`recursive_tree_walker` and `explicit_stack_reducer` perform beta reduction by
substitution:

```text
(\x. body) arg  ->  body[x := arg]
```

Capture avoidance is handled by `Substitutor`, which alpha-renames a binder when
the replacement term would otherwise be captured.

`cek_machine` never rewrites terms. It evaluates to a value and keeps a runtime
environment that maps names to thunks:

```text
Control        the term currently being evaluated
Environment    a persistent list of name -> thunk bindings
Kontinuation   a stack of frames saying what to do next
```

A lambda evaluates to a closure that remembers the environment where it was
created, so capture is impossible by construction. Call-by-name semantics are
preserved by passing arguments as unevaluated thunks.

The machine produces a value; `readback` converts it back into a term. Readback
runs each closure body under a fresh neutral variable, then uses the same
capture-avoiding `Substitutor` as the other backends to pick printable names.
The result is the same term up to alpha-renaming; in a few shadowing-heavy
programs the chosen names can differ while remaining alpha-equivalent.

The substitution-based evaluators use leftmost-outermost normal order: a
function receives its argument before an open recursive lambda body is
normalized. This lets the fixed-point recursion example terminate without
unfolding a recursive function forever.

Because the CEK machine is lazy, a `print` inside a lambda body fires during
readback with the substituted argument. The substitution-based backends may fire
it earlier, while normalising under the binder. Top-level `print` behaves the
same in all backends.

## Definitions

Use `name = term` to save a closed term in the environment:

```text
lc > identity = \a.a
identity = \a.a
lc > identity identity
\a.a
```

Definitions persist for the rest of the REPL session. In a file, separate
statements with `;`:

```text
identity = \a.a;
const = \a.\b.a;
const identity
```

Definitions may refer to earlier definitions, but they must be closed and are
not recursive (use a fixed-point combinator for recursion). They are expanded
before evaluation, so `--trace` shows the expanded term.

The C++ API exposes all three implementations through the same template:

```cpp
lc::Evaluator<lc::recursive_tree_walker>{ctx}(ast);
lc::Evaluator<lc::explicit_stack_reducer>{ctx}(ast);
lc::Evaluator<lc::cek_machine>{ctx}(ast);
lc::Evaluator<lc::explicit_stack_reducer>{ctx}.trace_execution(ast);
```

Source files live in `src/`. `src/main.cpp` is the CLI and parser; the evaluators
are separate headers so they can be studied side by side.

## Interactive visual guide

Open `site/index.html` directly, or serve the folder locally:

```sh
python3 -m http.server 8000 --directory site
```

The guide includes a live reducer, clickable AST traces, a comparison of all
three evaluators, and a separate CEK control/environment/continuation lab.

Terms/things Support:
- Variables
- Abstraction
- Application
- Beta reduction ("normal substitution")
- Alpha renaming
- Strongly typed AST node ids (`Strong_id<Tag>`)
- Named definitions / environment (`identity = \a.a`)
- Three evaluation backends: recursive, explicit stack, and CEK

Maybe TODOs:
- "Normal arithematic" which internally uses church numerals.
- proper printing

## References

Examples take inspiration from this tutorial: [A Tutorial Introduction to the Lambda Calculus](https://personal.utdallas.edu/~gupta/courses/apl/lambda.pdf) by [Rojas Raul](https://www.mi.fu-berlin.de/inf/groups/ag-ki/members/Professoren/rojas_raul.html).
